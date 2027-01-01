import path from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import { BoundedCache } from '../cache.js';
import { normalizedRowSearch } from './row-names.js';
import { LAYOUT_ROWS, dictionaryColumns, narrowRow, spreadsheetLayout, tableShape, tabularLayout } from './tabular.js';
import { CLEANUP_BATCH_ROWS, cleanupBatch, dropTable } from './table-cleanup.js';
import { lowerBound, placeOfOrdinal, placeOfRowNumber, placesBefore, placesOf, readTableMap } from './table-map.js';
import { MAX_CHUNK_ROWS, TableChunkStore, chunkEnds, keyed, openTableDatabase, rowCharacters } from './table-storage.js';
import { roomToWrite } from '../write-cache.js';
import { rowTerms } from './table-terms.js';
import { pooled } from '../worker-pool.js';

export { nameTerm, rowTerms } from './table-terms.js';
export { openTableDatabase } from './table-storage.js';

// Every row of a large table, kept per file content so a writer can name any
// of them without the indexer holding them all. A file's versions share the
// rows they have in common (see table-storage.js). Rows are found through
// their names: each name is stored whole and from each of its words on, so a
// prefix of what was typed is a range in a B-tree rather than a pass over
// every cell. Like the text store this is derived data, separate from
// history, and is rebuilt from the file if it is missing.

// Bumped when what the index stores for the same bytes changes.
// 3: rows record which of their cells hold a formula (formula_columns).
export const TABLE_INDEX_VERSION = 3;
// The rows the indexer reads a table's shape from, as objectsFromTabular does.
export const SHAPE_ROWS = 1_000;
// The last rows of a table, kept for the notes written under it.
export const TAIL_ROWS = 64;
const BATCH_ROWS = 2_000;
// Rows of a very wide table read together; each can be hundreds of kilobytes.
const WIDE_BATCH_ROWS = 32;
// Rows written per transaction. Each commit writes every page its rows
// touched, and rows touch pages all over the index, so batches of 2,000 wrote
// most of the index out again every time: a folder of 830,000 rows spent 21 of
// its 41 seconds committing.
const WRITE_BATCH_ROWS = 20_000;
// Or fewer, once the rows waiting hold this many characters: a sheet hundreds
// of columns wide must not wait in a worker's memory 20,000 rows at a time.
const WRITE_BATCH_CHARACTERS = 16_000_000;
// The characters of rows that come in before they are cut into chunks, when BATCH_ROWS of them have not.
const CUT_CHARACTERS = 2_000_000;
// The characters and cells of the rows waiting for a table's shape that are
// held as they came; the text of those after it is held compressed.
const WAITING_CHARACTERS = 4_000_000;
// A row's text is mostly commas and repeated digits, which the quickest level halves or better.
const WAITING_TEXT = { level: 1 };
// A worker reading a table is stopped past this, so one damaged file cannot
// take the server's memory with it.
const WORKER_MEMORY_MB = 512;
// A worker reports progress at least once per megabyte it reads. One silent
// for this long has stopped, and a caller waiting for it stops waiting.
const SILENT_WORKER_MS = 60_000;
// The most rows' lists of a table held in memory at once, across tables.
const MAPPED_ROWS = 2_000_000;
// The most tables whose lists are held. A keystroke in a large research folder
// reads about 70 tables, so this is far above that; the row limit and the
// memory budget are what bound the memory held.
const MAPPED_TABLES = 1_024;
// A mapped row's ordinal (4 bytes), row id (8) and row number (8), plus its place in the sort by id (4).
const MAPPED_ROW_BYTES = 24;
// The most stored names one search reads. Names are shared by every version
// of a file the index keeps, and by other files' rows, so this bounds a
// search when a name is common to many rows outside the table searched.
const MAX_TERM_ROWS = 20_000;
// The same for rows read under one exact name; past it the table's own rows
// are read instead, so the answer stays exact.
const MAX_NAMED_TERM_ROWS = 50_000;

/**
 * Where a table's data starts and which column names its rows, read from its
 * first rows as the indexer reads them. `rows` are its non-blank rows with
 * their sheet or file row numbers; a delimited file's `physicalRows` also
 * keep its blank lines, which its header search counts.
 */
