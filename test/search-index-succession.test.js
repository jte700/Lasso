// A save in a large folder makes its search index from the one before it.
// Each test compares that index with one built from every version row.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { fileLines } from '../src/dependencies/code-lines.js';
import { CODE_LINES_KEY } from '../src/dependencies/constants.js';
import { codeLinesDescriptor } from '../src/dependencies/file-objects.js';
import { runSync } from '../src/history/work.js';
import { removeAtExit } from './fixtures/cleanup.js';

const actor = { id: 'human:search-index-test', displayName: 'Search index test', actorType: 'HUMAN_SELF' };

const table = (name, rows, columns) => [`site,${columns.join(',')}`,
  ...Array.from({ length: rows }, (_, row) => `${name}-${String(row).padStart(3, '0')},${columns.map((_, at) => (row * 7 + at * 3) / 10).join(',')}`)].join('\n') + '\n';

function folder() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-search-index-'));
  removeAtExit(temporary);
  const root = path.join(temporary, 'study');
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  write('data/north.csv', table('North', 120, ['yield_kg', 'moisture', 'depth_cm']));
  write('data/south.csv', table('South', 120, ['yield_kg', 'salinity', 'biomass']));
  write('data/small.csv', table('Pilot', 4, ['humidity']));
  write('notes.md', '# Field notes\n\nThe northern plots were sown first.\n\nRain delayed the harvest.\n');
  write('model/bracket.py', 'width = 4\n');
  return { root, write, dataDir: path.join(temporary, 'history') };
}

function open(t, dataDir) {
  const app = createApplication({ dataDir, watchProjects: false, syncConnections: false, searchIndexObjects: 10 });
  t.after(() => app.close());
  return app;
}

/** Everything a search index holds, with its strings in place of the numbers it gave them. */
function held(index) {
  const sorted = (entries) => Object.fromEntries([...entries].sort(([left], [right]) => (left < right ? -1 : 1)));
  const postings = ({ tokens, offsets, positions }) => sorted(tokens.map((token, id) => [`${token} `, [...positions.subarray(offsets[id], offsets[id + 1])]]));
  assert.equal(new Set(index.paths).size, index.paths.length);
  return {
    identity: [index.projectId, index.snapshotId, index.snapshotVersion, index.objectCount, index.count],
    rowids: [...index.rowids], types: [...index.typeOf], flags: [...index.flags], numbers: [...index.numberOf].map(String),
    pathOf: [...index.pathOf].map((id) => index.paths[id]), nameOf: [...index.nameOf].map((id) => index.variables[id] ?? id),
    paths: sorted(index.paths.map((filePath, id) => [filePath, index.pathWords[id]])),
    named: sorted(index.variables.map((variable, id) => [`${variable} `, [...index.positionsNamed(id)]])),
    parts: index.parts, own: postings(index.own), text: postings(index.text), keys: postings(index.keys),
  };
}

const currentSnapshot = (app, id) => app.timeline.getProject(id).currentSnapshotId;

/** Checks the current snapshot's index is what every version row builds, and says whether it was made from an earlier one. */
function checked(app, id, label) {
  const { dependencies } = app;
  const original = dependencies.succeedingSearchIndexSteps;
  let succeeded = false;
  dependencies.succeedingSearchIndexSteps = function* (...args) {
    const index = yield* original.apply(this, args);
    succeeded = index !== null;
    return index;
  };
  dependencies.warmPredictionCaches(id);
  dependencies.succeedingSearchIndexSteps = original;
  const snapshotId = currentSnapshot(app, id);
  const built = held(runSync(dependencies.builtSearchIndexSteps(id, snapshotId)));
  assert.deepEqual(held(dependencies.searchIndexFor(id)), built, label);
  assert.deepEqual(held(dependencies.searchIndexStore.load(id, snapshotId, Infinity)), built, `${label}, as kept`);
  return succeeded;
}

function started(t, files) {
  const app = open(t, files.dataDir);
  const { project } = app.timeline.importProject(files.root, actor, { watch: false });
  assert.equal(checked(app, project.id, 'the first index'), false, 'nothing came before the first index');
  return { app, id: project.id };
}

/** Records a row an index did not read, as a large table's rows are when first offered. */
function offerRow(app, id, name, snapshotId = currentSnapshot(app, id), metadata = {}) {
  const [like] = app.dependencies.objectsForPath(id, 'data/north.csv', snapshotId).filter((object) => object.objectType === 'DATASET_ROW');
  const added = app.dependencies.indexedObjects(id, snapshotId, { keyPrefix: `${like.objectKey}:later` }, [{
    key: `${like.objectKey}:later:${name}`, type: 'DATASET_ROW', path: like.path, anchor: { ...like.anchor, rowKey: name },
    label: name, value: null, contentHash: like.contentHash, metadata: { ...like.metadata, row: name, ...metadata }, searchText: name.toLowerCase(),
  }]);
  assert.equal(added.length, 1);
}

