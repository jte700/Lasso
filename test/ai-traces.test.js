// Marks for text no AI record explains, from what the file itself shows:
// links ChatGPT cited (it adds utm_source=chatgpt.com to them), and a block
// of words that appeared between two saves faster than anyone types. Each
// says only what is so, never that an AI wrote the words, and each can be
// switched off, as can unverified text.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readCarried } from '../src/provenance/carried-record.js';
import { readZip, writeZip } from '../src/dependencies/zip-archive.js';
import { docx, linkedDocx, mac, savedInWord } from './fixtures/word-documents.js';

const GUIDE = 'https://pumps.example.com/flow?utm_source=chatgpt.com';
const cited = (text = 'pump guide', link = GUIDE) => [['See the ', { text, link }, ' for flow rates.']];
const traces = (answer) => answer.traces.map((trace) => trace.text);

/** A paragraph of `count` words, none of them repeated from another. */
const words = (count, seed = 'word') => `${Array.from({ length: count }, (_, index) => `${seed}${index}`).join(' ')}.`;

/** The version a file had before its next save is taken as recorded `minutes` ago (Lasso's history itself cannot be rewritten). */
function madeAgo(computer, minutes) {
  computer.application.authorship.recordedAt = () => Date.now() - minutes * 60_000;
}

test('A link ChatGPT cited is marked in a Word document, with the address that says so', async (t) => {
  const adel = mac(t, 'Adel');
  fs.writeFileSync(adel.file('report.docx'), linkedDocx(cited()));
  await adel.save();

  const answer = adel.application.authorship.forPath(adel.file('report.docx'));

  assert.deepEqual(traces(answer), ['pump guide']);
  assert.equal(answer.traces[0].agent, 'ChatGPT');
  assert.equal(answer.traces[0].evidence, 'utm_source=chatgpt.com');
  assert.equal(answer.traces[0].host, 'pumps.example.com');
  assert.equal(answer.traces[0].prefix, 'See the ');
});

test('A link without ChatGPT\'s mark is not marked', async (t) => {
  const adel = mac(t, 'Adel');
  fs.writeFileSync(adel.file('report.docx'), linkedDocx(cited('pump guide', 'https://pumps.example.com/flow?utm_source=newsletter')));
  await adel.save();

  assert.deepEqual(traces(adel.application.authorship.forPath(adel.file('report.docx'))), []);
});

test('A ChatGPT link in a Markdown file is marked, and so is a received document\'s outside the folders', async (t) => {
  const adel = mac(t, 'Adel');
  fs.writeFileSync(adel.file('notes.md'), `# Pumps\n\nRead [the guide](${GUIDE}) first.\n`);
  await adel.save();
  const received = adel.elsewhere('report.docx', linkedDocx(cited()));

  assert.deepEqual(traces(adel.application.authorship.forPath(adel.file('notes.md'))), [`[the guide](${GUIDE})`]);
  assert.deepEqual(traces(adel.application.authorship.forPath(received)), ['pump guide']);
});

test('A ChatGPT link inside unverified words is named on them rather than marked twice', async (t) => {
  const adel = mac(t, 'Adel', { 'report.docx': docx(['Pump trial report']) });
  await adel.editInWord('report.docx', docx(['Pump trial report'], { savedBy: 'Adel' }));
  await adel.stamp();
  const sent = fs.readFileSync(adel.file('report.docx'));
  const withLink = linkedDocx([['Pump trial report'], ...cited()], { savedBy: 'Bob' });
  // Bob's Word keeps Adel's record: the record part is carried across into his save.
  const returned = savedInWord(sent, ['Pump trial report'], { savedBy: 'Bob' });
  const merged = keepParts(withLink, returned);

  fs.writeFileSync(adel.file('report.docx'), merged);
  await adel.save();

  const answer = adel.application.authorship.forPath(adel.file('report.docx'));
  assert.deepEqual(answer.unverified.map((part) => part.text), ['See the pump guide for flow rates.']);
  assert.deepEqual(answer.unverified[0].traces.map((trace) => trace.text), ['pump guide']);
  assert.deepEqual(traces(answer), []);
});

test('A block of words that appears faster than anyone types is marked as pasted at once', async (t) => {
  const adel = mac(t, 'Adel');
  fs.writeFileSync(adel.file('notes.md'), '# Pump trial\n');
  await adel.save();
  madeAgo(adel, 0.1);

  const block = words(60);
  fs.writeFileSync(adel.file('notes.md'), `# Pump trial\n\n${block}\n`);
  await adel.save();

  const answer = adel.application.authorship.forPath(adel.file('notes.md'));
  assert.deepEqual(answer.pastedAtOnce.map((part) => part.text), [block]);
  assert.equal(answer.pastedAtOnce[0].burst.words, 60);
  assert.ok(answer.pastedAtOnce[0].burst.seconds <= 7);
  assert.deepEqual(answer.spans, []);
});

