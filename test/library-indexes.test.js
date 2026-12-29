import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, transaction, WAL_SIZE_LIMIT_BYTES } from '../src/db.js';
import { openTableDatabase } from '../src/dependencies/table-storage.js';
import { FORMULA_CELL } from '../src/loop/history.js';
import { removeAtExit } from './fixtures/cleanup.js';

const SMALLER_INDEXES_MIGRATION = 43;
const FORMULA_INDEX = 'scientific_object_versions_formula_idx';
const DROPPED = ['scientific_object_versions_object_hash_idx', 'object_changes_snapshot_idx',
  'document_edit_layer_lookup_idx', 'recommendation_usage_project_time_idx'];

function tempFolder() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-library-indexes-'));
  removeAtExit(folder);
  return folder;
}

const indexNames = (db) => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((row) => row.name));
const plan = (db, sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((row) => row.detail).join('\n');

/** A library as the build before this migration left it. */
function earlierLibrary(databasePath) {
  const db = new DatabaseSync(databasePath);
  for (const name of fs.readdirSync('migrations').sort().filter((item) => Number(item.split('_')[0]) < SMALLER_INDEXES_MIGRATION)) {
    db.exec(fs.readFileSync(path.join('migrations', name), 'utf8'));
  }
  return db;
}

// What a reader may record of a cell: no metadata of formulas, a formula, and
// values that look like one but are not `true`.
const METADATA = ['{}', '{"formula":true}', '{"formula":false}', '{"formula":null}', '{"formula":"true"}',
  '{"nested":{"formula":true}}', '{"text":"\\"formula\\":true"}', '{"row":3,"formula":true}'];
const OBJECTS = 24;
const SNAPSHOTS = 9;

/** Objects read in every snapshot, several times from the same bytes, with every kind of metadata among them. */
function addVersions(db) {
  const insert = db.prepare(`INSERT INTO scientific_object_versions(id, object_id, snapshot_id, path, label, value_text,
    search_text, content_hash, metadata_json, created_at) VALUES (?, ?, ?, 'book.xlsx', 'Total', ?, 'total', ?, ?, '')`);
  const change = db.prepare(`INSERT INTO object_changes(snapshot_id, object_id, kind, before_version_id, after_version_id)
    VALUES (?, ?, 'modified', NULL, ?)`);
  db.exec('PRAGMA foreign_keys = OFF');
  transaction(db, () => {
    for (let object = 0; object < OBJECTS; object += 1) {
      for (let snapshot = 0; snapshot < SNAPSHOTS; snapshot += 1) {
        const version = `v-${object}-${snapshot}`;
        insert.run(version, `o-${object}`, `s-${snapshot}`, String(object * snapshot), `hash-${(object + snapshot) % 4}`,
          METADATA[(object * 5 + snapshot * snapshot) % METADATA.length]);
        change.run(`s-${snapshot}`, `o-${object}`, version);
      }
    }
  });
  db.exec('PRAGMA foreign_keys = ON');
}

const formulaCells = (cell) => `SELECT c.after_version_id AS id, ${cell} AS formula FROM object_changes c
  JOIN scientific_object_versions a ON a.id = c.after_version_id ORDER BY id`;

/** FORMULA_CELL read from the rows themselves, without SQL or an index. */
function formulaCellsByHand(db) {
  const rows = db.prepare('SELECT id, object_id, content_hash, metadata_json FROM scientific_object_versions ORDER BY id').all()
    .map((row) => ({ ...row, formula: JSON.parse(row.metadata_json).formula }));
  return rows.map((row) => {
    const own = typeof row.formula === 'boolean' ? Number(row.formula) : row.formula;
    return { id: row.id, formula: own ?? Number(rows.some((other) => other.object_id === row.object_id
      && other.content_hash === row.content_hash && other.formula === true)) };
  });
}

test('an earlier library loses the indexes nothing needs and keeps every row', () => {
  // Arrange
  const databasePath = path.join(tempFolder(), 'timeline.sqlite');
  const earlier = earlierLibrary(databasePath);
  for (const name of DROPPED) assert.ok(indexNames(earlier).has(name), `${name} is there before`);
  addVersions(earlier);
  const read = (db) => ({
    versions: db.prepare('SELECT * FROM scientific_object_versions ORDER BY rowid').all(),
    changes: db.prepare('SELECT * FROM object_changes ORDER BY object_id, snapshot_id').all(),
    formulas: db.prepare(formulaCells(FORMULA_CELL)).all(),
  });
  const before = read(earlier);
  earlier.close();

  for (let open = 0; open < 2; open += 1) {
    // Act
    const db = openDatabase({ databasePath });

    // Assert
    const names = indexNames(db);
    for (const name of DROPPED) assert.ok(!names.has(name), `${name} is gone`);
    for (const name of [FORMULA_INDEX, 'object_changes_snapshot_kind_idx', 'scientific_object_versions_snapshot_path_idx',
      'scientific_object_versions_snapshot_object_idx']) assert.ok(names.has(name), name);
    assert.deepEqual(read(db), before);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    db.close();
  }
});

test('whether a cell holds a formula reads the same from the index of formula cells as from every row', () => {
  // Arrange
  const db = openDatabase({ databasePath: path.join(tempFolder(), 'timeline.sqlite') });
  addVersions(db);

  // Act
  const indexed = db.prepare(formulaCells(FORMULA_CELL)).all().map((row) => ({ ...row }));

  // Assert
  assert.match(plan(db, formulaCells(FORMULA_CELL)), new RegExp(`SEARCH n USING (COVERING )?INDEX ${FORMULA_INDEX} \\(object_id=\\? AND content_hash=\\?\\)`),
    'a cell saved many times is not compared with each of its versions');
  assert.deepEqual(indexed, formulaCellsByHand(db));
  const marked = db.prepare("SELECT COUNT(*) AS count FROM scientific_object_versions WHERE json_extract(metadata_json, '$.formula') = 1").get().count;
  assert.ok(marked > 0 && marked < OBJECTS * SNAPSHOTS, 'some rows are formulas and some are not');
  db.close();
});

test('each lookup of an object, a snapshot or a file in one still has an index', () => {
  const db = openDatabase({ databasePath: path.join(tempFolder(), 'timeline.sqlite') });
  const versions = 'FROM scientific_object_versions WHERE';
  for (const [sql, columns] of [
    [`SELECT path ${versions} object_id = 'o'`, 'object_id=\\?'],
    [`SELECT 1 ${versions} snapshot_id = 's' AND object_id = 'o'`, '(object_id=\\? AND snapshot_id|snapshot_id=\\? AND object_id)=\\?'],
    [`SELECT object_id, rowid ${versions} snapshot_id = 's'`, 'snapshot_id=\\?'],
    [`SELECT object_id ${versions} snapshot_id = 's' AND path = 'p'`, 'snapshot_id=\\? AND path=\\?'],
    [`SELECT MIN(path) ${versions} snapshot_id = 's' AND path > 'p'`, 'snapshot_id=\\? AND path>\\?'],
    [`SELECT * ${versions} snapshot_id = 's' AND object_id > 'o' ORDER BY object_id LIMIT 9`, 'snapshot_id=\\? AND object_id>\\?'],
    ["SELECT * FROM object_changes WHERE snapshot_id = 's'", 'snapshot_id=\\?'],
    ["SELECT * FROM document_edit_layer_versions WHERE project_file_id = 'f' AND snapshot_id = 's'", 'project_file_id=\\? AND snapshot_id=\\?'],
    ["SELECT * FROM recommendation_usage WHERE project_id = 'p' ORDER BY last_used_at_ms DESC", 'project_id=\\?'],
  ]) {
    assert.match(plan(db, sql), new RegExp(`^SEARCH .* INDEX .*\\(${columns}\\)$`), sql);
  }
  db.close();
});

test('the write-ahead log gives back the room a large write took', () => {
  const folder = tempFolder();
  for (const [name, open] of [['timeline', (databasePath) => openDatabase({ databasePath })], ['tables', openTableDatabase]]) {
    // Arrange: more than the log holds before it is folded into the database.
    const file = path.join(folder, `${name}.sqlite`);
    const db = open(file);
    db.exec('CREATE TABLE filler (body BLOB)');
    const insert = db.prepare('INSERT INTO filler VALUES (zeroblob(?))');
    const { wal_autocheckpoint: pages } = db.prepare('PRAGMA wal_autocheckpoint').get();
    const { page_size: pageSize } = db.prepare('PRAGMA page_size').get();
    insert.run((pages + 1) * pageSize);
    assert.ok(fs.statSync(`${file}-wal`).size > WAL_SIZE_LIMIT_BYTES, `${name}: the log grew to hold the write`);

    // Act
    insert.run(1);

    // Assert
    assert.ok(fs.statSync(`${file}-wal`).size <= WAL_SIZE_LIMIT_BYTES, `${name}: the next write cut it back`);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM filler').get().count, 2);
    db.close();
  }
});
