// A PDF is read once: the index's reading keeps the text search asks for, and
// the Mac's reader stays started between PDFs. What either gives must be what
// reading the file on its own gives.

import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { extractDrawingDocument } from '../src/dependencies/drawing-extraction.js';
import { extractPdfFullText } from '../src/dependencies/document-extraction.js';
import { objectsFromFile } from '../src/dependencies/file-objects.js';
import { extractFileOffThread } from '../src/dependencies/file-extract-pool.js';
import { servedLayout, stopReader } from '../src/dependencies/pdf-layout-server.js';
import { runSliced } from '../src/history/work.js';
import { BlobReleasedError } from '../src/history/errors.js';
import { removeAtExit } from './fixtures/cleanup.js';
import { linesPdf } from './fixtures/pdf-builder.js';
import { minimalPdf } from './fixtures/portable-pdf.js';

const PDFS = {
  'letter.pdf': linesPdf(['The clinic opens at eight on weekdays.', 'Parking is (mostly) free after six in the evening.']),
  'compressed.pdf': linesPdf(['Nitrogen raised the grain yield by nine percent.'], { compressed: true, xrefStream: true }),
  'plan.pdf': minimalPdf([
    [[72, 700, 'FLOOR PLAN'], [72, 600, 'OFFICE 240 SF']],
    [[72, 700, 'SITE PLAN'], [72, 600, 'LOBBY 410 SF']],
  ]),
  'pages.pdf': minimalPdf([[[72, 700, 'The first page has one sentence on it.']], [], [[72, 700, 'The third page has another sentence.']]]),
  'blank.pdf': minimalPdf([[]]),
  'locked.pdf': linesPdf(['Nobody can read this line without a password.'], { encrypted: true }),
  'damaged.pdf': Buffer.from('%PDF-1.4\n(This is not a whole PDF) Tj\n%%EOF'),
  'misnamed.pdf': Buffer.from('Plain words in a file named like a PDF.'),
};

function folder(files = PDFS) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-pdf-reading-')));
  removeAtExit(base);
  const root = path.join(base, 'Papers');
  fs.mkdirSync(root);
  for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(root, name), bytes);
  return { root, dataDir: path.join(base, 'data') };
}

function open(t, dataDir) {
  const app = createApplication({ dataDir, watchProjects: false });
  t.after(() => app.close());
  return app;
}

const filesOf = (app) => app.timeline.snapshotFiles(app.timeline.listProjects()[0].currentSnapshotId);

/** The texts search asks for, read from the bytes by nothing but the plain readers. */
function readAlone(bytes) {
  const layout = extractDrawingDocument(bytes);
  return { all: extractPdfFullText(bytes), failed: layout.status === 'error',
    pages: layout.pages.map((page) => page.text ?? '') };
}

/** Counts the PDFs this thread reads itself. */
function countReadings(dependencies) {
  const read = [];
  const { get } = dependencies.timeline.blobs;
  const { pdfText } = dependencies;
  dependencies.pdfText = function counted(file, kind, reader) {
    this.timeline.blobs.get = (hash) => { read.push(`${file.path} ${kind}`); return get.call(this.timeline.blobs, hash); };
    try { return pdfText.call(this, file, kind, reader); } finally { this.timeline.blobs.get = get; }
  };
  return read;
}

function assertTexts(dependencies, files) {
  for (const file of files) {
    const alone = readAlone(PDFS[file.path]);
    assert.equal(dependencies.fileText(file, 'PAPER'), alone.all, `${file.path} as a whole`);
    alone.pages.forEach((text, index) => assert.equal(dependencies.fileText(file, 'DRAWING', index + 1), text, `${file.path} page ${index + 1}`));
  }
}