test('Each kind of save makes the index that reading every row would', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const { root, write } = files;
  const saves = {
    'a note gains a sentence': () => fs.appendFileSync(path.join(root, 'notes.md'), '\nThe quokka paddock was fallow.\n'),
    'a cell changes': () => write('data/north.csv', table('North', 120, ['yield_kg', 'moisture', 'depth_cm']).replace('North-003,2.1', 'North-003,98.6')),
    'a row is added': () => fs.appendFileSync(path.join(root, 'data/south.csv'), 'Aardvark ridge,1,2,3\n'),
    'a row is removed': () => write('data/south.csv', table('South', 120, ['yield_kg', 'salinity', 'biomass'])),
    'a file is added': () => write('data/extra.csv', table('Extra', 3, ['chlorophyll'])),
    'a file is renamed': () => fs.renameSync(path.join(root, 'data/small.csv'), path.join(root, 'data/zebra.csv')),
    'a column is renamed': () => write('data/zebra.csv', table('Pilot', 4, ['dew_point'])),
    'files are removed': () => { fs.rmSync(path.join(root, 'data/extra.csv')); fs.rmSync(path.join(root, 'model/bracket.py')); },
    'a removed file is back': () => write('data/extra.csv', table('Extra', 3, ['chlorophyll'])),
  };
  for (const [label, save] of Object.entries(saves)) {
    save();
    assert.ok(app.timeline.capture(id, actor).changed, label);
    assert.equal(checked(app, id, label), true, `${label}: made from the index before it`);
  }
  const index = app.dependencies.searchIndexFor(id);
  assert.ok(!index.variables.includes('humidity') && index.variables.includes('dew_point'), 'a name nothing has any more is gone');
  assert.ok(!index.paths.includes('data/small.csv'));
  assert.ok(!index.text.tokens.includes('aardvark'));
});

test('A long run of varied saves never drifts from reading every row', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  // The same run each time (a linear congruential generator).
  let seed = 20_261;
  const pick = (count) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 65_536) % count; };
  const words = ['Lupin', 'Clover', 'apple', 'Zinnia', 'Élan', 'barley', 'North', 'mean'];
  const names = ['yield_kg', 'moisture', 'pH', 'leaf area', 'n'];
  const present = new Map();
  let succeeded = 0;
  for (let save = 0; save < 25; save += 1) {
    for (let change = 0; change <= pick(3); change += 1) {
      const name = `trial/${words[pick(4)]}-${pick(3)}.${pick(3) ? 'csv' : 'md'}`;
      if (present.has(name) && pick(3) === 0) { fs.rmSync(path.join(files.root, name)); present.delete(name); continue; }
      const lines = Array.from({ length: 1 + pick(4) }, () => (name.endsWith('.csv')
        ? `${words[pick(8)]} ${pick(5)},${pick(90)},${words[pick(8)]}` : `The ${words[pick(8)]} plot gave ${pick(90)} kg.\n`));
      files.write(name, `${name.endsWith('.csv') ? `plot,${names[pick(5)]},crop ${pick(3)}` : `# ${words[pick(8)]}\n`}\n${lines.join('\n')}\n`);
      present.set(name, true);
    }
    if (pick(3) === 0) offerRow(app, id, `${words[pick(8)]} offered ${save}`);
    if (!app.timeline.capture(id, actor).changed) continue;
    // Some versions pass before anything asks for their index.
    if (pick(4)) succeeded += Number(checked(app, id, `save ${save}`));
  }
  assert.ok(succeeded >= 10, `only ${succeeded} indexes were made from the one before`);
});

test('A save reads back the objects it changed, not the folder', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nThe last plot was harvested.\n');
  app.timeline.capture(id, actor);
  const pages = t.mock.method(app.timeline.objectVersions, 'resolvedPages');
  const single = t.mock.method(app.timeline.objectVersions, 'rowsByRowid');

  const index = app.dependencies.searchIndexFor(id);

  assert.equal(pages.mock.callCount(), 0);
  const read = single.mock.calls.reduce((rows, call) => rows + call.arguments[0].length, 0);
  assert.ok(read < index.count / 8, `${read} rows were read of ${index.count}`);
});