export function shapeOf({ rows, rowNumbers, sheet, physicalRows = null }) {
  const layout = sheet != null ? spreadsheetLayout({ rows, rowNumbers }) : tabularLayout(physicalRows ?? rows);
  // A statement's row names depend on its sections, and a data dictionary's
  // rows define variables; both stay with the indexer, which reads them whole.
  const statement = Boolean(layout.statement);
  const dictionary = dictionaryColumns('', layout.headers).dictionary;
  // A worksheet's rows are its non-blank rows, as its layout counts them; a
  // delimited file's header is counted among all its lines.
  let dataStart = sheet != null ? layout.headerRowIndex + 1
    : rowNumbers.findIndex((number) => number > layout.headerRowIndex);
  if (dataStart < 0) dataStart = rows.length;
  const data = rows.slice(dataStart, dataStart + SHAPE_ROWS);
  const { labelColumn, firstColumnActsAsRowLabels, rowDescribesVariable } = tableShape(layout.headers, data, { statement });
  return {
    headers: layout.headers.slice(0, 80).map((header) => String(header ?? '')),
    dataStart, labelColumn, firstColumnActsAsRowLabels, rowDescribesVariable,
    searchable: !statement && !dictionary && firstColumnActsAsRowLabels,
  };
}

/** What is stored of a row: its cells, how they are shown and which hold a formula, as JSON, or null for none. */
const rowTexts = ({ cells, display, formulas }) => [
  JSON.stringify(cells),
  display && Object.keys(display).length ? JSON.stringify(display) : null,
  formulas?.size || formulas?.length ? JSON.stringify([...formulas].sort((left, right) => left - right)) : null,
];

/**
 * Writes one table's rows a batch at a time. The table is read only once it
 * is finished, so one cut short by a failure or a restart is built again.
 */
export class TableWriter {
  constructor(db, contentHash, sheet, position) {
    this.db = db;
    this.ordinal = 0;
    this.shape = null;
    this.tail = [];
    // A table's name column is known after its first rows, so they wait here.
    this.pending = [];
    this.waitingCharacters = 0;
    this.physical = [];
    this.sheet = sheet;
    // Rows not yet cut into chunks, and chunks waiting to be written.
    this.uncut = [];
    this.uncutCharacters = 0;
    // How many came in since rows were last cut.
    this.newRows = 0;
    this.newCharacters = 0;
    this.ready = [];
    this.readyRows = 0;
    this.readyCharacters = 0;
    this.replaced = false;
    this.store = new TableChunkStore(db);
    const previous = db.prepare('SELECT id FROM tables WHERE content_hash = ? AND sheet = ? AND version = ?')
      .get(contentHash, sheet ?? '', TABLE_INDEX_VERSION);
    if (previous) this.remove(previous.id);
    this.id = Number(db.prepare(`INSERT INTO tables(content_hash, sheet, position, version, touched_at) VALUES (?, ?, ?, ?, ?)`)
      .run(contentHash, sheet ?? '', position, TABLE_INDEX_VERSION, Date.now()).lastInsertRowid);
    // Taken once the table exists, so a writer that could not start holds
    // none; given back when the table is finished or abandoned.
    this.release = roomToWrite(db);
  }

  /** Takes a table out of the index at once; cleanup removes its rows later. */
  remove(tableId) {
    dropTable(this.db, tableId);
  }

  /**
   * `rows` are { rowNumber, cells, display, formulas }, where `formulas` are the
   * columns that hold a formula. A delimited file passes its
   * blank lines too, as `blank: true`, so its header is found as the indexer
   * finds it; they are not stored.
   */
  add(rows) {
    for (const row of rows) {
      if (this.physical && this.physical.length < LAYOUT_ROWS) this.physical.push(row.blank ? [] : row.cells);
      if (row.blank) continue;
      this.pending.push(this.shape ? row : this.waiting(row));
    }
    if (!this.shape && this.pending.length < SHAPE_ROWS + 80) return;
    this.flush();
  }

