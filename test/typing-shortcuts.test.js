// What a keystroke skips, checked against reading everything: each shortcut a
// large folder's suggestions take must give the answer the long way gives.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { MemoryBudget } from '../src/cache.js';
import { hasOwnWords, ownWordKeys, typedWordKeys } from '../src/dependencies/direct-match.js';
import { fileReferenceMatch } from '../src/dependencies/file-reference.js';
import { directRecommendationMatch } from '../src/dependencies/ranking.js';
import { normalizedRowSearch } from '../src/dependencies/row-names.js';
import { TableIndex, writeTable } from '../src/dependencies/table-index.js';
import { occurrencesDown } from '../src/dependencies/table-reading.js';
import { normalizedVariable } from '../src/dependencies/tabular.js';
import { normalizedName, prefixTokenScore } from '../src/dependencies/text-similarity.js';
import { VALUE_HOLDERS } from '../src/dependencies/variable-match.js';
import { retrievalFeatures, retrievalScore } from '../src/dependencies/workspace-retrieval.js';
import { workbookSheets } from './fixtures/workbook.js';
import { removeAtExit } from './fixtures/cleanup.js';

const actor = { id: 'human:typing-shortcuts', displayName: 'Typing shortcuts', actorType: 'HUMAN_SELF' };
// The fixture has a few hundred objects; a folder counts as large past this many.
const LARGE_PAST = 10;

function sandbox() {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-typing-shortcuts-')));
  removeAtExit(directory);
  return directory;
}

function open(t, dataDir, overrides = {}) {
  const app = createApplication({ dataDir, watchProjects: false, syncConnections: false, ...overrides });
  t.after(() => app.close());
  return app;
}

// Names that repeat, share an ending, differ only in spelling, or give no term to be found by.
const SITES = ['North Bay', 'north bay', 'Bay', 'South Bay 3', 'control 7', 'Control_7', '%', 'x', '  ', 'Café Nord', 'Bayside',
  'A very long name '.repeat(12), 'North-Bay', `Bay${'.'.repeat(190)}`];
const siteOf = (row) => (row % 6 ? `${SITES[row % SITES.length]}${row % 3 ? '' : ` ${row % 40}`}` : SITES[row % SITES.length]);

/** The rows a search finds, read name by name and row by row from the stored terms. */
function searchedByReading(index, tableId, typed, limit) {
  const query = normalizedRowSearch(typed);
  const map = index.mapOf(tableId);
  if (query.length < 2 || map.termColumn == null) return [];
  const terms = index.db.prepare(`SELECT term, row_id FROM table_row_terms WHERE label_column = ? AND term >= ? AND term < ?
    ORDER BY term, row_id LIMIT 20000`).all(map.termColumn, query, `${query}\uffff`);
  const places = new Set();
  for (const term of new Set(terms.map((row) => row.term))) {
    const ids = new Set(terms.filter((row) => row.term === term).map((row) => row.row_id));
    map.rowIds.forEach((rowId, place) => { if (ids.has(rowId) && map.ordinals[place] >= map.dataStart) places.add(place); });
  }
  return index.rowsAt(map, [...places].slice(0, limit));
}

