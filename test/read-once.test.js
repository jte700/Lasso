// A folder's suggestions ask for its record, drive and rules once
// (src/history/read-once.js). These check that asking once answers as asking
// every time does, and that nothing outlives the folder it was asked for.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { transaction } from '../src/db.js';
import { ReadOnce } from '../src/history/read-once.js';
import { createApplication } from '../src/server.js';
import { removeAtExit } from './fixtures/cleanup.js';

const actor = { id: 'human:read-once', displayName: 'Read once', actorType: 'HUMAN_SELF' };
const apps = new Set();
after(async () => { for (const app of apps) await app.close(); });

function open(dataDir, options = {}) {
  const app = createApplication({ dataDir, watchProjects: false, ...options });
  apps.add(app);
  return app;
}

/** Three folders, in the order they are asked, sharing some names. */
async function library() {
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-read-once-')));
  removeAtExit(temporary);
  const make = (name, files) => {
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(temporary, name, file)), { recursive: true });
      fs.writeFileSync(path.join(temporary, name, file), content);
    }
    return path.join(temporary, name);
  };
  const roots = [
    make('Orchard', { 'Budget.csv': 'Item,Amount\nIrrigation pumps,8000\nHarvest labour,4100\n',
      'Report.md': '# Orchard report\n\nThe irrigation pumps were replaced after the spring frost damaged two valves.\n' }),
    make('Workshop', { 'Costs.csv': 'Item,Amount\nIrrigation pumps,9500\nLathe service,620\n',
      'old/Costs.csv': 'Item,Amount\nLathe bearings,75\n' }),
    make('Notes', { 'Diary.txt': 'The lathe service was booked for Tuesday.\n\nInvoice LC-26-008 was paid in May.\n' }),
  ];
  const dataDir = path.join(temporary, 'history');
  const app = open(dataDir);
  await app.workspace.add(roots, actor);
  const [orchard, workshop, notes] = app.workspace.projects();
  return { app, dataDir, roots, orchard, workshop, notes };
}

const ask = (app, text, more = {}) => app.workspace.predict({ text, cursor: text.length, ...more });
const offered = (prediction) => [...prediction.claims.flatMap((claim) => claim.candidates),
  ...prediction.workspaceCompletions.map((item) => item.dependencyCandidate),
  ...(prediction.completion ? [prediction.completion.dependencyCandidate] : [])];
const paths = (prediction) => offered(prediction).map((item) => `${item.projectId}/${item.path}`);
const EXCLUDE = ['old exports', 'when source path starts with old then exclude from autocomplete'];

test('answers are remembered while work runs, and forgotten however it ends', async () => {
  const once = new ReadOnce();
  let asked = 0;
  const read = () => once.answer('key', () => { asked += 1; return asked; });
  assert.deepEqual([read(), read()], [1, 2], 'nothing is remembered outside work');
  assert.deepEqual(once.during(() => [read(), once.during(read), read()]), [3, 3, 3]);
  assert.equal(once.during(read), 4);
  assert.throws(() => once.during(() => { read(); throw new Error('stopped'); }), /stopped/);
  assert.equal(read(), 6);
  // Other requests run while work waits, so nothing is remembered past its first wait.
  const waited = await once.during(async () => { const first = read(); await null; return [first, read(), read()]; });
  assert.deepEqual(waited, [7, 8, 9]);
  // A read that fails is not an answer, and nothing found is one.
  let empty = 0;
  once.during(() => {
    assert.throws(() => once.answer('row', () => { throw new Error('missing'); }), /missing/);
    assert.equal(once.answer('row', () => 'found'), 'found');
    once.answer('none', () => { empty += 1; });
    once.answer('none', () => { empty += 1; });
  });
  assert.equal(empty, 1);
});

test('every key is answered as it is when each lookup reads the library again', async () => {
  const { app, workshop } = await library();
  app.terminal.rules.add(workshop.id, { name: EXCLUDE[0], sentence: EXCLUDE[1] }, actor);
  const { readOnce } = app.timeline;
  const [pumps] = offered(await ask(app, 'The irrigation pumps'));
  assert.ok(pumps);
  const linked = 'The Irrigation pumps cost 8000 and the lathe service';
  const pendingDependencies = [{ projectId: pumps.projectId, blockIndex: 0, start: 4, end: 20,
    sourceObjectId: pumps.id, sourceSnapshotId: pumps.snapshotId }];
  const typed = [['We found the irrigation pumps cost 8000'], ['The lathe bearings were 75'], ['See Costs.csv'],
    ['Invoice LC-26-008 was paid'], ['The irrigation pumps were replaced after the spr'], [linked, { pendingDependencies }]];
  let answered = 0;
  for (const [text, more] of typed) {
    for (let end = 2; end <= text.length; end += 1) {
      const key = text.slice(0, end);
      const fast = await ask(app, key, more);
      readOnce.during = (work) => work();
      const slow = await ask(app, key, more);
      delete readOnce.during;
      assert.deepEqual(fast, slow, key);
      answered += offered(fast).length ? 1 : 0;
    }
  }
  assert.ok(answered > 50, `only ${answered} keys had suggestions to compare`);
});

