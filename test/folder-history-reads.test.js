// What a folder held at a snapshot is read from that folder's own history,
// however much history the library's other folders have.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { removeAtExit } from './fixtures/cleanup.js';

const actor = { id: 'human:history', displayName: 'Folder history', actorType: 'HUMAN_SELF' };
const ledger = (value) => `Metric,Value\nCapacity,${value}\nDemand,19\n`;
// The tables a snapshot's files, objects and index summary are stored in.
const HISTORY = /snapshot_files|snapshot_file_removals|snapshot_index_files|scientific_object_versions|scientific_object_removals/;

/** A folder of `files`, imported, then changed by each of `steps` in turn; returns the snapshot of each. */
function history(app, root, files, steps) {
  fs.mkdirSync(root);
  const at = (name) => path.join(root, name);
  const write = (contents) => { for (const [name, text] of Object.entries(contents)) fs.writeFileSync(at(name), text); };
  write(files);
  const project = app.timeline.importProject(root, actor, { watch: false }).project;
  app.dependencies.ensureIndex(project.id);
  const snapshots = [{ id: project.currentSnapshotId, files: Object.keys(files) }];
  for (const step of steps) {
    step({ at, write });
    snapshots.push({ id: app.timeline.capture(project.id, actor).snapshot.id, files: fs.readdirSync(root) });
    app.dependencies.ensureIndex(project.id);
  }
  return snapshots;
}

