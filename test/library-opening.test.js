// Several copies of Lasso can open one library at the same moment, a new one
// or one from an earlier version, and none of them leaves half a schema.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.js';
import { removeAtExit } from './fixtures/cleanup.js';

const COPIES = 4;
const EARLIER_THAN_MIGRATION = 43;

function scratch() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-opening-'));
  removeAtExit(folder);
  return folder;
}

/** A library as an earlier version of Lasso left it, in the data folder `dataDir`. */
function earlierLibrary(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'timeline.sqlite'));
  for (const name of fs.readdirSync('migrations').sort().filter((item) => Number(item.split('_')[0]) < EARLIER_THAN_MIGRATION)) {
    db.exec(fs.readFileSync(path.join('migrations', name), 'utf8'));
  }
  db.close();
}

/** Another process running `code`, a module that says "ready" once it is. */
async function otherProcess(code, ...args) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code, ...args],
    { stdio: ['pipe', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (text) => { errors += text; });
  const closed = once(child, 'close').then(([status]) => ({ status, errors }));
  await Promise.race([once(child.stdout, 'data'), closed]);
  return { child, closed };
}

/** Opens the library in `dataDir` from several processes at the same moment, and says how each ended. */
async function openedTogether(dataDir) {
  const copies = await Promise.all(Array.from({ length: COPIES }, () => otherProcess(`
    import { createApplication } from '${new URL('../src/server.js', import.meta.url)}';
    process.stdin.once('data', async () => {
      const app = createApplication({ dataDir: process.argv[1], watchProjects: false });
      await app.close();
      process.exit(0);
    });
    console.log('ready');`, dataDir)));
  for (const { child } of copies) child.stdin.write('open\n');
  return Promise.all(copies.map(({ closed }) => closed));
}

const schemaOf = (databasePath) => {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  const schema = db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all().map((row) => ({ ...row }));
  const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version);
  db.close();
  return { schema, versions };
};

const ALL_OPENED = Array.from({ length: COPIES }, () => ({ status: 0, errors: '' }));

test('several copies of Lasso can make a new library at the same moment', async () => {
  // Arrange
  const alone = path.join(scratch(), 'alone.sqlite');
  openDatabase({ databasePath: alone }).close();

  for (let round = 0; round < 3; round += 1) {
    const dataDir = path.join(scratch(), 'history');

    // Act
    const ended = await openedTogether(dataDir);

    // Assert
    assert.deepEqual(ended, ALL_OPENED);
    assert.deepEqual(schemaOf(path.join(dataDir, 'timeline.sqlite')), schemaOf(alone), 'the library is the one a single copy makes');
  }
});

test('several copies of Lasso can bring an earlier library up to date at the same moment', async () => {
  // Arrange
  const alone = path.join(scratch(), 'alone');
  earlierLibrary(alone);
  openDatabase({ databasePath: path.join(alone, 'timeline.sqlite') }).close();
  const dataDir = path.join(scratch(), 'history');
  earlierLibrary(dataDir);

  // Act
  const ended = await openedTogether(dataDir);

  // Assert
  assert.deepEqual(ended, ALL_OPENED);
  assert.deepEqual(schemaOf(path.join(dataDir, 'timeline.sqlite')), schemaOf(path.join(alone, 'timeline.sqlite')));
});
