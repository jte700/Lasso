import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OPENING_TIMEOUT_MS, WAL_SIZE_LIMIT_BYTES, useWriteAheadLog, waitForLocks } from '../db.js';
import { rowTerms } from './table-terms.js';

// How the table index stores rows so that a file's versions share the rows
// they have in common. A row (its cells and how they display) is stored once,
// keyed by a short hash of what it holds, with the names it is found by. A
// table is a list of chunks: runs of consecutive rows, each stored once as the
// packed ids of its rows and the gaps between their row numbers. A chunk ends
// after a row whose hash meets a condition, so where chunks end depends on the
// rows themselves: an edited or inserted row changes the chunk it falls in,
// and perhaps the next, while every other chunk is the same as before and is
// shared. A new version of a file writes its new rows, a chunk or two, and its
// list of chunks.

// The layout of tables.sqlite, kept as its user_version. 0 is the layout that
// stored every row once per table. An index in any other layout is emptied
// and its tables read again from their files; all of it is derived data.
export const TABLE_LAYOUT = 2;
// A chunk ends after a row whose hash has these bits clear: one row in 128.
const CHUNK_CUT_MASK = 127;
// No chunk is shorter than this unless the table or its run of rows ends.
export const MIN_CHUNK_ROWS = 32;
// Nor longer than this, so rows whose hashes never meet the condition still end one.
export const MAX_CHUNK_ROWS = 1_024;
// A varint holds seven bits per byte; the high bit says another byte follows.
const VARINT_BASE = 128;
// Pages the write-ahead log holds before it is folded into the index. At
// SQLite's default of 1,000 nearly every commit of a table's rows stopped to
// do that. The next write after that cuts the file back to the limit in db.js.
const CHECKPOINT_PAGES = 16_384;
// How long a write waits for another connection's, such as a worker's batch of rows.
const BUSY_TIMEOUT_MS = 30_000;
// Rows, names and keys written or looked up by one statement. Past this the
// cost of a statement is already spread thin.
const ROWS_PER_STATEMENT = 32;
const TERMS_PER_STATEMENT = 32;
const KEYS_PER_STATEMENT = 128;
// Names are sorted and written once this many are gathered, or at the end of a transaction.
const TERMS_GATHERED = 200_000;
// The values one row, and one name of a row, are stored as.
const BODY_VALUES = 7;
const TERM_VALUES = 3;
// A row is keyed as version 2 keyed it, with its formula columns added only
// when it has some. A row without formulas is stored as it was, so it keeps
// its key, the chunk boundaries its key decides, and any stored copy.
const ROW_KEY_VERSION = 2;
// The most stored chunks one run of rows is compared with. Each begins with the
// same rows, newest first, so the one being edited is at the front.
const MAX_KNOWN_CHUNKS = 8;
// The characters of rows joined at a time to make a digest.
const DIGEST_CHARACTERS = 256 * 1024;
// A row longer than this is known by its own digest, so a wide row's text is read once and not again for each chunk it is looked for in.
const LONG_ROW_CHARACTERS = 1_024;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS tables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    content_hash TEXT NOT NULL,
    sheet TEXT NOT NULL,
    position INTEGER NOT NULL,
    version INTEGER NOT NULL,
    row_count INTEGER NOT NULL DEFAULT 0,
    shape_json TEXT,
    extras_json TEXT NOT NULL DEFAULT '{}',
    complete INTEGER NOT NULL DEFAULT 0,
    touched_at INTEGER NOT NULL DEFAULT 0,
    UNIQUE(content_hash, sheet, version)
  );
  CREATE TABLE IF NOT EXISTS table_row_bodies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hash INTEGER UNIQUE,
    cells_json TEXT NOT NULL,
    display_json TEXT,
    -- The columns of the row that hold a formula, as a JSON array; NULL for none.
    formula_columns TEXT,
    term_columns TEXT,
    refs INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS table_row_bodies_unused_idx ON table_row_bodies(id) WHERE refs <= 0;
  CREATE TABLE IF NOT EXISTS table_row_terms (
    label_column INTEGER NOT NULL,
    term TEXT NOT NULL,
    row_id INTEGER NOT NULL,
    PRIMARY KEY (label_column, term, row_id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS table_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hash INTEGER UNIQUE,
    row_count INTEGER NOT NULL,
    entries BLOB NOT NULL,
    refs INTEGER NOT NULL DEFAULT 0,
    -- What the chunk was read from (chunkContent below), so the same rows are known by their text; NULL when not recorded.
    head INTEGER,
    content BLOB
  );
  CREATE INDEX IF NOT EXISTS table_chunks_head_idx ON table_chunks(head) WHERE head IS NOT NULL;
  CREATE INDEX IF NOT EXISTS table_chunks_unused_idx ON table_chunks(id) WHERE refs <= 0;
  CREATE TABLE IF NOT EXISTS table_parts (
    table_id INTEGER NOT NULL,
    first_ordinal INTEGER NOT NULL,
    first_row_number INTEGER NOT NULL,
    chunk_id INTEGER NOT NULL,
    PRIMARY KEY (table_id, first_ordinal)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS dropped_tables (table_id INTEGER PRIMARY KEY);`;

/** Runs `callback` in one write transaction, taken at its start so readers and the worker queue behind it. */
export function immediately(db, callback) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Empties an index in another layout and creates this one. Every connection
 * opening the file runs it; the first to take the write lock does the work
 * and the others find it done.
 */
function upgrade(db) {
  const upgraded = immediately(db, () => {
    if (db.prepare('PRAGMA user_version').get().user_version === TABLE_LAYOUT) return false;
    const names = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all();
    for (const { name } of names) db.exec(`DROP TABLE IF EXISTS "${name.replace(/"/g, '""')}"`);
    db.exec(SCHEMA);
    db.exec(`PRAGMA user_version = ${TABLE_LAYOUT}`);
    return names.length > 0;
  });
  // The earlier layout could hold many copies of each table; give the disk back.
  if (upgraded) {
    try { db.exec('VACUUM'); } catch (error) { console.error('Compacting the table index failed:', error.message); }
  }
}

