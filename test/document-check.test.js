// Check a Document: a recipient drops a file, or a folder of files, on Lasso
// and gets a provenance report without the file being in a followed folder.
// The report says how much of the text each owner holds (the author's own
// recorded writing, each AI by name, unverified words, words pasted at
// once, or no record at all), the marked passages, links an AI cited, and
// whose Lasso signed the record the document carries.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readZip, writeZip, zipBytes } from '../src/dependencies/zip-archive.js';
import { MOST_CHECKED_FILES, checkDocuments } from '../src/provenance/document-check.js';
import { docx, mac, savedInWord } from './fixtures/word-documents.js';

const TITLE = 'Pump trial report';
const PASTED = 'The pump held a steady flow for six hours.';
const ADDED = 'The flow held at 4.2 L/min throughout.';
const GUIDE = 'https://pumps.example.com/flow?utm_source=chatgpt.com';

const visible = (text) => text.replace(/\s+/g, '').length;
const shareOf = (report, owner, name = null) => report.shares.find((share) => share.owner === owner && (!name || share.name === name));

/** Adel's report with a paragraph pasted from ChatGPT, saved and closed, then sent to Bob, who has no Lasso and adds a sentence. */
async function returnedReport(t) {
  const adel = mac(t, 'Adel', { 'report.docx': docx([TITLE]) });
  adel.application.authorship.record({ kind: 'paste', agent: 'ChatGPT', tool: 'chatgpt.com', text: PASTED, hostApp: 'Microsoft Word' });
  fs.writeFileSync(adel.file('report.docx'), docx([TITLE, PASTED], { savedBy: 'Adel' }));
  await adel.save();
  await adel.stamp();
  return savedInWord(fs.readFileSync(adel.file('report.docx')), [TITLE, PASTED, ADDED], { savedBy: 'Bob' });
}

async function serve(computer) {
  computer.application.server.listen(0, '127.0.0.1');
  await new Promise((resolve) => computer.application.server.once('listening', resolve));
  const base = `http://127.0.0.1:${computer.application.server.address().port}`;
  return (body) => fetch(`${base}/api/provenance/check`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body) });
}

test('A Word document from another Mac reports its AI, unverified and author shares, its passages and its signer', async (t) => {
  const returned = await returnedReport(t);
  const sam = mac(t, 'Sam');
  const received = sam.elsewhere('report.docx', returned);

  const { files } = await checkDocuments(sam.application.authorship, [received]);

  const [report] = files;
  assert.equal(report.name, 'report.docx');
  assert.equal(report.supported, true);
  assert.equal(report.characters, visible(TITLE + PASTED + ADDED));
  assert.equal(shareOf(report, 'ai', 'ChatGPT').characters, visible(PASTED));
  assert.equal(shareOf(report, 'unverified').characters, visible(ADDED));
  assert.equal(shareOf(report, 'author').characters, visible(TITLE));
  assert.equal(shareOf(report, 'author').name, 'Adel');
  assert.equal(shareOf(report, 'noRecord'), undefined);
  assert.ok(Math.abs(report.shares.reduce((sum, share) => sum + share.share, 0) - 1) < 1e-9);
  assert.equal(report.aiShare, visible(PASTED) / report.characters);
  assert.equal(report.noRecordShare, visible(ADDED) / report.characters);
  assert.equal(report.pastedBlocks, 0);
  assert.deepEqual([report.record.state, report.record.by, report.record.valid, report.record.you], ['signed', 'Adel', true, false]);
  assert.deepEqual(report.spans.map((span) => span.text), [PASTED]);
  assert.equal(report.marks[0].agent.name, 'ChatGPT');
  assert.deepEqual(report.unverified.map((part) => part.text), [ADDED]);
  assert.equal(report.unverified[0].arrival.savedBy, 'Bob');
  assert.equal(report.properties.lastSavedBy, 'Bob');
});

test('A document that carries no record says so, and all of it has no record', async (t) => {
  const sam = mac(t, 'Sam');
  const received = sam.elsewhere('memo.docx', docx([TITLE, ADDED], { savedBy: 'Bob' }));

  const [report] = (await checkDocuments(sam.application.authorship, [received])).files;

  assert.equal(report.record.state, 'none');
  assert.deepEqual(report.shares.map((share) => [share.owner, share.share]), [['noRecord', 1]]);
  assert.equal(report.aiShare, 0);
  assert.equal(report.noRecordShare, 1);
  assert.deepEqual(report.spans, []);
  assert.deepEqual(report.unverified, []);
});