test('A save of many objects pauses for other requests as it goes', (t) => {
  const files = folder();
  for (const name of ['east', 'west', 'upper', 'lower']) files.write(`data/${name}.csv`, table(name, 900, ['yield_kg', 'moisture']));
  const { app, id } = started(t, files);
  files.write('data/north.csv', table('North', 270, ['yield_kg', 'moisture', 'depth_cm']));
  app.timeline.capture(id, actor);
  const { dependencies } = app;
  const { objectVersions } = app.timeline;
  const placed = t.mock.method(objectVersions, 'versionRowidAt');
  const read = t.mock.method(objectVersions, 'rowsByRowid');
  const steps = dependencies.succeedingSearchIndexSteps(id, currentSnapshot(app, id));
  let changed = 0;
  let most = 0;
  for (;;) {
    const before = [placed.mock.callCount(), read.mock.callCount()];
    const { done, value } = steps.next();
    changed = placed.mock.callCount();
    most = Math.max(most, placed.mock.callCount() - before[0]);
    // A place among the index's thousands of objects is found in a dozen or so looks.
    assert.ok(read.mock.callCount() - before[1] <= 200 * 15);
    assert.ok(read.mock.calls.slice(before[1]).every((call) => call.arguments[0].length <= 200));
    if (done) { assert.ok(value, 'the index was made from the one before'); break; }
  }
  assert.ok(changed > 400, `${changed} objects changed`);
  assert.ok(most <= 200, `${most} objects were looked up without a pause`);
  assert.deepEqual(held(dependencies.searchIndexFor(id)), held(runSync(dependencies.builtSearchIndexSteps(id, currentSnapshot(app, id)))));
});

test('A folder whose rows go away during a pause is not indexed from what is left', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nThe last plot was harvested.\n');
  app.timeline.capture(id, actor);
  t.mock.method(app.timeline.objectVersions, 'rowsByRowid', (rowids) => rowids.map(() => undefined));
  assert.equal(runSync(app.dependencies.succeedingSearchIndexSteps(id, currentSnapshot(app, id))), null);
});

/** Makes the current snapshot's index in steps, running `during` at one pause. Returns whether there was such a pause. */
function interrupted(app, id, pause, during) {
  const steps = app.dependencies.searchIndexSteps(id, currentSnapshot(app, id));
  for (let at = 0; ; at += 1) {
    if (steps.next().done) return false;
    if (at !== pause) continue;
    during();
    runSync(steps);
    return true;
  }
}

// More pauses than making an index of the test folder has. Each save adds one to building it whole.
const PAUSES = 14;
const keptIndexes = (app, id) => [...app.dependencies.searchIndexStore.keptSnapshots(id)];
// An index made from the earlier one, and one built from every row.
const MAKINGS = { succeeding: () => {}, built: (app, id) => app.dependencies.searchIndexStore.remove(id) };

test('An index being made when its folder is removed is not kept', (t) => {
  for (const [making, prepare] of Object.entries(MAKINGS)) {
    let pauses = 0;
    for (let pause = 0, found = true; found; pause += 1) {
      const files = folder();
      const { app, id } = started(t, files);
      fs.appendFileSync(path.join(files.root, 'notes.md'), '\nThe last plot was harvested.\n');
      app.timeline.capture(id, actor);
      prepare(app, id);
      const snapshotId = currentSnapshot(app, id);
      found = interrupted(app, id, pause, () => app.drives.removeProjects([id]));
      if (!found) break;
      pauses += 1;
      assert.deepEqual(keptIndexes(app, id), [], `${making}, pause ${pause}`);
      assert.equal(app.dependencies.searchIndexCache.get(snapshotId), undefined, `${making}, pause ${pause}`);
    }
    assert.ok(pauses > 2, `${making} paused ${pauses} times`);
  }
});

test('An index being made when its snapshot is repaired is made again', (t) => {
  for (const [making, prepare] of Object.entries(MAKINGS)) {
    const files = folder();
    const { app, id } = started(t, files);
    for (let pause = 0, found = true; found && pause < PAUSES; pause += 1) {
      fs.appendFileSync(path.join(files.root, 'notes.md'), `\nPlot ${pause} was harvested.\n`);
      app.timeline.capture(id, actor);
      prepare(app, id);
      const snapshotId = currentSnapshot(app, id);
      found = interrupted(app, id, pause, () => {
        offerRow(app, id, `Repaired ${pause}`);
        app.dependencies.forgetObjects(snapshotId);
      });
      const built = held(runSync(app.dependencies.builtSearchIndexSteps(id, snapshotId)));
      assert.deepEqual(held(app.dependencies.searchIndexFor(id)), built, `${making}, pause ${pause}`);
      assert.deepEqual(held(app.dependencies.searchIndexStore.load(id, snapshotId, Infinity)), built, `${making}, pause ${pause}, as kept`);
    }
  }
});

