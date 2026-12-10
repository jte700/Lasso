// A page's content stream read as the PDF writer needs it: each operator with
// its operands and where it sits in the bytes, and each glyph a text operator
// shows, with what it reads as, where it is drawn, and the text matrix and
// state it was drawn with, so its words can be taken out and new ones set in
// their place.

import { Lexer, unreadable } from './syntax.js';

export const IDENTITY = [1, 0, 0, 1, 0, 0];
export const multiply = (a, b) => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];
export const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** The operators of a content stream: { op, operands, start, end } with byte offsets. */
export function operators(data) {
  const lexer = new Lexer(data);
  const ops = [];
  let operands = [];
  let start = null;
  for (;;) {
    lexer.skip();
    if (lexer.at >= data.length) break;
    if (start === null) start = lexer.at;
    const token = lexer.value();
    if (token?.op === undefined || ['[', ']', '{', '}'].includes(token.op)) {
      if (token?.op === undefined) operands.push(token);
      continue;
    }
    if (token.op === 'BI') {
      // An inline image runs to EI, its data unread.
      const end = data.indexOf(Buffer.from('EI'), data.indexOf(Buffer.from('ID'), lexer.at) + 3);
      if (end < 0) throw unreadable();
      lexer.at = end + 2;
      ops.push({ op: 'BI', operands: [], start, end: lexer.at });
    } else ops.push({ op: token.op, operands, start, end: lexer.at });
    operands = [];
    start = null;
  }
  return ops;
}

/**
 * The glyphs a page draws, in the order drawn: { text, op (index), part
 * (operand index in a TJ array, or 0), slot (glyph index in its string),
 * x, y (user space origin), advance (user space length), width (thousandths),
 * tm, lm (the line matrix), ctm, font (resource name), size, state: { Tc, Tw, Th, Ts }, bt, et }.
 */
export function glyphsOf(ops, fontFor) {
  const glyphs = [];
  const stack = [];
  let gs = { ctm: IDENTITY, Tc: 0, Tw: 0, Th: 1, TL: 0, Ts: 0, font: null, size: 0 };
  let tm = IDENTITY;
  let lm = IDENTITY;
  let bt = -1;
  const openText = [];
  const show = (bytes, index, part) => {
    const font = fontFor(gs.font);
    if (!font) return;
    for (const [slot, glyph] of font.decode(bytes).entries()) {
      const spacing = glyph.bytes.length === 1 && glyph.code === 32 ? gs.Tw : 0;
      const trm = multiply(multiply([gs.size * gs.Th, 0, 0, gs.size, 0, gs.Ts], tm), gs.ctm);
      const [x, y] = apply(trm, 0, 0);
      const tx = ((glyph.width / 1000) * gs.size + gs.Tc + spacing) * gs.Th;
      const [ex, ey] = apply(multiply(multiply([1, 0, 0, 1, tx, 0], tm), gs.ctm), 0, 0);
      glyphs.push({ text: glyph.text, op: index, part, slot, x, y, advance: Math.hypot(ex - x, ey - y), width: glyph.width, code: glyph.code,
        tm, lm, ctm: gs.ctm, font: gs.font, size: gs.size, state: { Tc: gs.Tc, Tw: gs.Tw, Th: gs.Th, Ts: gs.Ts, spacing }, bt, et: null });
      tm = multiply([1, 0, 0, 1, tx, 0], tm);
    }
  };
  const nextLine = (tx, ty) => { lm = multiply([1, 0, 0, 1, tx, ty], lm); tm = lm; };
  ops.forEach(({ op, operands }, index) => {
    const n = (at) => Number(operands[at]) || 0;
    switch (op) {
      case 'q': stack.push(gs); gs = { ...gs }; break;
      case 'Q': gs = stack.pop() ?? gs; break;
      case 'cm': gs = { ...gs, ctm: multiply(operands.slice(0, 6).map(Number), gs.ctm) }; break;
      case 'BT': tm = IDENTITY; lm = IDENTITY; bt = index; openText.push(glyphs.length); break;
      case 'ET': { const from = openText.pop() ?? glyphs.length; for (let at = from; at < glyphs.length; at += 1) glyphs[at].et ??= index; break; }
      case 'Tf': gs = { ...gs, font: operands[0]?.name ?? null, size: n(1) }; break;
      case 'Tc': gs = { ...gs, Tc: n(0) }; break;
      case 'Tw': gs = { ...gs, Tw: n(0) }; break;
      case 'Tz': gs = { ...gs, Th: n(0) / 100 }; break;
      case 'TL': gs = { ...gs, TL: n(0) }; break;
      case 'Ts': gs = { ...gs, Ts: n(0) }; break;
      case 'Td': nextLine(n(0), n(1)); break;
      case 'TD': gs = { ...gs, TL: -n(1) }; nextLine(n(0), n(1)); break;
      case 'Tm': lm = operands.slice(0, 6).map(Number); tm = lm; break;
      case 'T*': nextLine(0, -gs.TL); break;
      case 'Tj': if (operands[0]?.string) show(operands[0].string, index, 0); break;
      case "'": nextLine(0, -gs.TL); if (operands[0]?.string) show(operands[0].string, index, 0); break;
      case '"': gs = { ...gs, Tw: n(0), Tc: n(1) }; nextLine(0, -gs.TL); if (operands[2]?.string) show(operands[2].string, index, 0); break;
      case 'TJ':
        (Array.isArray(operands[0]) ? operands[0] : []).forEach((item, part) => {
          if (item?.string) show(item.string, index, part);
          else if (typeof item === 'number') tm = multiply([1, 0, 0, 1, (-item / 1000) * gs.size * gs.Th, 0], tm);
        });
        break;
      default: break;
    }
  });
  return glyphs;
}
