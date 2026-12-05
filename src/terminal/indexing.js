// Index controls: what the indexer covers, what it skipped, and what it could
// not read.
//
// The timeline still owns scanning. This layer supplies the exclusion filter it
// consults and records the failures it collects, so `index failures` reports
// what actually happened during a scan.

import crypto from 'node:crypto';
import path from 'node:path';
import { HttpError } from '../history/errors.js';
import { BoundedCache } from '../cache.js';
import { json } from '../db.js';
import { normalizeProjectRootPath } from '../history/service.js';
import { isInformationalDxfWarning } from '../dependencies/dxf-extraction.js';

function now() { return new Date().toISOString(); }

// Found while reading files into the index, not while scanning the folder.
// Each full index replaces this set; a scan never resolves it.
const INDEX_PROBLEM_CODES = new Set(['UNREADABLE_CONTENT', 'PARTIALLY_INDEXED', 'NOT_INDEXED_LIMIT']);

export class IndexControlService {
  constructor(db, timeline, dependencies) {
    this.db = db;
    this.timeline = timeline;
    this.dependencies = dependencies;
    // A snapshot's drawing problems never change. The work directory list asks
    // for them on every refresh, so they are read once per snapshot.
    this.drawingProblems = new BoundedCache({ maxEntries: 512 });
    // Consulted by TimelineService.scanProject.
    timeline.scanPolicy = {
      exclusionFilter: (projectId) => this.exclusionFilter(projectId),
      recordFailures: (projectId, failures) => this.recordFailures(projectId, failures),
    };
    dependencies.onIndexProblems = (projectId, problems, paths) => this.recordIndexProblems(projectId, problems, paths);
  }

  // ── exclusions ───────────────────────────────────────────────────────────

  exclusions(projectId) {
    return this.db.prepare('SELECT * FROM index_exclusions WHERE project_id = ? ORDER BY path_prefix')
      .all(projectId)
      .map((row) => ({ id: row.id, pathPrefix: row.path_prefix, reason: row.reason, createdAt: row.created_at }));
  }

  exclusionFilter(projectId) {
    const prefixes = this.exclusions(projectId).map((exclusion) => exclusion.pathPrefix);
    if (!prefixes.length) return null;
    return (relativePath) => prefixes.some((prefix) => relativePath === prefix || relativePath.startsWith(`${prefix}/`));
  }

  /** Relative to the project root, so exclusions survive the project moving. */
  relativeTo(project, target) {
    const raw = String(target ?? '').trim();
    if (!raw) throw new HttpError(400, 'A path is required.');
    const absolute = path.isAbsolute(raw) || raw.startsWith('~') ? normalizeProjectRootPath(raw) : path.resolve(project.rootPath, raw);
    const relative = path.relative(project.rootPath, absolute).split(path.sep).join('/');
    if (relative.startsWith('..') || relative === '') {
      throw new HttpError(400, `${raw} is not inside ${project.rootPath}.`);
    }
    return relative;
  }

  exclude(projectId, target, reason = null) {
    const project = this.timeline.getProject(projectId);
    const prefix = this.relativeTo(project, target);
    this.db.prepare(`
      INSERT INTO index_exclusions(id, project_id, path_prefix, reason, created_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, path_prefix) DO NOTHING
    `).run(crypto.randomUUID(), projectId, prefix, reason, now());
    this.timeline.invalidateExclusionCache?.(projectId);
    return { pathPrefix: prefix };
  }

  include(projectId, target) {
    const project = this.timeline.getProject(projectId);
    const prefix = this.relativeTo(project, target);
    const removed = this.db.prepare('DELETE FROM index_exclusions WHERE project_id = ? AND path_prefix = ?')
      .run(projectId, prefix);
    if (!removed.changes) throw new HttpError(404, `${prefix} is not excluded.`);
    this.timeline.invalidateExclusionCache?.(projectId);
    return { pathPrefix: prefix };
  }

  // ── failures ─────────────────────────────────────────────────────────────

  /**
   * Replaces the failure set for a project with what the latest scan produced.
   * A failure that no longer occurs is resolved rather than deleted, so a retry
   * that works is visible.
   */
  recordFailures(projectId, failures) {
    this.replaceFailures(projectId, failures, false);
  }

  /**
   * Files the latest full index could not read, or read only in part. A
   * re-read of some kinds of file (`paths`) speaks only for those files.
   */
  recordIndexProblems(projectId, problems, paths = null) {
    this.replaceFailures(projectId, problems, true, paths);
  }

