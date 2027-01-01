import fs from 'node:fs';
import { MemoryBudget } from '../cache.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { hashBuffer } from './blob-store.js';
import { captureTrackingMethods, openTimelineBlobs } from './capture-tracking.js';
import { classifyPathChange, normalizeProjectRootPath } from './project-paths.js';
import { isIgnoredScanPath, scanSteps, scannedFile } from './scanner.js';
import { runSliced, runSync } from './work.js';
import { isTrackedFile } from './file-types.js';
import { macPlaceholders } from './cloud-placeholders.js';
import { compactStructuredDiff, createStructuredDiff, deterministicEventTitle, expandStructuredDiff } from './diff.js';
import { SnapshotFileStore } from './snapshot-store.js';
import { ObjectVersionStore } from './object-versions.js';
import { VerifiedFileStats } from './verified-stats.js';
import { json, transaction } from '../db.js';
import { HttpError, VersionConflictError } from './errors.js';
import { namedThisMac, normalizeActor, THIS_MAC_PEOPLE } from './actors.js';
import { agentEditMethods } from './agent-edits.js';
import { SavedHere } from './saved-here.js';
import { ReadOnce } from './read-once.js';

// A watcher capture that fails, for example on a locked database, is retried this many times.
const MAX_WATCHER_RETRIES = 3;
// Global cap on concurrent watcher captures so a multi-folder sync cannot stampede SQLite.
const MAX_CONCURRENT_WATCHER_CAPTURES = 3;
// Events are listed a page at a time, newest first.
export const DEFAULT_EVENT_PAGE = 100;
const MAX_EVENT_PAGE = 500;

function now() {
  return new Date().toISOString();
}

function id() {
  return crypto.randomUUID();
}

function manifestHash(files) {
  const manifest = files
    .map((file) => [file.path, file.contentHash, file.size, file.fileType])
    .sort(([a], [b]) => a.localeCompare(b));
  return hashBuffer(Buffer.from(JSON.stringify(manifest)));
}

function eventPage(options) {
  const limit = options.limit ?? DEFAULT_EVENT_PAGE;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_EVENT_PAGE) {
    throw new HttpError(400, `Event limit must be a whole number from 1 to ${MAX_EVENT_PAGE}.`);
  }
  const before = options.before ?? null;
  if (before !== null && (!Number.isInteger(before) || before < 1)) {
    throw new HttpError(400, 'Event cursor "before" must be a version number.');
  }
  return { limit, before };
}

export class TimelineService {
  constructor(db, config) {
    this.db = db;
    this.config = config;
    this.blobs = openTimelineBlobs(db, config);
    this.savedHere = new SavedHere();
    // Answers shared within one folder's suggestions (workspace-prediction.js).
    this.readOnce = new ReadOnce();
    // One limit on what every derived-data cache holds together (cache.js).
    this.memoryBudget = new MemoryBudget({ maxBytes: config.cacheBytes, idleBytes: config.cacheIdleBytes });
    this.files = new SnapshotFileStore(db, this.memoryBudget);
    this.objectVersions = new ObjectVersionStore(db, this.files, this.memoryBudget);
    this.storagePaths = [config.dataDir, config.databasePath, config.blobDir, config.rawBlobCacheDir,
      `${config.databasePath}-wal`, `${config.databasePath}-shm`, `${config.databasePath}-journal`].filter(Boolean).map((storage) => {
      try { return fs.realpathSync(storage); } catch {
        try { return path.join(fs.realpathSync(path.dirname(storage)), path.basename(storage)); }
        catch { return path.resolve(storage); }
      }
    });
    // The person at this Mac's name, set by the application; null leaves actors as they are given.
    this.personName = null;
    this.watchers = new Map();
    this.pendingTimers = new Map();
    this.pendingPaths = new Map();
    this.scanCaches = new Map();
    this.trackedDirectories = new Map();
    this.exclusionFilterCache = new Map();
    // The stat values unchanged files were last read under, kept across restarts.
    this.verifiedStats = new VerifiedFileStats(db);
    // Environment directories each project's last scan skipped, by project.
    this.environments = new Map();
    // Files each folder's cloud drive keeps online alone, by relative path,
    // as the last scan found them; they are not read until downloaded.
    this.cloudOnly = new Map();
    this.placeholders = config.cloudPlaceholders ?? macPlaceholders;
    // Watcher captures in progress, by project: one per folder at a time,
    // bounded globally by MAX_CONCURRENT_WATCHER_CAPTURES.
    this.capturing = new Map();
    this.activeWatcherCaptures = 0;
    this.watcherCaptureQueue = [];
    // Captures and imports reading right now, of any kind (capture-tracking.js).
    this.activeCaptures = 0;
    this.closed = false;
    this.captureListeners = new Set();
    // Set by the terminal's index controls. The timeline owns scanning; the
    // terminal owns which paths the user excluded and what failed to be read.
    this.scanPolicy = null;
  }

  /**
   * Scans a project honouring the user's index exclusions, and hands whatever
   * could not be read to the index-control layer so `index failures` reports
   * real failures rather than an empty list.
   */
  scanProject(project, options = {}) {
    return runSync(this.scanProjectSteps(project, options));
  }

