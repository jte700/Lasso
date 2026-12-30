// A folder's review: the files someone edited since it was last approved,
// and the files someone has asked to be changed, as The Loop's review card
// shows them. Loading a folder puts nothing up for review, and neither does a
// capture of many files at once (a folder copied in or taken away, a sync, a
// checkout): an edit is a save that changed a file that was already there.
// Until a folder has been approved its review starts from when Lasso first
// read it. Once approved at its current version, the review shows what that
// approval covered, as approved, until the next edit starts a new one.
//
// Each file is shown the way its kind reads best: text and code line by line,
// workbooks and CSVs as grids of their changed cells, and the files Lasso
// reads into values (Word files, PDFs, decks) as the passages and values that
// changed. Comments sit beside the line, cell or passage they are pinned to.

import { BoundedCache } from '../cache.js';
import { isLandXmlContent } from '../dependencies/landxml-extraction.js';
import { isCodeType, isTextualType } from '../history/file-types.js';
import { MAX_FILES_PER_EVENT } from '../loop/history.js';
import { ooxmlHasText } from './ooxml-edit.js';
import { pdfHasText } from './pdf/text-edit.js';
import { cellAddress, cellValueInGrids, sheetDiff, sheetGrids } from './sheet-diff.js';
import { MAX_COMPARED_TEXT, MAX_SHOWN_LINES, findLine, lineDiff, linesOf } from './text-diff.js';
import { fileSpots } from './spots.js';
import { valueChanges } from './value-diff.js';
import { VALUE_WRITERS, valueWriter } from './writers.js';

/** Files one review lists; past these the review counts the rest. */
export const MAX_REVIEW_FILES = 60;
/** Rows of a sheet no one edited shown, to ask for a change in. */
const UNEDITED_ROWS = 40;

const VERBS = { ADDED: 'added', DELETED: 'removed', RENAMED: 'renamed', MOVED: 'moved', MODIFIED: 'edited' };

/** How a file's changes are shown: lines, a sheet's grid, values, or the file alone. */
export function viewKind(fileType) {
  if (fileType === 'spreadsheet' || fileType === 'table') return 'sheet';
  if (isTextualType(fileType)) return 'lines';
  if (['document', 'presentation', 'pdf', 'drawing'].includes(fileType)) return 'values';
  return 'file';
}

const CODE_TYPES = new Set(['json', 'yaml', 'notebook', 'xml']);
const isCode = (fileType) => isCodeType(fileType) || CODE_TYPES.has(fileType);

/** How a specific file is shown: LandXML .xml files as values, other .xml files as code lines. */
function fileViewKind(file, bytes) {
  if (file?.fileType === 'xml') return bytes && isLandXmlContent(bytes) ? 'values' : 'lines';
  return viewKind(file?.fileType);
}
/**
 * The part of a file a value note is on: the object it names, otherwise the
 * one at its place with its label, otherwise one that now reads as the note
 * suggested (a reworded passage is a new object once the change is in).
 */
function partFor(parts, thread) {
  const anchor = thread.anchor;
  const suggested = [...thread.comments].reverse().find((comment) => comment.suggestion)?.suggestion?.after;
  return (anchor.objectId && parts.find((part) => part.objectId === anchor.objectId))
    || parts.find((part) => part.place === anchor.place && part.label === anchor.label)
    || (suggested != null ? parts.find((part) => part.value === suggested) : null)
    || null;
}

/** Kinds Lasso writes itself when a suggestion is applied or an AI is asked: text, code, CSV, .xlsx cells and .xls numbers. */
export function writable(file) {
  if (!file) return false;
  if (file.fileType === 'spreadsheet') return /\.xlsx?$/i.test(file.path);
  return viewKind(file.fileType) === 'lines' || file.fileType === 'table' || file.fileType === 'xml';
}

/**
 * The versions a review spans: from `base` (exclusive) to `current`. `approved`
 * is the approval that covers `current`, when there is one.
 */
