// Accepted notes written into DXF drawings: a TEXT, MTEXT or ATTRIB entity's
// words, found by its handle, are rewritten in its group 1 value (an MTEXT's
// longer words continue in group 3 values, which are folded into one). MTEXT
// formatting codes around the words are kept. Areas and perimeters are worked
// out from geometry and stay with the drafting app.

import { extractDxfDocument } from '../dependencies/dxf-extraction.js';
import { refusedIn } from './cad-values.js';

const APP = 'the drafting app';
// A DXF value line holds at most this many characters; longer MTEXT words continue in group 3 lines.
const CHUNK = 250;
const BOM = '﻿';

/** Characters a DXF line can't hold as they are, written as the \U+ escapes every DXF reader knows. */
const dxfText = (text) => [...text].map((character) => {
  const code = character.codePointAt(0);
  if (code < 0x80) return character;
  return code > 0xffff ? '' : `\\U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
}).join('');

/** The file's lines as [code, value] pairs with where each sits, keeping its line breaks. */
function pairsOf(source) {
  const pieces = source.split(/(\r\n|\n|\r)/);
  const lines = [];
  for (let index = 0; index < pieces.length; index += 2) lines.push({ text: pieces[index], end: pieces[index + 1] ?? '' });
  const pairs = [];
  for (let index = 0; index + 1 < lines.length; index += 2) pairs.push({ code: Number(lines[index].text), line: index });
  return { lines, pairs };
}

/** The entity with this handle in the ENTITIES section, as the pairs from its type to the next entity. */
function entityPairs(lines, pairs, handle) {
  let section = '';
  for (let index = 0; index < pairs.length; index += 1) {
    const value = lines[pairs[index].line + 1].text.trim();
    if (pairs[index].code === 0 && value === 'SECTION') section = lines[pairs[index + 1]?.line + 1]?.text.trim() ?? '';
    if (section !== 'ENTITIES' || pairs[index].code !== 0) continue;
    let end = index + 1;
    while (end < pairs.length && pairs[end].code !== 0) end += 1;
    const own = pairs.slice(index + 1, end);
    if (own.some((pair) => pair.code === 5 && lines[pair.line + 1].text.trim().toUpperCase() === handle)) return own;
    index = end - 1;
  }
  return null;
}

/** The entity's words as written, with the new words in place of the old: formatting codes kept, or refused. */
function rewritten(raw, before, after, plain) {
  if (raw === before || plain(raw) === raw) return dxfText(after);
  const at = raw.indexOf(before);
  if (at >= 0 && raw.indexOf(before, at + 1) < 0) return raw.slice(0, at) + dxfText(after) + raw.slice(at + before.length);
  throw refusedIn(APP, 'The words are written with formatting Lasso can’t edit around.');
}

/** A DXF drawing with the noted text entity's words rewritten. */
export function writeDxf(bytes, file, edit) {
  const decoded = bytes.toString('utf8');
  if (!Buffer.from(decoded, 'utf8').equals(bytes)) throw refusedIn(APP, 'This drawing isn’t saved as UTF-8, so Lasso won’t write into it.');
  const annotations = extractDxfDocument(bytes).pages?.[0]?.annotations ?? [];
  const annotation = annotations.find((item) => item.kind === 'text' && item.elementId === String(edit.spot?.elementId ?? '').toUpperCase());
  if (!annotation) {
    const measured = annotations.some((item) => item.elementId === edit.spot?.elementId);
    throw refusedIn(APP, measured ? 'Lasso works out areas and perimeters from the drawing’s lines, so it can’t write them.' : 'Lasso couldn’t find these words in the drawing.');
  }
  const after = String(edit.after ?? '').replace(/\s+/g, ' ').trim();
  if (!after) throw refusedIn(APP, 'The suggestion is empty.');
  const bom = decoded.startsWith(BOM) ? BOM : '';
  const { lines, pairs } = pairsOf(decoded.slice(bom.length));
  const own = entityPairs(lines, pairs, annotation.elementId);
  const words = own?.filter((pair) => pair.code === 1 || pair.code === 3) ?? [];
  if (!words.length) throw refusedIn(APP, 'Lasso couldn’t find these words in the drawing.');
  const raw = words.map((pair) => lines[pair.line + 1].text).join('');
  const plain = (text) => text.replace(/\\[ACFHQTW][^;]*;|\\[LlOoKk]|[{}]/g, '');
  const text = rewritten(raw, edit.before ?? annotation.value, after, plain);
  // The words go back as group 3 lines of CHUNK characters with the last in group 1, as AutoCAD writes them.
  const chunks = text.match(new RegExp(`[\\s\\S]{1,${CHUNK}}`, 'g')) ?? [''];
  const last = words.at(-1);
  const newline = lines[last.line].end || '\n';
  const replacement = chunks.map((chunk, index) => [`${index === chunks.length - 1 ? '  1' : '  3'}`, chunk]);
  const dropped = new Set(words.flatMap((pair) => [pair.line, pair.line + 1]));
  const out = [];
  lines.forEach((line, index) => {
    if (index === last.line) {
      const width = line.text.length;
      replacement.forEach(([code, value]) => out.push(`${code.trim().padStart(width)}${newline}`, `${value}${newline}`));
      return;
    }
    if (!dropped.has(index)) out.push(line.text + line.end);
  });
  return Buffer.from(bom + out.join(''), 'utf8');
}

export const dxfWriter = Object.freeze({ name: 'dxf', handles: (file) => /\.dxf$/i.test(file.path ?? ''), write: writeDxf });
