// Accepted notes written into Word documents and PowerPoint decks: the noted
// words are found in one paragraph (<w:p> in Word, <a:p> on a slide) and
// replaced across the runs they span. The new words take the formatting of
// the run the old ones began in; runs after them keep theirs. Only the one
// part holding the paragraph is written again; every other part of the
// archive is copied as stored, the carried AI record among them.

import { crc32, deflateRawSync } from 'node:zlib';

import { slideParts } from '../dependencies/presentation-extraction.js';
import { readZip, writeZip, zipBytes } from '../dependencies/zip-archive.js';
import { HttpError } from '../history/errors.js';

const PART_LIMIT = 64 * 1024 * 1024;
const DEFLATED = 8;
const WORD_PART = 'word/document.xml';

const ENTITIES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });
const decode = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
  if (name[0] === '#') return String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
  return ENTITIES[name.toLowerCase()] ?? whole;
});
const encode = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const letters = (text) => String(text ?? '').replace(/\s+/g, '');

const refused = (message) => new HttpError(409, message);

/** The two kinds this writes: which tag holds a paragraph and which holds its words. */
const KINDS = Object.freeze({
  word: { paragraph: /<w:p\b[^>]*?(?:\/>|>[\s\S]*?<\/w:p>)/g, text: /(<w:t\b[^>]*>)([\s\S]*?)(<\/w:t>)/g, name: 'Word' },
  slide: { paragraph: /<a:p\b[^>]*?(?:\/>|>[\s\S]*?<\/a:p>)/g, text: /(<a:t\b[^>]*>)([\s\S]*?)(<\/a:t>)/g, name: 'PowerPoint' },
});

/** A paragraph's text nodes, each with where its words sit in the paragraph's XML and what they read. */
function textNodes(xml, kind) {
  return [...xml.matchAll(KINDS[kind].text)].map((match) => ({
    open: match[1], start: match.index + match[1].length, end: match.index + match[1].length + match[2].length,
    text: decode(match[2]),
  }));
}

/**
 * Where `before` sits among a paragraph's text nodes, spaces aside: the node
 * and offset of its first and last letters, or null when it is not there.
 */
function locate(nodes, before) {
  const wanted = letters(before);
  if (!wanted) return null;
  const places = nodes.flatMap((node, index) => [...node.text].map((character, at) => ({ character, index, at })))
    .filter(({ character }) => /\S/.test(character));
  const joined = places.map(({ character }) => character).join('');
  const found = joined.indexOf(wanted);
  if (found < 0 || joined.indexOf(wanted, found + 1) >= 0) return found < 0 ? null : { ambiguous: true };
  return { first: places[found], last: places[found + wanted.length - 1] };
}

/** The paragraph's XML with the located words replaced by `after`, set in the run they began in. */
function replaced(xml, kind, nodes, { first, last }, after) {
  const texts = nodes.map((node, index) => {
    if (index < first.index || index > last.index) return null;
    const head = index === first.index ? node.text.slice(0, first.at) : '';
    const tail = index === last.index ? node.text.slice(last.at + 1) : '';
    return head + (index === first.index ? after : '') + tail;
  });
  let out = '';
  let cursor = 0;
  nodes.forEach((node, index) => {
    if (texts[index] == null) return;
    // Word drops a run's leading and trailing spaces unless told to keep them.
    const open = kind === 'word' && !/xml:space=/.test(node.open) ? node.open.replace(/^<w:t\b/, '<w:t xml:space="preserve"') : node.open;
    out += xml.slice(cursor, node.start - node.open.length) + open + encode(texts[index]);
    cursor = node.end;
  });
  return out + xml.slice(cursor);
}

/**
 * A part's XML with `before` replaced by `after` in the one paragraph that
 * holds it, `preferred` (a paragraph's number among those with words) asked
 * first. Throws when the words are in no paragraph or in more than one.
 */
export function rewriteParagraph(xml, kind, before, after, preferred = null) {
  const paragraphs = [...xml.matchAll(KINDS[kind].paragraph)]
    .map((match) => ({ start: match.index, xml: match[0], nodes: textNodes(match[0], kind) }))
    .filter((paragraph) => paragraph.nodes.some((node) => node.text.trim()));
  const order = Number.isInteger(preferred) && paragraphs[preferred - 1]
    ? [paragraphs[preferred - 1], ...paragraphs.filter((_, index) => index !== preferred - 1)] : paragraphs;
  for (const paragraph of order) {
    const place = locate(paragraph.nodes, before);
    if (!place) continue;
    if (place.ambiguous) throw refused(`These words appear more than once in one paragraph, so Lasso can’t tell which to change. Make this change in ${KINDS[kind].name}.`);
    const written = replaced(paragraph.xml, kind, paragraph.nodes, place, after);
    return xml.slice(0, paragraph.start) + written + xml.slice(paragraph.start + paragraph.xml.length);
  }
  return null;
}

/** The archive again with one part's new XML, compressed, and every other part copied as stored. */
function withPart(zip, name, xml) {
  const data = Buffer.from(xml, 'utf8');
  const entry = { name, method: DEFLATED, compressed: deflateRawSync(data), crc: crc32(data), size: data.length };
  return writeZip([...zip.values()].map((existing) => (existing.name === name ? entry : existing)));
}