export function openTableDatabase(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  waitForLocks(db, BUSY_TIMEOUT_MS);
  useWriteAheadLog(db, OPENING_TIMEOUT_MS);
  db.exec(`PRAGMA synchronous = NORMAL;
    PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}; PRAGMA wal_autocheckpoint = ${CHECKPOINT_PAGES};`);
  if (db.prepare('PRAGMA user_version').get().user_version !== TABLE_LAYOUT) upgrade(db);
  // An index made before rows recorded their formulas gains the column; its
  // rows are read again by the newer table version before they are used.
  addColumns(db, 'table_row_bodies', 'formula_columns', 'ALTER TABLE table_row_bodies ADD COLUMN formula_columns TEXT');
  // One made before chunks recorded their text gains those columns; a chunk
  // without them is found by its rows, as before, and records them then.
  addColumns(db, 'table_chunks', 'content', `ALTER TABLE table_chunks ADD COLUMN head INTEGER;
    ALTER TABLE table_chunks ADD COLUMN content BLOB;
    CREATE INDEX IF NOT EXISTS table_chunks_head_idx ON table_chunks(head) WHERE head IS NOT NULL;`);
  return db;
}

/** Adds columns to a table made before it had them; `column` is the last of them. */
function addColumns(db, table, column, sql) {
  const has = () => db.prepare(`PRAGMA table_info(${table})`).all().some(({ name }) => name === column);
  if (has()) return;
  immediately(db, () => {
    if (!has()) db.exec(sql);
  });
}

const rowDigest = (text) => crypto.hash('sha1', text, 'buffer');
const keyOf = (digest) => ({ key: digest.readBigInt64BE(0), cut: (digest.readUInt32BE(8) & CHUNK_CUT_MASK) === 0 });