test('A record changed after it was signed is reported as not valid, and nothing it says is counted', async (t) => {
  const returned = await returnedReport(t);
  const entries = readZip(returned);
  const name = [...entries.keys()].find((entry) => /^customXml\/item\d+\.xml$/.test(entry));
  const forged = [...entries.values()].map((entry) => (entry.name === name
    ? { name, content: Buffer.from(zipBytes(entry, 1 << 24).toString('utf8').replace('ChatGPT', 'Claude')) } : entry));
  const sam = mac(t, 'Sam');

  const [report] = (await checkDocuments(sam.application.authorship, [sam.elsewhere('report.docx', writeZip(forged))])).files;

  assert.deepEqual([report.record.state, report.record.valid, report.record.by], ['invalid', false, 'Adel']);
  assert.equal(report.aiShare, 0);
  assert.deepEqual(report.spans, []);
});

test('A Markdown file with a link ChatGPT cited lists the link', async (t) => {
  const sam = mac(t, 'Sam');
  const received = sam.elsewhere('notes.md', `# Pumps\n\nRead [the guide](${GUIDE}) first.\n`);

  const [report] = (await checkDocuments(sam.application.authorship, [received])).files;

  assert.equal(report.kind, 'text');
  assert.equal(report.record.state, 'none');
  assert.deepEqual(report.traces.map((trace) => trace.text), [`[the guide](${GUIDE})`]);
  assert.equal(report.traces[0].agent, 'ChatGPT');
  assert.equal(report.traceCount, 1);
  assert.deepEqual(report.shares.map((share) => share.owner), ['noRecord']);
});

test('Switching unverified text off leaves those words to the author', async (t) => {
  const returned = await returnedReport(t);
  const sam = mac(t, 'Sam');
  sam.application.authorship.identity.update({ unverified: false });

  const [report] = (await checkDocuments(sam.application.authorship, [sam.elsewhere('report.docx', returned)])).files;

  assert.equal(shareOf(report, 'unverified'), undefined);
  assert.equal(shareOf(report, 'author').characters, visible(TITLE + ADDED));
  assert.deepEqual(report.unverified, []);
});