  *scanProjectSteps(project, options = {}) {
    this.drives?.assertOnline(project.id);
    const failures = [];
    const exclude = this.scanExclusion(project.rootPath, project.id);
    if (!this.scanCaches.has(project.id)) this.scanCaches.set(project.id, new Map());
    const cache = this.scanCaches.get(project.id);
    // After a restart the cache is empty. Seed it from the last snapshot, so
    // reopening a folder reads only files whose recorded stat values changed,
    // or the values an earlier scan confirmed the same bytes under.
    if (!cache.size && options.previousFiles) {
      for (const file of options.previousFiles) {
        cache.set(file.path, { file: scannedFile(file), verified: this.verifiedStats.fingerprintFor(project.id, file) });
      }
    }
    const environments = new Set();
    const cloudOnly = [];
    const files = yield* scanSteps(project.rootPath, this.blobs, {
      exclude, failures, fileCache: cache, environments, cloudOnly, placeholders: this.placeholders,
      // A save the watcher heard, or Lasso writing its AI record into one file, reads only the files named.
      reuseUnchanged: (['WATCHER', 'AI_RECORD'].includes(options.source) && Array.isArray(options.dirtyPaths))
        || options.source === 'OPEN_RECONCILE',
      dirtyPaths: options.dirtyPaths,
      previousFiles: options.previousFiles,
    });
    this.environments.set(project.id, environments);
    this.cloudOnly.set(project.id, cloudOnly);
    this.recordTrackedDirectories(project.id, cache.keys());
    this.drives?.assertOnline(project.id);
    if (this.drives?.projectState(project.id).removableDriveId && failures.some(failure => ['DISAPPEARED', 'DEVICE_UNAVAILABLE'].includes(failure.code) || failure.path === '.')) {
      throw new HttpError(409, 'The drive changed or became unreadable during indexing. Its last complete snapshot was kept.');
    }
    this.scanPolicy?.recordFailures?.(project.id, failures);
    // What is noted only saves the next launch a read; failing to note it must not cost this scan.
    try {
      if (options.previousFiles) this.verifiedStats.record(project.id, options.previousFiles, cache);
    } catch (error) {
      console.error(`Could not note confirmed files of ${project.rootPath}:`, error.message);
    }
    return files;
  }

  recordTrackedDirectories(projectId, filePaths) {
    const dirs = new Set();
    for (const filePath of filePaths) {
      let slash = filePath.lastIndexOf('/');
      while (slash > 0) {
        const dir = filePath.slice(0, slash);
        if (dirs.has(dir)) break;
        dirs.add(dir);
        slash = dir.lastIndexOf('/');
      }
    }
    this.trackedDirectories.set(projectId, dirs);
  }

  invalidateExclusionCache(projectId = null) {
    if (projectId) this.exclusionFilterCache.delete(projectId);
    else this.exclusionFilterCache.clear();
  }

