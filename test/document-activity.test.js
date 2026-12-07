// Check a Document's Activity: what happened to a document, newest first,
// each with when and who. A file in a followed folder lists its saves, each
// AI's write (with the prompt and tool, and how much of it is still there),
// the folder's first reading and words no record explains; a Word document
// from another Mac lists what its record says and what Word says of it.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { checkDocuments } from '../src/provenance/document-check.js';
import { MOST_ACTIVITY_SAVES } from '../src/provenance/document-activity.js';
import { appendToSpool, spoolLine } from '../src/cli/ai-hook.js';
import { docx, mac, savedInWord } from './fixtures/word-documents.js';

const TITLE = 'Pump trial report';
const PASTED = 'The pump held a steady flow for six hours.';
const ADDED = 'The flow held at 4.2 L/min throughout.';
const CLAUDE = 'The pressure stayed under 3 bar.';

const visible = (text) => text.replace(/\s+/g, '').length;
const kinds = (report) => report.activity.map((event) => event.kind);
const check = async (computer, file) => (await checkDocuments(computer.application.authorship, [file])).files[0];

/** Claude Code's Edit tool writing `content` to `file`, as its hooks report it, after the person's prompt. */
async function claudeWrites(computer, file, content, prompt) {
  const library = computer.application.config.dataDir;
  const hook = async (input) => {
    const line = await spoolLine({ session_id: 'session-1', cwd: computer.root, ...input }, { library });
    if (line) appendToSpool(library, line);
  };
  await hook({ hook_event_name: 'UserPromptSubmit', prompt });
  const call = { tool_name: 'Edit', tool_use_id: crypto.randomUUID(), tool_input: { file_path: file } };
  await hook({ hook_event_name: 'PreToolUse', ...call });
  fs.writeFileSync(file, content);
  await hook({ hook_event_name: 'PostToolUse', ...call });
}

function assertNewestFirst(report) {
  const times = report.activity.filter((event) => event.at).map((event) => Date.parse(event.at));
  for (let index = 1; index < times.length; index += 1) assert.ok(times[index - 1] >= times[index], 'listed newest first');
}

test('A followed file lists its saves, the AI\'s write with what it was asked, and its first reading, newest first', async (t) => {
  const adel = mac(t, 'Adel', { 'notes.txt': `${TITLE}\n` });
  adel.application.authorship.record({ kind: 'paste', agent: 'ChatGPT', tool: 'chatgpt.com', text: PASTED, hostApp: 'TextEdit' });
  fs.writeFileSync(adel.file('notes.txt'), `${TITLE}\n${PASTED}\n`);
  await adel.save();
  fs.writeFileSync(adel.file('notes.txt'), `${TITLE}\n${PASTED}\n${ADDED}\n`);
  await adel.save();

  const report = await check(adel, adel.file('notes.txt'));

  assert.deepEqual([...kinds(report)].sort(), ['ai', 'firstRead', 'save', 'save']);
  assertNewestFirst(report);
  const [latest] = report.activity;
  assert.equal(latest.kind, 'save');
  assert.deepEqual(latest.actor, { name: 'Adel', type: 'HUMAN_SELF' });
  assert.deepEqual(latest.lines, { added: 1, removed: 0 });
  const ai = report.activity.find((event) => event.kind === 'ai');
  assert.equal(ai.mark.agent.name, 'ChatGPT');
  assert.equal(ai.mark.kind, 'paste');
  assert.equal(ai.mark.hostApp, 'TextEdit');
  assert.equal(ai.mark.kept, ai.mark.written);
  assert.ok(ai.mark.kept > 0);
  const first = report.activity.at(-1);
  assert.equal(first.kind, 'firstRead');
  assert.equal(first.stillUnrecorded, visible(TITLE));
  assert.equal(report.activityEarlier, 0);
});

test('Claude Code\'s edit is one event, with the prompt, the tool and who asked, not also a save', async (t) => {
  const adel = mac(t, 'Adel', { 'notes.md': `${TITLE}\n` });
  await claudeWrites(adel, adel.file('notes.md'), `${TITLE}\n${CLAUDE}\n`, 'Add the pressure');
  await adel.save();

  const report = await check(adel, adel.file('notes.md'));

  assert.deepEqual(kinds(report), ['ai', 'firstRead']);
  const { mark } = report.activity[0];
  assert.deepEqual([mark.agent.name, mark.kind, mark.tool, mark.prompt], ['Claude', 'edit', 'Claude Code', 'Add the pressure']);
  assert.equal(mark.askedBy.name, 'Adel');
  assert.ok(mark.kept >= visible(CLAUDE) && mark.written >= mark.kept);
});

