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

/** Narrowest share of a normal space allowed via Tw before refusing; glyph width (Tz) is never smushed. */
const MIN_SPACE_SHARE = 0.65;
/** How far outside a passage's box a glyph may sit and still count, as a share of the page. */
const BOX_SLACK = 0.02;
const ROOM_REFUSED = 'The new words need more room than the passage has. Make this change in the PDF’s own app.';

const squeeze = (text) => String(text ?? '').replace(/\s+/g, '');
const isSpaceGlyph = (glyph) => !squeeze(glyph.text);
const sameLine = (left, right) => Math.abs(left.y - right.y) < Math.max(1, Math.min(left.size, right.size) * 0.5);
const sameStyle = (left, right) => left.font === right.font && Math.abs(left.size - right.size) < 0.5;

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
  const withInternalSpaces = (indexes) => {
    const out = [];
    for (let i = 0; i < indexes.length; i += 1) {
      out.push(indexes[i]);
      const next = indexes[i + 1];
      if (next != null && next > indexes[i] + 1) {
        for (let k = indexes[i] + 1; k < next; k += 1) {
          if (isSpaceGlyph(glyphs[k]) && sameLine(glyphs[k], glyphs[indexes[i]])) out.push(k);
        }
      }
    }
    return out;
  };
  const hits = [];
  for (let at = spelled.indexOf(target); at >= 0; at = spelled.indexOf(target, at + 1)) {
    const indexes = [...new Set(letters.slice(at, at + target.length).map((item) => item.index))];
    if (indexes.every(inBox)) return withInternalSpaces(indexes);
    hits.push(indexes);
  }
  // When the highlighted box is slightly off from the glyph baseline, a unique match on the page is still unambiguous.
  return bbox && hits.length === 1 ? withInternalSpaces(hits[0]) : null;
}