test('adding a folder reads each PDF once, off the server thread, and keeps the text a plain reading gives', async (t) => {
  // Arrange
  const { root, dataDir } = folder();
  const app = open(t, dataDir);
  const read = countReadings(app.dependencies);
  let again = 0;
  const { readPdfTexts } = app.dependencies;
  app.dependencies.readPdfTexts = function counted(...input) { again += 1; return readPdfTexts.apply(this, input); };

  // Act
  await app.workspace.add([root]);

  // Assert
  assert.equal(again, 0, 'no worker read a PDF again for its text');
  assert.deepEqual(read, [], 'the server thread read no PDF');
  const files = filesOf(app);
  assert.equal(files.length, Object.keys(PDFS).length);
  for (const file of files) {
    const alone = readAlone(PDFS[file.path]);
    const kept = app.dependencies.textStore.get(`${file.contentHash}|pdf|all`);
    assert.equal(kept, alone.failed ? undefined : alone.all, `${file.path} is kept unless its reading failed`);
  }
  assert.deepEqual(app.dependencies.textStore.get(`${files.find((file) => file.path === 'plan.pdf').contentHash}|pdf|pages`).map((page) => page.pageNumber), [1, 2]);
  assertTexts(app.dependencies, files);
});

test('an index made on the server thread keeps the same text', (t) => {
  const { root, dataDir } = folder();
  const app = open(t, dataDir);
  const { project } = app.timeline.importProject(root, { id: 'human:pdf', displayName: 'Reader', actorType: 'HUMAN_SELF' });
  app.dependencies.ensureIndex(project.id);
  const read = countReadings(app.dependencies);
  app.dependencies.warmPredictionCaches(project.id);
  assert.deepEqual(read, []);
  assertTexts(app.dependencies, filesOf(app));
});

test('text missing from the store is read again, and a changed PDF is never served its old text', async (t) => {
  // Arrange
  const { root, dataDir } = folder();
  let app = createApplication({ dataDir, watchProjects: false });
  await app.workspace.add([root]);
  const letter = filesOf(app).find((file) => file.path === 'letter.pdf');
  const stored = app.dependencies.textStore.pathFor(`${letter.contentHash}|pdf|all`);
  await app.close();

  // Act: one entry is cut short, as a full disk leaves it, then every entry is gone, as an older library's.
  fs.writeFileSync(stored, '"The clinic');
  app = createApplication({ dataDir, watchProjects: false });
  await app.workspace.ready;
  assertTexts(app.dependencies, filesOf(app));
  await app.close();
  fs.rmSync(path.join(dataDir, 'derived', 'text'), { recursive: true });
  app = open(t, dataDir);
  await app.workspace.ready;

  // Assert
  assertTexts(app.dependencies, filesOf(app));
  assert.equal(app.dependencies.textStore.get(`${letter.contentHash}|pdf|all`), readAlone(PDFS['letter.pdf']).all);

  const changed = linesPdf(['The clinic now opens at nine on weekdays.']);
  fs.writeFileSync(path.join(root, 'letter.pdf'), changed);
  const { id } = app.timeline.listProjects()[0];
  app.timeline.capture(id, { id: 'human:pdf', displayName: 'Reader', actorType: 'HUMAN_SELF' });
  app.dependencies.ensureIndex(id);
  const after = filesOf(app).find((file) => file.path === 'letter.pdf');
  assert.match(app.dependencies.fileText(after, 'PAPER'), /opens at nine/);
  assert.match(app.dependencies.fileText(letter, 'PAPER'), /opens at eight/, 'the version before keeps its own text');
});

