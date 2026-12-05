// Check a Document: the provenance report for a file, or each readable file
// of a folder, wherever it is on disk. Each file is answered as the Mac app's
// brackets are (`forPath`: Lasso's own record for a file in a followed
// folder, else the record a Word document carries and the links an AI cited
// in it), with what the file says of itself (who Word says saved it, the AI
// labels the lasso command reads), and how much of its text each owner
// holds: the author's own recorded writing, each AI by name, unverified
// words, words pasted at once, or, where nothing was recorded, no record.
// Words a followed file already held when Lasso first read it (its folder's
// first reading, or a file that appeared already written) have no record:
// only words added in saves Lasso heard since are the author's. Only what a
// record or the file itself says is counted; nothing is guessed from the
// words.

import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../history/errors.js';
import { readableKind, readableText, LONGEST_DOCUMENT, LONGEST_READABLE } from './readable-text.js';
import { aiLabels } from '../cli/ai-facts.js';
import { isOfficeFile, officeProperties, readZipParts } from '../cli/embedded-facts.js';
import { FRESH, carryForward } from './text-runs.js';
import { activityOf } from './document-activity.js';

/** The most files one check reports; a folder holding more says it was cut short. */
export const MOST_CHECKED_FILES = 200;
/** How deep a dropped folder is read. */
const MOST_FOLDER_DEPTH = 6;
/** Entries a folder's walk reads before it stops looking. */
const MOST_WALKED = 20_000;
const SKIPPED_FOLDERS = new Set(['node_modules', '__pycache__', '.git', '.Trash']);
const PACKAGES = /\.(app|bundle|framework|photoslibrary|xcodeproj|xcworkspace)$/i;

/** Owners in the order their shares are listed. */
const OWNER_ORDER = ['author', 'ai', 'unverified', 'pastedAtOnce', 'noRecord'];

/**
 * The report for each path (a file, or a folder read for its readable
 * files): { files: [report], truncated, limit }. A path that is not on disk
 * is listed as missing; when none is, the check is refused.
 */
export function checkDocuments(authorship, paths, { limit = MOST_CHECKED_FILES } = {}) {
  const wanted = targetsOf(paths);
  const listed = [];
  let truncated = false;
  let found = 0;
  for (const absolute of wanted) {
    let stats;
    try { stats = fs.statSync(absolute); } catch { listed.push({ absolute, missing: true }); continue; }
    found += 1;
    if (stats.isDirectory()) {
      const inside = readableFilesIn(absolute, limit - listed.length + 1);
      for (const file of inside) listed.push({ absolute: file });
    } else {
      listed.push({ absolute });
    }
    if (listed.length > limit) break;
  }
  if (!found) throw new HttpError(404, wanted.length === 1 ? `There is no file at ${wanted[0]}.` : 'None of those files is on disk.');
  if (listed.length > limit) {
    truncated = true;
    listed.length = limit;
  }
  return {
    files: listed.map((entry) => (entry.missing ? emptyReport(entry.absolute, 'missing') : reportFor(authorship, entry.absolute))),
    truncated,
    limit,
  };
}

/** The paths asked for, each absolute, at most a check's worth. */
function targetsOf(paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter((entry) => entry !== undefined && entry !== null);
  if (!list.length) throw new HttpError(400, 'Name a file or folder to check.');
  if (list.length > MOST_CHECKED_FILES) throw new HttpError(400, `Check at most ${MOST_CHECKED_FILES} files at once.`);
  return list.map((entry) => {
    if (typeof entry !== 'string' || !entry.trim() || !path.isAbsolute(entry)) {
      throw new HttpError(400, 'Each file to check is named by its full path.');
    }
    return path.resolve(entry);
  });
}