test('a folder\'s history is read without reading any other folder\'s', (t) => {
  // Arrange: a small folder, beside one with far more files, objects and removals.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-history-'));
  removeAtExit(folder);
  const app = createApplication({ dataDir: path.join(folder, 'data'), watchProjects: false, syncConnections: false });
  t.after(() => app.close());
  const snapshots = history(app, path.join(folder, 'small'), { 'a.csv': ledger(12), 'b.csv': ledger(24), 'notes.md': '# Notes\n\nReviewed.\n' }, [
    ({ write }) => write({ 'a.csv': ledger(15) }),
    ({ at }) => fs.unlinkSync(at('b.csv')),
    ({ write }) => write({ 'b.csv': ledger(24) }),
    ({ at }) => fs.renameSync(at('a.csv'), at('c.csv')),
  ]);
  const many = Array.from({ length: 120 }, (_, file) => `f${file}.csv`);
  history(app, path.join(folder, 'beside'), Object.fromEntries(many.map((name, file) => [name, ledger(file)])), [
    ({ at }) => { for (const name of many.slice(0, 60)) fs.unlinkSync(at(name)); },
    ({ at }) => { for (const name of many.slice(60, 100)) fs.unlinkSync(at(name)); },
  ]);
  const { files, objectVersions: versions } = app.timeline;
  const prepare = app.db.prepare.bind(app.db);
  const hashed = t.mock.method(versions, 'fileHashAt');
  const plans = new Map();
  t.mock.method(app.db, 'prepare', (sql) => {
    if (HISTORY.test(sql) && /^\s*WITH RECURSIVE/.test(sql)) {
      const parameters = Array(sql.match(/\?/g).length).fill(null);
      plans.set(sql, prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...parameters).map((row) => row.detail));
    }
    return prepare(sql);
  });

  // Act and assert: each read, from the database, says what the folder held.
  const fresh = (read) => { files.clear(); versions.clear(); return read(); };
  const readAll = ({ id, files: names }) => {
    assert.deepEqual(fresh(() => files.files(id)).map((file) => file.path), [...names].sort());
    assert.equal(fresh(() => files.count(id)), names.length);
    for (const name of ['a.csv', 'b.csv', 'c.csv']) assert.equal(fresh(() => files.fileAtPath(id, name))?.path, names.find((held) => held === name));
    const { rows } = fresh(() => versions.resolved(id));
    assert.deepEqual([...new Set(rows.map((row) => row.path))].sort(), [...names].sort());
    assert.equal(fresh(() => versions.count(id)), rows.length);
    const types = [...new Set(rows.map((row) => row.object_type))];
    assert.deepEqual(fresh(() => versions.resolvedTypes(id, types)).rows, rows);
    assert.deepEqual(fresh(() => versions.locations(id)).map((row) => row.object_id).sort(), rows.map((row) => row.object_id).sort());
    for (const name of names) {
      const { contentHash } = fresh(() => files.fileAtPath(id, name));
      hashed.mock.resetCalls();
      const inFile = fresh(() => versions.forPath(id, name));
      assert.deepEqual(inFile.map((row) => row.id).sort(), rows.filter((row) => row.path === name).map((row) => row.version_id).sort(), name);
      assert.ok(inFile.every((row) => row.content_hash === contentHash), 'each row carries the file as it was then');
      assert.equal(hashed.mock.callCount(), 1, 'the file is looked up once, not once a row');
    }
    const chain = [...versions.chain(id).keys()];
    const stored = (table) => chain.reduce((sum, link) =>
      sum + prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE snapshot_id = ?`).get(link).count, 0);
    assert.equal(versions.chainEntries(id), stored('scientific_object_versions') + stored('scientific_object_removals'));
    const { counts } = app.dependencies.loadIndexSummary(id);
    assert.deepEqual([...counts].sort(), [...names].sort().map((name) => [name, rows.filter((row) => row.path === name).length]));
  };

  // SQLite plans by the statistics Lasso keeps. They may be of an earlier
  // library, whose every row was recorded by one snapshot: all of one file,
  // or each of its own.
  const oneSnapshot = (oneFile) => () => {
    for (const { tbl, idx, stat } of prepare('SELECT tbl, idx, stat FROM sqlite_stat1 WHERE idx IS NOT NULL').all()) {
      // A table without rowids goes by its own name for its primary key.
      const index = prepare('SELECT name, "unique" AS one FROM pragma_index_list(?) WHERE name = ? OR (? = ? AND origin = \'pk\')').get(tbl, idx, idx, tbl);
      const columns = prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(index.name);
      if (columns[0].name !== 'snapshot_id' || (index.one && columns.length === 1)) continue;
      const [rows] = stat.split(' ');
      // A snapshot has one row for each object or file it names.
      const whole = index.one || columns.at(-1).name === 'object_id' || !oneFile;
      const each = columns.map((_, at) => (whole && at === columns.length - 1 ? '1' : rows));
      prepare('UPDATE sqlite_stat1 SET stat = ? WHERE tbl = ? AND idx = ?').run([rows, ...each].join(' '), tbl, idx);
      skewed.add(tbl);
    }
    app.db.exec('ANALYZE sqlite_schema');
  };
  const skewed = new Set();
  // Or the library had one snapshot.
  const fewSnapshots = () => app.db.exec(`ANALYZE; UPDATE sqlite_stat1 SET stat = '1 1 1 1'
    WHERE tbl IN ('snapshots', 'object_index_bases', 'snapshot_index_summaries'); ANALYZE sqlite_schema`);
  for (const statistics of [() => app.db.exec('ANALYZE'), oneSnapshot(true), oneSnapshot(false), fewSnapshots]) {
    statistics();
    plans.clear();
    snapshots.forEach(readAll);
    // Assert: every table of the history was searched by snapshot, never read from end to end.
    assert.ok(plans.size >= 7, `${plans.size} queries were looked at`);
    for (const [sql, plan] of plans) {
      for (const step of plan) assert.doesNotMatch(step, /^SCAN (v|r|f|s|b)\b|\(ANY\(snapshot_id\)/, sql);
      // Nor searched by snapshot twice, the second time for each row the first found.
      for (const table of ['v', 'r', 'f']) {
        const searches = plan.filter((step) => step.startsWith(`SEARCH ${table} `) && step.includes('(snapshot_id=?'));
        assert.ok(searches.length <= 1, `${searches.join('\n')}\n${sql}`);
      }
    }
  }
  for (const table of HISTORY.source.split('|')) assert.ok(skewed.has(table), `${table} was read by such statistics`);
});

test('statistics of a small library are replaced once it has grown', async (t) => {
  // Arrange: SQLite keeps statistics the second time a library with something in it is opened.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-statistics-'));
  removeAtExit(folder);
  let app;
  const reopen = async () => {
    await app?.close();
    app = createApplication({ dataDir: path.join(folder, 'data'), watchProjects: false, syncConnections: false });
    return Number(app.db.prepare("SELECT stat FROM sqlite_stat1 WHERE idx = 'scientific_object_versions_snapshot_path_idx'").get()?.stat.split(' ')[0]);
  };
  t.after(() => app.close());
  await reopen();
  history(app, path.join(folder, 'small'), { 'a.md': '# Note\n' }, []);
  const small = await reopen();

  // Act
  history(app, path.join(folder, 'large'), Object.fromEntries(Array.from({ length: 60 }, (_, file) => [`f${file}.csv`, ledger(file)])), []);
  const grown = await reopen();

  // Assert
  assert.ok(small >= 1 && small < 5, `${small} rows at first`);
  assert.equal(grown, app.db.prepare('SELECT COUNT(*) AS count FROM scientific_object_versions').get().count);
});
