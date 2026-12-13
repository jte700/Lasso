import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createThreadFixture } from '../scripts/digital-thread-fixture.mjs';
import { createApplication } from '../src/server.js';

const cli = fileURLToPath(new URL('../src/agent/cli.js', import.meta.url));
const actor = { displayName: 'Reviewer', actorType: 'HUMAN_SELF' };

function library(t) {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-thread-mcp-')));
  const dataDir = path.join(sandbox, 'history');
  const app = createApplication({ dataDir, watchProjects: false, syncConnections: false });
  t.after(async () => {
    await app.close();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });
  return { app, dataDir, ...createThreadFixture(app, path.join(sandbox, 'Bracket project')) };
}

// Close stdin after sending a complete batch. Each host opens the persisted
// library in a new process, with no shared object caches or ambient scope.
function mcp(dataDir, scope, calls) {
  const requests = [
    { method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Thread test' } } },
    { method: 'tools/list', params: {} },
    ...calls.map(([name, args]) => ({ method: 'tools/call', params: { name, arguments: args } })),
  ];
  const input = requests.map((request, id) => JSON.stringify({ jsonrpc: '2.0', id, ...request })).join('\n') + '\n';
  const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, 'mcp', '--data-dir', dataDir,
    '--tools', 'thread', ...scope.flatMap(folder => ['--scope', folder])], {
    encoding: 'utf8', input, env: { ...process.env, LASSO_AGENT_SCOPE: '' }, timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const replies = child.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(replies.map(reply => reply.id), requests.map((_, id) => id));
  const tools = replies[1].result.tools;
  return { tools, results: replies.slice(2).map(({ result, error }) => {
    assert.equal(error, undefined, JSON.stringify(error));
    const value = JSON.parse(result.content[0].text);
    assert.equal(Boolean(result.isError), Boolean(value.error));
    return value;
  }) };
}

const pin = ({ id, versionId, snapshotId }) => ({ id, versionId, snapshotId });

test('A cold MCP host can trace all seven thread tools to pinned source evidence', async (t) => {
  const { app, dataDir, project, before, snapshotId, hole, decision, calculation, requirement, plan, execution,
    editRequirement } = library(t);
  const head = editRequirement().head;
  await app.close();
  const calls = [
    ['query_digital_thread', { path: hole.path, kind: 'hole', text: '8.5' }],
    ['get_feature_provenance', pin(hole)],
    ['get_geometry_dependencies', pin(hole)],
    ['trace_feature_to_source', pin(hole)],
    ['compare_geometry_revisions', { path: hole.path, beforeSnapshotId: before, snapshotId }],
    ['find_affected_features', pin(requirement)],
    ['retrieve_audio_segment', { snapshotId, path: decision.path, atMs: decision.anchor.startMs }],
  ];
  const { tools, results } = mcp(dataDir, [project.id], calls);
  assert.deepEqual(tools.map(tool => tool.name).sort(), calls.map(([name]) => name).sort());
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint === true));
  for (const value of results) {
    assert.equal(value.error, undefined, value.error?.message);
    assert.equal(value.indexedSnapshotId, head);
    assert.equal(value.lagging, false);
  }
  const [found, inspected, connected, sources, comparison, impact, audio] = results;
  assert.deepEqual(found.nodes.map(node => node.id), [hole.id]);
  assert.deepEqual(pin(inspected.node), pin(hole));
  assert.equal(inspected.node.needsReview, true);
  assert.ok(inspected.upstream.some(({ node }) => node.id === calculation.id && node.kind === 'formula'));
  assert.ok(connected.edges.some(edge => edge.origin === 'inferred' && edge.details?.measured === 8.51));
  assert.ok(connected.nodes.some(node => node.path === 'Telemetry.csv'));
  assert.ok(sources.nodes.some(node => node.id === decision.id && node.audio.speaker === 'Designer'));
  assert.ok(!sources.nodes.some(node => node.id === execution.id));
  const changed = comparison.matches.filter(pair => pair.status === 'modified');
  assert.deepEqual(changed.map(pair => pair.afterId), [hole.id]);
  assert.deepEqual(changed[0].changes.diameter, { before: 8, after: 8.5, units: 'mm' });
  for (const affected of [hole, plan, execution, calculation]) {
    assert.ok(impact.nodes.some(node => node.id === affected.id && node.needsReview), affected.path);
  }
  assert.deepEqual(audio.nodes.map(pin), [pin(decision)]);
  assert.match(audio.nodes[0].audio.transcript, /coating/);
  assert.ok(audio.nodes[0].audio.url.includes('snapshot=' + snapshotId));
  assert.ok(audio.nodes[0].inspect.includes('version=' + decision.versionId));
});

