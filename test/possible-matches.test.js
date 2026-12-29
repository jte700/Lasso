// Finding something in a folder reads only the objects SQLite says could
// match. Every answer here is compared with the one worked out from the list
// of every object the folder holds.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { possibleMatches } from '../src/terminal/possible-matches.js';
import { removeAtExit } from './fixtures/cleanup.js';
import { linesPdf } from './fixtures/pdf-builder.js';
import { textPdf } from './fixtures/pdf.js';

const ada = { id: 'human:ada', displayName: 'Ada Okafor', actorType: 'HUMAN_SELF' };
const drawing = fs.readFileSync(new URL('./fixtures/drawings/cedar-lane-residence-realistic.dxf', import.meta.url));

/** The same choices every run. */
function sequence(seed) {
  let state = seed;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const below = (count) => Math.floor(next() * count);
  return { next, below, pick: (list) => list[below(list.length)] };
}

/** A folder of every kind of text a name, value or identifier is read from. */
function fixture() {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-possible-matches-'));
  removeAtExit(sandbox);
  const root = path.join(sandbox, 'Workspace');
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  };
  // Letters whose lower case is a plain letter, a name in camel case, and
  // cells holding quotes, a tab and other alphabets.
  write('Field Trials/Plot-1.csv', 'Site,grainYield,Nitrogen_rate,\u212aelvin \u0130ndex,2020\n'
    + 'North field,41.5,120,300,7\nCaf\u00e9 noir,39,80,\u212a12,8\n"Say ""hi"" there",12,hidden\twheat,\u0130zmir,9\n');
  write('Field Trials/Plot-2.csv', `Sample,Lactate,Heart rate\n${Array.from({ length: 30 },
    (_, row) => `S${row},${row / 10},${60 + row}`).join('\n')}\n`);
  write('dictionary.csv', 'variable,description,units\nLactate,Blood lactate of the sample,mmol/L\ngrainYield,Yield of grain,kg\n');
  write('notes.md', '# Season notes\n\nThe nitrogen rate raised grain yield. Rows of wheat were short.\n\nHeart rates stayed low, of course, and so did the gases.\n');
  write('model.py', 'learning_rate = 0.05\n\ndef heart_index(rate):\n    return rate * 2\n');
  write('settings.json', '{"trial":{"seedCount":14,"site.name":"North"},"rows":[1,2]}');
  write('library.bib', '@article{okafor2024, title={Heart rate and lactate}, author={Okafor, Ada}, year={2024}, doi={10.1000/Xyz.77}}\n');
  write('Report.pdf', textPdf('Soil moisture was 31 percent in the northern plots.'));
  write('Plans/Cedar.dxf', drawing);
  const application = createApplication({ dataDir: path.join(sandbox, 'history'), watchProjects: false });
  application.dependencies.ranking.now = () => Date.UTC(2026, 8, 12);
  const { project } = application.timeline.importProject(root, ada);
  const { graph } = application.terminal;
  // Counts the questions answered without the folder's list.
  const looked = { up: 0 };
  const { dependencies } = application;
  const objectsMatching = dependencies.objectsMatching.bind(dependencies);
  dependencies.objectsMatching = (...given) => {
    const found = objectsMatching(...given);
    if (found) looked.up += 1;
    return found;
  };
  /** `ask` answered from the list of every object, and then without it. */
  const both = (ask, snapshotId = null) => {
    graph.namedObjects(project.id, snapshotId);
    const listed = ask();
    graph.namedObjectCache.clear();
    return [ask(), listed];
  };
  return { root, write, application, project, graph, looked, both, capture: () => application.timeline.capture(project.id, ada) };
}

/** Queries made of what the objects hold: whole, begun, cut out, joined and spelled another way. */
function queriesFrom(objects, random, count) {
  const texts = objects.flatMap((object) => [object.name, object.name, object.label, object.valueText, object.id, object.objectKey,
    object.path, object.fileName, object.searchText, ...Object.values(object.metadata ?? {}), ...Object.values(object.anchor ?? {})])
    .filter((value) => ['string', 'number'].includes(typeof value)).map(String).filter(Boolean);
  const words = texts.flatMap((text) => text.split(/\s+/)).filter(Boolean);
  const respelled = (text) => [...text].map((letter) => (random.next() < 0.2 ? letter.toUpperCase()
    : /[\s_.-]/.test(letter) && random.next() < 0.4 ? random.pick([' ', '_', '.', '-']) : letter)).join('');
  return Array.from({ length: count }, () => {
    const text = random.pick(texts).slice(0, 80);
    const start = random.below(text.length);
    return random.pick([() => text, () => text.slice(0, 2 + random.below(12)), () => text.slice(start, start + 3 + random.below(8)),
      () => respelled(text), () => `${random.pick(words)} ${random.pick(words)}`, () => random.pick(words),
      () => `${random.pick(words)} of ${random.pick(words)}`])().slice(0, 120);
  });
}