/** Readable files in a folder and the folders inside it, by path, at most `most`. */
function readableFilesIn(folder, most) {
  const found = [];
  let walked = 0;
  const visit = (directory, depth) => {
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    for (const entry of entries) {
      if (found.length >= most || walked >= MOST_WALKED) return;
      walked += 1;
      if (entry.name.startsWith('.') || entry.name.startsWith('~$')) continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (depth < MOST_FOLDER_DEPTH && !SKIPPED_FOLDERS.has(entry.name) && !PACKAGES.test(entry.name)) visit(full, depth + 1);
      } else if (entry.isFile() && readableKind(full)) {
        found.push(full);
      }
    }
  };
  visit(folder, 0);
  return found;
}

/** A row for a file Lasso could not answer for: missing from disk, or with no text to read. */
function emptyReport(absolute, status, extra = {}) {
  return {
    path: absolute, name: path.basename(absolute), kind: readableKind(absolute), status, supported: false,
    projectId: null, library: false, characters: null, shares: [], authored: [], aiShare: 0, noRecordShare: 0, pastedBlocks: 0, traceCount: 0,
    partial: false, record: { state: 'none', by: null, key: null, you: null, valid: null, writtenAt: null, unchanged: null },
    spans: [], marks: [], total: 0, unverified: [], unverifiedTotal: 0, pastedAtOnce: [], traces: [],
    properties: null, labels: null, activity: [], activityEarlier: 0, ...extra,
  };
}

/** One file's report. */
function reportFor(authorship, absolute) {
  const labels = aiLabels(absolute);
  const properties = propertiesOf(absolute);
  if (!readableKind(absolute)) {
    const record = recordOf(null, labels, authorship);
    return emptyReport(absolute, 'checked', { labels, properties, record, ...activityOf(authorship, { answer: null, record, properties }) });
  }
  const answer = authorship.forPath(absolute);
  const text = answer ? textOf(authorship, answer, absolute) : readFromDisk(absolute);
  const base = emptyReport(absolute, 'checked', { supported: text != null, labels, properties });
  const record = recordOf(answer, labels, authorship);
  if (text == null) return { ...base, record, ...activityOf(authorship, { answer, record, properties }) };
  const recorded = Boolean(answer?.projectId || answer?.carried?.valid);
  const author = answer?.carried?.valid ? answer.carried.by : authorship.identity.settings().name;
  const firstRead = answer?.projectId ? firstReadOf(authorship, answer, text) : null;
  const { shares, characters, authored } = sharesOf(text, answer, { recorded, author, unrecorded: firstRead?.ranges ?? [] });
  const total = (owner) => shares.filter((share) => owner.includes(share.owner)).reduce((sum, share) => sum + share.characters, 0);
  const of = (count) => (characters ? count / characters : 0);
  const nested = (parts) => parts.reduce((sum, part) => sum + (part.traces?.length ?? 0), 0);
  const fields = answer ?? {};
  const told = firstReadFact(firstRead, total(['noRecord']));
  return {
    ...base,
    ...pick(fields, ['spans', 'marks', 'total', 'unverified', 'unverifiedTotal', 'pastedAtOnce', 'traces']),
    ...(fields.carried ? { carried: fields.carried } : {}),
    projectId: fields.projectId ?? null,
    library: Boolean(fields.projectId),
    record,
    firstRead: told,
    characters,
    shares,
    authored,
    aiShare: of(total(['ai'])),
    noRecordShare: of(total(['unverified', 'noRecord'])),
    pastedBlocks: fields.pastedAtOnce?.length ?? 0,
    traceCount: (fields.traces?.length ?? 0) + nested(fields.unverified ?? []) + nested(fields.pastedAtOnce ?? []),
    // More parts than one answer lists: the shares count only those listed.
    partial: (fields.total ?? 0) > (fields.spans?.length ?? 0) || (fields.unverifiedTotal ?? 0) > (fields.unverified?.length ?? 0),
    ...activityOf(authorship, { answer, record, properties, firstRead: told }),
  };
}

function pick(source, keys) {
  return Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
}

