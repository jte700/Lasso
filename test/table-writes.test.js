import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { TableIndex, TableWriter, writeTable } from '../src/dependencies/table-index.js';
import { chunkRowIds, contentKey, storedTerms } from '../src/dependencies/table-storage.js';
import { narrowRow } from '../src/dependencies/tabular.js';
import { trailingTableNotes } from '../src/dependencies/tabular-objects.js';
import { removeAtExit } from './fixtures/cleanup.js';

// Writing tables to the table index: rows together, and without looking up
// what an earlier version already stored. Neither may change what is stored.

function scratch() {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-table-writes-')));
  removeAtExit(directory);
  return directory;
}

/** Numbers that look random and are the same every run. */
function generator(seed) {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % limit;
  };
}

const numbered = (rows, extra = {}) => ({ rows, rowNumbers: rows.map((_, index) => index), ...extra });
const wardRows = (label, count) => [['Ward', 'Glucose', 'Lactate'],
  ...Array.from({ length: count }, (_, row) => [`${label} ward ${row}`, `${row % 90}`, `${row % 7}`])];

/** Everything the index stores, as text; how a chunk is found by its text is not part of what it says. */
function stored(db) {
  const all = (sql) => {
    const statement = db.prepare(sql);
    statement.setReadBigInts(true);
    return statement.all().map((row) => JSON.stringify(row, (_, value) => (typeof value === 'bigint' ? String(value)
      : value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value)));
  };
  return {
    tables: all('SELECT id, content_hash, sheet, position, version, row_count, shape_json, extras_json, complete FROM tables ORDER BY id'),
    bodies: all('SELECT id, hash, cells_json, display_json, formula_columns, term_columns, refs FROM table_row_bodies ORDER BY id'),
    terms: all('SELECT * FROM table_row_terms ORDER BY label_column, term, row_id'),
    chunks: all('SELECT id, hash, row_count, entries, refs FROM table_chunks ORDER BY id'),
    parts: all('SELECT * FROM table_parts ORDER BY table_id, first_ordinal'),
  };
}

/** Counts every use again from the chunks and parts, and every name from its row, and compares them with what is stored. */
function assertExact(db) {
  const uses = new Map();
  for (const { entries, row_count: count } of db.prepare('SELECT entries, row_count FROM table_chunks').all()) {
    for (const id of chunkRowIds(entries, count)) uses.set(id, (uses.get(id) ?? 0) + 1);
  }
  const bodies = db.prepare('SELECT id, refs, cells_json, term_columns FROM table_row_bodies').all();
  const names = new Set();
  for (const body of bodies) {
    assert.equal(body.refs, uses.get(body.id) ?? 0, `row ${body.id} counts the chunks that hold it`);
    uses.delete(body.id);
    for (const [column, term] of storedTerms(body.cells_json, body.term_columns)) names.add(`${column}|${term}|${body.id}`);
  }
  assert.equal(uses.size, 0, 'every row a chunk holds is stored');
  assert.deepEqual(db.prepare('SELECT label_column, term, row_id FROM table_row_terms').all()
    .map((row) => `${row.label_column}|${row.term}|${row.row_id}`).filter((name) => !names.delete(name)), [], 'every name belongs to a row');
  assert.equal(names.size, 0, 'every row has its names');
  assert.deepEqual(db.prepare(`SELECT c.id FROM table_chunks c WHERE c.refs != (SELECT COUNT(*) FROM table_parts p WHERE p.chunk_id = c.id)`).all(), [],
    'every chunk counts the tables that use it');
  assert.deepEqual(db.prepare('SELECT chunk_id FROM table_parts WHERE chunk_id NOT IN (SELECT id FROM table_chunks)').all(), []);
}

const cellsOf = (index, id) => index.rows(id, 0, Number.MAX_SAFE_INTEGER).map((row) => row.cells);