  scanExclusion(rootPath, projectId = null) {
    if (projectId) {
      const cached = this.exclusionFilterCache.get(projectId);
      if (cached && cached.rootPath === rootPath) return cached.fn;
    }
    const userExclude = projectId ? this.scanPolicy?.exclusionFilter?.(projectId) : null;
    const storagePaths = this.storagePaths
      .map((storage) => path.relative(rootPath, storage).split(path.sep).join('/'))
      .filter((relative) => relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative));
    const fn = (relative, isDirectory) => storagePaths.some((storage) => storage === ''
      || relative === storage || relative.startsWith(`${storage}/`)) || Boolean(userExclude?.(relative, isDirectory));
    if (projectId) this.exclusionFilterCache.set(projectId, { rootPath, fn });
    return fn;
  }

  onCapture(listener) {
    this.captureListeners.add(listener);
    return () => this.captureListeners.delete(listener);
  }

  notifyCapture(result) {
    for (const listener of this.captureListeners) {
      try {
        listener(result);
      } catch (error) {
        console.error('Post-capture integration failed:', error.message);
      }
    }
  }

  close() {
    this.closed = true;
    for (const watcher of this.watchers.values()) watcher.close();
    for (const timer of this.pendingTimers.values()) clearTimeout(timer);
    this.watchers.clear();
    this.pendingTimers.clear();
    this.pendingPaths.clear();
    this.scanCaches.clear();
    this.trackedDirectories.clear();
    this.exclusionFilterCache.clear();
    this.watcherCaptureQueue.length = 0;
    this.cloudOnly.clear();
    this.verifiedStats.clear();
    this.files.clear();
    this.objectVersions.clear();
  }

  validateActor(actor) {
    const normalized = normalizeActor(actor);
    const existing = this.db.prepare('SELECT * FROM actors WHERE id = ?').get(normalized.id);
    if (existing && existing.actor_type !== normalized.actorType) {
      throw new HttpError(409, 'An actor ID cannot change actor type.');
    }
    return normalized;
  }

  upsertActor(actor) {
    const normalized = namedThisMac(this.validateActor(actor), this.personName?.());
    this.db.prepare(`
      INSERT INTO actors(id, display_name, actor_type, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name
    `).run(normalized.id, normalized.displayName, normalized.actorType, now());
    return normalized;
  }

  /** Changes this Mac's person made, recorded under "Desktop" or "Local user", take the person's name. */
  nameThisMac() {
    const name = this.personName?.();
    if (!name) return;
    const ids = [...THIS_MAC_PEOPLE];
    const named = `actor_type = 'HUMAN_SELF' AND id IN (${ids.map(() => '?').join(', ')}) AND display_name IS NOT ?`;
    // Asked first: a write waits for any other process writing to the library, even when it changes nothing.
    if (!this.db.prepare(`SELECT 1 FROM actors WHERE ${named}`).get(...ids, name)) return;
    this.db.prepare(`UPDATE actors SET display_name = ? WHERE ${named}`).run(name, ...ids, name);
  }

  getProject(projectId) {
    // A copy each time, so one caller's changes never reach another.
    return { ...this.readOnce.answer(`project:${projectId}`, () => this.readProject(projectId)) };
  }

  readProject(projectId) {
    this.projectRow ??= this.db.prepare(`
      SELECT p.*, s.version AS current_version
      FROM projects p LEFT JOIN snapshots s ON s.id = p.current_snapshot_id
      WHERE p.id = ?
    `);
    const row = this.projectRow.get(projectId);
    if (!row) throw new HttpError(404, 'Project not found.');
    return {
      id: row.id,
      name: row.name,
      rootPath: row.root_path,
      createdAt: row.created_at,
      currentSnapshotId: row.current_snapshot_id,
      currentVersion: row.current_version,
      watcherEnabled: Boolean(row.watcher_enabled),
      active: Boolean(row.workspace_active),
      ...this.drives?.projectState(row.id),
    };
  }

  listProjects() {
    return this.db.prepare(`
      SELECT p.id, p.name, p.root_path, p.created_at, p.current_snapshot_id, p.workspace_active, s.version AS current_version
      FROM projects p LEFT JOIN snapshots s ON s.id = p.current_snapshot_id
      ORDER BY p.created_at DESC
    `).all().map((row) => ({
      id: row.id,
      name: row.name,
      rootPath: row.root_path,
      createdAt: row.created_at,
      currentSnapshotId: row.current_snapshot_id,
      currentVersion: row.current_version,
      fileCount: row.current_snapshot_id ? this.files.count(row.current_snapshot_id) : 0,
      active: Boolean(row.workspace_active),
      ...this.drives?.projectState(row.id),
    }));
  }

  importProject(rootPath, actorInput, options = {}) {
    return runSync(this.importProjectSteps(rootPath, actorInput, options));
  }

  /** Steps of importProjectSteps (capture-tracking.js), which counts them as a capture. */
  *recordImportSteps(rootPath, actorInput, options) {
    let realRoot;
    try {
      realRoot = fs.realpathSync(normalizeProjectRootPath(rootPath));
    } catch {
      throw new HttpError(400, 'The selected project directory does not exist.');
    }
    if (!fs.statSync(realRoot).isDirectory()) throw new HttpError(400, 'The selected project path is not a directory.');
    const existing = this.db.prepare('SELECT id FROM projects WHERE root_path = ?').get(realRoot);
    if (existing) return { project: this.getProject(existing.id), imported: false };

    const actor = normalizeActor(actorInput);
    const failures = [];
    if (options.driveId) this.drives.assertDrive(options.driveId);
    const fileCache = new Map();
    const environments = new Set();
    const cloudOnly = [];
    const scanned = yield* scanSteps(realRoot, this.blobs, { failures, fileCache, environments, cloudOnly,
      placeholders: this.placeholders, exclude: this.scanExclusion(realRoot) });
    if (options.driveId) {
      this.drives.assertDrive(options.driveId);
      if (failures.some(failure => ['DISAPPEARED', 'DEVICE_UNAVAILABLE'].includes(failure.code) || failure.path === '.')) throw new HttpError(409, 'The drive became unavailable during indexing. Reconnect it and try again.');
    }
    // A sliced import let other requests run while it read; one of them may
    // have added the same folder meanwhile.
    const added = this.db.prepare('SELECT id FROM projects WHERE root_path = ?').get(realRoot);
    if (added) return { project: this.getProject(added.id), imported: false };
    const projectId = options.projectId ?? id();
    const snapshotId = id();
    const eventId = id();
    const timestamp = now();

    this.files.transaction(snapshotId, () => {
      this.upsertActor(actor);
      this.db.prepare(`INSERT INTO projects(id, name, root_path, created_at, watcher_enabled) VALUES (?, ?, ?, ?, ?)`)
        .run(projectId, options.name?.trim() || path.basename(realRoot), realRoot, timestamp, options.watch === false ? 0 : 1);
      this.db.prepare(`
        INSERT INTO snapshots(id, project_id, version, parent_snapshot_id, manifest_hash, created_at)
        VALUES (?, ?, 1, NULL, ?, ?)
      `).run(snapshotId, projectId, manifestHash(scanned), timestamp);

      const insertProjectFile = this.db.prepare('INSERT INTO project_files(id, project_id, created_at) VALUES (?, ?, ?)');
      const assigned = scanned.map((file) => ({ ...file, projectFileId: id() }));
      for (const file of assigned) insertProjectFile.run(file.projectFileId, projectId, timestamp);
      this.files.write(snapshotId, assigned);
      this.db.prepare('UPDATE projects SET current_snapshot_id = ? WHERE id = ?').run(snapshotId, projectId);
      this.db.prepare(`
        INSERT INTO timeline_events(id, project_id, previous_snapshot_id, resulting_snapshot_id, actor_id, initiated_by_actor_id, occurred_at, source, title)
        VALUES (?, ?, NULL, ?, ?, NULL, ?, 'IMPORT', 'Project imported')
      `).run(eventId, projectId, snapshotId, actor.id, timestamp);
      const insertChange = this.db.prepare(`
        INSERT INTO file_changes(id, event_id, project_file_id, path_before, path_after, change_type, content_hash_before, content_hash_after, structured_diff_json)
        VALUES (?, ?, ?, NULL, ?, 'ADDED', NULL, ?, ?)
      `);
      for (const file of assigned) {
        insertChange.run(id(), eventId, file.projectFileId, file.path, file.contentHash, JSON.stringify({ format: 'file', message: 'File added.' }));
      }
    });

    if (options.driveId) this.scanPolicy?.recordFailures?.(projectId, failures);
    this.scanCaches.set(projectId, fileCache);
    this.recordTrackedDirectories(projectId, fileCache.keys());
    this.environments.set(projectId, environments);
    this.cloudOnly.set(projectId, cloudOnly);
    const result = { project: this.getProject(projectId), imported: true, event: this.getEvent(eventId) };
    // As for a capture: index the new folder before listeners ask it for objects.
    if (options.prepare) yield* options.prepare(result);
    if (options.watch !== false && this.config.watchProjects) this.watchProject(projectId, actor);
    this.notifyCapture({ changed: true, projectId, snapshot: this.getSnapshot(snapshotId), event: result.event });
    return result;
  }

  snapshotFiles(snapshotId) {
    return this.files.files(snapshotId);
  }

  /** A snapshot's own record, without resolving its files. */
  snapshotRecord(snapshotId) {
    const row = this.db.prepare('SELECT * FROM snapshots WHERE id = ?').get(snapshotId);
    if (!row) throw new HttpError(404, 'Snapshot not found.');
    return {
      id: row.id,
      projectId: row.project_id,
      version: row.version,
      parentSnapshotId: row.parent_snapshot_id,
      manifestHash: row.manifest_hash,
      createdAt: row.created_at,
    };
  }

  getSnapshot(snapshotId) {
    return { ...this.snapshotRecord(snapshotId), files: this.snapshotFiles(snapshotId) };
  }

  snapshotFile(snapshotId, filePath) {
    return this.files.fileAtPath(snapshotId, filePath);
  }

  /** A file by its stable identity as of a snapshot, or null when it is absent there. */
  snapshotFileById(snapshotId, projectFileId) {
    return this.files.fileById(snapshotId, projectFileId);
  }

  /** The same, shaped like a snapshot_files row resolved at that snapshot. */
  snapshotFileRow(snapshotId, projectFileId) {
    return this.files.rowById(snapshotId, projectFileId);
  }

  compareScan(previousFiles, scannedFiles) {
    const previousByPath = new Map(previousFiles.map((file) => [file.path, file]));
    const scannedByPath = new Map(scannedFiles.map((file) => [file.path, file]));
    const assigned = [];
    const changes = [];
    const unmatchedBefore = [];
    const unmatchedAfter = [];

    for (const before of previousFiles) {
      const after = scannedByPath.get(before.path);
      if (!after) {
        unmatchedBefore.push(before);
        continue;
      }
      assigned.push({ ...after, projectFileId: before.projectFileId });
      if (before.contentHash !== after.contentHash) {
        changes.push({ changeType: 'MODIFIED', before, after: { ...after, projectFileId: before.projectFileId } });
      }
    }
    for (const after of scannedFiles) {
      if (!previousByPath.has(after.path)) unmatchedAfter.push(after);
    }

    const usedBefore = new Set();
    const usedAfter = new Set();
    const matchRenameByKey = (keyOf) => {
      const beforeByKey = new Map();
      for (let beforeIndex = 0; beforeIndex < unmatchedBefore.length; beforeIndex += 1) {
        if (usedBefore.has(beforeIndex)) continue;
        const key = keyOf(unmatchedBefore[beforeIndex]);
        if (key == null) continue;
        let bucket = beforeByKey.get(key);
        if (!bucket) { bucket = []; beforeByKey.set(key, bucket); }
        bucket.push(beforeIndex);
      }
      for (let afterIndex = 0; afterIndex < unmatchedAfter.length; afterIndex += 1) {
        if (usedAfter.has(afterIndex)) continue;
        const key = keyOf(unmatchedAfter[afterIndex]);
        if (key == null) continue;
        const bucket = beforeByKey.get(key);
        if (!bucket) continue;
        let matchIndex = -1;
        let count = 0;
        for (const beforeIndex of bucket) {
          if (usedBefore.has(beforeIndex)) continue;
          matchIndex = beforeIndex;
          count += 1;
          if (count > 1) break;
        }
        if (count !== 1) continue;
        const before = unmatchedBefore[matchIndex];
        const after = { ...unmatchedAfter[afterIndex], projectFileId: before.projectFileId };
        usedBefore.add(matchIndex);
        usedAfter.add(afterIndex);
        assigned.push(after);
        changes.push({ changeType: classifyPathChange(before.path, after.path), before, after });
      }
    };

    matchRenameByKey((file) => (file.device != null && file.inode != null ? `${file.device}:${file.inode}` : null));
    matchRenameByKey((file) => file.contentHash ?? null);

    unmatchedBefore.forEach((before, index) => {
      if (!usedBefore.has(index)) changes.push({ changeType: 'DELETED', before, after: null });
    });
    unmatchedAfter.forEach((after, index) => {
      if (usedAfter.has(index)) return;
      const added = { ...after, projectFileId: id() };
      assigned.push(added);
      changes.push({ changeType: 'ADDED', before: null, after: added, isNewIdentity: true });
    });

    assigned.sort((a, b) => a.path.localeCompare(b.path));
    changes.sort((a, b) => (a.after?.path ?? a.before?.path).localeCompare(b.after?.path ?? b.before?.path));
    return { assigned, changes };
  }

  capture(projectId, actorInput, options = {}) {
    return runSync(this.captureSteps(projectId, actorInput, options));
  }

  /** Steps of captureSteps (capture-tracking.js), which counts them as a capture. */
  *recordCaptureSteps(projectId, actorInput, options) {
    const project = this.getProject(projectId);
    let actor = normalizeActor(actorInput, options.source === 'SYSTEM' ? 'SYSTEM' : 'HUMAN_SELF');
    if (options.expectedSnapshotId && options.expectedSnapshotId !== project.currentSnapshotId) {
      throw new VersionConflictError(options.expectedSnapshotId, project.currentSnapshotId);
    }
    const previous = this.getSnapshot(project.currentSnapshotId);
    const scanned = yield* this.scanProjectSteps(project, { ...options, previousFiles: previous.files });
    const comparison = this.compareScan(previous.files, scanned);
    if (!comparison.changes.length) return { changed: false, snapshot: previous, event: null };

    const snapshotId = id();
    const eventId = id();
    const timestamp = now();
    const version = previous.version + 1;
    const title = deterministicEventTitle(comparison.changes.map((change) => ({
      changeType: change.changeType,
      pathBefore: change.before?.path,
      pathAfter: change.after?.path,
    })));

    // A save every change of which an AI's own record explains (Claude Code's
    // edit of the file, a command it was running) is that AI's, asked for by
    // the person it would otherwise be recorded as. Events never change once
    // written, so this is settled before the event is.
    const credited = actor.actorType === 'AI_AGENT' ? null : this.authorship?.creditFor(projectId, comparison.changes) ?? null;

    // Compute structured diffs outside the SQLite write lock so reading/decompressing
    // blobs and running diffs never blocks concurrent readers or exceeds busy_timeout.
    const preparedDiffs = [];
    for (const change of comparison.changes) {
      const fileType = change.after?.fileType ?? change.before?.fileType;
      const sameContent = Boolean(change.before?.contentHash && change.before.contentHash === change.after?.contentHash);
      let structuredDiff;
      if ((change.changeType === 'RENAMED' || change.changeType === 'MOVED') && sameContent) {
        structuredDiff = { format: 'file', message: change.changeType === 'MOVED' ? 'File moved.' : 'File renamed.' };
      } else {
        // An added or removed file's diff is a sentence. Reading its bytes
        // made removing a large subfolder read every file it held.
        const compares = change.before && change.after && !sameContent;
        const beforeBuffer = compares ? this.blobs.get(change.before.contentHash) : null;
        const afterBuffer = compares ? this.blobs.get(change.after.contentHash) : null;
        structuredDiff = createStructuredDiff({
          fileType,
          filePath: change.after?.path ?? change.before?.path,
          beforeBuffer,
          afterBuffer,
          changeType: change.changeType,
        });
      }
      preparedDiffs.push(JSON.stringify(compactStructuredDiff(structuredDiff)));
      yield;
    }

    this.files.transaction(snapshotId, () => {
      const current = this.db.prepare('SELECT current_snapshot_id FROM projects WHERE id = ?').get(projectId);
      if (current.current_snapshot_id !== previous.id) throw new VersionConflictError(previous.id, current.current_snapshot_id);
      this.upsertActor(actor);
      let initiatedBy = null;
      if (options.initiatedBy) {
        initiatedBy = normalizeActor(options.initiatedBy);
        this.upsertActor(initiatedBy);
      }
      if (credited) {
        initiatedBy = actor;
        actor = this.upsertActor(credited);
      }
      const filesBase = this.files.baseFor(previous.id);
      this.db.prepare(`
        INSERT INTO snapshots(id, project_id, version, parent_snapshot_id, manifest_hash, created_at, files_base_snapshot_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(snapshotId, projectId, version, previous.id, manifestHash(comparison.assigned), timestamp, filesBase);
      const insertProjectFile = this.db.prepare('INSERT INTO project_files(id, project_id, created_at) VALUES (?, ?, ?)');
      for (const change of comparison.changes) {
        if (change.isNewIdentity) insertProjectFile.run(change.after.projectFileId, projectId, timestamp);
      }
      // Files that did not change are carried forward from the previous version.
      this.files.write(snapshotId, comparison.assigned, filesBase);
      this.db.prepare(`
        INSERT INTO timeline_events(id, project_id, previous_snapshot_id, resulting_snapshot_id, actor_id, initiated_by_actor_id, occurred_at, source, title, agent_execution_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        eventId, projectId, previous.id, snapshotId, actor.id, initiatedBy?.id ?? null,
        timestamp, options.source ?? 'WATCHER', title, options.agentExecutionId ?? null,
      );
      const insertChange = this.db.prepare(`
        INSERT INTO file_changes(id, event_id, project_file_id, path_before, path_after, change_type, content_hash_before, content_hash_after, structured_diff_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (let index = 0; index < comparison.changes.length; index += 1) {
        const change = comparison.changes[index];
        insertChange.run(
          id(), eventId, change.after?.projectFileId ?? change.before.projectFileId,
          change.before?.path ?? null, change.after?.path ?? null, change.changeType,
          change.before?.contentHash ?? null, change.after?.contentHash ?? null,
          preparedDiffs[index],
        );
      }
      this.db.prepare('UPDATE projects SET current_snapshot_id = ? WHERE id = ?').run(snapshotId, projectId);
    });

    const result = { changed: true, projectId, snapshot: this.getSnapshot(snapshotId), event: this.getEvent(eventId) };
    if (options.prepare) yield* options.prepare(result);
    this.notifyCapture(result);
    return result;
  }

  /**
   * A project's events, newest first, one page at a time. Pass the oldest
   * listed event's resultingVersion as `before` to read the next page.
   */
  listEvents(projectId, options = {}) {
    this.getProject(projectId);
    const { limit, before } = eventPage(options);
    return this.db.prepare(`
      SELECT e.*, a.display_name AS actor_name, a.actor_type,
        i.display_name AS initiator_name, i.actor_type AS initiator_type,
        ps.version AS previous_version, rs.version AS resulting_version,
        (SELECT COUNT(*) FROM file_changes fc WHERE fc.event_id = e.id) AS file_count,
        (SELECT COUNT(*) FROM dependency_changes dc WHERE dc.event_id = e.id) AS dependency_count
      FROM timeline_events e
      JOIN actors a ON a.id = e.actor_id
      LEFT JOIN actors i ON i.id = e.initiated_by_actor_id
      LEFT JOIN snapshots ps ON ps.id = e.previous_snapshot_id
      JOIN snapshots rs ON rs.id = e.resulting_snapshot_id
      WHERE e.project_id = ? AND (? IS NULL OR rs.version < ?)
      ORDER BY rs.version DESC
      LIMIT ?
    `).all(projectId, before, before, limit).map((row) => this.mapEventRow(row));
  }

  mapEventRow(row) {
    return {
      id: row.id,
      projectId: row.project_id,
      previousSnapshotId: row.previous_snapshot_id,
      resultingSnapshotId: row.resulting_snapshot_id,
      previousVersion: row.previous_version,
      resultingVersion: row.resulting_version,
      actor: { id: row.actor_id, displayName: row.actor_name, actorType: row.actor_type },
      initiatedBy: row.initiated_by_actor_id
        ? { id: row.initiated_by_actor_id, displayName: row.initiator_name, actorType: row.initiator_type }
        : null,
      occurredAt: row.occurred_at,
      source: row.source,
      title: row.title,
      fileCount: row.file_count,
      dependencyCount: row.dependency_count ?? 0,
      agentExecutionId: row.agent_execution_id,
    };
  }

  getEvent(eventId) {
    const row = this.db.prepare(`
      SELECT e.*, a.display_name AS actor_name, a.actor_type,
        i.display_name AS initiator_name, i.actor_type AS initiator_type,
        ps.version AS previous_version, rs.version AS resulting_version,
        (SELECT COUNT(*) FROM file_changes fc WHERE fc.event_id = e.id) AS file_count,
        (SELECT COUNT(*) FROM dependency_changes dc WHERE dc.event_id = e.id) AS dependency_count
      FROM timeline_events e
      JOIN actors a ON a.id = e.actor_id
      LEFT JOIN actors i ON i.id = e.initiated_by_actor_id
      LEFT JOIN snapshots ps ON ps.id = e.previous_snapshot_id
      JOIN snapshots rs ON rs.id = e.resulting_snapshot_id
      WHERE e.id = ?
    `).get(eventId);
    if (!row) throw new HttpError(404, 'Timeline event not found.');
    const event = this.mapEventRow(row);
    event.changes = this.db.prepare('SELECT * FROM file_changes WHERE event_id = ? ORDER BY COALESCE(path_after, path_before)').all(eventId)
      .map((change) => ({
        id: change.id,
        projectFileId: change.project_file_id,
        pathBefore: change.path_before,
        pathAfter: change.path_after,
        changeType: change.change_type,
        contentHashBefore: change.content_hash_before,
        contentHashAfter: change.content_hash_after,
        structuredDiff: expandStructuredDiff(json(change.structured_diff_json, {}), () => ({
          before: change.content_hash_before ? this.blobs.get(change.content_hash_before) : null,
          after: change.content_hash_after ? this.blobs.get(change.content_hash_after) : null,
        })),
      }));
    event.dependencyChanges = this.db.prepare(`
      SELECT dc.*, before_v.span_text AS before_span, before_v.status AS before_status,
        after_v.span_text AS after_span, after_v.status AS after_status,
        after_v.document_path AS document_path
      FROM dependency_changes dc
      LEFT JOIN claim_dependency_versions before_v ON before_v.id = dc.before_version_id
      LEFT JOIN claim_dependency_versions after_v ON after_v.id = dc.after_version_id
      WHERE dc.event_id = ? ORDER BY dc.rowid
    `).all(eventId).map((change) => ({
      id: change.id,
      dependencyId: change.dependency_id,
      changeType: change.change_type,
      beforeVersionId: change.before_version_id,
      afterVersionId: change.after_version_id,
      beforeSpan: change.before_span,
      afterSpan: change.after_span,
      beforeStatus: change.before_status,
      afterStatus: change.after_status,
      documentPath: change.document_path,
      details: json(change.details_json, {}),
    }));
    return event;
  }

  addProvenanceLink(projectId, input) {
    this.getProject(projectId);
    const allowed = new Set([
      'DEPENDS_ON', 'DERIVED_FROM', 'GENERATED_BY', 'USES_DATASET', 'USED', 'USED_IN_FIGURE',
      'SUPPORTS', 'PROPOSED_BY', 'APPROVED_BY', 'REPLACED_BY', 'IDENTIFIED_BY',
    ]);
    if (!allowed.has(input.relation)) throw new HttpError(400, 'Unsupported provenance relationship.');
    const linkId = id();
    this.db.prepare(`
      INSERT INTO provenance_links(id, project_id, from_snapshot_id, from_path, from_anchor_json, relation, to_snapshot_id, to_path, to_anchor_json, metadata_json, created_by_event_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      linkId, projectId, input.fromSnapshotId, input.fromPath, input.fromAnchor ? JSON.stringify(input.fromAnchor) : null,
      input.relation, input.toSnapshotId ?? null, input.toPath ?? null, input.toAnchor ? JSON.stringify(input.toAnchor) : null,
      JSON.stringify(input.metadata ?? {}), input.createdByEventId ?? null, now(),
    );
    return { id: linkId, ...input };
  }

  watchProject(projectId, actorInput) {
    if (!this.config.watchProjects) return;
    if (this.workspace && !this.workspace.isActive(projectId)) return;
    const project = this.getProject(projectId);
    const actor = normalizeActor(actorInput);
    this.unwatchProject(projectId);
    // A disconnected drive has nothing to watch; the drive service resumes it.
    if (project.availability === 'offline') return;
    let watcher;
    try {
      watcher = fs.watch(project.rootPath, { recursive: true }, (_event, filename) => {
        const rawPath = filename == null ? null : filename.toString();
        const eventPath = rawPath ? path.posix.normalize(rawPath.split(path.sep).join('/')) : null;
        const knownPath = eventPath && eventPath !== '.' && !path.posix.isAbsolute(eventPath)
          && eventPath !== '..' && !eventPath.startsWith('../') ? eventPath : null;
        if (knownPath && (isIgnoredScanPath(knownPath) || this.insideEnvironment(projectId, knownPath)
          || this.scanExclusion(project.rootPath, projectId)(knownPath))) return;
        if (knownPath && !isTrackedFile(knownPath)) {
          let isDirectory = false;
          try { isDirectory = fs.lstatSync(path.join(project.rootPath, knownPath)).isDirectory(); } catch { /* deleted path */ }
          const hadChildren = Boolean(this.trackedDirectories.get(projectId)?.has(knownPath));
          if (!isDirectory && !hadChildren) return;
        }
        this.savedHere.note(projectId, project.rootPath, knownPath);
        this.queueWatcherCapture(projectId, actor, knownPath);
      });
    } catch (error) {
      console.warn(`Project watcher unavailable for ${project.rootPath}: ${error.message}`);
      return;
    }
    watcher.on('error', (error) => {
      console.error(`Project watcher error for ${projectId}:`, error.message);
      // A failed watcher reports nothing more. Start a new one and rescan the
      // whole folder, so edits made in between are not missed.
      setTimeout(() => {
        if (this.watchers.get(projectId) !== watcher) return;
        this.watchProject(projectId, actorInput);
        if (this.watchers.has(projectId)) this.queueWatcherCapture(projectId, actor, null);
      }, this.config.watchDebounceMs).unref?.();
    });
    this.watchers.set(projectId, watcher);
  }

  /**
   * Batches watcher events into one capture. Each event restarts the debounce,
   * but saves that keep arriving cannot postpone it past the maximum wait.
   * A null path means the event did not say what changed: rescan everything.
   */
  queueWatcherCapture(projectId, actor, changedPath) {
    const pending = this.pendingPaths.get(projectId)
      ?? { paths: new Set(), unknown: false, since: Date.now(), retries: 0 };
    if (changedPath) pending.paths.add(changedPath);
    else pending.unknown = true;
    this.pendingPaths.set(projectId, pending);
    clearTimeout(this.pendingTimers.get(projectId));
    const untilDeadline = Math.max(0, pending.since + this.config.watchMaxWaitMs - Date.now());
    this.pendingTimers.set(projectId, setTimeout(() => this.runWatcherCapture(projectId, actor),
      Math.min(this.config.watchDebounceMs, untilDeadline)));
  }

  runWatcherCapture(projectId, actor) {
    const pending = this.pendingPaths.get(projectId);
    this.pendingTimers.delete(projectId);
    if (!pending) return;
    // A save while the folder's last capture is still being read waits for
    // it; its paths stay pending and are captured next.
    const running = this.capturing.get(projectId);
    if (running) {
      running.finally(() => {
        if (!this.closed && this.pendingPaths.has(projectId) && !this.pendingTimers.has(projectId)) this.runWatcherCapture(projectId, actor);
      });
      return;
    }
    if (this.activeWatcherCaptures >= MAX_CONCURRENT_WATCHER_CAPTURES) {
      if (!this.watcherCaptureQueue.some((item) => item.projectId === projectId)) {
        this.watcherCaptureQueue.push({ projectId, actor });
      }
      return;
    }
    this.pendingPaths.delete(projectId);
    const project = this.getProject(projectId);
    const failed = (error) => {
      if (this.closed) return;
      // A renamed root fails its capture; follow it now rather than at the next poll.
      if (!fs.existsSync(project.rootPath)) {
        // Nothing waits for this answer, so a failure here would stop the
        // server; the next poll follows the folder instead.
        try { this.workspace?.followRenamedRoots?.(); }
        catch (failure) { console.error(`Could not follow a moved folder ${project.rootPath}:`, failure.message); }
        return;
      }
      console.error(`Project watcher capture failed for ${projectId}:`, error.message);
      // A locked database or busy file usually clears quickly. Keep the
      // changed paths and try again rather than dropping them.
      if (pending.retries >= MAX_WATCHER_RETRIES || this.pendingPaths.has(projectId)) return;
      this.pendingPaths.set(projectId, { ...pending, since: Date.now(), retries: pending.retries + 1 });
      this.pendingTimers.set(projectId, setTimeout(() => this.runWatcherCapture(projectId, actor),
        this.config.watchDebounceMs));
    };
    this.activeWatcherCaptures += 1;
    let capture;
    try {
      capture = Promise.resolve(this.captureFromWatcher(projectId, actor, {
        source: 'WATCHER', dirtyPaths: pending.unknown ? null : [...pending.paths],
      })).catch(failed);
    } catch (error) {
      this.activeWatcherCaptures = Math.max(0, this.activeWatcherCaptures - 1);
      failed(error);
      this.drainWatcherCaptureQueue();
      return;
    }
    const tracked = capture.finally(() => {
      this.activeWatcherCaptures = Math.max(0, this.activeWatcherCaptures - 1);
      if (this.capturing.get(projectId) === tracked) this.capturing.delete(projectId);
      this.drainWatcherCaptureQueue();
    });
    this.capturing.set(projectId, tracked);
  }

  drainWatcherCaptureQueue() {
    while (!this.closed && this.activeWatcherCaptures < MAX_CONCURRENT_WATCHER_CAPTURES && this.watcherCaptureQueue.length) {
      const next = this.watcherCaptureQueue.shift();
      if (this.pendingPaths.has(next.projectId) && !this.capturing.has(next.projectId)) {
        this.runWatcherCapture(next.projectId, next.actor);
      }
    }
  }

  /**
   * A watcher's capture, read in slices with its new version indexed before
   * anything hears of it, so saving a large workbook does not hold up
   * suggestions from every other folder while it is read.
   */
  captureFromWatcher(projectId, actor, options) {
    return runSliced(this.captureSteps(projectId, actor, {
      ...options, prepare: (capture) => this.dependencies?.ensureIndexSteps(projectId, capture.snapshot.id) ?? [],
    }), { cancelled: () => (this.closed ? new HttpError(503, 'Lasso is shutting down.') : null) });
  }

  /** Whether a path lies in an environment directory the last scan skipped. */
  insideEnvironment(projectId, relativePath) {
    for (const environment of this.environments.get(projectId) ?? []) {
      if (relativePath === environment || relativePath.startsWith(`${environment}/`)) return true;
    }
    return false;
  }

  unwatchProject(projectId) {
    this.watchers.get(projectId)?.close();
    this.watchers.delete(projectId);
    this.trackedDirectories.delete(projectId);
    this.exclusionFilterCache.delete(projectId);
    clearTimeout(this.pendingTimers.get(projectId));
    this.pendingTimers.delete(projectId);
    this.pendingPaths.delete(projectId);
  }
}

export { normalizeActor, normalizeProjectRootPath };

// Counting captures for the blob store's cleanup lives in capture-tracking.js.
Object.assign(TimelineService.prototype, captureTrackingMethods, agentEditMethods);
