// Several copies of Lasso can run at once, and any of them can be busy with
// the library when another starts. Opening it waits for what it must, needs
// nothing it can do without, and never leaves half a schema.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.js';
import { createApplication } from '../src/server.js';
import { removeAtExit } from './fixtures/cleanup.js';

const COPIES = 4;
// A write that outlasts the five seconds a running server waits for one.
const LONG_WRITE_MS = 6_000;
const EARLIER_THAN_MIGRATION = 43;

function scratch() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-opening-'));
  removeAtExit(folder);
  return folder;
}

const NOTES = '# Rent\n\nThe rent is 500 dollars.\n';
const ADDED = '# Food\n\nThe food budget is 731 dollars.\n';

/** A library holding one folder of notes, closed again, with a file added to the folder since. */
async function changedWhileClosed() {
  const sandbox = scratch();
  const folder = path.join(sandbox, 'Notes');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'rent.md'), NOTES);
  const dataDir = path.join(sandbox, 'history');
  const app = createApplication({ dataDir, watchProjects: false });
  await app.workspace.add([folder]);
  await app.close();
  fs.writeFileSync(path.join(folder, 'food.md'), ADDED);
  return { dataDir, folder };
}

const isIndexed = (app, file) => Boolean(app.db.prepare('SELECT 1 FROM scientific_object_versions WHERE path = ?').get(file));

/** Waits for `done`, checked often, for as long as a slow computer may need. */
async function eventually(done) {
  const deadline = Date.now() + 30_000;
  while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  return done();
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

test('a library that is up to date opens while another process is writing to it', async () => {
  // Arrange
  const { dataDir } = await changedWhileClosed();
  const config = { dataDir, watchProjects: false };
  const writer = new DatabaseSync(path.join(dataDir, 'timeline.sqlite'));
  writer.exec('BEGIN IMMEDIATE');

  // Act: waiting for the lock would fail, because this thread is the one that lets go of it.
  const app = createApplication(config);
  const projects = app.workspace.projects().map((project) => project.name);
  writer.exec('ROLLBACK');
  writer.close();
  await app.close();

  // Assert
  assert.deepEqual(projects, ['Notes']);
});

test('an earlier library waits for a long write by another process, and is then brought up to date', async () => {
  // Arrange
  const dataDir = path.join(scratch(), 'history');
  earlierLibrary(dataDir);
  const databasePath = path.join(dataDir, 'timeline.sqlite');
  // A write-ahead log already, so that what waits is the upgrade itself.
  const log = new DatabaseSync(databasePath);
  log.exec('PRAGMA journal_mode = WAL');
  log.close();
  const writer = await otherProcess(`
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    setTimeout(() => { db.exec('COMMIT'); db.close(); }, ${LONG_WRITE_MS});
    process.stdin.unref();
    console.log('ready');`, databasePath);

  // Act
  const db = openDatabase({ databasePath });
  const upgraded = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(EARLIER_THAN_MIGRATION);
  const wait = db.prepare('PRAGMA busy_timeout').get().timeout;
  db.close();
  writer.child.stdin.end();

  // Assert
  assert.ok(upgraded);
  assert.equal(wait, 5_000, 'once open, a running server waits no longer than before');
  assert.deepEqual(await writer.closed, { status: 0, errors: '' });
});

test('folders changed while Lasso was closed are read once another process lets go of the library, which holds nothing up', async () => {
  // Arrange
  const { dataDir, folder } = await changedWhileClosed();
  const second = path.join(path.dirname(folder), 'Plans');
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(second, 'plan.md'), NOTES);
  const first = createApplication({ dataDir, watchProjects: false });
  await first.workspace.add([second]);
  await first.close();
  fs.writeFileSync(path.join(second, 'shopping.md'), ADDED);
  const writer = new DatabaseSync(path.join(dataDir, 'timeline.sqlite'));
  writer.exec('BEGIN IMMEDIATE');
  const app = createApplication({ dataDir });

  // Act: once each folder has been tried, how long the server is busy at a time.
  await app.workspace.ready;
  await app.workspace.mutations;
  let longest = 0;
  let last = performance.now();
  for (let turn = 0; turn < 150; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }
  const readWhileLocked = isIndexed(app, 'food.md') || isIndexed(app, 'shopping.md');
  writer.exec('ROLLBACK');
  writer.close();
  const read = await eventually(() => isIndexed(app, 'food.md') && isIndexed(app, 'shopping.md') && !app.workspace.errors.size);
  await app.close();

  // Assert
  assert.equal(readWhileLocked, false);
  assert.ok(longest < 2_500, `requests waited ${Math.round(longest)} ms while the library was locked`);
  assert.ok(read, 'nobody had to ask for the folders, or save in them, for their new files to be read');
});