test('a PDF whose reading failed is held in memory and tried again by the next launch', async (t) => {
  const { root, dataDir } = folder({ 'damaged.pdf': PDFS['damaged.pdf'] });
  let app = createApplication({ dataDir, watchProjects: false });
  await app.workspace.add([root]);
  const read = countReadings(app.dependencies);
  const [file] = filesOf(app);
  assert.equal(app.dependencies.fileText(file, 'PAPER'), readAlone(PDFS['damaged.pdf']).all);
  assert.deepEqual(read, [], 'its failed reading answers until the server stops');
  await app.close();

  app = open(t, dataDir);
  const asked = [];
  const { readPdfTexts } = app.dependencies;
  app.dependencies.readPdfTexts = function counted(items, report) { asked.push(...items.map((item) => item.contentHash)); return readPdfTexts.call(this, items, report); };
  app.dependencies.extractedTextCache.clear();
  const steps = app.dependencies.pdfTextSteps(app.timeline.listProjects()[0].id, app.timeline.listProjects()[0].currentSnapshotId);
  const first = steps.next().value;
  await first.offThread();
  steps.return();
  assert.deepEqual(asked, [file.contentHash]);
});

test('a worker reads the same objects out of a PDF as this thread does', async () => {
  for (const [name, bytes] of Object.entries(PDFS)) {
    const file = { path: name, fileType: 'pdf', projectFileId: 'file', contentHash: name };
    let problem = null;
    const objects = objectsFromFile(file, bytes, (code, reason) => { problem ??= { code, reason }; });
    const off = await extractFileOffThread(file, bytes);
    // Failures name a temporary file, which differs between readings.
    const plain = (value) => JSON.parse(JSON.stringify(value).replaceAll(/lasso-drawing-\w+/g, 'temporary'));
    assert.deepEqual(plain(off.objects), plain(objects), name);
    assert.deepEqual(off.problem, problem, name);
  }
});

test('a folder being added builds its caches once, and a capture nothing else prepares for still builds them', async (t) => {
  // Arrange
  const { root, dataDir } = folder({ 'letter.pdf': PDFS['letter.pdf'], 'notes.md': '# Notes\n\nThe nitrogen rate raised the grain yield.\n' });
  const app = open(t, dataDir);
  const { dependencies } = app;
  let atOnce = 0;
  const { warmPredictionCaches } = dependencies;
  dependencies.warmPredictionCaches = function counted(...input) { atOnce += 1; return warmPredictionCaches.apply(this, input); };
  const turn = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
  // The sliced steps wait for a worker, as they do in a folder that takes a while.
  const { pdfTextSteps } = dependencies;
  dependencies.pdfTextSteps = function* waiting(...input) { yield { offThread: turn }; yield* pdfTextSteps.apply(this, input); };
  const warm = () => dependencies.retrievalIndexes.has(dependencies.workspaceRetrievalCache.get(app.timeline.listProjects()[0].currentSnapshotId));

  // Act and assert
  await app.workspace.add([root]);
  await turn();
  assert.equal(atOnce, 0, 'the caches were built in slices only');
  assert.ok(warm());
  const { id } = app.timeline.listProjects()[0];
  assert.equal(dependencies.isWarming(id), false);

  fs.appendFileSync(path.join(root, 'notes.md'), '\nThe second trial used less water.\n');
  app.timeline.capture(id, { id: 'human:pdf', displayName: 'Reader', actorType: 'HUMAN_SELF' });
  assert.equal(warm(), false);
  await turn();
  assert.equal(atOnce, 1);
  assert.ok(warm());

  // Steps stopped part way, as when Lasso shuts down, do not count as under way.
  const steps = dependencies.warmPredictionCacheSteps(id);
  steps.next();
  assert.equal(dependencies.isWarming(id), true);
  steps.return();
  assert.equal(dependencies.isWarming(id), false);
});