/** A short key for stored content, and whether a chunk ends after the row it belongs to. */
export function contentKey(text) {
  return keyOf(rowDigest(text));
}

const zigzag = (value) => (value >= 0 ? value * 2 : -value * 2 - 1);
const unzigzag = (value) => (value % 2 === 0 ? value / 2 : -(value + 1) / 2);

function pushVarint(bytes, value) {
  let rest = value;
  while (rest >= VARINT_BASE) {
    bytes.push((rest % VARINT_BASE) + VARINT_BASE);
    rest = Math.floor(rest / VARINT_BASE);
  }
  bytes.push(rest);
}

/** A chunk's rows as bytes: each row id and row number as the difference from the row before it. */
export function encodeChunk(rowIds, rowNumbers) {
  const bytes = [];
  for (let index = 0; index < rowIds.length; index += 1) {
    pushVarint(bytes, zigzag(rowIds[index] - (index ? rowIds[index - 1] : 0)));
    pushVarint(bytes, zigzag(rowNumbers[index] - (index ? rowNumbers[index - 1] : rowNumbers[0])));
  }
  return Buffer.from(bytes);
}

/**
 * Reads a chunk's rows into a table's arrays from `offset`: consecutive
 * ordinals from `firstOrdinal`, row numbers from `firstRowNumber`.
 */
export function decodeChunk(entries, count, { firstOrdinal, firstRowNumber, offset, ordinals, rowIds, rowNumbers }) {
  let at = 0;
  const next = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = entries[at++];
      value += (byte % VARINT_BASE) * scale;
      if (byte < VARINT_BASE) return value;
      scale *= VARINT_BASE;
    }
  };
  let rowId = 0;
  let rowNumber = firstRowNumber;
  for (let index = 0; index < count; index += 1) {
    rowId += unzigzag(next());
    rowNumber += unzigzag(next());
    ordinals[offset + index] = firstOrdinal + index;
    rowIds[offset + index] = rowId;
    rowNumbers[offset + index] = rowNumber;
  }
}

/** The row ids a chunk holds, in order. */
export function chunkRowIds(entries, count) {
  const arrays = { ordinals: new Float64Array(count), rowIds: new Float64Array(count), rowNumbers: new Float64Array(count) };
  decodeChunk(entries, count, { firstOrdinal: 0, firstRowNumber: 0, offset: 0, ...arrays });
  return arrays.rowIds;
}

/** Whether a chunk of `count` rows ends at its last row, whatever follows it; `cut` is what that row's content says. */
export function chunkEnds(count, cut) {
  return count >= MAX_CHUNK_ROWS || (count >= MIN_CHUNK_ROWS && cut);
}

/** What a row's key is made from: everything stored of it. */
const rowText = ({ cellsJson, displayJson, formulaJson }) =>
  `${ROW_KEY_VERSION}\u0000${cellsJson}\u0000${displayJson ?? ''}${formulaJson ? `\u0000${formulaJson}` : ''}`;

/** How much text a stored row holds: its cells, how they are shown and which have formulas. */
export const rowCharacters = ({ cellsJson, displayJson, formulaJson }) =>
  cellsJson.length + (displayJson?.length ?? 0) + (formulaJson?.length ?? 0);

/** The row, with its key, whether a chunk may end after it and, for a long one, its digest. Each is made once. */
export function keyed(row) {
  if (row.key != null) return row;
  const digest = rowDigest(rowText(row));
  Object.assign(row, keyOf(digest));
  if (rowCharacters(row) > LONG_ROW_CHARACTERS) row.digest = digest.toString('hex');
  return row;
}

/** What tells a row from any other: its text or, for a long one, its digest, which no text begins like. */
const identity = (row) => (rowCharacters(row) > LONG_ROW_CHARACTERS ? `\u0002${keyed(row).digest}` : rowText(row));

/**
 * A digest of a run of rows as a chunk stores them: each row's identity, how
 * far its row number is from the first, and which rows are found by a name
 * and in what column. Two runs with the same digest are the same chunk. A
 * row's text is JSON between zero characters, so no other rows can join into it.
 */
