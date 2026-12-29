// Recording a save reads only the changed files' objects from the index before
// it. These tests record the same edits twice, once that way and once reading
// the whole index, and compare every row the two libraries wrote.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { removeAtExit } from './fixtures/cleanup.js';

const actor = { id: 'human:changed-file', displayName: 'Changed file test', actorType: 'HUMAN_SELF' };
const FILES = 12;

const table = (file, changed = null) => `site,metric,amount\n${Array.from({ length: 12 }, (_, row) =>
  `site-${file}-${row},metric-${row % 3},${row === changed ? 999_000 + file : file * 1000 + row}`).join('\n')}\n`;

// Every sentence has its own words, so each reworded one has a single best match.
const note = (file, revision = 0) => `# Station ${file}\n\n${['north', 'south', 'east'].map((side, line) =>
  `The ${side} well at station ${file} was sampled on day ${file * 10 + line} and read ${line === 1 ? 40 + revision : 7} units.`).join('\n\n')}\n`;

function writeFolder(root) {
  fs.mkdirSync(path.join(root, 'tables'), { recursive: true });
  fs.mkdirSync(path.join(root, 'notes'));
  for (let file = 0; file < FILES; file += 1) {
    fs.writeFileSync(path.join(root, 'tables', `t${file}.csv`), table(file));
    fs.writeFileSync(path.join(root, 'notes', `n${file}.md`), note(file));
  }
  // A path that continues another, which sorts right after it.
  fs.writeFileSync(path.join(root, 'notes', 'n9.md.copy.md'), note(31));
}

/** A library over its own copy of the folder. `whole` makes every save read the whole index before it. */
function library(t, { whole = false } = {}) {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-changed-file-')));
  removeAtExit(sandbox);
  const root = path.join(sandbox, 'project');
  writeFolder(root);
  const reads = { part: 0, whole: 0 };
  const apps = [];
  const open = () => {
    const app = createApplication({ dataDir: path.join(sandbox, 'data'), watchProjects: false });
    const versions = app.timeline.objectVersions;
    const changedFrom = versions.changedFrom.bind(versions);
    versions.changedFrom = (...args) => {
      const changed = whole ? null : changedFrom(...args);
      reads[changed ? 'part' : 'whole'] += 1;
      return changed;
    };
    apps.push(app);
    return app;
  };
  const state = { root, reads, open, app: open() };
  state.projectId = state.app.timeline.importProject(root, actor).project.id;
  state.app.dependencies.ensureIndex(state.projectId);
  t.after(async () => { for (const app of apps) await app.close(); });
  return state;
}

/** Drops the index this process holds in memory, as a restart or a folder too large to keep does. */
const forget = (state) => state.app.timeline.objectVersions.clear();

function save(state, app = state.app) {
  assert.equal(app.timeline.capture(state.projectId, actor, { source: 'WATCHER' }).changed, true);
  app.dependencies.ensureIndex(state.projectId);
}

/** Every row the indexes of a library recorded, with keys and version numbers for ids. */
function recorded({ app }) {
  const all = (sql) => app.db.prepare(sql).all().map((row) => ({ ...row }));
  return {
    versions: all(`SELECT s.version, o.object_key, o.object_type, v.path, v.anchor_json, v.label, v.value_text, v.search_text,
        v.content_hash, v.metadata_json FROM scientific_object_versions v JOIN scientific_objects o ON o.id = v.object_id
      JOIN snapshots s ON s.id = v.snapshot_id ORDER BY s.version, o.object_key`),
    removals: all(`SELECT s.version, o.object_key FROM scientific_object_removals r JOIN scientific_objects o ON o.id = r.object_id
      JOIN snapshots s ON s.id = r.snapshot_id ORDER BY s.version, o.object_key`),
    changes: all(`SELECT s.version, o.object_key, c.kind, bs.version AS before_version, a.snapshot_id = c.snapshot_id AS recorded_here
      FROM object_changes c JOIN scientific_objects o ON o.id = c.object_id JOIN snapshots s ON s.id = c.snapshot_id
      LEFT JOIN scientific_object_versions b ON b.id = c.before_version_id LEFT JOIN snapshots bs ON bs.id = b.snapshot_id
      LEFT JOIN scientific_object_versions a ON a.id = c.after_version_id ORDER BY s.version, o.object_key`),
    successions: all(`SELECT s.version, o.object_key, old.object_key AS replaces, vs.version AS replaced_version
      FROM passage_successions p JOIN scientific_objects o ON o.id = p.object_id JOIN snapshots s ON s.id = p.snapshot_id
      JOIN scientific_object_versions v ON v.id = p.replaces_version_id JOIN scientific_objects old ON old.id = v.object_id
      JOIN snapshots vs ON vs.id = v.snapshot_id ORDER BY s.version, o.object_key`),
    counts: all(`SELECT s.version, i.object_count, b.version AS base FROM snapshot_object_indexes i JOIN snapshots s ON s.id = i.snapshot_id
      LEFT JOIN object_index_bases l ON l.snapshot_id = i.snapshot_id LEFT JOIN snapshots b ON b.id = l.base_snapshot_id
      ORDER BY s.version`),
  };
}

