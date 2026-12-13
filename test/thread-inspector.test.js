import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApplication } from '../src/server.js';
import { linkThread } from '../src/dependencies/digital-thread.js';
import { renderInspectorPanel } from '../src/sharing/share-page.js';
import { bindThreadInspector } from '../public/thread-inspector.js';
import { bracketPart } from './fixtures/step-models.js';

const actor = { displayName: 'Reviewer', actorType: 'HUMAN_SELF' };
const pin = object => '/inspect?' + new URLSearchParams({
  object: object.id, version: object.versionId, snapshot: object.snapshotId,
});

test('Private inspector picks one of several equal bores and follows a pinned link in both directions', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-thread-inspector-'));
  const folder = path.join(temp, 'Project');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'Bracket.step'), bracketPart());
  fs.writeFileSync(path.join(folder, 'Inspection.csv'), 'Part,Diameter\nBracket,8.01\n');
  const app = createApplication({ dataDir: path.join(temp, 'history'), watchProjects: false, apiToken: 'test-token' });
  t.after(async () => { await app.close(); fs.rmSync(temp, { recursive: true, force: true }); });
  const { project } = app.timeline.importProject(folder, actor, { watch: false });
  const objects = app.dependencies.objectsAt(project.id);
  const overview = objects.find(object => object.anchor?.kind === 'cad-model');
  const holes = objects.filter(object => object.metadata.threadFeature?.diameter === 8);
  const cell = objects.find(object => object.anchor?.kind === 'table-cell' && object.anchor.column === 'Diameter');
  assert.ok(holes.length > 1 && cell && overview);
  const [hole] = holes;
  linkThread(app.dependencies, project.id, [{ dependent: hole, source: cell, type: 'validated_by',
    origin: 'inferred', confidence: .93, details: { stage: 'inspection', measured: 8.01, units: 'mm',
      errorMm: .002, reason: 'Original reading <script>bad()</script>' } }]);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const read = async (route, headers = { authorization: 'Bearer test-token' }) => {
    const response = await fetch(base + route, { headers });
    assert.equal(response.status, 200);
    return { headers: response.headers, html: await response.text() };
  };
  const model = await read(pin(overview));
  assert.match(model.html, /data-thread-picker/);
  for (const item of holes) {
    assert.ok(model.html.includes('data-model-feature="' + item.anchor.featureId + '"'));
    assert.ok(model.html.includes('data-feature="' + item.anchor.featureId + '"'));
  }
  const { html, headers } = await read(pin(hole));
  assert.match(headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((html.match(/data-feature="[^"]+"\s+selected/g) ?? []).length, 1);
  const highlighted = [...html.matchAll(/class="model-plan-element line context selected" [^>]*data-model-feature="([^"]+)"/g)];
  assert.deepEqual(highlighted.map(match => match[1]), [hole.anchor.featureId]);
  assert.match(html, /Inferred from STEP geometry/);
  assert.match(html, /validated by · Inferred · 93% confidence/);
  assert.match(html, /Measured 8.01 mm · Registration error 0.002 mm/);
  assert.match(html, /Original reading &lt;script&gt;/);
  assert.doesNotMatch(html, /<script>bad/);
  const link = html.match(/<a href="(\/inspect\?[^"]+)"/)[1].replaceAll('&amp;', '&');
  assert.equal(link, pin(cell) + '&related=1');
  const reverse = await read(link, { cookie: 'lasso_session=test-token' });
  assert.match(reverse.html, /Downstream dependencies/);
  assert.ok(reverse.html.includes((pin(hole) + '&related=1').replaceAll('&', '&amp;')));
  assert.match(reverse.html, /data-thread-back/);
  assert.doesNotMatch(reverse.html, /data-action="(?:open|unlink|share)"/);
  assert.equal(reverse.headers.get('x-lasso-shareable'), '0');
  assert.match(reverse.html, /<td class="[^"]*cited[^"]*"[^>]*>8.01/);

  const share = app.objectShares.createShare({ projectId: project.id, objectId: hole.id,
    versionId: hole.versionId, actor, accessScope: 'INDEXED' });
  const hidden = /data-thread-toggle|data-model-feature|Original reading|Inspection\.csv|thread-inspector\.js/;
  assert.doesNotMatch((await read('/d/' + share.token)).html, hidden);
  assert.doesNotMatch((await read(pin(hole) + '&share=' + share.token)).html, hidden);
  assert.doesNotMatch((await read(pin(hole), {})).html, hidden);
});

