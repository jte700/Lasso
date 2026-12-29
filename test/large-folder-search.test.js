// Searching a folder skips work for the objects that cannot match and for the
// candidates that will not be offered. These compare each short way with the
// plain one it stands for.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { directMatcher, directRecommendationMatch } from '../src/dependencies/ranking.js';
import { isWholeFile } from '../src/dependencies/file-reference.js';
import { removeAtExit } from './fixtures/cleanup.js';

const ada = { id: 'human:ada', displayName: 'Ada Okafor', actorType: 'HUMAN_SELF' };

/** The same choices every run. */
function sequence(seed) {
  let state = seed;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  return { next, pick: (list) => list[Math.floor(next() * list.length)] };
}

const normalized = (value) => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const spelled = (value) => (/\p{L}/u.test(value) ? value.replace(/_/g, ' ')
  .replace(/(?<=[\p{L}\p{N}])[.-](?=\p{L})|(?<=\p{L})\.(?=\p{N})/gu, ' ')
  .replace(/\s+/g, ' ').trim() : '');

/** A direct match worked out in full for every candidate: the rule itself, with nothing ruled out early. */
function plainMatch(candidate, input) {
  const none = { score: 0, direct: false, reason: null };
  const query = normalized(input);
  if (!query) return none;
  const source = candidate.object ?? candidate;
  const candidatePath = normalized(candidate.path ?? source.path);
  const filename = path.posix.basename(candidatePath);
  const stem = filename.slice(0, filename.length - path.posix.extname(filename).length);
  const partOfFile = ['PDF_EXCERPT', 'TEXT_EXCERPT'].includes(source.metadata?.componentType)
    || (Boolean(source.objectType) && !isWholeFile(source));
  const fileLabels = partOfFile && stem ? [`${filename} · `, `${stem} · `] : [];
  const ownName = (name) => fileLabels.reduce((value, prefix) => (value.startsWith(prefix) ? value.slice(prefix.length) : value), name);
  const names = [...(partOfFile ? [] : [candidatePath, filename, stem]), candidate.label, candidate.name, source.label]
    .map(normalized).map(ownName).filter(Boolean);
  const spelledQuery = spelled(query);
  const spelledNames = spelledQuery ? names.map(spelled) : [];
  const exact = (reason) => ({ score: 1, direct: true, exact: true, reason });
  if (names.includes(query) || spelledNames.includes(spelledQuery)) return exact('Exact name match');
  const metadata = source.metadata ?? {};
  const anchor = source.anchor ?? {};
  if ([source.id, source.objectKey, metadata.variable, metadata.column, metadata.symbol, metadata.identifier,
    metadata.citationKey, metadata.doi, metadata.pmid, anchor.identifier, anchor.key, anchor.path]
    .map(normalized).filter(Boolean).includes(query)) return exact('Exact identifier match');
  if (source.valueText != null && normalized(source.valueText) === query) return exact('Exact value match');
  if (query.length >= 2 && (names.some((name) => name.startsWith(query))
    || (spelledQuery.length >= 2 && spelledNames.some((name) => name.startsWith(spelledQuery))))) {
    return { score: 0.9, direct: true, reason: 'Name starts with your query' };
  }
  return none;
}

