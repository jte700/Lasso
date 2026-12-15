import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryBudget } from '../src/cache.js';
import { TableIndex, writeTable } from '../src/dependencies/table-index.js';
import { removeAtExit } from './fixtures/cleanup.js';

// More tables than a keystroke in a large research folder touches (66 there).
const TABLES = 80;
const ROWS = 200;

function sandbox(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-table-map-cache-')));
  removeAtExit(directory);
  return directory;
}

function tableIndexWithTables(t, budget = new MemoryBudget()) {
  const index = new TableIndex(sandbox(t), { budget });
  t.after(() => index.close());
  const ids = Array.from({ length: TABLES }, (_, table) => {
    const rows = Array.from({ length: ROWS }, (_, row) => [`Site ${table}-${row}`, String(row)]);
    writeTable(index.db, `hash-${table}`, { rows, rowNumbers: rows.map((_, row) => row + 1) });
    return index.table(`hash-${table}`).id;
  });
  return { index, ids };
}

/** Counts how often a table's list of rows is read from storage. */
function countingReads(index) {
  const reads = { count: 0 };
  const parts = index.statements.mapParts;
  index.statements.mapParts = { all: (...args) => { reads.count += 1; return parts.all(...args); } };
  return reads;
}

test('Every table a keystroke reads keeps its list of rows while it fits the memory budget', (t) => {
  // Arrange
  const { index, ids } = tableIndexWithTables(t);
  const reads = countingReads(index);

  // Act
  for (let keystroke = 0; keystroke < 3; keystroke += 1) for (const id of ids) index.mapOf(id);

  // Assert
  assert.equal(reads.count, TABLES, 'each table is read from storage once');
});

test('A table list of rows past the memory budget is let go and read again', (t) => {
  // Arrange
  const { index, ids } = tableIndexWithTables(t, new MemoryBudget({ maxBytes: 1, idleBytes: 1 }));
  const reads = countingReads(index);

  // Act
  for (let keystroke = 0; keystroke < 2; keystroke += 1) for (const id of ids) index.mapOf(id);

  // Assert
  assert.equal(reads.count, TABLES * 2, 'nothing is held past the budget');
});

test('A table list of rows counts every array it holds against the memory budget', (t) => {
  // Arrange
  const budget = new MemoryBudget();
  const { index, ids } = tableIndexWithTables(t, budget);
  const map = index.mapOf(ids[0]);

  // Act
  const held = budget.bytes;

  // Assert: ordinals (4 bytes), row ids (8), row numbers (8) and the sort by id (4).
  const arrays = map.ordinals.byteLength + map.rowIds.byteLength + map.rowNumbers.byteLength + ROWS * 4;
  assert.equal(held, arrays);
});
