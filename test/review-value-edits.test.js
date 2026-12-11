// Notes on the parts of a file Lasso reads into values (a PDF's passages, a
// deck's slides, a drawing's properties), and accepting one: the change is
// written into the file by that kind's writer, read back to check that only
// the part the note names changed, and recorded as the person's own edit.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../src/server.js';
import { pdfHasText } from '../src/review/pdf/text-edit.js';
import { VALUE_WRITERS } from '../src/review/writers.js';
import { linesPdf } from './fixtures/pdf-builder.js';
import { extractPdfText } from './fixtures/pdf-text.js';
import { textPdf } from './fixtures/pdf.js';

const FAKE_CODEX = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url));
const me = { id: 'human:desktop', displayName: 'Desktop', actorType: 'HUMAN_SELF' };
const dana = { id: 'human:dana', displayName: 'Dana Walker', actorType: 'HUMAN_SELF' };

/** A stand-in PDF writer for the one-line PDFs these tests build: the page is drawn again with the passage's new words. */
const onePagePdf = (rewrite = (text, edit) => text.replace(edit.before, edit.after)) => ({
  name: 'test-pdf',
  handles: (file) => file.fileType === 'pdf',
  write: (bytes, file, edit) => textPdf(rewrite(extractPdfText(bytes), edit)),
});

function folder(t, { writers = [onePagePdf()], reply = null } = {}) {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-review-values-')));
  const root = path.join(sandbox, 'Site');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'site.pdf'), textPdf('Soil was dry at the east trench.'));
  const launcher = path.join(sandbox, 'codex');
  fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CODEX}" "$@"\n`, { mode: 0o755 });
  const replyFile = path.join(sandbox, 'reply.json');
  if (reply) fs.writeFileSync(replyFile, JSON.stringify(reply));
  const before = process.env.FAKE_CODEX_REPLY_FILE;
  process.env.FAKE_CODEX_REPLY_FILE = replyFile;
  const app = createApplication({ dataDir: path.join(sandbox, 'history'), watchProjects: false, codexPath: launcher, reviewWriters: writers });
  t.after(async () => {
    await app.close();
    if (before === undefined) delete process.env.FAKE_CODEX_REPLY_FILE; else process.env.FAKE_CODEX_REPLY_FILE = before;
    fs.rmSync(sandbox, { recursive: true, force: true });
  });
  const project = app.timeline.importProject(root, me, { watch: false }).project;
  app.dependencies.ensureIndex(project.id);
  const save = (name, content, who = dana) => {
    fs.writeFileSync(path.join(root, name), content);
    app.timeline.capture(project.id, who);
    app.dependencies.ensureIndex(project.id);
  };
  const read = (name) => fs.readFileSync(path.join(root, name));
  return { app, id: project.id, save, read, reviews: app.reviews };
}

/** A note on the passage of site.pdf that reads `words`, suggesting `after`. */
function noteOn(reviews, id, part, after, who = me) {
  const anchor = { kind: 'value', objectId: part.objectId, place: part.place, label: part.label, value: part.value ?? part.after, spot: part.spot };
  return reviews.comment(id, { path: 'site.pdf', anchor, body: 'Reword this', suggestion: { before: part.value ?? part.after, after } }, who).threadId;
}

test('A PDF\'s changed values say which object they are and where on the page they sit', (t) => {
  // Arrange
  const { reviews, id, save } = folder(t);
  save('site.pdf', textPdf('Soil was damp at the east trench.'));

  // Act
  const file = reviews.file(id, 'site.pdf', me.id);

  // Assert
  const value = file.values.find((candidate) => candidate.kind === 'modified');
  assert.match(value.after, /damp/);
  assert.equal(typeof value.objectId, 'string');
  assert.equal(typeof value.afterVersionId, 'string');
  assert.equal(value.spot.page, 1);
  assert.ok('bbox' in value.spot, 'a passage says where on its page it sits, or that it could not be found there');
});

test('A file no one edited lists its parts, so a note can sit on any of them and is placed there', (t) => {
  // Arrange
  const { reviews, id } = folder(t);

  // Act
  const before = reviews.file(id, 'site.pdf', me.id);
  const part = before.spots.find((candidate) => /dry/.test(candidate.value ?? ''));
  const threadId = noteOn(reviews, id, part, 'Soil was damp at the east trench.');
  const after = reviews.file(id, 'site.pdf', me.id);

  // Assert
  assert.deepEqual([before.change, before.values, part.spot.page], ['unchanged', null, 1]);
  const thread = after.threads.find((candidate) => candidate.id === threadId);
  assert.deepEqual([thread.state, thread.position.objectId, thread.current], ['open', part.objectId, part.value]);
  assert.equal(after.writable, true, 'a PDF can be written once a writer for it is known');
});

