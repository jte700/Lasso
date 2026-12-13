// Run against a new library, never the desktop user's existing index.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createApplication } from '../src/server.js';
import { BRACKET } from '../test/fixtures/step-models.js';
import { createThreadFixture } from './digital-thread-fixture.mjs';

const serve = process.argv.includes('--serve');
const keep = process.argv.includes('--keep');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-thread-'));
const dataDir = path.join(folder, 'history');
const app = createApplication({ dataDir, watchProjects: false, syncConnections: false, apiToken: '', port: 0 });
const rounded = value => Number(value.toFixed(4));

function measure(fixture) {
  const { view, hole, comparison, requirement, indexingMs, linkMs, editRequirement } = fixture;
  const expected = new Set(BRACKET.holes.map(item => [...item.center, 5].join(',')));
  const correct = comparison.matches.filter(match => match.before.center.join(',') === match.after.center.join(',')
    && expected.delete(match.before.center.join(','))).length;
  const modified = comparison.matches.filter(match => match.status === 'modified');
  assert.equal(modified.length, 1);
  assert.equal(modified[0].afterId, hole.id);
  assert.deepEqual(modified[0].changes.diameter, { before: 8, after: 8.5, units: 'mm' });
  assert.equal(modified[0].faceCorrespondence.topology, 'split');
  const thread = view.inspect(hole);
  assert.equal(thread.needsReview, false);
  const decision = thread.upstream.find(item => item.node.kind === 'audio').node.audio;
  const operation = thread.downstream.find(item => item.node.label === 'OP-17').edge.details;
  const inspection = thread.downstream.find(item => item.node.label === 'QA-17').edge.details;
  const run = () => app.terminal.graph.digitalThread(fixture.project.id).trace(hole);
  const expectedPaths = ['Requirements.md', 'Clearance.xlsx', 'Review.wav', 'Process plan.md', 'Operations.csv', 'Inspection.csv', 'Telemetry.csv'];
  const retrieved = run().nodes.filter(node => node.id !== hole.id);
  const durations = [];
  for (let i = 0; i < 50; i++) {
    const start = performance.now();
    run();
    durations.push(performance.now() - start);
  }
  durations.sort((a, b) => a - b);
  const after = editRequirement();
  const impact = after.impact(requirement).nodes.filter(item => item.needsReview);
  const expectedReview = ['Clearance.xlsx', 'Bracket.step', 'Process plan.md', 'Operations.csv', 'Inspection.csv', 'Telemetry.csv'];
  const checks = [...expectedReview.map(file => impact.some(item => item.path === file)),
    ...after.features(hole.path).filter(item => item.id !== hole.id).map(item => !after.node(item).needsReview),
    !after.node(fixture.decision).needsReview];
  assert.deepEqual(impact.map(node => node.path).sort(), [...expectedReview].sort());
  assert.deepEqual(retrieved.map(node => node.path).sort(), [...expectedPaths].sort());
  assert.equal(after.get(hole.id).contentHash, hole.contentHash);
  assert.equal(correct, BRACKET.holes.length);
  assert.ok(checks.every(Boolean));

  // Logical payload, excluding row headers, indexes, and shared original
  // blobs. The fixture contains no pre-existing timeline links.
  const payload = (table, where = '1') => {
    const columns = app.db.prepare('PRAGMA table_info(' + table + ')').all().map(row => 'coalesce(octet_length(' + row.name + '),0)');
    return app.db.prepare('SELECT sum(' + columns.join('+') + ') AS bytes FROM ' + table + ' WHERE ' + where).get().bytes ?? 0;
  };
  const component = "json_type(metadata_json,'$.threadFeature') IS NOT NULL OR json_type(metadata_json,'$.threadAudio') IS NOT NULL";
  const storageBytes = payload('digital_thread_edges') + payload('provenance_links') + payload('thread_audio_imports')
    + payload('thread_audio_segments') + payload('scientific_object_versions', component)
    + payload('scientific_objects', 'id IN (SELECT object_id FROM scientific_object_versions WHERE ' + component + ')');
  return {
    change: modified[0].changes.diameter, reason: decision.transcript,
    recording: { path: 'Review.wav', startMs: decision.startMs, endMs: decision.endMs },
    operation: { name: operation.operation, start: operation.start, end: operation.end },
    inspection: { value: inspection.measured, units: inspection.units, reportedResult: inspection.result },
    review: impact.map(node => node.path).sort(),
    metrics: {
      features: { correct, predicted: comparison.matches.length, expected: BRACKET.holes.length,
        precision: correct / comparison.matches.length, recall: correct / BRACKET.holes.length },
      spatialRmsMm: rounded(Math.hypot(operation.errorMm, inspection.errorMm) / Math.sqrt(2)),
      maxEndpointErrorMs: Math.max(Math.abs(operation.startMs - Date.UTC(2026, 0, 5, 14, 0, 1)),
        Math.abs(operation.endMs - Date.UTC(2026, 0, 5, 14, 0, 4, 500))),
      retrievedSources: retrieved.length, expectedSources: expectedPaths.length,
      correctReviewDecisions: checks.filter(Boolean).length, reviewDecisions: checks.length,
      indexingMs: rounded(indexingMs), associationMs: rounded(linkMs),
      queryMedianMs: rounded((durations[24] + durations[25]) / 2), queryP95Ms: rounded(durations[47]),
      querySamples: durations.length, metadataPayloadBytes: storageBytes,
    },
  };
}

try {
  const fixture = createThreadFixture(app, path.join(folder, 'Bracket'));
  const result = measure(fixture);
  console.log(JSON.stringify(result, null, 2));
  if (keep || serve) console.log('Demo directory  ' + folder);
  if (serve) {
    await new Promise((resolve, reject) => app.server.once('error', reject).listen(0, '127.0.0.1', resolve));
    console.log('Open Source Inspector  http://127.0.0.1:' + app.server.address().port + fixture.view.node(fixture.hole).inspect);
    console.log('Choose Digital thread to inspect the change. Press Ctrl+C to stop.');
    await new Promise(resolve => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  }
} finally {
  await app.close();
  if (!keep) fs.rmSync(folder, { recursive: true, force: true });
}