/** Versions of one table, each a few edits from the last: every kind of change a file sees. */
function versions(count) {
  const pick = generator(7);
  let rows = wardRows('Hospital', 2_600);
  const output = [];
  for (let version = 0; version < count; version += 1) {
    rows = rows.map((cells) => [...cells]);
    const at = 1 + pick(rows.length - 60);
    if (version % 6 === 1) rows[at][2] = `edited ${version}`;
    if (version % 6 === 2) rows.splice(at, 0, [`Inserted ${version}`, '1', '1']);
    if (version % 6 === 3) rows.splice(at, 40);
    if (version % 6 === 4) rows.push(...rows.slice(1, 200).map((cells) => [...cells]));
    if (version % 6 === 5) rows.splice(at, 50, ...Array.from({ length: 50 }, () => ['Same name', '1', '1']));
    // Names read from another column: the same cells, found another way.
    const shown = version % 5 === 4 ? rows.map(([name, ...rest]) => [rest[0], name, ...rest.slice(1)]) : rows;
    const formulas = version % 4 === 3 ? new Map([[at, new Set([1])]]) : null;
    const displayRows = version % 7 === 6 ? shown.map((_, row) => (row === at ? { 1: '12%' } : null)) : [];
    output.push(numbered(shown, { formulas, displayRows, ...(version % 8 === 7 ? { sheet: 'Wards', position: 1 } : {}) }));
  }
  return output;
}

test('A table written from what its earlier versions stored is stored as if every row were looked up', () => {
  // Arrange: in one index every chunk forgets the text it was read from, so nothing is found by it.
  const quick = new TableIndex(scratch());
  const slow = new TableIndex(scratch());
  const tables = versions(24);

  for (const [position, table] of tables.entries()) {
    // Act
    const id = writeTable(quick.db, `version-${position}`, table);
    slow.db.exec('UPDATE table_chunks SET head = NULL, content = NULL');
    writeTable(slow.db, `version-${position}`, table);

    // Assert
    assert.deepEqual(cellsOf(quick, id), table.rows, `version ${position} reads back as it was written`);
  }
  assert.deepEqual(stored(quick.db), stored(slow.db));
  assertExact(quick.db);

  // Act: every version but the last goes, with whatever only it used.
  quick.keep = () => new Set([`version-${tables.length - 1}`]);
  for (let batch = quick.cleanup(); Object.values(batch).some(Boolean); batch = quick.cleanup()) assertExact(quick.db);

  // Assert
  const [last] = quick.sheets(`version-${tables.length - 1}`);
  assert.deepEqual(cellsOf(quick, last.id), tables.at(-1).rows);
  const rows = new Set(tables.at(-1).rows.map((cells) => JSON.stringify(cells)));
  assert.equal(new Set(quick.db.prepare('SELECT cells_json FROM table_row_bodies').all().map((row) => row.cells_json)).size, rows.size,
    'only its rows are left');
  quick.close();
  slow.close();
});

test('The same rows named by another column are found by those names too', () => {
  // Arrange
  const index = new TableIndex(scratch());
  const rows = Array.from({ length: 2_000 }, (_, row) => [`Ward ${row}`, `Bed${row}x`, `${row % 9}`]);
  const written = (contentHash, labelColumn) => {
    const writer = new TableWriter(index.db, contentHash, null, 0);
    Object.assign(writer, { headRows: Infinity, physical: null, shape: { headers: ['Ward', 'Bed', 'Count'], dataStart: 0, labelColumn, searchable: true } });
    writer.add(rows.map((cells, row) => ({ rowNumber: row, cells })));
    writer.finish();
    return writer.id;
  };

  // Act
  const byWard = written('by-ward', 0);
  const byBed = written('by-bed', 1);

  // Assert
  assert.deepEqual(index.search(byWard, 'Ward 1234').map((row) => row.cells), [rows[1_234]]);
  assert.deepEqual(index.search(byBed, 'Bed1234x').map((row) => row.cells), [rows[1_234]]);
  assert.equal(index.db.prepare('SELECT COUNT(*) AS count FROM table_row_bodies').get().count, rows.length, 'the rows are stored once');
  assertExact(index.db);
  index.close();
});

test('An unchanged run of rows is not looked up row by row', () => {
  // Arrange
  const index = new TableIndex(scratch());
  const rows = wardRows('Hospital', 6_000);
  writeTable(index.db, 'before', numbered(rows));
  const writer = new TableWriter(index.db, 'after', null, 0);
  let looked = 0;
  const { storedBodies } = writer.store;
  writer.store.storedBodies = function counted(chunks) {
    looked += chunks.reduce((sum, chunk) => sum + chunk.rows.length, 0);
    return storedBodies.call(this, chunks);
  };

  // Act: one cell changes.
  writer.add(rows.map((cells, row) => ({ rowNumber: row, cells: row === 3_000 ? [cells[0], 'changed', cells[2]] : cells })));
  writer.finish();

  // Assert
  assert.ok(looked > 0 && looked <= 2 * 1_024, `only the run around the edit is looked up (${looked} rows)`);
  index.close();
});

