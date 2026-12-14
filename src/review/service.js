// Reviews in The Loop: a folder's changes since it was last approved, the
// comments and suggested changes people leave on them, suggestions applied to
// the file, changes an AI makes when a person asks it with a backslash, which
// files were looked at, and the approval itself.
//
// Lasso writes a file only when a person applies a suggestion or asks an AI
// to make a change, and only text, code, CSV and .xlsx files; or when a
// person reverts a file, writing an earlier version of any kind back whole.
// A person's edit is recorded as theirs; an AI's as the AI's, with who asked
// and what. Nothing is written over a file that changed on disk since Lasso
// read it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { BoundedCache } from '../cache.js';
import { HttpError } from '../history/errors.js';
import { FolderReview, editedFiles, reviewRange, writable } from './folder-review.js';
import { EDIT_INSTRUCTIONS, cellEdits, editRequest, lineEdits, parseAnswer, suggestedText } from './ai-edit.js';
import { replaceLines, setDelimitedCell, setWorkbookCells } from './file-edits.js';
import { setLegacyWorkbookCells } from './legacy-workbook.js';
import { checkWritten } from './read-back.js';
import { ReviewRecords } from './records.js';
import { cellAddress, cellValue } from './sheet-diff.js';
import { fileSpots } from './spots.js';
import { findLine, linesOf } from './text-diff.js';
import { VALUE_WRITERS, valueWriter } from './writers.js';