  /**
   * Upserts `failures`, then resolves open rows of the same kind that no
   * longer occur. A path holds one row, so an open row of the other kind is
   * left alone: a file briefly locked must not hide that it cannot be read.
   */
  replaceFailures(projectId, failures, indexProblems, paths = null) {
    const ownsCode = (code) => INDEX_PROBLEM_CODES.has(code) === indexProblems;
    const timestamp = now();
    const seen = new Set(failures.map((failure) => failure.path));
    const codes = [...INDEX_PROBLEM_CODES].map((code) => `'${code}'`).join(', ');
    const insert = this.db.prepare(`
      INSERT INTO index_failures(id, project_id, path, code, reason, detected_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL)
      ON CONFLICT(project_id, path) DO UPDATE SET code = excluded.code, reason = excluded.reason, resolved_at = NULL
      WHERE index_failures.resolved_at IS NOT NULL OR index_failures.code ${indexProblems ? 'IN' : 'NOT IN'} (${codes})
    `);
    for (const failure of failures) {
      insert.run(crypto.randomUUID(), projectId, failure.path, failure.code, failure.reason, timestamp);
    }
    const open = this.db.prepare('SELECT id, path, code FROM index_failures WHERE project_id = ? AND resolved_at IS NULL').all(projectId);
    const resolve = this.db.prepare('UPDATE index_failures SET resolved_at = ? WHERE id = ?');
    for (const row of open) {
      if (ownsCode(row.code) && !seen.has(row.path) && (!paths || paths.has(row.path))) resolve.run(timestamp, row.id);
    }
  }

  /** A file the indexer read but could not turn into indexed objects. */
  recordParseFailure(projectId, filePath, code, reason) {
    this.db.prepare(`
      INSERT INTO index_failures(id, project_id, path, code, reason, detected_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL)
      ON CONFLICT(project_id, path) DO UPDATE SET code = excluded.code, reason = excluded.reason, resolved_at = NULL
    `).run(crypto.randomUUID(), projectId, filePath, code, reason, now());
  }

  failures(projectId, options = {}) {
    // Resolved rows are history; a folder re-read many times holds thousands.
    const stored = this.db.prepare(`
      SELECT * FROM index_failures WHERE project_id = ? AND (? OR resolved_at IS NULL) ORDER BY detected_at DESC, path
    `).all(projectId, options.includeResolved ? 1 : 0)
      .map((row) => ({
        id: row.id,
        path: row.path,
        code: row.code,
        reason: row.reason,
        detectedAt: row.detected_at,
        resolvedAt: row.resolved_at,
        // Index problems clear when the file changes, not on a retry.
        retryable: row.code !== 'UNSUPPORTED_FORMAT' && !INDEX_PROBLEM_CODES.has(row.code),
      }));
    const drawingProblems = this.drawingProblemsAt(projectId);
    return [...stored, ...drawingProblems.filter((problem) => !stored.some((entry) => entry.path === problem.path))];
  }

  /**
   * Drawings in the current snapshot that were read only in part. Only each
   * drawing's recorded status is needed, so this reads the version rows
   * directly: mapping them as searchable objects parsed every PDF again.
   */
  drawingProblemsAt(projectId) {
    const project = this.timeline.getProject(projectId);
    const snapshotId = project.currentSnapshotId;
    if (!snapshotId) return [];
    const cached = this.drawingProblems.get(snapshotId);
    if (cached) return cached;
    this.dependencies.ensureIndex(projectId, snapshotId);
    const problems = new Map();
    for (const row of this.timeline.objectVersions.resolvedTypes(snapshotId, ['DRAWING']).rows) {
      const metadata = json(row.metadata_json, {});
      if (row.project_id !== projectId || !metadata.extractionStatus || metadata.extractionStatus === 'ready') continue;
      // Drawings indexed before informational DXF notes stopped marking a
      // plan partial still carry that status; only real problems count.
      const own = (metadata.warnings ?? []).filter((warning) => !isInformationalDxfWarning(warning));
      if (metadata.extractionStatus === 'partial' && !own.length) continue;
      const previous = problems.get(row.path);
      const warnings = [...new Set([...(previous?.warnings ?? []), ...own])];
      problems.set(row.path, {
        id: `drawing:${row.object_id}`, path: row.path, code: `DRAWING_${metadata.extractionStatus.toUpperCase()}`,
        reason: warnings.join(' ') || 'Some drawing measurements could not be indexed.', warnings,
        detectedAt: this.timeline.snapshotRecord(snapshotId).createdAt, resolvedAt: null,
        retryable: false,
      });
    }
    const result = [...problems.values()];
    this.drawingProblems.set(snapshotId, result);
    return result;
  }

  // ── status ───────────────────────────────────────────────────────────────