test('An AI\'s write whose words were taken out since is still listed, with none of it kept', async (t) => {
  const adel = mac(t, 'Adel', { 'notes.txt': `${TITLE}\n` });
  adel.application.authorship.record({ kind: 'paste', agent: 'ChatGPT', tool: 'chatgpt.com', text: PASTED, hostApp: 'TextEdit' });
  fs.writeFileSync(adel.file('notes.txt'), `${TITLE}\n${PASTED}\n`);
  await adel.save();
  fs.writeFileSync(adel.file('notes.txt'), `${TITLE}\n`);
  await adel.save();

  const report = await check(adel, adel.file('notes.txt'));

  assert.deepEqual(report.marks, []);
  const ai = report.activity.find((event) => event.kind === 'ai');
  assert.equal(ai.mark.agent.name, 'ChatGPT');
  assert.equal(ai.mark.kept, 0);
  assert.ok(ai.mark.written > 0);
  assert.deepEqual(report.activity[0].lines, { added: 0, removed: 1 });
});

test('A Word document from another Mac lists its record\'s AI write, the signing, and the save that added words no record explains', async (t) => {
  const adel = mac(t, 'Adel', { 'report.docx': docx([TITLE]) });
  adel.application.authorship.record({ kind: 'paste', agent: 'ChatGPT', tool: 'chatgpt.com', text: PASTED, hostApp: 'Microsoft Word' });
  fs.writeFileSync(adel.file('report.docx'), docx([TITLE, PASTED], { savedBy: 'Adel' }));
  await adel.save();
  await adel.stamp();
  const returned = savedInWord(fs.readFileSync(adel.file('report.docx')), [TITLE, PASTED, ADDED], { savedBy: 'Bob' });
  const sam = mac(t, 'Sam');

  const report = await check(sam, sam.elsewhere('report.docx', returned));

  assert.deepEqual(kinds(report), ['wordSave', 'signed', 'ai', 'created']);
  const [saved, signed, ai, created] = report.activity;
  assert.equal(saved.by, 'Bob');
  assert.equal(saved.unverified.characters, visible(ADDED));
  assert.equal(saved.unverified.after, 'Adel');
  assert.deepEqual([signed.by, signed.you, signed.valid], ['Adel', false, true]);
  assert.equal(ai.mark.agent.name, 'ChatGPT');
  assert.equal(ai.mark.recordedBy.name, 'Adel');
  assert.equal(created.by, 'Adel');
});

test('A document with no record lists only what Word says of it, and a picture lists nothing', async (t) => {
  const sam = mac(t, 'Sam');
  const memo = sam.elsewhere('memo.docx', docx([TITLE], { savedBy: 'Bob' }));
  const picture = sam.elsewhere('photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const [report, unread] = (await checkDocuments(sam.application.authorship, [memo, picture])).files;

  assert.deepEqual(kinds(report), ['wordSave', 'created']);
  assert.equal(report.activity[0].by, 'Bob');
  assert.equal(report.activity[0].unverified, undefined);
  assert.deepEqual(unread.activity, []);
});

test('A file saved more often than a report lists keeps the newest saves and its first reading, and counts the rest', async (t) => {
  const adel = mac(t, 'Adel', { 'log.txt': 'Line 0\n' });
  const lines = ['Line 0'];
  for (let index = 1; index <= MOST_ACTIVITY_SAVES + 4; index += 1) {
    lines.push(`Line ${index}`);
    fs.writeFileSync(adel.file('log.txt'), `${lines.join('\n')}\n`);
    await adel.save();
  }

  const report = await check(adel, adel.file('log.txt'));

  assert.equal(report.activity.length, MOST_ACTIVITY_SAVES);
  assert.equal(report.activity.at(-1).kind, 'firstRead');
  assert.equal(report.activityEarlier, 5);
});

test('Each save and each AI write names the change it made, which opens to the lines it added and removed', async (t) => {
  const adel = mac(t, 'Adel', { 'notes.md': `${TITLE}\n` });
  await claudeWrites(adel, adel.file('notes.md'), `${TITLE}\n${CLAUDE}\n`, 'Add the pressure');
  await adel.save();
  fs.writeFileSync(adel.file('notes.md'), `${TITLE}\n${ADDED}\n`);
  await adel.save();

  const report = await check(adel, adel.file('notes.md'));
  const opened = (event) => adel.application.loop.change({ id: event.changeId });

  const [saved, ai, first] = report.activity;
  assert.deepEqual([saved.kind, ai.kind, first.kind], ['save', 'ai', 'firstRead']);
  const lines = (detail, kind) => detail.lines.hunks.flatMap((hunk) => hunk.lines).filter((line) => line.kind === kind).map((line) => line.text);
  assert.deepEqual(lines(opened(saved), 'add'), [ADDED]);
  assert.deepEqual(lines(opened(saved), 'remove'), [CLAUDE]);
  assert.deepEqual(lines(opened(ai), 'add'), [CLAUDE]);
  assert.equal(opened(first).path, 'notes.md');
});