test('Searching many tables at once finds in each what searching it alone finds', (t) => {
  const index = new TableIndex(sandbox(), { budget: new MemoryBudget() });
  t.after(() => index.close());
  const add = (rows) => {
    const hash = `hash-${add.count = (add.count ?? 0) + 1}`;
    writeTable(index.db, hash, { rows, rowNumbers: rows.map((_, row) => row + 1) });
    return index.table(hash);
  };
  const sites = Array.from({ length: 300 }, (_, row) => [siteOf(row), String(row), String(row * 2)]);
  const header = ['Site', 'Visits', 'Beds'];
  const tables = [
    add([header, ...sites]),
    // Later versions of it share its stored rows: edited, reordered and with rows added on top.
    add([header, ...sites.map((cells, row) => (row === 40 ? ['Bay of Plenty', '1', '2'] : cells))]),
    add([header, ...sites.toReversed()]),
    add([header, ['Baytown', '9', '9'], ...sites.slice(100)]),
    // Rows named by another column, and rows without names.
    add([['Year', 'Site'], ...Array.from({ length: 120 }, (_, row) => [String(1900 + (row % 4)), `Bay ${row}`])]),
    add([['A', 'B'], ...Array.from({ length: 30 }, (_, row) => [String(row % 2), String(row % 3)])]),
    add([header, ...Array.from({ length: 50 }, (_, row) => [`Harbour ${row}`, '1', '2'])]),
  ];
  const targets = tables.map(({ id, shape }) => ({ id, termColumn: index.mapOf(id).termColumn, shape }));
  assert.ok(new Set(targets.map(({ termColumn }) => termColumn)).size > 1, 'the tables are named by different columns');

  let found = 0;
  for (const typed of ['ba', 'bay', 'north bay', 'control 7', 'control', 'harbour 4', 'nord', 'x', '%', '', 'zz', 'site', 'a very long']) {
    for (const limit of [1, 3, 32, 500]) {
      const together = index.searchEach(targets, typed, limit);
      targets.forEach(({ id }, position) => {
        const expected = searchedByReading(index, id, typed, limit);
        assert.deepEqual(together[position], expected, `${typed}, table ${position}, ${limit}`);
        assert.deepEqual(index.search(id, typed, limit), expected);
        found += expected.length;
      });
    }
  }
  assert.ok(found > 500, `${found} rows were compared`);

  // A data dictionary's rows are not searched, even when another table names the same row.
  const shared = ['Quay House', '0', '0'];
  const named = add([header, shared, ['Mill House', '1', '2']]);
  const dictionary = add([['Variable', 'Description', 'Units'], shared]);
  assert.equal(index.mapOf(dictionary.id).termColumn, null);
  const termColumn = index.mapOf(named.id).termColumn;
  assert.deepEqual(index.searchEach([{ id: named.id, termColumn }, { id: dictionary.id, termColumn }], 'quay').map((rows) => rows.length), [1, 0]);
});

test('A search left partway keeps no hold on the table index', (t) => {
  const index = new TableIndex(sandbox(), { budget: new MemoryBudget() });
  t.after(() => index.close());
  const rows = Array.from({ length: 50 }, (_, row) => [`Bay ${row}`, String(row)]);
  writeTable(index.db, 'first', { rows, rowNumbers: rows.map((_, row) => row + 1) });

  assert.equal(index.search(index.table('first').id, 'bay', 1).length, 1);
  // A checkpoint is refused while any statement is still being read.
  assert.equal(index.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0);
  writeTable(index.db, 'second', { rows: [...rows, ['Bay 99', '1']], rowNumbers: [...rows, 0].map((_, row) => row + 1) });
  assert.equal(index.search(index.table('second').id, 'bay 99').length, 1);
});

function writeFolder(root) {
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  };
  // More cells than are read with a file, so the later rows, the only ones with a note, come from the table index.
  write('data/visits.csv', `sample,beds,hours,nurses,doctors,note\n${Array.from({ length: 1_100 }, (_, row) =>
    `V-${1_000 + (row % 950)},${row % 50},${row * 3},${row % 9},${row % 4},${row > 900 ? `late ${row}` : ''}`).join('\n')}\n`);
  // The same with rows that are its variables: line items named in words, some more than once.
  write('data/wards.csv', `ward,beds,visits,nurses,doctors,note\n${Array.from({ length: 1_400 }, (_, row) =>
    `${siteOf(row).trim() ? siteOf(row) : `Ward ${row}`},${row % 50},${row * 3},${row % 9},${row % 4},${row > 900 ? `late ${row}` : ''}`).join('\n')}\n`);
  write('data/plots.csv', `plot,yield_kg,moisture,empty\n${Array.from({ length: 30 }, (_, row) =>
    `P-${row + 1},${(5 + row / 10).toFixed(1)},${(18 + row / 4).toFixed(2)},`).join('\n')}\n`);
  write('data/dictionary.csv', 'Variable,Description,Units\nyield_kg,Grain yield per plot,kg\nmoisture,Soil moisture at sowing,percent\n'
    + 'unmeasured,Never recorded in any table,kg\n');
  write('results/summary.csv', 'Metric,Value\nMean yield,6.4\nSoil moisture,21.5\nPlots harvested,30\n');
  write('data/survey.xlsx', workbookSheets({
    Answers: { 1: ['Person', 'moisture', 'Mood'], 2: ['Ada', '4', 'good'], 3: ['Ben', '5', 'fair'] },
    Codebook: { 1: ['Variable', 'Description'], 2: ['Mood', 'How the person felt'], 3: ['moisture', 'As reported'] },
  }));
  write('notes.md', '# Trial\n\nThe moisture rose in every plot after the spring rain.\n\nMean yield was 6.4 in the north bay.\n');
  fs.copyFileSync(new URL('./fixtures/drawings/cedar-lane-residence-realistic.dxf', import.meta.url), path.join(root, 'data', 'house.dxf'));
}