/** The text the answer's offsets count in: the version Lasso keeps of a followed file, else the file on disk. */
function textOf(authorship, answer, absolute) {
  if (answer.projectId) {
    try {
      const project = authorship.timeline.getProject(answer.projectId);
      const file = project.currentSnapshotId ? authorship.timeline.snapshotFile(project.currentSnapshotId, answer.path) : null;
      if (file) return authorship.readable(file.contentHash, answer.path);
    } catch { /* a folder removed while it was asked */ }
  }
  return authorship.readOutside(absolute)?.text ?? readFromDisk(absolute);
}

function readFromDisk(absolute) {
  try {
    const most = readableKind(absolute) === 'document' ? LONGEST_DOCUMENT : LONGEST_READABLE;
    if (fs.statSync(absolute).size > most) return null;
    return readableText(fs.readFileSync(absolute), absolute);
  } catch {
    return null;
  }
}

/**
 * Where a followed file's current text still holds the words of the first
 * version Lasso keeps of it, which Lasso read whole and never saw written:
 * { at, whenFolderAdded, ranges: [{ start, end }] }, or null.
 */
function firstReadOf(authorship, answer, text) {
  try {
    const project = authorship.timeline.getProject(answer.projectId);
    const file = project.currentSnapshotId ? authorship.timeline.snapshotFile(project.currentSnapshotId, answer.path) : null;
    if (!file) return null;
    const first = authorship.db.prepare(`SELECT fc.content_hash_after AS hash, e.occurred_at AS at, e.source AS source
      FROM file_changes fc JOIN timeline_events e ON e.id = fc.event_id
      WHERE fc.project_file_id = ? AND fc.content_hash_after IS NOT NULL ORDER BY e.occurred_at ASC LIMIT 1`).get(file.projectFileId);
    const before = first ? authorship.readable(first.hash, answer.path) : null;
    if (before == null) return null;
    const owners = carryForward(before, text, new Int32Array(before.length).fill(FIRST_READ), FRESH);
    const ranges = [];
    for (let index = 0; index < owners.length; index += 1) {
      if (owners[index] !== FIRST_READ) continue;
      const last = ranges.at(-1);
      if (last && last.end === index) last.end = index + 1;
      else ranges.push({ start: index, end: index + 1 });
    }
    return { at: first.at, whenFolderAdded: first.source === 'IMPORT', ranges };
  } catch {
    // A folder removed while it was asked.
    return null;
  }
}

/**
 * The passages the author wrote (what no record gives anyone else, in a
 * file a record covers), in reading order: [{ start, end, text, by }]. Spaces
 * between two of the author's words keep them one passage.
 */
function authoredRuns(text, owners, by) {
  const runs = [];
  let start = -1;
  let end = -1;
  const close = () => { if (start !== -1) runs.push({ start, end, text: text.slice(start, end), by }); start = -1; };
  for (let index = 0; index < text.length; index += 1) {
    if (isSpace(text.charCodeAt(index))) continue;
    if (owners[index] !== -1) { close(); continue; }
    if (start === -1) start = index;
    end = index + 1;
  }
  close();
  return runs;
}

/** The first reading, told only while some of its words still have no record (an AI's record covering them all leaves nothing to say). */
function firstReadFact(firstRead, unrecorded) {
  if (!firstRead || !unrecorded) return null;
  return { at: firstRead.at, whenFolderAdded: firstRead.whenFolderAdded, characters: unrecorded };
}

/** The owner carried forward from the first version, in `firstReadOf`. */
const FIRST_READ = 0;

/** Who Word, Excel or PowerPoint says made and last saved the file. */
function propertiesOf(absolute) {
  if (!isOfficeFile(absolute)) return null;
  const parts = readZipParts(absolute, ['docProps/core.xml', 'docProps/app.xml']);
  if (!parts) return null;
  const read = officeProperties(parts.get('docProps/core.xml'), parts.get('docProps/app.xml'));
  return { createdBy: read?.createdBy ?? null, created: read?.created ?? null, lastSavedBy: read?.lastSavedBy ?? null,
    saved: read?.saved ?? null, app: read?.app ?? null };
}