test('ruling a candidate out early never changes how it directly matches', () => {
  const random = sequence(7);
  // Letters whose lower case is another length or another alphabet, spaces of
  // several kinds, and every character spelling treats as a separator.
  const letters = ['a', 'A', 'b', 'B', 'k', '\u212a', 'i', '\u0130', '\u00df', '\u03a3', '1', '0', '+', '/',
    ' ', '  ', '\t', '\u00a0', '_', '.', '-', '\u00b7', ' \u00b7 '];
  const word = (most) => Array.from({ length: Math.floor(random.next() * most) }, () => random.pick(letters)).join('');
  const respell = (text) => [...text].map((letter) => (random.next() < 0.3 ? letter.toUpperCase()
    : /[\s_.-]/.test(letter) && random.next() < 0.5 ? random.pick([' ', '_', '.', '-', '\t']) : letter)).join('');
  const fields = ['label', 'name', 'sourceLabel', 'id', 'objectKey', 'valueText'];
  const metadataFields = ['variable', 'column', 'symbol', 'identifier', 'citationKey', 'doi', 'pmid'];
  const anchorFields = ['identifier', 'key', 'path'];
  const reasons = new Map();
  for (let round = 0; round < 60_000; round += 1) {
    const query = word(6);
    const value = () => {
      const roll = random.next();
      if (roll < 0.25) return undefined;
      if (roll < 0.3) return random.pick([null, 0, 1, 10, -1, ['a', 'b'], true]);
      if (roll < 0.6) return random.pick(['', ' ', '_', '\u00a0', 'log a \u00b7 ', 'log a.csv \u00b7 '])
        + respell(query) + (random.next() < 0.5 ? word(3) : '');
      return word(8);
    };
    const given = Object.fromEntries(fields.map((field) => [field, value()]));
    const source = {
      id: given.id, objectKey: given.objectKey, valueText: given.valueText, label: given.sourceLabel,
      path: random.pick(['data/Log A.csv', 'b.csv', '', `data/${respell(query)}${word(3)}.csv`, `${word(3)}/${respell(query)}`]),
      objectType: random.pick(['RESULT', 'VARIABLE', 'DATASET', 'DOCUMENT', undefined]),
      metadata: random.next() < 0.2 ? undefined : { [random.pick(metadataFields)]: value(),
        componentType: random.pick([undefined, undefined, 'TEXT_EXCERPT']) },
      anchor: random.next() < 0.3 ? null : { [random.pick(anchorFields)]: value() },
    };
    const candidate = random.pick([source, { object: source, path: '', label: given.label, name: given.name },
      { object: source, label: given.label, name: given.name }]);
    const expected = plainMatch(candidate, query);
    assert.deepEqual(directMatcher(query)(candidate), expected, JSON.stringify({ query, candidate }));
    assert.deepEqual(directRecommendationMatch(candidate, query), expected);
    reasons.set(expected.reason, (reasons.get(expected.reason) ?? 0) + 1);
  }
  for (const reason of [null, 'Exact name match', 'Exact identifier match', 'Exact value match', 'Name starts with your query']) {
    assert.ok(reasons.get(reason) > 200, `${reason} was tried ${reasons.get(reason) ?? 0} times`);
  }
});

/** A folder of small tables; `searchIndexObjects` of 0 reads it as a large one. */
function folder(searchIndexObjects) {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-large-folder-search-'));
  removeAtExit(sandbox);
  const root = path.join(sandbox, 'Workspace');
  fs.mkdirSync(path.join(root, 'Trials'), { recursive: true });
  for (let file = 0; file < 5; file += 1) {
    fs.writeFileSync(path.join(root, `Trials/Plot-${file}.CSV`), `Measure,Value,Lactate median\n${Array.from({ length: 12 },
      (_, row) => `${['Nitrogen', 'grain_yield', 'Lactate', 'Nitrogen rate'][row % 4]} ${row},${row * 10 + file},${file}`).join('\n')}\n`);
  }
  fs.writeFileSync(path.join(root, 'notes.md'), '# Notes\n\nThe nitrogen rate raised grain yield.\n\nLactate stayed low.\n');
  const application = createApplication({ dataDir: path.join(sandbox, 'history'), watchProjects: false, searchIndexObjects });
  const { project } = application.timeline.importProject(root, ada);
  application.dependencies.ensureIndex(project.id);
  return { root, application, project, graph: application.terminal.graph };
}