function library(t, name, overrides) {
  const temporary = sandbox();
  const root = path.join(temporary, 'trial');
  writeFolder(root);
  const app = open(t, path.join(temporary, name), overrides);
  const { project } = app.timeline.importProject(root, actor, { watch: false });
  return { app, project, root };
}

/** Whether a source's whole list of values holds one from another object. */
function narrowsByListing(app, projectId, source) {
  const focus = { id: 'focus', anchor: { blockIndex: 0, start: 0, end: 0 }, source };
  const listed = app.dependencies.valuesFromLinkedProjectObject(projectId, { text: '' }, 0, focus);
  return Boolean(listed?.completions?.some((item) => item.dependencyCandidate.id !== source.id));
}

// Objects of a kind are asked a few times each, wherever in their file they are.
const holdersOf = (app, projectId) => {
  const seen = new Map();
  return app.dependencies.objectsAt(projectId).filter((object) => {
    if (!VALUE_HOLDERS.has(object.objectType)) return false;
    const kind = `${object.path}|${object.metadata.sheet ?? ''}|${object.objectType}`;
    seen.set(kind, (seen.get(kind) ?? 0) + 1);
    return object.objectType === 'VARIABLE' || seen.get(kind) <= 6;
  });
};

for (const [size, overrides] of [['small', {}], ['large', { searchIndexObjects: LARGE_PAST }]]) {
  test(`Whether a source in a ${size} folder has values below it is what listing them says`, (t) => {
    const { app, project } = library(t, 'history', overrides);
    assert.equal(Boolean(app.dependencies.searchIndexFor(project.id)), size === 'large');

    const answers = holdersOf(app, project.id).map((source) => {
      const narrows = app.dependencies.narrowsTo(project.id, source);
      assert.equal(narrows, narrowsByListing(app, project.id, source), `${source.objectType} ${source.label} in ${source.path}`);
      return `${source.objectType} ${narrows}`;
    });

    for (const answer of ['VARIABLE true', 'VARIABLE false', 'DATASET_ROW true', 'DRAWING true']) {
      assert.ok(answers.includes(answer), `${answer} is among the answers`);
    }
  });
}

test('A value the sentence already states is not one still to come', (t) => {
  for (const overrides of [{}, { searchIndexObjects: LARGE_PAST }]) {
    const { app, project, root } = library(t, 'history', overrides);
    fs.writeFileSync(path.join(root, 'data', 'consent.csv'), 'person,consented\nAda,yes\n');
    app.timeline.capture(project.id, actor);
    const objects = app.dependencies.objectsAt(project.id).filter((object) => object.path === 'data/consent.csv');
    const column = objects.find((object) => object.label === 'consented' && object.objectType === 'VARIABLE');
    const value = objects.find((object) => object.valueText === 'yes');
    const text = 'yes consented';
    const focus = { id: 'focus', anchor: { blockIndex: 0, start: 4, end: text.length }, source: column };
    const probe = (input) => Boolean(app.dependencies.valuesFromLinkedProjectObject(project.id, input, input.text.length, focus, { probe: true }));

    assert.equal(probe({ text: '' }), true);
    assert.equal(probe({ text, cursor: text.length,
      pendingDependencies: [{ sourceObjectId: value.id, sourceSnapshotId: value.snapshotId, start: 0, end: 3 }] }), false);
  }
});