/**
 * Whose record the file is answered from: 'signed' or 'invalid' for one a
 * Word document carries, 'library' for this Lasso's own of a followed file,
 * 'none' when there is none.
 */
function recordOf(answer, labels, authorship) {
  const carried = answer?.carried;
  if (carried) {
    return { state: carried.valid ? 'signed' : 'invalid', by: carried.by ?? null, key: carried.key ?? null, you: Boolean(carried.you),
      valid: Boolean(carried.valid), writtenAt: carried.writtenAt ?? null, unchanged: carried.unchanged ?? null };
  }
  const label = labels?.record ?? null;
  if (answer?.projectId) {
    const name = authorship.identity.settings().name;
    return { state: 'library', by: label?.by ?? name, key: null, you: !label || label.by === name,
      valid: label ? Boolean(label.valid) : null, writtenAt: label?.writtenAt ?? null, unchanged: null };
  }
  if (label) {
    return { state: label.valid ? 'signed' : 'invalid', by: label.by ?? null, key: null, you: null,
      valid: Boolean(label.valid), writtenAt: label.writtenAt ?? null, unchanged: null };
  }
  return { state: 'none', by: null, key: null, you: null, valid: null, writtenAt: null, unchanged: null };
}

const isSpace = (code) => code === 32 || (code >= 9 && code <= 13) || code === 160 || code === 0x2028 || code === 0x2029
  || code === 0xfeff || (code >= 0x2000 && code <= 0x200a) || code === 0x3000;

/**
 * How many of the text's visible characters each owner holds, and its
 * share: [{ owner, agentId, name, characters, share }], with the total.
 * What no part names is the author's when a record covers the file, and
 * has no record otherwise; `unrecorded` ranges have no record either way.
 */
export function sharesOf(text, answer, { recorded, author, unrecorded = [] }) {
  const owners = new Int32Array(text.length).fill(-1);
  const keys = [];
  const keyOf = (owner, agentId = null, name = null) => {
    const id = `${owner}:${agentId ?? ''}`;
    let index = keys.findIndex((entry) => entry.id === id);
    if (index === -1) index = keys.push({ id, owner, agentId, name }) - 1;
    return index;
  };
  const lay = (parts, index) => {
    for (const part of parts ?? []) {
      const start = Math.max(0, part.start ?? 0);
      const end = Math.min(text.length, part.end ?? 0);
      if (end > start) owners.fill(typeof index === 'function' ? index(part) : index, start, end);
    }
  };
  const agents = new Map((answer?.marks ?? []).map((mark) => [mark.id, mark.agent ?? { id: 'agent:ai', name: 'AI' }]));
  // Later layers win: an AI's record over the rest.
  lay(unrecorded, keyOf('noRecord', null, 'No record'));
  lay(answer?.pastedAtOnce, keyOf('pastedAtOnce', null, 'Pasted at once'));
  lay(answer?.unverified, keyOf('unverified', null, 'Unverified'));
  lay(answer?.spans, (span) => {
    const agent = agents.get(span.markId) ?? { id: 'agent:ai', name: 'AI' };
    return keyOf('ai', agent.id, agent.name);
  });
  const rest = recorded ? keyOf('author', null, author || 'Author') : keyOf('noRecord', null, 'No record');
  const counts = new Array(keys.length).fill(0);
  let characters = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (isSpace(text.charCodeAt(index))) continue;
    characters += 1;
    counts[owners[index] === -1 ? rest : owners[index]] += 1;
  }
  if (!characters) return { characters: 0, shares: [], authored: [] };
  const shares = keys.map((key, index) => ({ owner: key.owner, agentId: key.agentId, name: key.name, characters: counts[index],
    share: counts[index] / characters }))
    .filter((share) => share.characters > 0)
    .sort((a, b) => OWNER_ORDER.indexOf(a.owner) - OWNER_ORDER.indexOf(b.owner) || b.characters - a.characters);
  return { characters, shares, authored: recorded ? authoredRuns(text, owners, author || 'Author') : [] };
}