/** Project files are named by ids of each library's own; object keys carry them. */
function comparable(state) {
  const names = new Map();
  for (const { id, path: filePath } of state.app.db.prepare(`SELECT f.project_file_id AS id, f.path FROM snapshot_files f
    JOIN snapshots s ON s.id = f.snapshot_id ORDER BY s.version, f.path`).all()) {
    if (!names.has(id)) names.set(id, `<${names.size}:${filePath}>`);
  }
  const text = JSON.stringify(recorded(state)).replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => names.get(id) ?? id);
  const result = JSON.parse(text);
  for (const [name, rows] of Object.entries(result)) {
    if (name !== 'counts') rows.sort((left, right) => (JSON.stringify(left) < JSON.stringify(right) ? -1 : 1));
  }
  return result;
}

const at = (state, ...parts) => path.join(state.root, ...parts);
const EDITS = [
  ['a reworded sentence', (s) => fs.writeFileSync(at(s, 'notes', 'n3.md'), note(3, 1))],
  ['one changed cell', (s) => fs.writeFileSync(at(s, 'tables', 't1.csv'), table(1, 4))],
  ['the same file again', (s) => fs.writeFileSync(at(s, 'notes', 'n3.md'), note(3, 2))],
  ['a deleted file', (s) => fs.unlinkSync(at(s, 'tables', 't5.csv'))],
  ['a renamed file', (s) => fs.renameSync(at(s, 'tables', 't2.csv'), at(s, 'tables', 'renamed.csv'))],
  ['a new file, and an edit', (s) => {
    fs.writeFileSync(at(s, 'notes', 'new.md'), note(30));
    fs.writeFileSync(at(s, 'notes', 'n4.md'), note(4, 5));
  }],
  ['the renamed file edited', (s) => fs.writeFileSync(at(s, 'tables', 'renamed.csv'), table(2, 7))],
  ['a file moved to another folder and one deleted', (s) => {
    fs.renameSync(at(s, 'notes', 'n6.md'), at(s, 'tables', 'n6.md'));
    fs.unlinkSync(at(s, 'notes', 'n7.md'));
  }],
  ['the deleted file back', (s) => fs.writeFileSync(at(s, 'tables', 't5.csv'), table(5))],
  ['a file emptied', (s) => fs.writeFileSync(at(s, 'notes', 'n8.md'), '')],
  ['a file whose name continues another', (s) => fs.writeFileSync(at(s, 'notes', 'n9.md.copy.md'), note(31, 2))],
  ['a value put back', (s) => fs.writeFileSync(at(s, 'tables', 't1.csv'), table(1))],
  ['a file renamed to the name another just left', (s) => {
    fs.renameSync(at(s, 'notes', 'n1.md'), at(s, 'notes', 'moved.md'));
    fs.renameSync(at(s, 'notes', 'n2.md'), at(s, 'notes', 'n1.md'));
  }],
  ['the file under that name edited', (s) => fs.writeFileSync(at(s, 'notes', 'n1.md'), note(2, 4))],
  ['two files swapped', (s) => {
    fs.renameSync(at(s, 'notes', 'n1.md'), at(s, 'notes', 'held.md'));
    fs.renameSync(at(s, 'notes', 'moved.md'), at(s, 'notes', 'n1.md'));
    fs.renameSync(at(s, 'notes', 'held.md'), at(s, 'notes', 'moved.md'));
  }],
  ['a file with an unusual name', (s) => fs.writeFileSync(at(s, 'notes', "l'été 100% \u{1F9EA} _x.md"), note(32))],
  ['that file edited', (s) => fs.writeFileSync(at(s, 'notes', "l'été 100% \u{1F9EA} _x.md"), note(32, 1))],
  ['that file deleted', (s) => fs.unlinkSync(at(s, 'notes', "l'été 100% \u{1F9EA} _x.md"))],
];