for (const [long, short] of [['cells', 'display text'], ['display text', 'cells']]) {
  test(`A table of rows with very long ${long} and short ${short} is written a little at a time, and stored as if every row were looked up`, () => {
    // Arrange: 60 MB of rows, then the same with a cell edited and rows put in and taken out.
    const quick = new TableIndex(scratch());
    const slow = new TableIndex(scratch());
    const text = (row, column) => `${row}.${column}.`.padEnd(1_000, 'x');
    const cell = long === 'cells' ? text : (row, column) => String((row + column) % 10);
    const rows = [['Ward', ...Array.from({ length: 39 }, (_, column) => `Reading ${column}`)],
      ...Array.from({ length: 1_500 }, (_, row) => [`Ward ${row}`, ...Array.from({ length: 39 }, (_, column) => cell(row, column))])];
    const edited = rows.map((cells, row) => (row === 500 ? [...cells.slice(0, 39), 'edited'] : cells));
    edited.splice(300, 3);
    edited.splice(800, 0, ...rows.slice(10, 14).map(([name, ...cells]) => [`${name} again`, ...cells]));
    // What each cell is shown as goes by its row's name, so it moves with the row.
    const displayOf = ([name]) => (long === 'cells' || name === 'Ward' ? null
      : Object.fromEntries(Array.from({ length: 39 }, (_, column) => [column + 1, text(name, column)])));
    const lengthOf = (row) => row.cellsJson.length + (row.displayJson?.length ?? 0);
    const characters = (chunks) => chunks.flatMap((chunk) => chunk.rows).reduce((sum, row) => sum + lengthOf(row), 0);

    for (const [version, table] of [rows, edited].entries()) {
      // Act
      const writer = new TableWriter(quick.db, `version-${version}`, null, 0);
      let most = 0;
      const { write } = writer.store;
      writer.store.write = function watched(id, chunks) {
        // The chunk that brings a transaction to its limit is its last.
        most = Math.max(most, characters(chunks.slice(0, -1)));
        return write.call(this, id, chunks);
      };
      let waiting = 0;
      for (let from = 0; from < table.length; from += 100) {
        writer.add(table.slice(from, from + 100).map((cells, row) => ({ rowNumber: from + row, cells, display: displayOf(cells) })));
        waiting = Math.max(waiting, writer.uncut.reduce((sum, row) => sum + lengthOf(row), 0));
      }
      const early = most;
      writer.finish({ merges: [] });
      slow.db.exec('UPDATE table_chunks SET head = NULL, content = NULL');
      writeTable(slow.db, `version-${version}`, numbered(table, { displayRows: table.map(displayOf) }));

      // Assert
      assert.ok(most > 0 && most < 16_000_000, `a transaction takes on no more once it has its limit (${most} characters)`);
      assert.ok(early > 0, 'rows are written before the last of them comes in');
      assert.ok(waiting < 16_000_000, `few characters wait to be cut into chunks (${waiting})`);
      const read = quick.rows(writer.id, 0, Number.MAX_SAFE_INTEGER);
      assert.deepEqual(read.map((row) => row.cells), table);
      assert.deepEqual(read.map((row) => row.display), table.map(displayOf));
    }
    assert.deepEqual(stored(quick.db), stored(slow.db));
    assertExact(quick.db);
    quick.close();
    slow.close();
  });
}

test('Rows waiting to be written do not keep the text they were read from in memory', () => {
  // Arrange: each row's name is cut out of 20 KB of a sheet's text, and V8 keeps all of a text a long enough piece was cut from.
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc');
  const index = new TableIndex(scratch());
  const writer = new TableWriter(index.db, 'names', null, 0);
  const nameOf = (row) => `SAMPLE-2024-${String(row).padStart(5, '0')}`;
  const cellsOfRow = (row) => [Buffer.from(nameOf(row).padEnd(20_000, '<')).toString('latin1').slice(0, 17), String(row % 9)];
  const heap = () => { collect(); return process.memoryUsage().heapUsed; };
  writer.add([{ rowNumber: 0, cells: ['Sample', 'Reading'] }]);

  // Act
  const before = heap();
  for (let from = 0; from < 4_000; from += 500) {
    writer.add(Array.from({ length: 500 }, (_, row) => ({ rowNumber: from + row + 1, cells: cellsOfRow(from + row) })));
  }
  const waiting = [...writer.ready.flatMap(({ rows }) => rows), ...writer.uncut].length;
  const held = heap() - before;
  writer.finish({ merges: [] });

  // Assert: the texts they were cut from are 80 MB.
  assert.ok(waiting > 3_000, `${waiting} rows were waiting`);
  assert.ok(held < 20_000_000, `they held ${Math.round(held / 1e6)} MB`);
  assert.equal(index.search(writer.id, nameOf(2_345))[0].cells[0], nameOf(2_345));
  index.close();
});