test('PDFs read ahead of their turn give what reading each in its turn gives', async (t) => {
  // Arrange: more PDFs than are read ahead, with files between them that are read on this thread,
  // two PDFs of the same bytes, and one whose bytes are gone by the time the folder is indexed.
  const files = {};
  for (let index = 0; index < 12; index += 1) {
    files[`paper-${String(index).padStart(2, '0')}.pdf`] = linesPdf([`Trial ${index} raised the grain yield by ${index + 3} percent.`], { compressed: index % 2 === 0 });
    if (index % 3 === 0) files[`paper-${String(index).padStart(2, '0')}-notes.md`] = `# Trial ${index}\n\nThe plots were watered on day ${index}.\n`;
  }
  files['paper-05-copy.pdf'] = files['paper-05.pdf'];
  Object.assign(files, { 'plan.pdf': PDFS['plan.pdf'], 'damaged.pdf': PDFS['damaged.pdf'], 'locked.pdf': PDFS['locked.pdf'] });
  const { root, dataDir } = folder(files);
  const app = open(t, dataDir);
  const { project } = app.timeline.importProject(root, { id: 'human:pdf', displayName: 'Reader', actorType: 'HUMAN_SELF' });
  const { dependencies } = app;
  const snapshot = app.timeline.getSnapshot(project.currentSnapshotId);
  const gone = snapshot.files.find((file) => file.path === 'paper-07.pdf').contentHash;
  const { get } = app.timeline.blobs;
  app.timeline.blobs.get = function released(hash) {
    if (hash === gone) throw new BlobReleasedError(hash);
    return get.call(this, hash);
  };
  const forget = () => {
    dependencies.extractionCache.clear();
    dependencies.extractedTextCache.clear();
    fs.rmSync(path.join(dataDir, 'derived', 'text'), { recursive: true });
  };
  const listed = dependencies.indexableFiles(snapshot, { indexed: null });
  const plain = (value) => JSON.parse(JSON.stringify({ ...value, summary: null }).replaceAll(/lasso-drawing-\w+/g, 'temporary'));

  // Act
  forget();
  const inTurn = dependencies.indexDescriptors(listed);
  const texts = snapshot.files.filter((file) => file.fileType === 'pdf').map((file) => dependencies.textStore.get(`${file.contentHash}|pdf|all`));
  forget();
  const ahead = await runSliced(dependencies.indexDescriptorSteps(listed));

  // Assert
  assert.ok(inTurn.descriptors.length > 20);
  assert.deepEqual(plain(ahead), plain(inTurn));
  assert.ok(ahead.problems.some((problem) => problem.path === 'paper-07.pdf' && problem.code === 'BYTES_RELEASED'));
  assert.deepEqual(snapshot.files.filter((file) => file.fileType === 'pdf').map((file) => dependencies.textStore.get(`${file.contentHash}|pdf|all`)), texts);
});

test('reading ahead starts each PDF once, a few at a time, and none already read', async (t) => {
  // Arrange
  const files = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`paper-${index}.pdf`, linesPdf([`Trial ${index} raised the grain yield.`])]));
  const { root, dataDir } = folder(files);
  const app = open(t, dataDir);
  const { project } = app.timeline.importProject(root, { id: 'human:pdf', displayName: 'Reader', actorType: 'HUMAN_SELF' });
  app.dependencies.extractionCache.clear();
  const pdfs = app.timeline.snapshotFiles(project.currentSnapshotId);
  app.dependencies.extractedObjects(pdfs[2]);
  const opened = [];
  const { get } = app.timeline.blobs;
  app.timeline.blobs.get = function counted(hash) { opened.push(pdfs.find((file) => file.contentHash === hash).path); return get.call(this, hash); };

  // Act and assert
  const ahead = app.dependencies.pdfsAhead(pdfs);
  const bytes = (index) => files[pdfs[index].path];
  const first = ahead(pdfs[0], bytes(0));
  assert.deepEqual(opened, ['paper-1.pdf', 'paper-3.pdf', 'paper-4.pdf', 'paper-5.pdf']);
  assert.match(JSON.stringify((await first).objects), /Trial 0 raised/);
  assert.match(JSON.stringify((await ahead(pdfs[1], bytes(1))).objects), /Trial 1 raised/);
  assert.deepEqual(opened.slice(4), ['paper-6.pdf']);
  // A PDF asked for out of turn is read when asked, and those after it are read ahead of theirs.
  assert.match(JSON.stringify((await ahead(pdfs[7], bytes(7))).objects), /Trial 7 raised/);
  assert.match(JSON.stringify((await ahead(pdfs[2], bytes(2))).objects), /Trial 2 raised/);
  for (const index of [3, 4, 5, 6, 8]) assert.match(JSON.stringify((await ahead(pdfs[index], bytes(index))).objects), new RegExp(`Trial ${index} raised`));
  assert.equal(opened.filter((name) => name === 'paper-8.pdf').length, 1);
});

