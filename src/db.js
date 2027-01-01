import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

// How long a statement waits for another connection's write. A running server
// answers nothing meanwhile, so this is short.
const BUSY_TIMEOUT_MS = 5000;
// How long one waits that can be tried again later. The desktop apps ask a
// server that has just started whether it is well, and give it a few seconds.
const BRIEF_TIMEOUT_MS = 500;
// While a library is opened nobody is waiting on the server for anything else,
// and giving up means Lasso does not start. The Windows app gives its server
// 30 seconds to be ready, so this stays under that.
export const OPENING_TIMEOUT_MS = 20_000;
const WAL_RETRY_MS = 20;
const SQLITE_BUSY = 5;
export const WAL_SIZE_LIMIT_BYTES = 4 * 1024 * 1024;
// The first migration applied whenever it is missing, rather than only above
// the highest recorded (see the runner in upgradeLibrary).
const FIRST_UNORDERED_MIGRATION = 27;

export function openDatabase(config) {
  const dir = path.dirname(config.databasePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* Windows or restricted fs */ }
  const db = new DatabaseSync(config.databasePath);
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.chmodSync(`${config.databasePath}${suffix}`, 0o600); } catch { /* not created yet */ }
  }
  forgetStatistics(db);
  waitForLocks(db, OPENING_TIMEOUT_MS);
  useWriteAheadLog(db, OPENING_TIMEOUT_MS);
  // A large index write grows the write-ahead log, and SQLite keeps the file
  // at its largest size until the library closes, which may be weeks, unless
  // told otherwise. Past this size the next write after a checkpoint gives
  // the room back; the log still grows as far as a write needs.
  db.exec(`PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL; PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};
    PRAGMA wal_autocheckpoint = 8192; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000;`);
  upgradeLibrary(db);
  waitForLocks(db, BUSY_TIMEOUT_MS);
  return db;
}

/** How long this connection's statements wait for a lock another one holds, instead of failing at once. */
export function waitForLocks(db, milliseconds) {
  db.exec(`PRAGMA busy_timeout = ${milliseconds}`);
}

/** Runs `work` with this connection's statements waiting only briefly for a lock, so a server goes on answering. */
export function waitingBriefly(db, work) {
  waitForLocks(db, BRIEF_TIMEOUT_MS);
  try { return work(); } finally { waitForLocks(db, BUSY_TIMEOUT_MS); }
}

/** Runs `write`, one that can be done later as well, unless another connection holds the lock. Returns whether it ran. */
export function unlessLocked(db, write) {
  try {
    waitingBriefly(db, write);
    return true;
  } catch (error) {
    if (!isBusy(error)) throw error;
    return false;
  }
}

/** Whether another connection holds the library's write lock at this moment. */
export function isLocked(db) {
  waitForLocks(db, 0);
  try {
    db.exec('BEGIN IMMEDIATE; ROLLBACK');
    return false;
  } catch (error) {
    if (!isBusy(error)) throw error;
    return true;
  } finally {
    waitForLocks(db, BUSY_TIMEOUT_MS);
  }
}

/**
 * Has the database keep a write-ahead log. Changing a new database over to one
 * needs it to itself for a moment, and SQLite fails at once, whatever its busy
 * timeout, when another copy of Lasso is making the same change. Whoever comes
 * second finds it made.
 */
export function useWriteAheadLog(db, milliseconds) {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    try {
      db.exec('PRAGMA journal_mode = WAL');
      return;
    } catch (error) {
      if (!isBusy(error) || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAL_RETRY_MS);
    }
  }
}

/** Whether a statement failed only because another connection held the library's lock. */
export const isBusy = (error) => (error?.errcode & 0xff) === SQLITE_BUSY;

/**
 * Applies one step of an upgrade if the library still needs it. Several copies
 * of Lasso can open one library at the same moment, so what is needed is asked
 * again once this one holds the write lock: another may have done it while this
 * one waited. A library that needs nothing is not locked at all.
 */
function applyOnce(db, needed, apply) {
  if (!needed()) return;
  transaction(db, () => { if (needed()) apply(); });
}