test('A repair of another snapshot, or one at every attempt, does not keep an index from being made', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const earlier = currentSnapshot(app, id);
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nThe last plot was harvested.\n');
  app.timeline.capture(id, actor);
  const snapshotId = currentSnapshot(app, id);
  const { dependencies } = app;
  const built = t.mock.method(dependencies, 'builtSearchIndexSteps');

  dependencies.searchIndexStore.remove(id);
  interrupted(app, id, 1, () => dependencies.forgetSearchIndex(earlier));
  assert.equal(built.mock.callCount(), 1, 'made once');
  assert.deepEqual(keptIndexes(app, id), [snapshotId]);

  dependencies.forgetSearchIndex(snapshotId);
  const steps = dependencies.searchIndexSteps(id, snapshotId);
  let step = steps.next();
  for (let pause = 0; !step.done; pause += 1) {
    assert.ok(pause < 200, 'it ends');
    dependencies.forgetSearchIndex(snapshotId);
    step = steps.next();
  }
  assert.ok(step.value.count, 'an index to search with');
  assert.deepEqual(keptIndexes(app, id), [], 'but not one to keep');
});

test('An index of an earlier snapshot does not take the place of the current one\'s', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const save = (line) => {
    fs.appendFileSync(path.join(files.root, 'notes.md'), `\n${line}\n`);
    app.timeline.capture(id, actor);
  };
  const first = currentSnapshot(app, id);
  save('The last plot was harvested.');
  app.dependencies.warmPredictionCaches(id);
  assert.ok(app.dependencies.searchIndexFor(id, first).count, 'one saved over can still be searched');
  assert.deepEqual(keptIndexes(app, id), [currentSnapshot(app, id)]);
  assert.ok(app.dependencies.searchIndexCache.get(first), 'and is held while it is asked for');
  save('It was weighed.');
  assert.equal(checked(app, id, 'the save after'), true, 'made from the current one');

  // The folder saved again, or removed, while an earlier snapshot's is made.
  app.dependencies.forgetSearchIndex(first);
  const pause = () => {
    const steps = app.dependencies.searchIndexSteps(id, first);
    assert.equal(steps.next().done, false);
    return steps;
  };
  const during = pause();
  save('It was sold.');
  app.dependencies.warmPredictionCaches(id);
  runSync(during);
  assert.deepEqual(keptIndexes(app, id), [currentSnapshot(app, id)]);
  app.dependencies.forgetSearchIndex(first);
  const removed = pause();
  app.drives.removeProjects([id]);
  runSync(removed);
  assert.deepEqual(keptIndexes(app, id), []);
  assert.equal(app.dependencies.searchIndexCache.get(first), undefined);
});

test('An index being made when its folder is saved again does not replace the later one', (t) => {
  for (const [making, prepare] of Object.entries(MAKINGS)) {
    const files = folder();
    const { app, id } = started(t, files);
    for (let pause = 0, found = true; found && pause < PAUSES; pause += 1) {
      fs.appendFileSync(path.join(files.root, 'notes.md'), `\nPlot ${pause} was harvested.\n`);
      app.timeline.capture(id, actor);
      prepare(app, id);
      const earlier = currentSnapshot(app, id);
      found = interrupted(app, id, pause, () => {
        fs.appendFileSync(path.join(files.root, 'notes.md'), `\nPlot ${pause} was sown again.\n`);
        app.timeline.capture(id, actor);
        app.dependencies.warmPredictionCaches(id);
      });
      if (!found) break;
      assert.deepEqual(keptIndexes(app, id), [currentSnapshot(app, id)], `${making}, pause ${pause}`);
      assert.equal(app.dependencies.searchIndexCache.get(earlier), undefined, `${making}, pause ${pause}`);
    }
  }
});

test('An index another request made meanwhile, with rows offered since, is the one kept', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const snapshotId = currentSnapshot(app, id);
  app.dependencies.forgetSearchIndex(snapshotId);
  const pauses = [...app.dependencies.searchIndexSteps(id, snapshotId)].length;
  app.dependencies.forgetSearchIndex(snapshotId);
  let other = null;
  // At the last pause every row has been read, without the one offered.
  assert.ok(interrupted(app, id, pauses - 1, () => {
    offerRow(app, id, 'Offered meanwhile');
    other = app.dependencies.searchIndexFor(id);
  }));
  assert.equal(app.dependencies.searchIndexFor(id), other);
  const kept = app.dependencies.searchIndexStore.load(id, snapshotId, Infinity);
  assert.equal(kept.objectCount, other.objectCount);
});

