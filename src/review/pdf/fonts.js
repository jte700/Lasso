// A PDF font as the PDF writer needs it: what each character code reads as,
// how wide it is, and whether the font can spell new words. A subset font
// (named "ABCDEF+Name") holds only the glyphs its document used, so only
// those can be written again; otherwise the nearest standard font is used.

import { streamData } from './syntax.js';

// The standard fonts' widths for printable ASCII (32 to 126), in thousandths of the size.
const HELVETICA = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556,
  556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const TIMES = [250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500,
  500, 278, 278, 564, 564, 564, 444, 921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556, 722, 667, 556,
  611, 722, 722, 944, 722, 722, 611, 333, 278, 333, 469, 500, 333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500,
  500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541];
// WinAnsi codes 128 to 159 that are not Latin-1.
const WIN_ANSI = { 0x80: '€', 0x82: '‚', 0x84: '„', 0x85: '…', 0x91: '‘', 0x92: '’', 0x93: '“',
  0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x99: '™' };
const FROM_WIN_ANSI = Object.fromEntries(Object.entries(WIN_ANSI).map(([code, character]) => [character, Number(code)]));

/** Which standard font stands in for a font named `baseFont`, and its widths. */
export function standardFont(baseFont = '') {
  const name = baseFont.replace(/^[A-Z]{6}\+/, '');
  const bold = /bold|black|heavy|semibold/i.test(name);
  const italic = /italic|oblique/i.test(name);
  if (/courier|mono|consol|monaco|menlo/i.test(name)) return { baseFont: `Courier${bold || italic ? `-${bold ? 'Bold' : ''}${italic ? 'Oblique' : ''}` : ''}`, widths: null, fixed: 600 };
  if (/times|serif|roman|georgia|garamond|minion|cambria/i.test(name) && !/sans/i.test(name)) {
    const style = bold && italic ? '-BoldItalic' : bold ? '-Bold' : italic ? '-Italic' : '-Roman';
    return { baseFont: `Times${style}`, widths: TIMES };
  }
  const style = bold && italic ? '-BoldOblique' : bold ? '-Bold' : italic ? '-Oblique' : '';
  return { baseFont: `Helvetica${style}`, widths: HELVETICA };
}

/** The WinAnsi code for a character, or null. */
export function winAnsiCode(character) {
  if (FROM_WIN_ANSI[character] !== undefined) return FROM_WIN_ANSI[character];
  const code = character.codePointAt(0);
  return code >= 32 && code <= 255 && !(code >= 127 && code <= 159) ? code : null;
}

/** A standard font's width for a character, in thousandths. */
export function standardWidth(standard, character) {
  if (standard.fixed) return standard.fixed;
  const code = character.charCodeAt(0);
  return code >= 32 && code <= 126 ? standard.widths[code - 32] : 556;
}

/** The code to text map a ToUnicode CMap gives. */
function readCMap(data) {
  const map = new Map();
  const text = data.toString('latin1');
  const unicode = (hex) => {
    const bytes = Buffer.from(hex.replace(/\s/g, ''), 'hex');
    let out = '';
    for (let at = 0; at + 1 < bytes.length; at += 2) out += String.fromCharCode(bytes.readUInt16BE(at));
    return out;
  };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, code, value] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(code, 16), unicode(value));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, low, high, rest] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const [from, to] = [parseInt(low, 16), parseInt(high, 16)];
      if (rest.startsWith('[')) {
        [...rest.matchAll(/<([0-9a-fA-F]*)>/g)].forEach((item, index) => map.set(from + index, unicode(item[1])));
      } else {
        const start = unicode(rest.slice(1, -1));
        for (let code = from; code <= to && code - from < 65536; code += 1) {
          map.set(code, start.slice(0, -1) + String.fromCharCode(start.charCodeAt(start.length - 1) + code - from));
        }
      }
    }
  }
  return map;
}

