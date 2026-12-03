// The AuthorshipService's side of text no AI record explains: words added
// where no Lasso was recording (unverified), words that appeared between two
// saves faster than anyone types (pasted at once), and links an AI cited.
// What is kept of the first two for a version, the names Word saves under on
// this Mac, and how all three are described to the Mac app, each only while
// its switch is on. Installed on AuthorshipService.

import fs from 'node:fs';
import { NOBODY } from './text-runs.js';
import { shapeSpans } from './span-shapes.js';
import { readableKind, readableText, LONGEST_DOCUMENT, LONGEST_READABLE } from './readable-text.js';
import { isWordDocument } from './record-stamps.js';
import { readCarried } from './carried-record.js';
import { textLinks, wordLinks } from './ai-links.js';
import { BURST, laySeen, readableSeen, tellingSaver, unseenOwner, unseenSpansOf, wordSaver } from './unseen-text.js';

/** Whether a file's links are looked for: Word documents and plain or Markdown text. */
const linkable = (filePath) => isWordDocument(filePath) || readableKind(filePath) === 'text';

/** The links an AI cited in a version, from its bytes and readable text. */
function linksIn(buffer, filePath, text) {
  if (text == null || !buffer) return [];
  if (isWordDocument(filePath)) return wordLinks(buffer, text);
  return readableKind(filePath) === 'text' ? textLinks(text) : [];
}

const inside = (span, parts) => parts.some((part) => span.s >= part.s && span.e <= part.e);
const overlaps = (span, parts) => parts.some((part) => span.s < part.e && span.e > part.s);
const describeLink = (link) => ({ agent: link.agent, evidence: link.evidence, host: link.host, address: link.address });