export function reviewRange(db, records, projectId) {
  const current = db.prepare(`SELECT s.id, s.version, s.created_at FROM projects p JOIN snapshots s ON s.id = p.current_snapshot_id
    WHERE p.id = ?`).get(projectId);
  const first = db.prepare('SELECT id, version, created_at FROM snapshots WHERE project_id = ? ORDER BY version LIMIT 1').get(projectId);
  const approvals = records.approvals(projectId);
  const approved = approvals[0] && approvals[0].version >= current.version ? approvals[0] : null;
  const from = approved ? approvals[1] ?? null : approvals[0] ?? null;
  const base = from ? { id: from.snapshotId, version: from.version, at: from.at, approval: from }
    : { id: first.id, version: first.version, at: first.created_at, approval: null };
  return { base, current: { id: current.id, version: current.version, at: current.created_at }, approved };
}

// A save that edited a file: not a folder's first reading, a re-read or Lasso writing its AI record into a
// document, and not a capture of many files at once.
const EDITING_SAVE = `e.source NOT IN ('IMPORT', 'REINDEX', 'AI_RECORD')
  AND (SELECT COUNT(*) FROM file_changes g WHERE g.event_id = e.id) <= ?
  AND EXISTS (SELECT 1 FROM file_changes m WHERE m.event_id = e.id AND m.change_type = 'MODIFIED')`;

// A folder's saves by version. CROSS JOIN reads those of a range, not every save the folder ever had.
const SAVES_IN_RANGE = `snapshots s
    CROSS JOIN timeline_events e ON e.resulting_snapshot_id = s.id AND e.project_id = s.project_id`;

/** Who saved edits in the range, and how many such saves there were. */
function savers(db, projectId, base, current) {
  const rows = db.prepare(`SELECT e.id, a.id AS actor_id, a.display_name, a.actor_type, i.id AS asker_id, i.display_name AS asker_name
    FROM ${SAVES_IN_RANGE} JOIN actors a ON a.id = e.actor_id
    LEFT JOIN actors i ON i.id = e.initiated_by_actor_id
    WHERE s.project_id = ? AND s.version > ? AND s.version <= ? AND ${EDITING_SAVE}
    ORDER BY s.version`).all(projectId, base.version, current.version, MAX_FILES_PER_EVENT);
  const people = new Map();
  for (const row of rows) {
    people.set(row.actor_id, { id: row.actor_id, name: row.display_name, type: row.actor_type,
      ...(row.asker_id ? { askedBy: { id: row.asker_id, name: row.asker_name } } : {}) });
  }
  return { saves: rows.length, people: [...people.values()] };
}

/** Who edited each file in the range, latest last, by the file's id. */
function editorsByFile(db, projectId, base, current) {
  const byFile = new Map();
  for (const row of db.prepare(`SELECT f.project_file_id, a.id, a.display_name, a.actor_type
      FROM ${SAVES_IN_RANGE} CROSS JOIN file_changes f ON f.event_id = e.id
      JOIN actors a ON a.id = e.actor_id
      WHERE s.project_id = ? AND s.version > ? AND s.version <= ? AND f.change_type = 'MODIFIED' AND ${EDITING_SAVE}
      ORDER BY s.version`).all(projectId, base.version, current.version, MAX_FILES_PER_EVENT)) {
    if (!row.project_file_id) continue;
    const list = byFile.get(row.project_file_id) ?? [];
    const editor = { id: row.id, name: row.display_name, type: row.actor_type };
    byFile.set(row.project_file_id, [...list.filter((known) => known.id !== editor.id), editor]);
  }
  return byFile;
}

/**
 * The files saves edited in the range, each with how it read just before its
 * first edit there and how it reads now, in path order. A file edited back to
 * how it was is not among them, and neither is one since removed.
 */
export function editedFiles(db, timeline, projectId, base, current) {
  const first = new Map();
  for (const row of db.prepare(`SELECT f.project_file_id, e.previous_snapshot_id
      FROM ${SAVES_IN_RANGE} CROSS JOIN file_changes f ON f.event_id = e.id
      WHERE s.project_id = ? AND s.version > ? AND s.version <= ? AND f.change_type = 'MODIFIED' AND f.project_file_id IS NOT NULL
        AND ${EDITING_SAVE}
      ORDER BY s.version`).all(projectId, base.version, current.version, MAX_FILES_PER_EVENT)) {
    if (!first.has(row.project_file_id)) first.set(row.project_file_id, row);
  }
  const files = [];
  for (const [fileId, row] of first) {
    const after = timeline.snapshotFileById(current.id, fileId);
    const before = row.previous_snapshot_id ? timeline.snapshotFileById(row.previous_snapshot_id, fileId) : null;
    if (!after || !before || after.contentHash === before.contentHash) continue;
    files.push({ change: 'MODIFIED', before, after });
  }
  return files.sort((left, right) => left.after.path.localeCompare(right.after.path));
}