test('A folder gives one row per readable file, by name, and leaves out pictures, hidden files and Word\'s owner files', async (t) => {
  const returned = await returnedReport(t);
  const sam = mac(t, 'Sam');
  const folder = path.dirname(sam.elsewhere('received/report.docx', returned));
  fs.writeFileSync(path.join(folder, 'memo.docx'), docx([TITLE]));
  fs.writeFileSync(path.join(folder, 'notes.md'), `Read [the guide](${GUIDE}) first.\n`);
  fs.mkdirSync(path.join(folder, 'older'));
  fs.writeFileSync(path.join(folder, 'older', 'draft.txt'), 'A first draft.\n');
  fs.writeFileSync(path.join(folder, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(folder, '.DS_Store'), '');
  fs.writeFileSync(path.join(folder, '~$port.docx'), 'Sam');

  const result = await checkDocuments(sam.application.authorship, [folder]);

  assert.deepEqual(result.files.map((file) => path.relative(folder, file.path)), ['memo.docx', 'notes.md', path.join('older', 'draft.txt'), 'report.docx']);
  assert.equal(result.truncated, false);
  assert.equal(result.files.find((file) => file.name === 'report.docx').record.by, 'Adel');
  assert.equal(result.files.find((file) => file.name === 'memo.docx').record.state, 'none');
});

test('A folder with more files than the limit says the list was cut short', async (t) => {
  const sam = mac(t, 'Sam');
  const folder = path.dirname(sam.elsewhere('many/a.txt', 'A.\n'));
  for (const letter of ['b', 'c', 'd']) fs.writeFileSync(path.join(folder, `${letter}.txt`), `${letter}.\n`);

  const result = await checkDocuments(sam.application.authorship, [folder], { limit: 2 });

  assert.equal(MOST_CHECKED_FILES >= 100, true);
  assert.deepEqual(result.files.map((file) => file.name), ['a.txt', 'b.txt']);
  assert.equal(result.truncated, true);
  assert.equal(result.limit, 2);
});

test('A file in a followed folder answers from this Lasso\'s own record', async (t) => {
  const adel = mac(t, 'Adel', { 'report.docx': docx([TITLE]) });
  adel.application.authorship.record({ kind: 'paste', agent: 'ChatGPT', tool: 'chatgpt.com', text: PASTED, hostApp: 'Microsoft Word' });
  fs.writeFileSync(adel.file('report.docx'), docx([TITLE, PASTED, ADDED]));
  await adel.save();

  const [report] = (await checkDocuments(adel.application.authorship, [adel.file('report.docx')])).files;

  assert.equal(report.library, true);
  assert.equal(report.record.state, 'library');
  assert.equal(shareOf(report, 'ai', 'ChatGPT').characters, visible(PASTED));
  assert.equal(shareOf(report, 'author').characters, visible(ADDED));
  assert.equal(shareOf(report, 'author').name, 'Adel');
  assert.deepEqual(report.authored.map((part) => part.text), [ADDED]);
  assert.equal(report.authored[0].by, 'Adel');
});

test('Words already in a file when its folder was first read have no record, never the author\'s', async (t) => {
  // Written before Lasso followed the folder (by a person or an AI, nothing says which).
  const adel = mac(t, 'Adel', { 'clause.txt': `${TITLE}\n${PASTED}\n` });

  const [report] = (await checkDocuments(adel.application.authorship, [adel.file('clause.txt')])).files;

  assert.equal(report.record.state, 'library');
  assert.deepEqual(report.shares.map((share) => [share.owner, share.share]), [['noRecord', 1]]);
  assert.equal(report.noRecordShare, 1);
  assert.equal(report.firstRead.whenFolderAdded, true);
  assert.equal(report.firstRead.characters, visible(TITLE + PASTED));
  assert.match(report.firstRead.at, /^\d{4}-\d{2}-\d{2}T/);
});

test('A file that first appears already written has no record of its words; later additions are the author\'s', async (t) => {
  const adel = mac(t, 'Adel');
  fs.writeFileSync(adel.file('memo.txt'), `${TITLE}\n`);
  await adel.save();
  fs.writeFileSync(adel.file('memo.txt'), `${TITLE}\n${ADDED}\n`);
  await adel.save();

  const [report] = (await checkDocuments(adel.application.authorship, [adel.file('memo.txt')])).files;

  assert.equal(shareOf(report, 'noRecord').characters, visible(TITLE));
  assert.equal(shareOf(report, 'author').characters, visible(ADDED));
  assert.equal(report.firstRead.whenFolderAdded, false);
  assert.deepEqual(report.authored.map((part) => part.text), [ADDED]);
});

test('A file an AI wrote whole is the AI\'s, with no word of a first reading left without a record', async (t) => {
  const adel = mac(t, 'Adel');
  adel.application.authorship.record({ kind: 'paste', agent: 'ChatGPT', tool: 'chatgpt.com', text: PASTED, hostApp: 'TextEdit' });
  fs.writeFileSync(adel.file('answer.txt'), `${PASTED}\n`);
  await adel.save();

  const [report] = (await checkDocuments(adel.application.authorship, [adel.file('answer.txt')])).files;

  assert.deepEqual(report.shares.map((share) => [share.owner, share.share]), [['ai', 1]]);
  assert.equal(report.firstRead, null);
});

test('The check route takes a path or several, and refuses a request without one', async (t) => {
  const returned = await returnedReport(t);
  const sam = mac(t, 'Sam');
  const received = sam.elsewhere('report.docx', returned);
  const memo = sam.elsewhere('memo.docx', docx([TITLE]));
  const check = await serve(sam);

  const one = await (await check({ path: received })).json();
  const both = await (await check({ paths: [received, memo] })).json();
  const missing = await check({ path: path.join(sam.sandbox, 'nowhere.docx') });
  const empty = await check({});

  assert.equal(one.files[0].record.by, 'Adel');
  assert.equal(one.files[0].shares.find((share) => share.owner === 'ai').name, 'ChatGPT');
  assert.deepEqual(both.files.map((file) => file.name), ['report.docx', 'memo.docx']);
  assert.equal(missing.status, 404);
  assert.equal(empty.status, 400);
});

test('A file that cannot be read for text is still listed, with what it says of itself', async (t) => {
  const sam = mac(t, 'Sam');
  const picture = sam.elsewhere('photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const [report] = (await checkDocuments(sam.application.authorship, [picture])).files;

  assert.equal(report.supported, false);
  assert.equal(report.record.state, 'none');
  assert.equal(report.characters, null);
  assert.deepEqual(report.shares, []);
});