  /**
   * A row as it is held until the table's shape is known. The first of them
   * can be most of a file thousands of columns wide, and a cell held by itself
   * takes several times the memory of its text. So once those waiting are
   * large, a row keeps only what its table's shape is read from, beside its
   * text compressed.
   */
  waiting(row) {
    for (const cell of row.cells) this.waitingCharacters += 1 + (cell?.length ?? 0);
    if (this.pending.length < LAYOUT_ROWS || this.waitingCharacters < WAITING_CHARACTERS) return row;
    const texts = rowTexts(row).map((text) => text && deflateRawSync(text, WAITING_TEXT));
    return { rowNumber: row.rowNumber, cells: narrowRow(row.cells), texts };
  }

  /**
   * A table whose rows have no names cannot be asked for one of them, so
   * past its first rows only its last few are kept, and every row counted.
   */
  flush() {
    if (!this.pending.length) return;
    if (!this.shape) {
      this.shape = shapeOf({ rows: this.pending.map((row) => row.cells), rowNumbers: this.pending.map((row) => row.rowNumber),
        sheet: this.sheet, physicalRows: this.sheet == null ? this.physical : null });
      this.physical = null;
      this.headRows = this.shape.searchable ? Infinity : this.shape.dataStart + SHAPE_ROWS + 80;
    }
    const { pending } = this;
    this.pending = [];
    this.write(this.placed(pending));
  }

  /** The rows of `pending` to write, each with its place in the table, let go of as they are taken; the last few are kept aside. */
  *placed(pending) {
    for (const [index, row] of pending.entries()) {
      pending[index] = null;
      const ordinal = this.ordinal++;
      if (ordinal < this.headRows) {
        yield { ...row, ordinal };
      } else {
        this.tail.push({ ...row, ordinal });
        if (this.tail.length > TAIL_ROWS) this.tail.shift();
      }
    }
  }

  /**
   * A row as it is stored and, past a named table's header, the column its
   * names are read from. Its key is made when it is first needed. It holds no
   * cell itself: one read from a workbook can keep all the text around it in memory.
   */
  stored(row) {
    const { dataStart, labelColumn, searchable } = this.shape;
    const [cellsJson, displayJson, formulaJson] = row.texts?.map((text) => text && inflateRawSync(text).toString()) ?? rowTexts(row);
    const named = searchable && row.ordinal >= dataStart && Number.isInteger(labelColumn);
    return { ordinal: row.ordinal, rowNumber: row.rowNumber, cellsJson, displayJson, formulaJson, key: null, cut: false, digest: null,
      termColumn: named ? labelColumn : null };
  }

  /** Takes a table's next rows and writes them a batch of chunks at a time; `last` says there are no more. */
  write(rows, last = false) {
    for (const row of rows) {
      const entry = this.stored(row);
      this.uncut.push(entry);
      const characters = rowCharacters(entry);
      this.uncutCharacters += characters;
      this.newRows += 1;
      this.newCharacters += characters;
      if (this.newRows >= BATCH_ROWS || this.newCharacters >= CUT_CHARACTERS) this.cutChunks();
    }
    if (!last) return;
    this.cutChunks(true);
    this.writeChunks();
  }

  /**
   * Cuts the rows waiting into chunks: the stored chunk that holds the next
   * rows if there is one, otherwise a new one. A chunk holds consecutive
   * rows, so it also ends where the stored rows skip ordinals (before a
   * table's last rows).
   */
  cutChunks(last = false) {
    this.newRows = 0;
    this.newCharacters = 0;
    let from = 0;
    while (from < this.uncut.length) {
      let run = this.uncut.slice(from, from + MAX_CHUNK_ROWS);
      const skips = run[run.length - 1].ordinal !== run[0].ordinal + run.length - 1;
      if (skips) run = run.slice(0, run.findIndex((row, index) => row.ordinal !== run[0].ordinal + index));
      const ended = skips || (last && from + run.length === this.uncut.length);
      // Rows of a usual width wait until there are enough for the longest chunk, so none is looked at twice.
      // Wide ones would take too much memory; they are cut as soon as a chunk ends among them.
      if (run.length < MAX_CHUNK_ROWS && !ended && this.uncutCharacters < CUT_CHARACTERS) break;
      const known = this.store.known(run, ended);
      const count = known?.count ?? this.chunkLength(run, ended);
      if (!count) break;
      this.chunkReady(run.slice(0, count), known?.id ?? null);
      from += count;
    }
    this.uncut = this.uncut.slice(from);
  }