test('An explicit object pin and project id cannot bypass an empty, unrelated or disabled MCP scope', async (t) => {
  const { app, project, dataDir, decision, hole } = library(t);
  const calls = [
    ['get_feature_provenance', { ...pin(hole), projectId: project.id }],
    ['retrieve_audio_segment', { ...pin(decision), projectId: project.id }],
    ['query_digital_thread', {}],
  ];
  const check = (scope, code) => {
    const { results } = mcp(dataDir, scope, calls);
    for (const result of results) {
      assert.equal(result.error?.code, code);
      assert.doesNotMatch(JSON.stringify(result), /Review\.wav|Bracket\.step|coating/);
    }
  };
  check([], 'scope_not_configured');
  check(['Other project'], 'not_found');
  await app.workspace.toggle(project.id, false, actor);
  await app.close();
  check(['*'], 'not_found');
});

test('Suppressed evidence stays hidden from direct reads, path search and both directions of a graph traversal', async (t) => {
  const { app, dataDir, project, decision, hole, execution } = library(t);
  for (const source of [decision, execution]) {
    app.terminal.rules.add(project.id, {
      sentence: 'when source path starts with ' + source.path + ' then exclude from autocomplete',
    }, actor);
  }
  await app.close();
  const { results } = mcp(dataDir, ['*'], [
    ['retrieve_audio_segment', pin(decision)],
    ['retrieve_audio_segment', { path: decision.path, atMs: 2500 }],
    ['find_affected_features', pin(execution)],
    ['query_digital_thread', { path: execution.path }],
    ['get_feature_provenance', pin(hole)],
    ['get_geometry_dependencies', pin(hole)],
    ['trace_feature_to_source', pin(hole)],
  ]);
  for (const value of results.slice(0, 4)) assert.ok(value.error && value.error.code !== 'internal');
  for (const value of results.slice(4)) assert.equal(value.error, undefined, value.error?.message);
  assert.ok(results[4].upstream.length > 0);
  const serialized = JSON.stringify(results);
  for (const hidden of [decision, execution]) {
    for (const field of ['path', 'id', 'versionId']) assert.ok(!serialized.includes(hidden[field]), field);
  }
  assert.ok(!serialized.includes(decision.valueText));
});

test('An MCP host cannot substitute a snapshot, version or tool argument from a different indexed folder', async (t) => {
  const { app, dataDir, project, snapshotId, hole, decision } = library(t);
  const otherParent = path.join(path.dirname(dataDir), 'second');
  fs.mkdirSync(otherParent);
  const other = createThreadFixture(app, path.join(otherParent, 'Other bracket'));
  await app.close();
  const { results } = mcp(dataDir, [project.id], [
    ['get_feature_provenance', { ...pin(other.hole), projectId: other.project.id }],
    ['get_feature_provenance', { ...pin(hole), versionId: other.hole.versionId }],
    ['get_feature_provenance', { ...pin(other.hole), snapshotId }],
    ['compare_geometry_revisions', { path: hole.path, beforeSnapshotId: other.before }],
    ['retrieve_audio_segment', { path: decision.path, snapshotId: other.snapshotId }],
    ['retrieve_audio_segment', { ...pin(decision), atMs: decision.anchor.endMs }],
    ['retrieve_audio_segment', pin(decision)],
  ]);
  for (const value of results.slice(0, -1)) assert.ok(value.error && value.error.code !== 'internal');
  assert.deepEqual(pin(results.at(-1)), pin(decision));
  assert.equal(results.at(-1).projectId, project.id);
});