/** Brings a library made by any earlier version, or a new empty one, to this version's schema. */
function upgradeLibrary(db) {
  const migrationDirectory = fileURLToPath(new URL('../migrations', import.meta.url));
  const migrationSql = (name) => fs.readFileSync(path.join(migrationDirectory, name), 'utf8');
  const hasTable = (name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  const columnsOf = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
  const currentVersion = () => (hasTable('schema_migrations')
    ? db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get().version : 0);
  const recordVersion = (version) => db.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)')
    .run(version, new Date().toISOString());
  const addColumn = (table, column, definition) => applyOnce(db, () => !columnsOf(table).has(column),
    () => db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`));
  const WORKSPACE_ACTIVE = 'ALTER TABLE projects ADD COLUMN workspace_active INTEGER NOT NULL DEFAULT 1 CHECK (workspace_active IN (0, 1))';

  // Two development branches shipped different migration 014s. A database
  // carrying the share-scope columns already applied the local UI branch.
  // Install the idempotent ranking schema, then acknowledge its scope schema
  // as migration 015 without trying to add the same columns a second time.
  applyOnce(db, () => {
    if (currentVersion() !== 14) return false;
    const shareColumns = columnsOf('object_share_grants');
    return shareColumns.has('access_scope') && shareColumns.has('redactions_json');
  }, () => {
    db.exec(migrationSql('014_recommendation_usage.sql'));
    recordVersion(15);
  });

  // Both development branches shipped migration 016. Normalize either shape
  // transactionally, preserving existing history and directory choices.
  applyOnce(db, () => currentVersion() === 16, () => {
    if (!columnsOf('projects').has('workspace_active')) db.exec(WORKSPACE_ACTIVE);
    if (!columnsOf('snapshot_object_indexes').has('drawing_index_version')) {
      db.exec('ALTER TABLE snapshot_object_indexes ADD COLUMN drawing_index_version INTEGER NOT NULL DEFAULT 0');
    }
    recordVersion(17);
  });

  // The external-drives branch shipped drawing index, spreadsheet coordinates
  // and removable drives as 016-018; they are now 017, 021 and 022. Its
  // databases (at 17 or 18) lack 016's workspace column, and one at 18 also
  // skipped 018's text and spreadsheet re-index, so both are applied here.
  // The runner below records 021 and 022 when their schema already exists.
  applyOnce(db, () => [17, 18].includes(currentVersion()) && !columnsOf('projects').has('workspace_active')
    && columnsOf('snapshot_object_indexes').has('spreadsheet_index_version'), () => {
    db.exec(WORKSPACE_ACTIVE);
    // That branch's index version 2 meant STEP models; here 2 means PDF
    // passages. Step it back so the next pass adds what those indexes lack.
    db.exec('UPDATE snapshot_object_indexes SET drawing_index_version = 1 WHERE drawing_index_version = 2');
    if (currentVersion() === 18) {
      db.exec(`DELETE FROM snapshot_object_indexes WHERE snapshot_id IN (
        SELECT p.current_snapshot_id FROM projects p JOIN snapshot_files f ON f.snapshot_id = p.current_snapshot_id
        WHERE lower(f.path) LIKE '%.txt' OR lower(f.path) LIKE '%.xlsx')`);
    }
  });
  // An earlier hosted-sharing build used migration 027 before it reached main.
  // Preserve its share keys while installing main's idempotent retention schema.
  applyOnce(db, () => currentVersion() >= 27 && !hasTable('released_blobs'), () => db.exec(migrationSql('027_released_blobs.sql')));
  const alreadyApplied = {
    21: () => columnsOf('snapshot_object_indexes').has('spreadsheet_index_version'),
    22: () => hasTable('removable_drives'),
    // Adds columns, which cannot be added twice; its tables come in the same transaction.
    36: () => columnsOf('ai_marks').has('recorded_by_name'),
    37: () => columnsOf('ai_spans').has('unseen_json'),
    38: () => columnsOf('review_requests').has('priority'),
  };

  // Two branches shipped different migration 018s. A store from the Windows
  // companion's branch is at 18 with a reader column (extractor_version) but
  // without Alpha's 016 folder toggle or 018 text and spreadsheet re-index.
  // Apply both here; 019 onwards then upgrade it like any other store, and
  // the reader column is added idempotently below for everyone else.
  applyOnce(db, () => currentVersion() === 18 && columnsOf('snapshot_object_indexes').has('extractor_version'), () => {
    if (!columnsOf('projects').has('workspace_active')) db.exec(WORKSPACE_ACTIVE);
    db.exec(migrationSql('018_text_spreadsheet_reindex.sql').replace(/INSERT INTO schema_migrations[\s\S]*$/, ''));
  });

  // From 027 on, migrations built on parallel branches can land in either
  // order, so each is applied whenever the store has not recorded it, not
  // only when it is numbered above the highest recorded. Every one of them
  // must be idempotent. Earlier numbers keep the ordered rule, which the
  // branch normalisation above relies on.
  const isMissing = (version) => (version < FIRST_UNORDERED_MIGRATION ? version > currentVersion()
    : !hasTable('schema_migrations') || !db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(version));
  const migrations = fs.readdirSync(migrationDirectory)
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .map((name) => ({ name, version: Number(name.split('_')[0]) }))
    .filter(({ version }) => isMissing(version))
    .sort((a, b) => a.version - b.version);
  // Each migration applies completely or not at all, so an interrupted upgrade
  // cannot leave a half-built schema that fails on every later start.
  for (const { name, version } of migrations) {
    const sql = migrationSql(name);
    // A table rebuild turns foreign keys off, which SQLite ignores inside a
    // transaction. Switch them around the transaction instead.
    const rebuildsTables = /PRAGMA\s+foreign_keys\s*=\s*OFF/i.test(sql);
    if (rebuildsTables) db.exec('PRAGMA foreign_keys = OFF');
    try {
      applyOnce(db, () => isMissing(version), () => {
        if (alreadyApplied[version]?.()) recordVersion(version);
        else db.exec(sql);
      });
    } finally {
      if (rebuildsTables) db.exec('PRAGMA foreign_keys = ON');
    }
  }

  // A library run on the scalability branch before it merged recorded that
  // branch's migration as 38, so main's 038 (review priority) was never applied.
  applyOnce(db, () => hasTable('review_requests') && !columnsOf('review_requests').has('priority'),
    () => db.exec(migrationSql('038_review_priority.sql').replace(/INSERT OR IGNORE INTO schema_migrations[\s\S]*$/, '')));

  // Directory identity columns are added idempotently, because maintenance
  // and upgrade paths replay numbered migrations over an existing schema.
  // Removing a folder from the menu keeps its history for re-adding; a
  // folder renamed in place keeps its inode, which follows it to the new name.
  addColumn('projects', 'workspace_removed', 'INTEGER NOT NULL DEFAULT 0 CHECK (workspace_removed IN (0, 1))');
  addColumn('projects', 'root_inode', 'TEXT');
  // Which reader produced a snapshot's indexed objects; 0 is a build that did
  // not record one. `index reindex` re-reads the files into a new snapshot
  // rather than rewriting this one, so recorded evidence never changes.
  addColumn('snapshot_object_indexes', 'extractor_version', 'INTEGER NOT NULL DEFAULT 0');
  // Each reader's version that read the index (dependencies/readers.js), so a
  // re-read after one reader improves reads only its files. NULL before then.
  addColumn('snapshot_object_indexes', 'reader_versions_json', 'TEXT');
  // A file's change time moves on every write, even one that restores its
  // modification time. With it, reopening a folder after a restart reuses
  // unchanged files' recorded hashes instead of reading every file again.
  addColumn('snapshot_files', 'ctime_ms', 'REAL');
  addColumn('snapshot_files', 'birthtime_ms', 'REAL');
  // A snapshot with a file base stores only the files that changed since that
  // base (see migration 020). Existing snapshots read NULL: they hold every file.
  addColumn('snapshots', 'files_base_snapshot_id', 'TEXT REFERENCES snapshots(id)');
  // A carried-forward object version spans many snapshots, so a share records
  // the one it was made from. Existing shares read NULL and use their version's.
  addColumn('object_share_grants', 'snapshot_id', 'TEXT REFERENCES snapshots(id)');
  // The sentence a share backs, and whether a cited cell brings its nearby rows.
  addColumn('object_share_grants', 'context_json', 'TEXT');
  allowMarkedShares(db);
  // Rows and cells of large tables become objects only when they are offered
  // or linked (see dependencies/table-index.js). Each later reading of their
  // file reads these keys again, so a link to one survives a new version.
  db.exec(`CREATE TABLE IF NOT EXISTS table_objects (
    key_prefix TEXT NOT NULL,
    object_key TEXT NOT NULL,
    PRIMARY KEY (key_prefix, object_key)
  ) WITHOUT ROWID`);
  // Persisted share-link and file-mention scans keyed by content hash so The Loop
  // does not re-read and decompress thousands of text blobs after a restart.
  db.exec(`CREATE TABLE IF NOT EXISTS loop_text_links (
    content_hash TEXT PRIMARY KEY,
    links_json TEXT NOT NULL,
    names_json TEXT NOT NULL
  ) WITHOUT ROWID`);
  // Resolving an index groups its versions by object. With the object beside
  // the snapshot in one index that reads the index alone, not every version
  // row; on a large history the difference was seconds per resolution. It
  // serves every lookup by snapshot, so the narrower index is dropped.
  db.exec(`CREATE INDEX IF NOT EXISTS scientific_object_versions_snapshot_object_idx
    ON scientific_object_versions(snapshot_id, object_id); DROP INDEX IF EXISTS scientific_object_snapshot_idx;`);
  // Hot lookup indexes for carry-forward manifests, per-file object queries, retention pins, and workspace polls.
  db.exec(`
    CREATE INDEX IF NOT EXISTS snapshot_files_file_snapshot_idx ON snapshot_files(project_file_id, snapshot_id);
    CREATE INDEX IF NOT EXISTS snapshot_file_removals_file_snapshot_idx ON snapshot_file_removals(project_file_id, snapshot_id);
    CREATE INDEX IF NOT EXISTS scientific_object_versions_snapshot_path_idx ON scientific_object_versions(snapshot_id, path);
    CREATE INDEX IF NOT EXISTS agent_executions_status_idx ON agent_executions(status);
    CREATE INDEX IF NOT EXISTS agent_executions_base_snapshot_idx ON agent_executions(base_snapshot_id);
    CREATE INDEX IF NOT EXISTS claim_dependency_versions_source_snapshot_idx ON claim_dependency_versions(source_snapshot_id);
    CREATE INDEX IF NOT EXISTS claim_dependency_versions_snapshot_idx ON claim_dependency_versions(snapshot_id);
    CREATE INDEX IF NOT EXISTS claim_dependency_versions_document_snapshot_idx ON claim_dependency_versions(document_snapshot_id);
    CREATE INDEX IF NOT EXISTS recommendation_usage_kind_project_idx ON recommendation_usage(kind, project_id);
  `);
  // The first duplicates UNIQUE(snapshot_id, path); search text is matched by
  // what it contains, which an index cannot find, so its index only stored the
  // text a second time.
  // Dropped here rather than in a migration, which replaying 001 would undo.
  db.exec('DROP INDEX IF EXISTS snapshot_files_path_idx; DROP INDEX IF EXISTS scientific_object_search_idx;');
}

/**
 * Throws away the statistics SQLite plans queries by, which earlier versions
 * of Lasso gathered, and nothing gathers now. They say how many rows a
 * snapshot, a file or an object has, and that is wrong as soon as another
 * folder is added: whole tables were read again for each item of a library
 * that had begun with one note. Without them SQLite takes any value it looks
 * up in an index to have few rows, whatever the library holds, so a query that
 * should start at one table rather than another says so itself. This is done
 * before openDatabase waits for locks: when another process is writing, they
 * stay until the library is next opened.
 */
export function forgetStatistics(db) {
  try {
    // Another process opening the library may drop them first. This connection
    // has read them already; RESET has it read the schema anew.
    db.exec('DROP TABLE IF EXISTS sqlite_stat1; PRAGMA writable_schema = RESET');
  } catch (error) {
    if (!isBusy(error)) throw error;
  }
}

/**
 * A share can be a copy with markings drawn on its pages (MARKED), its
 * strokes kept in redactions_json. SQLite cannot change a CHECK constraint in
 * place, so a table made before then is rebuilt once with the same rows.
 * Done here, after the columns above, because a numbered migration runs
 * before them on a new store.
 */
function allowMarkedShares(db) {
  const scopes = /CHECK\s*\(\s*access_scope\s+IN\s*\(([^)]*)\)\s*\)/i;
  const definition = () => db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'object_share_grants'").get()?.sql ?? '';
  const needed = () => !definition().includes("'MARKED'") && scopes.test(definition());
  if (!needed()) return;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    applyOnce(db, needed, () => {
      const rebuilt = definition()
        .replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?"?object_share_grants"?/i, 'CREATE TABLE object_share_grants_rebuilt')
        .replace(scopes, (_, listed) => `CHECK (access_scope IN (${listed.trim()}, 'MARKED'))`);
      const columns = db.prepare('PRAGMA table_info(object_share_grants)').all().map((column) => `"${column.name}"`).join(', ');
      db.exec(`${rebuilt};
        INSERT INTO object_share_grants_rebuilt (${columns}) SELECT ${columns} FROM object_share_grants;
        DROP TABLE object_share_grants;
        ALTER TABLE object_share_grants_rebuilt RENAME TO object_share_grants;
        CREATE INDEX IF NOT EXISTS object_share_grant_object_idx ON object_share_grants(object_id, revoked_at, created_at DESC);
        CREATE INDEX IF NOT EXISTS object_share_grants_project_created_idx ON object_share_grants(project_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS object_share_grants_revoked_idx ON object_share_grants(revoked_at);`);
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

export function transaction(db, callback) {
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

export function json(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
