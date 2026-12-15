// Hidden sheets, rows, columns and slides are left out of what is shared, and
// masks and marks still land on the cell or slide they were made on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { readZip, writeZip, zipBytes } from '../src/dependencies/zip-archive.js';
import { buildPagePdf, markedSlides } from '../src/sharing/document-pages.js';
import { extractPdfFullText } from '../src/dependencies/document-extraction.js';
import { POWERPOINT_THEME, bulletDeck, themedDeck } from './fixtures/presentations.js';

const actor = { id: 'human:hidden', displayName: 'Hidden QA', actorType: 'HUMAN_SELF' };
const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const cell = (reference, value) => `<c r="${reference}" t="inlineStr"><is><t>${value}</t></is></c>`;

/** A hidden sheet before the one people see, which has a hidden row and a hidden column before its private cell. */
function payrollWorkbook() {
  const sheets = [
    `<worksheet ${MAIN}><sheetData><row r="1">${cell('A1', 'HIDDEN_SHEET_VALUE')}</row></sheetData></worksheet>`,
    `<worksheet ${MAIN}><cols><col min="2" max="2" hidden="1"/></cols><sheetData>
      <row r="1">${cell('A1', 'Name')}${cell('B1', 'Code')}${cell('C1', 'Pay')}</row>
      <row r="2" hidden="1">${cell('A2', 'HIDDEN_ROW_VALUE')}${cell('B2', 'X1')}${cell('C2', 'none')}</row>
      <row r="3">${cell('A3', 'Dana')}${cell('B3', 'HIDDEN_COLUMN_VALUE')}${cell('C3', 'PRIVATE_PAY')}</row>
      <row r="4">${cell('A4', 'Total')}${cell('B4', 'X3')}${cell('C4', 'Shown total')}</row>
    </sheetData></worksheet>`,
  ];
  const parts = {
    'xl/workbook.xml': `<workbook ${MAIN} xmlns:r="${RELS}"><sheets><sheet name="Notes" sheetId="1" state="hidden" r:id="rId1"/><sheet name="Pay" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
      sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="${RELS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}</Relationships>`,
    ...Object.fromEntries(sheets.map((xml, index) => [`xl/worksheets/sheet${index + 1}.xml`, xml])),
  };
  return writeZip(Object.entries(parts).map(([name, content]) => ({ name, content: Buffer.from(content) })));
}

/** The deck with the slides numbered in `hidden` hidden, as PowerPoint's Hide Slide leaves them. */
function hideSlides(deck, hidden) {
  const names = new Set(hidden.map((number) => `ppt/slides/slide${number}.xml`));
  return writeZip([...readZip(deck)].map(([name, entry]) => {
    const content = zipBytes(entry, 50_000_000);
    return { name, content: names.has(name) ? Buffer.from(content.toString('utf8').replace('<p:sld ', '<p:sld show="0" ')) : content };
  }));
}

const slides = ['One', 'Two', 'Three', 'Four'].map((title) => ({ title, lines: [`${title} is on track.`] }));
const stroke = (page) => ({ kind: 'MARK', tool: 'PEN', color: '#E5372B', page, points: [0.1, 0.1, 0.2, 0.2] });
const pageCount = (pdf) => (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length;

async function folder(t, files) {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-hidden-'));
  const root = path.join(sandbox, 'Sources');
  fs.mkdirSync(root);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), content);
  const app = createApplication({ shareBaseUrl: 'http://localhost:4317', dataDir: path.join(sandbox, 'data'), watchProjects: false, port: 0 });
  t.after(async () => { await app.close(); fs.rmSync(sandbox, { recursive: true, force: true }); });
  const { project } = app.timeline.importProject(root, actor, { watch: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const share = async (object, body) => {
    const response = await fetch(`${base}/api/projects/${project.id}/object-shares`, { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ objectId: object.id, versionId: object.versionId, actor, ...body }) });
    assert.equal(response.status, 201);
    return (await response.json()).share;
  };
  return { app, base, share, objects: app.dependencies.objectsAt(project.id) };
}