test('Accepting a note writes it into the PDF as the person\'s edit, and the review reads the new words at once', (t) => {
  // Arrange
  const { app, reviews, id, read } = folder(t);
  const opened = reviews.file(id, 'site.pdf', me.id);
  const part = opened.spots.find((candidate) => /dry/.test(candidate.value ?? ''));
  const threadId = noteOn(reviews, id, part, 'Soil was damp at the east trench.', dana);

  // Act
  const { file } = reviews.apply(threadId, me);

  // Assert
  assert.equal(extractPdfText(read('site.pdf')), 'Soil was damp at the east trench.');
  assert.notEqual(file.contentHash, opened.contentHash);
  const thread = file.threads.find((candidate) => candidate.id === threadId);
  assert.deepEqual([thread.state, thread.applied.by.id], ['applied', me.id]);
  assert.ok(file.spots.some((candidate) => /damp/.test(candidate.value ?? '')), 'the parts are read from the written file before the answer');
  assert.ok(file.values.some((candidate) => /damp/.test(candidate.after ?? '')), 'the file is now in the review as edited');
  const [newest] = app.loop.overview().history;
  const detail = app.loop.change({ id: newest.id });
  assert.deepEqual([detail.source, detail.actor.name], ['DOCUMENT_CHANGE', app.authorship.identity.settings().name]);
});

test('A writer that changes more than the note names is refused, and the file is left as it was', (t) => {
  // Arrange
  const { reviews, id, read } = folder(t, { writers: [onePagePdf(() => 'The east trench was backfilled on Monday.')] });
  const part = reviews.file(id, 'site.pdf', me.id).spots.find((candidate) => /dry/.test(candidate.value ?? ''));
  const threadId = noteOn(reviews, id, part, 'Soil was damp at the east trench.');
  const bytes = read('site.pdf');

  // Act
  const refused = () => reviews.apply(threadId, me);

  // Assert
  assert.throws(refused, /didn’t read back as suggested/);
  assert.deepEqual(read('site.pdf'), bytes);
});

test('A note whose part changed since it was written is not applied over the newer words', (t) => {
  // Arrange
  const { reviews, id, save, read } = folder(t);
  const part = reviews.file(id, 'site.pdf', me.id).spots.find((candidate) => /dry/.test(candidate.value ?? ''));
  const threadId = noteOn(reviews, id, part, 'Soil was damp at the east trench.');
  save('site.pdf', textPdf('Soil was wet at the east trench.'));
  const bytes = read('site.pdf');

  // Act
  const refused = () => reviews.apply(threadId, me);

  // Assert
  assert.throws(refused, /has changed since this was suggested|changed since/);
  assert.deepEqual(read('site.pdf'), bytes);
});

test('A file kind with no writer still leaves its notes to its own app', (t) => {
  // Arrange
  const { reviews, id } = folder(t, { writers: [] });
  const part = reviews.file(id, 'site.pdf', me.id).spots.find((candidate) => /dry/.test(candidate.value ?? ''));
  const threadId = noteOn(reviews, id, part, 'Soil was damp at the east trench.');

  // Act
  const refused = () => reviews.apply(threadId, me);

  // Assert
  assert.equal(reviews.file(id, 'site.pdf', me.id).writable, false);
  assert.throws(refused, /can’t write this kind of file/);
});

test('A backslash prompt on a passage has ChatGPT write the new words into the PDF, recorded as its edit', async (t) => {
  // Arrange
  const { app, reviews, id, read } = folder(t, { reply: { summary: 'Said it was damp.', text: 'Soil was damp at the east trench.' } });
  const part = reviews.file(id, 'site.pdf', me.id).spots.find((candidate) => /dry/.test(candidate.value ?? ''));
  const anchor = { kind: 'value', objectId: part.objectId, place: part.place, label: part.label, value: part.value, spot: part.spot };

  // Act
  const { threadId, file } = await reviews.ask(id, { path: 'site.pdf', anchor, prompt: '\\ say it was damp' }, me);

  // Assert
  assert.equal(extractPdfText(read('site.pdf')), 'Soil was damp at the east trench.');
  const thread = file.threads.find((candidate) => candidate.id === threadId);
  assert.deepEqual([thread.state, thread.applied.by.name], ['applied', 'ChatGPT']);
  const [newest] = app.loop.overview().history;
  const detail = app.loop.change({ id: newest.id });
  assert.deepEqual([detail.source, detail.actor.name, detail.request], ['AGENT_EDIT', 'ChatGPT', 'say it was damp']);
});