test("a folder's own suggestions read its record and its rules once", async () => {
  const { app, workshop } = await library();
  await ask(app, 'The irrigation pumps');
  const read = [];
  const count = (owner, name) => {
    const method = owner[name];
    owner[name] = function counted(...input) { read.push(name); return method.apply(this, input); };
  };
  count(app.timeline, 'readProject');
  count(app.dependencies, 'suppressedPathPrefixes');
  const { predict } = app.dependencies;
  const perFolder = new Map();
  app.dependencies.predict = function counted(projectId, input) {
    read.length = 0;
    const prediction = predict.call(this, projectId, input);
    perFolder.set(projectId, [...read].sort());
    return prediction;
  };
  await ask(app, 'The irrigation pumps');
  assert.equal(perFolder.size, 3);
  assert.deepEqual(perFolder.get(workshop.id), ['readProject', 'suppressedPathPrefixes']);
});

test('a folder asked whether it names the next subject reads its record once', async () => {
  const { app, orchard, workshop } = await library();
  const [pumps] = offered(await ask(app, 'The irrigation pumps', { onlyProjectId: orchard.id }));
  const pendingDependencies = [{ projectId: pumps.projectId, blockIndex: 0, start: 4, end: 20,
    sourceObjectId: pumps.id, sourceSnapshotId: pumps.snapshotId }];
  let reads = 0;
  const { readProject } = app.timeline;
  app.timeline.readProject = function counted(...input) { reads += 1; return readProject.apply(this, input); };
  const { namesSubjectAfterJoiner } = app.dependencies;
  const perFolder = new Map();
  app.dependencies.namesSubjectAfterJoiner = function counted(projectId, ...input) {
    reads = 0;
    const named = namesSubjectAfterJoiner.call(this, projectId, ...input);
    perFolder.set(projectId, reads);
    return named;
  };
  await ask(app, 'The Irrigation pumps cost 8000 and the lathe service', { pendingDependencies });
  assert.equal(perFolder.get(workshop.id), 1);
});

test('a change another process makes is in the next key', async () => {
  const { app, dataDir, roots, orchard, workshop } = await library();
  const value = async () => offered(await ask(app, 'Harvest labour was ', { onlyProjectId: orchard.id }));
  const text = 'The lathe bearings';
  const old = `${workshop.id}/old/Costs.csv`;
  assert.ok(paths(await ask(app, text)).includes(old));

  // The same library, open twice.
  const other = open(dataDir);
  other.terminal.rules.add(workshop.id, { name: EXCLUDE[0], sentence: EXCLUDE[1] }, actor);
  assert.ok(!paths(await ask(app, text)).includes(old), 'a rule added elsewhere applies');
  other.terminal.rules.setEnabled(workshop.id, 'old exports', false);
  assert.ok(paths(await ask(app, text)).includes(old), 'a rule switched off elsewhere no longer applies');

  const before = await value();
  fs.writeFileSync(path.join(roots[0], 'Budget.csv'), 'Item,Amount\nIrrigation pumps,8000\nHarvest labour,5300\n');
  other.timeline.capture(orchard.id, actor);
  const snapshotId = other.timeline.getProject(orchard.id).currentSnapshotId;
  const now = await value();
  assert.ok(before.length && now.length);
  assert.ok(before.every((item) => item.snapshotId !== snapshotId));
  assert.ok(now.every((item) => item.snapshotId === snapshotId), 'the version recorded elsewhere answers');

  other.db.prepare('UPDATE projects SET workspace_active = 0 WHERE id = ?').run(workshop.id);
  assert.ok(!paths(await ask(app, text)).some((item) => item.startsWith(workshop.id)), 'a folder switched off elsewhere is quiet');
});

