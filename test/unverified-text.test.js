// Text added to a Word document where no Lasso was recording is shown as
// unverified: Lasso cannot say whether a person or an AI wrote it, only that
// it was added after the last Lasso that held the document saw it. A save
// Word makes on this Mac is told apart from one that came from somewhere
// else by Word's owner file beside the document while it writes, or by the
// name Word saves under on this Mac. Nothing is guessed from the words.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readCarried } from '../src/provenance/carried-record.js';
import { sentencesOf } from '../src/provenance/unseen-text.js';
import { docx, mac, savedInWord } from './fixtures/word-documents.js';

const TITLE = 'Pump trial report';
const RAN = 'The pump ran for six hours.';
const ADDED = 'The flow held at 4.2 L/min throughout.';

const texts = (answer) => answer.unverified.map((part) => part.text);

/** Adel's report, written in Word on Adel's Mac and closed, so it carries what Adel's Lasso saw. */
async function adelsReport(t) {
  const adel = mac(t, 'Adel', { 'report.docx': docx([TITLE]) });
  await adel.editInWord('report.docx', docx([TITLE, RAN], { savedBy: 'Adel' }));
  await adel.stamp();
  return adel;
}

/** Bob, who has no Lasso, adds a sentence to the document Adel sent and saves it under his name. */
const bobAdds = (buffer) => savedInWord(buffer, [TITLE, RAN, ADDED], { savedBy: 'Bob' });

test('A Word document edited on this Mac carries what Lasso saw in it, though no AI wrote in it', async (t) => {
  const adel = await adelsReport(t);

  const carried = readCarried(fs.readFileSync(adel.file('report.docx')));

  assert.equal(carried.valid, true);
  assert.deepEqual(carried.payload.spans, []);
  assert.equal(carried.payload.seen.sentences.length, 2);
  assert.match(carried.payload.seen.salt, /^[0-9a-f]{16,}$/);
  assert.equal(JSON.stringify(carried.payload).includes(RAN), false);
});

test('Words added on a computer without Lasso are unverified when the document comes back over the old one', async (t) => {
  const adel = await adelsReport(t);

  fs.writeFileSync(adel.file('report.docx'), bobAdds(fs.readFileSync(adel.file('report.docx'))));
  await adel.save();

  const answer = adel.application.authorship.forPath(adel.file('report.docx'));
  assert.deepEqual(texts(answer), [ADDED]);
  assert.equal(answer.unverified[0].arrival.savedBy, 'Bob');
  assert.deepEqual(answer.spans, []);
});

test('A document that comes back under another name shows what was added since the sender\'s Lasso saw it', async (t) => {
  const adel = await adelsReport(t);
  const returned = bobAdds(fs.readFileSync(adel.file('report.docx')));

  const outside = adel.application.authorship.forPath(adel.elsewhere('report (1).docx', returned));
  const sam = mac(t, 'Sam');
  const atSam = sam.application.authorship.forPath(sam.elsewhere('report.docx', returned));

  assert.deepEqual(texts(outside), [ADDED]);
  assert.equal(outside.unverified[0].arrival.after, 'Adel');
  assert.equal(outside.unverified[0].arrival.savedBy, 'Bob');
  assert.deepEqual(texts(atSam), [ADDED]);
  assert.equal(atSam.unverified[0].arrival.afterYou, false);
});

test('A returned document saved into a followed folder under a new name shows the same', async (t) => {
  const adel = await adelsReport(t);

  fs.writeFileSync(adel.file('report (1).docx'), bobAdds(fs.readFileSync(adel.file('report.docx'))));
  await adel.save();

  assert.deepEqual(texts(adel.application.authorship.forPath(adel.file('report (1).docx'))), [ADDED]);
});

test('Words typed on this Mac in Word are never unverified', async (t) => {
  const adel = await adelsReport(t);

  await adel.editInWord('report.docx', bobAdds(fs.readFileSync(adel.file('report.docx'))));

  assert.deepEqual(texts(adel.application.authorship.forPath(adel.file('report.docx'))), []);
});