  /** What is indexed right now, per granted directory and per subdirectory. */
  status(projectId) {
    const project = this.timeline.getProject(projectId);
    const snapshot = this.timeline.getSnapshot(project.currentSnapshotId);
    this.dependencies.ensureIndex(projectId, snapshot.id);

    const objectCount = this.timeline.objectVersions.resolved(snapshot.id).rows
      .filter((row) => row.project_id === projectId).length;

    const lastEvent = this.db.prepare(`
      SELECT occurred_at, source, title FROM timeline_events
      WHERE project_id = ? ORDER BY occurred_at DESC LIMIT 1
    `).get(projectId);

    const failures = this.failures(projectId);
    const exclusions = this.exclusions(projectId);
    const failuresByDirectory = new Map();
    for (const failure of failures) {
      const top = failure.path.split('/')[0] || '.';
      failuresByDirectory.set(top, (failuresByDirectory.get(top) ?? 0) + 1);
    }

    const directories = new Map();
    for (const file of snapshot.files) {
      const top = file.path.includes('/') ? file.path.split('/')[0] : '.';
      const entry = directories.get(top) ?? { name: top, files: 0 };
      entry.files += 1;
      directories.set(top, entry);
    }
    for (const exclusion of exclusions) {
      const top = exclusion.pathPrefix.split('/')[0];
      if (!directories.has(top)) directories.set(top, { name: top, files: 0 });
    }

    const rows = [...directories.values()].map((entry) => {
      const excluded = exclusions.some((exclusion) => entry.name === exclusion.pathPrefix
        || exclusion.pathPrefix.startsWith(`${entry.name}/`));
      const errors = failuresByDirectory.get(entry.name) ?? 0;
      return {
        ...entry,
        excluded,
        errors,
        health: excluded ? 'excluded' : errors ? `${errors} error${errors === 1 ? '' : 's'}` : 'healthy',
      };
    }).sort((a, b) => a.name.localeCompare(b.name));

    const workspace = this.timeline.listProjects();
    const active = workspace.filter((entry) => entry.active ?? entry.workspaceActive ?? true);
    const freshness = this.dependencies.indexFreshness(projectId);
    return {
      freshness,
      project: {
        id: project.id,
        name: project.name,
        rootPath: project.rootPath,
        version: snapshot.version,
        files: snapshot.files.length,
        dependencies: objectCount,
        readerBehind: freshness.stale,
        indexedAt: this.db.prepare('SELECT indexed_at FROM snapshot_object_indexes WHERE snapshot_id = ?')
          .get(snapshot.id)?.indexed_at ?? null,
        lastScanAt: lastEvent?.occurred_at ?? null,
        lastScanTitle: lastEvent?.title ?? null,
      },
      workspace: {
        directories: active.length,
        files: active.reduce((total, entry) => total + (entry.fileCount ?? 0), 0),
      },
      directories: rows,
      grantedDirectories: workspace.map((entry) => ({
        id: entry.id,
        name: entry.name,
        rootPath: entry.rootPath,
        files: entry.fileCount ?? 0,
        active: entry.active ?? entry.workspaceActive ?? true,
      })),
      exclusions,
      failures,
    };
  }

  // ── operations ───────────────────────────────────────────────────────────

  add(rootPath, actor, name = null) {
    return this.timeline.importProject(rootPath, actor, { name });
  }

  refresh(projectId, actor) {
    const capture = this.timeline.capture(projectId, actor, { source: 'EXPLICIT_CHECKPOINT' });
    const project = this.timeline.getProject(projectId);
    this.dependencies.ensureIndex(project.id, project.currentSnapshotId);
    return capture;
  }

  /**
   * Re-reads the files with the current reader. `refresh` looks for changed
   * files and finds none when only the reader improved; this records the better
   * reading as a new version, leaving every earlier one as it was read then.
   */
  reindex(projectId, actor, options = {}) {
    return this.dependencies.reindex(projectId, actor, options);
  }

  /** Retries one previously failed path without rescanning everything else. */
  retry(projectId, filePath, actor) {
    const failure = this.db.prepare('SELECT * FROM index_failures WHERE project_id = ? AND path = ?')
      .get(projectId, filePath);
    if (!failure) throw new HttpError(404, `${filePath} is not a recorded indexing failure.`);
    if (failure.code === 'UNSUPPORTED_FORMAT') {
      throw new HttpError(409, `${filePath} cannot be retried: ${failure.reason}.`);
    }
    const capture = this.refresh(projectId, actor);
    const stillFailing = this.db.prepare('SELECT resolved_at FROM index_failures WHERE project_id = ? AND path = ?')
      .get(projectId, filePath);
    return { capture, resolved: Boolean(stillFailing?.resolved_at) };
  }
}
