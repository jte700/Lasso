// Text no Lasso saw added to a document. When a save of a Word document came
// from somewhere else (a copy over it, a sync, a returned attachment) rather
// than from Word on this Mac, the words it added were written where no Lasso
// was recording, so nothing can say whether a person or an AI wrote them.
// They are kept as unverified, carried from version to version like an AI's
// marks. A record a document carries says which of its sentences the Lasso
// that signed it saw, as salted fingerprints, never the words, so another
// Lasso can find what was added since.

import crypto from 'node:crypto';
import { readZip, zipBytes } from '../dependencies/zip-archive.js';

/**
 * A block a save added is pasted at once when it holds this many words and
 * the save's new words came faster than this many a minute since the
 * version before: well past anyone's typing or dictation.
 */
export const BURST = Object.freeze({ words: 25, wordsPerMinute: 300 });
/** Saves of more files than this at once are a program's, not a person pasting. */
export const BURST_MOST_FILES = 3;

/** Owners at or below this are runs tied to an arrival (unverified, or pasted at once): -3 is the first, -4 the second, and so on. */
export const UNSEEN_BASE = -3;
/** The fingerprint length kept for each sentence, in hex characters. */
const FINGERPRINT_HEX = 16;
const SALT_BYTES = 12;
const LONGEST_CORE = 256 * 1024;
/** Names Word saves under before anyone sets their own: they say nothing of whose Mac saved. */
const GENERIC_SAVERS = new Set(['', 'microsoft office user', 'user', 'author', 'unknown', 'python-docx', 'apache poi']);

export const unseenOwner = (arrival) => UNSEEN_BASE - arrival;
export const isUnseen = (owner) => owner <= UNSEEN_BASE;
export const arrivalOf = (owner) => UNSEEN_BASE - owner;

const isSpace = (code) => code === 32 || code === 9 || code === 10 || code === 13 || code === 160;
const STOP = /[.!?…]/;
const CLOSER = /["'”’)\]]/;

/**
 * The text's sentences as [{ s, e, key }]: each ends at a stop (and any
 * closing quote or bracket after it) or at its line's end; `key` is the
 * sentence with its spacing evened out.
 */
export function sentencesOf(text) {
  const sentences = [];
  let index = 0;
  while (index < text.length) {
    while (index < text.length && isSpace(text.charCodeAt(index))) index += 1;
    if (index >= text.length) break;
    const start = index;
    while (index < text.length && text[index] !== '\n') {
      if (STOP.test(text[index])) {
        while (index + 1 < text.length && (STOP.test(text[index + 1]) || CLOSER.test(text[index + 1]))) index += 1;
        if (index + 1 >= text.length || isSpace(text.charCodeAt(index + 1))) { index += 1; break; }
      }
      index += 1;
    }
    let end = index;
    while (end > start && isSpace(text.charCodeAt(end - 1))) end -= 1;
    if (end > start) sentences.push({ s: start, e: end, key: text.slice(start, end).replace(/\s+/g, ' ') });
  }
  return sentences;
}

const fingerprint = (salt, key) => crypto.createHash('sha256').update(`${salt}\u0000${key}`).digest('hex').slice(0, FINGERPRINT_HEX);

/** A new salt for a document's first record. */
export const newSalt = () => crypto.randomBytes(SALT_BYTES).toString('hex');

/**
 * What a record says this Lasso saw: { salt, sentences }, the fingerprints
 * of the text's sentences that hold no unverified character, sorted.
 */
export function seenOf(text, owners, salt) {
  const found = new Set();
  for (const sentence of sentencesOf(text)) {
    let unseen = false;
    for (let index = sentence.s; index < sentence.e && !unseen; index += 1) unseen = isUnseen(owners[index]);
    if (!unseen) found.add(fingerprint(salt, sentence.key));
  }
  return { salt, sentences: [...found].sort() };
}

/** Whether a record's `seen` can be read: a salt and a list of fingerprints. */
export function readableSeen(seen) {
  return Boolean(seen && typeof seen.salt === 'string' && seen.salt && Array.isArray(seen.sentences));
}

/**
 * Lays a record's `seen` over characters `decides(owner)` picks: those in a
 * sentence the record saw become NOBODY's (`seenOwner`), the rest `unseen`.
 * Returns how many were left unverified.
 */
export function laySeen(text, owners, seen, { decides, seenOwner, unseen }) {
  if (!readableSeen(seen)) return 0;
  const known = new Set(seen.sentences);
  let left = 0;
  for (const sentence of sentencesOf(text)) {
    const owner = known.has(fingerprint(seen.salt, sentence.key)) ? seenOwner : unseen;
    for (let index = sentence.s; index < sentence.e; index += 1) {
      if (!decides(owners[index])) continue;
      owners[index] = owner;
      if (owner === unseen) left += 1;
    }
  }
  return left;
}

/** The unverified runs of a text as [{ s, e, a }], `a` the arrival that added them, trimmed of surrounding space. */
export function unseenSpansOf(owners, text) {
  const spans = [];
  let index = 0;
  while (index < owners.length) {
    const owner = owners[index];
    if (!isUnseen(owner)) { index += 1; continue; }
    let end = index;
    while (end < owners.length && owners[end] === owner) end += 1;
    let start = index;
    while (start < end && isSpace(text.charCodeAt(start))) start += 1;
    let stop = end;
    while (stop > start && isSpace(text.charCodeAt(stop - 1))) stop -= 1;
    if (start < stop) {
      const last = spans.at(-1);
      if (last && last.a === arrivalOf(owner) && /^[ \t]*$/.test(text.slice(last.e, start))) last.e = stop;
      else spans.push({ s: start, e: stop, a: arrivalOf(owner) });
    }
    index = end;
  }
  return spans;
}

/** Lays stored unverified spans over owners; `arrivalIndex(a)` renumbers each arrival into the list being built. */
export function layUnseen(owners, stored, arrivalIndex) {
  for (const span of stored?.spans ?? []) {
    const owner = unseenOwner(arrivalIndex(span.a));
    const start = Math.max(0, Math.min(owners.length, span.s));
    const end = Math.max(start, Math.min(owners.length, span.e));
    for (let index = start; index < end; index += 1) if (owners[index] < 0) owners[index] = owner;
  }
}

/** The name Word last saved a document under, from its document properties, or null. */
export function wordSaver(buffer) {
  try {
    const entry = readZip(buffer)?.get('docProps/core.xml');
    const xml = entry ? zipBytes(entry, LONGEST_CORE)?.toString('utf8') : null;
    const found = xml?.match(/<(?:[\w.-]+:)?lastModifiedBy\b[^>]*>([^<]*)<\/(?:[\w.-]+:)?lastModifiedBy>/);
    const name = found ? decodeEntities(found[1]).trim().slice(0, 120) : '';
    return name || null;
  } catch {
    return null;
  }
}

/** Whether a saver's name could tell this Mac's saves from another's. */
export const tellingSaver = (name) => Boolean(name) && !GENERIC_SAVERS.has(name.toLowerCase());

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (whole, name) => {
    const lower = name.toLowerCase();
    if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16));
    if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10));
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: '\'' }[lower] ?? whole;
  });
}

/** Stored runs with only the unverified ones kept: the pasted-at-once ones were seen by this Lasso. */
export function unverifiedOnly(stored) {
  if (!stored?.spans?.length) return null;
  const spans = stored.spans.filter((span) => stored.arrivals?.[span.a]?.kind !== 'burst');
  return spans.length ? { arrivals: stored.arrivals, spans } : null;
}