test('The names of rows with many words are written a group at a time, and all of them are found', () => {
  // Arrange: 6,000 rows found by about 60 names each.
  const index = new TableIndex(scratch());
  const rows = [['Ward', 'Reading'], ...Array.from({ length: 6_000 }, (_, row) =>
    [`${row.toString(36).padStart(4, '0')} ${Array.from({ length: 58 }, (_, word) => 'abcdefghij'[(row + word) % 10] + 'klmnopqrst'[word % 10]).join(' ')}`, String(row % 9)])];
  const writer = new TableWriter(index.db, 'words', null, 0);
  const groups = [];
  const { writeTerms } = writer.store;
  writer.store.writeTerms = function counted(terms) {
    groups.push([...terms.values()].flatMap((inColumn) => [...inColumn.values()]).reduce((sum, ids) => sum + ids.length, 0));
    return writeTerms.call(this, terms);
  };

  // Act
  writer.add(rows.map((cells, rowNumber) => ({ rowNumber, cells })));
  writer.finish({ merges: [] });

  // Assert
  const total = groups.reduce((sum, count) => sum + count, 0);
  assert.ok(total > 300_000 && Math.max(...groups) < 200_100, `${groups}`);
  assertExact(index.db);
  index.close();
});

test('A stored run of rows removed before it is used again is written anew', () => {
  // Arrange: a new version finds its rows stored, then the only table that used them is cleaned up.
  const index = new TableIndex(scratch());
  const rows = wardRows('Hospital', 3_000);
  writeTable(index.db, 'before', numbered(rows));
  const writer = new TableWriter(index.db, 'after', null, 0);
  writer.add(rows.map((cells, row) => ({ rowNumber: row, cells })));
  writer.flush();
  assert.ok(writer.ready.some((chunk) => chunk.known != null), 'the rows were found by their text');
  index.keep = () => new Set();
  for (let batch = index.cleanup(); Object.values(batch).some(Boolean); batch = index.cleanup());
  assert.equal(index.db.prepare('SELECT COUNT(*) AS count FROM table_row_bodies').get().count, 0);

  // Act
  writer.finish();

  // Assert
  assert.deepEqual(cellsOf(index, writer.id), rows);
  assertExact(index.db);
  index.close();
});

test('Two different rows with one key are both kept', () => {
  // Arrange: a stored row already has the key one of these rows is given.
  const index = new TableIndex(scratch());
  const rows = wardRows('Hospital', 1_200);
  const { key } = contentKey(`2\u0000${JSON.stringify(rows[700])}\u0000`);
  index.db.prepare('INSERT INTO table_row_bodies(hash, cells_json) VALUES (?, ?)').run(key, '["Someone else"]');
  assert.equal(index.db.prepare('SELECT COUNT(*) AS count FROM table_row_bodies WHERE hash = ?').get(key).count, 1);

  // Act
  const id = writeTable(index.db, 'wards', numbered(rows));

  // Assert
  assert.deepEqual(cellsOf(index, id), rows);
  assert.equal(index.db.prepare('SELECT hash FROM table_row_bodies WHERE cells_json = ?').get(JSON.stringify(rows[700])).hash, null);
  index.close();
});

test('A write that fails part way leaves the index as it was', () => {
  // Arrange: some of these rows are stored and some are new, and the last thing written with them fails.
  const index = new TableIndex(scratch());
  const rows = wardRows('Hospital', 2_000);
  writeTable(index.db, 'before', numbered(rows));
  const writer = new TableWriter(index.db, 'broken', null, 0);
  const before = stored(index.db);
  const { writeTerms } = writer.store;
  writer.store.writeTerms = function failing(terms) {
    writeTerms.call(this, terms);
    throw new Error('The disk is full.');
  };

  // Act
  assert.throws(() => {
    writer.add([...rows, ...wardRows('Clinic', 2_000)].map((cells, row) => ({ rowNumber: row, cells })));
    writer.finish();
  }, /disk is full/);

  // Assert
  assert.deepEqual(stored(index.db), before);
  assertExact(index.db);
  index.close();
});