for (const [size, searchIndexObjects] of [['small', undefined], ['large', 0]]) {
  test(`ranking passes over objects a ${size} folder does not hold as if they were never given`, async (t) => {
    const { application, project, graph } = folder(searchIndexObjects);
    t.after(() => application.close());
    const { ranking } = application.dependencies;
    ranking.now = () => Date.UTC(2026, 8, 12);
    const objects = graph.namedObjects(project.id);
    const random = sequence(11);
    let offered = 0;
    let passedOver = 0;
    for (let round = 0; round < 400; round += 1) {
      const files = random.pick([1, 2, 5]);
      const candidates = Array.from({ length: Math.floor(random.next() * 40) }, () => {
        const object = random.pick(objects.filter((each) => files === 5 || each.path.startsWith(`Trials/Plot-${files - 1}`)));
        const gone = random.next() < 0.4;
        const source = !gone ? object : random.next() < 0.5 ? { ...object, id: `gone-${round}` }
          // An object the folder holds, at a file it is not in.
          : { ...object, path: random.pick(['Trials/Plot-3.CSV', 'Trials/Plot-4.CSV']) };
        const held = source.id === object.id && source.path === object.path;
        return { held, candidate: { object: source, path: source.path, id: source.id, label: source.name,
          score: random.pick([0.2, 0.5, 0.55, 0.9, 1]), matchTier: random.pick([undefined, 0, 1, 3]), reasons: ['Relevant content'] } };
      });
      const options = { query: random.pick(['nitrogen', 'lactate 2', '']), limit: random.pick([1, 3, 8, 100]),
        diversify: random.pick([true, false]), maxPerFile: random.pick([1, 2, 4]) };
      const actual = ranking.rank(project.id, candidates.map((each) => each.candidate), options);
      const expected = ranking.rank(project.id, candidates.filter((each) => each.held).map((each) => each.candidate), options);
      assert.deepEqual(actual, expected);
      offered += actual.length;
      passedOver += candidates.length - candidates.filter((each) => each.held).length;
    }
    assert.ok(offered > 1_000 && passedOver > 1_000);
  });
}

test('a large folder asks its index only about the objects it offers', async (t) => {
  const { application, project, graph } = folder(0);
  t.after(() => application.close());
  const versions = application.timeline.objectVersions;
  const pathAt = versions.pathAt.bind(versions);
  let asked = 0;
  versions.pathAt = (...given) => { asked += 1; return pathAt(...given); };
  const found = graph.search(project.id, 'nitrogen', { limit: 3 });
  assert.equal(found.length, 3);
  assert.ok(asked > 0 && asked <= 4, `asked about ${asked}`);
});

test('a file is found by its name however the name is cased, and only by all of it', async (t) => {
  const { application, project, graph } = folder();
  t.after(() => application.close());
  const inFile = graph.namedObjects(project.id).filter((object) => object.path === 'Trials/Plot-2.CSV' && object.name);
  for (const query of ['Plot-2.CSV', 'plot-2.csv', 'TRIALS/PLOT-2.CSV', ' trials/plot-2.csv ']) {
    const found = graph.search(project.id, query, { limit: 1_000 });
    assert.ok(found.length > 10 && found.every((match) => match.matchKind === 'source' && match.path === 'Trials/Plot-2.CSV'), query);
    assert.ok(found.length <= inFile.length);
  }
  assert.ok(graph.search(project.id, 'lot-2.csv').every((match) => match.matchKind !== 'source'));
});

test('a question skips the closest names only where it does not show them', async (t) => {
  const { application, project, graph } = folder();
  t.after(() => application.close());
  const near = graph.resolve(project.id, 'median lactate');
  assert.equal(near.status, 'NOT_FOUND');
  assert.ok(near.candidates.length > 0, 'commands that list the closest names still have them');
  assert.deepEqual(graph.resolve(project.id, 'median lactate', { near: false }), { ...near, candidates: [] });
  // Every other answer is the same either way.
  for (const name of ['nitrogen-0', 'nitrogen', 'lactate-median', 'grain', '']) {
    assert.deepEqual(graph.resolve(project.id, name, { near: false }), graph.resolve(project.id, name));
  }
});
