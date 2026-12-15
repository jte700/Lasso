import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../website/db/migrate.mjs';
import { fromPglite } from '../website/api/_lib/accounts/db.mjs';
import { COOKIE, createAccountHandlers } from '../website/api/_lib/accounts/handlers.mjs';
import { createAccounts } from '../website/api/_lib/accounts/service.mjs';
import { hashPassword, needsRehash, verifyPassword } from '../website/api/_lib/accounts/secrets.mjs';
import { letter, resendMailer } from '../website/api/_lib/accounts/mail.mjs';

// One real Postgres (PGlite) for the file, emptied before each test.
const SITE = 'https://www.mylasso.ca';
const CHEAP = { logN: 10, r: 8, p: 1 };
let pg, db, mails, clock, handle;

before(async () => {
  pg = new PGlite();
  db = fromPglite(pg);
  await migrate(db);
});
after(() => pg.close());
beforeEach(async () => {
  await pg.exec('TRUNCATE users, sessions, email_codes, app_grants, rate_limits, account_events RESTART IDENTITY CASCADE');
  mails = [];
  clock = new Date('2026-12-09T12:00:00Z');
  const accounts = createAccounts({ db, mail: async (m) => { mails.push(m); }, now: () => clock, passwordCost: CHEAP });
  handle = createAccountHandlers({ accounts, random: () => 1 });
});

const tick = (ms) => { clock = new Date(clock.getTime() + ms); };
const lastCode = (to) => mails.filter((m) => m.to === to && m.code).at(-1)?.code;
const tokenOf = (cookie) => cookie?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] ?? null;