function chunkContent(rows, count = rows.length) {
  const digest = crypto.createHash('sha256');
  let text = '';
  for (let index = 0; index < count; index += 1) {
    const row = rows[index];
    text += `${identity(row)}\u0000${row.rowNumber - rows[0].rowNumber}\u0000${row.termColumn ?? ''}\u0001`;
    if (text.length < DIGEST_CHARACTERS && index < count - 1) continue;
    digest.update(text);
    text = '';
  }
  return digest.digest();
}

/** A short key of a chunk's first rows, which finds the stored chunks that begin as it does. */
const chunkHead = (rows) => chunkContent(rows, Math.min(rows.length, MIN_CHUNK_ROWS)).readBigInt64BE(0);

const hasColumn = (columns, column) => Boolean(columns?.includes(`,${column},`));
const withColumn = (columns, column) => `${columns ?? ','}${column},`;
const placeholders = (count, one) => Array(count).fill(one).join();

/**
 * Binds a flat list of values, `width` to a row, to statements: `many` takes
 * `count` rows at a time and `one` each row left over.
 */
function inGroups(values, width, count, many, one) {
  const step = width * count;
  let at = 0;
  for (; at + step <= values.length; at += step) many(values.slice(at, at + step));
  for (; at < values.length; at += width) one(values.slice(at, at + width));
}

/**
 * Writes a table's chunks, sharing every row and chunk already stored. Each
 * row id a chunk holds counts towards that row's refs, and each part of a
 * table that uses a chunk towards the chunk's, so cleanup removes a row or a
 * chunk once nothing uses it.
 *
 * A transaction's rows are looked up, numbered and counted together before
 * any is written, so a new row is written once, whole, and a stored row that
 * more chunks now hold is updated once.
 */
export class TableChunkStore {
  constructor(db) {
    this.db = db;
    const bodyColumns = 'id, hash, cells_json, display_json, formula_columns, term_columns';
    // OR FAIL: the transaction is rolled back whole if a row cannot be
    // written, so SQLite need not save the pages each statement touches first.
    const insertBodies = (count) => db.prepare(`INSERT OR FAIL INTO table_row_bodies(${bodyColumns}, refs)
      VALUES ${placeholders(count, '(?, ?, ?, ?, ?, ?, ?)')}`);
    const insertTerms = (count) => db.prepare(`INSERT OR IGNORE INTO table_row_terms(label_column, term, row_id)
      VALUES ${placeholders(count, '(?, ?, ?)')}`);
    const bodies = (count) => db.prepare(`SELECT ${bodyColumns} FROM table_row_bodies WHERE hash IN (${placeholders(count, '?')})`);
    this.statements = {
      body: bodies(1),
      bodies: bodies(KEYS_PER_STATEMENT),
      lastBody: db.prepare(`SELECT seq FROM sqlite_sequence WHERE name = 'table_row_bodies'`),
      insertBody: insertBodies(1),
      insertBodies: insertBodies(ROWS_PER_STATEMENT),
      useBody: db.prepare('UPDATE table_row_bodies SET refs = refs + ?, term_columns = ? WHERE id = ?'),
      term: insertTerms(1),
      terms: insertTerms(TERMS_PER_STATEMENT),
      known: db.prepare('SELECT id, row_count, content FROM table_chunks WHERE head = ? ORDER BY id DESC LIMIT ?'),
      chunk: db.prepare('SELECT id, entries, content FROM table_chunks WHERE hash = ?'),
      insertChunk: db.prepare('INSERT INTO table_chunks(hash, row_count, entries, head, content) VALUES (?, ?, ?, ?, ?)'),
      nameChunk: db.prepare('UPDATE table_chunks SET head = ?, content = ? WHERE id = ?'),
      useChunk: db.prepare('UPDATE table_chunks SET refs = refs + 1 WHERE id = ?'),
      part: db.prepare('INSERT INTO table_parts(table_id, first_ordinal, first_row_number, chunk_id) VALUES (?, ?, ?, ?)'),
      touch: db.prepare('UPDATE tables SET touched_at = ? WHERE id = ?'),
    };
    // Keys are 64 bits wide, past what a plain number holds.
    this.statements.body.setReadBigInts(true);
    this.statements.bodies.setReadBigInts(true);
  }