test('PDFs read ahead whose turn never came make room for the next', async (t) => {
  // Arrange
  const files = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`paper-${index}.pdf`, linesPdf([`Trial ${index} raised the grain yield.`])]));
  const { root, dataDir } = folder(files);
  const app = open(t, dataDir);
  const { project } = app.timeline.importProject(root, { id: 'human:pdf', displayName: 'Reader', actorType: 'HUMAN_SELF' });
  app.dependencies.extractionCache.clear();
  const pdfs = app.timeline.snapshotFiles(project.currentSnapshotId);
  const opened = [];
  const { get } = app.timeline.blobs;
  app.timeline.blobs.get = function counted(hash) { opened.push(pdfs.find((file) => file.contentHash === hash).path); return get.call(this, hash); };
  const ahead = app.dependencies.pdfsAhead(pdfs);
  await ahead(pdfs[0], files['paper-0.pdf']);

  // Act: something else had answers for the four read ahead.
  await ahead(pdfs[5], files['paper-5.pdf']);

  // Assert
  assert.deepEqual(opened.slice(4), ['paper-6.pdf', 'paper-7.pdf', 'paper-8.pdf']);
});

test('a PDF whose reading ran out of time is read again by a worker, once', async (t) => {
  const { root, dataDir } = folder({ 'letter.pdf': PDFS['letter.pdf'] });
  const app = open(t, dataDir);
  const { id, currentSnapshotId } = app.timeline.importProject(root, { id: 'human:pdf', displayName: 'Reader', actorType: 'HUMAN_SELF' }, { watch: false }).project;
  const [file] = filesOf(app);
  const { dependencies } = app;
  const key = `${file.contentHash}|pdf|all`;
  const steps = () => runSliced(dependencies.pdfTextSteps(id, currentSnapshotId));
  const forget = () => { dependencies.extractedTextCache.clear(); fs.rmSync(dependencies.textStore.pathFor(key), { force: true }); };
  await new Promise(setImmediate);
  const read = countReadings(dependencies);

  forget();
  dependencies.keepPdfText(file.contentHash, { all: '', pages: null, failed: true, timedOut: true });
  await steps();
  assert.equal(dependencies.fileText(file, 'PAPER'), readAlone(PDFS['letter.pdf']).all);
  assert.equal(dependencies.textStore.get(key), readAlone(PDFS['letter.pdf']).all);

  // The worker ran out of time as well: the server's own thread does not wait for it a third time.
  forget();
  dependencies.readPdfTexts = async () => { dependencies.keepPdfText(file.contentHash, { all: '', pages: null, failed: true }); return true; };
  await steps();
  assert.deepEqual(read, []);
});

/** A stand-in for the Mac's reader: it answers with the line's own path, or misbehaves by name. */
function fakeReader(serves = true) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-pdf-reader-'));
  removeAtExit(directory);
  const starts = path.join(directory, 'starts');
  // While this file is there, a reader started takes too long to say it is ready.
  const slow = path.join(directory, 'slow');
  const executable = path.join(directory, 'reader');
  fs.writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(starts)}, 'x');