/** A font resource read for writing: { composite, decode(bytes), width(code), spell(text) }. */
export function readFont(pdf, reference) {
  const dict = pdf.resolve(reference)?.dict ?? new Map();
  const get = (key, from = dict) => pdf.resolve(from.get(key));
  const baseFont = get('BaseFont')?.name ?? '';
  const composite = get('Subtype')?.name === 'Type0';
  const subset = /^[A-Z]{6}\+/.test(baseFont);
  const toUnicodeStream = get('ToUnicode');
  const toUnicode = toUnicodeStream?.dict ? readCMap(streamData(pdf, toUnicodeStream)) : null;
  const standard = standardFont(baseFont);
  const widths = new Map();
  let defaultWidth = composite ? 1000 : 0;
  if (composite) {
    const descendant = pdf.resolve(get('DescendantFonts')?.[0])?.dict ?? new Map();
    defaultWidth = get('DW', descendant) ?? 1000;
    const list = get('W', descendant) ?? [];
    for (let at = 0; at < list.length;) {
      const first = pdf.resolve(list[at]);
      const next = pdf.resolve(list[at + 1]);
      if (Array.isArray(next)) { next.forEach((width, index) => widths.set(first + index, pdf.resolve(width))); at += 2; } else {
        for (let code = first; code <= next; code += 1) widths.set(code, pdf.resolve(list[at + 2]));
        at += 3;
      }
    }
  } else {
    const firstChar = get('FirstChar') ?? 0;
    (get('Widths') ?? []).forEach((width, index) => widths.set(firstChar + index, pdf.resolve(width)));
  }
  const encoding = get('Encoding')?.name ?? null;
  const textOf = (code) => toUnicode?.get(code)
    ?? (composite ? '' : encoding === 'WinAnsiEncoding' || !encoding ? WIN_ANSI[code] ?? String.fromCharCode(code) : String.fromCharCode(code));
  const width = (code) => {
    if (widths.has(code)) return widths.get(code);
    if (composite) return defaultWidth;
    const character = textOf(code);
    return character ? standardWidth(standard, character) : 0;
  };
  // What each character is written as: through ToUnicode when the font has one, else its encoding.
  const reverse = new Map();
  if (toUnicode) for (const [code, text] of toUnicode) if (text.length === 1 && !reverse.has(text)) reverse.set(text, code);
  const codeFor = (character) => {
    if (reverse.has(character)) return reverse.get(character);
    if (composite) return null;
    // A simple font's map may leave out a character, often the space, whose code it gives a real width.
    const code = winAnsiCode(character);
    if (code != null && widths.get(code) > 0) return code;
    return subset || toUnicode ? null : code;
  };
  return {
    baseFont, composite, standard,
    /** The codes in a string operand, each with what it reads as and its width. */
    decode(bytes) {
      const glyphs = [];
      const step = composite ? 2 : 1;
      for (let at = 0; at + step <= bytes.length; at += step) {
        const code = composite ? bytes.readUInt16BE(at) : bytes[at];
        glyphs.push({ code, text: textOf(code), width: width(code), bytes: bytes.subarray(at, at + step) });
      }
      return glyphs;
    },
    /** The bytes and width (in thousandths) of `text` in this font, or null when it can't spell it. */
    spell(text) {
      const bytes = [];
      let total = 0;
      for (const character of text) {
        const code = codeFor(character);
        if (code == null || (!composite && widths.size && !(width(code) > 0) && character !== ' ')) return null;
        if (composite) bytes.push(code >> 8, code & 0xff); else bytes.push(code);
        total += width(code);
      }
      return { bytes: Buffer.from(bytes), width: total };
    },
  };
}

/** `text` in a standard font with WinAnsi encoding: its bytes and width, or null when a character is not in WinAnsi. */
export function spellStandard(standard, text) {
  const bytes = [];
  let total = 0;
  for (const character of text) {
    const code = winAnsiCode(character);
    if (code == null) return null;
    bytes.push(code);
    total += standardWidth(standard, character);
  }
  return { bytes: Buffer.from(bytes), width: total };
}