export class FolderReview {
  /** @param {{ db, timeline, records: import('./records.js').ReviewRecords, writers?: object[] }} context */
  constructor({ db, timeline, records, writers = VALUE_WRITERS }) {
    this.db = db;
    this.timeline = timeline;
    this.records = records;
    this.writers = writers;
    this.meaningfulCache = new BoundedCache({ maxEntries: 512 });
  }

  /** A workbook saved again with no cell changed (Excel does on opening one) is not a change to review. */
  meaningful(projectId, range, entry) {
    if (entry.change !== 'MODIFIED' || viewKind(entry.after.fileType) !== 'sheet') return true;
    const cacheKey = `${entry.before.contentHash}\u0000${entry.after.contentHash}\u0000${entry.after.path}`;
    const cached = this.meaningfulCache.get(cacheKey);
    if (cached !== undefined) return cached;
    // Check recorded indexed object changes in SQL first to avoid parsing large .xlsx blobs when possible.
    const indexedChange = this.db.prepare(`
      SELECT 1 AS changed
      FROM object_changes c
      JOIN snapshots s ON s.id = c.snapshot_id
      LEFT JOIN scientific_object_versions a ON a.id = c.after_version_id
      LEFT JOIN scientific_object_versions b ON b.id = c.before_version_id
      WHERE s.project_id = ? AND s.version > ? AND s.version <= ?
        AND (a.path = ? OR b.path = ?)
        AND (c.kind != 'modified' OR a.value_text IS NOT b.value_text OR a.label IS NOT b.label)
      LIMIT 1
    `).get(projectId, range.base.version, range.current.version, entry.after.path, entry.after.path);
    if (indexedChange) {
      this.meaningfulCache.set(cacheKey, true);
      return true;
    }
    const read = (file) => this.timeline.blobs.get(file.contentHash);
    try {
      const diff = sheetDiff({ beforeBuffer: read(entry.before), afterBuffer: read(entry.after), fileType: entry.after.fileType, filePath: entry.after.path });
      const result = diff.counts.cells + diff.counts.rowsAdded + diff.counts.rowsRemoved > 0;
      this.meaningfulCache.set(cacheKey, result);
      return result;
    } catch (error) {
      if (error?.code === 'BLOB_RELEASED') return true;
      throw error;
    }
  }

  /**
   * The files a folder's review lists, with what each needs to draw its tab:
   * those edited, then those someone has asked to be changed and no one has
   * edited, while the request is open.
   */
  files(projectId, range, viewerId, existingThreads = null) {
    const viewed = this.records.viewed(projectId, viewerId);
    const threads = existingThreads ?? this.records.threads(projectId);
    const threadsByPath = new Map();
    for (const thread of threads) {
      let bucket = threadsByPath.get(thread.path);
      if (!bucket) { bucket = []; threadsByPath.set(thread.path, bucket); }
      bucket.push(thread);
    }
    const editors = editorsByFile(this.db, projectId, range.base, range.current);
    const edited = editedFiles(this.db, this.timeline, projectId, range.base, range.current)
      .filter((entry) => this.meaningful(projectId, range, entry));
    const listed = new Set(edited.map((entry) => entry.after.path));
    const requested = [...new Set(threads.filter((thread) => !thread.resolved && !thread.applied && !listed.has(thread.path))
      .map((thread) => thread.path))].sort((left, right) => left.localeCompare(right))
      .map((filePath) => this.timeline.snapshotFile(range.current.id, filePath))
      .filter(Boolean).map((file) => ({ change: 'UNCHANGED', before: file, after: file }));
    const all = [...edited, ...requested];
    const context = { viewed, threadsByPath, editors };
    return { total: all.length, requests: requested.length, threads, files: all.slice(0, MAX_REVIEW_FILES).map((entry) => this.tab(entry, context)) };
  }