test('Rows offered while an index is made are all left out of it, and in the next one', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const { objectVersions } = app.timeline;
  // Small pages, so the rows offered sort on both sides of where it paused.
  const { resolvedPages } = objectVersions;
  objectVersions.resolvedPages = function (snapshotId) { return resolvedPages.call(this, snapshotId, 50); };
  app.dependencies.forgetSearchIndex(currentSnapshot(app, id));
  interrupted(app, id, 2, () => { for (let row = 0; row < 12; row += 1) offerRow(app, id, `Late ${row}`); });
  const index = app.dependencies.searchIndexFor(id);
  assert.ok(index.rowids.every((rowid) => rowid <= objectVersions.lastRowid(currentSnapshot(app, id)) - 12), 'none of the rows offered is in it');
  delete objectVersions.resolvedPages;
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nThe last plot was harvested.\n');
  app.timeline.capture(id, actor);
  assert.equal(checked(app, id, 'the next save'), true);
});

test('Rows offered into the place of a removed folder\'s are left out of an index being made too', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const other = folder();
  const { project } = app.timeline.importProject(other.root, actor, { watch: false });
  const { objectVersions } = app.timeline;
  const { resolvedPages } = objectVersions;
  objectVersions.resolvedPages = function (snapshotId) { return resolvedPages.call(this, snapshotId, 50); };
  const last = objectVersions.lastRowid(currentSnapshot(app, id));
  const end = objectVersions.lastRowid(project.currentSnapshotId);
  app.dependencies.forgetSearchIndex(currentSnapshot(app, id));
  interrupted(app, id, 2, () => {
    app.drives.removeProjects([project.id]);
    for (let row = 0; row < 12; row += 1) offerRow(app, id, `Late ${row}`);
  });
  assert.ok(objectVersions.lastRowid(currentSnapshot(app, id)) < end, 'the rows took numbers given out before');
  assert.ok(app.dependencies.searchIndexFor(id).rowids.every((rowid) => rowid <= last));
  delete objectVersions.resolvedPages;
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nThe last plot was harvested.\n');
  app.timeline.capture(id, actor);
  assert.equal(checked(app, id, 'the next save'), true);
});

test('Rows offered after an index was made are in the next snapshot\'s', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  offerRow(app, id, 'Wombat gully');
  offerRow(app, id, 'Bilby flat');
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nA second visit was made.\n');
  app.timeline.capture(id, actor);
  // Offered at a version whose index nothing asked for, too.
  offerRow(app, id, 'Numbat rise');
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nA third visit was made.\n');
  app.timeline.capture(id, actor);

  assert.equal(checked(app, id, 'after rows were offered'), true);

  const { text } = app.dependencies.searchIndexFor(id);
  for (const word of ['wombat', 'bilby', 'numbat']) assert.equal(text.get(word).length, 1, word);
});

test('Rows offered after an index whose last row is never offered are found all the same', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const snapshotId = currentSnapshot(app, id);
  // Prose taken for a figure is recorded, but never offered.
  offerRow(app, id, 'Emu crossing', snapshotId, { componentType: 'FIGURE', identifier: 'found' });
  app.dependencies.forgetSearchIndex(snapshotId);
  const index = app.dependencies.searchIndexFor(id);
  assert.ok(!index.rowids.includes(app.timeline.objectVersions.lastRowid(snapshotId)));
  offerRow(app, id, 'Wombat gully');
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nA second visit was made.\n');
  app.timeline.capture(id, actor);
  assert.equal(checked(app, id, 'after a row was offered'), true);
  assert.equal(app.dependencies.searchIndexFor(id).text.get('wombat').length, 1);
});

test('A row offered at an earlier version, once a later one has its index, stays out of the later ones', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const first = currentSnapshot(app, id);
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nA second visit was made.\n');
  app.timeline.capture(id, actor);
  offerRow(app, id, 'Potoroo bend', first);

  assert.equal(checked(app, id, 'after a row was offered earlier'), true);
  assert.equal(app.dependencies.searchIndexFor(id).text.get('potoroo').length, 0);
});