test('a library closed with a drive mounted opens while another process is writing to it', async () => {
  // Arrange
  const dataDir = path.join(scratch(), 'history');
  const volume = { id: 'usb-1', name: 'USB', rootPath: scratch() };
  const config = { dataDir, watchProjects: false, driveToken: 'a drive token' };
  const first = createApplication(config);
  first.drives.sync([volume]);
  await first.close();
  const writer = new DatabaseSync(path.join(dataDir, 'timeline.sqlite'));
  writer.exec('BEGIN IMMEDIATE');

  // Act
  const app = createApplication(config);
  writer.exec('ROLLBACK');
  writer.close();
  const before = app.drives.list().drives;
  const after = app.drives.sync([volume]).drives.map((drive) => drive.connected);
  await app.close();

  // Assert
  assert.deepEqual(before, [], 'a drive is not taken for mounted until the Mac says so');
  assert.deepEqual(after, [true]);
});

test('a watched folder renamed while another process is writing does not stop Lasso, and is followed after', async () => {
  // Arrange
  const { dataDir, folder } = await changedWhileClosed();
  const app = createApplication({ dataDir, watchDebounceMs: 5 });
  await app.workspace.ready;
  const writer = new DatabaseSync(path.join(dataDir, 'timeline.sqlite'));
  writer.exec('BEGIN IMMEDIATE');
  app.db.exec('PRAGMA busy_timeout = 10');
  let failure = null;
  const noted = (error) => { failure ??= error; };
  process.once('unhandledRejection', noted);

  // Act
  fs.renameSync(folder, `${folder} 2026`);
  app.timeline.queueWatcherCapture(app.workspace.projects()[0].id, { id: 'human:x', displayName: 'X', actorType: 'HUMAN_SELF' }, null);
  await new Promise((resolve) => setTimeout(resolve, 400));
  writer.exec('ROLLBACK');
  writer.close();
  // A folder that moved is looked for again on the next poll that is due.
  const followed = await eventually(() => app.workspace.state().directories[0].name === 'Notes 2026');
  process.off('unhandledRejection', noted);
  await app.workspace.mutations;
  await app.close();

  // Assert
  assert.equal(failure, null);
  assert.ok(followed);
});

test('a folder that was away when Lasso opened is read when it is back, with what changed in it', async () => {
  // Arrange
  const { dataDir, folder } = await changedWhileClosed();
  // Not beside its old place, where it would be taken for a renamed folder.
  const elsewhere = path.join(scratch(), 'Notes');
  fs.renameSync(folder, elsewhere);
  const app = createApplication({ dataDir });
  await app.workspace.ready;
  const [away] = app.workspace.state().directories;

  // Act
  fs.renameSync(elsewhere, folder);
  app.workspace.state();
  const read = await eventually(() => isIndexed(app, 'food.md') && !app.workspace.indexing.size);
  const [back] = app.workspace.state().directories;
  await app.close();

  // Assert
  assert.equal(away.available, false);
  assert.ok(read);
  assert.equal(back.error, null);
});