  /** One file as its tab draws it: what happened to it, its comments, whether it was looked at. */
  tab(entry, { viewed, threadsByPath, editors }) {
    const file = entry.after ?? entry.before;
    const fileThreads = threadsByPath.get(file.path) ?? [];
    const open = fileThreads.filter((thread) => !thread.resolved && !thread.applied);
    let kind = viewKind(file.fileType);
    if (file.fileType === 'xml') {
      try { kind = fileViewKind(file, this.timeline.blobs.get(file.contentHash)); } catch { kind = 'lines'; }
    }
    return {
      path: file.path, previousPath: entry.change === 'RENAMED' || (entry.before && entry.before.path !== file.path) ? entry.before.path : null,
      fileId: file.projectFileId, fileType: file.fileType, change: VERBS[entry.change] ?? entry.change.toLowerCase(), kind,
      contentHash: entry.after?.contentHash ?? null,
      viewed: entry.after ? viewed.get(file.path) === entry.after.contentHash : viewed.has(file.path),
      comments: fileThreads.reduce((sum, thread) => sum + thread.comments.length, 0),
      openThreads: open.length,
      editors: editors.get(file.projectFileId) ?? [],
    };
  }

  /**
   * A review asked for by name: its files as the folder's review shows them,
   * those edited since the folder was last approved with their changes and
   * the rest whole, to be looked at ("review"); its title, note and reviewers.
   */
  requestSummary(request, viewerId) {
    const projectId = request.projectId;
    const project = this.timeline.getProject(projectId);
    const range = reviewRange(this.db, this.records, projectId);
    const threads = this.records.threads(projectId);
    const threadsByPath = new Map();
    for (const thread of threads) {
      let bucket = threadsByPath.get(thread.path);
      if (!bucket) { bucket = []; threadsByPath.set(thread.path, bucket); }
      bucket.push(thread);
    }
    const context = { viewed: this.records.viewed(projectId, viewerId), threadsByPath,
      editors: editorsByFile(this.db, projectId, range.base, range.current) };
    const pathSet = new Set(request.paths);
    const edited = new Map(editedFiles(this.db, this.timeline, projectId, range.base, range.current)
      .filter((entry) => pathSet.has(entry.after.path) && this.meaningful(projectId, range, entry))
      .map((entry) => [entry.after.path, entry]));
    const files = request.paths.flatMap((filePath) => {
      const entry = edited.get(filePath);
      if (entry) return [this.tab(entry, context)];
      const file = this.timeline.snapshotFile(range.current.id, filePath);
      return file ? [this.tab({ change: 'REVIEW', before: file, after: file }, context)] : [];
    });
    const { saves, people } = savers(this.db, projectId, range.base, range.current);
    const pending = threads.filter((thread) => pathSet.has(thread.path)).flatMap((thread) => thread.comments)
      .filter((comment) => comment.pending && comment.author.id === viewerId).length;
    return {
      directoryId: projectId, name: project.name,
      requestId: request.id, number: request.number, title: request.title, note: request.note, priority: request.priority, reviewers: request.reviewers,
      requestedBy: request.requestedBy, requestedAt: request.at,
      state: request.approved ? 'approved' : 'open',
      base: { version: range.base.version, at: range.base.at, approvedBy: range.base.approval?.by ?? null },
      current: { version: range.current.version, at: range.current.at },
      saves, people, pendingComments: pending, requests: 0,
      approval: request.approved ? { id: request.id, at: request.approved.at, by: request.approved.by, comments: 0 } : null,
      files, moreFiles: 0,
    };
  }

  /** A folder's review: its range, who changed what, its files and its approval. */
  summary(projectId, viewerId) {
    const project = this.timeline.getProject(projectId);
    const range = reviewRange(this.db, this.records, projectId);
    const { files, total, requests, threads } = this.files(projectId, range, viewerId);
    const { saves, people } = savers(this.db, projectId, range.base, range.current);
    // A comment is pending for the person who wrote it, until their approval sends it.
    const pending = threads.flatMap((thread) => thread.comments)
      .filter((comment) => comment.pending && comment.author.id === viewerId).length;
    return {
      directoryId: projectId, name: project.name,
      state: range.approved ? 'approved' : files.length ? 'open' : 'empty',
      base: { version: range.base.version, at: range.base.at, approvedBy: range.base.approval?.by ?? null },
      current: { version: range.current.version, at: range.current.at },
      saves, people, pendingComments: pending, requests,
      approval: range.approved ? { id: range.approved.id, at: range.approved.at, by: range.approved.by, comments: range.approved.comments } : null,
      files, moreFiles: Math.max(0, total - files.length),
    };
  }