test('Asking whether a column has values records the rows that listing them records', (t) => {
  const recorded = ({ app, project }, ask) => {
    const column = app.dependencies.objectsAt(project.id).find((object) => object.path === 'data/visits.csv' && object.label === 'note');
    ask(app, project.id, column);
    return app.timeline.db.prepare('SELECT object_key FROM table_objects ORDER BY object_key').all()
      .map((row) => row.object_key.replace(/^[0-9a-f-]{36}/, ''));
  };
  const overrides = { searchIndexObjects: LARGE_PAST };

  const asked = recorded(library(t, 'asked', overrides), (app, projectId, column) => app.dependencies.narrowsTo(projectId, column));
  const listed = recorded(library(t, 'listed', overrides), narrowsByListing);

  assert.ok(asked.length, 'the column goes on past the rows read with its file');
  assert.deepEqual(asked, listed);
});

test('A dictionary saved later is known as one, and its descriptions are not listed as values', (t) => {
  for (const overrides of [{}, { searchIndexObjects: LARGE_PAST }]) {
    const { app, project, root } = library(t, 'history', overrides);
    const dictionaries = () => {
      const { currentSnapshotId } = app.timeline.getProject(project.id);
      const held = app.dependencies.searchIndexFor(project.id, currentSnapshotId)
        ?? app.dependencies.workspaceRetrievalObjects(project.id, currentSnapshotId);
      return [...app.dependencies.dictionaryTablesOf(held)].map((table) => table.split('\u0000')[0]).sort();
    };
    const before = dictionaries();
    assert.ok(before.includes('data/dictionary.csv') && !before.includes('data/codebook.csv'), before.join());

    fs.writeFileSync(path.join(root, 'data', 'codebook.csv'), 'Variable,Description,Units\nmoisture,Water held by the soil,percent\n');
    fs.rmSync(path.join(root, 'data', 'dictionary.csv'));
    app.timeline.capture(project.id, actor);

    const after = dictionaries();
    assert.ok(after.includes('data/codebook.csv') && !after.includes('data/dictionary.csv'), after.join());
    const moisture = app.dependencies.objectsAt(project.id).find((object) => object.path === 'data/plots.csv' && object.label === 'moisture');
    const focus = { id: 'focus', anchor: { blockIndex: 0, start: 0, end: 0 }, source: moisture };
    const { completions } = app.dependencies.valuesFromLinkedProjectObject(project.id, { text: '' }, 0, focus);
    assert.ok(completions.length > 1);
    assert.deepEqual(completions.filter((item) => item.dependencyCandidate.path === 'data/codebook.csv'), []);
  }
});

test('A table row asked for some columns, or read in order, is the row read alone', (t) => {
  const { app, project } = library(t, 'history');
  const { dependencies } = app;
  const tables = dependencies.snapshotTables(project.id, project.currentSnapshotId);
  assert.deepEqual(tables.map(({ meta }) => meta.shape.rowDescribesVariable).sort(), [false, true]);
  const names = new Map();
  let repeated = 0;
  for (const table of tables) {
    const { id, shape } = table.meta;
    const occurrenceOf = occurrencesDown();
    for (const row of dependencies.tables.rows(id, shape.dataStart, shape.dataStart + 1_000)) {
      const label = String(row.cells[shape.labelColumn] ?? '').trim();
      const occurrence = occurrenceOf(label);
      const whole = dependencies.indexedRowObjects(table, row);
      if (occurrence > 1) repeated += 1;
      assert.equal(occurrence, dependencies.rowOccurrence(table, row, label), `${label} at ${row.ordinal}`);
      assert.deepEqual(dependencies.indexedRowObjects(table, row, { occurrence, names }), whole);
      for (const columns of [new Set(), new Set([1]), new Set([2, 5])]) {
        assert.deepEqual(dependencies.indexedRowObjects(table, row, { columns, names }),
          whole.filter((object) => object.type === 'DATASET_ROW' || columns.has(object.anchor.columnIndex)));
      }
    }
  }
  assert.ok(repeated > 100, `${repeated} rows repeat a name`);
});