test('a change made while a key is being answered is seen by the folders still to come', async () => {
  const { app, dataDir, orchard, workshop } = await library();
  const text = 'The lathe bearings';
  const old = `${workshop.id}/old/Costs.csv`;
  assert.ok(paths(await ask(app, text)).includes(old));
  const elsewhere = new DatabaseSync(path.join(dataDir, 'timeline.sqlite'));
  const { predict } = app.dependencies;
  const names = [];
  app.dependencies.predict = function changing(projectId, input) {
    const prediction = predict.call(this, projectId, input);
    names.push(this.timeline.getProject(projectId).name);
    if (projectId === orchard.id) {
      elsewhere.prepare("UPDATE projects SET name = name || ' renamed'").run();
      elsewhere.prepare(`INSERT INTO terminal_rules(id, project_id, name, trigger_kind, trigger_value, action_kind,
        action_value, enabled, created_by_actor_id, created_at)
        VALUES ('rule', ?, 'old', 'SOURCE_PATH_PREFIX', 'old', 'EXCLUDE_FROM_AUTOCOMPLETE', '', 1, ?, '2026-01-01')`)
        .run(workshop.id, actor.id);
    }
    return prediction;
  };
  const prediction = await ask(app, text);
  delete app.dependencies.predict;
  elsewhere.close();
  assert.deepEqual(names, ['Orchard', 'Workshop renamed', 'Notes renamed']);
  assert.ok(!paths(prediction).includes(old));
  assert.equal(app.timeline.getProject(orchard.id).name, 'Orchard renamed');
});

test('a rolled back change leaves nothing behind, and a missing folder is still missing', async () => {
  const { app, workshop } = await library();
  const { readOnce } = app.timeline;
  const input = { text: 'The lathe bearings', cursor: 18 };
  const predict = () => readOnce.during(() => app.dependencies.predict(workshop.id, input));
  const kept = predict();
  const readsOld = (prediction) => offered(prediction).some((item) => item.path === 'old/Costs.csv');
  assert.ok(readsOld(kept));
  assert.throws(() => transaction(app.db, () => {
    app.db.prepare('UPDATE projects SET name = ? WHERE id = ?').run('Undone', workshop.id);
    app.terminal.rules.add(workshop.id, { name: EXCLUDE[0], sentence: EXCLUDE[1] }, actor);
    assert.ok(!readsOld(predict()));
    assert.equal(app.timeline.getProject(workshop.id).name, 'Undone');
    throw new Error('undo');
  }), /undo/);
  assert.equal(app.timeline.getProject(workshop.id).name, 'Workshop');
  assert.deepEqual(predict(), kept);
  readOnce.during(() => {
    app.timeline.getProject(workshop.id).name = 'changed by a caller';
    assert.equal(app.timeline.getProject(workshop.id).name, 'Workshop');
    for (let i = 0; i < 2; i += 1) assert.throws(() => app.timeline.getProject('gone'), { status: 404 });
  });
});

test('two folders asked about together keep their own answers', async () => {
  const { app, orchard, workshop } = await library();
  app.terminal.rules.add(workshop.id, { name: EXCLUDE[0], sentence: EXCLUDE[1] }, actor);
  const offers = (project) => app.dependencies.autocompleteFilter(project.id)({ path: 'old/Costs.csv' });
  app.timeline.readOnce.during(() => {
    assert.deepEqual([offers(orchard), offers(workshop), offers(orchard)], [true, false, true]);
    assert.deepEqual([orchard, workshop].map((project) => app.timeline.getProject(project.id).name), ['Orchard', 'Workshop']);
  });
});

test('a drive pulled out without notice is offline at the next read', async () => {
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-read-once-drive-')));
  removeAtExit(temporary);
  const mount = path.join(temporary, 'USB');
  fs.mkdirSync(path.join(mount, 'Research'), { recursive: true });
  fs.writeFileSync(path.join(mount, 'Research', 'trial.csv'), 'name,value\nseed weight,42\n');
  const app = open(path.join(temporary, 'history'), { driveToken: 'test-token' });
  const volume = { id: 'volume:read-once', name: 'USB', rootPath: mount };
  app.drives.sync([volume]);
  const [{ id }] = app.drives.index(volume.id, ['Research'], actor).projects;
  const { readOnce } = app.timeline;
  const availability = () => readOnce.during(() => {
    app.dependencies.predict(id, { text: 'The seed weight', cursor: 15 });
    return app.timeline.getProject(id).availability;
  });
  assert.equal(availability(), 'online');
  fs.renameSync(mount, `${mount}-gone`);
  assert.equal(availability(), 'offline');
  assert.throws(() => app.drives.assertOnline(id), /offline/);
  fs.renameSync(`${mount}-gone`, mount);
  assert.equal(availability(), 'online');
  app.drives.sync([]);
  assert.equal(availability(), 'offline');
});