test('Inspector labels the timed original separately from the transcript and summary', () => {
  const audio = { startMs: 1200, endMs: 2200, speaker: 'Pat & Sam', track: 2,
    transcript: 'Increase clearance.', summary: 'Discussed dimensions.',
    words: [{ text: 'Increase', startMs: 1200, endMs: 1500 }, { text: 'clearance.', startMs: 1500, endMs: 2200 }],
    url: '/api/dependency-objects/audio01/audio?version=v1&snapshot=s1#t=1.2,2.2' };
  const thread = { node: { audio }, upstream: [], downstream: [], revisions: [], features: [] };
  const panel = () => renderInspectorPanel({ source: { label: 'Meeting', filename: 'Review.wav' } },
    'recording', { kind: 'audio', audio }, { thread });
  const html = panel();
  assert.match(html, /Original recording/);
  assert.match(html, /src="\/api\/dependency-objects\/audio01\/audio\?version=v1&amp;snapshot=s1#t=1.2,2.2"/);
  assert.match(html, /0:01.200–0:02.200 · Pat &amp; Sam · Track 2/);
  assert.match(html, /Transcript<\/h3><div>Increase clearance/);
  assert.match(html, /AI summary<\/h3><div>Discussed dimensions/);
  assert.match(html, /data-word-start="1.5"/);
  audio.url = 'https://example.com/audio';
  assert.doesNotMatch(panel(), /<audio|example\.com/);
});

test('The thread toggle switches views and the player honors the cited end even without fragment support', () => {
  const handlers = {};
  const bind = (event, run) => { handlers[event] = run; };
  const audio = { dataset: { start: '1.2', end: '2.2' }, currentTime: 0, paused: false, addEventListener: bind,
    pause() { this.paused = true; } };
  const details = { hidden: true }, preview = { hidden: false };
  const elements = { '[data-thread-toggle]': { addEventListener: bind, setAttribute() {} },
    '#thread-details': details, '#thread-preview': preview, '[data-thread-audio]': audio };
  const word = { dataset: { wordStart: '1.5' }, addEventListener: (_, run) => { handlers.word = run; } };
  const nativeAction = { removed: false, remove() { this.removed = true; } };
  bindThreadInspector({ querySelector: selector => elements[selector],
    querySelectorAll: selector => ({ '[data-word-start]': [word], '[data-action]': [nativeAction] })[selector] ?? [] });
  assert.ok(nativeAction.removed, 'browser views omit actions that require the native app');
  handlers.loadedmetadata();
  assert.equal(audio.currentTime, 1.2);
  handlers.word();
  assert.equal(audio.currentTime, 1.5);
  audio.currentTime = 2.25;
  handlers.timeupdate();
  assert.equal(audio.paused, true);
  assert.equal(audio.currentTime, 2.2);
  handlers.play();
  assert.equal(audio.currentTime, 1.2);
  handlers.click();
  assert.ok(!details.hidden && preview.hidden);
  handlers.click();
  assert.ok(details.hidden && !preview.hidden);
});

test('A pointer click selects the correct part and feature while orbit or pan leaves the citation alone', () => {
  const events = {}, visits = [];
  const wire = { dataset: { modelElement: 'Part B', modelFeature: 'hole' } };
  const picker = { options: ['Part A', 'Part B'].map((element, index) => ({
    value: '/inspect?object=' + index, dataset: { element, feature: 'hole' },
  })), addEventListener() {} };
  const svg = { querySelectorAll: () => [wire], addEventListener: (event, run) => { events[event] = run; } };
  const elements = { '[data-thread-picker]': picker, 'svg[data-interactive]': svg, '[data-thread-toggle]': { addEventListener() {} } };
  bindThreadInspector({
    querySelector: selector => elements[selector],
    location: { origin: 'http://localhost:4000', search: '?accent=%2300aa55', assign: target => visits.push(target.href) },
  });
  const event = { target: wire, button: 0, pointerId: 1, clientX: 10, clientY: 10 };
  events.pointerdown(event);
  events.pointermove({ ...event, clientX: 50 });
  events.pointerup(event);
  events.pointerdown({ ...event, shiftKey: true });
  events.pointerup(event);
  assert.deepEqual(visits, []);
  events.pointerdown(event);
  events.pointerup(event);
  assert.deepEqual(visits, ['http://localhost:4000/inspect?object=1&accent=%2300aa55']);
});