  /** One file of a folder's review: what changed in it, drawn for its kind, and its comments. */
  file(projectId, filePath, viewerId) {
    const range = reviewRange(this.db, this.records, projectId);
    const entry = editedFiles(this.db, this.timeline, projectId, range.base, range.current)
      .find((candidate) => candidate.after.path === filePath);
    const after = entry ? entry.after : this.timeline.snapshotFile(range.current.id, filePath);
    const before = entry ? entry.before : after;
    const file = after ?? before;
    if (!file) return null;
    const read = (side) => {
      if (!side) return null;
      try { return this.timeline.blobs.get(side.contentHash); } catch (error) {
        if (error?.code === 'BLOB_RELEASED') return null;
        throw error;
      }
    };
    const kind = fileViewKind(file, read(after));
    const threads = this.records.threads(projectId, filePath);
    const view = {
      path: file.path, previousPath: before && before.path !== file.path ? before.path : null, fileId: file.projectFileId,
      fileType: file.fileType, change: entry ? VERBS[entry.change] : 'unchanged', kind, code: kind === 'lines' && isCode(file.fileType),
      contentHash: after?.contentHash ?? null, writable: (kind !== 'values' && writable(after)) || (kind === 'values' && Boolean(valueWriter(this.writers, after))),
      viewed: after ? this.records.viewed(projectId, viewerId).get(file.path) === after.contentHash : false,
      size: { before: before?.size ?? null, after: after?.size ?? null },
      lines: null, sheet: null, values: null, valueCount: 0, spots: null,
    };
    const placed = [];
    if (kind === 'lines') {
      const [beforeBytes, afterBytes] = [entry ? read(before) : read(after), read(after)];
      if ((beforeBytes?.length ?? 0) <= MAX_COMPARED_TEXT && (afterBytes?.length ?? 0) <= MAX_COMPARED_TEXT) {
        const now = linesOf(afterBytes);
        for (const thread of threads) {
          // A line rewritten by its own suggestion is found by the words it was given.
          const suggested = [...thread.comments].reverse().find((comment) => comment.suggestion)?.suggestion?.after;
          const line = thread.anchor?.kind !== 'line' ? null : findLine(now, thread.anchor)
            ?? (suggested != null ? findLine(now, { line: thread.anchor.line, text: suggested.split('\n')[0] }) : null);
          placed.push({ thread, position: line ? { line } : null, place: line ? `Line ${line}` : thread.anchor?.kind === 'line' ? `Line ${thread.anchor.line}` : null,
            current: line ? now[line - 1] : null });
        }
        // A file no one edited is shown whole, so a line of it can be asked to change.
        const pinned = entry ? new Set(placed.map((item) => item.position?.line).filter(Boolean))
          : new Set(Array.from({ length: Math.min(now.length, MAX_SHOWN_LINES) }, (_, index) => index + 1));
        view.lines = lineDiff(entry ? linesOf(beforeBytes) : now, now, pinned);
      }
    } else if (kind === 'sheet') {
      const [beforeBytes, afterBytes] = [entry ? read(before) : read(after), read(after)];
      const csv = file.fileType === 'table';
      const grids = afterBytes ? sheetGrids(afterBytes, file.fileType, file.path) : [];
      for (const thread of threads) {
        const anchor = thread.anchor;
        const found = anchor?.kind === 'cell' && grids.length ? cellValueInGrids(grids, file.fileType, anchor) : null;
        placed.push({ thread, position: found !== null && anchor?.kind === 'cell' ? { sheet: anchor.sheet, row: anchor.row, column: anchor.column } : null,
          place: anchor?.kind === 'cell' ? cellAddress(anchor.sheet, anchor.row, anchor.column, csv) : null, current: found });
      }
      const pinned = new Set(placed.filter((item) => item.position).map((item) => `${item.position.sheet}\u0000${item.position.row}`));
      // A sheet no one edited shows its first rows, so a cell of it can be asked to change.
      if (!entry) {
        for (const grid of grids) {
          for (const row of grid.rowNumbers.slice(0, UNEDITED_ROWS)) pinned.add(`${grid.name}\u0000${row}`);
        }
      }
      view.sheet = sheetDiff({ beforeBuffer: beforeBytes, afterBuffer: afterBytes,
        beforeGrids: entry ? null : grids, afterGrids: grids,
        fileType: file.fileType, filePath: file.path, pinned });
    } else if (kind === 'values') {
      if (entry) {
        const { values, count } = valueChanges(this.db, projectId, file.path, range.base.version, range.current.version);
        view.values = values;
        view.valueCount = count;
      }
      // Every part of the file as it reads now, so a note can sit on any of them.
      view.spots = after ? fileSpots(this.timeline.dependencies?.objectsForPath(projectId, file.path) ?? [], file.path) : [];
      const parts = [
        ...(view.values ?? []).filter((value) => value.after != null)
          .map((value) => ({ objectId: value.objectId, place: value.place, label: value.label, value: value.after, spot: value.spot })),
        ...view.spots,
      ];
      let afterBytes;
      const bytesNow = () => { if (afterBytes === undefined) afterBytes = read(after); return afterBytes; };
      const hasDirectWords = (spot, text) => {
        if (!text) return false;
        const bytes = bytesNow();
        if (!bytes) return false;
        if (file.fileType === 'pdf') return pdfHasText(bytes, spot?.page ?? null, spot?.bbox ?? null, text);
        if (file.fileType === 'document' || file.fileType === 'presentation') return ooxmlHasText(bytes, file, spot ?? null, text);
        return false;
      };
      for (const thread of threads) {
        const match = thread.anchor?.kind === 'value' ? partFor(parts, thread) : null;
        if (match) {
          placed.push({ thread, position: { place: match.place, label: match.label, objectId: match.objectId, spot: match.spot },
            place: match.place ?? thread.anchor?.place ?? null, current: match.value });
          continue;
        }
        // Words highlighted directly on a PDF, Word or deck page that Lasso's passage reader did not index as an object.
        if (thread.anchor?.kind === 'value' && thread.anchor.value) {
          const suggested = [...thread.comments].reverse().find((comment) => comment.suggestion)?.suggestion?.after ?? null;
          const spot = thread.anchor.spot ?? null;
          if (suggested != null && hasDirectWords(spot, suggested)) {
            placed.push({ thread, position: { place: thread.anchor.place ?? null, label: thread.anchor.label ?? null, objectId: null, spot },
              place: thread.anchor.place ?? null, current: suggested });
            continue;
          }
          if (hasDirectWords(spot, thread.anchor.value)) {
            placed.push({ thread, position: { place: thread.anchor.place ?? null, label: thread.anchor.label ?? null, objectId: null, spot },
              place: thread.anchor.place ?? null, current: thread.anchor.value });
            continue;
          }
        }
        placed.push({ thread, position: null, place: thread.anchor?.place ?? null, current: null });
      }
    }
    for (const thread of threads) if (!placed.some((item) => item.thread === thread)) placed.push({ thread, position: null, place: null, current: null });
    view.threads = placed.map(({ thread, position, place, current }) => this.shownThread(thread, position, place, current, viewerId));
    return view;
  }

  /** A thread as the card draws it, with whether its suggestion is in the file now. */
  shownThread(thread, position, place, current, viewerId) {
    const suggestion = [...thread.comments].reverse().find((comment) => comment.suggestion)?.suggestion ?? null;
    // A suggestion counts as applied once the file reads as it suggested, however that came about.
    const inFile = suggestion && current != null && current === suggestion.after;
    const applied = thread.applied ?? (inFile ? { at: null, by: null, saved: true } : null);
    const state = applied ? 'applied' : thread.resolved ? 'resolved' : position || thread.anchor?.kind === 'file' ? 'open' : 'outdated';
    const comments = thread.comments.map((comment) => ({ ...comment, pending: comment.pending && comment.author.id === viewerId }));
    return { ...thread, comments, applied, state, position, place: thread.anchor?.kind === 'file' ? null : place, current: current ?? null,
      suggestion, pending: comments.some((comment) => comment.pending) };
  }
}
