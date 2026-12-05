import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createApplication } from '../src/server.js';
import { openDatabase } from '../src/db.js';
import { fairDirectoryBudgets, MAX_LOOP_REVIEW } from '../src/loop/service.js';
import { recentHistory, MAX_HISTORY_ENTRIES } from '../src/loop/history.js';
import { linkReviewItems } from '../src/loop/review.js';

function tempDir(prefix = 'lasso-scale-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function httpJson(baseUrl, pathname, { method = 'GET', body = null } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, json: text ? JSON.parse(text) : null };
}

test('Migration 039 installs scalability indexes and notification dismissal table idempotently', async (t) => {
  // Arrange
  const dataDir = tempDir('lasso-mig38-');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const app = createApplication({ dataDir, watchProjects: false });
  t.after(() => app.close());

  // Act
  const indexes = new Set(app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((row) => row.name));
  const table = app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'loop_dismissed_notifications'").get();
  const tempStore = app.db.prepare('PRAGMA temp_store').get().temp_store;

  // Assert
  assert.ok(table, 'loop_dismissed_notifications table exists');
  assert.equal(tempStore, 2, 'PRAGMA temp_store = MEMORY is active');
  for (const name of [
    'project_files_project_idx',
    'object_share_grants_project_created_idx',
    'recommendation_usage_last_used_idx',
    'claim_dependency_versions_source_idx',
    'scientific_object_versions_object_hash_idx',
    'object_changes_snapshot_kind_idx',
    'index_failures_open_detected_idx',
    'provenance_links_project_from_path_idx',
    'review_comments_approval_idx',
  ]) {
    assert.ok(indexes.has(name), `expected index ${name} to exist`);
  }
});