async function call(method, route, body, { cookie, bearer, origin = SITE, ip = '203.0.113.7' } = {}) {
  const headers = { 'x-vercel-forwarded-for': ip };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (origin) headers.origin = origin;
  if (cookie) headers.cookie = `${COOKIE}=${cookie}`;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const response = await handle(new Request(`${SITE}/api/account/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie') };
}

/** A confirmed account, and the browser session its confirmation opened. */
async function account(email = 'sam@example.com', password = 'correct horse') {
  await call('POST', 'signup', { email, password, name: 'Sam' });
  const verified = await call('POST', 'verify', { email, code: lastCode(email) });
  assert.equal(verified.status, 200);
  return { email, password, session: tokenOf(verified.cookie) };
}

test('A new account is confirmed by its emailed code, which signs the browser in', async () => {
  const signup = await call('POST', 'signup', { email: ' Sam@Example.com ', password: 'correct horse', name: 'Sam' });
  assert.deepEqual(signup.body, { ok: true, verify: true });
  assert.equal(mails.length, 1);
  assert.equal(mails[0].kind, 'verify');
  assert.match(mails[0].code, /^\d{6}$/);

  const early = await call('POST', 'signin', { email: 'sam@example.com', password: 'correct horse' });
  assert.equal(early.status, 403);
  assert.equal(early.body.error, 'unverified');

  const verified = await call('POST', 'verify', { email: 'sam@example.com', code: lastCode('sam@example.com') });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.user.email, 'sam@example.com');
  assert.equal(verified.body.user.emailVerified, true);
  assert.match(verified.cookie, /HttpOnly; Secure; SameSite=Lax/);

  const me = await call('GET', 'me', undefined, { cookie: tokenOf(verified.cookie) });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.name, 'Sam');
  assert.equal(me.body.session.kind, 'web');
});

test('No token, password or code is stored as given', async () => {
  const { session } = await account();
  const { rows: [user] } = await pg.query('SELECT password_hash FROM users');
  assert.match(user.password_hash, /^scrypt\$10\$8\$1\$/);
  const { rows: [stored] } = await pg.query('SELECT token_hash FROM sessions');
  assert.equal(stored.token_hash, createHash('sha256').update(session).digest('hex'));
});

test('Sign-up answers the same for an address that has an account, and its owner gets a notice, not a code', async () => {
  await account();
  mails.length = 0;
  const again = await call('POST', 'signup', { email: 'sam@example.com', password: 'another password', name: 'Mallory' });
  assert.deepEqual(again.body, { ok: true, verify: true });
  assert.deepEqual(mails.map((m) => [m.kind, m.code]), [['exists', undefined]]);
  const old = await call('POST', 'signin', { email: 'sam@example.com', password: 'correct horse' });
  assert.equal(old.status, 200);
});

test('An address nobody has confirmed goes to the sign-up that confirms it', async () => {
  await call('POST', 'signup', { email: 'sam@example.com', password: 'first password', name: 'First' });
  await call('POST', 'signup', { email: 'sam@example.com', password: 'second password', name: 'Second' });
  await call('POST', 'verify', { email: 'sam@example.com', code: lastCode('sam@example.com') });
  assert.equal((await call('POST', 'signin', { email: 'sam@example.com', password: 'first password' })).status, 401);
  const signin = await call('POST', 'signin', { email: 'sam@example.com', password: 'second password' });
  assert.equal(signin.status, 200);
  assert.equal(signin.body.user.name, 'Second');
});

test('A wrong password and an unknown address are one error, and ten misses close the address for a while', async () => {
  await account();
  const unknown = await call('POST', 'signin', { email: 'nobody@example.com', password: 'whatever pass' });
  const wrong = await call('POST', 'signin', { email: 'sam@example.com', password: 'wrong password' });
  assert.deepEqual([unknown.status, unknown.body], [401, { error: 'wrong_credentials' }]);
  assert.deepEqual([wrong.status, wrong.body], [401, { error: 'wrong_credentials' }]);

  for (let i = 0; i < 9; i += 1) await call('POST', 'signin', { email: 'sam@example.com', password: 'wrong password' });
  const locked = await call('POST', 'signin', { email: 'sam@example.com', password: 'correct horse' });
  assert.deepEqual([locked.status, locked.body.error], [429, 'too_many_attempts']);

  tick(15 * 60_000);
  assert.equal((await call('POST', 'signin', { email: 'sam@example.com', password: 'correct horse' })).status, 200);
});

test('A code allows five tries and lasts ten minutes', async () => {
  await call('POST', 'signup', { email: 'sam@example.com', password: 'correct horse', name: 'Sam' });
  const code = lastCode('sam@example.com');
  const wrongCode = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i += 1) assert.equal((await call('POST', 'verify', { email: 'sam@example.com', code: wrongCode })).body.error, 'bad_code');
  assert.equal((await call('POST', 'verify', { email: 'sam@example.com', code })).body.error, 'bad_code');

  await call('POST', 'resend', { email: 'sam@example.com' });
  tick(10 * 60_000 + 1);
  assert.equal((await call('POST', 'verify', { email: 'sam@example.com', code: lastCode('sam@example.com') })).body.error, 'bad_code');
});

test('A reset code sets a new password and signs the account out everywhere else', async () => {
  const { session } = await account();
  const forgot = await call('POST', 'forgot', { email: 'sam@example.com' });
  const unknown = await call('POST', 'forgot', { email: 'nobody@example.com' });
  assert.deepEqual(forgot.body, unknown.body);
  assert.equal(mails.at(-1).kind, 'reset');

  const reset = await call('POST', 'reset', { email: 'sam@example.com', code: lastCode('sam@example.com'), password: 'brand new pass' });
  assert.equal(reset.status, 200);
  assert.equal((await call('GET', 'me', undefined, { cookie: session })).status, 401);
  assert.equal((await call('GET', 'me', undefined, { cookie: tokenOf(reset.cookie) })).status, 200);
  assert.equal((await call('POST', 'signin', { email: 'sam@example.com', password: 'brand new pass' })).status, 200);
});

test('Writes from another site, or not sent as JSON, are refused', async () => {
  const { session } = await account();
  const crossSite = await call('POST', 'signout', undefined, { cookie: session, origin: 'https://evil.example' });
  assert.deepEqual([crossSite.status, crossSite.body.error], [403, 'wrong_origin']);
  const form = await handle(new Request(`${SITE}/api/account/signin`, {
    method: 'POST', headers: { origin: SITE, 'content-type': 'text/plain' }, body: JSON.stringify({ email: 'sam@example.com', password: 'correct horse' }),
  }));
  assert.equal(form.status, 415);
  assert.equal((await call('GET', 'me', undefined, { cookie: session })).status, 200);
});

test('Sessions are listed, and one can be ended from another', async () => {
  const { session: first } = await account();
  const second = tokenOf((await call('POST', 'signin', { email: 'sam@example.com', password: 'correct horse' }, { ip: '198.51.100.4' })).cookie);
  const listed = await call('GET', 'sessions', undefined, { cookie: second });
  assert.equal(listed.body.sessions.length, 2);
  const other = listed.body.sessions.find((s) => !s.current);
  assert.equal((await call('DELETE', `sessions?id=${other.id}`, undefined, { cookie: second })).status, 200);
  assert.equal((await call('GET', 'me', undefined, { cookie: first })).status, 401);

  const out = await call('POST', 'signout', undefined, { cookie: second });
  assert.match(out.cookie, /Max-Age=0/);
  assert.equal((await call('GET', 'me', undefined, { cookie: second })).status, 401);
});

test('A web session lasts thirty days', async () => {
  const { session } = await account();
  tick(30 * 86_400_000 - 1000);
  assert.equal((await call('GET', 'me', undefined, { cookie: session })).status, 200);
  tick(2000);
  assert.equal((await call('GET', 'me', undefined, { cookie: session })).status, 401);
});

test('Changing the password needs the current one and ends the other sessions', async () => {
  const { session } = await account();
  const other = tokenOf((await call('POST', 'signin', { email: 'sam@example.com', password: 'correct horse' })).cookie);
  assert.equal((await call('POST', 'password', { current: 'nope nope', password: 'brand new pass' }, { cookie: session })).status, 401);
  assert.equal((await call('POST', 'password', { current: 'correct horse', password: 'brand new pass' }, { cookie: session })).status, 200);
  assert.equal((await call('GET', 'me', undefined, { cookie: session })).status, 200);
  assert.equal((await call('GET', 'me', undefined, { cookie: other })).status, 401);
});

test('Deleting an account needs its password and leaves nothing behind', async () => {
  const { session } = await account();
  assert.equal((await call('DELETE', 'me', { password: 'wrong one!' }, { cookie: session })).status, 401);
  assert.equal((await call('DELETE', 'me', { password: 'correct horse' }, { cookie: session })).status, 200);
  for (const table of ['users', 'sessions', 'account_events']) {
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, table);
  }
});

function pkce() {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

test('A desktop app signs in through the browser with a one-time code and its PKCE verifier', async () => {
  const { session } = await account();
  const { verifier, challenge } = pkce();
  const redirectUri = 'http://127.0.0.1:4319/account/callback';
  const state = randomBytes(18).toString('base64url');

  const granted = await call('POST', 'authorize', { clientId: 'lasso-mac', redirectUri, codeChallenge: challenge, codeChallengeMethod: 'S256', state }, { cookie: session });
  assert.equal(granted.status, 200);
  assert.equal(granted.body.app, 'Lasso for Mac');
  const back = new URL(granted.body.redirect);
  assert.equal(`${back.origin}${back.pathname}`, redirectUri);
  assert.equal(back.searchParams.get('state'), state);

  const exchange = { grantType: 'authorization_code', code: back.searchParams.get('code'), codeVerifier: verifier, clientId: 'lasso-mac', redirectUri, deviceName: 'Sam’s MacBook Air' };
  assert.equal((await call('POST', 'token', exchange, { origin: SITE })).body.error, 'desktop_only');
  const issued = await call('POST', 'token', exchange, { origin: null });
  assert.equal(issued.status, 200);
  assert.equal(issued.body.user.email, 'sam@example.com');

  const me = await call('GET', 'me', undefined, { bearer: issued.body.token, origin: null });
  assert.equal(me.body.session.kind, 'app');
  const listed = await call('GET', 'sessions', undefined, { cookie: session });
  assert.deepEqual(listed.body.sessions.filter((s) => s.kind === 'app').map((s) => [s.app, s.deviceName]), [['Lasso for Mac', 'Sam’s MacBook Air']]);

  const replay = await call('POST', 'token', exchange, { origin: null });
  assert.deepEqual([replay.status, replay.body.error], [400, 'invalid_grant']);
});

test('A desktop code is refused without its verifier, after five minutes, or for another address', async () => {
  const { session } = await account();
  const redirectUri = 'http://localhost:51234/account/callback';
  const grant = async () => {
    const { verifier, challenge } = pkce();
    const { body } = await call('POST', 'authorize', { clientId: 'lasso-windows', redirectUri, codeChallenge: challenge, codeChallengeMethod: 'S256', state: 'state-0123456789abcdef' }, { cookie: session });
    return { verifier, code: new URL(body.redirect).searchParams.get('code') };
  };
  const exchange = (code, codeVerifier, uri = redirectUri) => call('POST', 'token', { grantType: 'authorization_code', code, codeVerifier, clientId: 'lasso-windows', redirectUri: uri }, { origin: null });

  const stolen = await grant();
  assert.equal((await exchange(stolen.code, pkce().verifier)).body.error, 'invalid_grant');
  const late = await grant();
  tick(5 * 60_000 + 1);
  assert.equal((await exchange(late.code, late.verifier)).body.error, 'invalid_grant');
  const moved = await grant();
  assert.equal((await exchange(moved.code, moved.verifier, 'http://localhost:9/account/callback')).body.error, 'invalid_grant');

  for (const redirect of ['https://evil.example/account/callback', 'http://127.0.0.1.evil.example:80/account/callback', 'http://127.0.0.1:4319/other']) {
    const refused = await call('POST', 'authorize', { clientId: 'lasso-mac', redirectUri: redirect, codeChallenge: pkce().challenge, codeChallengeMethod: 'S256', state: 'state-0123456789abcdef' }, { cookie: session });
    assert.equal(refused.body.error, 'bad_redirect', redirect);
  }
});

test('Only the signed-in browser can authorize an app, never an app token', async () => {
  const { session } = await account();
  const { verifier, challenge } = pkce();
  const redirectUri = 'http://127.0.0.1:4319/account/callback';
  const { body } = await call('POST', 'authorize', { clientId: 'lasso-mac', redirectUri, codeChallenge: challenge, codeChallengeMethod: 'S256', state: 'state-0123456789abcdef' }, { cookie: session });
  const { body: issued } = await call('POST', 'token', { grantType: 'authorization_code', code: new URL(body.redirect).searchParams.get('code'), codeVerifier: verifier, clientId: 'lasso-mac', redirectUri }, { origin: null });
  const again = await call('POST', 'authorize', { clientId: 'lasso-mac', redirectUri, codeChallenge: challenge, codeChallengeMethod: 'S256', state: 'state-0123456789abcdef' }, { bearer: issued.token, origin: null });
  assert.deepEqual([again.status, again.body.error], [403, 'browser_only']);
});

test('Routes reached through the site rewrite work the same', async () => {
  await call('POST', 'signup', { email: 'sam@example.com', password: 'correct horse', name: 'Sam' });
  const response = await handle(new Request(`${SITE}/api/account?route=verify`, {
    method: 'POST', headers: { origin: SITE, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'sam@example.com', code: lastCode('sam@example.com') }),
  }));
  assert.equal(response.status, 200);
  assert.equal((await handle(new Request(`${SITE}/api/account/nowhere`))).status, 404);
});

test('Without a database or an email sender the routes say so', async () => {
  const closed = createAccountHandlers({ accounts: async () => null });
  const response = await closed(new Request(`${SITE}/api/account/me`));
  assert.deepEqual([response.status, await response.json()], [503, { error: 'not_configured' }]);
  handle = createAccountHandlers({ accounts: createAccounts({ db, mail: null, now: () => clock, passwordCost: CHEAP }) });
  const signup = await call('POST', 'signup', { email: 'sam@example.com', password: 'correct horse' });
  assert.deepEqual([signup.status, signup.body.error], [503, 'email_not_configured']);
});

test('Expired sessions, codes and grants are swept', async () => {
  await account();
  await call('POST', 'forgot', { email: 'sam@example.com' });
  tick(31 * 86_400_000);
  await createAccounts({ db, now: () => clock }).sweep();
  for (const table of ['sessions', 'email_codes', 'app_grants', 'rate_limits']) {
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, table);
  }
});

test('A password hash verifies its own password, and an older, cheaper one is upgraded at sign-in', async () => {
  const hash = await hashPassword('correct horse', CHEAP);
  assert.equal(await verifyPassword('correct horse', hash), true);
  assert.equal(await verifyPassword('correct horsf', hash), false);
  assert.equal(await verifyPassword('correct horse', 'scrypt$99$8$1$x$y'), false);
  assert.equal(needsRehash(hash, { logN: 11, r: 8, p: 1 }), true);

  await account();
  handle = createAccountHandlers({ accounts: createAccounts({ db, mail: async () => {}, now: () => clock, passwordCost: { logN: 11, r: 8, p: 1 } }) });
  assert.equal((await call('POST', 'signin', { email: 'sam@example.com', password: 'correct horse' })).status, 200);
  assert.match((await pg.query('SELECT password_hash FROM users')).rows[0].password_hash, /^scrypt\$11\$/);
});

test('The migrations run once', async () => {
  assert.deepEqual(await migrate(db), []);
});

test('Each email says what its code is for', () => {
  assert.match(letter({ kind: 'verify', code: '123456' }).subject, /123456/);
  assert.match(letter({ kind: 'reset', code: '654321' }).text, /new password/);
  assert.doesNotMatch(letter({ kind: 'exists', name: 'Sam' }).text, /\d{6}/);
});

test('Each email has a version in Lasso\'s look, with the logo, the code in its own box and the same words', () => {
  // Arrange
  const kinds = [{ kind: 'verify', code: '123456' }, { kind: 'reset', code: '654321' }, { kind: 'exists' }];

  for (const { kind, code } of kinds) {
    // Act
    const { html, text } = letter({ kind, name: 'Sam', code });

    // Assert
    assert.match(html, /^<!DOCTYPE html>/);
    assert.match(html, /<img class="light-only" src="https:\/\/www\.mylasso\.ca\/assets\/img\/email\/lasso-mascot\.png"/);
    assert.match(html, /Hi Sam,/);
    const note = text.split('\n\n').at(-2);
    assert.ok(html.includes(note.replaceAll('"', '&quot;')), `${kind}: the closing note is in both versions`);
    if (code) assert.match(html, new RegExp(`class="code"[^>]*>${code}<`));
    else assert.match(html, /href="https:\/\/www\.mylasso\.ca\/account\/"/);
  }
});

test('A name in an email is written as text, never as markup', () => {
  // Act
  const { html } = letter({ kind: 'verify', name: '<a href="x">Sam</a> & co', code: '123456' });

  // Assert
  assert.doesNotMatch(html, /<a href="x">/);
  assert.match(html, /Hi &lt;a href=&quot;x&quot;&gt;Sam&lt;\/a&gt; &amp; co,/);
});

test('Resend is sent both versions of an email from support@mylasso.ca', async () => {
  // Arrange
  let sent;
  const fetchImpl = async (url, { body }) => { sent = { url, body: JSON.parse(body) }; return { ok: true }; };
  const send = resendMailer({ RESEND_API_KEY: 're_test' }, fetchImpl);

  // Act
  await send({ to: 'sam@example.com', kind: 'verify', name: 'Sam', code: '123456' });

  // Assert
  assert.equal(sent.url, 'https://api.resend.com/emails');
  assert.equal(sent.body.from, 'Lasso <support@mylasso.ca>');
  assert.deepEqual(sent.body.to, ['sam@example.com']);
  assert.match(sent.body.text, /Enter 123456/);
  assert.match(sent.body.html, /123456/);
});