test('A re-read of unchanged files, and objects no longer offered, are followed', (t) => {
  const files = folder();
  const app = open(t, files.dataDir);
  const original = app.dependencies.extractedObjectSteps;
  let reading = 1;
  t.mock.method(app.dependencies, 'extractedObjectSteps', function* (...args) {
    const extracted = yield* original.apply(this, args);
    return { ...extracted, objects: extracted.objects.map((descriptor) => {
      const metadata = { ...descriptor.metadata };
      // Prose an earlier reader took for a figure is recorded but never offered.
      if (/^Pilot-00[12]/.test(descriptor.label)) Object.assign(metadata, { componentType: 'FIGURE', identifier: 'found' });
      // A model's measurement names the part it was taken of.
      if (/^(?:Pilot|North)-00/.test(descriptor.label)) metadata.entityName = 'Front bracket';
      const label = reading === 2 && /^North-0[01]0/.test(descriptor.label) ? `Reread ${descriptor.label}` : descriptor.label;
      return { ...descriptor, label, metadata };
    }) };
  });
  const { project } = app.timeline.importProject(files.root, actor, { watch: false });
  checked(app, project.id, 'the first index');
  const first = app.dependencies.searchIndexFor(project.id);
  assert.ok(first.count < first.objectCount, 'some objects are not offered');
  assert.ok(first.parts.length > 1, 'some objects name a part');
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nA second visit was made.\n');
  app.timeline.capture(project.id, actor);
  assert.equal(checked(app, project.id, 'with objects not offered'), true);
  reading = 2;

  assert.equal(app.dependencies.reindex(project.id, actor).changed, true);

  // A re-read drops the earlier reading's index, so this one is built whole and saves go on from it.
  assert.equal(checked(app, project.id, 'after a re-read'), false);
  // The cell of a row that is not offered changes with one that is.
  files.write('data/small.csv', table('Pilot', 4, ['humidity']).replace('001,0.7', '001,8.8').replace('003,2.1', '003,9.9'));
  app.timeline.capture(project.id, actor);
  assert.equal(checked(app, project.id, 'a save after a re-read'), true);
  assert.ok(app.dependencies.searchIndexFor(project.id).text.tokens.includes('reread'));
});

test('A row another process added is not lost to one that holds the rows it knew of', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const other = open(t, files.dataDir);
  const snapshotId = currentSnapshot(app, id);
  other.timeline.objectVersions.resolved(snapshotId);
  offerRow(app, id, 'Wombat gully');
  for (const visit of ['first', 'second']) {
    fs.appendFileSync(path.join(files.root, 'notes.md'), `\nThe ${visit} visit was made.\n`);
    other.timeline.capture(id, actor);
    checked(other, id, `the ${visit} save`);
    assert.equal(other.dependencies.searchIndexFor(id).text.get('wombat').length, 1, `after the ${visit} save`);
  }
});

/** A folder two processes have open, with a line of code that is recorded when what is typed first names it. */
function sharedLine(t) {
  const files = folder();
  files.write('model/bracket.py', 'width = 4\n\nwombat = trim(alpha)\n');
  const { app, id } = started(t, files);
  const other = open(t, files.dataDir);
  const offer = ({ dependencies }) => {
    const text = 'It is set in bracket.py line 3';
    return dependencies.predict(id, { text, cursor: text.length, blockIndex: 0 }).workspaceCompletions
      .some(({ dependencyCandidate }) => dependencyCandidate?.objectKey.endsWith(':3-3'));
  };
  const recorded = () => app.db.prepare(`SELECT count(*) AS count FROM scientific_object_versions
    WHERE object_id IN (SELECT id FROM scientific_objects WHERE object_key LIKE '%:3-3')`).get().count;
  // The other process holds the folder's rows from before the line was recorded.
  other.timeline.objectVersions.resolved(currentSnapshot(other, id));
  assert.equal(recorded(), 0);
  assert.ok(offer(app));
  assert.equal(recorded(), 1);
  const save = (text) => {
    fs.appendFileSync(path.join(files.root, 'notes.md'), `\n${text}\n`);
    other.timeline.capture(id, actor);
  };
  return { files, id, app, other, offer, recorded, save };
}

test('A row two processes offer at one version is recorded once and offered by both', (t) => {
  const { other, offer, recorded } = sharedLine(t);
  assert.ok(offer(other));
  assert.equal(recorded(), 1);
});

test('A row another process offered at an earlier version is recorded once, and follows its file', (t) => {
  const { files, id, other, offer, recorded, save } = sharedLine(t);
  const found = (word) => other.dependencies.searchIndexFor(id).text.get(word)?.length ?? 0;
  save('The first visit was made.');
  checked(other, id, 'the first save');
  const lines = found('alpha');
  assert.ok(lines > 0);
  assert.ok(offer(other));
  assert.equal(recorded(), 1);
  save('The second visit was made.');
  checked(other, id, 'the second save');
  assert.equal(found('alpha'), lines);
  files.write('model/bracket.py', 'width = 4\n\nwombat = trim(beta)\n');
  other.timeline.capture(id, actor);
  checked(other, id, 'the line changed');
  assert.deepEqual([found('alpha'), found('beta')], [0, lines]);
  fs.rmSync(path.join(files.root, 'model/bracket.py'));
  other.timeline.capture(id, actor);
  checked(other, id, 'its file was deleted');
  assert.deepEqual([found('alpha'), found('beta')], [0, 0]);
});

