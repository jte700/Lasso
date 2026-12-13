import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApplication } from '../src/server.js';
import { importThreadAudio, threadAudioUrl } from '../src/dependencies/thread-audio.js';
import { offeredShareScopes } from '../src/sharing/object-share.js';

const actor = { displayName: 'Designer', actorType: 'HUMAN_SELF' };
const segment = { startMs: 120, endMs: 850, speaker: 'Alex', track: 'left', transcript: 'Increase clearance.',
  words: [{ text: 'Increase', startMs: 120, endMs: 430 }, { text: 'clearance.', startMs: 450, endMs: 840 }],
  summary: 'The team discussed the mounting hole.' };

function wave(sample = 128) {
  const data = Buffer.alloc(8044, sample);
  data.write('RIFF');
  data.writeUInt32LE(data.length - 8, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(8000, 28);
  data.writeUInt16LE(1, 32);
  data.writeUInt16LE(8, 34);
  data.write('data', 36);
  data.writeUInt32LE(8000, 40);
  return data;
}

function folder(t) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-audio-')));
  const root = path.join(temp, 'Engineering');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'review.wav'), wave());
  fs.writeFileSync(path.join(root, 'copy.wav'), wave());
  fs.writeFileSync(path.join(root, 'notes.md'), '# Action items\n\nReview the tolerance.');
  const config = { dataDir: path.join(temp, 'history'), apiToken: 'local-test', watchProjects: false };
  const app = createApplication(config);
  t.after(async () => { await app.close(); fs.rmSync(temp, { recursive: true, force: true }); });
  const { project } = app.timeline.importProject(root, actor, { watch: false });
  app.dependencies.ensureIndex(project.id);
  return { app, root, id: project.id, config, initial: project.currentSnapshotId };
}

test('Audio imports are scoped, searchable and immutable across corrections and restarts', async (t) => {
  const { app, id, config, initial } = folder(t);
  const deps = app.dependencies;
  const first = importThreadAudio(deps, id, 'review.wav', [segment]);
  const [source] = first.segments;
  assert.equal(first.changed, true);
  assert.equal(source.snapshotId, first.snapshot.id);
  assert.equal(source.valueText, segment.transcript);
  assert.equal(source.metadata.threadAudio.summaryOrigin, 'ai-generated');
  assert.deepEqual(source.metadata.threadAudio.words, segment.words);
  assert.equal(deps.search(id, 'clearance')[0].id, source.id);
  assert.equal(deps.objectsAt(id, initial).filter((o) => o.metadata.threadAudio).length, 0);
  assert.equal(deps.objectsAt(id).filter((o) => o.metadata.threadAudio).length, 1);
  assert.equal(importThreadAudio(deps, id, 'review.wav', [segment]).changed, false);
  const corrected = { ...segment, transcript: 'Increase the clearance.', words: [] };
  const [newSource] = importThreadAudio(deps, id, 'review.wav', [corrected]).segments;
  assert.equal(source.id, newSource.id);
  assert.notEqual(source.versionId, newSource.versionId);
  assert.equal(deps.objectsAt(id, source.snapshotId).find((o) => o.id === source.id).valueText, segment.transcript);
  assert.equal(app.timeline.snapshotFile(newSource.snapshotId, source.path).contentHash, source.contentHash);
  await app.close();
  const reopened = createApplication(config);
  try {
    assert.equal(reopened.dependencies.reindex(id, actor).changed, false);
    const [read] = reopened.dependencies.objectsAt(id).filter((o) => o.metadata.threadAudio);
    assert.equal(read.valueText, corrected.transcript);
    assert.equal(read.versionId, newSource.versionId);
    assert.equal(read.path, 'review.wav');
    const earlier = reopened.dependencies.extractDescriptors(first.snapshot).filter((o) => o.metadata.threadAudio);
    assert.equal(earlier.length, 1);
    assert.equal(earlier[0].value, segment.transcript);
  } finally {
    await reopened.close();
  }
});

test('Reject incomplete and malformed timing before changing the project', (t) => {
  const { app, id, initial } = folder(t);
  for (const invalid of [
    { startMs: null }, { endMs: undefined }, { startMs: 2.3 }, { startMs: -1 }, { endMs: 1001 },
    { startMs: 850 }, { transcript: '' }, { words: [{ text: 'word', startMs: 90, endMs: 350 }] },
    { words: [...segment.words].reverse() }, { track: -1 },
  ]) {
    assert.throws(() => importThreadAudio(app.dependencies, id, 'review.wav', [{ ...segment, ...invalid }]), { status: 400 });
  }
  assert.throws(() => importThreadAudio(app.dependencies, id, 'review.wav', [segment, segment]), { status: 400 });
  assert.throws(() => importThreadAudio(app.dependencies, id, 'notes.md', [segment]), { status: 404 });
  assert.equal(app.timeline.getProject(id).currentSnapshotId, initial);
});

test('Protected audio routes require exact pins and stream old bytes after an edit', async (t) => {
  const { app, id, root, initial } = folder(t);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const headers = { authorization: 'Bearer local-test' };
  const submit = () => fetch(base + '/api/projects/' + id + '/audio-transcript', { method: 'POST', headers,
    body: JSON.stringify({ expectedSnapshotId: initial, path: 'review.wav', segments: [segment] }) });
  const imported = await submit();
  assert.equal(imported.status, 201);
  const result = await imported.json();
  assert.equal((await submit()).status, 409);
  const [source] = app.dependencies.objectsAt(id).filter((o) => o.metadata.threadAudio);
  assert.equal(result.segments[0].id, source.id);
  assert.deepEqual(offeredShareScopes(source.path, source.anchor), []);
  assert.throws(() => app.objectShares.createShare({ projectId: id, objectId: source.id, versionId: source.versionId, actor }),
    { status: 422 });
  const url = base + threadAudioUrl(source);
  assert.ok(url.endsWith('#t=0.12,0.85'));
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url.replace(source.snapshotId, initial), { headers })).status, 404);
  const head = await fetch(url, { headers, method: 'HEAD' });
  assert.equal(head.headers.get('content-type'), 'audio/wav');
  assert.equal(head.headers.get('content-length'), String(wave().length));
  fs.writeFileSync(path.join(root, 'review.wav'), wave(100));
  app.timeline.capture(id, actor);
  assert.equal(app.dependencies.objectsAt(id).filter((o) => o.metadata.threadAudio).length, 0);
  const streamed = await fetch(url, { headers: { ...headers, range: 'bytes=44-55' } });
  assert.equal(streamed.status, 206);
  assert.deepEqual(Buffer.from(await streamed.arrayBuffer()), wave().subarray(44, 56));
  const [edited] = importThreadAudio(app.dependencies, id, 'review.wav', [segment]).segments;
  assert.notEqual(edited.id, source.id);
  assert.notEqual(edited.contentHash, source.contentHash);
});