test('Highlighting a short heading on a PDF that Lasso did not index as a passage still writes it cleanly', (t) => {
  // Arrange: a PDF with a short heading ("Project JH-26-021") and a longer passage below it.
  const { reviews, id, save, read } = folder(t, { writers: VALUE_WRITERS });
  const headingPdf = linesPdf([
    'Project JH-26-021',
    'A fictional commercial fit-out. Rev 02 supersedes the original conference room concept.',
  ]);
  save('juniper.pdf', headingPdf);
  const opened = reviews.file(id, 'juniper.pdf', me.id);
  assert.equal(opened.spots.some((s) => s.value === 'Project JH-26-021'), false, 'short heading is not an indexed passage');

  // Act: comment directly on the highlighted heading with a page spot and no objectId, then apply.
  const anchor = { kind: 'value', place: 'Page 1', label: 'Project JH-26-021', value: 'Project JH-26-021', spot: { page: 1 } };
  const { threadId } = reviews.comment(id, {
    path: 'juniper.pdf', anchor, body: 'Suggested edit',
    suggestion: { before: 'Project JH-26-021', after: 'Project JH-26-099' },
  }, dana);
  const beforeApply = reviews.file(id, 'juniper.pdf', me.id);
  const openThread = beforeApply.threads.find((candidate) => candidate.id === threadId);
  assert.equal(openThread.state, 'open', 'the direct highlight is placed on the page as open');
  assert.equal(openThread.current, 'Project JH-26-021');

  const { file } = reviews.apply(threadId, me);

  // Assert
  assert.equal(pdfHasText(read('juniper.pdf'), 1, null, 'Project JH-26-099'), true);
  assert.equal(pdfHasText(read('juniper.pdf'), 1, null, 'Project JH-26-021'), false);
  const appliedThread = file.threads.find((candidate) => candidate.id === threadId);
  assert.equal(appliedThread.state, 'applied');
});

test('Plain .xml files are shown and editable as code lines, while LandXML .xml files are shown and editable as values', (t) => {
  // Arrange
  const { reviews, id, save, read } = folder(t, { writers: VALUE_WRITERS });
  const landxml = fs.readFileSync(new URL('./fixtures/drawings/juniper-site-plan.landxml', import.meta.url));
  save('config.xml', Buffer.from('<config>\n  <timeout>30</timeout>\n</config>\n', 'utf8'));
  save('export.xml', landxml);

  // Act: inspect both .xml files in the review.
  const plainView = reviews.file(id, 'config.xml', me.id);
  const landView = reviews.file(id, 'export.xml', me.id);

  // Assert plain XML is code lines & writable by line
  assert.deepEqual([plainView.kind, plainView.code, plainView.writable], ['lines', true, true]);
  const lineThread = reviews.comment(id, {
    path: 'config.xml',
    anchor: { kind: 'line', line: 2, text: '  <timeout>30</timeout>' },
    body: 'Raise timeout',
    suggestion: { before: '  <timeout>30</timeout>', after: '  <timeout>60</timeout>' },
  }, dana).threadId;
  reviews.apply(lineThread, me);
  assert.match(read('config.xml').toString('utf8'), /<timeout>60<\/timeout>/);

  // Assert LandXML .xml is values & writable via landXmlWriter
  assert.deepEqual([landView.kind, landView.writable], ['values', true]);
  const areaSpot = landView.spots.find((spot) => spot.spot?.property === 'area');
  assert.ok(areaSpot, 'LandXML .xml exposes its editable spots');
  const valThread = reviews.comment(id, {
    path: 'export.xml',
    anchor: { kind: 'value', objectId: areaSpot.objectId, place: areaSpot.place, label: areaSpot.label, value: areaSpot.value },
    body: 'Update area',
    suggestion: { before: areaSpot.value, after: '1900 m²' },
  }, dana).threadId;
  reviews.apply(valThread, me);
  assert.match(read('export.xml').toString('utf8'), /area="1900"/);
});

test('Editing one sentence inside a multi-sentence paragraph lists only that 1 changed sentence, not the enclosing paragraph too', (t) => {
  // Arrange: a two-sentence paragraph that indexes both the sentence and its enclosing paragraph.
  const { reviews, id, save } = folder(t, { writers: VALUE_WRITERS });
  save('plan.pdf', linesPdf(['A fictional commercial fit-out. Rev 02 supersedes the original conference room', 'concept.']));
  reviews.approve(id, me);
  const opened = reviews.file(id, 'plan.pdf', me.id);
  const sentence = opened.spots.find((spot) => spot.value === 'A fictional commercial fit-out.');
  assert.ok(sentence, 'sentence spot exists');
  const threadId = reviews.comment(id, {
    path: 'plan.pdf',
    anchor: { kind: 'value', objectId: sentence.objectId, place: sentence.place, label: sentence.label, value: sentence.value },
    body: 'Suggested edit',
    suggestion: { before: sentence.value, after: 'A non-fictional commercial fit-out.' },
  }, dana).threadId;

  // Act
  const { file } = reviews.apply(threadId, me);

  // Assert
  assert.equal(file.valueCount, 1);
  assert.equal(file.values.length, 1);
  assert.equal(file.values[0].before, 'A fictional commercial fit-out.');
  assert.equal(file.values[0].after, 'A non-fictional commercial fit-out.');
});