test('A row another process offered goes with its file, though this one never knew of it', (t) => {
  for (const [change, after] of [
    ['its file was deleted', ({ files }) => fs.rmSync(path.join(files.root, 'model/bracket.py'))],
    ['its line was deleted', ({ files }) => files.write('model/bracket.py', 'width = 4\n')],
    ['its file was renamed', ({ files }) => fs.renameSync(path.join(files.root, 'model/bracket.py'), path.join(files.root, 'model/plate.py'))],
  ]) {
    // Arrange: the other process holds the rows it read before the line was recorded.
    const shared = sharedLine(t);
    const { id, other } = shared;
    after(shared);

    // Act
    other.timeline.capture(id, actor);

    // Assert: in what is recorded, in what is searched, and after a restart.
    checked(other, id, change);
    const fresh = open(t, shared.files.dataDir);
    const held = fresh.timeline.objectVersions.resolved(currentSnapshot(fresh, id)).rows;
    const files = new Set(fresh.timeline.snapshotFiles(currentSnapshot(fresh, id)).map((file) => file.path));
    assert.deepEqual(held.filter((row) => !files.has(row.path)).map((row) => row.object_key), [], change);
    assert.equal(held.some((row) => row.path === 'model/bracket.py' && row.object_key.endsWith(':3-3')), false, change);
    assert.equal(fresh.timeline.objectVersions.recordedCount(currentSnapshot(fresh, id)), held.length, change);
  }
});

test('A row offered while its changed file is being saved is not recorded as gone from it', (t) => {
  // Arrange: the file has been read again, and what it holds is about to be recorded.
  const files = folder();
  const script = 'width = 4\n\nwombat = trim(alpha)\n';
  files.write('model/bracket.py', script);
  const { app, id } = started(t, files);
  const other = open(t, files.dataDir);
  const base = currentSnapshot(app, id);
  app.timeline.objectVersions.resolved(base);
  files.write('model/bracket.py', `${script}\nzebra = 5\n`);
  const { recordOnly } = app.dependencies;
  app.dependencies.recordOnly = () => true;
  app.timeline.capture(id, actor);
  app.dependencies.recordOnly = recordOnly;
  const steps = app.dependencies.ensureIndexSteps(id, currentSnapshot(app, id));
  for (let step = steps.next(); step.value?.phase !== 'saving'; step = steps.next()) assert.ok(!step.done);

  // Act
  const file = other.timeline.snapshotFiles(base).find((entry) => entry.path === 'model/bracket.py');
  other.dependencies.indexedObjects(id, base, { keyPrefix: `${file.projectFileId}:${CODE_LINES_KEY}` },
    [codeLinesDescriptor(file, fileLines(script), 3, 3)]);
  runSync(steps);

  // Assert
  const line = app.timeline.objectVersions.resolved(currentSnapshot(app, id)).rows.filter((row) => row.object_key.endsWith(':3-3'));
  assert.equal(line.length, 1);
  assert.deepEqual(app.db.prepare("SELECT kind FROM object_changes WHERE object_id = ? AND kind = 'removed'").all(line[0].object_id), []);
});

test('An index committed between two reads of a snapshot is not remembered as missing', (t) => {
  // Arrange: another process indexes the snapshot just after this one has read what it resolves through.
  for (const read of ['chain', 'depthOf']) {
    const { files, id, app, other } = sharedLine(t);
    files.write('notes.md', '# Field notes\n\nA later visit.\n');
    const { recordOnly } = other.dependencies;
    other.dependencies.recordOnly = () => true;
    other.timeline.capture(id, actor);
    other.dependencies.recordOnly = recordOnly;
    const snapshotId = currentSnapshot(other, id);
    const versions = other.timeline.objectVersions;
    const prepare = other.db.prepare.bind(other.db);
    const mocked = t.mock.method(other.db, 'prepare', (sql) => {
      const statement = prepare(sql);
      if (!/^\s*WITH RECURSIVE chain/.test(sql)) return statement;
      return new Proxy(statement, { get: (target, name) => (typeof target[name] !== 'function' ? target[name] : (...args) => {
        const answer = target[name](...args);
        app.dependencies.ensureIndex(id, snapshotId);
        return answer;
      }) });
    });

    // Act
    versions[read](snapshotId);
    mocked.mock.restore();

    // Assert
    const now = versions[read](snapshotId);
    assert.ok((read === 'chain' ? now.size - 1 : now) >= 1, `${read} finds the index this one is built on`);
  }
});