  chunkReady(rows, known) {
    const characters = rows.reduce((sum, row) => sum + rowCharacters(row), 0);
    this.ready.push({ rows, known });
    this.uncutCharacters -= characters;
    this.readyCharacters += characters;
    this.readyRows += rows.length;
    if (this.readyRows >= WRITE_BATCH_ROWS || this.readyCharacters >= WRITE_BATCH_CHARACTERS) this.writeChunks();
  }

  /**
   * How many of these consecutive rows make the next chunk. A chunk ends
   * where a row's content says so, at its longest, and where the rows end;
   * 0 when it goes on past them.
   */
  chunkLength(rows, ended) {
    for (const [index, row] of rows.entries()) {
      if (chunkEnds(index + 1, keyed(row).cut)) return index + 1;
    }
    return ended ? rows.length : 0;
  }

  /** Writes the chunks ready; once a newer build has replaced this table, they are let go instead. */
  writeChunks() {
    if (this.ready.length && !this.replaced) this.replaced = !this.store.write(this.id, this.ready);
    this.ready = [];
    this.readyRows = 0;
    this.readyCharacters = 0;
  }

  finish(extras = {}) {
    this.flush();
    this.write(this.tail, true);
    this.tail = [];
    this.db.prepare('UPDATE tables SET complete = 1, row_count = ?, shape_json = ?, extras_json = ?, touched_at = ? WHERE id = ?')
      .run(this.ordinal, JSON.stringify(this.shape ?? shapeOf({ rows: [], rowNumbers: [], sheet: this.sheet, physicalRows: [] })),
        JSON.stringify(extras), Date.now(), this.id);
    this.release();
    return this.id;
  }

  abandon() {
    try { this.remove(this.id); } catch { /* A later build replaces it. */ }
    this.release();
  }
}

/** Writes rows read in memory, as streamed rows are written. */
export function writeTable(db, contentHash, { sheet = null, position = 0, rows, rowNumbers, displayRows = [], merges = [],
  formulas = null }) {
  const writer = new TableWriter(db, contentHash, sheet, position);
  try {
    writer.add(rows.map((cells, index) => {
      const blank = sheet == null && !cells.some((cell) => String(cell ?? '').trim());
      return { rowNumber: rowNumbers[index], cells, display: displayRows[index] ? { ...displayRows[index] } : null, blank,
        formulas: formulas?.get(rowNumbers[index]) ?? null };
    }));
    return writer.finish({ merges });
  } catch (error) {
    writer.abandon();
    throw error;
  }
}

const parse = (body, place, map) => ({ ordinal: map.ordinals[place], rowNumber: map.rowNumbers[place],
  cells: JSON.parse(body.cells_json), display: body.display_json ? JSON.parse(body.display_json) : null,
  // Only a row with a formula says which of its cells hold one.
  ...(body.formula_columns ? { formulas: JSON.parse(body.formula_columns) } : {}) });

/** A statement's results by position, each read the first time it is asked for and kept until `close`. */
function readOnce(results, read) {
  const kept = [];
  let done = false;
  return {
    at(position) {
      while (!done && kept.length <= position) {
        const next = results.next();
        if (next.done) done = true;
        else kept.push(read(next.value));
      }
      return kept[position];
    },
    // A statement left partway would hold its view of the database open.
    close() { if (!done) results.return?.(); },
  };
}

/** Up to `limit` places of a table's rows under `names`, lists of row ids by name: name by name, each in table order. */
function placesNamed(map, names, limit) {
  const places = [];
  const { ordinals, dataStart } = map;
  let group = [];
  for (let position = 0; places.length < limit; position += 1) {
    const rowIds = names.at(position);
    if (!rowIds) break;
    for (const rowId of rowIds) {
      for (const place of placesOf(map, rowId)) if (ordinals[place] >= dataStart) group.push(place);
    }
    if (!group.length) continue;
    for (const place of group.sort((left, right) => left - right)) {
      if (places.length < limit && !places.includes(place)) places.push(place);
    }
    group = [];
  }
  return places;
}