function opened(bytes, kind) {
  const zip = readZip(bytes);
  if (!zip) throw refused(`This file couldn’t be opened. It may be password-protected. Make this change in ${KINDS[kind].name}.`);
  return zip;
}

const partXml = (zip, name) => zipBytes(zip.get(name), PART_LIMIT)?.toString('utf8') ?? null;
const notFound = (kind) => refused(`Lasso couldn’t find these words in the file. Make this change in ${KINDS[kind].name}.`);

/** A Word document with the noted passage's words replaced. */
export function writeDocx(bytes, file, edit) {
  const zip = opened(bytes, 'word');
  const xml = partXml(zip, WORD_PART);
  if (xml == null) throw notFound('word');
  const written = rewriteParagraph(xml, 'word', edit.before, edit.after ?? '', edit.spot?.paragraph ?? null);
  if (written == null) throw notFound('word');
  return withPart(zip, WORD_PART, written);
}

// A table row on a slide reads as its cells joined by this, as presentation-extraction.js joins them.
const CELL_JOIN = ' \u00B7 ';
const ROW = /<a:tr\b[^>]*>[\s\S]*?<\/a:tr>/g;
const CELL = /<a:tc\b[^>]*>[\s\S]*?<\/a:tc>|<a:tc\b[^>]*\/>/g;

/**
 * A slide's XML with one table row's changed cells rewritten, when `before`
 * and `after` are that row's cells joined: only the cells whose words differ
 * are written. Null when no row reads as `before`.
 */
export function rewriteRow(xml, before, after) {
  const [was, now] = [String(before ?? '').split(CELL_JOIN), String(after ?? '').split(CELL_JOIN)];
  if (was.length < 2 || was.length !== now.length) return null;
  for (const row of xml.matchAll(ROW)) {
    const cells = [...row[0].matchAll(CELL)];
    const read = cells.map((cell) => letters(textNodes(cell[0], 'slide').map((node) => node.text).join('')));
    // A row's empty cells are left out when it is read, so only cells with words are lined up.
    const worded = cells.filter((_, index) => read[index]);
    if (worded.length !== was.length || worded.some((cell, index) => letters(textNodesText(cell[0])) !== letters(was[index]))) continue;
    let written = row[0];
    for (let index = worded.length - 1; index >= 0; index -= 1) {
      if (letters(was[index]) === letters(now[index])) continue;
      const cell = worded[index];
      const changed = rewriteParagraph(cell[0], 'slide', was[index], now[index]);
      if (changed == null) return null;
      written = written.slice(0, cell.index) + changed + written.slice(cell.index + cell[0].length);
    }
    return xml.slice(0, row.index) + written + xml.slice(row.index + row[0].length);
  }
  return null;
}

const textNodesText = (xml) => textNodes(xml, 'slide').map((node) => node.text).join('');

/** A deck with the noted words replaced on their slide, or on whichever slide holds them. */
export function writePptx(bytes, file, edit) {
  const zip = opened(bytes, 'slide');
  const parts = slideParts(zip).map((slide) => slide.part);
  const noted = Number.isInteger(edit.spot?.slide) ? parts[edit.spot.slide - 1] : null;
  for (const part of noted ? [noted, ...parts.filter((name) => name !== noted)] : parts) {
    const xml = partXml(zip, part);
    const written = xml == null ? null
      : rewriteParagraph(xml, 'slide', edit.before, edit.after ?? '') ?? rewriteRow(xml, edit.before, edit.after ?? '');
    if (written != null) return withPart(zip, part, written);
  }
  throw notFound('slide');
}

/** Whether a Word document or PowerPoint deck holds `text` in a paragraph or slide table row. */
export function ooxmlHasText(bytes, file, spot, text) {
  if (!bytes || !letters(text)) return false;
  try {
    const zip = readZip(bytes);
    if (!zip) return false;
    if (/\.docx$/i.test(file?.path ?? '')) {
      const xml = partXml(zip, WORD_PART);
      if (xml == null) return false;
      const paragraphs = [...xml.matchAll(KINDS.word.paragraph)].map((match) => textNodes(match[0], 'word'));
      return paragraphs.some((nodes) => Boolean(locate(nodes, text)));
    }
    if (/\.pptx$/i.test(file?.path ?? '')) {
      const parts = slideParts(zip).map((slide) => slide.part);
      const noted = Number.isInteger(spot?.slide) ? parts[spot.slide - 1] : null;
      for (const part of noted ? [noted, ...parts.filter((name) => name !== noted)] : parts) {
        const xml = partXml(zip, part);
        if (xml == null) continue;
        const paragraphs = [...xml.matchAll(KINDS.slide.paragraph)].map((match) => textNodes(match[0], 'slide'));
        if (paragraphs.some((nodes) => Boolean(locate(nodes, text)))) return true;
        if (rewriteRow(xml, text, text) != null) return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export const docxWriter = Object.freeze({
  name: 'docx', handles: (file) => /\.docx$/i.test(file.path ?? ''), write: writeDocx,
});

export const pptxWriter = Object.freeze({
  name: 'pptx', handles: (file) => /\.pptx$/i.test(file.path ?? ''), write: writePptx,
});
