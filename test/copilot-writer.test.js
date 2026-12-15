import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandFor } from '../src/writing/cli-writer.js';
import { findCopilot } from '../src/writing/copilot.js';
import { hangUp, launcher, logged, wasStopped, writerLibrary, written as writtenBy } from './fixtures/writer-library.js';

const FAKE_COPILOT = fileURLToPath(new URL('./fixtures/fake-copilot.mjs', import.meta.url));

/** A library with one folder, served with the stand-in Copilot CLI alone, and a Copilot home of its own. */
async function library(t, { environment = {}, ...overrides } = {}) {
  let log;
  let home;
  const served = await writerLibrary(t, { overrides,
    tools: (sandbox) => ({ copilotPath: launcher(sandbox, FAKE_COPILOT, 'copilot') }),
    environment: (sandbox) => {
      log = path.join(sandbox, 'copilot.log');
      home = path.join(sandbox, 'copilot-home');
      fs.mkdirSync(home);
      return { FAKE_COPILOT_LOG: log, COPILOT_HOME: home, ...environment };
    } });
  return { ...served, home, runs: () => logged(log) };
}

const written = (base, body) => writtenBy(base, 'copilot', body);

test('Copilot is offered when the Copilot CLI is on this computer', async (t) => {
  const { base } = await library(t);
  const { agents } = await (await fetch(`${base}/api/writing/agents`)).json();
  assert.deepEqual(agents.find((agent) => agent.id === 'copilot'), { id: 'copilot', name: 'Copilot', available: true });
});

test('a prompt handed to Copilot is answered with cited words, and what it said before looking up is left out', async (t) => {
  const { app, base } = await library(t);
  const events = await written(base, { prompt: 'Write a message detailing the equipment' });
  assert.equal(events.at(-1).type, 'done');
  const words = events.filter((event) => ['text', 'cite'].includes(event.type));
  assert.equal(words.map((event) => event.text).join(''), 'Equipment · Amount is 18400. Nothing else is known.');
  const cited = words.find((event) => event.type === 'cite');
  assert.equal(app.dependencies.objectById(cited.source.id).valueText, '18400');
  assert.ok(events.some((event) => event.type === 'status' && event.detail === 'equipment'), 'its lookup was reported');
});

test('the Copilot CLI is started as a writer: Lasso\'s tools only, none of the person\'s servers, plugins or instructions', async (t) => {
  const { base, home, runs } = await library(t);
  // The person's own servers, written as Copilot allows, with a comment and a trailing comma.
  fs.writeFileSync(path.join(home, 'mcp-config.json'),
    '{\n  // mine\n  "mcpServers": { "notes": { "type": "local", "command": "notes-mcp" }, },\n}\n');
  await written(base, { prompt: 'Write a message detailing the equipment' });
  const run = runs().find((entry) => entry.args);
  const { args } = run;
  const after = (name) => args[args.indexOf(name) + 1];
  assert.match(after('-p'), /^You write text straight into the user's document/);
  assert.match(after('-p'), /The user's request:\n\nWrite a message detailing the equipment/);
  assert.equal(after('--output-format'), 'json');
  assert.deepEqual(args.slice(args.indexOf('--available-tools') + 1, args.indexOf('--available-tools') + 3),
    ['lasso-lasso_search', 'lasso-lasso_open']);
  assert.equal(after('--allow-tool'), 'lasso');
  assert.equal(after('--disable-mcp-server'), 'notes');
  assert.equal(after('-n'), 'Lasso');
  for (const flag of ['--disable-builtin-mcps', '--no-custom-instructions', '--no-ask-user', '--sync-session=off']) {
    assert.ok(args.includes(flag), flag);
  }
  assert.equal(args.includes('--model'), false, 'Copilot picks the model from the person\'s plan');
  assert.equal(run.pluginDirOnly, 'true');
  assert.deepEqual(runs().find((entry) => entry.tools).tools, ['lasso_search', 'lasso_open']);
});

test('a Copilot CLI that is not signed in says how to sign in', async (t) => {
  const { base } = await library(t, { environment: { FAKE_COPILOT_SIGNED_OUT: '1' } });
  const events = await written(base, { prompt: 'the equipment' });
  assert.equal(events.at(-1).code, 'writer-signed-out');
  assert.match(events.at(-1).message, /\/login/);
});

test('a Copilot run that fails says why, in Copilot\'s name', async (t) => {
  const { base } = await library(t);
  const events = await written(base, { prompt: 'fail on the equipment' });
  assert.equal(events.at(-1).type, 'error');
  assert.equal(events.at(-1).message, 'Copilot could not write this: You have exceeded your Copilot quota.');
});

test('closing the connection stops Copilot', async (t) => {
  const { base, runs } = await library(t);
  assert.ok(await hangUp(base, 'copilot', () => wasStopped(runs())), 'the run was stopped');
});

test('a tool npm installed as a Node script runs on Lasso\'s own Node', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-node-script-'));
  try {
    const script = path.join(directory, 'npm-loader.js');
    fs.writeFileSync(script, '#!/usr/bin/env node\n');
    const linked = path.join(directory, 'copilot');
    fs.symlinkSync(script, linked);
    assert.deepEqual(commandFor(linked), { command: process.execPath, prefix: [fs.realpathSync(script)] });
    const shell = path.join(directory, 'other');
    fs.writeFileSync(shell, '#!/bin/sh\n', { mode: 0o755 });
    assert.deepEqual(commandFor(shell), { command: shell, prefix: [] });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('the Copilot CLI is found where its installer puts it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-copilot-find-'));
  try {
    const installed = launcher(path.join(home, '.local', 'bin'), FAKE_COPILOT, 'copilot');
    assert.equal(findCopilot({ env: { PATH: '' }, platform: 'darwin', home }), installed);
    assert.equal(findCopilot({ env: { PATH: '' }, platform: 'linux', home: path.join(home, 'nowhere') }), null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('Copilot reaches Lasso\'s lookups when the server asks every other caller for its token, as the Mac app runs it', async (t) => {
  const apiToken = 'writer-test-token-0123456789abcdef';
  const { base, runs } = await library(t, { apiToken });
  const events = await writtenBy(base, 'copilot', { prompt: 'Write a message detailing the equipment' }, { apiToken });
  assert.equal(events.at(-1).type, 'done', JSON.stringify(events.at(-1)));
  assert.equal(events.at(-1).cited, 1);
  assert.deepEqual(runs().find((entry) => entry.tools).tools, ['lasso_search', 'lasso_open']);
  const locked = await fetch(`${base}/api/workspace`);
  assert.equal(locked.status, 401, 'the rest of the API still needs the token');
});
