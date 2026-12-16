import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../website/db/migrate.mjs';
import { fromPglite } from '../website/api/_lib/accounts/db.mjs';
import { COOKIE, createAccountHandlers } from '../website/api/_lib/accounts/handlers.mjs';
import { createAccounts } from '../website/api/_lib/accounts/service.mjs';
import { POST as waitlistPost, DELETE as waitlistDelete } from '../website/api/waitlist.mjs';
import { writeZip as writeSharedZip } from '../src/dependencies/zip-archive.js';
import { buildFullShareDocument } from '../src/sharing/share-preview.js';
import { readZip as readAgentZip, writeZip as writeAgentZip } from '../src/agent/ops/zip.js';
import { lzw, runLength } from '../src/review/pdf/filters.js';
import { Lexer } from '../src/review/pdf/syntax.js';
import { createApplication } from '../src/server.js';
import { createShareHandlers } from '../website/api/_lib/shares.mjs';
import { isEncryptedEnvelope } from '../src/secrets.js';
import { removeAtExit } from './fixtures/cleanup.js';

function minimalXlsx() {
  const workbook = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Public" sheetId="1" r:id="rId1"/>
    <sheet name="HiddenPayroll" sheetId="2" state="hidden" r:id="rId2"/>
    <sheet name="VeryHiddenMargins" sheetId="3" state="veryHidden" r:id="rId3"/>
  </sheets>
</workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
</Relationships>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols><col min="2" max="2" hidden="1"/></cols>
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>SecretCol</t></is></c><c r="C1" t="inlineStr"><is><t>Amount</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>Revenue</t></is></c><c r="B2" t="inlineStr"><is><t>HIDDEN_COL_VAL</t></is></c><c r="C2"><v>4820</v></c></row>
    <row r="3" hidden="1"><c r="A3" t="inlineStr"><is><t>HiddenRowSalary</t></is></c><c r="B3" t="inlineStr"><is><t>TOPSECRET</t></is></c><c r="C3"><v>999999</v></c></row>
  </sheetData>
</worksheet>`;
  const sheet2 = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>CEO_SALARY_SECRET</t></is></c></row></sheetData>
</worksheet>`;
  const sheet3 = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>VERY_HIDDEN_MARGIN</t></is></c></row></sheetData>
</worksheet>`;
  return writeSharedZip([
    { name: 'xl/workbook.xml', content: Buffer.from(workbook) },
    { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(rels) },
    { name: 'xl/worksheets/sheet1.xml', content: Buffer.from(sheet1) },
    { name: 'xl/worksheets/sheet2.xml', content: Buffer.from(sheet2) },
    { name: 'xl/worksheets/sheet3.xml', content: Buffer.from(sheet3) },
  ]);
}

test('buildFullShareDocument excludes hidden and veryHidden worksheets, hidden rows, and hidden columns', () => {
  const doc = buildFullShareDocument({ path: 'Model.xlsx', content: minimalXlsx() });
  assert.equal(doc.kind, 'table');
  assert.deepEqual(doc.sheets.map((s) => s.name), ['Public']);
  const serialized = JSON.stringify(doc);
  assert.match(serialized, /Revenue/);
  assert.match(serialized, /4820/);
  assert.doesNotMatch(serialized, /HiddenPayroll|VeryHiddenMargins|CEO_SALARY_SECRET|VERY_HIDDEN_MARGIN|HiddenRowSalary|999999|HIDDEN_COL_VAL|SecretCol|TOPSECRET/);
});

test('accounts API prevents enumeration, rate-limits password/delete, isolates IP lockouts, and restricts app tokens', async (t) => {
  const pg = new PGlite();
  const db = fromPglite(pg);
  await migrate(db);
  t.after(() => pg.close());

  const mails = [];
  const clock = new Date('2026-12-14T12:00:00Z');
  const accounts = createAccounts({ db, mail: async (m) => mails.push(m), now: () => clock, passwordCost: { logN: 10, r: 8, p: 1 } });
  const handle = createAccountHandlers({ accounts, random: () => 1 });
  const SITE = 'https://www.mylasso.ca';
  const call = async (method, route, body, { cookie, bearer, origin = SITE, ip = '203.0.113.10', fetchSite } = {}) => {
    const headers = { 'x-vercel-forwarded-for': ip };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (origin !== null) headers.origin = origin;
    if (fetchSite) headers['sec-fetch-site'] = fetchSite;
    if (cookie) headers.cookie = `${COOKIE}=${cookie}`;
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    const res = await handle(new Request(`${SITE}/api/account/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie') };
  };

  // Create verified account
  await call('POST', 'signup', { email: 'alice@example.com', password: 'correct horse', name: 'Alice' });
  const code = mails.at(-1).code;
  const verified = await call('POST', 'verify', { email: 'alice@example.com', code });
  const cookie = verified.cookie.match(new RegExp(`${COOKIE}=([^;]*)`))[1];

  // 1. Anti-enumeration on forgot + reset: existing vs non-existing returns exact same 400 bad_code
  await call('POST', 'forgot', { email: 'alice@example.com' });
  await call('POST', 'forgot', { email: 'nobody@example.com' });
  const resetReal = await call('POST', 'reset', { email: 'alice@example.com', code: '999999', password: 'new password 123' });
  const resetFake = await call('POST', 'reset', { email: 'nobody@example.com', code: '999999', password: 'new password 123' });
  assert.deepEqual([resetReal.status, resetReal.body], [400, { error: 'bad_code' }]);
  assert.deepEqual([resetFake.status, resetFake.body], [400, { error: 'bad_code' }]);

  // 2. Attacker IP hitting 10 wrong passwords locks out attacker IP, NOT owner IP
  for (let i = 0; i < 10; i += 1) {
    await call('POST', 'signin', { email: 'alice@example.com', password: 'wrong password' }, { ip: '198.51.100.99' });
  }
  const attackerLocked = await call('POST', 'signin', { email: 'alice@example.com', password: 'correct horse' }, { ip: '198.51.100.99' });
  assert.equal(attackerLocked.status, 429);
  const ownerSignin = await call('POST', 'signin', { email: 'alice@example.com', password: 'correct horse' }, { ip: '203.0.113.10' });
  assert.equal(ownerSignin.status, 200, 'owner from another IP must not be locked out by a single attacker IP');

  // 3. Raw IP is hashed in Postgres rate_limits
  const rlRows = (await pg.query('SELECT bucket FROM rate_limits')).rows.map((r) => r.bucket);
  assert.equal(rlRows.some((b) => b.includes('198.51.100.99') || b.includes('203.0.113.10')), false, 'raw IPs must not be stored in rate_limits');

  // 4. authorizeApp validates port range BEFORE inserting app_grants
  const verifier = 'v'.repeat(43);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const badPort = await call('POST', 'authorize', {
    clientId: 'lasso-mac', redirectUri: 'http://127.0.0.1:99999/account/callback',
    codeChallenge: challenge, codeChallengeMethod: 'S256', state: 's'.repeat(24),
  }, { cookie });
  assert.equal(badPort.status, 400);
  assert.equal((await pg.query('SELECT COUNT(*)::int AS c FROM app_grants')).rows[0].c, 0);

  // 5. Desktop app token (kind === 'app') cannot call account-management mutations
  const okAuth = await call('POST', 'authorize', {
    clientId: 'lasso-mac', redirectUri: 'http://127.0.0.1:4317/account/callback',
    codeChallenge: challenge, codeChallengeMethod: 'S256', state: 's'.repeat(24),
  }, { cookie });
  const grantCode = new URL(okAuth.body.redirect).searchParams.get('code');
  const exchanged = await call('POST', 'token', {
    grantType: 'authorization_code', code: grantCode, codeVerifier: verifier,
    clientId: 'lasso-mac', redirectUri: 'http://127.0.0.1:4317/account/callback', deviceName: 'MacBook',
  }, { origin: null });
  assert.equal(exchanged.status, 200);
  const appToken = exchanged.body.token;
  assert.equal((await call('GET', 'me', undefined, { bearer: appToken, origin: null })).status, 200);
  assert.equal((await call('PATCH', 'me', { name: 'Hacked' }, { bearer: appToken, origin: null })).status, 403);
  assert.equal((await call('GET', 'sessions', undefined, { bearer: appToken, origin: null })).status, 403);
  assert.equal((await call('POST', 'password', { current: 'correct horse', password: 'new password 1' }, { bearer: appToken, origin: null })).status, 403);
  assert.equal((await call('DELETE', 'me', { password: 'correct horse' }, { bearer: appToken, origin: null })).status, 403);

  // 6. Cookie-authenticated write requires Origin header and rejects Sec-Fetch-Site: cross-site
  assert.equal((await call('PATCH', 'me', { name: 'NoOrigin' }, { cookie, origin: null })).status, 403);
  assert.equal((await call('PATCH', 'me', { name: 'CrossSite' }, { cookie, fetchSite: 'cross-site' })).status, 403);

  // 7. Oversized current password rejected without scrypt DoS, and wrong attempts rate-limited on changePassword/deleteAccount
  const huge = await call('POST', 'password', { current: 'x'.repeat(5000), password: 'new password 123' }, { cookie });
  assert.equal(huge.status, 401);
  for (let i = 0; i < 9; i += 1) {
    await call('DELETE', 'me', { password: 'wrong password' }, { cookie });
  }
  const blockedDelete = await call('DELETE', 'me', { password: 'correct horse' }, { cookie });
  assert.equal(blockedDelete.status, 429, 'deleteAccount must enforce rate limit on wrong password attempts');
});

