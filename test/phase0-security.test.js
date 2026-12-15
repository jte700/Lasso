import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { captureProcessSecrets, resolveMasterKey, sanitizedChildEnv, sealSecretJson, openSecretJson } from '../src/secrets.js';
import { ConnectionService } from '../src/connections/service.js';
import { fetchFeed } from '../src/connections/fetchers.js';
import { offeredShareScopes } from '../src/sharing/object-share.js';
import { refusalReason, requiresApiAuth } from '../src/http/request-guard.js';
import { WritingSources } from '../src/writing/source-tools.js';
import { appendToSpool, spoolLines } from '../src/cli/ai-hook.js';
import { removeAtExit } from './fixtures/cleanup.js';

const ACTOR = { id: 'owner', displayName: 'Owner', actorType: 'HUMAN_SELF' };

test('sanitizedChildEnv strips all host secrets and captureProcessSecrets keeps master key in memory', () => {
  const keyHex = 'a'.repeat(64);
  const env = {
    PATH: '/usr/bin',
    LASSO_SECRETS_KEY: keyHex,
    LASSO_API_TOKEN: 'secret-api-token',
    LASSO_DRIVE_TOKEN: 'secret-drive-token',
    LASSO_DESKTOP_NONCE: 'secret-nonce',
    LASSO_GOOGLE_CLIENT_SECRET: 'secret-google',
  };
  const childEnv = sanitizedChildEnv({ EXTRA: '1' }, env);
  assert.equal(childEnv.PATH, '/usr/bin');
  assert.equal(childEnv.EXTRA, '1');
  for (const key of ['LASSO_SECRETS_KEY', 'LASSO_API_TOKEN', 'LASSO_DRIVE_TOKEN', 'LASSO_DESKTOP_NONCE', 'LASSO_GOOGLE_CLIENT_SECRET']) {
    assert.equal(childEnv[key], undefined, `${key} must be stripped from child env`);
  }
  const fakeEnv = { ...env };
  captureProcessSecrets(fakeEnv);
  assert.equal(fakeEnv.LASSO_SECRETS_KEY, undefined);
  assert.equal(fakeEnv.LASSO_API_TOKEN, undefined);
  assert.equal(resolveMasterKey(null, process.env)?.toString('hex'), keyHex);
  const sealed = sealSecretJson(null, { hello: 'world' }, process.env);
  assert.deepEqual(openSecretJson(null, sealed, process.env), { hello: 'world' });
});

test('scanner skips credential files and WritingSources blocks secrets and user-excluded prefixes', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-sec-scan-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-sec-data-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(root, '.env'), 'STRIPE_SECRET_KEY=sk_live_should_never_index\n');
  fs.writeFileSync(path.join(root, 'credentials.json'), '{"client_secret":"supersecret"}\n');
  fs.mkdirSync(path.join(root, 'Private'));
  fs.writeFileSync(path.join(root, 'Private', 'payroll.csv'), 'Employee,Salary\nJordan,999999\n');
  fs.writeFileSync(path.join(root, 'public.csv'), 'Metric,Value\nRevenue,4820000\n');

  const app = createApplication({ dataDir, watchProjects: false, syncConnections: false });
  t.after(() => app.close());
  const { project } = app.timeline.importProject(root, ACTOR, { watch: false });
  app.terminal.rules.add(project.id, { sentence: 'when source path starts with Private then exclude from autocomplete' }, ACTOR);

  const paths = app.timeline.snapshotFiles(project.currentSnapshotId).map((f) => f.path);
  assert.equal(paths.includes('.env'), false, '.env must never be scanned');
  assert.equal(paths.includes('credentials.json'), false, 'credentials.json must never be scanned');
  assert.equal(paths.includes('public.csv'), true);

  const sources = new WritingSources({ workspace: app.workspace, dependencies: app.dependencies });
  const payrollHits = sources.matches(project, 'Jordan Salary 999999');
  assert.equal(payrollHits.length, 0, 'excluded prefix must never reach AI writers');
  assert.deepEqual(sources.fileObjects(project.id, 'Private/payroll.csv'), []);
  assert.ok(sources.matches(project, 'Revenue 4820000').length > 0);
});