test('The values down a column are those of its rows read whole', (t) => {
  const { app, project } = library(t, 'history');
  const { dependencies } = app;
  let listed = 0;
  for (const table of dependencies.snapshotTables(project.id, project.currentSnapshotId)) {
    const { id, shape } = table.meta;
    const rows = dependencies.tables.rows(id, shape.dataStart, shape.dataStart + 1_000);
    for (const variableKey of ['beds', 'note', 'southbay3', 'nosuchcolumn']) {
      const ofColumn = (object) => normalizedVariable(object.metadata.variable ?? object.metadata.column) === variableKey;
      const source = { snapshotId: `${project.currentSnapshotId}` };
      const down = dependencies.columnValuesDown(table, source, variableKey, ofColumn);
      const expected = rows.flatMap((row) => dependencies.indexedRowObjects(table, row).filter(ofColumn)).slice(0, 100);
      assert.deepEqual(down, expected, variableKey);
      listed += down.length;
    }
  }
  assert.ok(listed > 200, `${listed} values were listed`);
});

test('A large folder reads the objects sharing typed words best first, as scoring every object orders them', (t) => {
  const { app, project } = library(t, 'history', { searchIndexObjects: LARGE_PAST });
  const { dependencies } = app;
  const index = dependencies.searchIndexFor(project.id);
  const positionOf = (object) => index.positionOf(app.timeline.objectVersions.versionRowidAt(index.snapshotId, object.id));
  const objects = dependencies.workspaceRetrievalObjects(project.id)
    .map((object) => ({ object, position: positionOf(object), features: retrievalFeatures(object) }))
    .sort((left, right) => left.position - right.position);
  const types = new Set();
  for (const text of ['The mean yield of the plots', 'We found the moisture and the yield', 'The north bay control', 'Beds in the bay ward and visits']) {
    for (const [resultIntent, methodIntent] of [[true, false], [false, true]]) {
      const typedWords = typedWordKeys(text);
      const clauseWords = typedWords.slice(1);
      const lastWord = typedWords.at(-1);
      const read = [];
      dependencies.indexedWorkspaceMatches(index, { typedWords, clauseWords, lastWord, resultIntent, methodIntent,
        sampleSizeIntent: false, minimumScore: 0.5 }, (object, shared, endsOnMatch, features) => {
        read.push([object.id, shared, endsOnMatch, features]);
        types.add(object.objectType);
        return null;
      });

      const expected = objects.flatMap(({ object, features }) => {
        const holds = (word) => object.retrievalTokens.includes(word);
        const shared = typedWords.filter(holds).length;
        const score = retrievalScore({ coverage: shared / typedWords.length, endsOnMatch: holds(lastWord),
          intended: (resultIntent && features.resultType) || (methodIntent && features.methodType),
          dictionary: Boolean(object.metadata.dictionary), rowCount: object.metadata.metric === 'row-count', identifier: features.identifier });
        return clauseWords.some(holds) && score >= 0.5 ? [{ object, score, seen: [object.id, shared, holds(lastWord), features] }] : [];
      }).sort((left, right) => right.score - left.score
        || Number(right.object.objectType === 'RESULT') - Number(left.object.objectType === 'RESULT')
        || Number(right.object.objectType === 'VARIABLE') - Number(left.object.objectType === 'VARIABLE')
        || right.seen[3].priority - left.seen[3].priority);
      assert.ok(expected.length > 3, `${expected.length} objects for ${text}`);
      assert.deepEqual(read, expected.map(({ seen }) => seen), text);
    }
  }
  assert.ok(types.size > 2, [...types].join());
});

// Names, values and typed text of every spelling the comparisons treat differently.
const PIECES = ['yield', 'Yield_kg', 'yield-kg', 'YIELD  KG', 'v2.1', 'v2 1', 'İzmir', 'i̇zmir', 'studies', 'study', 'studied', 'raising', 'raised',
  'Café', '12.5%', '-12.5%', 'plots', 'plot.csv', 'North-Bay', 'last wee…', 'not', 'the', 'fly', 'flies', '10.1/ab', 'a', ''];