  /**
   * The stored chunk that holds the first of `rows`, as { id, count }, or
   * null. `rows` are consecutive and `ended` says no row can follow them. It
   * is found by the rows' text alone, so rows unchanged since an earlier
   * version of their file are not looked up one by one. A chunk's rows and
   * entries never change and its id is never used again, so what is found is
   * right for as long as that id is still there, which `write` checks.
   */
  known(rows, ended) {
    const digests = new Map();
    for (const { id, row_count: count, content } of this.statements.known.all(chunkHead(rows), MAX_KNOWN_CHUNKS)) {
      if (count > rows.length) continue;
      // One that ended with its table goes on here if more rows follow.
      if (!chunkEnds(count, keyed(rows[count - 1]).cut) && !(ended && count === rows.length)) continue;
      if (!digests.has(count)) digests.set(count, chunkContent(rows, count));
      if (digests.get(count).equals(content)) return { id, count };
    }
    return null;
  }

  /**
   * Writes chunks of one table in one short transaction. A table taken out of
   * the index meanwhile, by a newer build of the same content, gets nothing
   * more, so cleanup that already removed its parts finds none added later.
   * Returns whether the table is still there.
   *
   * A chunk is { rows, known }: its consecutive rows, each { ordinal,
   * rowNumber, cellsJson, displayJson, formulaJson, termColumn },
   * and the id `known` found for them, if any.
   */
  write(tableId, chunks) {
    if (!chunks.length) return true;
    return immediately(this.db, () => {
      if (!Number(this.statements.touch.run(Date.now(), tableId).changes)) return false;
      // Cleanup may have removed a known chunk since it was found; its rows are then written.
      const ids = chunks.map(({ known }) => (known != null && Number(this.statements.useChunk.run(known).changes) ? known : null));
      const unknown = chunks.filter((_, index) => ids[index] == null);
      const written = unknown.length ? this.writeRows(unknown) : [];
      for (const [index, { rows }] of chunks.entries()) {
        this.statements.part.run(tableId, rows[0].ordinal, rows[0].rowNumber, ids[index] ?? written.shift());
      }
      return true;
    });
  }

  /** Stores the chunks and whichever of their rows and names are new. Returns the chunks' ids. */
  writeRows(chunks) {
    for (const { rows } of chunks) for (const row of rows) keyed(row);
    const bodies = this.storedBodies(chunks);
    const added = [];
    const terms = new Map();
    let gathered = 0;
    let lastId = Number(this.statements.lastBody.get()?.seq ?? 0);
    const bodyOf = (row) => {
      const found = bodies.get(row.key);
      const same = found && found.cellsJson === row.cellsJson && found.displayJson === row.displayJson
        && found.formulaJson === row.formulaJson;
      if (same) return found;
      // Two different rows with one key cannot share it; the second is stored without one.
      const body = { id: lastId += 1, key: found ? null : row.key, cellsJson: row.cellsJson, displayJson: row.displayJson,
        formulaJson: row.formulaJson, columns: null, refs: 0, added: true };
      added.push(body);
      if (!found) bodies.set(row.key, body);
      return body;
    };
    const ids = chunks.map(({ rows }) => {
      const held = rows.map((row) => {
        const body = bodyOf(row);
        if (row.termColumn != null && !hasColumn(body.columns, row.termColumn)) {
          body.columns = withColumn(body.columns, row.termColumn);
          body.named = true;
          gathered += this.gatherTerms(terms, row, body.id);
          if (gathered >= TERMS_GATHERED) {
            this.writeTerms(terms);
            terms.clear();
            gathered = 0;
          }
        }
        return body;
      });
      return this.chunkId(rows, held);
    });
    const values = [];
    for (const body of added) {
      values.push(body.id, body.key, body.cellsJson, body.displayJson, body.formulaJson, body.columns, body.refs);
    }
    inGroups(values, BODY_VALUES, ROWS_PER_STATEMENT, (group) => this.statements.insertBodies.run(...group),
      (body) => this.statements.insertBody.run(...body));
    for (const body of bodies.values()) {
      if (!body.added && (body.refs || body.named)) this.statements.useBody.run(body.refs, body.columns, body.id);
    }
    this.writeTerms(terms);
    return ids;
  }