test('offeredShareScopes blocks credential files', () => {
  assert.deepEqual(offeredShareScopes('.env'), []);
  assert.deepEqual(offeredShareScopes('config/.env.production'), []);
  assert.deepEqual(offeredShareScopes('credentials.json'), []);
  assert.deepEqual(offeredShareScopes('keys/server.pem'), []);
  assert.deepEqual(offeredShareScopes('.ssh/id_rsa'), []);
  assert.ok(offeredShareScopes('report.pdf').length > 0);
});

test('ConnectionService defaults fetchImpl to globalThis.fetch and fetchFeed caps response size', async () => {
  const svc = new ConnectionService({ db: {}, timeline: {}, dependencies: {}, workspace: {}, config: { dataDir: os.tmpdir() } });
  assert.equal(svc.fetch, globalThis.fetch, 'fetchImpl must strictly equal globalThis.fetch so SSRF DNS check runs');
  await assert.rejects(
    fetchFeed({
      url: 'https://calendar.example/big.ics',
      settings: {},
      now: Date.now(),
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async () => new Response('A'.repeat(11 * 1024 * 1024), { status: 200 }),
    }),
    (err) => err.status === 413,
  );
  await assert.rejects(
    fetchFeed({
      url: 'https://rebind.example/feed.ics',
      settings: {},
      now: Date.now(),
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      fetchImpl: async () => { throw new Error('must not reach fetch'); },
    }),
    (err) => err.status === 400,
  );
});

test('request-guard protects /inspect and blocks same-site localhost and foreign Origin GET requests', () => {
  assert.equal(requiresApiAuth('/inspect'), true);
  assert.equal(requiresApiAuth('/api/health'), false);
  assert.equal(requiresApiAuth('/api/connections/callback'), true, 'dead public path removed');
  assert.ok(refusalReason({ method: 'GET', headers: { host: '127.0.0.1:4317', 'sec-fetch-site': 'same-site' }, socket: { localPort: 4317 } }, '/api/workspace'));
  assert.ok(refusalReason({ method: 'GET', headers: { host: '127.0.0.1:4317', 'sec-fetch-site': 'cross-site' }, socket: { localPort: 4317 } }, '/inspect'));
  assert.ok(refusalReason({ method: 'GET', headers: { host: '127.0.0.1:4317', origin: 'http://127.0.0.1:3000' }, socket: { localPort: 4317 } }, '/api/workspace'));
  assert.equal(refusalReason({ method: 'GET', headers: { host: '127.0.0.1:4317', 'sec-fetch-site': 'same-origin' }, socket: { localPort: 4317 } }, '/inspect'), null);
});

test('ai-hook ignores ancestor cwds and secret files, and enforces private permissions on spool', async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-hook-parent-'));
  const followed = path.join(parent, 'ClientA');
  const library = path.join(parent, 'library');
  fs.mkdirSync(followed);
  fs.mkdirSync(library);
  removeAtExit(parent);

  const app = createApplication({ dataDir: library, watchProjects: false, syncConnections: false });
  app.timeline.importProject(followed, ACTOR, { watch: false });
  await app.close();

  const ancestorPrompt = await spoolLines({ hook_event_name: 'UserPromptSubmit', cwd: parent, prompt: 'unrelated secret prompt', session_id: 's1' }, { library });
  assert.deepEqual(ancestorPrompt, [], 'running in ancestor dir of followed folder must not log prompts');
  const ancestorBash = await spoolLines({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: parent, tool_input: { command: 'export TOKEN=123' }, session_id: 's1' }, { library });
  assert.deepEqual(ancestorBash, [], 'running Bash in ancestor dir must not log commands');

  fs.writeFileSync(path.join(followed, '.env'), 'SECRET=123\n');
  const envEdit = await spoolLines({ hook_event_name: 'PostToolUse', tool_name: 'Write', cwd: followed, tool_input: { file_path: path.join(followed, '.env') }, session_id: 's1' }, { library });
  assert.deepEqual(envEdit, [], 'secret files must never be spooled by AI hooks');

  appendToSpool(library, { event: 'test' });
  const dirMode = fs.statSync(path.join(library, 'ai-hooks')).mode & 0o777;
  const fileMode = fs.statSync(path.join(library, 'ai-hooks', 'spool.jsonl')).mode & 0o777;
  // Windows keeps no such modes.
  if (process.platform !== 'win32') {
    assert.equal(dirMode, 0o700);
    assert.equal(fileMode, 0o600);
  }
});