/** Reads the table index; builds of large files run in a worker. */
export class TableIndex {
  /** `keep(hashes)` returns which of these file contents some snapshot still needs (see cleanup). */
  constructor(root, { keep = null, budget = null } = {}) {
    this.file = path.join(root, 'tables.sqlite');
    this.db = openTableDatabase(this.file);
    this.keep = keep;
    this.metas = new Map();
    // A finished table's list of rows never changes, so it is read once while it is in use.
    this.maps = new BoundedCache({ maxEntries: MAPPED_TABLES, maxWeight: MAPPED_ROWS, weight: (map) => map.ordinals.length,
      budget, bytes: (map) => map.ordinals.length * MAPPED_ROW_BYTES });
    this.statements = {
      table: this.db.prepare(`SELECT * FROM tables WHERE content_hash = ? AND sheet = ? AND version = ? AND complete = 1`),
      sheets: this.db.prepare(`SELECT * FROM tables WHERE content_hash = ? AND version = ? AND complete = 1 ORDER BY position`),
      mapTable: this.db.prepare('SELECT content_hash, complete, shape_json FROM tables WHERE id = ?'),
      mapParts: this.db.prepare(`SELECT p.first_ordinal, p.first_row_number, c.row_count, c.entries FROM table_parts p
        JOIN table_chunks c ON c.id = p.chunk_id WHERE p.table_id = ? ORDER BY p.first_ordinal`),
      body: this.db.prepare('SELECT id, cells_json, display_json, formula_columns FROM table_row_bodies WHERE id = ?'),
      bodies: this.db.prepare('SELECT id, cells_json, display_json, formula_columns FROM table_row_bodies WHERE id IN (SELECT value FROM json_each(?))'),
      // One result per name, since handing rows over one at a time costs more than finding them.
      search: this.db.prepare(`SELECT json_group_array(row_id) AS row_ids FROM (SELECT term, row_id FROM table_row_terms
        WHERE label_column = ? AND term >= ? AND term < ? ORDER BY term, row_id LIMIT ?) GROUP BY term ORDER BY term`),
      named: this.db.prepare('SELECT row_id FROM table_row_terms WHERE label_column = ? AND term = ? LIMIT ?'),
    };
  }

  close() {
    this.metas.clear();
    this.maps.clear();
    try { this.db.close(); } catch { /* already closed */ }
  }

  meta(row) {
    if (!row) return null;
    return { id: row.id, contentHash: row.content_hash, sheet: row.sheet, position: row.position, rowCount: row.row_count,
      shape: JSON.parse(row.shape_json ?? 'null'), extras: JSON.parse(row.extras_json ?? '{}') };
  }

  /** A finished table of a file, by its content and sheet ('' for a delimited file). */
  table(contentHash, sheet = '') {
    const key = `${contentHash}\u0000${sheet ?? ''}`;
    if (this.metas.has(key)) return this.metas.get(key);
    const meta = this.meta(this.statements.table.get(contentHash, sheet ?? '', TABLE_INDEX_VERSION));
    if (meta) {
      if (this.metas.size > 256) this.metas.delete(this.metas.keys().next().value);
      this.metas.set(key, meta);
    }
    return meta;
  }

  /** A file's finished tables in sheet order. */
  sheets(contentHash) {
    return this.statements.sheets.all(contentHash, TABLE_INDEX_VERSION).map((row) => this.meta(row));
  }

  has(contentHash) {
    return this.sheets(contentHash).length > 0;
  }

  forget(contentHash) {
    for (const key of this.metas.keys()) if (key.startsWith(`${contentHash}\u0000`)) this.metas.delete(key);
    for (const [tableId, entry] of this.maps.entries) if (entry.value.contentHash === contentHash) this.maps.delete(tableId);
  }

  /** A table's list of rows; an unfinished one is read again each time. */
  mapOf(tableId) {
    const cached = this.maps.get(tableId);
    if (cached) return cached;
    const map = readTableMap(this.statements, tableId);
    if (map.complete) this.maps.set(tableId, map);
    return map;
  }