  /**
   * The stored rows with the keys of these chunks' rows, by key. Each is
   * compared as it is read and shares the text of the row it is the same as,
   * so an edited table of wide rows is not in memory twice.
   */
  storedBodies(chunks) {
    const wanted = new Map();
    for (const { rows } of chunks) for (const row of rows) if (!wanted.has(row.key)) wanted.set(row.key, row);
    const bodies = new Map();
    const shared = (text, stored) => (text === stored ? text : stored);
    const take = (found) => {
      for (const stored of found) {
        const row = wanted.get(stored.hash);
        bodies.set(stored.hash, { id: Number(stored.id), cellsJson: shared(row.cellsJson, stored.cells_json),
          displayJson: shared(row.displayJson, stored.display_json), formulaJson: shared(row.formulaJson, stored.formula_columns),
          columns: stored.term_columns, refs: 0 });
      }
    };
    inGroups([...wanted.keys()], 1, KEYS_PER_STATEMENT, (group) => take(this.statements.bodies.iterate(...group)),
      (key) => take(this.statements.body.iterate(...key)));
    return bodies;
  }

  /** The id of the chunk these rows make, storing it if it is new. Only a new chunk adds to its rows' refs. */
  chunkId(rows, held) {
    const entries = encodeChunk(held.map((body) => body.id), rows.map((row) => row.rowNumber));
    const { key } = contentKey(entries);
    const content = chunkContent(rows);
    const found = this.statements.chunk.get(key);
    if (found && Buffer.from(found.entries).equals(entries)) {
      this.statements.useChunk.run(found.id);
      if (!found.content || !content.equals(found.content)) this.statements.nameChunk.run(chunkHead(rows), content, found.id);
      return found.id;
    }
    const id = Number(this.statements.insertChunk.run(found ? null : key, rows.length, entries, chunkHead(rows), content).lastInsertRowid);
    this.statements.useChunk.run(id);
    for (const body of held) body.refs += 1;
    return id;
  }

  /** Adds the names a row is found by; returns how many. */
  gatherTerms(terms, row, id) {
    if (!terms.has(row.termColumn)) terms.set(row.termColumn, new Map());
    const inColumn = terms.get(row.termColumn);
    const names = rowTerms(JSON.parse(row.cellsJson)[row.termColumn]);
    for (const term of names) {
      const ids = inColumn.get(term);
      if (ids) ids.push(id);
      else inColumn.set(term, [id]);
    }
    return names.length;
  }

  /** Writes names in the order the index keeps them, so each of its pages is found and filled once. */
  writeTerms(terms) {
    for (const [column, inColumn] of terms) {
      const values = [];
      for (const term of [...inColumn.keys()].sort()) for (const id of inColumn.get(term)) values.push(column, term, id);
      inGroups(values, TERM_VALUES, TERMS_PER_STATEMENT, (group) => this.statements.terms.run(...group),
        (term) => this.statements.term.run(...term));
    }
  }
}

/** Row terms to remove with a row: those of each column its names were stored under. */
export function storedTerms(cellsJson, termColumns) {
  if (!termColumns) return [];
  const cells = JSON.parse(cellsJson);
  return termColumns.split(',').filter(Boolean).map(Number)
    .flatMap((column) => rowTerms(cells[column]).map((term) => [column, term]));
}
