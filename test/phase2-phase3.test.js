import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { WorkspaceTokenRouter } from '../src/dependencies/workspace-router.js';
import { assertPublicFeedHost, feedUrl, fetchFeed, isPrivateIpAddress } from '../src/connections/fetchers.js';
import { fetchOneDrive } from '../src/connections/onedrive.js';
import { fetchDropbox } from '../src/connections/dropbox.js';
import { writeItems } from '../src/connections/mirror.js';
import { spoolLines } from '../src/cli/ai-hook.js';
import { Provenance } from '../src/cli/provenance.js';
import { isEncryptedEnvelope, openSecretJson, sealSecretJson } from '../src/secrets.js';
import { RecordIdentity } from '../src/provenance/record-identity.js';
import { WORKSPACE_PAGE_HEADERS } from '../src/http/request-guard.js';
import { readBody, withinRateLimit } from '../website/api/_waitlist-store.mjs';
import { removeAtExit } from './fixtures/cleanup.js';

const actor = { id: 'human:test', displayName: 'Test User', actorType: 'HUMAN_SELF' };

function makeTempDir(t, prefix = 'lasso-p23-') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  removeAtExit(dir);
  return dir;
}

test('split Loop endpoints serve summary with ETag 304 and paginated sources, history, links, and network', async (t) => {
  const tmp = makeTempDir(t);
  const root = path.join(tmp, 'Alpha');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.csv'), 'Metric,Value\nAlpha,10\n');
  fs.writeFileSync(path.join(root, 'b.csv'), 'Metric,Value\nBeta,20\n');
  const app = createApplication({ dataDir: path.join(tmp, 'data'), watchProjects: false, port: 0 });
  t.after(() => app.close());
  await app.workspace.add([root], actor);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  const sum1 = await fetch(`${base}/api/loop/summary`);
  assert.equal(sum1.status, 200);
  const etag = sum1.headers.get('etag');
  assert.ok(etag);
  const summary = await sum1.json();
  assert.equal(summary.directories.length, 1);
  assert.equal(summary.counts.sources, 2);

  const sum2 = await fetch(`${base}/api/loop/summary`, { headers: { 'if-none-match': etag } });
  assert.equal(sum2.status, 304);

  const dirId = summary.directories[0].id;
  const page1 = await (await fetch(`${base}/api/loop/sources?directory=${encodeURIComponent(dirId)}&limit=1&offset=0`)).json();
  assert.equal(page1.items.length, 1);
  assert.equal(page1.total, 2);
  assert.equal(page1.hasMore, true);

  const filtered = await (await fetch(`${base}/api/loop/sources?q=b.csv`)).json();
  assert.equal(filtered.items.length, 1);
  assert.equal(filtered.items[0].name, 'b.csv');

  const hist = await (await fetch(`${base}/api/loop/history?limit=10`)).json();
  assert.ok(Array.isArray(hist.items));
  assert.equal(typeof hist.hasMore, 'boolean');

  const links = await (await fetch(`${base}/api/loop/links?tab=outgoing&limit=10`)).json();
  assert.equal(links.tab, 'outgoing');
  assert.ok(Array.isArray(links.items));

  const net = await (await fetch(`${base}/api/loop/network?directory=${encodeURIComponent(dirId)}`)).json();
  assert.equal(net.directories.length, 1);
  assert.equal(net.sources.length, 2);
});

