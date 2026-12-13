import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createApplication } from '../src/server.js';
import { linkThread } from '../src/dependencies/digital-thread.js';
import { associateRecords } from '../src/dependencies/thread-records.js';
import { createThreadFixture, files, registration } from '../scripts/digital-thread-fixture.mjs';

const pin = ({ id, versionId, snapshotId }) => ({ id, versionId, snapshotId });
const actor = { displayName: 'Reviewer', actorType: 'HUMAN_SELF' };

async function demo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-thread-test-'));
  const root = path.join(dir, 'Demo');
  const app = createApplication({ dataDir: path.join(dir, 'data'), watchProjects: false, syncConnections: false, apiToken: 'local' });
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const fixture = createThreadFixture(app, root);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const headers = { authorization: 'Bearer local', 'content-type': 'application/json' };
  async function post(route, body, status = 200, auth = headers) {
    const response = await fetch(base + '/api/projects/' + fixture.project.id + '/digital-thread/' + route,
      { method: 'POST', headers: auth, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result.error));
    return result;
  }
  return { ...fixture, app, root, post, get: route => fetch(base + route, { headers }) };
}

test('A changed STEP bore resolves to exact records, pinned audio and the previous geometry in the local API', async t => {
  const f = await demo(t);
  const { hole, post, get, before, snapshotId, decision } = f;
  await post('query', {}, 401, {});
  await post('query', {}, 403, { 'sec-fetch-site': 'cross-site' });
  const selected = await post('query', { kind: 'hole', text: '8.5' });
  assert.deepEqual(selected.nodes.map(item => item.id), [hole.id]);
  const comparison = await post('query', { operation: 'compare_geometry_revisions', path: files.model, beforeSnapshotId: before });
  const changes = comparison.matches.filter(match => match.status === 'modified');
  assert.equal(comparison.matches.length, 5);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].beforeId, hole.id);
  assert.equal(changes[0].afterId, hole.id);
  assert.deepEqual(changes[0].changes.diameter, { before: 8, after: 8.5, units: 'mm' });
  assert.equal(changes[0].faceCorrespondence.topology, 'split');
  const result = await post('query', { operation: 'get_feature_provenance', ...pin(hole) });
  assert.equal(result.node.modality, '3d');
  assert.ok(result.node.assetId);
  assert.equal(result.node.assetId, result.revisions[0].assetId);
  assert.equal(result.revisions[0].feature.diameter, 8);
  assert.equal(result.needsReview, false);
  const formula = result.upstream.find(item => item.node.kind === 'formula').node;
  assert.equal(formula.anchor.sheet, 'Fit');
  assert.equal(formula.anchor.rowIndex, 2);
  assert.equal(formula.anchor.columnIndex, 3);
  assert.equal(formula.valueText, '8.5');
  const measured = result.downstream.find(item => item.node.label === 'QA-17');
  assert.equal(measured.edge.origin, 'inferred');
  assert.equal(measured.edge.details.measured, 8.51);
  assert.deepEqual(measured.edge.details.matrix, registration.matrix);
  assert.equal(measured.edge.details.registrationUnits, 'cm');
  assert.equal(measured.edge.details.units, 'mm');
  assert.equal(measured.edge.details.occurrence, 'Bracket-001');
  const op = result.downstream.find(item => item.node.label === 'OP-17').edge;
  assert.equal(op.details.endMs - op.details.startMs, 3500);
  assert.equal(op.details.start, '2026-01-05T09:00:01-05:00');
  const retried = await post('associate', { snapshotId, ...files, registration });
  assert.deepEqual(retried.linkIds, f.observations.linkIds);
  assert.deepEqual(retried.results.map(item => item.status), ['matched', 'matched', 'matched', 'invalid']);
  const transcript = await post('query', { operation: 'retrieve_audio_segment', path: 'Review.wav', atMs: 2209 });
  assert.equal(transcript.nodes.length, 1);
  assert.equal(transcript.nodes[0].id, decision.id);
  const { audio } = transcript.nodes[0];
  const base = 'http://127.0.0.1:' + f.app.server.address().port;
  const privateView = await fetch(base + transcript.nodes[0].inspect);
  assert.equal(privateView.status, 404);
  assert.doesNotMatch(await privateView.text(), /coating/);
  const wrongSnapshot = transcript.nodes[0].inspect.replace(snapshotId, before) + '&related=1';
  assert.equal((await get(wrongSnapshot)).status, 404);
  assert.match(audio.transcript, /coating/);
  assert.match(audio.url, /#t=2.209,8.359$/);
  const playback = await get(audio.url);
  assert.equal(playback.status, 200);
  assert.deepEqual(Buffer.from(await playback.arrayBuffer()), fs.readFileSync(path.join(f.root, 'Review.wav')));
  assert.equal((await post('query', { operation: 'retrieve_audio_segment', path: 'Review.wav', atMs: 8359 })).total, 0);
  await post('query', { operation: 'retrieve_audio_segment', ...pin(decision), atMs: 100 }, 400);
  const back = await post('query', { operation: 'find_affected_features', ...pin(decision) });
  assert.ok(back.nodes.some(node => node.id === hole.id));
  assert.ok(!back.nodes.some(node => node.label === 'T-02'));
  for (const { node } of [...result.upstream, ...result.downstream]) {
    const page = await get(node.inspect);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes(hole.id), node.path + ' should link back to the same feature');
  }
});