  /** The rows at these places in a table's list, in the order given. */
  rowsAt(map, places) {
    if (!places.length) return [];
    const ids = places.map((place) => map.rowIds[place]);
    const found = ids.length === 1 ? [this.statements.body.get(ids[0])].filter(Boolean)
      : this.statements.bodies.all(JSON.stringify([...new Set(ids)]));
    const bodies = new Map(found.map((body) => [body.id, body]));
    return places.flatMap((place) => {
      const body = bodies.get(map.rowIds[place]);
      return body ? [parse(body, place, map)] : [];
    });
  }

  /**
   * The same rows as `rows`, read a few at a time and each kept as `keep`
   * leaves its cells, so a very wide table's are never all in memory.
   */
  rowsKept(tableId, from, to, keep) {
    const kept = [];
    for (let start = from; start < to; start += WIDE_BATCH_ROWS) {
      for (const row of this.rows(tableId, start, Math.min(to, start + WIDE_BATCH_ROWS))) kept.push({ ...row, cells: keep(row.cells) });
    }
    return kept;
  }

  rows(tableId, from, to) {
    const map = this.mapOf(tableId);
    const start = lowerBound(map.ordinals, from);
    const end = Math.max(start, lowerBound(map.ordinals, to));
    return this.rowsAt(map, Array.from({ length: end - start }, (_, index) => start + index));
  }

  row(tableId, ordinal) {
    const map = this.mapOf(tableId);
    const place = placeOfOrdinal(map, ordinal);
    return place < 0 ? null : this.rowsAt(map, [place])[0] ?? null;
  }

  rowNumbered(tableId, rowNumber) {
    const map = this.mapOf(tableId);
    const place = placeOfRowNumber(map, rowNumber);
    return place < 0 ? null : this.rowsAt(map, [place])[0] ?? null;
  }

  /**
   * Up to `limit` rows stored under exactly this name term (see nameTerm),
   * with ordinals from `from` up to `to`, in table order: an index range,
   * never a pass over the table, unless the name is stored for so many rows
   * that reading the table's own rows is the bounded way to answer exactly.
   * One piece of work asking many tables for the same names passes a `names`
   * map of its own, which keeps each name's row ids until it is done.
   */
  rowsNamed(tableId, term, from, to = Number.MAX_SAFE_INTEGER, limit = 64, names = new Map()) {
    if (!term) return [];
    const map = this.mapOf(tableId);
    if (map.termColumn == null) return [];
    const low = Math.max(from, map.dataStart);
    const name = `${map.termColumn}|${term}`;
    if (!names.has(name)) names.set(name, this.statements.named.all(map.termColumn, term, MAX_NAMED_TERM_ROWS + 1).map((row) => row.row_id));
    const named = names.get(name);
    if (named.length > MAX_NAMED_TERM_ROWS) return this.rowsNamedByReading(map, term, low, to, limit);
    const places = named.flatMap((rowId) => placesOf(map, rowId))
      .filter((place) => map.ordinals[place] >= low && map.ordinals[place] < to)
      .sort((left, right) => left - right).slice(0, limit);
    return this.rowsAt(map, places);
  }

  /** The same answer as rowsNamed, from the table's rows in order. */
  rowsNamedByReading(map, term, low, to, limit) {
    const found = [];
    const end = lowerBound(map.ordinals, to);
    for (let start = lowerBound(map.ordinals, low); start < end && found.length < limit; start += BATCH_ROWS) {
      const places = Array.from({ length: Math.min(BATCH_ROWS, end - start) }, (_, index) => start + index);
      for (const row of this.rowsAt(map, places)) {
        if (found.length < limit && rowTerms(row.cells[map.termColumn]).includes(term)) found.push(row);
      }
    }
    return found;
  }

  /** Up to `count` rows at or above a sheet row, nearest first. */
  rowsBefore(tableId, rowNumber, count) {
    const map = this.mapOf(tableId);
    return this.rowsAt(map, placesBefore(map, rowNumber, count));
  }

  /**
   * The rows whose name begins with what was typed, or has a word that does.
   * A range scan over the name terms, bounded by `limit` and by how many
   * stored names it reads; exact names sort first, as the shortest term with
   * that prefix, and rows under one term in table order.
   */
  search(tableId, typed, limit = 32) {
    return this.searchEach([{ id: tableId, termColumn: this.mapOf(tableId).termColumn }], typed, limit)[0];
  }