test('a save records the same rows from its changed files as from the whole index', (t) => {
  const part = library(t);
  const whole = library(t, { whole: true });
  for (const [name, edit] of EDITS) {
    for (const state of [part, whole]) {
      forget(state);
      edit(state);
      save(state);
    }
    assert.deepEqual(comparable(part), comparable(whole), name);
  }
  assert.equal(part.reads.part, EDITS.length, 'each save read only its changed files');
  assert.equal(whole.reads.part, 0);
  const { changes, successions } = recorded(part);
  assert.deepEqual([...new Set(changes.map((row) => row.kind))].sort(), ['added', 'modified', 'moved', 'removed']);
  assert.ok(successions.length > 0, 'the edits include a reworded passage');
});

test('the changed part of an index is what reading it whole says, at every version and for any files', (t) => {
  const state = library(t);
  for (const [, edit] of EDITS) {
    edit(state);
    save(state);
  }
  const versions = state.app.timeline.objectVersions;
  const snapshots = state.app.db.prepare('SELECT id FROM snapshots ORDER BY version').all();
  const strangers = versions.resolved(snapshots[0].id).rows.filter((_, index) => index % 40 === 0)
    .map((row) => ({ object: { id: row.object_id } }));
  // Every file each object was ever recorded in.
  const recordedIn = new Map();
  for (const row of state.app.db.prepare('SELECT DISTINCT object_id, path FROM scientific_object_versions').all()) {
    recordedIn.set(row.object_id, (recordedIn.get(row.object_id) ?? new Set()).add(row.path));
  }
  let compared = 0;
  for (const [index, { id }] of snapshots.entries()) {
    const all = versions.resolved(id, { fresh: true });
    const paths = [...new Set(all.rows.map((row) => row.path))];
    const files = new Set(state.app.timeline.getSnapshot(id).files.map((file) => file.path));
    assert.ok(paths.every((filePath) => files.has(filePath)), 'an index holds objects only in files its snapshot lists');
    for (let round = 0; round < 4; round += 1) {
      const outside = new Set(paths.filter((_, position) => (position * 7 + index + round * 5) % 11 === 0));
      const carried = new Set([...paths, 'gone.csv'].filter((filePath) => !outside.has(filePath)));
      const listed = new Set(strangers.map(({ object }) => object.id));
      const wanted = (row) => outside.has(row.path) || listed.has(row.object_id);
      const changed = versions.changedFrom(id, all.rows.length * 100, strangers, carried);
      assert.deepEqual(changed.rows.filter(wanted), all.rows.filter(wanted), 'the same rows in the same order');
      for (const row of changed.rows) assert.deepEqual(row, all.byObject.get(row.object_id));
      const asked = (row) => listed.has(row.object_id) || [...recordedIn.get(row.object_id)].some((filePath) => outside.has(filePath));
      assert.ok(changed.rows.every(asked), 'objects never in a changed file are not read');
      compared += changed.rows.length;
    }
  }
  assert.ok(compared > 100);
});

test('another process, a restart, a failed save and rows added later leave nothing stale', (t) => {
  const part = library(t);
  const whole = library(t, { whole: true });
  const both = (step) => { for (const state of [part, whole]) step(state); };
  const same = (name) => assert.deepEqual(comparable(part), comparable(whole), name);
  const write = (file, revision) => (state) => fs.writeFileSync(at(state, 'notes', `n${file}.md`), note(file, revision));

  both((state) => { write(1, 1)(state); save(state); });
  // A second process records two saves this one never saw.
  both((state) => {
    const other = state.open();
    write(1, 2)(state);
    save(state, other);
    fs.unlinkSync(at(state, 'tables', 't9.csv'));
    save(state, other);
    write(1, 3)(state);
    save(state);
  });
  same('after another process saved');

  both((state) => { state.app = state.open(); write(2, 1)(state); save(state); });
  same('after a restart');

  // The index is rolled back, then written by the next request for it.
  both((state) => {
    const { dependencies, timeline } = state.app;
    const saveSummary = dependencies.saveIndexSummary;
    dependencies.saveIndexSummary = () => { throw new Error('disk full'); };
    write(3, 1)(state);
    // The capture's own listener reports the failure instead of throwing it.
    const report = console.error;
    console.error = () => {};
    try {
      timeline.capture(state.projectId, actor, { source: 'WATCHER' });
      assert.throws(() => dependencies.ensureIndex(state.projectId), /disk full/);
    } finally {
      console.error = report;
      dependencies.saveIndexSummary = saveSummary;
    }
    dependencies.ensureIndex(state.projectId);
    write(3, 2)(state);
    save(state);
  });
  same('after a failed save');

  // Objects added to an index after it was written, in the file the next save
  // changes and in one it carries forward.
  both((state) => {
    const { db, dependencies, timeline } = state.app;
    const snapshotId = timeline.getProject(state.projectId).currentSnapshotId;
    const template = timeline.objectVersions.resolved(snapshotId).rows.find((row) => row.path === 'tables/t0.csv' && row.anchor_json);
    const added = ['tables/t0.csv', 'notes/n4.md'].map((filePath) => ({ key: `later:${filePath}`, type: template.object_type,
      path: filePath, anchor: JSON.parse(template.anchor_json), label: 'Later', value: '5', searchText: 'later',
      contentHash: template.content_hash, metadata: {} }));
    const entries = timeline.objectVersions.addAt(snapshotId, dependencies.indexEntries(state.projectId, added));
    db.prepare('UPDATE snapshot_object_indexes SET object_count = object_count + ? WHERE snapshot_id = ?').run(entries.length, snapshotId);
    write(4, 1)(state);
    save(state);
  });
  same('after rows were added later');
  assert.ok(recorded(part).removals.some((row) => row.object_key === 'later:notes/n4.md'));
  assert.ok(!recorded(part).removals.some((row) => row.object_key === 'later:tables/t0.csv'));
  assert.equal(whole.reads.part, 0);
  assert.ok(part.reads.part >= 7, 'the saves read only their changed files');
});