test('A save Word made under the name this Mac saves with is this Mac\'s, though Word closed before Lasso heard it', async (t) => {
  const adel = await adelsReport(t);
  const typed = savedInWord(fs.readFileSync(adel.file('report.docx')), [TITLE, RAN, ADDED], { savedBy: 'Adel' });

  fs.writeFileSync(adel.file('report.docx'), typed);
  await adel.save();

  assert.deepEqual(texts(adel.application.authorship.forPath(adel.file('report.docx'))), []);
});

test('Unverified words stay unverified through later edits here, and the record Lasso writes leaves them out of what it saw', async (t) => {
  const adel = await adelsReport(t);
  fs.writeFileSync(adel.file('report.docx'), bobAdds(fs.readFileSync(adel.file('report.docx'))));
  await adel.save();

  const note = 'Adel checked the gauge.';
  await adel.editInWord('report.docx', savedInWord(fs.readFileSync(adel.file('report.docx')), [TITLE, note, RAN, ADDED], { savedBy: 'Adel' }));
  await adel.stamp();

  assert.deepEqual(texts(adel.application.authorship.forPath(adel.file('report.docx'))), [ADDED]);
  const sam = mac(t, 'Sam');
  const atSam = sam.application.authorship.forPath(sam.elsewhere('report.docx', fs.readFileSync(adel.file('report.docx'))));
  assert.deepEqual(texts(atSam), [ADDED]);
});

test('A document from someone else with no record and no earlier version here marks nothing', async (t) => {
  const adel = mac(t, 'Adel');

  fs.writeFileSync(adel.file('contract.docx'), docx(['Terms of sale.', 'Payment is due in 30 days.'], { savedBy: 'Bob' }));
  await adel.save();

  assert.deepEqual(texts(adel.application.authorship.forPath(adel.file('contract.docx'))), []);
});

test('An AI\'s words a returned document carries stay the AI\'s, and only the rest is unverified', async (t) => {
  const pasted = 'The pump held a steady flow for six hours.';
  const adel = mac(t, 'Adel', { 'report.docx': docx([TITLE]) });
  adel.application.authorship.record({ kind: 'paste', agent: 'ChatGPT', tool: 'chatgpt.com', text: pasted, hostApp: 'Microsoft Word' });
  await adel.editInWord('report.docx', docx([TITLE, pasted], { savedBy: 'Adel' }));
  await adel.stamp();

  const returned = savedInWord(fs.readFileSync(adel.file('report.docx')), [TITLE, pasted, ADDED], { savedBy: 'Bob' });
  const sam = mac(t, 'Sam');
  const answer = sam.application.authorship.forPath(sam.elsewhere('report.docx', returned));

  assert.deepEqual(answer.spans.map((span) => span.text), [pasted]);
  assert.deepEqual(texts(answer), [ADDED]);
});

test('The Mac app is told of unverified words by the same route that names an AI\'s', async (t) => {
  const adel = await adelsReport(t);
  fs.writeFileSync(adel.file('report.docx'), bobAdds(fs.readFileSync(adel.file('report.docx'))));
  await adel.save();
  await new Promise((resolve) => adel.application.server.listen(0, '127.0.0.1', resolve));
  const { port } = adel.application.server.address();

  const response = await fetch(`http://127.0.0.1:${port}/api/ai-authorship?path=${encodeURIComponent(adel.file('report.docx'))}`);
  const answer = await response.json();

  assert.equal(answer.found, true);
  assert.deepEqual(answer.unverified.map((part) => part.text), [ADDED]);
  assert.equal(answer.unverified[0].lineStart, 3);
});

test('Sentences end at their stops, and space between them belongs to neither', () => {
  const text = 'The pump ran. It held! Did it?\nA line with no stop';

  const found = sentencesOf(text).map((sentence) => text.slice(sentence.s, sentence.e));

  assert.deepEqual(found, ['The pump ran.', 'It held!', 'Did it?', 'A line with no stop']);
});