test('A library that ran this branch\'s migration as 038 still gains review priority and the dismissal table', () => {
  // Arrange: every migration through 037, then the scalability migration recorded as 38.
  const root = tempDir('lasso-mig38-clash-');
  const databasePath = path.join(root, 'test.sqlite');
  try {
    const legacy = new DatabaseSync(databasePath);
    for (const name of fs.readdirSync('migrations').sort().filter((item) => Number(item.split('_')[0]) <= 37)) {
      legacy.exec(fs.readFileSync(path.join('migrations', name), 'utf8'));
    }
    legacy.exec(fs.readFileSync(path.join('migrations', '039_scalability_and_notifications.sql'), 'utf8')
      .replace('VALUES (39,', 'VALUES (38,'));
    legacy.close();

    // Act
    const db = openDatabase({ databasePath });
    const priority = db.prepare('PRAGMA table_info(review_requests)').all().some((column) => column.name === 'priority');
    const dismissals = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'loop_dismissed_notifications'").get();
    db.close();

    // Assert
    assert.ok(priority, 'review_requests.priority is added though version 38 was already recorded');
    assert.ok(dismissals, 'the dismissal table is kept');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('POST /api/workspace/directories/batch pauses and resumes multiple directories in one request', async (t) => {
  // Arrange
  const root = tempDir('lasso-batch-');
  const dataDir = path.join(root, 'data');
  const folders = [1, 2, 3].map((n) => {
    const dir = path.join(root, `folder-${n}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `note-${n}.txt`), `Metric ${n} is ${n * 100}.\n`);
    return dir;
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = createApplication({ dataDir, watchProjects: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => app.close());

  const added = await app.workspace.add(folders);
  const [d1, d2, d3] = added.directories;

  // Act
  const res = await httpJson(baseUrl, '/api/workspace/directories/batch', {
    method: 'POST',
    body: { changes: [{ id: d1.id, active: false }, { id: d3.id, active: false }] },
  });

  // Assert
  assert.equal(res.status, 200);
  const activeById = new Map(res.json.directories.map((dir) => [dir.id, dir.active]));
  assert.equal(activeById.get(d1.id), false);
  assert.equal(activeById.get(d2.id), true);
  assert.equal(activeById.get(d3.id), false);
});

test('fairDirectoryBudgets prevents one oversized directory from starving other directories', () => {
  // Arrange
  const directories = [
    { id: 'huge', fileCount: 30_000 },
    { id: 'small1', fileCount: 50 },
    { id: 'small2', fileCount: 120 },
  ];

  // Act
  const budgets = fairDirectoryBudgets(directories, 25_000);

  // Assert
  assert.equal(budgets[1], 50, 'small directory 1 keeps all 50 files');
  assert.equal(budgets[2], 120, 'small directory 2 keeps all 120 files');
  assert.equal(budgets[0], 25_000 - 170, 'huge directory receives the remaining budget');
});

test('Loop review capping, pagination, and persisted notification dismissal work end to end', async (t) => {
  // Arrange
  const root = tempDir('lasso-notif-');
  const dataDir = path.join(root, 'data');
  const folder = path.join(root, 'project');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'readme.txt'), 'Alpha value is 42.\n');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = createApplication({ dataDir, watchProjects: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => app.close());

  const state = await app.workspace.add([folder]);
  const projectId = state.directories[0].id;
  // Seed 650 open index failures (exceeding MAX_LOOP_REVIEW = 500).
  const insertFailure = app.db.prepare(`
    INSERT INTO index_failures (id, project_id, path, code, reason, detected_at, resolved_at)
    VALUES (?, ?, ?, 'UNREADABLE_CONTENT', 'Damaged archive', ?, NULL)
  `);
  const now = new Date().toISOString();
  for (let i = 0; i < 650; i += 1) {
    insertFailure.run(`fail-${i}`, projectId, `broken-${String(i).padStart(4, '0')}.pdf`, now);
  }

  // Act 1: Check /api/loop capping and /api/loop/review pagination.
  const overview = await httpJson(baseUrl, '/api/loop');
  const page2 = await httpJson(baseUrl, '/api/loop/review?offset=500&limit=200&kind=unreadable');

  // Assert 1
  assert.equal(overview.status, 200);
  assert.equal(overview.json.review.length, MAX_LOOP_REVIEW);
  assert.equal(overview.json.reviewTotal, 650);
  assert.equal(overview.json.reviewTruncated, true);
  assert.equal(page2.status, 200);
  assert.equal(page2.json.items.length, 150);
  assert.equal(page2.json.total, 650);
  assert.equal(page2.json.hasMore, false);

  // Act 2: Dismiss 2 items, verify ETag changes and items disappear, then restore.
  const toDismiss = [overview.json.review[0].id, overview.json.review[1].id];
  const etagBefore = overview.headers.get('etag');
  const dismissRes = await httpJson(baseUrl, '/api/loop/notifications/dismiss', {
    method: 'POST',
    body: { itemIds: toDismiss },
  });
  const afterDismiss = await httpJson(baseUrl, '/api/loop');
  const restoreRes = await httpJson(baseUrl, '/api/loop/notifications/dismiss', {
    method: 'DELETE',
    body: { all: true },
  });
  const afterRestore = await httpJson(baseUrl, '/api/loop');

  // Assert 2
  assert.equal(dismissRes.status, 200);
  assert.equal(dismissRes.json.dismissed, 2);
  assert.notEqual(afterDismiss.headers.get('etag'), etagBefore);
  assert.equal(afterDismiss.json.reviewTotal, 648);
  assert.equal(afterDismiss.json.dismissedReviewCount, 2);
  assert.equal(restoreRes.status, 200);
  assert.equal(afterRestore.json.reviewTotal, 650);
  assert.equal(afterRestore.json.dismissedReviewCount, 0);
});

test('AI_RECORD events do not starve Recent Changes past MAX_HISTORY_ENTRIES', async (t) => {
  // Arrange
  const root = tempDir('lasso-airec-');
  const dataDir = path.join(root, 'data');
  const folder = path.join(root, 'project');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'doc.txt'), 'Initial line\n');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = createApplication({ dataDir, watchProjects: false });
  t.after(() => app.close());

  const state = await app.workspace.add([folder]);
  const projectId = state.directories[0].id;
  const project = app.timeline.getProject(projectId);
  const file = app.timeline.snapshotFiles(project.currentSnapshotId)[0];
  const actorRow = app.db.prepare('SELECT id FROM actors LIMIT 1').get();
  // Insert 520 newer AI_RECORD events after the real IMPORT event.
  const baseMs = Date.now() + 10_000;
  const insertSnapshot = app.db.prepare(`
    INSERT INTO snapshots (id, project_id, version, created_at, manifest_hash, files_base_snapshot_id)
    VALUES (?, ?, ?, ?, 'h', ?)
  `);
  const insertEvent = app.db.prepare(`
    INSERT INTO timeline_events (id, project_id, previous_snapshot_id, resulting_snapshot_id, actor_id, occurred_at, source, title)
    VALUES (?, ?, NULL, ?, ?, ?, 'AI_RECORD', 'AI record stamped')
  `);
  const insertChange = app.db.prepare(`
    INSERT INTO file_changes (id, event_id, project_file_id, path_before, path_after, change_type, content_hash_before, content_hash_after, structured_diff_json)
    VALUES (?, ?, ?, ?, ?, 'MODIFIED', ?, ?, '{}')
  `);
  app.db.exec('BEGIN IMMEDIATE');
  for (let i = 0; i < MAX_HISTORY_ENTRIES + 20; i += 1) {
    const sid = `ai-snap-${i}`;
    const eid = `ai-rec-${i}`;
    const ts = new Date(baseMs + i).toISOString();
    insertSnapshot.run(sid, projectId, 10 + i, ts, project.currentSnapshotId);
    insertEvent.run(eid, projectId, sid, actorRow.id, ts);
    insertChange.run(`fc-${i}`, eid, file.projectFileId, file.path, file.path, file.contentHash, file.contentHash);
  }
  app.db.exec('COMMIT');

  // Act
  const history = recentHistory(app.db, [projectId], baseMs + 1000);

  // Assert
  assert.ok(history.entries.length >= 1, 'real events remain visible despite 520 newer AI_RECORD events');
});

test('compareScan rename matching handles 1,000 moved files in linear time', async (t) => {
  // Arrange
  const dataDir = tempDir('lasso-rename-');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const app = createApplication({ dataDir, watchProjects: false });
  t.after(() => app.close());
  const previousFiles = [];
  const scannedFiles = [];
  for (let i = 0; i < 1_000; i += 1) {
    previousFiles.push({
      projectFileId: `pf-${i}`, path: `old/file-${i}.txt`, contentHash: `hash-${i}`, device: 1, inode: 10000 + i, size: 10, mtimeMs: 1, ctimeMs: 1,
    });
    scannedFiles.push({
      path: `new/file-${i}.txt`, contentHash: `hash-${i}`, device: 1, inode: 10000 + i, size: 10, mtimeMs: 1, ctimeMs: 1,
    });
  }

  // Act
  const started = performance.now();
  const { changes } = app.timeline.compareScan(previousFiles, scannedFiles);
  const elapsedMs = performance.now() - started;

  // Assert
  assert.equal(changes.length, 1_000);
  assert.ok(changes.every((c) => c.changeType === 'MOVED'));
  assert.ok(elapsedMs < 250, `expected linear rename match under 250ms, took ${elapsedMs.toFixed(1)}ms`);
});

test('linkReviewItems deduplicates 2,000 stale links per source without quadratic blowup', () => {
  // Arrange
  const dependencies = Array.from({ length: 2_000 }, (_, i) => ({
    id: `dep-${i}`,
    projectId: 'p1',
    documentPath: `doc-${i % 200}.md`,
    status: 'STALE',
    spanText: '100',
    source: { projectId: 'p1', path: 'sheet.xlsx', label: 'Total', valueText: '100' },
  }));

  // Act
  const started = performance.now();
  const items = linkReviewItems(dependencies, () => 'f1');
  const elapsedMs = performance.now() - started;

  // Assert
  assert.equal(items.length, 1);
  assert.equal(items[0].documents.length, 200);
  assert.equal(items[0].links.length, 50);
  assert.ok(elapsedMs < 100, `expected O(L) link grouping under 100ms, took ${elapsedMs.toFixed(1)}ms`);
});