test('waitlist blocks non-JSON and cross-origin writes', async () => {
  const plain = new Request('https://www.mylasso.ca/api/waitlist', {
    method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://evil.example' }, body: JSON.stringify({ email: 'a@b.com' }),
  });
  assert.equal((await waitlistPost(plain)).status, 415);

  const crossOrigin = new Request('https://www.mylasso.ca/api/waitlist', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ email: 'a@b.com' }),
  });
  assert.equal((await waitlistPost(crossOrigin)).status, 403);

  const crossDelete = new Request('https://www.mylasso.ca/api/waitlist', {
    method: 'DELETE', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site', 'idempotency-key': '12345678' },
    body: JSON.stringify({ email: 'a@b.com' }),
  });
  assert.equal((await waitlistDelete(crossDelete)).status, 403);
});

test('ZIP bomb and PDF filter/recursion bombs are rejected cleanly', () => {
  // Small zip containing highly compressible payload exceeding maxOutputLength
  const zip = writeAgentZip({ 'bomb.xml': Buffer.alloc(128 * 1024, 65) }, { deflate: true });
  const reader = readAgentZip(zip, { maxOutputLength: 16 * 1024 });
  assert.throws(() => reader.read('bomb.xml'), /exceeds maximum|Cannot create|buffer|maxOutputLength/i);

  // PDF RunLength expansion cap
  const rlPayload = Buffer.from([129, 0x41, 129, 0x41, 129, 0x41, 128]); // 3 * 128 = 384 bytes
  assert.throws(() => runLength(rlPayload, 200), /maximum decoded size/);

  // PDF LZW output cap
  assert.throws(() => lzw(Buffer.from([0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01]), 1, 2), /maximum decoded size/);

  // PDF Lexer deep nesting cap
  const deepArrays = Buffer.from('['.repeat(100) + ']'.repeat(100));
  assert.throws(() => new Lexer(deepArrays).value(), /nested too deeply/);
});