/** A CSV, .xlsx or .xls with cells set: edits are { sheet, row, column, value }. */
function writeCells(file, bytes, edits) {
  if (file.fileType === 'table') return Buffer.from(edits.reduce((text, edit) => setDelimitedCell(text, edit, file.path), bytes.toString('utf8')), 'utf8');
  if (/\.xls$/i.test(file.path)) return setLegacyWorkbookCells(bytes, edits);
  return setWorkbookCells(bytes, edits);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
/** How pressing a review asked for by name can be. */
const PRIORITIES = ['low', 'medium', 'high'];
/** A name from an address, as the Invite People component makes one: "dana.kim@studio.co" is Dana Kim. */
export function nameFromEmail(email) {
  return email.split('@')[0].split(/[._-]+/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(' ');
}

/** The AI writer as history names it. */
export const CHATGPT = Object.freeze({ id: 'agent:chatgpt', displayName: 'ChatGPT', actorType: 'AI_AGENT' });
export const LONGEST_PROMPT = 4000;

export class ReviewService {
  /** @param {{ timeline: object, writing?: object, writers?: object[] }} context */
  constructor({ timeline, writing = null, writers = VALUE_WRITERS }) {
    this.timeline = timeline;
    this.db = timeline.db;
    this.writing = writing;
    this.writers = writers;
    this.records = new ReviewRecords({ db: this.db, timeline });
    this.reviews = new FolderReview({ db: this.db, timeline, records: this.records, writers });
    this.listCache = new BoundedCache({ maxEntries: 16 });
  }

  /** Fast revision tag for GET /api/reviews so unchanged 15 s polls avoid recomputing every folder review. */
  listTag(viewerId) {
    const projects = this.db.prepare(`SELECT id, name, current_snapshot_id FROM projects
      WHERE workspace_active = 1 AND current_snapshot_id IS NOT NULL ORDER BY id`).all();
    const threads = this.db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(created_at), '') AS c,
      SUM(CASE WHEN resolved_at IS NOT NULL THEN 1 ELSE 0 END) AS rc, COALESCE(MAX(resolved_at), '') AS r,
      SUM(CASE WHEN applied_at IS NOT NULL THEN 1 ELSE 0 END) AS ac, COALESCE(MAX(applied_at), '') AS a FROM review_threads`).get();
    const comments = this.db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(created_at), '') AS c,
      SUM(CASE WHEN approval_id IS NOT NULL THEN 1 ELSE 0 END) AS ac FROM review_comments`).get();
    const approvals = this.db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(approved_at), '') AS a,
      SUM(CASE WHEN undone_at IS NOT NULL THEN 1 ELSE 0 END) AS uc, COALESCE(MAX(undone_at), '') AS u FROM review_approvals`).get();
    const views = this.db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(viewed_at), '') AS v,
      COALESCE(MAX(content_hash), '') AS h FROM review_views WHERE actor_id = ?`).get(viewerId);
    const requests = this.db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(created_at), '') AS c,
      SUM(CASE WHEN approved_at IS NOT NULL THEN 1 ELSE 0 END) AS ac, COALESCE(MAX(approved_at), '') AS a,
      COALESCE(MAX(priority), '') AS p FROM review_requests`).get();
    const snoozes = this.db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(snoozed_at), '') AS s,
      COALESCE(MAX(until_at), '') AS u, SUM(CASE WHEN until_at IS NOT NULL THEN 1 ELSE 0 END) AS timed FROM review_snoozes`).get();
    // Only advance the tag every minute when a timed snooze exists that could expire.
    const timedBucket = (snoozes?.timed ?? 0) > 0 ? Math.floor(Date.now() / 60_000) : 0;
    const key = JSON.stringify([viewerId, projects, threads, comments, approvals, views, requests, snoozes, timedBucket]);
    return `"r-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 16)}"`;
  }

  /** Cached serialized payload for GET /api/reviews keyed by revision tag and viewer. */
  listJson(viewerId) {
    const tag = this.listTag(viewerId);
    const cached = this.listCache.get(viewerId);
    if (cached && cached.tag === tag) return cached;
    const json = Buffer.from(JSON.stringify({ folders: this.folders(viewerId), requests: this.requests() }));
    const entry = { tag, json };
    this.listCache.set(viewerId, entry);
    return entry;
  }

  /**
   * The switched-on folders, each with how much is waiting in its review and which files (the first that a review lists),
   * how many of those this person looked at, when it was approved, and its snooze while one holds.
   */
  folders(viewerId) {
    const snoozes = this.records.snoozes();
    return this.db.prepare(`SELECT id FROM projects WHERE workspace_active = 1 AND current_snapshot_id IS NOT NULL ORDER BY name COLLATE NOCASE`)
      .all().map(({ id }) => {
        const summary = this.reviews.summary(id, viewerId);
        return { directoryId: id, name: summary.name, state: summary.state, files: summary.files.length + summary.moreFiles,
          openThreads: summary.files.reduce((sum, file) => sum + file.openThreads, 0), pendingComments: summary.pendingComments,
          people: summary.people, at: summary.current.at, paths: summary.files.map((file) => file.path),
          viewed: summary.files.filter((file) => file.viewed && file.change !== 'removed').length,
          ...(summary.approval ? { approvedAt: summary.approval.at } : {}),
          ...holding(snoozes.get(`folder:${id}`), summary.current.at) };
      });
  }

  summary(projectId, viewerId) {
    return this.reviews.summary(projectId, viewerId);
  }

  file(projectId, filePath, viewerId) {
    const view = this.reviews.file(projectId, filePath, viewerId);
    if (!view) throw new HttpError(404, 'That file is not in this folder.');
    return view;
  }

  // MARK: Comments

  comment(projectId, { path: filePath, anchor, body, suggestion = null }, actorInput) {
    const project = this.timeline.getProject(projectId);
    if (!this.timeline.snapshotFile(project.currentSnapshotId, filePath)) throw new HttpError(404, 'That file is not in this folder.');
    const actor = this.records.actor(actorInput);
    const threadId = this.records.startThread(projectId, { path: filePath, anchor, snapshotId: project.currentSnapshotId, body, suggestion }, actor);
    return { threadId, file: this.file(projectId, filePath, actor.id) };
  }

  reply(threadId, { body, suggestion = null }, actorInput) {
    const actor = this.records.actor(actorInput);
    const thread = this.records.thread(threadId);
    this.records.addComment(threadId, { body, suggestion }, actor);
    return { file: this.file(thread.projectId, thread.path, actor.id) };
  }

  resolve(threadId, resolved, actorInput) {
    const actor = this.records.actor(actorInput);
    const thread = this.records.thread(threadId);
    this.records.resolve(threadId, resolved !== false, actor);
    return { file: this.file(thread.projectId, thread.path, actor.id) };
  }

  // MARK: Writing the file

  /** Writes `bytes` over the file as Lasso last read it, and records the change. */
  write(projectId, file, bytes, actor) {
    const project = this.timeline.getProject(projectId);
    const destination = this.timeline.assertWorkingFileUnchanged(project, file.path, file.contentHash);
    const temporary = `${destination}.lasso-review-${process.pid}-${Date.now()}.tmp`;
    fs.writeFileSync(temporary, bytes, { flag: 'wx' });
    fs.renameSync(temporary, destination);
    return this.timeline.capture(projectId, actor, { expectedSnapshotId: project.currentSnapshotId, source: 'DOCUMENT_CHANGE' });
  }

  /** The file with `after` written at a thread's place: a line, or a cell of a CSV, .xlsx or .xls. */
  edited(file, bytes, position, after) {
    if (position.line) return Buffer.from(replaceLines(bytes.toString('utf8'), [{ from: position.line, to: position.line, lines: after.split('\n') }]), 'utf8');
    return writeCells(file, bytes, [{ ...position, value: after }]);
  }

  /** Applies a thread's suggested change to the file, as the person's own edit. */
  apply(threadId, actorInput) {
    const actor = this.records.actor(actorInput);
    const thread = this.records.thread(threadId);
    const view = this.file(thread.projectId, thread.path, actor.id);
    const shown = view.threads.find((candidate) => candidate.id === threadId);
    if (!shown?.suggestion) throw new HttpError(400, 'This conversation has no suggested change.');
    if (shown.state === 'applied') return { file: view };
    const project = this.timeline.getProject(thread.projectId);
    const file = this.timeline.snapshotFile(project.currentSnapshotId, thread.path);
    if (shown.anchor?.kind === 'value' && valueWriter(this.writers, file)) return this.applyValue(thread, shown, file, actor);
    if (!writable(file)) {
      throw new HttpError(409, 'Lasso can’t write this kind of file. Make the change in its own app; once it is saved, the suggestion shows as applied.');
    }
    if (shown.anchor?.kind === 'file') {
      throw new HttpError(409, 'This suggestion is about the whole file, not one line or cell, so Lasso can\u2019t apply it. Reply starting with \\ to have ChatGPT make it.');
    }
    if (!shown.position) throw new HttpError(409, 'The place this was suggested for has changed since. Look at it again before applying.');
    const bytes = this.timeline.blobs.get(file.contentHash);
    const current = shown.position.line ? linesOf(bytes)[shown.position.line - 1] : cellValue(bytes, file.fileType, file.path, shown.position);
    if (shown.suggestion.before != null && current !== shown.suggestion.before) {
      throw new HttpError(409, `${shown.place ?? 'That place'} has changed since this was suggested. Look at it again before applying.`);
    }
    this.write(thread.projectId, file, this.edited(file, bytes, shown.position, shown.suggestion.after), actor);
    this.records.markApplied(threadId, actor);
    return { file: this.file(thread.projectId, thread.path, actor.id) };
  }

  /**
   * The new bytes of a file with a value note's part changed by its kind's
   * writer, read back to check that only that part changed.
   */
  writtenValue(file, bytes, part, before, after) {
    const writer = valueWriter(this.writers, file);
    if (!writer) throw new HttpError(409, 'Lasso can\u2019t write this kind of file. Make the change in its own app.');
    const edit = { objectId: part.objectId ?? null, spot: part.spot ?? null, place: part.place ?? null, label: part.label ?? null, before, after };
    const changed = writer.write(bytes, file, edit);
    checkWritten(file, bytes, changed, edit);
    return changed;
  }

  /** Applies a note on a part of a PDF, deck or drawing through its kind's writer, as the person's own edit. */
  applyValue(thread, shown, file, actor) {
    if (!shown.position) throw new HttpError(409, 'The part this was suggested for has changed since. Look at it again before applying.');
    if (shown.suggestion.before != null && shown.current !== shown.suggestion.before) {
      throw new HttpError(409, `${shown.place ?? 'That part'} has changed since this was suggested. Look at it again before applying.`);
    }
    const bytes = this.timeline.blobs.get(file.contentHash);
    const changed = this.writtenValue(file, bytes, shown.position, shown.current, shown.suggestion.after);
    this.write(thread.projectId, file, changed, actor);
    this.records.markApplied(thread.id, actor);
    return { file: this.file(thread.projectId, thread.path, actor.id) };
  }

  // MARK: Reverting

  /**
   * Writes a file back as it read before its first edit since the folder was
   * last approved, as the person's own edit, which takes it out of the review.
   * Any kind of file: its earlier bytes are written whole. The answer carries
   * what Undo needs, the folder's version the file was reverted from.
   */
  revert(projectId, { path: filePath } = {}, actorInput) {
    const actor = this.records.actor(actorInput);
    const project = this.timeline.getProject(projectId);
    const range = reviewRange(this.db, this.records, projectId);
    const entry = editedFiles(this.db, this.timeline, projectId, range.base, range.current)
      .find((candidate) => candidate.after.path === filePath);
    if (!entry) throw new HttpError(409, 'Only a file edited since the folder was last approved can be reverted.');
    const from = project.currentSnapshotId;
    this.write(projectId, entry.after, this.stored(entry.before), actor);
    return { review: this.summary(projectId, actor.id), undo: { path: filePath, snapshotId: from } };
  }

  /** Undoes a revert: writes the file back as it read at `snapshotId`, one of this folder's versions. */
  restore(projectId, { path: filePath, snapshotId } = {}, actorInput) {
    const actor = this.records.actor(actorInput);
    const project = this.timeline.getProject(projectId);
    const known = this.db.prepare('SELECT 1 FROM snapshots WHERE id = ? AND project_id = ?').get(String(snapshotId ?? ''), projectId);
    const version = known ? this.timeline.snapshotFile(snapshotId, filePath) : null;
    if (!version) throw new HttpError(404, 'That version of the file is not in this folder.');
    const current = this.timeline.snapshotFile(project.currentSnapshotId, filePath);
    if (!current) throw new HttpError(409, 'That file is no longer in the folder.');
    if (current.contentHash !== version.contentHash) this.write(projectId, current, this.stored(version), actor);
    return { review: this.summary(projectId, actor.id) };
  }

  /** A version's bytes, or why they can't be written back. */
  stored(file) {
    try {
      return this.timeline.blobs.get(file.contentHash);
    } catch (error) {
      if (error?.code === 'BLOB_RELEASED') throw new HttpError(409, 'Lasso no longer keeps that version of this file, so it can\u2019t be written back.');
      throw error;
    }
  }

  // MARK: Asking an AI

  /**
   * A backslash prompt: the AI writer makes the change at `anchor` (or the
   * thread's place), recorded as its edit, asked for by this person. For a
   * file Lasso cannot write, its change is left as a suggestion.
   */
  async ask(projectId, { path: filePath, anchor = null, prompt, threadId = null }, actorInput, signal) {
    const actor = this.records.actor(actorInput);
    const asked = String(prompt ?? '').replace(/^\s*\\\s*/, '').trim();
    if (!asked) throw new HttpError(400, 'Write what ChatGPT should do after the backslash.');
    if (asked.length > LONGEST_PROMPT) throw new HttpError(400, 'That prompt is too long.');
    if (!this.writing) throw new HttpError(503, 'No AI writer is set up on this Mac.');
    const project = this.timeline.getProject(projectId);
    const thread = threadId ? this.records.thread(threadId) : null;
    const target = thread?.path ?? filePath;
    const file = this.timeline.snapshotFile(project.currentSnapshotId, target);
    if (!file) throw new HttpError(404, 'That file is not in this folder.');
    const bytes = this.timeline.blobs.get(file.contentHash);
    const place = thread?.anchor ?? anchor ?? { kind: 'file' };
    // A line is asked about where it sits now.
    const here = place.kind === 'line' ? { ...place, line: findLine(linesOf(bytes), place) ?? place.line } : place;
    const canWrite = writable(file);
    const request = editRequest({ file, bytes, anchor: here, prompt: asked, writable: canWrite,
      conversation: (thread?.comments ?? []).map((comment) => ({ author: comment.author?.name ?? 'Someone', body: comment.body })) });
    const answer = parseAnswer(await this.writing.complete({ instructions: EDIT_INSTRUCTIONS, prompt: request.prompt, onlyProjectId: projectId, signal }));

    let suggestion;
    let summary;
    let changed = null;
    let pinned = place;
    if (request.format === 'lines') {
      const result = lineEdits(answer, request.context.lines);
      const [first] = [...result.edits].sort((left, right) => left.from - right.from);
      suggestion = { before: request.context.lines.slice(first.from - 1, first.to).join('\n'), after: first.lines.join('\n') };
      summary = result.summary;
      changed = Buffer.from(replaceLines(bytes.toString('utf8'), result.edits), 'utf8');
      // A prompt about the whole file is pinned to the first line it changed.
      if (!thread && place.kind === 'file' && first.lines.length) pinned = { kind: 'line', line: first.from, text: first.lines[0] };
    } else if (request.format === 'cells') {
      const result = cellEdits(answer, request.context);
      const [first] = result.edits;
      const before = cellValue(bytes, file.fileType, file.path, { sheet: first.sheet ?? request.context.grid.name, row: first.row, column: first.column });
      suggestion = { before, after: first.value, cell: cellAddress(first.sheet, first.row, first.column, request.context.csv) };
      summary = result.summary;
      changed = writeCells(file, bytes, result.edits);
      // A prompt about the whole file is pinned to the first cell it changed.
      if (!thread && place.kind === 'file') {
        pinned = { kind: 'cell', sheet: request.context.csv ? target : first.sheet, row: first.row, column: first.column, value: first.value };
      }
    } else {
      const result = suggestedText(answer);
      suggestion = { before: place.value ?? null, after: result.text };
      summary = result.summary;
      // A part of a file Lasso has a writer for is changed at once, like a line or a cell.
      if (place.kind === 'value' && valueWriter(this.writers, file)) {
        const resolved = !place.spot && place.objectId
          ? fileSpots(this.timeline.dependencies?.objectsAt(projectId) ?? [], target).find((spot) => spot.objectId === place.objectId)
          : null;
        const part = resolved ? { ...place, spot: resolved.spot, place: resolved.place ?? place.place, label: resolved.label ?? place.label } : place;
        changed = this.writtenValue(file, bytes, part, place.value ?? null, result.text);
      }
    }

    let executionId = null;
    if (changed) {
      // Proposed and applied at once: the person asked for it, and history keeps the version before.
      const execution = this.timeline.proposeAgentEdit(projectId, { agent: CHATGPT, initiatedBy: actor, path: target, bytes: changed,
        request: asked, baseSnapshotId: project.currentSnapshotId });
      this.timeline.approveAgentEdit(execution.id);
      executionId = execution.id;
    }
    const id = thread?.id ?? this.records.startThread(projectId, { path: target, anchor: pinned, snapshotId: project.currentSnapshotId,
      body: asked, prompt: asked }, actor);
    if (thread) this.records.addComment(id, { body: asked, prompt: asked }, actor);
    this.records.addComment(id, { body: summary, suggestion: { before: suggestion.before, after: suggestion.after },
      executionId, initiatedBy: actor }, CHATGPT);
    if (changed) this.records.markApplied(id, CHATGPT);
    return { threadId: id, file: this.file(projectId, target, actor.id) };
  }

  // MARK: Reviews asked for by name

  /** Asks for a review of files by name: a title, a note, and reviewers, who are recorded only. */
  request(projectId, { title = '', note = '', priority = 'medium', paths = [], reviewers = [] } = {}, actorInput) {
    const project = this.timeline.getProject(projectId);
    if (!PRIORITIES.includes(priority)) throw new HttpError(400, 'Priority is low, medium or high.');
    const files = [...new Set(Array.isArray(paths) ? paths.filter((item) => typeof item === 'string' && item) : [])];
    if (!files.length) throw new HttpError(400, 'Choose a file to review.');
    for (const filePath of files) {
      if (!this.timeline.snapshotFile(project.currentSnapshotId, filePath)) throw new HttpError(400, `${filePath} is not in this folder.`);
    }
    const people = [];
    for (const reviewer of Array.isArray(reviewers) ? reviewers : []) {
      const email = String(reviewer?.email ?? '').trim().toLowerCase();
      if (!EMAIL.test(email)) throw new HttpError(400, `${reviewer?.email ?? 'That'} is not an email address.`);
      if (people.some((person) => person.email === email)) continue;
      people.push({ email, name: String(reviewer?.name ?? '').trim() || nameFromEmail(email) });
    }
    const actor = this.records.actor(actorInput);
    const requestId = this.records.createRequest(projectId, { title: String(title ?? '').trim().slice(0, 200),
      note: String(note ?? '').trim().slice(0, 4000), priority, paths: files, reviewers: people }, actor);
    return { review: this.requestSummary(requestId, actor.id) };
  }

  /**
   * The reviews asked for in switched-on folders, each with how much is in it, which files, how pressing it is and who asked,
   * its note, its open conversations, when it was approved, and its snooze while one holds.
   */
  requests() {
    const snoozes = this.records.snoozes();
    const open = this.records.openThreadCounts();
    const saved = new Map();
    const lastSave = (projectId) => {
      if (!saved.has(projectId)) {
        saved.set(projectId, this.db.prepare(`SELECT s.created_at AS at FROM projects p JOIN snapshots s ON s.id = p.current_snapshot_id
          WHERE p.id = ?`).get(projectId)?.at ?? null);
      }
      return saved.get(projectId);
    };
    return this.records.requests().map((request) => ({ id: request.id, directoryId: request.projectId, number: request.number,
      title: request.title, state: request.approved ? 'approved' : 'open', files: request.paths.length, reviewers: request.reviewers,
      at: request.at, paths: [...request.paths], priority: request.priority, requestedBy: request.requestedBy,
      note: request.note ?? '', openThreads: request.paths.reduce((sum, filePath) => sum + (open.get(`${request.projectId}\u0000${filePath}`) ?? 0), 0),
      ...(request.approved ? { approvedAt: request.approved.at } : {}),
      ...holding(snoozes.get(`request:${request.id}`), lastSave(request.projectId)) }));
  }

  requestSummary(requestId, viewerId) {
    return this.reviews.requestSummary(this.records.request(requestId), viewerId);
  }

  approveRequest(requestId, actorInput) {
    const actor = this.records.actor(actorInput);
    this.records.request(requestId);
    this.records.setRequestApproved(requestId, actor);
    this.records.unsnooze([`request:${requestId}`]);
    return { review: this.requestSummary(requestId, actor.id) };
  }

  undoRequest(requestId, actorInput) {
    const actor = this.records.actor(actorInput);
    this.records.request(requestId);
    this.records.setRequestApproved(requestId, null);
    return { review: this.requestSummary(requestId, actor.id) };
  }

  // MARK: Looked at, approved

  viewed(projectId, filePath, viewed, actorInput) {
    const actor = this.records.actor(actorInput);
    const project = this.timeline.getProject(projectId);
    const file = this.timeline.snapshotFile(project.currentSnapshotId, filePath);
    this.records.setViewed(projectId, filePath, file?.contentHash ?? null, viewed !== false, actor);
    return { review: this.summary(projectId, actor.id) };
  }

  approve(projectId, actorInput) {
    const actor = this.records.actor(actorInput);
    const project = this.timeline.getProject(projectId);
    this.records.approve(projectId, project.currentSnapshotId, actor);
    this.records.unsnooze([`folder:${projectId}`]);
    return { review: this.summary(projectId, actor.id) };
  }

  undo(projectId, approvalId, actorInput) {
    const actor = this.records.actor(actorInput);
    this.records.undo(projectId, approvalId);
    return { review: this.summary(projectId, actor.id) };
  }

  // MARK: Snoozed

  /**
   * Puts reviews out of sight, as an inbox snoozes a conversation: until `until`, a time still to come, or with none
   * until their folder is next saved. Each review is { directoryId } for a folder's own or { requestId }. Answers with
   * the lists as they now stand.
   */
  snooze(reviews, until, actorInput) {
    const actor = this.records.actor(actorInput);
    if (until != null && !(Date.parse(until) > Date.now())) throw new HttpError(400, 'Snooze until a time still to come.');
    this.records.snooze(this.snoozable(reviews), until == null ? null : new Date(until).toISOString(), actor);
    return { folders: this.folders(actor.id), requests: this.requests() };
  }

  /** Brings snoozed reviews back now. */
  unsnooze(reviews, actorInput) {
    const actor = this.records.actor(actorInput);
    this.records.unsnooze(this.snoozable(reviews).map((review) => review.key));
    return { folders: this.folders(actor.id), requests: this.requests() };
  }

  /** The reviews named, as the snooze record keys them; each must exist. */
  snoozable(reviews) {
    const list = Array.isArray(reviews) ? reviews.slice(0, MAX_SNOOZED_AT_ONCE) : [];
    if (!list.length) throw new HttpError(400, 'Choose a review to snooze.');
    return list.map((review) => {
      if (typeof review?.requestId === 'string') {
        return { key: `request:${review.requestId}`, projectId: this.records.request(review.requestId).projectId };
      }
      if (typeof review?.directoryId === 'string') {
        this.timeline.getProject(review.directoryId);
        return { key: `folder:${review.directoryId}`, projectId: review.directoryId };
      }
      throw new HttpError(400, 'Choose a review to snooze.');
    });
  }
}

/** The most reviews one snooze takes. */
const MAX_SNOOZED_AT_ONCE = 500;

/**
 * A snooze while it still holds, as the lists give it: `{ snooze: { until, at } }`, or nothing once its time has
 * come or, for one held until the next save, once the folder was saved after it was set.
 */
function holding(snooze, lastSave, now = Date.now()) {
  if (!snooze) return {};
  const holds = snooze.until ? Date.parse(snooze.until) > now : !(Date.parse(lastSave) > Date.parse(snooze.at));
  return holds ? { snooze: { until: snooze.until, at: snooze.at } } : {};
}
