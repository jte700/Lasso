// The Loop: Lasso's native library window. One read gives it every
// directory with its files, two weeks of changes, the share links you made and
// the ones you received, the sources that need review, and how files connect.
// It only reads; the one thing it records is that a file was looked at.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BoundedCache } from '../cache.js';
import { HttpError } from '../history/errors.js';
import { isWholeFile } from '../dependencies/file-reference.js';
import { keyLinesInFile } from '../sharing/key-lines.js';
import { offeredShareScopes } from '../sharing/object-share.js';
import { activityScore, addCounts, EMPTY_COUNTS, latestTime, normalizedActivity } from './activity.js';
import { changeDetail } from './change-detail.js';
import { recentHistory } from './history.js';
import { MAX_SCANNED_BYTES, SCANNED_TEXT_TYPES, sourceKind } from './kinds.js';
import { addNameEdges, edgeCollector, edgeLink, mentionTargets } from './network.js';
import { directoryReviewItems, linkDetail, linkReviewItems, readingReviewItems, shareReviewItems } from './review.js';
import { cellChanges, spreadsheetView } from './sheets.js';
import { passageChanges } from './passages.js';
import { fileNamesIn, shareLinksIn } from './text-links.js';

// How many of a file's versions the sheet view's version menu lists.
const MAX_FILE_VERSIONS = 20;

/** Files listed in one read. Past this the window says the list is partial. */
export const MAX_LOOP_SOURCES = 25_000;
/** Needs Review items sent inline in /api/loop; the rest page through /api/loop/review. */
export const MAX_LOOP_REVIEW = 500;
/** Visits closer together than this count once, as recommendation usage does. */
export const VISIT_SESSION_MS = 30 * 60 * 1000;
// Share links expire and the history window moves, so a read is rebuilt at
// least this often even when nothing else changed.
const REFRESH_BUCKET_MS = 10 * 60 * 1000;
const MAX_OUTGOING_LINKS = 300;
const MAX_RECEIVED_LINKS = 300;

/** Allocates `total` source slots fairly across `directories` so one huge folder cannot starve the rest. */
export function fairDirectoryBudgets(directories, total = MAX_LOOP_SOURCES) {
  const counts = directories.map((directory) => Math.max(0, directory.fileCount ?? 0));
  const sum = counts.reduce((acc, n) => acc + n, 0);
  if (sum <= total || !directories.length) return counts.map(() => total);
  const budgets = new Array(directories.length).fill(0);
  let remaining = total;
  let active = directories.map((_, index) => index).filter((index) => counts[index] > 0);
  while (remaining > 0 && active.length > 0) {
    const share = Math.max(1, Math.floor(remaining / active.length));
    const nextActive = [];
    for (const index of active) {
      if (remaining <= 0) break;
      const need = counts[index] - budgets[index];
      const give = Math.min(need, share, remaining);
      budgets[index] += give;
      remaining -= give;
      if (budgets[index] < counts[index]) nextActive.push(index);
    }
    if (nextActive.length === active.length && remaining < active.length) {
      for (const index of nextActive) {
        if (remaining <= 0) break;
        budgets[index] += 1;
        remaining -= 1;
      }
      break;
    }
    active = nextActive;
  }
  return budgets;
}

/** What a link carries, as the card names it: the value, else its label, else the words linked. */
const linkedWords = (dependency) => dependency.source?.valueText || dependency.source?.label || dependency.spanText || null;
const iso = (milliseconds) => (Number.isFinite(milliseconds) && milliseconds > 0 ? new Date(milliseconds).toISOString() : null);

/** An overview's tag: the same revision key always gives the same tag. */
function tagOf(key) {
  return `"${crypto.createHash('sha256').update(key).digest('base64url').slice(0, 24)}"`;
}

export class LoopService {
  constructor({ timeline, dependencies, terminal, workspace, objectShares = null, now = () => Date.now() }) {
    this.timeline = timeline;
    this.dependencies = dependencies;
    this.terminal = terminal;
    this.workspace = workspace;
    this.objectShares = objectShares;
    this.db = timeline.db;
    this.now = now;
    this.cache = null;
    // Part of every tag, so a cache filled by an earlier server, perhaps an
    // earlier build that left out fields this one sends, is never told it
    // still holds the library.
    this.started = crypto.randomUUID();
    // What a text file links to and names never changes for the same bytes.
    this.texts = new BoundedCache({ maxEntries: 50_000 });
    // Legacy per-file creation dates for snapshots recorded before birthtime_ms was persisted.
    this.births = new BoundedCache({ maxEntries: 50_000 });
    this.folderBirths = new BoundedCache({ maxEntries: 1_024 });
    this.lastActiveReview = [];
    this.lastDismissedReview = [];
    /**
     * How a directory's current copy of a worksheet shows `value` in the cell
     * `anchor` names ("18,400"), or null; one format per file, whichever
     * version a caption is about.
     */
    this.shownValue = (directoryId, filePath, anchor, value) => {
      const project = directoryId ? this.timeline.getProject(directoryId) : null;
      const file = project?.currentSnapshotId ? this.timeline.snapshotFile(project.currentSnapshotId, filePath) : null;
      return file ? this.dependencies.shownCellValue(file.path, file.contentHash, anchor, value) : null;
    };
    /** `values` ({ field: value }) as the worksheet shows them, keeping only those it shows otherwise. */
    this.shownValues = (directoryId, filePath, anchor, values) => Object.fromEntries(Object.entries(values)
      .map(([field, value]) => [field, this.shownValue(directoryId, filePath, anchor, value)]).filter(([, shown]) => shown));
  }