test('An index made before chunks recorded their text is written on, and gains it', () => {
  // Arrange: the index as the version before this one made it.
  const directory = scratch();
  const rows = wardRows('Hospital', 3_000);
  const made = new TableIndex(directory);
  writeTable(made.db, 'before', numbered(rows));
  made.close();
  const old = new DatabaseSync(path.join(directory, 'tables.sqlite'));
  old.exec(`CREATE TABLE before (id INTEGER PRIMARY KEY AUTOINCREMENT, hash INTEGER UNIQUE, row_count INTEGER NOT NULL,
      entries BLOB NOT NULL, refs INTEGER NOT NULL DEFAULT 0);
    INSERT INTO before SELECT id, hash, row_count, entries, refs FROM table_chunks;
    DROP TABLE table_chunks;
    ALTER TABLE before RENAME TO table_chunks;
    CREATE INDEX table_chunks_unused_idx ON table_chunks(id) WHERE refs <= 0;`);
  old.close();

  // Act
  const index = new TableIndex(directory);
  const chunks = () => index.db.prepare('SELECT COUNT(*) AS count, COUNT(content) AS named FROM table_chunks').get();
  const before = chunks();
  const id = writeTable(index.db, 'after', numbered(rows));

  // Assert
  assert.equal(before.named, 0);
  assert.deepEqual({ ...chunks() }, { count: before.count, named: before.count }, 'its chunks are shared, and known by their text from now on');
  assert.deepEqual(cellsOf(index, id), rows);
  assertExact(index.db);
  index.close();
});

// A table wide enough that its first rows are most of the file. Held cell by
// cell until the table's shape was known, they took several times its size.
const WIDE_ROWS = 900;
const WIDE_COLUMNS = 4_000;
const SMALL_MEMORY_MB = 96;
const wideValue = (row, column) => (row * 7_919 + column * 104_729) % 9_973 / 100;

test('a file thousands of columns wide is read in little memory, and every cell of it is kept', async () => {
  // Arrange
  const directory = scratch();
  const blobPath = path.join(directory, 'expression.csv');
  const file = fs.openSync(blobPath, 'w');
  fs.writeSync(file, `Gene,${Array.from({ length: WIDE_COLUMNS }, (_, column) => `Sample ${column}`)}\n`);
  for (let row = 0; row < WIDE_ROWS; row += 1) {
    fs.writeSync(file, `Gene ${row},${Array.from({ length: WIDE_COLUMNS }, (_, column) => wideValue(row, column))}\n`);
  }
  fs.closeSync(file);

  // Act
  const worker = new Worker(new URL('../src/dependencies/table-index-worker.js', import.meta.url), {
    workerData: { databasePath: path.join(directory, 'tables.sqlite'), blobPath, contentHash: 'wide', kind: 'delimited', delimiter: ',' },
    resourceLimits: { maxOldGenerationSizeMb: SMALL_MEMORY_MB },
  });
  const ended = await new Promise((resolve) => {
    worker.on('message', (message) => { if (message.done || message.error) resolve(message); });
    worker.on('error', (error) => resolve({ error: error.message }));
  });

  // Assert
  assert.deepEqual(ended, { done: true, readable: true, sheets: [''], skipped: [] });
  const index = new TableIndex(directory);
  const [table] = index.sheets('wide');
  assert.equal(table.rowCount, WIDE_ROWS + 1);
  assert.equal(table.shape.labelColumn, 0);
  for (const row of [0, 22, 23, 400, WIDE_ROWS - 1]) {
    const [stored] = index.rows(table.id, row + 1, row + 2);
    assert.deepEqual(stored.cells, [`Gene ${row}`, ...Array.from({ length: WIDE_COLUMNS }, (_, column) => String(wideValue(row, column)))]);
  }
  index.close();
});

test('a note far to the right under a wide table is a note, not one of its rows', () => {
  // Arrange: a table of figures, a blank line, and one line of words past the columns held of a waiting row.
  const width = 700;
  const row = (at) => ({ row: [`Gene ${at}`, ...Array.from({ length: width }, (_, column) => String(wideValue(at, column)))], number: at + 2 });
  const line = [...new Array(600).fill(''), 'Source: measured by the lab.'];
  const table = [...Array.from({ length: 5 }, (_, at) => row(at)), { row: line, number: 9 }];

  // Act
  const whole = trailingTableNotes(table);
  const narrow = trailingTableNotes(table.map((entry) => ({ ...entry, row: narrowRow(entry.row) })));

  // Assert
  assert.deepEqual([...whole], [[5, { column: 600, text: 'Source: measured by the lab.' }]]);
  assert.deepEqual([...narrow], [...whole]);
});