test('database/blobs enforce private permissions and hosted share revoke_secret is sealed in SQLite', async (t) => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-p1-perm-'));
  const root = path.join(sandbox, 'Work');
  const dataDir = path.join(sandbox, 'data');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'Budget.csv'), 'Metric,Value\nRevenue,4820\n');
  removeAtExit(sandbox);

  const values = new Map();
  const run = async (commands) => commands.map(([op, key, ...args]) => {
    if (op === 'INCR') { const n = Number(values.get(key) || 0) + 1; values.set(key, n); return n; }
    if (op === 'EXPIRE') return 1;
    if (op === 'GET') return values.get(key) ?? null;
    if (op === 'SET') { if (args.includes('NX') && values.has(key)) return null; values.set(key, args[0]); return 'OK'; }
    if (op === 'EVAL') {
      const stored = JSON.parse(values.get(args[1]) || 'null');
      if (!stored) return 0;
      if (stored.owner !== args[2]) return -1;
      values.set(args[1], JSON.stringify({ ...stored, assets: undefined, revoked: true }));
      return 1;
    }
    throw new Error(op);
  });
  const handlers = createShareHandlers({ run });
  const app = createApplication({
    dataDir, watchProjects: false, syncConnections: false, shareBaseUrl: 'https://www.mylasso.ca',
    shareFetch: async (url, options) => handlers[options.method](new Request(url, options)),
  });
  t.after(() => app.close());

  const { project } = app.timeline.importProject(root, { id: 'owner', displayName: 'Owner', actorType: 'HUMAN_SELF' }, { watch: false });
  // Windows keeps no such modes.
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(dataDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(dataDir, 'timeline.sqlite')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(dataDir, 'blobs')).mode & 0o777, 0o700);
  }

  const cell = app.dependencies.objectsAt(project.id).find((o) => o.valueText === '4820');
  const share = await app.objectShares.createPublishedShare({
    projectId: project.id, objectId: cell.id, versionId: cell.versionId, accessScope: 'INDEXED',
  });
  const row = app.db.prepare('SELECT revoke_secret FROM object_share_publications WHERE share_id = ?').get(share.id);
  assert.ok(isEncryptedEnvelope(JSON.parse(row.revoke_secret)), 'revoke_secret must be stored as an AES-256-GCM sealed envelope in SQLite');
  await app.objectShares.revokeShare(share.token);
  assert.equal(app.objectShares.resolveShare(share.token).status, 'REVOKED');
});