test('WorkspaceTokenRouter routes large workspaces to only matching directories without false negatives', async (t) => {
  const tmp = makeTempDir(t);
  const app = createApplication({ dataDir: path.join(tmp, 'data'), watchProjects: false, port: 0 });
  t.after(() => app.close());

  const roots = [];
  for (let i = 0; i < 25; i += 1) {
    const dir = path.join(tmp, `Folder_${i}`);
    fs.mkdirSync(dir);
    if (i === 17) {
      fs.writeFileSync(path.join(dir, 'zirconium.csv'), 'Material,Density\nZirconiumAlloy,6.52\n');
    } else {
      fs.writeFileSync(path.join(dir, `notes_${i}.csv`), `Item,Count\nWidget_${i},${i}\n`);
    }
    roots.push(dir);
  }
  await app.workspace.add(roots, actor);

  const active = app.workspace.activeProjects();
  assert.equal(active.length, 25);

  const routed = app.workspace.router.route(active, 'The density of ZirconiumAlloy is');
  assert.equal(routed.length, 1);
  assert.equal(routed[0].name, 'Folder_17');

  // Prefix matching for partial word at cursor ("zirc")
  const prefixRouted = app.workspace.router.route(active, 'Checking zirc');
  assert.equal(prefixRouted.length, 1);
  assert.equal(prefixRouted[0].name, 'Folder_17');

  // End-to-end prediction still finds the value while scanning only routed folders
  let predictCalls = 0;
  const origPredict = app.dependencies.predict.bind(app.dependencies);
  app.dependencies.predict = (...args) => { predictCalls += 1; return origPredict(...args); };
  const prediction = await app.workspace.predict({ text: 'The density of ZirconiumAlloy is', surface: 'search' });
  assert.ok(predictCalls <= 3, `expected <= 3 routed predict calls, got ${predictCalls}`);
  assert.ok(prediction.claims.length > 0 || prediction.workspaceCompletions.length > 0 || prediction.sourceCompletions.length > 0);
});

