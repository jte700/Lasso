// What the tests of writers run as command line tools share: a stand-in
// tool the server can start, a library with one folder served on a free
// port, and a prompt posted to it.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApplication } from '../../src/server.js';

const actor = { id: 'human:writer-tests', displayName: 'Writer tests', actorType: 'HUMAN_SELF' };

/**
 * A script at `directory/name` that runs `script` on this Node, as the server
 * would find a tool: a shell script, or on Windows, which starts none, a
 * Node script like those npm installs.
 */
export function launcher(directory, script, name) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, name);
  fs.writeFileSync(file, process.platform === 'win32'
    ? `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(script).href)});\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  return file;
}

/** The JSON lines a stand-in tool appended to `file`. */
export function logged(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((entry) => JSON.parse(entry)) : [];
}

/** Whether a run in a stand-in tool's log was stopped. Windows ends a program without a signal it could log, so there it is gone. */
export function wasStopped(runs) {
  if (process.platform !== 'win32') return runs.some((entry) => entry.stopped);
  return runs.some((entry) => {
    if (!entry.pid) return false;
    try { process.kill(entry.pid, 0); return false; } catch { return true; }
  });
}

/**
 * A library with the Harbour folder, served with no writer tools but those
 * `tools(sandbox)` returns as overrides (claudePath, copilotPath), and
 * `environment` set while it runs.
 */
export async function writerLibrary(t, { tools, environment = {}, overrides = {} }) {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-writer-'));
  const folder = path.join(sandbox, 'Harbour');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'Budget 2026.csv'), 'Category,Amount\nTravel,4200\nEquipment,18400\n');
  const before = { ...process.env };
  Object.assign(process.env, typeof environment === 'function' ? environment(sandbox) : environment);
  const none = path.join(sandbox, 'not-installed');
  const app = createApplication({ dataDir: path.join(sandbox, 'history'), watchProjects: false,
    codexPath: none, claudePath: none, copilotPath: none, ...tools(sandbox), ...overrides });
  await app.workspace.add([fs.realpathSync(folder)], actor);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await app.close();
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    fs.rmSync(sandbox, { recursive: true, force: true });
  });
  return { app, sandbox, base: `http://127.0.0.1:${app.server.address().port}` };
}

/** A prompt posted to `agent`, and the events it answered with; `apiToken` is sent when the server asks for one. */
export async function written(base, agent, body, { apiToken = null } = {}) {
  const response = await fetch(`${base}/api/writing`, { method: 'POST', body: JSON.stringify({ agent, ...body }),
    headers: { 'content-type': 'application/json', ...(apiToken ? { authorization: `Bearer ${apiToken}` } : {}) } });
  assert.equal(response.status, 200);
  return (await response.text()).trim().split('\n').map((entry) => JSON.parse(entry));
}

/** Posts a slow prompt to `agent`, hangs up once its first words arrive, and waits for `stopped()` to say so. */
export async function hangUp(base, agent, stopped) {
  const stop = new AbortController();
  const response = await fetch(`${base}/api/writing`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agent, prompt: 'slow equipment' }), signal: stop.signal });
  const reader = response.body.getReader();
  let received = '';
  while (!received.includes('Starting')) {
    const { done, value } = await reader.read();
    if (done) return false;
    received += new TextDecoder().decode(value);
  }
  stop.abort();
  for (let waited = 0; waited < 100 && !stopped(); waited += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  return stopped();
}