  overview() {
    return this.current().value;
  }

  /**
   * The overview with a tag that changes whenever it does, so the Mac app's
   * polls can be answered "not modified" without sending it again.
   */
  current() {
    const key = this.revisionKey();
    // A visit marks the cache stale without changing the key: the window that
    // made it counts it itself, and a window opened afresh is sent it.
    if (this.cache?.key !== key || this.cache.stale) {
      const value = this.build();
      const json = Buffer.from(JSON.stringify(value));
      this.cache = { key, value, json, tag: tagOf(key) };
    }
    return this.cache;
  }

  /** The tag `current()` would send, worked out without building the overview. */
  currentTag() {
    return tagOf(this.revisionKey());
  }

  /** Changes whenever anything the overview shows could have changed. */
  revisionKey() {
    const signature = this.db.prepare(`SELECT
      (SELECT COUNT(*) || ':' || COALESCE(MAX(last_used_at_ms), 0) FROM recommendation_usage) AS usage,
      (SELECT COUNT(*) || ':' || COALESCE(MAX(revoked_at), '') FROM object_share_grants) AS shares,
      (SELECT COUNT(*) || ':' || COALESCE(MAX(revoked_at), '') FROM dependency_share_grants) AS dependency_shares,
      (SELECT COUNT(*) FROM claim_dependency_versions) AS links,
      (SELECT COUNT(*) || ':' || COALESCE(MAX(detected_at), '') FROM index_failures WHERE resolved_at IS NULL) AS failures,
      (SELECT COUNT(*) || ':' || COALESCE(MAX(dismissed_at), '') FROM loop_dismissed_notifications) AS dismissed
    `).get();
    return [this.started, this.workspace.revision(), ...Object.values(signature),
      Math.floor(this.now() / REFRESH_BUCKET_MS)].join('#');
  }

  dismissedMap() {
    return new Map(this.db.prepare('SELECT item_id, fingerprint FROM loop_dismissed_notifications')
      .all().map((row) => [row.item_id, row.fingerprint]));
  }

  dismissNotifications(input) {
    const raw = Array.isArray(input?.items) ? input.items
      : Array.isArray(input?.itemIds) ? input.itemIds.map((id) => ({ id }))
      : typeof input?.itemId === 'string' ? [{ id: input.itemId, fingerprint: input.fingerprint }] : [];
    const items = raw
      .map((entry) => (typeof entry === 'string' ? { id: entry, fingerprint: '' }
        : { id: entry?.id, fingerprint: typeof entry?.fingerprint === 'string' ? entry.fingerprint : '' }))
      .filter((entry) => typeof entry.id === 'string' && entry.id.length > 0 && entry.id.length <= 512);
    if (!items.length) throw new HttpError(400, 'Choose one or more notifications to dismiss.');
    const timestamp = new Date(this.now()).toISOString();
    const stmt = this.db.prepare(`INSERT INTO loop_dismissed_notifications (item_id, fingerprint, dismissed_at)
      VALUES (?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET fingerprint = excluded.fingerprint, dismissed_at = excluded.dismissed_at`);
    for (const item of items) stmt.run(item.id, item.fingerprint, timestamp);
    this.cache = null;
    return { dismissed: items.length };
  }