/** The same texts every run: a small generator started from one number. */
function texts(count, seed = 7) {
  let state = seed;
  const next = (below) => { state = (state * 48_271) % 2_147_483_647; return state % below; };
  return Array.from({ length: count }, () => Array.from({ length: 1 + next(3) }, () => PIECES[next(PIECES.length)])
    .join([' ', '_', '  ', ' · '][next(4)]));
}

/** directRecommendationMatch with nothing passed over by its length. */
function matchedInFull(candidate, input) {
  const normalized = (value) => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const spelled = (value) => (/\p{L}/u.test(value) ? value.replace(/_/g, ' ')
    .replace(/(?<=[\p{L}\p{N}])[.-](?=\p{L})|(?<=\p{L})\.(?=\p{N})/gu, ' ').replace(/\s+/g, ' ').trim() : '');
  const query = normalized(input);
  if (!query) return null;
  const filename = path.posix.basename(normalized(candidate.path));
  const stem = filename.slice(0, filename.length - path.posix.extname(filename).length);
  const part = candidate.objectType !== 'DATASET';
  const own = (name) => (part && stem ? [`${filename} · `, `${stem} · `] : [])
    .reduce((value, prefix) => (value.startsWith(prefix) ? value.slice(prefix.length) : value), name);
  const names = [...(part ? [] : [normalized(candidate.path), filename, stem]), candidate.label].map(normalized).map(own).filter(Boolean);
  const spellings = spelled(query) ? names.map(spelled) : [];
  if (names.includes(query) || spellings.includes(spelled(query))) return 'Exact name match';
  if ([candidate.id, candidate.metadata.variable, candidate.anchor.key].map(normalized).includes(query)) return 'Exact identifier match';
  if (normalized(candidate.valueText) === query) return 'Exact value match';
  return query.length >= 2 && (names.some((name) => name.startsWith(query))
    || (spelled(query).length >= 2 && spellings.some((name) => name.startsWith(spelled(query))))) ? 'Name starts with your query' : null;
}

test('A name, identifier or value too short for the typed text is passed over only when it cannot match', () => {
  const words = texts(140);
  const found = new Map();
  words.forEach((label, at) => {
    const candidate = { id: words[(at + 1) % 140], path: `data/${words[(at + 2) % 140].replaceAll('/', '')}.csv`, label,
      objectType: at % 2 ? 'DATASET' : 'VARIABLE', valueText: words[(at + 3) % 140], metadata: { variable: words[(at + 4) % 140] },
      anchor: { key: words[(at + 5) % 140] } };
    for (const query of [...words, `${label} rose`, label.slice(0, 4), candidate.valueText, `${candidate.path} · ${label}`]) {
      const { reason } = directRecommendationMatch(candidate, query);
      assert.equal(reason, matchedInFull(candidate, query), JSON.stringify([candidate, query]));
      found.set(reason, (found.get(reason) ?? 0) + 1);
    }
  });
  assert.equal(found.size, 5, JSON.stringify([...found]));
});

test('An object has the typed words exactly when they are among its own words', () => {
  const objects = texts(120).map((label, at) => ({ label, objectType: at % 3 ? 'VARIABLE' : 'DATASET', anchor: null,
    valueText: PIECES[at % PIECES.length], metadata: { description: PIECES[(at * 3) % PIECES.length], samples: [PIECES[(at * 5) % PIECES.length]] } }));
  const answers = { true: 0, false: 0 };
  for (const object of objects) {
    for (const typed of texts(60, 11)) {
      const keys = typedWordKeys(typed);
      const own = ownWordKeys(object, 'offered flies');
      const expected = keys.every((key) => own.includes(key));
      assert.equal(hasOwnWords(object, 'offered flies', keys), expected, JSON.stringify([object, typed]));
      if (keys.length) answers[expected] += 1;
    }
  }
  assert.ok(answers.true > 100 && answers.false > 100, JSON.stringify(answers));
});