test('a save that changes much of a folder reads the index whole, and one already in memory is used', (t) => {
  const part = library(t);
  const whole = library(t, { whole: true });
  for (const state of [part, whole]) {
    forget(state);
    for (let file = 0; file < 7; file += 1) fs.unlinkSync(at(state, 'tables', `t${file}.csv`));
    save(state);
  }
  assert.deepEqual(part.reads, { part: 0, whole: 1 });
  assert.deepEqual(comparable(part), comparable(whole));

  const { timeline } = part.app;
  timeline.objectVersions.resolved(timeline.getProject(part.projectId).currentSnapshotId);
  for (const state of [part, whole]) {
    fs.writeFileSync(at(state, 'notes', 'n1.md'), note(1, 9));
    save(state);
  }
  assert.deepEqual(part.reads, { part: 0, whole: 1 }, 'the set in memory answered');
  const current = timeline.getProject(part.projectId).currentSnapshotId;
  assert.deepEqual(timeline.objectVersions.sets.get(current).rows.map((row) => row.version_id),
    timeline.objectVersions.resolved(current, { fresh: true }).rows.map((row) => row.version_id));
  assert.deepEqual(comparable(part), comparable(whole));
});

test('a small folder stays in memory from save to save while the server is idle', (t) => {
  const state = library(t);
  const { timeline } = state.app;
  const versions = timeline.objectVersions;
  const current = () => timeline.getProject(state.projectId).currentSnapshotId;
  const ledger = (changed) => fs.writeFileSync(at(state, 'tables', 'ledger.csv'), `account,debit,credit\n${Array.from({ length: 600 }, (_, row) =>
    `account-${row},${row === changed ? 5 : row + 100},${row * 2}`).join('\n')}\n`);
  ledger(null);
  save(state);
  // Room for the folder's objects, but not for them and the changed file's counted again.
  const { rows } = versions.resolved(current());
  const inFile = rows.filter((row) => row.path === 'tables/ledger.csv').length;
  timeline.memoryBudget.limit = Math.floor((rows.length + inFile / 2) * 900);
  for (let revision = 1; revision <= 3; revision += 1) {
    ledger(revision);
    save(state);
    assert.ok(versions.sets.has(current()), `after save ${revision}`);
  }
  assert.deepEqual(versions.sets.get(current()).rows.map((row) => row.version_id),
    versions.resolved(current(), { fresh: true }).rows.map((row) => row.version_id));
});

test('a changed file is read alone while it holds no more than a quarter of the folder', (t) => {
  const state = library(t);
  const versions = state.app.timeline.objectVersions;
  const snapshotId = state.app.timeline.getProject(state.projectId).currentSnapshotId;
  const { rows } = versions.resolved(snapshotId, { fresh: true });
  const inFile = rows.filter((row) => row.path === 'tables/t0.csv');
  const entries = inFile.map((row) => ({ object: { id: row.object_id } }));
  const carried = new Set(rows.map((row) => row.path).filter((filePath) => filePath !== 'tables/t0.csv'));
  assert.deepEqual(versions.changedFrom(snapshotId, inFile.length * 4, entries, carried).rows, inFile);
  assert.equal(versions.changedFrom(snapshotId, inFile.length * 4 - 1, entries, carried), null);
});