test('looking objects up finds what searching the whole list finds, now and at earlier snapshots', async (t) => {
  const { root, write, application, project, graph, looked, both, capture } = fixture();
  t.after(() => application.close());
  const random = sequence(5);
  const snapshots = [application.timeline.getProject(project.id).currentSnapshotId];
  // Later indexes change, move and remove what earlier ones hold.
  write('Field Trials/Plot-1.csv', 'Site,grainYield,Nitrogen_rate\nNorth field,57,120\nSouth field,39,80\n');
  snapshots.push(capture().snapshot.id);
  fs.renameSync(path.join(root, 'notes.md'), path.join(root, 'season.md'));
  fs.rmSync(path.join(root, 'settings.json'));
  snapshots.push(capture().snapshot.id);
  write('settings.json', '{"trial":{"seedCount":15}}');
  write('model.py', 'learning_rate = 0.07\n');
  snapshots.push(capture().snapshot.id);
  assert.ok(application.timeline.objectVersions.chain(snapshots.at(-1)).size > 2, 'the last index resolves through others');

  let matched = 0;
  let resolved = 0;
  for (const snapshotId of [null, ...snapshots]) {
    const objects = graph.namedObjects(project.id, snapshotId);
    const fixed = ['grain yield', 'grainYield', 'elvin', 'kelvin', 'zmir', 'izmir', 'hidden', 'wheat', 'moisture', 'northern plots',
      'plot-1.csv', 'Field Trials/Plot-1.csv', 'row', 'site-row', 'summary', 'sheet', '2020', '57', 'north-field-grain-yield', 'caf\u00e9',
      'say "hi"', 'okafor2024', '10.1000/xyz.77', 'rate of lactate', 'lactate gas', 'seedcount gas', 'heart_index', '', '-', '%', '_', "it's"];
    for (const query of [...fixed, ...queriesFrom(objects, random, 90)]) {
      for (const options of [{ limit: 10_000, diversify: false }, { includeContainers: true }, { limit: 5, sourceType: 'csv', context: 'lactate' }]) {
        const [found, expected] = both(() => graph.search(project.id, query, { ...options, snapshotId }), snapshotId);
        assert.deepEqual(found, expected, JSON.stringify({ query, options }));
        matched += found.length;
      }
      const [found, expected] = both(() => graph.resolve(project.id, query, { snapshotId }), snapshotId);
      assert.deepEqual(found, expected, `resolving ${query}`);
      if (found.status === 'RESOLVED') resolved += 1;
    }
  }
  assert.ok(looked.up > 500 && matched > 5_000 && resolved > 20, JSON.stringify({ ...looked, matched, resolved }));
});

test('a question gets the same answer whether or not the folder\'s objects are in memory, and leaves none there', async (t) => {
  const { application, project, both, graph, looked } = fixture();
  t.after(() => application.close());
  const answered = [];
  for (const question of ['which source contains learning rate?', 'what is the seed count?', 'what is the heart rate of S3',
    'what is the lactate', 'where did soil moisture come from?', 'what is the area of bedroom?', 'what is the area of Study 104?',
    'what depends on seed-count?', 'when was okafor2024 last updated?', 'how wet were the northern plots']) {
    const [found, expected] = both(() => application.workspace.terminalRun(`ask ${question}`, ada));
    assert.deepEqual(found, expected, question);
    if (found.data.answered) answered.push(question);
    if (question === 'what is the area of Study 104?') assert.equal(found.data.answered, true);
    if (question === 'where did soil moisture come from?') assert.equal(graph.namedObjectCache.size, 0);
  }
  assert.ok(answered.length >= 5, answered.join());
  // An object named by its key is looked up too, and is the one the list holds.
  for (const { objectKey } of graph.namedObjects(project.id).filter((_, index) => index % 7 === 0)) {
    const [found, expected] = both(() => graph.objectByKey(project.id, objectKey));
    assert.deepEqual(found, expected);
    assert.ok(found);
  }
  assert.equal(graph.objectByKey(project.id, 'no such key'), null);
  assert.equal(graph.namedObjectCache.size, 0);
  const measured = ({ metadata }) => metadata.kind !== undefined;
  const [found, expected] = both(() => graph.measurementObjects(project.id).filter(measured));
  assert.deepEqual(found, expected);
  assert.ok(found.length > 10);
  assert.ok(looked.up >= 5, `${looked.up} were looked up`);
});