test('A file named once is named the same every time it is asked about', () => {
  const metadata = [{}, { title: 'Soil moisture report' }, { sheet: 'North Bay' }, { title: 'untitled' }];
  let matched = 0;
  for (const [at, name] of ['yield_kg plots.csv', 'North-Bay moisture.xlsx', 'report.pdf', 'plot plan.dxf', 'deploy.sh'].entries()) {
    for (const extra of metadata) {
      const file = () => ({ objectType: ['DATASET', 'TABLE', 'DOCUMENT', 'DRAWING', 'DOCUMENT'][at], path: `data/${name}`, label: name,
        metadata: { ...extra } });
      const kept = Object.freeze(file());
      for (const typed of ['yield kg', 'yield kg plo', 'north bay', 'soil moisture', 'soil moisture rep', 'plot plan', 'deploy', 'north bay moi', 'report', 'zz top']) {
        const expected = fileReferenceMatch(file(), typed);
        assert.deepEqual(fileReferenceMatch(kept, typed), expected);
        assert.deepEqual(fileReferenceMatch(kept, typed), expected);
        if (expected) matched += 1;
      }
    }
  }
  assert.ok(matched > 10, `${matched} files were named`);
  // Any of a file's names finds it, and it is offered as that name; a sheet's always says its file too.
  const label = (metadata, typed) => fileReferenceMatch({ objectType: 'DOCUMENT', path: 'data/site_visits.docx', label: 'site_visits.docx', metadata }, typed)?.label;
  assert.equal(label({ title: 'Soil moisture report' }, 'soil moisture'), 'Soil moisture report');
  assert.equal(label({ title: 'Soil moisture report' }, 'site visits'), 'site visits');
  assert.equal(label({ sheet: 'North Bay' }, 'north bay'), 'site visits · North Bay');
});

test('A word typed is scored against each word of a name as spelling every one out scores it', () => {
  const scored = (query, candidate) => {
    const expected = normalizedName(query);
    if (expected.length < 2) return 0;
    const names = (candidate.match(/[A-Za-z][A-Za-z0-9'’-]*/g) ?? []).map(normalizedName);
    if (names.includes(expected)) return 1;
    if (names.some((name) => name.startsWith(expected))) return 0.92;
    return names.some((name) => name.length >= 3 && expected.startsWith(name)) ? 0.82 : 0;
  };
  for (const query of [...texts(80, 3), 'yie', 'Yiel', 'plotsize', 'caf']) {
    for (const candidate of texts(80, 5)) assert.equal(prefixTokenScore(query, candidate), scored(query, candidate), `${query} | ${candidate}`);
  }
});

test('Objects holding every word are found in the shortest list of places', (t) => {
  const { app, project } = library(t, 'history');
  const { dependencies } = app;
  const objects = dependencies.workspaceRetrievalObjects(project.id);
  for (const keys of [['moistur'], ['moistur', 'yield'], ['yield', 'mean', 'plot'], ['bay', 'north'], ['bay', 'control', 'north'], ['late', 'bay'], ['nowhere', 'bay'], []]) {
    const expected = keys.length ? objects.filter((object) => keys.every((key) => object.retrievalTokens.includes(key))) : [];
    assert.deepEqual(dependencies.cellsHolding(project.id, keys).map((object) => object.id), expected.map((object) => object.id), keys.join());
  }
});

test('Text cells the typed words spell are the same in a large folder as in a small one', (t) => {
  const cells = (overrides) => {
    const { app, project, root } = library(t, 'history', overrides);
    fs.writeFileSync(path.join(root, 'data', 'ledger.csv'), `Ref,Account,Status\n${Array.from({ length: 60 }, (_, row) =>
      `${2200 + row},${['Income tax payable', 'Income tax recoverable', 'Tax on income', 'Rent payable'][row % 4]},${row % 7 ? 'Paid' : 'Overdue'}`).join('\n')}\n`);
    app.timeline.capture(project.id, actor);
    return ['We paid the income tax pay', 'The income tax', 'It is overdue', 'The rent payable', 'income', 'The tax on income'].map((text) =>
      (app.dependencies.typedTextCells(project.id, { text }, text.length)?.candidates ?? []).map((item) => [item.path, item.valueText, item.label]));
  };

  const small = cells({});

  assert.ok(small.flat().length > 3, JSON.stringify(small));
  assert.deepEqual(cells({ searchIndexObjects: LARGE_PAST }), small);
});
