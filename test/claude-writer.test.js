import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findClaude } from '../src/writing/claude.js';
import { hangUp, launcher as launch, logged, writerLibrary, written as writtenBy } from './fixtures/writer-library.js';

const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));

// A stand-in Claude Code the server can start: this Node running the scripted CLI.
const launcher = (directory, name = 'claude') => launch(directory, FAKE_CLAUDE, name);

/** A library with one folder, served with the stand-in Claude Code alone. */
async function library(t, { environment = {}, ...overrides } = {}) {
  let log;
  const served = await writerLibrary(t, { overrides,
    tools: (sandbox) => ({ claudePath: launcher(sandbox) }),
    environment: (sandbox) => {
      log = path.join(sandbox, 'claude.log');
      return { FAKE_CLAUDE_LOG: log, ...environment };
    } });
  return { ...served, runs: () => logged(log) };
}

const written = (base, body) => writtenBy(base, 'claude', body);

test('Claude is offered beside ChatGPT and Copilot, each as available as its tool is on this computer', async (t) => {
  const { base } = await library(t);
  const { agents } = await (await fetch(`${base}/api/writing/agents`)).json();
  assert.deepEqual(agents, [{ id: 'chatgpt', name: 'ChatGPT', available: false }, { id: 'claude', name: 'Claude', available: true },
    { id: 'copilot', name: 'Copilot', available: false }]);
});

test('a prompt handed to Claude is answered with cited words, and what it said before looking up is left out', async (t) => {
  const { app, base } = await library(t);
  const events = await written(base, { prompt: 'Write a message detailing the equipment' });
  assert.equal(events.at(-1).type, 'done');
  const words = events.filter((event) => ['text', 'cite'].includes(event.type));
  assert.equal(words.map((event) => event.text).join(''), 'Equipment · Amount is 18400. Nothing else is known.');
  const cited = words.find((event) => event.type === 'cite');
  assert.equal(cited.source.path, 'Budget 2026.csv');
  assert.equal(app.dependencies.objectById(cited.source.id).valueText, '18400');
  assert.equal(events.at(-1).cited, 1);
  assert.ok(events.some((event) => event.type === 'status' && event.detail === 'equipment'), 'its lookup was reported');
});

test('Claude Code is started as a writer: Lasso\'s instructions and tools only, none of the person\'s settings, nothing saved', async (t) => {
  const { base, runs } = await library(t);
  await written(base, { prompt: 'Write a message detailing the equipment' });
  const { args } = runs().find((entry) => entry.args);
  const after = (name) => args[args.indexOf(name) + 1];
  assert.match(after('--system-prompt'), /\[\[n\|words\]\]/);
  assert.equal(after('--tools'), '');
  assert.equal(after('--setting-sources'), '');
  assert.equal(after('--allowedTools'), 'mcp__lasso__lasso_search,mcp__lasso__lasso_open');
  assert.equal(after('--model'), 'sonnet');
  for (const flag of ['--strict-mcp-config', '--no-session-persistence', '-p']) assert.ok(args.includes(flag), flag);
  assert.deepEqual(runs().find((entry) => entry.tools).tools, ['lasso_search', 'lasso_open']);
});

test('Claude reaches Lasso\'s lookups when the server asks every other caller for its token, as the Mac app runs it', async (t) => {
  const apiToken = 'writer-test-token-0123456789abcdef';
  const { base, runs } = await library(t, { apiToken });
  const events = await writtenBy(base, 'claude', { prompt: 'Write a message detailing the equipment' }, { apiToken });
  assert.equal(events.at(-1).type, 'done', JSON.stringify(events.at(-1)));
  assert.equal(events.at(-1).cited, 1);
  assert.deepEqual(runs().find((entry) => entry.tools).tools, ['lasso_search', 'lasso_open']);
  const locked = await fetch(`${base}/api/workspace`);
  assert.equal(locked.status, 401, 'the rest of the API still needs the token');
});

test('the tools lent to a run close when it ends', async (t) => {
  const { base, runs } = await library(t);
  await written(base, { prompt: 'Write a message detailing the equipment' });
  const { url } = runs().find((entry) => entry.url);
  const after = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(after.status, 404);
  const guessed = await fetch(`${base}/api/writing/tools/not-a-token`, { method: 'POST', body: '{}' });
  assert.equal(guessed.status, 404);
});

test('a Claude Code that is not signed in is reported before anything is asked of it', async (t) => {
  const { base, runs } = await library(t, { environment: { FAKE_CLAUDE_SIGNED_OUT: '1' } });
  const prepared = await (await fetch(`${base}/api/writing/agents/claude/prepare`, { method: 'POST' })).json();
  assert.equal(prepared.ready, false);
  assert.equal(prepared.code, 'writer-signed-out');
  const events = await written(base, { prompt: 'the equipment' });
  assert.deepEqual(events.map((event) => event.code), ['writer-signed-out']);
  assert.deepEqual(runs(), [], 'no prompt was sent');
});

test('a signed-in Claude Code says its plan when prepared', async (t) => {
  const { base } = await library(t);
  const prepared = await (await fetch(`${base}/api/writing/agents/claude/prepare`, { method: 'POST' })).json();
  assert.deepEqual(prepared, { ready: true, plan: 'pro' });
});

test('a Claude run that fails says why, in Claude\'s name', async (t) => {
  const { base } = await library(t);
  const events = await written(base, { prompt: 'fail on the equipment' });
  assert.equal(events.at(-1).type, 'error');
  assert.match(events.at(-1).message, /^Claude could not write this: .*usage limit/);
});

test('a Claude Code that refuses a flag is started again without the optional ones', async (t) => {
  const { base, runs } = await library(t, { environment: { FAKE_CLAUDE_REJECT_FLAGS: '1' } });
  const events = await written(base, { prompt: 'Write a message detailing the equipment' });
  assert.equal(events.at(-1).type, 'done');
  assert.equal(runs().find((entry) => entry.args).args.includes('--effort'), false);
});

test('closing the connection stops Claude', async (t) => {
  const { base, runs } = await library(t);
  assert.ok(await hangUp(base, 'claude', () => runs().some((entry) => entry.stopped)), 'the run was stopped');
});

// A Claude Code installed system-wide would be found before the ones made here.
const systemWide = ['/opt/homebrew/bin/claude', '/usr/local/bin/claude'].some((file) => fs.existsSync(file));

test('without Claude Code, the Claude app\'s own copy is found, its newest version first', { skip: systemWide }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-claude-home-'));
  try {
    const kept = path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code');
    const inApp = (version) => path.join(kept, version, 'abc123', 'claude.app', 'Contents', 'MacOS');
    launcher(inApp('2.1.9'));
    const newest = launcher(inApp('2.1.10'));
    assert.equal(findClaude({ env: { PATH: '' }, platform: 'darwin', home }), newest);
    // One its installer put in ~/.local/bin comes first.
    const installed = launcher(path.join(home, '.local', 'bin'));
    assert.equal(findClaude({ env: { PATH: '' }, platform: 'darwin', home }), installed);
    assert.equal(findClaude({ env: { PATH: '' }, platform: 'linux', home: path.join(home, 'nowhere') }), null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