/** Whether the noted page (or any page) of a PDF has glyphs spelling `text`. */
export function pdfHasText(bytes, pageNumber, bbox, text) {
  if (!bytes || !squeeze(text)) return false;
  try {
    const pdf = new PdfFile(bytes);
    if (pdf.trailer.has('Encrypt')) return false;
    const pages = pdf.pages();
    const pageIndexes = Number.isInteger(pageNumber) ? [pageNumber - 1] : pages.map((_, index) => index);
    for (const pageIndex of pageIndexes) {
      const target = pages[pageIndex];
      if (!target) continue;
      const fontDict = pdf.resolve(target.resources?.dict?.get('Font'))?.dict ?? new Map();
      const fonts = new Map();
      const fontFor = (name) => {
        if (!name || !fontDict.has(name)) return null;
        if (!fonts.has(name)) fonts.set(name, readFont(pdf, fontDict.get(name)));
        return fonts.get(name);
      };
      const ops = operators(contentOf(pdf, target.page)).map((op, index) => ({ ...op, index }));
      const glyphs = glyphsOf(ops, fontFor);
      if (findPassage(glyphs, text, bbox ?? null, pageBox(pdf, target.page))) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** The passage's glyphs as visual lines: a new line wherever the next glyph sits half a size above or below. */
function linesOf(glyphs, indexes) {
  const lines = [];
  for (const index of indexes) {
    const glyph = glyphs[index];
    const line = lines.at(-1);
    const last = line ? glyphs[line.at(-1)] : null;
    if (last && sameLine(last, glyph)) line.push(index); else lines.push([index]);
  }
  return lines;
}

/** Joins a visual line's glyphs into words, inserting spaces where glyph gaps indicate word breaks. */
function textFromGlyphs(glyphs, indexes) {
  let out = '';
  let prev = null;
  for (const index of indexes) {
    const glyph = glyphs[index];
    if (prev && sameLine(prev, glyph)) {
      const gap = glyph.x - (prev.x + prev.advance);
      if (gap > Math.max(1, prev.size * 0.14) && !out.endsWith(' ') && !isSpaceGlyph(glyph)) out += ' ';
    } else if (prev && !out.endsWith(' ')) {
      out += ' ';
    }
    out += glyph.text;
    prev = glyph;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Expands `found` into contiguous trailing glyphs on its last line, and
 * (when `includeContinuation` is true) wrapped continuation lines of the same
 * paragraph below it, so edits reflow cleanly at 100% scale instead of
 * smushing letters or leaving wide gaps.
 */
function expandFlow(glyphs, found, afterText, { includeContinuation = false } = {}) {
  const foundSet = new Set(found);
  const baseLines = linesOf(glyphs, found);
  const firstGlyph = glyphs[baseLines[0][0]];
  const lastGlyph = glyphs[baseLines.at(-1).at(-1)];
  const maxGap = lastGlyph.size * 2.5;

  // Group every glyph on the page into visual lines sorted top-to-bottom, left-to-right.
  const pageLines = [];
  for (const glyph of glyphs) {
    let line = pageLines.find((candidate) => sameLine(candidate.ref, glyph));
    if (!line) { line = { ref: glyph, glyphs: [] }; pageLines.push(line); }
    line.glyphs.push(glyph);
  }
  for (const line of pageLines) {
    line.glyphs.sort((a, b) => a.x - b.x || a.index - b.index);
    line.y = line.ref.y;
  }
  pageLines.sort((a, b) => b.y - a.y);

  // Find the paragraph's left margin on the line holding `firstGlyph`.
  const startVisual = pageLines.find((line) => sameLine(line.ref, firstGlyph));
  let paraLeft = firstGlyph.x;
  if (startVisual) {
    const at = startVisual.glyphs.findIndex((glyph) => glyph.index === firstGlyph.index);
    for (let i = at - 1; i >= 0; i -= 1) {
      const candidate = startVisual.glyphs[i];
      const next = startVisual.glyphs[i + 1];
      if (!sameStyle(candidate, firstGlyph) || next.x - (candidate.x + candidate.advance) > maxGap) break;
      if (!isSpaceGlyph(candidate)) paraLeft = candidate.x;
    }
  }

  // 1. Collect contiguous trailing glyphs on the last line of `found`.
  const endVisual = pageLines.find((line) => sameLine(line.ref, lastGlyph));
  const sameLineTail = [];
  let hadSpaceAfterFound = false;
  if (endVisual) {
    let prevRight = lastGlyph.x + lastGlyph.advance;
    for (const glyph of endVisual.glyphs) {
      if (foundSet.has(glyph.index)) continue;
      if (isSpaceGlyph(glyph) && glyph.x >= firstGlyph.x - 1) {
        if (!sameLineTail.length && glyph.x >= lastGlyph.x + lastGlyph.advance - 2) hadSpaceAfterFound = true;
        if (glyph.x <= prevRight + maxGap) {
          sameLineTail.push(glyph.index);
          prevRight = Math.max(prevRight, glyph.x + glyph.advance);
        }
        continue;
      }
      if (glyph.x < lastGlyph.x + lastGlyph.advance - 1) continue;
      if (!sameStyle(glyph, lastGlyph) || glyph.x - prevRight > maxGap) break;
      if (!sameLineTail.length && glyph.x - prevRight > Math.max(1, lastGlyph.size * 0.14)) hadSpaceAfterFound = true;
      sameLineTail.push(glyph.index);
      prevRight = Math.max(prevRight, glyph.x + glyph.advance);
    }
  }

  // 2. When requested, collect wrapped continuation lines of the same paragraph directly below `lastGlyph`.
  const extraLines = [];
  if (includeContinuation) {
    const segmentAtMargin = (line) => {
      const startIdx = line.glyphs.findIndex((glyph) => !isSpaceGlyph(glyph) && Math.abs(glyph.x - paraLeft) <= lastGlyph.size * 0.6);
      if (startIdx < 0) return null;
      const first = line.glyphs[startIdx];
      if (!sameStyle(first, lastGlyph)) return null;
      const seg = [first];
      let prevRight = first.x + first.advance;
      for (let i = startIdx + 1; i < line.glyphs.length; i += 1) {
        const glyph = line.glyphs[i];
        if (isSpaceGlyph(glyph)) {
          if (glyph.x - prevRight <= maxGap) { seg.push(glyph); prevRight = Math.max(prevRight, glyph.x + glyph.advance); }
          continue;
        }
        if (!sameStyle(glyph, lastGlyph) || glyph.x - prevRight > maxGap) break;
        seg.push(glyph);
        prevRight = Math.max(prevRight, glyph.x + glyph.advance);
      }
      while (seg.length && isSpaceGlyph(seg.at(-1))) seg.pop();
      if (!seg.length) return null;
      const right = Math.max(...seg.map((glyph) => glyph.x + glyph.advance));
      return { glyphs: seg, left: seg[0].x, right, y: line.y };
    };

    const bodyWidths = pageLines.map(segmentAtMargin).filter(Boolean).map((seg) => seg.right - seg.left);
    const paraWidth = Math.max(...bodyWidths, lastGlyph.x + lastGlyph.advance - paraLeft);

    let prevY = lastGlyph.y;
    let prevRight = sameLineTail.length
      ? Math.max(...sameLineTail.map((index) => glyphs[index].x + glyphs[index].advance))
      : lastGlyph.x + lastGlyph.advance;
    let knownLeading = baseLines.length > 1 ? glyphs[baseLines[0][0]].y - glyphs[baseLines[1][0]].y : null;

    for (const line of pageLines) {
      if (line.y >= prevY - 1) continue;
      const dy = prevY - line.y;
      if (dy > lastGlyph.size * 1.9) break;
      if (dy < lastGlyph.size * 0.85) continue;
      if (knownLeading != null && Math.abs(dy - knownLeading) > 2.5) break;
      const seg = segmentAtMargin(line);
      if (!seg) break;
      let firstWordEnd = seg.glyphs[0].x + seg.glyphs[0].advance;
      for (let i = 1; i < seg.glyphs.length; i += 1) {
        const glyph = seg.glyphs[i];
        if (isSpaceGlyph(glyph) || glyph.x - firstWordEnd > Math.max(1, lastGlyph.size * 0.14)) break;
        firstWordEnd = Math.max(firstWordEnd, glyph.x + glyph.advance);
      }
      const firstWordWidth = firstWordEnd - seg.left;
      const prevSpan = prevRight - paraLeft;
      const wrapped = prevSpan >= paraWidth * 0.78 || prevSpan + lastGlyph.size * 0.3 + firstWordWidth > paraWidth - 2;
      if (!wrapped) break;
      extraLines.push(seg.glyphs.map((glyph) => glyph.index));
      if (knownLeading == null) knownLeading = dy;
      prevY = seg.y;
      prevRight = seg.right;
    }
  }

  const tailIndexes = [...sameLineTail, ...extraLines.flat()];
  const tailText = textFromGlyphs(glyphs, tailIndexes);
  if (!tailText) return { indexes: found, text: String(afterText ?? '').trim(), continued: extraLines.length > 0 };
  const cleanAfter = String(afterText ?? '').trim();
  const needsSpace = cleanAfter && (hadSpaceAfterFound || !/^[.,;:!?)\]}]/.test(tailText));
  return {
    indexes: [...found, ...tailIndexes],
    text: needsSpace ? `${cleanAfter} ${tailText}` : `${cleanAfter}${tailText}`,
    continued: extraLines.length > 0,
  };
}

/**
 * When a passage spans several lines and the words that change all sit on one
 * of them, that line alone with its new words: the other lines keep their
 * place, font and breaks, as a two-line room label or a wrapped sentence
 * does. Null when the change reaches over a line break, when it would empty
 * the line, or when the page's words don't line up with the noted ones.
 */
function oneLineChange(glyphs, found, before, after) {
  const lines = linesOf(glyphs, found);
  if (lines.length < 2) return null;
  const lineWords = lines.map((line) => textFromGlyphs(glyphs, line).split(' ').filter(Boolean));
  const was = String(before ?? '').trim().split(/\s+/).filter(Boolean);
  const now = String(after ?? '').trim().split(/\s+/).filter(Boolean);
  const flat = lineWords.flat();
  if (flat.length !== was.length || squeeze(flat.join('')) !== squeeze(was.join(''))) return null;
  let start = 0;
  while (start < was.length && start < now.length && was[start] === now[start]) start += 1;
  let end = 0;
  while (end < was.length - start && end < now.length - start && was[was.length - 1 - end] === now[now.length - 1 - end]) end += 1;
  // The changed words of the old passage are [start, stop); with none removed, the new ones go after word start - 1.
  const stop = was.length - end;
  const lineOf = (wordIndex) => {
    let seen = 0;
    for (let index = 0; index < lineWords.length; index += 1) {
      seen += lineWords[index].length;
      if (wordIndex < seen) return index;
    }
    return lineWords.length - 1;
  };
  const first = lineOf(stop > start ? start : Math.max(0, start - 1));
  if (lineOf(Math.max(start, stop - 1)) !== first) return null;
  const offset = lineWords.slice(0, first).reduce((sum, words) => sum + words.length, 0);
  const words = lineWords[first];
  const changed = [...words.slice(0, start - offset), ...now.slice(start, now.length - end), ...words.slice(Math.max(start, stop) - offset)];
  return changed.length ? { found: lines[first], after: changed.join(' ') } : null;
}

/** How much horizontal room a line has: up to any separate column to its right, or the page's natural text right edge. */
function roomOf(glyphs, line, indexes, box, { allowBreathing = false } = {}) {
  const [first, last] = [glyphs[line[0]], glyphs[line.at(-1)]];
  const lineRight = Math.max(...line.map((index) => glyphs[index].x + glyphs[index].advance));
  const blockers = glyphs.filter((glyph, index) => !indexes.has(index) && !isSpaceGlyph(glyph) && sameLine(glyph, last) && glyph.x >= lineRight - 0.5);
  if (blockers.length) {
    const nearest = Math.min(...blockers.map((glyph) => glyph.x));
    return Math.max(lineRight - first.x, nearest - first.x - last.size * 0.6);
  }
  // Right edge of body text lines (ignoring lone right-aligned page numbers like "1 / 1").
  const linesByY = [];
  for (const glyph of glyphs) {
    if (isSpaceGlyph(glyph)) continue;
    let bucket = linesByY.find((candidate) => sameLine(candidate.ref, glyph));
    if (!bucket) { bucket = { ref: glyph, count: 0, right: glyph.x + glyph.advance }; linesByY.push(bucket); }
    bucket.count += 1;
    bucket.right = Math.max(bucket.right, glyph.x + glyph.advance);
  }
  const bodyLines = linesByY.filter((bucket) => bucket.count >= 6);
  const maxTextRight = Math.max(lineRight, ...(bodyLines.length ? bodyLines : linesByY).map((bucket) => bucket.right));
  const leftMargin = Math.max(18, Math.min(first.x - box.x, 72));
  const symmetricRight = box.x + box.width - leftMargin;
  const right = allowBreathing
    ? Math.min(symmetricRight, Math.max(maxTextRight, lineRight) + Math.max(24, (maxTextRight - first.x) * 0.15))
    : Math.min(symmetricRight, maxTextRight);
  return Math.max(lineRight - first.x, right - first.x);
}

/**
 * Splits `words` over `lines` at 100% glyph width (never smushing letters with Tz).
 * When `allowTightSpace` is true and a line is still slightly over, tightens only
 * word spacing (`Tw`) down to MIN_SPACE_SHARE; beyond that, refuses.
 */
function layout(words, lines, rooms, measure, spaceWidth, { allowTightSpace = true } = {}) {
  const placed = lines.map(() => []);
  let line = 0;
  for (const word of words) {
    while (line < lines.length - 1 && placed[line].length && measure(line, [...placed[line], word].join(' ')) > rooms[line]) line += 1;
    placed[line].push(word);
  }
  return placed.map((parts, index) => {
    const text = parts.join(' ');
    const width = text ? measure(index, text) : 0;
    if (width <= rooms[index] + 0.5) return { text, tw: 0 };
    const spaces = parts.length - 1;
    const space = spaceWidth(index);
    const excess = width - rooms[index];
    if (allowTightSpace && spaces > 0 && space > 0 && excess / spaces <= space * (1 - MIN_SPACE_SHARE)) {
      return { text, tw: -(excess / spaces) };
    }
    throw new HttpError(409, ROOM_REFUSED);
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
function insertion(glyph, fontName, bytes, tw = 0) {
  const { Tc, Tw, Th, Ts } = glyph.state;
  const [a, b] = glyph.lm;
  const dx = Math.abs(a) > 1e-9 ? (glyph.tm[4] - glyph.lm[4]) / a : (glyph.tm[5] - glyph.lm[5]) / (b || 1);
  const back = -(dx * 1000) / ((glyph.size || 1) * (Th || 1));
  return `/${fontName} ${serialize(glyph.size)} Tf 0 Tc ${serialize(tw)} Tw 100 Tz 0 Ts ${glyph.tm.map(serialize).join(' ')} Tm ${hex(bytes)} Tj `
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

  // Prefer natural 100% spacing without touching lines below; then wrap into wrapped continuation lines
  // of the same paragraph before allowing mild breathing room or word-spacing adjustment.
  const prepare = ({ passage = found, after = edit.after, includeContinuation, allowBreathing, allowTightSpace }) => {
    const flow = expandFlow(glyphs, passage, after, { includeContinuation });
    const removed = new Set(flow.indexes);
    const lines = linesOf(glyphs, flow.indexes);
    const rooms = lines.map((line) => roomOf(glyphs, line, removed, box, { allowBreathing: allowBreathing && lines.length === 1 }));
    const first = glyphs[lines[0][0]];
    const own = fontFor(first.font);
    const words = flow.text.split(/\s+/).filter(Boolean);
    const ownSpells = words.every((word) => own.spell(word)) && own.spell(' ');
    const standardName = ownSpells ? null : `Lasso${Object.keys(Object.fromEntries(fontDict)).length}`;
    const spell = (text) => (ownSpells ? own.spell(text) : spellStandard(own.standard, text));
    if (!words.every((word) => spell(word))) {
      throw new HttpError(409, 'The PDF’s fonts can’t show some of the new characters. Make this change in its own app.');
    }
    const lineScale = (index) => {
      const glyph = glyphs[lines[index][0]];
      return Math.hypot(glyph.tm[0] * glyph.ctm[0] + glyph.tm[1] * glyph.ctm[2], glyph.tm[0] * glyph.ctm[1] + glyph.tm[1] * glyph.ctm[3]) || 1;
    };
    const measure = (index, text) => {
      const glyph = glyphs[lines[index][0]];
      return (spell(text).width / 1000) * glyph.size * lineScale(index);
    };
    const spaceWidth = (index) => measure(index, ' ');
    const placed = layout(words, lines, rooms, measure, spaceWidth, { allowTightSpace });
    return { flow, removed, lines, own, standardName, spell, lineScale, placed };
  };

  // A change within one line of the passage is tried first on that line alone.
  const line = oneLineChange(glyphs, found, edit.before, edit.after);
  const attempts = [
    ...(line ? [{ passage: line.found, after: line.after, includeContinuation: false, allowBreathing: false, allowTightSpace: false }] : []),
    { includeContinuation: false, allowBreathing: false, allowTightSpace: false },
    { includeContinuation: true, allowBreathing: false, allowTightSpace: false },
    { includeContinuation: false, allowBreathing: true, allowTightSpace: false },
    { includeContinuation: true, allowBreathing: true, allowTightSpace: true },
  ];
  let plan = null;
  let lastError = null;
  for (const options of attempts) {
    try { plan = prepare(options); break; } catch (error) {
      if (error?.message !== ROOM_REFUSED) throw error;
      lastError = error;
    }
  }
  if (!plan) throw lastError;
  const { flow, removed, lines, own, standardName, spell, lineScale, placed } = plan;

  // The content again: the passage's operators rewritten, each line's new words where its first glyph stood.
  const touched = new Set(flow.indexes.map((index) => glyphs[index].op));
  const inserts = new Map();
  placed.forEach(({ text, tw }, index) => {
    if (!text) return;
    const glyph = glyphs[lines[index][0]];
    inserts.set(glyph.index, insertion(glyph, standardName ?? glyph.font, spell(text).bytes, tw / lineScale(index)));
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