if (!${serves}) { process.stdout.write('{"error":"could not open"}'); process.exitCode = 2; return; }
if (fs.existsSync(${JSON.stringify(slow)})) { setTimeout(() => {}, 60_000); return; }
process.stdout.write('{"serving":true}\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  if (line === 'crash') process.exit(1);
  if (line === 'hang') return;
  if (line === 'long') { process.stdout.write('x'.repeat(5000)); return; }
  if (line === 'long line') { process.stdout.write(line + '\\t' + 'x'.repeat(5000) + '\\n'); return; }
  if (line === '/stray.pdf') process.stdout.write('PDFKit has something to say\\n');
  const answer = Buffer.from(line + '\\t' + JSON.stringify({ path: line }) + '\\n');
  const cut = answer.length >> 1;
  process.stdout.write(answer.subarray(0, cut));
  setTimeout(() => process.stdout.write(answer.subarray(cut)), 5);
}).on('close', () => process.exit(0));
`, { mode: 0o755 });
  const ask = (input, { pageLimit = 80, ...limits } = {}) => servedLayout(executable, input, pageLimit, { timeoutMs: 10_000, maxOutput: 1000, ...limits });
  return { ask, executable, slow, starts: () => fs.readFileSync(starts, 'utf8').length };
}

const posix = { skip: process.platform === 'win32' };

test('one started reader answers for many PDFs, each with its own answer', posix, async () => {
  const { ask, starts } = fakeReader();
  for (const input of ['/one.pdf', '/two – deux.pdf', '/three.pdf']) {
    assert.deepEqual(JSON.parse((await ask(input)).stdout), { path: input });
  }
  const busy = ask('/four.pdf');
  assert.equal(await ask('/five.pdf'), null, 'a question while another waits is left to the caller');
  assert.deepEqual(JSON.parse((await busy).stdout), { path: '/four.pdf' });
  assert.equal(starts(), 1);
  stopReader();
  assert.deepEqual(JSON.parse((await ask('/six.pdf')).stdout), { path: '/six.pdf' });
  assert.equal(starts(), 2, 'a stopped reader is started again');
  stopReader();
});

test('a reader that crashes, hangs or says too much never answers for the next PDF', posix, async () => {
  const { ask, starts } = fakeReader();
  assert.equal(await ask('crash'), null);
  assert.deepEqual(JSON.parse((await ask('/after-crash.pdf')).stdout), { path: '/after-crash.pdf' });
  assert.equal(await ask('long'), null);
  assert.deepEqual(JSON.parse((await ask('/after-long.pdf')).stdout), { path: '/after-long.pdf' });
  assert.equal(await ask('long line'), null, 'too much is too much when it ends at once too');
  assert.deepEqual(JSON.parse((await ask('/after-line.pdf')).stdout), { path: '/after-line.pdf' });
  const before = starts();
  assert.equal(await ask('/two\n/lines.pdf'), null, 'a path of two lines would be answered twice');
  assert.deepEqual(JSON.parse((await ask('/after-two.pdf')).stdout), { path: '/after-two.pdf' });
  assert.equal(starts(), before, 'and is not asked about');
  assert.match((await ask('hang', { timeoutMs: 300 })).error.message, /ETIMEDOUT/);
  assert.deepEqual(JSON.parse((await ask('/after-hang.pdf')).stdout), { path: '/after-hang.pdf' });
  stopReader();
});

test('a reader built before it could stay started is asked once, then left to the caller', posix, async () => {
  const { ask, starts } = fakeReader(false);
  assert.equal(await ask('/one.pdf'), null);
  assert.equal(await ask('/two.pdf'), null);
  assert.equal(starts(), 1);
});

test('a reader too slow to start once is asked again, and another page limit or program starts another', posix, async () => {
  const { ask, starts, slow } = fakeReader();
  fs.writeFileSync(slow, '');
  assert.match((await ask('/slow.pdf', { timeoutMs: 300 })).error.message, /ETIMEDOUT/);
  // Long enough for the stopped one to be seen to end.
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  fs.rmSync(slow);
  assert.deepEqual(JSON.parse((await ask('/next.pdf')).stdout), { path: '/next.pdf' });
  const before = starts();
  assert.deepEqual(JSON.parse((await ask('/short.pdf', { pageLimit: 10 })).stdout), { path: '/short.pdf' });
  assert.equal(starts(), before + 1);
  const other = fakeReader();
  assert.deepEqual(JSON.parse((await other.ask('/other.pdf', { pageLimit: 10 })).stdout), { path: '/other.pdf' });
  assert.equal(other.starts(), 1);
  stopReader();
});

test('a reader that cannot be started is left to the caller, and tried again', posix, async (t) => {
  const { ask, executable } = fakeReader();
  assert.equal(await servedLayout(`${executable}-gone`, '/one.pdf', 80, { timeoutMs: 10_000, maxOutput: 1000 }), null);
  // Out of file handles, Node gives a process without streams, then says why.
  t.mock.method(childProcess, 'spawn', () => {
    const child = Object.assign(new EventEmitter(), { kill() {} });
    process.nextTick(() => child.emit('error', new Error('spawn EMFILE')));
    return child;
  });
  syncBuiltinESMExports();
  try { assert.equal(await ask('/two.pdf'), null); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.deepEqual(JSON.parse((await ask('/three.pdf')).stdout), { path: '/three.pdf' });
  stopReader();
});

test('a line the reader was not asked for never puts one PDF\'s answer on another', posix, async () => {
  const { ask } = fakeReader();
  assert.deepEqual(JSON.parse((await ask('/first.pdf')).stdout), { path: '/first.pdf' });
  assert.equal(await ask('/stray.pdf'), null);
  for (const input of ['/next.pdf', '/last.pdf']) assert.deepEqual(JSON.parse((await ask(input)).stdout), { path: input });
  stopReader();
});

test('a reader is replaced after enough PDFs, between two of them', posix, async () => {
  const { ask, starts } = fakeReader();
  for (let index = 0; index < 201; index += 1) {
    assert.deepEqual(JSON.parse((await ask(`/${index}.pdf`)).stdout), { path: `/${index}.pdf` });
  }
  assert.equal(starts(), 2);
  stopReader();
});

// How each reader's process ends (none: it reads the PDF). A Mac asks its own
// reader first, then PDF.js, then pdftotext. PDF.js is the first on a computer
// with no reader of its own.
const isPdfJs = (command) => command === process.execPath;
for (const [title, failed, ending] of [
  ['the Mac\'s reader ran out of time on, though PDF.js read it,', false, (command) => (isPdfJs(command) ? null : 'ETIMEDOUT')],
  ['only PDF.js ran out of time on', true, (command) => (isPdfJs(command) ? 'ETIMEDOUT' : 'ENOENT')],
  ['PDF.js ran out of time on and pdftotext could not read', true, (command) => (isPdfJs(command) ? 'ETIMEDOUT' : 'EACCES')],
]) {
  test(`a PDF ${title} says a reader ran out of time`, { skip: !failed && process.platform !== 'darwin' }, (t) => {
    const bytes = linesPdf([`The ferry leaves at noon: ${title}.`]);
    const { spawnSync } = childProcess;
    t.mock.method(childProcess, 'spawnSync', (command, ...rest) => {
      const code = ending(command);
      return code ? { status: null, stdout: '', stderr: '', error: Object.assign(new Error(`spawnSync ${command} ${code}`), { code }) } : spawnSync(command, ...rest);
    });
    syncBuiltinESMExports();
    let drawing;
    try { drawing = extractDrawingDocument(bytes); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    let kept = null;
    objectsFromFile({ projectFileId: 'f', path: 'ferry.pdf', fileType: 'pdf', contentHash: 'h' }, bytes, () => {}, { drawing, keepText: (text) => { kept = text; } });
    assert.equal(kept.failed, failed);
    assert.equal(kept.timedOut, true);
  });
}
