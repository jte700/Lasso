// Record only: for someone who wants their AI writing recorded and their Word
// documents signed, so the people they send them to see which words an AI
// wrote and which they wrote, but who does not want suggestions. Folders are
// still followed and their history kept, and AI writing is still recorded,
// but nothing is read into the index that suggestions come from.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readCarried } from '../src/provenance/carried-record.js';
import { docx, mac, savedInWord } from './fixtures/word-documents.js';

const PASTED = 'The pump held a steady flow for six hours.';

const indexed = (computer) => {
  const project = computer.application.timeline.getProject(computer.project.id);
  return Boolean(computer.application.dependencies.indexState(project.currentSnapshotId)?.indexed);
};

test('Record only keeps a folder\'s history and AI record but reads nothing into the index', async (t) => {
  const bob = mac(t, 'Bob', { 'report.docx': docx(['Pump trial report']) });
  bob.application.authorship.identity.update({ recordOnly: true });
  bob.application.authorship.record({ kind: 'paste', agent: 'ChatGPT', tool: 'chatgpt.com', text: PASTED, hostApp: 'Microsoft Word' });

  await bob.editInWord('report.docx', docx(['Pump trial report', PASTED], { savedBy: 'Bob' }));
  await bob.stamp();
  bob.application.dependencies.ensureIndex(bob.project.id);

  assert.equal(indexed(bob), false);
  assert.equal(bob.application.timeline.listEvents(bob.project.id).length, 3);
  const carried = readCarried(fs.readFileSync(bob.file('report.docx')));
  assert.equal(carried.valid, true);
  assert.deepEqual(carried.payload.spans.map((span) => span.text), [PASTED]);
});

test('Words written on a record-only Mac are seen, not unverified, when the document comes back', async (t) => {
  const adel = mac(t, 'Adel', { 'report.docx': docx(['Pump trial report']) });
  await adel.editInWord('report.docx', docx(['Pump trial report'], { savedBy: 'Adel' }));
  await adel.stamp();
  const bob = mac(t, 'Bob');
  bob.application.authorship.identity.update({ recordOnly: true });

  fs.writeFileSync(bob.file('report.docx'), fs.readFileSync(adel.file('report.docx')));
  await bob.save();
  await bob.editInWord('report.docx', savedInWord(fs.readFileSync(bob.file('report.docx')), ['Pump trial report', 'Bob checked the gauge.'], { savedBy: 'Bob' }));
  await bob.stamp();
  fs.writeFileSync(adel.file('report.docx'), fs.readFileSync(bob.file('report.docx')));
  await adel.save();

  const answer = adel.application.authorship.forPath(adel.file('report.docx'));
  assert.deepEqual(answer.unverified, []);
  assert.equal(readCarried(fs.readFileSync(adel.file('report.docx'))).signer.name, 'Bob');
});

test('Turning record only off lets the folder be indexed again, and the switch is read through the record settings', async (t) => {
  const bob = mac(t, 'Bob', { 'notes.md': '# Pump trial\n\nThe pump ran for six hours.\n' });
  assert.equal(bob.application.authorship.identity.settings().recordOnly, false);
  bob.application.authorship.identity.update({ recordOnly: true });
  fs.writeFileSync(bob.file('notes.md'), '# Pump trial\n\nThe pump ran for seven hours.\n');
  await bob.save();
  bob.application.dependencies.ensureIndex(bob.project.id);
  assert.equal(indexed(bob), false);

  const settings = bob.application.authorship.identity.update({ recordOnly: false });
  bob.application.dependencies.ensureIndex(bob.project.id);

  assert.equal(settings.recordOnly, false);
  assert.equal(indexed(bob), true);
});