  restoreNotifications(input = {}) {
    if (input?.all) {
      const result = this.db.prepare('DELETE FROM loop_dismissed_notifications').run();
      this.cache = null;
      return { restored: Number(result.changes) };
    }
    const ids = Array.isArray(input?.itemIds) ? input.itemIds
      : typeof input?.itemId === 'string' ? [input.itemId] : [];
    const valid = ids.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 512);
    if (!valid.length) throw new HttpError(400, 'Choose one or more dismissed notifications to restore.');
    const stmt = this.db.prepare('DELETE FROM loop_dismissed_notifications WHERE item_id = ?');
    let restored = 0;
    for (const id of valid) restored += Number(stmt.run(id).changes);
    this.cache = null;
    return { restored };
  }

  reviewPage({ offset = 0, limit = 100, kind = null, query = '', includeDismissed = false } = {}) {
    this.current();
    const start = Math.max(0, Number.isFinite(Number(offset)) ? Math.trunc(Number(offset)) : 0);
    const pageLimit = Math.min(500, Math.max(1, Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 100));
    const q = String(query ?? '').trim().toLowerCase();
    const pool = includeDismissed ? [...this.lastActiveReview, ...this.lastDismissedReview] : this.lastActiveReview;
    const filtered = pool.filter((item) => {
      if (kind && item.kind !== kind) return false;
      if (!q) return true;
      return (item.path ?? '').toLowerCase().includes(q)
        || (item.title ?? '').toLowerCase().includes(q)
        || (item.detail ?? '').toLowerCase().includes(q);
    });
    const items = filtered.slice(start, start + pageLimit);
    return { items, total: filtered.length, offset: start, limit: pageLimit,
      hasMore: start + items.length < filtered.length,
      dismissedCount: this.lastDismissedReview.length };
  }

  /** Lightweight summary payload (directories + counts) with its own ETag. */
  summary() {
    const { value, tag } = this.current();
    if (!this.cache.summaryJson) {
      const payload = {
        generatedAt: value.generatedAt,
        directories: value.directories,
        counts: {
          sources: value.sources.length,
          sourcesTruncated: value.sourcesTruncated,
          review: value.review.length,
          reviewTotal: value.reviewTotal ?? value.review.length,
          reviewTruncated: Boolean(value.reviewTruncated),
          dismissedReview: value.dismissedReviewCount ?? 0,
          history: value.history.length,
          outgoing: value.links?.outgoing?.length ?? 0,
          received: value.links?.received?.length ?? 0,
          edges: value.network?.edges?.length ?? 0,
        },
      };
      this.cache.summaryJson = Buffer.from(JSON.stringify(payload));
      this.cache.summaryTag = `"s-${tag.slice(1, -1)}"`;
    }
    return { json: this.cache.summaryJson, tag: this.cache.summaryTag };
  }

  /** Paginated sources slice, optionally scoped to one directory and search query. */
  sourcesPage({ directory = null, query = '', offset = 0, limit = 100 } = {}) {
    const { value } = this.current();
    const start = Math.max(0, Number.isFinite(Number(offset)) ? Math.trunc(Number(offset)) : 0);
    const pageLimit = Math.min(500, Math.max(1, Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 100));
    const q = String(query ?? '').trim().toLowerCase();
    let pool = value.sources;
    if (directory) {
      const dir = value.directories.find((entry) => entry.id === directory);
      // If this directory's files were truncated in the global 25k overview, filter and
      // slice its manifest rows first so only the requested page is mapped and stat'd.
      if (dir && dir.listedCount < dir.fileCount) {
        const listedById = new Map(value.sources.filter((s) => s.directoryId === directory).map((s) => [s.id, s]));
        const all = this.timeline.snapshotFiles(dir.snapshotId);
        const matched = q ? all.filter((file) => {
          const name = path.posix.basename(file.path).toLowerCase();
          return name.includes(q) || file.path.toLowerCase().includes(q);
        }) : all;
        const pageFiles = matched.slice(start, start + pageLimit);
        const mapped = this.mapDirectoryFiles(dir, pageFiles).map((file) => listedById.get(file.id) ?? {
          ...file, lastUsedAt: null, counts: EMPTY_COUNTS, activeShares: 0, activity: 0,
        });
        return { items: mapped, total: matched.length, offset: start, limit: pageLimit, hasMore: start + mapped.length < matched.length };
      } else {
        pool = value.sources.filter((source) => source.directoryId === directory);
      }
    }
    const filtered = q ? pool.filter((source) => (source.name ?? '').toLowerCase().includes(q)
      || (source.path ?? '').toLowerCase().includes(q)) : pool;
    const items = filtered.slice(start, start + pageLimit);
    return { items, total: filtered.length, offset: start, limit: pageLimit, hasMore: start + items.length < filtered.length };
  }

  /** Paginated Recent Changes history slice. */
  historyPage({ directory = null, offset = 0, limit = 50 } = {}) {
    const { value } = this.current();
    const start = Math.max(0, Number.isFinite(Number(offset)) ? Math.trunc(Number(offset)) : 0);
    const pageLimit = Math.min(500, Math.max(1, Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 50));
    const pool = directory ? value.history.filter((entry) => entry.directoryId === directory) : value.history;
    const items = pool.slice(start, start + pageLimit);
    return { items, total: pool.length, offset: start, limit: pageLimit, hasMore: start + items.length < pool.length };
  }

  /** Paginated outgoing shares or received links slice. */
  linksPage({ tab = 'outgoing', offset = 0, limit = 100 } = {}) {
    const { value } = this.current();
    const start = Math.max(0, Number.isFinite(Number(offset)) ? Math.trunc(Number(offset)) : 0);
    const pageLimit = Math.min(500, Math.max(1, Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 100));
    const pool = tab === 'received' ? (value.links?.received ?? []) : (value.links?.outgoing ?? []);
    const items = pool.slice(start, start + pageLimit);
    return { tab: tab === 'received' ? 'received' : 'outgoing', items, total: pool.length,
      offset: start, limit: pageLimit, hasMore: start + items.length < pool.length };
  }

  /** Scoped network payload (single directory or top connected files). */
  networkView({ directory = null, maxFiles = 80 } = {}) {
    const { value } = this.current();
    const cap = Math.min(500, Math.max(10, Number.isFinite(Number(maxFiles)) ? Math.trunc(Number(maxFiles)) : 80));
    const directories = directory ? value.directories.filter((entry) => entry.id === directory) : value.directories;
    const dirIds = new Set(directories.map((entry) => entry.id));
    const candidateSources = directory
      ? value.sources.filter((source) => dirIds.has(source.directoryId))
      : value.sources;
    const candidateIds = new Set(candidateSources.map((source) => source.id));
    const allEdges = value.network?.edges ?? [];
    const scopedEdges = allEdges.filter((edge) => candidateIds.has(edge.from) && candidateIds.has(edge.to));
    const connected = new Set();
    for (const edge of scopedEdges) { connected.add(edge.from); connected.add(edge.to); }
    const picked = (connected.size ? candidateSources.filter((s) => connected.has(s.id)) : candidateSources)
      .sort((a, b) => b.activity - a.activity)
      .slice(0, cap);
    const pickedIds = new Set(picked.map((source) => source.id));
    return {
      directories,
      sources: picked,
      edges: scopedEdges.filter((edge) => pickedIds.has(edge.from) && pickedIds.has(edge.to)),
      truncated: candidateSources.length > picked.length,
    };
  }

  build() {
    const now = this.now();
    const state = this.workspace.state();
    const directories = this.directoryRows(state);
    const budgets = fairDirectoryBudgets(directories, MAX_LOOP_SOURCES);
    let remaining = MAX_LOOP_SOURCES;
    let truncated = false;
    const files = [];
    for (let index = 0; index < directories.length; index += 1) {
      const directory = directories[index];
      const cap = Math.min(budgets[index], remaining);
      const { listed, hadMore } = this.filesOf(directory, cap);
      files.push(...listed);
      remaining -= listed.length;
      if (hadMore) truncated = true;
    }
    const fileIds = new Set(files.map((file) => file.id));
    const byPath = new Map(files.map((file) => [`${file.directoryId}\u0000${file.path}`, file]));
    const fileIdAt = (directoryId, filePath) => byPath.get(`${directoryId}\u0000${filePath}`)?.id ?? null;

    const counts = new Map();
    const lastUsed = new Map();
    const count = (id, name, amount = 1) => {
      if (!id) return;
      counts.set(id, addCounts(counts.get(id) ?? EMPTY_COUNTS, { [name]: amount }));
    };
    const used = (id, time) => { if (id) lastUsed.set(id, latestTime(lastUsed.get(id), time)); };
    for (const row of this.usageRows()) {
      count(row.project_file_id, row.kind === 'accept' ? 'tabs' : 'opens', row.sessions);
      used(row.project_file_id, row.last_used);
    }
    for (const row of this.db.prepare('SELECT project_file_id, visit_count, last_visited_at_ms FROM source_visits').all()) {
      count(row.project_file_id, 'visits', row.visit_count);
      used(row.project_file_id, row.last_visited_at_ms);
    }

    const network = edgeCollector();
    const outgoing = this.outgoingLinks(directories, fileIdAt);
    // Every link counts toward how used a file is; only working ones mark it as shared now.
    const activeShares = new Map();
    for (const share of outgoing) {
      count(share.fileId, 'shares');
      used(share.fileId, share.createdAt);
      if (share.fileId && share.status === 'active') activeShares.set(share.fileId, (activeShares.get(share.fileId) ?? 0) + 1);
    }
    const dependencies = this.currentDependencies(directories);
    for (const dependency of dependencies) {
      const sourceId = fileIdAt(dependency.source.projectId ?? dependency.projectId, dependency.source.path);
      count(sourceId, 'references');
      const documentId = fileIdAt(dependency.projectId, dependency.documentPath);
      network.add(documentId, sourceId, 'link', 1, { from: documentId, text: linkedWords(dependency) },
        edgeLink(linkDetail(dependency, fileIdAt), (value, anchor) => this.shownValue(
          dependency.source.projectId ?? dependency.projectId, dependency.source.path, anchor, value)));
    }
    for (const row of this.db.prepare(`SELECT DISTINCT project_file_id, document_project_file_id
      FROM recommendation_document_usage`).all()) {
      if (fileIds.has(row.project_file_id) && fileIds.has(row.document_project_file_id)) {
        network.add(row.project_file_id, row.document_project_file_id, 'used-in', 1,
          { from: row.project_file_id, text: null });
      }
    }
    const received = this.receivedLinks(files, network);
    addNameEdges(network, files);

    const scores = new Map(files.map((file) => [file.id, activityScore(counts.get(file.id))]));
    const activity = normalizedActivity(scores);
    const sources = files.map((file) => ({
      ...file,
      lastUsedAt: lastUsed.get(file.id) ?? null,
      counts: counts.get(file.id) ?? EMPTY_COUNTS,
      activeShares: activeShares.get(file.id) ?? 0,
      activity: activity.get(file.id) ?? 0,
    }));

    const directoryScores = new Map(directories.map((directory) => [directory.id, 0]));
    for (const file of sources) directoryScores.set(file.directoryId, directoryScores.get(file.directoryId) + scores.get(file.id));
    const directoryActivity = normalizedActivity(directoryScores);
    const byDirectory = new Map(directories.map((directory) => [directory.id, []]));
    for (const file of sources) byDirectory.get(file.directoryId).push(file);
    const summarized = directories.map((directory) => {
      const own = byDirectory.get(directory.id);
      return {
        ...directory,
        listedCount: own.length,
        lastEditedAt: latestTime(own.map((file) => file.modifiedAt)),
        lastUsedAt: latestTime(own.map((file) => file.lastUsedAt).filter(Boolean)),
        activity: directoryActivity.get(directory.id) ?? 0,
      };
    });

    const allReview = [
      ...directoryReviewItems(directories),
      ...linkReviewItems(dependencies, fileIdAt, this.shownValue),
      ...directories.filter((directory) => directory.active && directory.available)
        .flatMap((directory) => readingReviewItems(directory.id, this.terminal.indexing.failures(directory.id), fileIdAt)),
      ...shareReviewItems(outgoing),
    ];
    const dismissed = this.dismissedMap();
    const activeReview = [];
    const dismissedReview = [];
    for (const item of allReview) {
      const fingerprint = dismissed.get(item.id);
      if (fingerprint !== undefined && (fingerprint === '' || fingerprint === (item.detail ?? ''))) {
        dismissedReview.push({ ...item, dismissed: true });
      } else {
        activeReview.push(item);
      }
    }
    this.lastActiveReview = activeReview;
    this.lastDismissedReview = dismissedReview;

    const history = recentHistory(this.db, directories.map((directory) => directory.id), now, { shown: this.shownValue });
    return {
      generatedAt: new Date(now).toISOString(),
      truncated: truncated || remaining <= 0,
      directories: summarized,
      sources,
      history: history.entries.map((entry) => ({ ...entry, fileId: fileIds.has(entry.fileId) ? entry.fileId : null })),
      historyTruncated: history.truncated,
      links: { outgoing: outgoing.slice(0, MAX_OUTGOING_LINKS), received: received.slice(0, MAX_RECEIVED_LINKS) },
      review: activeReview.slice(0, MAX_LOOP_REVIEW),
      reviewTotal: activeReview.length,
      reviewTruncated: activeReview.length > MAX_LOOP_REVIEW,
      dismissedReviewCount: dismissedReview.length,
      network: { edges: network.edges() },
    };
  }

  /** Work directories, then connected apps, each with its current version. */
  directoryRows(state) {
    const projects = new Map(this.workspace.projects().map((project) => [project.id, project]));
    const added = new Map(this.db.prepare('SELECT id, created_at FROM projects').all().map((row) => [row.id, row.created_at]));
    const folders = state.directories.filter((directory) => !directory.pending && directory.currentSnapshotId)
      .map((directory) => ({
        id: directory.id, name: directory.name, rootPath: directory.rootPath, kind: 'folder', symbol: null,
        active: Boolean(directory.active), available: directory.available !== false,
        offline: directory.availability === 'offline', snapshotId: directory.currentSnapshotId,
        fileCount: directory.fileCount ?? 0, issue: directory.issue?.message ?? directory.error ?? null,
        createdAt: this.folderBirth(directory) ?? added.get(directory.id) ?? null, addedAt: added.get(directory.id) ?? null,
      }));
    const apps = (state.connections ?? []).filter((connection) => projects.get(connection.projectId)?.currentSnapshotId)
      .map((connection) => {
        const project = projects.get(connection.projectId);
        return {
          id: project.id, name: connection.name, rootPath: project.rootPath, kind: 'app', symbol: connection.symbol ?? null,
          provider: connection.provider, cloud: connection.kind === 'cloud',
          active: Boolean(connection.active), available: connection.available !== false, offline: false,
          snapshotId: project.currentSnapshotId, fileCount: connection.itemCount ?? 0,
          issue: connection.issue?.message ?? null, createdAt: added.get(project.id) ?? null, addedAt: added.get(project.id) ?? null,
        };
      });
    return [...folders, ...apps];
  }

  folderBirth(directory) {
    if (!directory.available || directory.availability === 'offline') return null;
    const key = `${directory.id}:${directory.rootPath}`;
    const cached = this.folderBirths.get(key);
    if (cached !== undefined) return cached;
    let birth = null;
    try { birth = iso(fs.statSync(directory.rootPath).birthtimeMs); } catch { birth = null; }
    this.folderBirths.set(key, birth);
    return birth;
  }

  filesOf(directory, budget) {
    if (budget <= 0) return { listed: [], hadMore: (directory.fileCount ?? 0) > 0 };
    const all = this.timeline.snapshotFiles(directory.snapshotId);
    const hadMore = all.length > budget;
    const files = hadMore ? all.slice(0, budget) : all;
    return { listed: this.mapDirectoryFiles(directory, files), hadMore };
  }

  /** Maps a slice of snapshot file records into Loop source entries without re-statting unchanged files. */
  mapDirectoryFiles(directory, files) {
    if (!files.length) return [];
    const firstSeen = new Map();
    if (files.length <= 400) {
      const ids = files.map((file) => file.projectFileId);
      // The + keeps SQLite from reading every file the folder has.
      const rows = this.db.prepare(`SELECT id, created_at FROM project_files WHERE +project_id = ?
        AND id IN (${ids.map(() => '?').join(',')})`).all(directory.id, ...ids);
      for (const row of rows) firstSeen.set(row.id, row.created_at);
    } else {
      for (const row of this.db.prepare('SELECT id, created_at FROM project_files WHERE project_id = ?').all(directory.id)) {
        firstSeen.set(row.id, row.created_at);
      }
    }
    const births = this.birthTimes(directory, files);
    return files.map((file) => ({
      id: file.projectFileId,
      directoryId: directory.id,
      path: file.path,
      name: path.posix.basename(file.path),
      kind: sourceKind(file.path, file.fileType),
      fileType: file.fileType,
      // Whether Lasso makes a share link for it at all.
      shareable: offeredShareScopes(file.path).length > 0,
      size: file.size,
      contentHash: file.contentHash,
      modifiedAt: iso(file.mtimeMs),
      // Prefer birthtime persisted during scanning; otherwise legacy disk cache or first-seen date.
      createdAt: (file.birthtimeMs ? iso(file.birthtimeMs) : null) ?? births.get(file.path) ?? firstSeen.get(file.projectFileId) ?? null,
    }));
  }

  birthTimes(directory, files) {
    // Nothing is remembered while the folder is out of reach, so its real
    // dates are read once it is back rather than after its next change.
    if (!directory.available || directory.offline) return new Map();
    const births = new Map();
    // Cap synchronous legacy fallback statSync calls per build so folders scanned
    // before birthtime_ms was persisted never freeze the server for thousands of files.
    let statBudget = 500;
    for (const file of files) {
      if (file.birthtimeMs) continue;
      const cacheKey = `${directory.id}:${file.projectFileId}:${file.mtimeMs}`;
      const cached = this.births.get(cacheKey);
      if (cached !== undefined) {
        if (cached) births.set(file.path, cached);
        continue;
      }
      if (statBudget <= 0) continue;
      statBudget -= 1;
      try {
        const birth = iso(fs.statSync(path.join(directory.rootPath, file.path)).birthtimeMs);
        this.births.set(cacheKey, birth ?? '');
        if (birth) births.set(file.path, birth);
      } catch {
        // Moved since it was recorded; the first-seen date stands in.
        this.births.set(cacheKey, '');
      }
    }
    return births;
  }

  usageRows() {
    return this.db.prepare(`SELECT project_file_id, kind, COUNT(*) AS sessions, MAX(last_used_at_ms) AS last_used
      FROM recommendation_usage GROUP BY project_file_id, kind`).all();
  }

  currentDependencies(directories) {
    return directories.flatMap((directory) => {
      try {
        return this.dependencies.currentDependencies(directory.id)
          .map((dependency) => ({ ...dependency, projectId: directory.id }));
      } catch { return []; }
    });
  }

  /** Share links made from this Mac, newest first, each tied to its file. */
  outgoingLinks(directories, fileIdAt) {
    const base = this.objectShares?.baseUrl().replace(/\/+$/, '') ?? '';
    return directories.flatMap((directory) => this.terminal.graph.shares(directory.id, {
      includeRevoked: true, includeExpired: true, limit: MAX_OUTGOING_LINKS,
    })
      .map((share) => ({
        id: share.id, token: share.token, kind: share.kind,
        url: share.url.startsWith('/') ? `${base}${share.url}` : share.url,
        directoryId: directory.id, path: share.path, fileId: fileIdAt(directory.id, share.path),
        name: share.fileName, locator: share.locator ?? null, scope: share.scope ?? 'DOCUMENT',
        status: share.status, drifted: Boolean(share.drifted),
        sharedValue: share.sharedValue ?? null, currentValue: share.currentValue ?? null,
        ...this.shownValues(directory.id, share.path, share.anchor, { sharedDisplay: share.sharedValue, currentDisplay: share.currentValue }),
        documentPath: share.documentPath ?? null,
        createdAt: share.createdAt, expiresAt: share.expiresAt, revokedAt: share.revokedAt,
      })))
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
  }

  /**
   * Share links someone else made that arrived in an indexed file: a mail
   * item from a connected app, a note, a document. Reading text files for
   * them also finds which other files each one names.
   */
  receivedLinks(files, network) {
    const own = new Set(this.db.prepare(`SELECT token FROM object_share_grants
      UNION SELECT token FROM dependency_share_grants`).all().map((row) => row.token));
    const filesByName = new Map();
    for (const file of files) {
      const name = file.name.toLowerCase();
      if (!filesByName.has(name)) filesByName.set(name, []);
      filesByName.get(name).push(file);
    }
    const scanned = files.filter((file) => SCANNED_TEXT_TYPES.has(file.fileType) && file.size <= MAX_SCANNED_BYTES);
    // Warm in-memory text link cache in batch from SQLite so restarts skip reading/decompressing text blobs.
    const missingHashes = [...new Set(scanned.map((file) => file.contentHash).filter((hash) => hash && !this.texts.get(hash)))];
    for (let offset = 0; offset < missingHashes.length; offset += 400) {
      const batch = missingHashes.slice(offset, offset + 400);
      const rows = this.db.prepare(`SELECT content_hash, links_json, names_json FROM loop_text_links
        WHERE content_hash IN (${batch.map(() => '?').join(',')})`).all(...batch);
      for (const row of rows) {
        try {
          this.texts.set(row.content_hash, { links: JSON.parse(row.links_json), names: JSON.parse(row.names_json) });
        } catch { /* re-parse below */ }
      }
    }
    const received = [];
    for (const file of scanned) {
      const found = this.textLinks(file.contentHash);
      for (const link of found.links) {
        if (own.has(link.token)) continue;
        received.push({ id: `${file.id}:${link.token}`, url: link.url, token: link.token,
          directoryId: file.directoryId, path: file.path, fileId: file.id, receivedAt: file.modifiedAt });
      }
      for (const name of found.names) {
        for (const target of mentionTargets(filesByName, name, file)) {
          network.add(file.id, target.id, 'mention', 1, { from: file.id, text: name });
        }
      }
    }
    return received.sort((left, right) => String(right.receivedAt).localeCompare(String(left.receivedAt)));
  }

  textLinks(contentHash) {
    const cached = this.texts.get(contentHash);
    if (cached) return cached;
    let text = '';
    try { text = this.timeline.blobs.get(contentHash)?.toString('utf8') ?? ''; } catch { /* unreadable copy: nothing found */ }
    const found = { links: shareLinksIn(text), names: fileNamesIn(text) };
    this.texts.set(contentHash, found);
    try {
      this.db.prepare('INSERT OR REPLACE INTO loop_text_links(content_hash, links_json, names_json) VALUES (?, ?, ?)')
        .run(contentHash, JSON.stringify(found.links), JSON.stringify(found.names));
    } catch { /* read-only or closing database */ }
    return found;
  }

  /** Counts one look at a file, once per half hour however often it is clicked. */
  recordVisit(input) {
    const { project, file } = this.currentFile(input);
    const time = Math.trunc(this.now());
    this.db.prepare(`INSERT INTO source_visits (project_id, project_file_id, visit_count, last_visited_at_ms)
      VALUES (?, ?, 1, ?)
      ON CONFLICT(project_id, project_file_id) DO UPDATE SET
        visit_count = visit_count + CASE WHEN excluded.last_visited_at_ms - last_visited_at_ms >= ? THEN 1 ELSE 0 END,
        last_visited_at_ms = MAX(last_visited_at_ms, excluded.last_visited_at_ms)`)
      .run(project.id, file.projectFileId, time, VISIT_SESSION_MS);
    if (this.cache) this.cache.stale = true;
    const row = this.db.prepare('SELECT visit_count, last_visited_at_ms FROM source_visits WHERE project_id = ? AND project_file_id = ?')
      .get(project.id, file.projectFileId);
    return { fileId: file.projectFileId, visits: row.visit_count, lastVisitedAt: iso(row.last_visited_at_ms) };
  }

  /**
   * The indexed object that stands for a whole file, which a share link pins,
   * and the lines of the file that look like a key, for the share card to warn of.
   */
  shareTarget(input) {
    const { project, file } = this.currentFile(input);
    const rows = this.timeline.objectVersions.forPath(project.currentSnapshotId, file.path);
    const objects = rows.map((row) => this.dependencies.mappedObject(row, project.currentSnapshotId));
    const chosen = objects.find(isWholeFile) ?? objects[0];
    if (!chosen) throw new HttpError(404, 'Lasso hasn’t indexed anything in this file, so it can’t make a share link for it.');
    return { projectId: project.id, objectId: chosen.id, versionId: chosen.versionId ?? null,
      label: chosen.name ?? chosen.label ?? file.path, path: file.path,
      keyLines: keyLinesInFile(file.path, this.timeline.blobs.get(file.contentHash)) };
  }

  /**
   * One Recent Changes row opened: who recorded it, the versions it went
   * between, and what changed inside the file (change-detail.js).
   */
  change(input) {
    return changeDetail({ db: this.db, timeline: this.timeline, shown: this.shownValue }, input?.id);
  }

  /**
   * A workbook's cells as Lasso reads them, for the sheet view: the current
   * version, or the one `input.version` names. Also the file's versions,
   * newest first, for the viewer's version menu, and the cells the shown
   * version changed, each with what it was.
   */
  sheet(input) {
    const { project, file: current } = this.currentFile(input);
    const all = this.fileVersions(project.id, current.projectFileId);
    // The menu lists the newest; an older version it names can still be opened.
    const versions = all.slice(0, MAX_FILE_VERSIONS)
      .map((version) => ({ ...version, available: this.timeline.blobs.has(version.contentHash) }));
    const chosen = input?.version ? all.find((version) => version.snapshotId === input.version) : all[0];
    if (input?.version && !chosen) throw new HttpError(404, 'Lasso has no such version of this file.');
    const file = chosen ? this.timeline.snapshotFileById(chosen.snapshotId, current.projectFileId) ?? current : current;
    const content = this.timeline.blobs.get(file.contentHash);
    if (!content) throw new HttpError(404, 'Lasso no longer has a copy of this file.');
    return { ...spreadsheetView(content), version: chosen?.snapshotId ?? null,
      versions: versions.map(({ contentHash, ...version }) => version),
      changes: chosen ? cellChanges(this.db, chosen.snapshotId, file.path,
        (anchor, value) => this.dependencies.shownCellValue(file.path, file.contentHash, anchor, value)) : [] };
  }

  /**
   * The passages of a text or PDF file that its latest version changed, each
   * with what it was, for the viewer to tint: { version, changes }.
   */
  passages(input) {
    const { project, file } = this.currentFile(input);
    const latest = this.fileVersions(project.id, file.projectFileId)[0];
    // The file's path at that version: a later rename that kept the bytes is not a version of its own.
    const shown = latest ? this.timeline.snapshotFileById(latest.snapshotId, file.projectFileId) ?? file : file;
    return { version: latest?.snapshotId ?? null, changes: latest ? passageChanges(this.db, latest.snapshotId, shown.path) : [] };
  }

  /**
   * The versions of a file, newest first: each snapshot that gave it new
   * bytes, with when. A rename or move that kept the bytes is part of the
   * version before it, not one of its own.
   */
  fileVersions(projectId, projectFileId) {
    const rows = this.db.prepare(`SELECT e.resulting_snapshot_id AS snapshot_id, e.occurred_at, c.content_hash_after
      FROM file_changes c JOIN timeline_events e ON e.id = c.event_id
      WHERE e.project_id = ? AND c.project_file_id = ? AND c.change_type IN ('ADDED', 'MODIFIED', 'RENAMED', 'MOVED')
        AND e.resulting_snapshot_id IS NOT NULL
      ORDER BY e.occurred_at, e.rowid`).all(projectId, projectFileId);
    const versions = [];
    for (const row of rows) {
      if (versions.length && row.content_hash_after && versions.at(-1).contentHash === row.content_hash_after) continue;
      versions.push({ snapshotId: row.snapshot_id, at: row.occurred_at, contentHash: row.content_hash_after });
    }
    return versions.reverse();
  }

  /** The recorded copy of a file, for a directory whose drive is disconnected. */
  fileContent(input) {
    const { file } = this.currentFile(input);
    const content = this.timeline.blobs.get(file.contentHash);
    if (!content) throw new HttpError(404, 'Lasso no longer has a copy of this file.');
    return { name: path.posix.basename(file.path), content };
  }

  currentFile(input) {
    const directoryId = input?.directoryId;
    const filePath = input?.path;
    if (typeof directoryId !== 'string' || !directoryId || directoryId.length > 128) {
      throw new HttpError(400, 'Choose a directory.');
    }
    if (typeof filePath !== 'string' || !filePath || filePath.length > 4096 || filePath.includes('\u0000')) {
      throw new HttpError(400, 'Choose a file.');
    }
    const project = this.timeline.getProject(directoryId);
    const file = project.currentSnapshotId ? this.timeline.snapshotFile(project.currentSnapshotId, filePath) : null;
    if (!file) throw new HttpError(404, 'This file is not in the directory any more.');
    return { project, file };
  }
}