test('an object recorded after its snapshot was indexed is found, and one from another folder stays found', async (t) => {
  const { application, project, graph, both, write, root } = fixture();
  t.after(() => application.close());
  const other = path.join(path.dirname(root), 'Other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'ledger.csv'), 'Metric,Value\nTravel budget,120\nCatering,90\n');
  const owner = application.timeline.importProject(other, ada).project;
  const source = application.dependencies.objectsAt(owner.id).find((object) => object.valueText === '120');
  write('draft.md', 'The travel budget was 120.\n');
  application.timeline.capture(project.id, ada);
  application.dependencies.link(project.id, { documentPath: 'draft.md', sourceObjectId: source.id, sourceSnapshotId: source.snapshotId,
    spanText: 'The travel budget was 120.', anchor: { kind: 'manuscript-span', blockIndex: 0, start: 0, end: 26 } }, ada);
  for (const [query, value] of [['travel budget', '120'], ['travel', '480']]) {
    const [found, expected] = both(() => graph.search(project.id, query, { limit: 100 }));
    assert.deepEqual(found, expected);
    const linked = found.find(({ object }) => object.projectId === owner.id && object.valueText === value);
    assert.ok(linked, query);
    const [byId, listed] = both(() => graph.objectById(project.id, linked.object.id));
    assert.deepEqual(byId, listed);
    assert.equal(byId.valueText, value);
    const [byKey, listedKey] = both(() => graph.objectByKey(project.id, linked.object.objectKey));
    assert.deepEqual(byKey, listedKey);
    assert.equal(byKey.valueText, value);
    fs.writeFileSync(path.join(other, 'ledger.csv'), 'Metric,Value\nTravel budget,480\nCatering,90\n');
    application.timeline.capture(owner.id, ada);
  }

  // Rows of a large table are recorded the first time they are offered.
  const { currentSnapshotId } = application.timeline.getProject(project.id);
  const like = graph.namedObjects(project.id).find((object) => object.name === 'learning-rate');
  graph.namedObjectCache.clear();
  const late = (name, descriptor) => ({ key: `${like.objectKey}:${name}`, type: 'RESULT', path: like.path, anchor: null, label: name,
    value: '3.5', searchText: name, contentHash: like.contentHash, metadata: {}, ...descriptor });
  assert.equal(graph.search(project.id, 'turbidity').length, 0);
  application.dependencies.indexedObjects(project.id, currentSnapshotId, { keyPrefix: 'late' }, [late('turbidity', {}),
    // Named by what the search text leaves out.
    late('first', { anchor: { kind: 'table-row', rowKey: 'Cloudy Flask' } }),
    late('second', { metadata: { variable: 'Opacity' } }),
    late('third', { label: '\u212aettle' }),
    // SQLite puts the second before the first, where JavaScript's own order does not.
    late('fourth', { label: 'marker \u{1f33e}', searchText: 'marker' }), late('fifth', { label: 'marker \uf8ff', searchText: 'marker' }),
    // As an earlier version recorded prose it took for a figure; no longer offered.
    late('sixth', { label: 'Figure found', searchText: 'figure found', metadata: { componentType: 'FIGURE', identifier: 'found' } })]);
  application.dependencies.forgetObjects(currentSnapshotId);
  for (const query of ['turbidity', 'cloudy-flask', 'opacity', 'kettle']) {
    const [found, expected] = both(() => graph.search(project.id, query));
    assert.deepEqual(found, expected, query);
    assert.deepEqual(found.map(({ object }) => object.valueText), ['3.5'], query);
  }
  const [marked, listed] = both(() => graph.objectsLike(project.id, 'marker').filter((object) => object.label.startsWith('marker')));
  assert.deepEqual(marked, listed);
  assert.deepEqual(marked.map((object) => object.label), ['marker \uf8ff', 'marker \u{1f33e}']);
  const [figures, offered] = both(() => graph.search(project.id, 'figure found', { includeContainers: true, limit: 100 }));
  assert.deepEqual(figures, offered);
  assert.ok(!figures.some(({ object }) => object.label === 'Figure found'));
});

test('a PDF is found by words past the excerpt its row keeps', async (t) => {
  const { application, project, graph, both, write, looked } = fixture();
  t.after(() => application.close());
  write('Long.pdf', linesPdf([...Array.from({ length: 50 }, () => 'visited '.repeat(60)), 'Marsupials were absent.']));
  application.timeline.capture(project.id, ada);
  looked.up = 0;
  const [found, expected] = both(() => graph.search(project.id, 'marsupials', { includeContainers: true, limit: 100 }));
  assert.deepEqual(found, expected);
  assert.equal(looked.up, 1);
  assert.ok(found.some(({ object }) => !object.metadata.componentType && !JSON.stringify(object.metadata).includes('arsupial')),
    'the whole PDF is found by text its row does not hold');
});

test('a query that says too little to look up is answered from the list', () => {
  for (const query of ['', 'k2', '12', 'row 3', 'sheet', 'a b c', 'caf\u00e9'.slice(3), '0b6f7a12-1c2d-4e5f-8a9b-0c1d2e3f4a5b',
    Array.from({ length: 40 }, (_, index) => `word${index}`).join(' ')]) assert.equal(possibleMatches(query), null, query);
  assert.ok(possibleMatches('nitrogen'));
});

test('a query most of the folder could match is answered from the list, which is kept for the next one', async (t) => {
  const { root, application, project, graph, looked } = fixture();
  t.after(() => application.close());
  for (const name of fs.readdirSync(root)) if (name !== 'Field Trials') fs.rmSync(path.join(root, name), { recursive: true });
  application.timeline.capture(project.id, ada);
  looked.up = 0;
  assert.ok(graph.search(project.id, 'plot').length > 0);
  assert.equal(looked.up, 0);
  const listed = graph.namedObjects(project.id);
  assert.equal(graph.objectsLike(project.id, 'lactate'), listed);
});