test('Words added over minutes, as a person types them, are not', async (t) => {
  const adel = mac(t, 'Adel');
  fs.writeFileSync(adel.file('notes.md'), '# Pump trial\n');
  await adel.save();
  madeAgo(adel, 10);

  fs.writeFileSync(adel.file('notes.md'), `# Pump trial\n\n${words(60)}\n`);
  await adel.save();

  assert.deepEqual(adel.application.authorship.forPath(adel.file('notes.md')).pastedAtOnce, []);
});

test('Paragraphs moved within a file are not marked, and a few words at once are not either', async (t) => {
  const first = words(40, 'alpha');
  const second = words(40, 'beta');
  const adel = mac(t, 'Adel', { 'notes.md': `${first}\n\n${second}\n` });

  fs.writeFileSync(adel.file('notes.md'), `${second}\n\n${first}\n`);
  await adel.save();
  fs.writeFileSync(adel.file('notes.md'), `${second}\n\n${first}\n\nThe pump ran for six hours.\n`);
  await adel.save();

  assert.deepEqual(adel.application.authorship.forPath(adel.file('notes.md')).pastedAtOnce, []);
});

test('Words pasted from an AI app stay the AI\'s and are not also marked as pasted at once', async (t) => {
  const answer = words(40, 'flow');
  const adel = mac(t, 'Adel', { 'notes.md': '# Pump trial\n' });
  adel.application.authorship.record({ kind: 'paste', agent: 'ChatGPT', tool: 'chatgpt.com', text: answer });

  fs.writeFileSync(adel.file('notes.md'), `# Pump trial\n\n${answer}\n`);
  await adel.save();

  const found = adel.application.authorship.forPath(adel.file('notes.md'));
  assert.equal(found.spans.length, 1);
  assert.deepEqual(found.pastedAtOnce, []);
});

test('A Word document pasted into on this Mac is marked as pasted at once', async (t) => {
  const adel = mac(t, 'Adel', { 'report.docx': docx(['Pump trial report']) });
  const block = words(50, 'gauge');

  await adel.editInWord('report.docx', docx(['Pump trial report', block], { savedBy: 'Adel' }));

  const answer = adel.application.authorship.forPath(adel.file('report.docx'));
  assert.deepEqual(answer.pastedAtOnce.map((part) => part.text), [block]);
  assert.deepEqual(answer.unverified, []);
});

test('Each kind of mark for unrecorded text can be switched off, and Settings reads the switches', async (t) => {
  const adel = mac(t, 'Adel', { 'report.docx': docx(['Pump trial report']), 'notes.md': '# Pump trial\n' });
  const settings = adel.application.authorship.identity.update({ unverified: false, pastedAtOnce: false, chatgptLinks: false });
  assert.deepEqual([settings.unverified, settings.pastedAtOnce, settings.chatgptLinks], [false, false, false]);

  await adel.editInWord('report.docx', docx(['Pump trial report', 'The pump ran.'], { savedBy: 'Adel' }));
  await adel.stamp();
  fs.writeFileSync(adel.file('report.docx'), savedInWord(fs.readFileSync(adel.file('report.docx')), ['Pump trial report', 'The pump ran.', 'Bob was here.'], { savedBy: 'Bob' }));
  await adel.save();
  fs.writeFileSync(adel.file('notes.md'), `# Pump trial\n\nRead [the guide](${GUIDE}).\n\n${words(60)}\n`);
  await adel.save();

  const report = adel.application.authorship.forPath(adel.file('report.docx'));
  const notes = adel.application.authorship.forPath(adel.file('notes.md'));
  assert.equal(readCarried(fs.readFileSync(adel.file('report.docx'))), null);
  assert.deepEqual(report.unverified, []);
  assert.deepEqual(notes.traces, []);
  assert.deepEqual(notes.pastedAtOnce, []);

  const back = adel.application.authorship.identity.update({ unverified: true, pastedAtOnce: true, chatgptLinks: true });
  assert.deepEqual([back.unverified, back.pastedAtOnce, back.chatgptLinks], [true, true, true]);
  assert.deepEqual(traces(adel.application.authorship.forPath(adel.file('notes.md'))), [`[the guide](${GUIDE})`]);
});

/** The words and links of `from` in the package `carrier`, so the record `carrier` holds is kept, as Word keeps it. */
function keepParts(from, carrier) {
  const source = readZip(from);
  const replaced = new Set(['word/document.xml', 'word/_rels/document.xml.rels']);
  return writeZip([...readZip(carrier).values()].map((entry) => (replaced.has(entry.name) ? source.get(entry.name) : entry)));
}
