import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { createApplication } from '../src/server.js';
import { migrate } from '../website/db/migrate.mjs';
import { fromPglite } from '../website/api/_lib/accounts/db.mjs';
import { COOKIE, createAccountHandlers } from '../website/api/_lib/accounts/handlers.mjs';
import { createAccounts } from '../website/api/_lib/accounts/service.mjs';

// The site (its account handlers on a real Postgres) and a local Lasso that signs in to it.
const SITE = 'https://www.mylasso.ca';
let pg, site, mails;

before(async () => {
  pg = new PGlite();
  const db = fromPglite(pg);
  await migrate(db);
  mails = [];
  site = createAccountHandlers({
    accounts: createAccounts({ db, mail: async (m) => { mails.push(m); }, passwordCost: { logN: 10, r: 8, p: 1 } }),
    random: () => 1,
  });
});
after(() => pg.close());

/** What the person's browser does on the site: sign up, confirm, and answer the app's request. */
async function browserSignsIn(email) {
  const ask = (route, body, cookie) => site(new Request(`${SITE}/api/account/${route}`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { origin: SITE, 'content-type': 'application/json', ...(cookie ? { cookie: `${COOKIE}=${cookie}` } : {}) },
  }));
  await ask('signup', { email, password: 'correct horse', name: 'Sam' });
  const verified = await ask('verify', { email, code: mails.at(-1).code });
  return verified.headers.get('set-cookie').match(new RegExp(`${COOKIE}=([^;]*)`))[1];
}

async function authorize(cookie, appUrl) {
  const query = new URL(appUrl).searchParams;
  const response = await site(new Request(`${SITE}/api/account/authorize`, {
    method: 'POST',
    headers: { origin: SITE, 'content-type': 'application/json', cookie: `${COOKIE}=${cookie}` },
    body: JSON.stringify({
      clientId: query.get('client_id'), redirectUri: query.get('redirect_uri'), codeChallenge: query.get('code_challenge'),
      codeChallengeMethod: query.get('code_challenge_method'), state: query.get('state'),
    }),
  }));
  return (await response.json()).redirect;
}

function localLasso(t) {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-account-'));
  // Calls for the site go to its handlers; this Lasso's own server is reached with the real fetch.
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (!url.startsWith(SITE)) return globalThis.fetch(input, init);
    assert.equal(new Headers(init.headers).has('origin'), false);
    return site(new Request(url, init));
  };
  const application = createApplication({ dataDir: path.join(sandbox, 'history'), watchProjects: false, port: 0, fetch: fetchImpl, apiToken: 'local-token', syncConnections: false });
  t.after(async () => {
    await application.close();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });
  return application;
}

test('Lasso signs in through the browser, keeps its token sealed, and signs out', async (t) => {
  const application = localLasso(t);
  await new Promise((resolve) => application.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${application.server.address().port}`;
  const api = (route, method = 'GET') => fetch(`${base}${route}`, { method, headers: { authorization: 'Bearer local-token', 'content-type': 'application/json' }, body: method === 'POST' ? '{"deviceName":"Studio Mac"}' : undefined });

  assert.equal((await (await api('/api/account')).json()).signedIn, false);
  const { url } = await (await api('/api/account/sign-in', 'POST')).json();
  const opened = new URL(url);
  assert.equal(`${opened.origin}${opened.pathname}`, `${SITE}/account/`);
  assert.equal(opened.searchParams.get('redirect_uri'), `${base}/account/callback`);

  const cookie = await browserSignsIn('sam@example.com');
  const back = await authorize(cookie, url);
  // The browser returns to this computer; that page needs no API token, only its own state.
  const page = await fetch(back);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /signed in as sam@example\.com/);

  const status = await (await api('/api/account?check=1')).json();
  assert.equal(status.signedIn, true);
  assert.equal(status.user.email, 'sam@example.com');
  assert.equal(status.deviceName, 'Studio Mac');
  assert.equal(JSON.stringify(status).includes(application.account.token()), false);
  const sealed = fs.readFileSync(path.join(application.config.dataDir, 'account', 'session.json'), 'utf8');
  assert.equal(sealed.includes(application.account.token()), false);

  assert.equal((await fetch(back)).status, 400, 'a state is good once');

  const out = await (await api('/api/account/sign-out', 'POST')).json();
  assert.equal(out.signedIn, false);
  const { rows } = await pg.query("SELECT count(*)::int AS n FROM sessions WHERE kind = 'app'");
  assert.equal(rows[0].n, 0);
});

test('A token the site has revoked is forgotten at the next check', async (t) => {
  const application = localLasso(t);
  const { account } = application;
  application.config.port = 4319;
  const { url } = account.begin({ deviceName: 'Laptop' });
  const back = new URL(await authorize(await browserSignsIn('kim@example.com'), url));
  await account.finish(Object.fromEntries(back.searchParams));
  assert.equal(account.status().signedIn, true);

  await pg.query("DELETE FROM sessions WHERE kind = 'app'");
  assert.equal((await account.refresh()).signedIn, false);
});

test('A sign-in nobody started, or one cancelled in the browser, signs nothing in', async (t) => {
  const { account } = localLasso(t);
  await assert.rejects(account.finish({ state: 'made-up-state', code: 'x' }), { status: 400 });
  const { url } = account.begin();
  await assert.rejects(account.finish({ state: new URL(url).searchParams.get('state'), error: 'access_denied' }), /cancelled/);
  assert.equal(account.status().signedIn, false);
});