  /**
   * The same for several tables at once ({ id, termColumn }, the column
   * naming their rows or null): each table's rows, in the order the tables
   * are given. Names are stored by column, not by table, so they are read
   * once for all the tables sharing a column, and a table's list of rows is
   * only needed once some name begins with what was typed.
   */
  searchEach(tables, typed, limit = 32) {
    const query = normalizedRowSearch(typed);
    const found = tables.map(() => []);
    if (query.length < 2) return found;
    const byColumn = new Map();
    tables.forEach(({ termColumn }, index) => {
      if (termColumn == null) return;
      if (!byColumn.has(termColumn)) byColumn.set(termColumn, []);
      byColumn.get(termColumn).push(index);
    });
    for (const [column, indexes] of byColumn) {
      const names = readOnce(this.statements.search.iterate(column, query, `${query}\uffff`, MAX_TERM_ROWS),
        ({ row_ids: rowIds }) => JSON.parse(rowIds));
      try {
        for (const index of indexes) {
          if (!names.at(0)) break;
          const map = this.mapOf(tables[index].id);
          // A table whose rows are not named by this column shares only their text.
          if (map.termColumn !== column) continue;
          found[index] = this.rowsAt(map, placesNamed(map, names, limit));
        }
      } finally { names.close(); }
    }
    return found;
  }

  /**
   * Removes one bounded batch of what the index no longer needs (see
   * table-cleanup.js): tables of file contents `keep` does not keep, then
   * the chunks and rows nothing uses. Returns how many of each it removed;
   * all zero when nothing is left.
   */
  cleanup({ budget = CLEANUP_BATCH_ROWS, now = Date.now() } = {}) {
    const { dropped, ...removed } = cleanupBatch(this.db, { keep: this.keep, version: TABLE_INDEX_VERSION, now, budget });
    for (const table of dropped) {
      this.maps.delete(table.id);
      this.forget(table.content_hash);
    }
    return removed;
  }

  /**
   * Reads a large file's tables into the index in a worker. `kind` is
   * 'spreadsheet' or 'delimited'. Resolves with what the worker read;
   * `onProgress(share)` reports how far it got.
   */
  build(request, onProgress = () => {}) {
    return pooled(({ signal, heard }) => new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./table-index-worker.js', import.meta.url), {
        workerData: { ...request, databasePath: this.file }, resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB },
      });
      let settled = false;
      signal.addEventListener('abort', () => {
        void worker.terminate();
        if (!settled) { settled = true; reject(signal.reason); }
      }, { once: true });
      worker.on('message', (message) => {
        heard();
        if (message.progress != null) onProgress(message.progress);
        if (message.done) { settled = true; this.forget(request.contentHash); resolve(message); }
        if (message.error) { settled = true; reject(new Error(message.error)); }
      });
      worker.on('error', (error) => { if (!settled) { settled = true; reject(error); } });
      worker.on('exit', (code) => { if (!settled) { settled = true; reject(new Error(`The table reader stopped (${code}).`)); } });
    }), { silentMs: SILENT_WORKER_MS });
  }

  /**
   * The same, for a caller that must have the result now: it waits for the
   * worker rather than reading the file on this thread, so the reading and
   * its memory use are the same either way.
   */
  buildBlocking(request) {
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const { port1, port2 } = new MessageChannel();
    const worker = new Worker(new URL('./table-index-worker.js', import.meta.url), {
      workerData: { ...request, databasePath: this.file, flag, port: port2 }, transferList: [port2],
      resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB },
    });
    worker.unref();
    let heard = Date.now();
    let result = null;
    while (!result) {
      const finished = Atomics.wait(flag, 0, 0, 1_000) !== 'timed-out' || Atomics.load(flag, 0) === 1;
      for (let message = receiveMessageOnPort(port1); message; message = receiveMessageOnPort(port1)) {
        heard = Date.now();
        if (message.message.done || message.message.error) result = message.message;
      }
      if (finished) result ??= { error: 'The table reader stopped.' };
      else if (!result && Date.now() - heard > SILENT_WORKER_MS) {
        worker.terminate();
        result = { error: 'The table reader stopped responding.' };
      }
    }
    port1.close();
    this.forget(request.contentHash);
    if (result.error) throw new Error(result.error);
    return result;
  }
}