test('A reworded requirement flags the transitive dependents without rebinding the old claim or modifying CAD', async t => {
  const f = await demo(t);
  const { root, hole, requirement, post, get } = f;
  const model = path.join(root, files.model), bytes = fs.readFileSync(model);
  const after = f.editRequirement();
  const affected = await post('query', { operation: 'find_affected_features', ...pin(requirement) });
  assert.deepEqual(affected.nodes.filter(item => item.needsReview).map(item => item.path).sort(),
    ['Bracket.step', 'Clearance.xlsx', 'Inspection.csv', 'Operations.csv', 'Process plan.md', 'Telemetry.csv']);
  const newText = after.atPath('Requirements.md').find(item => item.anchor?.kind === 'text-excerpt');
  assert.notEqual(newText.id, requirement.id);
  const changed = await post('query', { operation: 'find_affected_features', id: newText.id });
  assert.equal(changed.earlierCitations[0].id, requirement.id);
  assert.equal(changed.edges.length, 0);
  const inspected = await post('query', { operation: 'get_feature_provenance', id: hole.id });
  assert.equal(inspected.needsReview, true);
  assert.equal(inspected.upstream.find(item => item.node.id === requirement.id).node.valueText, requirement.valueText);
  assert.deepEqual(inspected.upstream.filter(item => item.edge.sourceChanged).map(item => item.node.id), [requirement.id]);
  assert.match(await (await get(inspected.node.inspect)).text(), /Review required/);
  assert.deepEqual((await post('query', { kind: 'hole' })).nodes.filter(node => node.needsReview).map(n => n.id), [hole.id]);
  assert.deepEqual(fs.readFileSync(model), bytes);
});

test('Manual links are version-checked, atomic and distinct from inferred evidence', async t => {
  const { post, hole, plan, decision, app, project, snapshotId } = await demo(t);
  const body = { type: 'influenced_by', dependent: pin(plan), source: pin(decision), reason: 'Discussion' };
  const created = await post('link', { ...body, origin: 'deterministic' }, 201);
  assert.deepEqual(await post('link', body, 201), created);
  await post('link', { ...body, reason: 'Contradictory entry' }, 409);
  await post('link', { ...body, source: { ...pin(decision), versionId: plan.versionId } }, 404);
  await post('link', { ...body, source: pin(plan) }, 400);
  const trace = await post('query', pin(plan));
  assert.equal(trace.edges.find(edge => edge.id === created.linkId).origin, 'manual');
  const count = () => app.db.prepare('SELECT count(*) AS n FROM provenance_links').get().n;
  const before = count();
  assert.throws(() => linkThread(app.dependencies, project.id, [
    { type: 'referenced_by', dependent: hole, source: plan },
    { type: 'unknown', dependent: plan, source: decision },
  ]));
  assert.equal(count(), before);
  assert.throws(() => linkThread(app.dependencies, 'another-folder', [body]), /unavailable/);
  await post('associate', { snapshotId, ...files, registration: { ...registration, uncertaintyMm: 0.007 } }, 409);
  assert.equal(count(), before);
});

test('An invalid CSV row, unknown part or mismatched registration cannot create evidence', async t => {
  const f = await demo(t);
  const file = path.join(f.root, 'Other.csv');
  const associate = text => {
    fs.writeFileSync(file, text);
    f.app.timeline.capture(f.project.id, actor, { source: 'EXPLICIT_CHECKPOINT' });
    const snapshotId = f.app.timeline.getProject(f.project.id).currentSnapshotId;
    f.app.dependencies.ensureIndex(f.project.id, snapshotId);
    return associateRecords(f.app.dependencies, f.project.id, { model: files.model, execution: 'Other.csv', registration, snapshotId });
  };
  const header = 'record,occurrence,part,kind,x,y,z,operation,start,end\n';
  const sample = 'RUN-01,Unit1,Bracket,hole,1.5,3,0.5,Finish,2026-01-05T14:00:00Z,2026-01-05T14:01:00Z\n';
  const bad = associate(header + sample.replace('2026-01-05T14:00:00Z', '')
    + sample.replace('01,Unit1,Bracket', '02,Unit1,Other') + sample.replace('01,Unit1,', '03,Unit1,').replace('1.5,3', '15,30'));
  assert.deepEqual(bad.results.map(result => result.status), ['invalid', 'unmatched', 'unmatched']);
  assert.equal(bad.linkIds.length, 0);
  assert.throws(() => associate(header.replace(',x,', ',x,x,') + sample.replace('1.5,', '1.5,0,')), /Duplicate CSV column/);
});
