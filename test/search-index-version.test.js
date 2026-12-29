// A save carries most of a folder's search index forward, so how an object is
// read into it can change only together with SEARCH_INDEX_VERSION. This test
// fails when the reading of these fixed objects changes and the version does not.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mapObjectRow } from '../src/dependencies/object-descriptors.js';
import { FLAG, SEARCH_INDEX_VERSION, SearchIndexBuilder, TYPE_NAMES } from '../src/dependencies/search-index.js';
import { runSync } from '../src/history/work.js';

// The version, and what the objects below read as in it. Change both together.
const READ_AS = { version: 2, digest: 'bd8552349ce514df' };

const row = (type, path, label, value, search, metadata = {}, anchor = null) => ({ object_type: type, path, label,
  value_text: value, search_text: search, metadata_json: JSON.stringify(metadata), anchor_json: anchor && JSON.stringify(anchor) });
const cell = (column, value) => row('DATASET_VALUE', 'trial/plots.csv', `North Ridge · ${column}`, value,
  `north ridge · ${column} ${value} trial/plots.csv north ridge 1 ${column} column plots`,
  { row: 'North Ridge', rowIndex: 1, variable: column, column, section: 'Spring', dataset: 'plots' },
  { kind: 'table-cell', rowKey: 'North Ridge', rowIndex: 1, column });

const ROWS = [
  cell('yield_kg', '2.1'),
  cell('soilDepthCm', '1,250'),
  cell('Total cost (CAD)', '$8,000.50'),
  row('DATASET_ROW', 'trial/plots.csv', 'North Ridge', null, 'north ridge trial/plots.csv 1 site yield_kg row plots',
    { row: 'North Ridge', rowIndex: 1, variable: null, columns: ['site', 'yield_kg'] }, { kind: 'table-row', rowKey: 'North Ridge' }),
  row('DATASET_ROW', 'invoices.csv', 'LC-26-008', null, 'lc-26-008 invoices.csv paid',
    { row: 'LC-26-008', rowIndex: 2, variable: null }, { kind: 'table-row', rowKey: 'LC-26-008' }),
  row('VARIABLE', 'trial/plots.csv', 'yield_kg', 'yield kg; inferred numeric variable', 'yield_kg yield kg numeric 2.1',
    { variable: 'yield_kg', column: 'yield_kg', dictionary: false, dataType: 'numeric' }, { kind: 'table-column', column: 'yield_kg' }),
  row('VARIABLE', 'dictionary.csv', 'hba1c', 'Glycated haemoglobin, %', 'hba1c glycated haemoglobin dictionary.csv',
    { variable: 'hba1c', column: 'hba1c', dictionary: true }),
  row('VARIABLE', 'trial/plots.csv', 'sample_id', 'sample id; inferred categorical variable', 'sample_id sample id categorical',
    { variable: 'sample_id', column: 'sample_id', dictionary: false, dataType: 'categorical' }, { kind: 'table-column', column: 'sample_id' }),
  row('RESULT', 'trial/plots.csv', 'plots · included rows', 'n = 1', 'plots · included rows n = 1', { metric: 'row-count', rows: 1 }),
  row('RESULT', 'results.md', 'Mean yield', '−4.2 ± 0.3 kg/ha', 'mean yield −4.2 ± 0.3 kg/ha results.md', { variable: 'mean yield' }),
  row('DATASET', 'trial/plots.csv', 'plots', null, 'plots trial/plots.csv csv', { format: 'CSV' }),
  row('DOCUMENT', 'Field notes.md', 'Field notes', 'Field notes', 'field notes markdown', { format: 'MARKDOWN', heading: 'Field notes' }),
  row('DOCUMENT', 'Field notes.md', 'The Québec plots weren’t sown until May.', 'The Québec plots weren’t sown until May.',
    'the québec plots weren’t sown until may.', { format: 'MARKDOWN', componentType: 'TEXT_EXCERPT', excerptType: 'sentence' },
    { kind: 'text-excerpt', start: 15, end: 55 }),
  row('PAPER', 'papers/frost.pdf', 'Frost damage in valves', null, 'frost damage in valves 2024', { year: 2024 }),
  row('DRAWING_ANNOTATION', 'bracket.dxf', 'Bore diameter', '12.5 mm', 'bore diameter 12.5 mm bracket.dxf', { variable: 'Bore diameter', entityName: 'Front bracket' }),
  row('CODE_LINE', 'model/bracket.py', 'width', 'width = 4', 'width width = 4 model/bracket.py 1', { line: 1, symbol: 'width' }, { kind: 'line', line: 1 }),
];

/** Everything the index holds for the rows, with its strings in place of the numbers it gave them. */
function readAs() {
  const builder = new SearchIndexBuilder();
  ROWS.forEach((entry, at) => {
    const stored = { ...entry, object_id: `object-${at}`, project_id: 'project', version_id: `version-${at}`, object_key: `file:${at}`,
      content_hash: 'hash', object_rowid: at + 1, version_rowid: at + 1 };
    builder.add(stored, mapObjectRow(stored, { snapshotId: 'snapshot', version: 1 }));
  });
  const index = runSync(builder.finishSteps({ projectId: 'project', snapshotId: 'snapshot', snapshotVersion: 1, objectCount: ROWS.length }));
  const postings = ({ tokens, offsets, positions }) => tokens
    .map((token, id) => `${token} ${positions.subarray(offsets[id], offsets[id + 1]).join()}`).sort();
  return {
    types: TYPE_NAMES, rowids: [...index.rowids], typeOf: [...index.typeOf], flags: [...index.flags], numbers: [...index.numberOf].map(String),
    paths: [...index.pathOf].map((id) => [index.paths[id], index.pathWords[id]]), names: [...index.nameOf].map((id) => index.variables[id] ?? null),
    parts: index.parts, own: postings(index.own), text: postings(index.text), keys: postings(index.keys),
  };
}

test('the search index version is bumped when objects are read into it differently', () => {
  const held = readAs();
  assert.ok(held.own.length > 10 && held.keys.length > 5 && held.names.some(Boolean) && held.parts.length,
    'the objects reach every part of the index');
  for (const [name, flag] of Object.entries(FLAG)) assert.ok(held.flags.some((flags) => flags & flag), `an object is marked ${name}`);
  const digest = crypto.createHash('sha256').update(JSON.stringify(held)).digest('hex').slice(0, 16);
  assert.deepEqual({ version: SEARCH_INDEX_VERSION, digest }, READ_AS,
    'The index holds something else for the same objects: bump SEARCH_INDEX_VERSION, then update READ_AS');
});
