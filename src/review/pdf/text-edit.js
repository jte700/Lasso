// The review's PDF writer. A noted passage's glyphs are found on its page
// (inside the passage's box when its reader recorded one), taken out of the
// operators that show them with spacing left in their place so nothing
// around them moves, and the new words are set inside those operators where
// each of the passage's lines began, so they read in their place, in the passage's own font when it can spell them, otherwise in
// the nearest standard font. Words are drawn narrower, down to 85%, to fit;
// more than that, or more lines than the passage had, is left to the PDF's
// own app. The change is saved as an incremental update.

import zlib from 'node:zlib';
import { HttpError } from '../../history/errors.js';
import { glyphsOf, operators } from './content.js';
import { readFont, spellStandard } from './fonts.js';
import { PdfFile, serialize, streamData, unreadable } from './syntax.js';
import { appendUpdate } from './update.js';

/** The narrowest new words are drawn, as a share of their width. */
const NARROWEST = 0.85;
/** How far outside a passage's box a glyph may sit and still count, as a share of the page. */
const BOX_SLACK = 0.02;
const ROOM_REFUSED = 'The new words need more room than the passage has. Make this change in the PDF’s own app.';

const squeeze = (text) => String(text ?? '').replace(/\s+/g, '');

/** The page's box, inherited from its parents when the page names none. */
function pageBox(pdf, page) {
  for (let node = page, depth = 0; node?.dict && depth < 32; node = pdf.resolve(node.dict.get('Parent')), depth += 1) {
    const box = pdf.resolve(node.dict.get('CropBox') ?? node.dict.get('MediaBox'));
    if (Array.isArray(box)) {
      const [x0, y0, x1, y1] = box.map((value) => Number(pdf.resolve(value)));
      return { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
    }
  }
  return { x: 0, y: 0, width: 612, height: 792 };
}

/** The page's content streams, decoded and joined. */
function contentOf(pdf, page) {
  const contents = pdf.resolve(page.dict.get('Contents'));
  const list = Array.isArray(contents) ? contents : contents ? [page.dict.get('Contents')] : [];
  return Buffer.concat(list.flatMap((item, index) => [...(index ? [Buffer.from('\n')] : []), streamData(pdf, pdf.resolve(item))]));
}

/** The glyph indexes that spell `before`, inside `bbox` when there is one. */
function findPassage(glyphs, before, bbox, box) {
  const target = squeeze(before);
  if (!target) return null;
  const letters = [];
  glyphs.forEach((glyph, index) => { for (const letter of squeeze(glyph.text)) letters.push({ letter, index }); });
  const spelled = letters.map((item) => item.letter).join('');
  const inBox = (index) => {
    if (!bbox) return true;
    const glyph = glyphs[index];
    const [sx, sy] = [(glyph.x - box.x) / box.width, (box.y + box.height - glyph.y) / box.height];
    return sx >= bbox.x - BOX_SLACK && sx <= bbox.x + bbox.width + BOX_SLACK && sy >= bbox.y - BOX_SLACK && sy <= bbox.y + bbox.height + BOX_SLACK * 2;
  };
  for (let at = spelled.indexOf(target); at >= 0; at = spelled.indexOf(target, at + 1)) {
    const indexes = [...new Set(letters.slice(at, at + target.length).map((item) => item.index))];
    if (indexes.every(inBox)) return indexes;
  }
  return null;
}

/** The passage's glyphs as lines: a new line wherever the next glyph sits half a size above or below. */
function linesOf(glyphs, indexes) {
  const lines = [];
  for (const index of indexes) {
    const glyph = glyphs[index];
    const line = lines.at(-1);
    const last = line ? glyphs[line.at(-1)] : null;
    if (last && Math.abs(last.y - glyph.y) < Math.max(1, glyph.size * 0.5) && last.bt === glyph.bt) line.push(index); else lines.push([index]);
  }
  return lines;
}

/** How much room a line has: its glyphs' span, to the right edge of the page's text when nothing follows it. */
function roomOf(glyphs, line, indexes) {
  const [first, last] = [glyphs[line[0]], glyphs[line.at(-1)]];
  let right = last.x + last.advance;
  const followed = glyphs.some((glyph, index) => !indexes.has(index) && Math.abs(glyph.y - last.y) < last.size * 0.5 && glyph.x >= right - 0.5);
  if (!followed) right = Math.max(right, ...glyphs.map((glyph) => glyph.x + glyph.advance));
  return right - first.x;
}

/** The words split over the lines, each line's text, its width in user space, and its narrowing. */
function layout(words, lines, rooms, measure) {
  const placed = lines.map(() => []);
  let line = 0;
  for (const word of words) {
    while (line < lines.length - 1 && placed[line].length && measure(line, [...placed[line], word].join(' ')) > rooms[line]) line += 1;
    placed[line].push(word);
  }
  return placed.map((parts, index) => {
    const text = parts.join(' ');
    const width = text ? measure(index, text) : 0;
    const scale = width > rooms[index] ? rooms[index] / width : 1;
    if (scale < NARROWEST) throw new HttpError(409, ROOM_REFUSED);
    return { text, scale };
  });
}

const hex = (bytes) => `<${bytes.toString('hex')}>`;

/**
 * A text operator again, with the passage's glyphs taken out and their room
 * kept as spacing, and the new words of a line set where its first glyph stood.
 */
function rewritten(op, glyphs, removed, inserts) {
  const mine = glyphs.filter((glyph) => glyph.op === op.index);
  const items = op.op === 'TJ' ? op.operands[0] : [op.operands[op.op === '"' ? 2 : 0]];
  const out = [];
  items.forEach((item, part) => {
    if (!item?.string) { out.push(item); return; }
    for (const glyph of mine.filter((candidate) => candidate.part === part)) {
      if (inserts.has(glyph.index)) out.push({ insert: inserts.get(glyph.index) });
      if (!removed.has(glyph.index)) { out.push({ string: glyph.bytes }); continue; }
      const { Tc, spacing } = glyph.state;
      out.push(-(glyph.width + ((Tc + spacing) * 1000) / (glyph.size || 1)));
    }
  });
  const merged = [];
  for (const item of out) {
    const last = merged.at(-1);
    if (typeof item === 'number' && typeof last === 'number') merged[merged.length - 1] = last + item;
    else if (item?.string && last?.string) merged[merged.length - 1] = { string: Buffer.concat([last.string, item.string]) };
    else merged.push(item);
  }
  const shown = [];
  let array = [];
  const close = () => { if (array.length) shown.push(`[${array.join(' ')}] TJ`); array = []; };
  for (const item of merged) {
    if (item?.insert) { close(); shown.push(item.insert); } else array.push(typeof item === 'number' ? String(Number(item.toFixed(3))) : hex(item.string));
  }
  close();
  const text = shown.join(' ');
  if (op.op === "'") return `T* ${text}`;
  if (op.op === '"') return `${serialize(op.operands[0])} Tw ${serialize(op.operands[1])} Tc T* ${text}`;
  return text;
}

/**
 * New words shown inside a text object where `glyph` stood, then the text
 * state put back as it was there: font, spacing, scaling, rise, and the line
 * and text matrices, so every glyph after them is drawn where it was.
 */
function insertion(glyph, fontName, bytes, scale) {
  const { Tc, Tw, Th, Ts } = glyph.state;
  const [a, b] = glyph.lm;
  const dx = Math.abs(a) > 1e-9 ? (glyph.tm[4] - glyph.lm[4]) / a : (glyph.tm[5] - glyph.lm[5]) / (b || 1);
  const back = -(dx * 1000) / ((glyph.size || 1) * (Th || 1));
  return `/${fontName} ${serialize(glyph.size)} Tf 0 Tc 0 Tw ${serialize(scale * 100)} Tz 0 Ts ${glyph.tm.map(serialize).join(' ')} Tm ${hex(bytes)} Tj `
    + `/${glyph.font} ${serialize(glyph.size)} Tf ${serialize(Tc)} Tc ${serialize(Tw)} Tw ${serialize(Th * 100)} Tz ${serialize(Ts)} Ts `
    + `${glyph.lm.map(serialize).join(' ')} Tm [${serialize(back)}] TJ`;
}

/** Writes `edit.after` where `edit.before` stands on the noted page. */
function writePdf(bytes, file, edit) {
  const pdf = new PdfFile(bytes);
  if (pdf.trailer.has('Encrypt')) throw new HttpError(409, 'This PDF is encrypted, so Lasso can’t write it. Make the change in its own app.');
  const pages = pdf.pages();
  const pageIndexes = Number.isInteger(edit.spot?.page) ? [edit.spot.page - 1] : pages.map((_, index) => index);
  for (const pageIndex of pageIndexes) {
    const target = pages[pageIndex];
    if (!target) continue;
    const written = writePage(pdf, target, edit);
    if (written) return written;
  }
  throw new HttpError(409, 'Lasso couldn’t find the passage’s words on its page. Make this change in the PDF’s own app.');
}

function writePage(pdf, { number, page, resources }, edit) {
  const fontDict = pdf.resolve(resources?.dict?.get('Font'))?.dict ?? new Map();
  const fonts = new Map();
  const fontFor = (name) => {
    if (!name || !fontDict.has(name)) return null;
    if (!fonts.has(name)) fonts.set(name, readFont(pdf, fontDict.get(name)));
    return fonts.get(name);
  };
  const data = contentOf(pdf, page);
  const ops = operators(data).map((op, index) => ({ ...op, index }));
  const glyphs = glyphsOf(ops, fontFor).map((glyph, index) => ({ ...glyph, index, bytes: null }));
  // Each glyph's own bytes, for the operators written again.
  for (const glyph of glyphs) {
    const op = ops[glyph.op];
    const item = op.op === 'TJ' ? op.operands[0][glyph.part] : op.operands[op.op === '"' ? 2 : 0];
    const step = fontFor(glyph.font).composite ? 2 : 1;
    glyph.bytes = item.string.subarray(glyph.slot * step, glyph.slot * step + step);
  }
  const box = pageBox(pdf, page);
  const found = findPassage(glyphs, edit.before, edit.spot?.bbox ?? null, box);
  if (!found) return null;
  const removed = new Set(found);
  const lines = linesOf(glyphs, found);
  const rooms = lines.map((line) => roomOf(glyphs, line, removed));

  // The passage's own font when it spells every new word, otherwise a standard one.
  const first = glyphs[lines[0][0]];
  const own = fontFor(first.font);
  const words = String(edit.after ?? '').trim().split(/\s+/).filter(Boolean);
  const ownSpells = words.every((word) => own.spell(word)) && own.spell(' ');
  const standardName = ownSpells ? null : `Lasso${Object.keys(Object.fromEntries(fontDict)).length}`;
  const spell = (text) => (ownSpells ? own.spell(text) : spellStandard(own.standard, text));
  if (!words.every((word) => spell(word))) {
    throw new HttpError(409, 'The PDF’s fonts can’t show some of the new characters. Make this change in its own app.');
  }
  const measure = (index, text) => {
    const glyph = glyphs[lines[index][0]];
    const scale = Math.hypot(glyph.tm[0] * glyph.ctm[0] + glyph.tm[1] * glyph.ctm[2], glyph.tm[0] * glyph.ctm[1] + glyph.tm[1] * glyph.ctm[3]);
    return (spell(text).width / 1000) * glyph.size * scale;
  };
  const placed = layout(words, lines, rooms, measure);

  // The content again: the passage's operators rewritten, each line's new words where its first glyph stood.
  const touched = new Set(found.map((index) => glyphs[index].op));
  const inserts = new Map();
  placed.forEach(({ text, scale }, index) => {
    if (!text) return;
    const glyph = glyphs[lines[index][0]];
    inserts.set(glyph.index, insertion(glyph, standardName ?? glyph.font, spell(text).bytes, scale));
  });
  const pieces = [];
  let cursor = 0;
  for (const op of ops) {
    if (!touched.has(op.index)) continue;
    pieces.push(data.subarray(cursor, op.start), Buffer.from(rewritten(op, glyphs, removed, inserts), 'latin1'));
    cursor = op.end;
  }
  pieces.push(data.subarray(cursor));
  const content = zlib.deflateSync(Buffer.concat(pieces));

  // The page again, pointing at the new content, with the standard font added when one is used.
  const contentNumber = pdf.size;
  const objects = [{ number: contentNumber, dict: new Map([['Filter', { name: 'FlateDecode' }]]), data: content }];
  const pageDict = new Map(page.dict);
  pageDict.set('Contents', { ref: [contentNumber, 0] });
  if (standardName) {
    const fontNumber = contentNumber + 1;
    objects.push({ number: fontNumber, value: { dict: new Map([['Type', { name: 'Font' }], ['Subtype', { name: 'Type1' }],
      ['BaseFont', { name: own.standard.baseFont }], ['Encoding', { name: 'WinAnsiEncoding' }]]) } });
    const resourceDict = new Map(resources?.dict ?? []);
    resourceDict.set('Font', { dict: new Map([...fontDict, [standardName, { ref: [fontNumber, 0] }]]) });
    pageDict.set('Resources', { dict: resourceDict });
  }
  if (!Number.isInteger(number)) throw unreadable();
  objects.push({ number, value: { dict: pageDict } });
  return appendUpdate(pdf, objects);
}

/** The PDF writer as the review's writer registry takes it. */
export const pdfWriter = Object.freeze({
  name: 'pdf',
  handles: (file) => file.fileType === 'pdf' || /\.pdf$/i.test(file.path ?? ''),
  write: writePdf,
});