/** What a recipient reads of a share: its page, and the copy it downloads. */
async function received(base, token) {
  const page = await (await fetch(`${base}/d/${token}`)).text();
  const download = await fetch(`${base}/d/${token}/excerpt`);
  return { page, download: download.status === 200 ? Buffer.from(await download.arrayBuffer()).toString('latin1') : null };
}

test('a workbook mask covers the cell it was drawn on, with hidden parts left out', async (t) => {
  // Arrange
  const { base, share, objects } = await folder(t, { 'Pay.xlsx': payrollWorkbook() });
  const source = objects.find((object) => object.path === 'Pay.xlsx');
  const { document } = await (await fetch(`${base}/api/dependency-objects/${source.id}/document?version=${source.versionId}`)).json();
  const row = document.sheets[0].rows.findIndex((cells) => cells.includes('PRIVATE_PAY'));
  const column = document.sheets[0].rows[row].indexOf('PRIVATE_PAY');

  // Act
  const grant = await share(source, { accessScope: 'REDACTED', redactions: [{ kind: 'CELL', sheet: 0, row, column, effect: 'BLANK' }] });
  const { page, download } = await received(base, grant.token);

  // Assert
  assert.deepEqual(document.sheets.map((sheet) => sheet.name), ['Pay']);
  for (const text of [page, download]) {
    assert.match(text, /Shown total/);
    assert.doesNotMatch(text, /PRIVATE_PAY|HIDDEN_/);
  }
});

test('a workbook mask made before hidden parts were left out still covers its cell', async (t) => {
  // Arrange: positions counted with the hidden sheet, row and column, and no word of how they were counted.
  const { app, base, share, objects } = await folder(t, { 'Pay.xlsx': payrollWorkbook() });
  const source = objects.find((object) => object.path === 'Pay.xlsx');
  const old = [{ kind: 'CELL', sheet: 1, row: 2, column: 2, effect: 'BLANK' }];
  const grant = await share(source, { accessScope: 'REDACTED', redactions: old });
  app.db.prepare('UPDATE object_share_grants SET redactions_json=? WHERE token=?').run(JSON.stringify(old), grant.token);

  // Act
  const { page, download } = await received(base, grant.token);

  // Assert
  for (const text of [page, download]) {
    assert.match(text, /Shown total/);
    assert.doesNotMatch(text, /PRIVATE_PAY/);
  }
});

test('marks on a deck follow their slides when hidden ones are left out', () => {
  // Arrange
  const deck = hideSlides(bulletDeck(slides), [2]);

  // Act
  const marked = markedSlides(deck, [stroke(1), stroke(3)]);
  const onHidden = markedSlides(deck, [stroke(2), stroke(4)]);
  const none = markedSlides(bulletDeck(slides), [stroke(3)]);

  // Assert
  assert.deepEqual(marked.numbers, [1, 3, 4]);
  assert.deepEqual(marked.strokes, [stroke(1), stroke(2)]);
  assert.deepEqual(onHidden.numbers, [1, 2, 3, 4], 'a hidden slide someone drew on is part of the copy');
  assert.deepEqual(onHidden.strokes, [stroke(2), stroke(4)]);
  assert.deepEqual([none.numbers, none.strokes], [[1, 2, 3, 4], [stroke(3)]]);
});

test('a deck’s pages are numbered as its slides, and a marked copy leaves hidden slides out', { skip: !POWERPOINT_THEME }, async (t) => {
  // Arrange
  const deck = hideSlides(themedDeck(slides), [2]);
  const { base, share, objects } = await folder(t, { 'Board.pptx': deck });
  const source = objects.find((object) => object.path === 'Board.pptx');

  // Act
  const pages = await buildPagePdf({ path: 'Board.pptx', content: deck });
  const grant = await share(source, { accessScope: 'MARKED', markup: [{ tool: 'PEN', color: '#E5372B', page: 3, points: [0.1, 0.1, 0.2, 0.2] }] });
  const copy = await fetch(`${base}/d/${grant.token}/source`);

  // Assert
  assert.equal(pageCount(pages), 4, 'review pins and the share composer count every slide');
  assert.equal(copy.status, 200);
  const bytes = Buffer.from(await copy.arrayBuffer());
  assert.equal(pageCount(bytes), 3);
  assert.doesNotMatch(extractPdfFullText(bytes) ?? '', /Two is on track/);
});