test('A snapshot looked at before another process indexed it is read whole afterwards', (t) => {
  // Arrange: one process saves without indexing, and the other asks for one object there.
  const files = folder();
  const { app, id } = started(t, files);
  const other = open(t, files.dataDir);
  const [{ object_id: objectId }] = app.timeline.objectVersions.resolved(currentSnapshot(app, id)).rows;
  t.mock.method(app.dependencies, 'recordOnly', () => true);
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nA visit was made.\n');
  app.timeline.capture(id, actor);
  const snapshotId = currentSnapshot(app, id);
  assert.equal(app.timeline.objectVersions.recordedCount(snapshotId), null, 'not indexed yet');
  other.timeline.objectVersions.at(snapshotId, objectId);
  other.timeline.objectVersions.depthOf(snapshotId);
  other.timeline.objectVersions.resolved(snapshotId);

  // Act
  app.dependencies.recordOnly.mock.mockImplementation(() => false);
  app.dependencies.ensureIndex(id, snapshotId);

  // Assert
  const versions = other.timeline.objectVersions;
  assert.equal(versions.resolved(snapshotId).rows.length, versions.recordedCount(snapshotId));
  assert.equal(versions.depthOf(snapshotId), 1);
  assert.ok(versions.versionRowidAt(snapshotId, objectId));
});

test('A row offered where fewer objects were counted than there are is not lost', (t) => {
  const files = folder();
  const app = open(t, files.dataDir);
  const { project: { id } } = app.timeline.importProject(files.root, actor, { watch: false });
  const snapshotId = currentSnapshot(app, id);
  const { objectVersions } = app.timeline;
  // As a process that held too few rows left it.
  app.db.prepare('UPDATE snapshot_object_indexes SET object_count = object_count - 1 WHERE snapshot_id = ?').run(snapshotId);
  objectVersions.forget(snapshotId);
  objectVersions.resolved(snapshotId);
  app.dependencies.warmPredictionCaches(id);
  offerRow(app, id, 'Wombat gully');
  for (const visit of ['first', 'second']) {
    fs.appendFileSync(path.join(files.root, 'notes.md'), `\nThe ${visit} visit was made.\n`);
    app.timeline.capture(id, actor);
    checked(app, id, `the ${visit} save`);
    assert.equal(app.dependencies.searchIndexFor(id).text.get('wombat').length, 1, `after the ${visit} save`);
  }
});

test('Another process saving to the same library is followed', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const other = open(t, files.dataDir);
  offerRow(other, id, 'Echidna spur');
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nThe other process saw this.\n');
  other.timeline.capture(id, actor);
  // This process still holds the rows it knew of, but counts them as the database does.
  checked(app, id, 'made here from what the other recorded');
  fs.appendFileSync(path.join(files.root, 'notes.md'), '\nAnd this.\n');
  other.timeline.capture(id, actor);
  assert.equal(checked(other, id, 'made there from the index kept here'), true);
  assert.equal(checked(app, id, 'read here from the index kept there'), false);
  assert.equal(app.dependencies.searchIndexFor(id).text.get('echidna').length, 1);
});

test('Every row is read when the earlier index cannot be trusted to lead to this one', (t) => {
  const files = folder();
  const { app, id } = started(t, files);
  const { searchIndexStore } = app.dependencies;
  const note = (text) => {
    fs.appendFileSync(path.join(files.root, 'notes.md'), `\n${text}\n`);
    app.timeline.capture(id, actor);
  };
  const keptFile = () => searchIndexStore.pathFor(id, currentSnapshot(app, id));

  fs.rmSync(keptFile());
  note('Its file is gone.');
  assert.equal(checked(app, id, 'no kept index'), false);

  fs.truncateSync(keptFile(), 200);
  note('Its file is cut short.');
  assert.equal(checked(app, id, 'a damaged index'), false);

  // An index that lacks an object its snapshot had, however that came about.
  const index = searchIndexStore.load(id, currentSnapshot(app, id), Infinity);
  searchIndexStore.save(Object.assign(index, { objectCount: index.objectCount - 1 }));
  note('Its count is wrong.');
  assert.equal(checked(app, id, 'a count that does not add up'), false);

  files.write('data/south.csv', table('South', 120, ['yield_kg', 'turbidity', 'canopy']));
  app.timeline.capture(id, actor);
  assert.equal(checked(app, id, 'much of the folder changed'), false);

  for (const name of ['data/north.csv', 'data/south.csv', 'data/small.csv']) fs.rmSync(path.join(files.root, name));
  app.timeline.capture(id, actor);
  files.write('data/north.csv', table('North', 120, ['yield_kg', 'moisture', 'depth_cm']));
  app.timeline.capture(id, actor);
  checked(app, id, 'an index written in full');
});