export const unrecordedMethods = {
  /** The unverified and pasted-at-once runs kept for a version: { arrivals, spans }, or null. */
  storedUnseen(projectFileId, contentHash) {
    if (!projectFileId || !contentHash) return null;
    const row = this.db.prepare('SELECT unseen_json FROM ai_spans WHERE project_file_id = ? AND content_hash = ?')
      .get(projectFileId, contentHash);
    if (!row?.unseen_json) return null;
    try {
      const stored = JSON.parse(row.unseen_json);
      return Array.isArray(stored?.spans) && stored.spans.length ? { arrivals: stored.arrivals ?? [], spans: stored.spans } : null;
    } catch {
      return null;
    }
  },

  /** The name Word saved a version under, or null. */
  saverOf(contentHash) {
    try { return wordSaver(this.timeline.blobs.get(contentHash)); } catch { return null; }
  },

  /** Whether Word on this Mac has saved under this name before. */
  savesHere(name) {
    if (!tellingSaver(name)) return false;
    return Boolean(this.db.prepare('SELECT 1 FROM word_local_savers WHERE name = ?').get(name));
  },

  learnSaver(name) {
    this.db.prepare(`INSERT INTO word_local_savers(name, seen_at) VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET seen_at = excluded.seen_at`).run(name, new Date().toISOString());
  },

  /** When the version of a file with this content was recorded, in ms, or null. */
  recordedAt(projectFileId, contentHash) {
    const row = this.db.prepare(`SELECT e.occurred_at FROM file_changes fc JOIN timeline_events e ON e.id = fc.event_id
      WHERE fc.project_file_id = ? AND fc.content_hash_after = ? ORDER BY e.occurred_at DESC LIMIT 1`).get(projectFileId, contentHash);
    const at = row ? Date.parse(row.occurred_at) : NaN;
    return Number.isFinite(at) ? at : null;
  },

  /** The links an AI cited in a version Lasso keeps, read once per version. */
  versionLinks(contentHash, filePath, text) {
    if (!contentHash || !linkable(filePath) || text == null) return [];
    const key = `links:${contentHash}`;
    if (this.carriedCache.has(key)) return this.carriedCache.get(key);
    let buffer = null;
    try { buffer = this.timeline.blobs.get(contentHash); } catch { /* a version no longer kept */ }
    return this.remember(key, linksIn(buffer, filePath, text));
  },

  /**
   * A file no folder holds, read from disk: { carried, text, links } for a
   * Word document carrying a record or holding links an AI cited, or a text
   * file holding such links; else null.
   */
  readOutside(absolute) {
    if (!linkable(absolute)) return null;
    let stat;
    try { stat = fs.statSync(absolute); } catch { return null; }
    const word = isWordDocument(absolute);
    if (!stat.isFile() || stat.size > (word ? LONGEST_DOCUMENT : LONGEST_READABLE)) return null;
    const key = `path:${absolute}:${stat.size}:${stat.mtimeMs}`;
    if (this.carriedCache.has(key)) return this.carriedCache.get(key);
    let buffer;
    try { buffer = fs.readFileSync(absolute); } catch { return null; }
    const text = readableText(buffer, absolute);
    const carried = word ? readCarried(buffer) : null;
    const links = linksIn(buffer, absolute, text);
    const read = carried || links.length ? { carried: carried ? { ...carried, savedBy: wordSaver(buffer) } : null, text, links } : null;
    return this.remember(key, read);
  },

  /** A stored arrival as the Mac app reads it: who Word says saved it, whose Lasso saw the document before, and when. */
  describeArrival(arrival) {
    const own = this.identity.ownKey()?.fingerprint ?? null;
    return {
      savedBy: typeof arrival?.savedBy === 'string' ? arrival.savedBy : null,
      after: typeof arrival?.after === 'string' ? arrival.after : null,
      afterYou: Boolean(own && arrival?.afterKey === own),
      at: typeof arrival?.at === 'string' ? arrival.at : null,
      seenAt: typeof arrival?.seenAt === 'string' ? arrival.seenAt : null,
    };
  },

  /** A pasted-at-once arrival as the Mac app reads it: how many words, how soon after the save before, and when. */
  describeBurst(arrival) {
    return {
      words: Number.isInteger(arrival?.words) ? arrival.words : 0,
      seconds: Number.isFinite(arrival?.seconds) ? Math.round(arrival.seconds) : null,
      at: typeof arrival?.at === 'string' ? arrival.at : null,
    };
  },

  /**
   * What the Mac app is told of text no AI record explains, each kind while
   * its switch is on: { unverified, unverifiedTotal, pastedAtOnce, traces }.
   * A cited link inside an unverified or pasted part is named on that part;
   * one inside what an AI's record says it wrote (`aiSpans`) is left out,
   * since the record already names the AI.
   */
  unrecordedOf(text, stored, { links = [], aiSpans = [] } = {}) {
    const settings = this.identity.settings();
    const none = { unverified: [], unverifiedTotal: 0, pastedAtOnce: [], traces: [] };
    if (text == null) return none;
    const arrivals = stored?.arrivals ?? [];
    const kept = (stored?.spans ?? []).filter((span) => span.s >= 0 && span.e <= text.length && span.s < span.e);
    const isBurst = (span) => arrivals[span.a]?.kind === 'burst';
    const unverified = settings.unverified ? kept.filter((span) => !isBurst(span)) : [];
    const pasted = settings.pastedAtOnce ? kept.filter(isBurst) : [];
    const cited = settings.chatgptLinks ? links.filter((link) => !overlaps(link, aiSpans)) : [];
    const shape = (spans) => shapeSpans(text, spans.map((span) => ({ s: span.s, e: span.e, m: null })))
      .map(({ markId, ...part }) => part);
    const nested = (span) => shape(cited.filter((link) => inside(link, [span])))
      .map((part, index) => ({ ...part, ...describeLink(cited.filter((link) => inside(link, [span]))[index]) }));
    const free = cited.filter((link) => !overlaps(link, [...unverified, ...pasted]));
    return {
      unverified: shape(unverified).map((part, index) => ({ ...part,
        arrival: this.describeArrival(arrivals[unverified[index].a]), traces: nested(unverified[index]) })),
      unverifiedTotal: unverified.length,
      pastedAtOnce: shape(pasted).map((part, index) => ({ ...part,
        burst: this.describeBurst(arrivals[pasted[index].a]), traces: nested(pasted[index]) })),
      traces: shape(free).map((part, index) => ({ ...part, ...describeLink(free[index]) })),
    };
  },

  /**
   * What a carried record leaves unverified in the document as it is now:
   * sentences the Lasso that signed it did not see, outside the AI's parts
   * it names (`located`). Null when the record says nothing of what it saw.
   */
  carriedUnseen(carried, text, located) {
    const seen = carried.payload.seen;
    if (!readableSeen(seen) || text == null) return null;
    const owners = new Int32Array(text.length).fill(NOBODY);
    for (const span of located) owners.fill(0, span.s, span.e);
    laySeen(text, owners, seen, { decides: (owner) => owner === NOBODY, seenOwner: NOBODY, unseen: unseenOwner(0) });
    const spans = unseenSpansOf(owners, text);
    if (!spans.length) return null;
    const arrival = { savedBy: carried.savedBy ?? null, after: carried.signer.name, afterKey: carried.signer.key,
      at: null, seenAt: typeof carried.payload.writtenAt === 'string' ? carried.payload.writtenAt : null };
    return { arrivals: [arrival], spans };
  },

  /**
   * Runs of words a save added that appeared faster than anyone types:
   * [{ s, e, words }] of `after`, from characters still FRESH in `owners`,
   * when the save came `elapsedMs` after the version before. Words that
   * were already in the file (a paragraph moved) are left out.
   */
  burstsOf(before, after, owners, elapsedMs, FRESH) {
    const runs = [];
    let index = 0;
    while (index < owners.length) {
      if (owners[index] !== FRESH) { index += 1; continue; }
      let end = index;
      while (end < owners.length && owners[end] === FRESH) end += 1;
      const last = runs.at(-1);
      if (last && /^\s*$/.test(after.slice(last.e, index))) last.e = end;
      else runs.push({ s: index, e: end });
      index = end;
    }
    const counted = runs.map((run) => {
      const text = after.slice(run.s, run.e).trim();
      const start = run.s + after.slice(run.s, run.e).indexOf(text);
      return { s: start, e: start + text.length, text, words: (text.match(/[\p{L}\p{N}_]+/gu) ?? []).length };
    });
    const total = counted.reduce((sum, run) => sum + run.words, 0);
    const minutes = Math.max(elapsedMs, 1000) / 60_000;
    if (total / minutes <= BURST.wordsPerMinute) return [];
    return counted.filter((run) => run.words >= BURST.words && !before.includes(run.text))
      .map(({ s, e, words }) => ({ s, e, words }));
  },
};