test('localhost bearer auth blocks unauthenticated API calls, accepts Bearer + session cookie, and blocks cross-site GET', async (t) => {
  const tmp = makeTempDir(t);
  const token = 'secret-test-token-1234567890abcdef';
  const app = createApplication({ dataDir: path.join(tmp, 'data'), watchProjects: false, port: 0, apiToken: token });
  t.after(() => app.close());
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  // Health stays public for startup probe
  assert.equal((await fetch(`${base}/api/health`)).status, 200);

  // Unauthenticated API call refused with 401
  assert.equal((await fetch(`${base}/api/workspace`)).status, 401);
  assert.equal((await fetch(`${base}/api/workspace`, { headers: { authorization: 'Bearer wrong-token' } })).status, 401);

  // Authenticated Bearer call succeeds
  assert.equal((await fetch(`${base}/api/workspace`, { headers: { authorization: `Bearer ${token}` } })).status, 200);

  // Cross-site GET to /api/* is refused with 403 even with valid token
  const crossSite = await fetch(`${base}/api/workspace`, {
    headers: { authorization: `Bearer ${token}`, 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(crossSite.status, 403);

  // Loading an embedded HTML page with Bearer mints HttpOnly SameSite=Strict cookie
  const page = await fetch(`${base}/`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(page.status, 200);
  assert.ok(page.headers.get('content-security-policy'));
  const setCookie = page.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /lasso_session=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const cookiePair = setCookie.split(';')[0];
  assert.equal((await fetch(`${base}/api/workspace`, { headers: { cookie: cookiePair } })).status, 200);
  assert.ok(WORKSPACE_PAGE_HEADERS['content-security-policy']);
});

test('ICS SSRF guard rejects private IPs, DNS rebinding to metadata, and redirects to loopback', async () => {
  assert.equal(isPrivateIpAddress('127.0.0.2'), true);
  assert.equal(isPrivateIpAddress('10.20.30.40'), true);
  assert.equal(isPrivateIpAddress('169.254.169.254'), true);
  assert.equal(isPrivateIpAddress('172.16.0.1'), true);
  assert.equal(isPrivateIpAddress('192.168.1.5'), true);
  assert.equal(isPrivateIpAddress('::1'), true);
  assert.equal(isPrivateIpAddress('fe80::1'), true);
  assert.equal(isPrivateIpAddress('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateIpAddress('93.184.216.34'), false);

  for (const bad of ['http://127.0.0.2/a.ics', 'http://169.254.169.254/latest', 'https://10.0.0.5/cal.ics', 'https://printer.local/cal.ics']) {
    assert.throws(() => feedUrl(bad), /web/);
  }

  await assert.rejects(
    assertPublicFeedHost('https://evil.example.com/cal.ics', async () => [{ address: '169.254.169.254', family: 4 }]),
    /private or local/,
  );

  const redirectFetch = async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/meta' } });
  await assert.rejects(
    fetchFeed({ url: 'https://public.example.com/cal.ics', settings: {}, fetchImpl: redirectFetch, lookup: async () => [{ address: '93.184.216.34', family: 4 }] }),
    /web/,
  );
});

test('ai-hook gates prompts and Bash commands to followed Lasso folders only', async (t) => {
  const tmp = makeTempDir(t);
  const followed = path.join(tmp, 'Followed');
  const outside = path.join(tmp, 'PrivateSecretRepo');
  fs.mkdirSync(followed);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(followed, 'notes.md'), '# hello\n');
  const app = createApplication({ dataDir: path.join(tmp, 'data'), watchProjects: false, port: 0 });
  t.after(() => app.close());
  app.timeline.importProject(followed, actor, { watch: false });

  const outsidePrompt = await spoolLines({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: outside, prompt: 'secret prompt' },
    { library: app.config.dataDir });
  assert.equal(outsidePrompt.length, 0);

  const outsideBash = await spoolLines({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: outside, tool_name: 'Bash', tool_input: { command: 'cat ~/.ssh/id_rsa' } },
    { library: app.config.dataDir });
  assert.equal(outsideBash.length, 0);

  const insidePrompt = await spoolLines({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: followed, prompt: 'Update notes' },
    { library: app.config.dataDir });
  assert.equal(insidePrompt.length, 1);
  assert.equal(insidePrompt[0].event, 'prompt');
});

test('secrets envelope encrypts Ed25519 signing keys at rest and reads legacy plaintext transparently', (t) => {
  const tmp = makeTempDir(t);
  const identity = new RecordIdentity({ dataDir: tmp });
  const key = identity.signingKey();
  assert.ok(key.publicKey && key.privateKey && key.fingerprint);

  const raw = JSON.parse(fs.readFileSync(path.join(tmp, 'ai-record', 'identity.json'), 'utf8'));
  assert.equal(isEncryptedEnvelope(raw), true);
  assert.equal(raw.privateKey, undefined);

  // Fresh instance decrypts cleanly
  const reloaded = new RecordIdentity({ dataDir: tmp });
  assert.equal(reloaded.ownKey().fingerprint, key.fingerprint);

  // Legacy plaintext JSON still opens cleanly
  const legacy = openSecretJson(tmp, JSON.stringify({ connections: { c1: { accessToken: 'legacy-tok' } } }));
  assert.equal(legacy.connections.c1.accessToken, 'legacy-tok');
  const sealed = sealSecretJson(tmp, legacy);
  assert.equal(isEncryptedEnvelope(JSON.parse(sealed)), true);
  assert.deepEqual(openSecretJson(tmp, sealed), legacy);
});

test('OneDrive and Dropbox persist delta cursors and mirror downloads in parallel', async (t) => {
  const tmp = makeTempDir(t);
  const folder = path.join(tmp, 'mirror');
  fs.mkdirSync(folder);

  // Parallel writeItems + incremental deletion
  let inFlight = 0;
  let peakInFlight = 0;
  const makeFileItem = (id, name, content) => ({
    id, kind: 'file', title: name, extension: '.txt', folders: ['Drive'], edited: '2026-01-01T00:00:00Z',
    download: async () => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      return Buffer.from(content);
    },
  });
  const first = await writeItems({
    folder,
    items: [makeFileItem('1', 'a.txt', 'one'), makeFileItem('2', 'b.txt', 'two'), makeFileItem('3', 'c.txt', 'three')],
    previous: {},
    providerName: 'Drive',
  });
  assert.ok(peakInFlight >= 2, `expected parallel downloads, peak was ${peakInFlight}`);
  assert.equal(Object.keys(first.files).length, 3);

  // Incremental update removes only deletedIds and keeps untouched files
  const second = await writeItems({
    folder,
    items: [],
    previous: first.files,
    providerName: 'Drive',
    incremental: true,
    deletedIds: ['2'],
  });
  assert.equal(Object.keys(second.files).length, 2);
  assert.ok(second.files['1'] && second.files['3'] && !second.files['2']);

  // OneDrive deltaLink round-trip
  const seenUrls = [];
  const odFetch = async (url) => {
    seenUrls.push(url);
    if (url.includes('deltaToken=tok1')) {
      return new Response(JSON.stringify({
        value: [{ id: 'f1', deleted: {} }],
        '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/drive/root/delta?deltaToken=tok2',
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      value: [{ id: 'root', root: {} }, { id: 'f1', name: 'doc.txt', file: { mimeType: 'text/plain' }, size: 10, parentReference: { id: 'root' }, lastModifiedDateTime: '2026-01-01T00:00:00Z' }],
      '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/drive/root/delta?deltaToken=tok1',
    }), { status: 200 });
  };
  const od1 = await fetchOneDrive({ accessToken: async () => 'tok', settings: { parts: ['files'] }, fetchImpl: odFetch });
  assert.equal(od1.incremental, false);
  assert.ok(od1.cursor?.links?.files.includes('deltaToken=tok1'));
  const od2 = await fetchOneDrive({ accessToken: async () => 'tok', settings: { parts: ['files'] }, fetchImpl: odFetch, cursor: od1.cursor });
  assert.equal(od2.incremental, true);
  assert.deepEqual(od2.deletedIds, ['f1']);

  // Dropbox cursor round-trip
  const dbxCalls = [];
  const dbxFetch = async (url) => {
    dbxCalls.push(url);
    if (url.endsWith('/list_folder/continue')) {
      return new Response(JSON.stringify({ entries: [], cursor: 'c2', has_more: false }), { status: 200 });
    }
    return new Response(JSON.stringify({ entries: [], cursor: 'c1', has_more: false }), { status: 200 });
  };
  const dbx1 = await fetchDropbox({ accessToken: async () => 'tok', fetchImpl: dbxFetch });
  assert.equal(dbx1.cursor, 'c1');
  const dbx2 = await fetchDropbox({ accessToken: async () => 'tok', fetchImpl: dbxFetch, cursor: dbx1.cursor });
  assert.equal(dbx2.incremental, true);
  assert.equal(dbx2.cursor, 'c2');
  assert.ok(dbxCalls[1].endsWith('/list_folder/continue'));
});

test('waitlist store caps body size and trusts x-vercel-forwarded-for, and Provenance sets dataDir', async (t) => {
  const oversized = new Request('https://mylasso.ca/api/waitlist', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'a@b.com', padding: 'x'.repeat(20_000) }),
  });
  assert.equal(await readBody(oversized), null);

  let rateKey = null;
  const fakeRun = async (cmds) => { rateKey = cmds[0][1]; return [1, 1]; };
  const req = new Request('https://mylasso.ca/api/waitlist', {
    headers: { 'x-forwarded-for': '1.2.3.4', 'x-vercel-forwarded-for': '9.8.7.6' },
  });
  assert.equal(await withinRateLimit(fakeRun, req), true);
  assert.match(rateKey, /^waitlist:rl:[0-9a-f]{32}$/);
  assert.equal(rateKey.includes('9.8.7.6'), false, 'IP address is hashed before storing in Redis');
  let otherKey = null;
  await withinRateLimit(async (cmds) => { otherKey = cmds[0][1]; return [1, 1]; }, new Request('https://mylasso.ca/api/waitlist', {
    headers: { 'x-forwarded-for': '9.9.9.9', 'x-vercel-forwarded-for': '9.8.7.6' },
  }));
  assert.equal(otherKey, rateKey, 'rate key uses x-vercel-forwarded-for, ignoring spoofable x-forwarded-for');

  const tmp = makeTempDir(t);
  const app = createApplication({ dataDir: path.join(tmp, 'data'), watchProjects: false, port: 0 });
  t.after(() => app.close());
  const prov = new Provenance({ db: app.db, timeline: app.timeline, dependencies: app.dependencies, workspace: app.workspace });
  assert.equal(prov.dataDir, app.config.dataDir);
});
