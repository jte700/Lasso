import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { POST, DELETE } from '../website/api/waitlist.mjs';

// a tiny in-memory stand-in for Upstash's /pipeline endpoint, and for Resend when a sender is configured
function fakeServices() {
  const sets = new Map(), hashes = new Map(), zsets = new Map(), strings = new Map(), emails = [];
  const resend = { status: 200 };
  const hash = (k) => hashes.get(k) ?? hashes.set(k, new Map()).get(k);
  const ops = {
    INCR: (k) => { const n = Number(strings.get(k) ?? 0) + 1; strings.set(k, String(n)); return n; },
    EXPIRE: () => 1,
    SET: (k, v, ...flags) => { if (flags.includes('NX') && strings.has(k)) return null; strings.set(k, v); return 'OK'; },
    GET: (k) => strings.get(k) ?? null,
    DEL: (...keys) => keys.reduce((n, k) => n + Number(strings.delete(k) || hashes.delete(k)), 0),
    SADD: (k, v) => { const s = sets.get(k) ?? sets.set(k, new Set()).get(k); if (s.has(v)) return 0; s.add(v); return 1; },
    SREM: (k, v) => Number(sets.get(k)?.delete(v) ?? 0),
    HSET: (k, ...kv) => { for (let i = 0; i < kv.length; i += 2) hash(k).set(kv[i], String(kv[i + 1])); return kv.length / 2; },
    HGET: (k, f) => hashes.get(k)?.get(f) ?? null,
    HINCRBY: (k, f, by) => { const n = Number(hash(k).get(f) ?? 0) + by; hash(k).set(f, String(n)); return n; },
    ZADD: (k, score, v) => { (zsets.get(k) ?? zsets.set(k, new Map()).get(k)).set(v, score); return 1; },
    ZREM: (k, v) => Number(zsets.get(k)?.delete(v) ?? 0),
    EVAL: (_script, _numKeys, hashKey, idemKey, expectedOwner, email) => {
      const owner = hashes.get(hashKey)?.get('key') ?? null;
      if (!owner || owner !== expectedOwner) return 0;
      const platform = hashes.get(hashKey)?.get('platform') || 'mac-arm';
      sets.get('waitlist:emails')?.delete(email);
      zsets.get('waitlist:joined')?.delete(email);
      hashes.delete(hashKey);
      strings.delete(idemKey);
      const next = Math.max(0, Number(hash('waitlist:platforms').get(platform) ?? 0) - 1);
      hash('waitlist:platforms').set(platform, String(next));
      return 1;
    },
  };
  const fetch = async (url, init) => {
    if (url === 'https://api.resend.com/emails') { emails.push(JSON.parse(init.body)); return Response.json({ id: 'sent' }, { status: resend.status }); }
    assert.equal(url, 'https://redis.test/pipeline');
    assert.equal(init.headers.authorization, 'Bearer tok');
    return Response.json(JSON.parse(init.body).map(([cmd, ...args]) => ({ result: ops[cmd](...args) })));
  };
  return { fetch, sets, hashes, zsets, strings, emails, resend };
}

const request = (method, url, body, headers = {}) => new Request(url, {
  method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
});
const join = (body, headers) => POST(request('POST', 'https://www.mylasso.ca/api/waitlist', body, headers));
const leave = (body, key) => DELETE(request('DELETE', 'https://www.mylasso.ca/api/waitlist', body, key ? { 'idempotency-key': key } : {}));

function connect(t, env = {}) {
  const services = fakeServices(), realFetch = globalThis.fetch;
  globalThis.fetch = services.fetch;
  Object.assign(process.env, { KV_REST_API_URL: 'https://redis.test/', KV_REST_API_TOKEN: 'tok' }, env);
  t.after(() => {
    globalThis.fetch = realFetch;
    for (const name of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', ...Object.keys(env)]) delete process.env[name];
  });
  return services;
}

test('A signup is stored once and counted once, with or without an email sender', async (t) => {
  const db = connect(t);

  let res = await join({ email: ' Sam@Example.com ', name: 'Sam', platform: 'windows', source: 'top', page: '/' }, { 'x-vercel-ip-country': 'CA', 'idempotency-key': 'key-sam-0001' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, verify: false });
  const row = db.hashes.get('waitlist:sam@example.com');
  assert.equal(row.get('name'), 'Sam');
  assert.equal(row.get('platform'), 'windows');
  assert.equal(row.get('country'), 'CA');
  assert.ok(db.zsets.get('waitlist:joined').has('sam@example.com'));

  res = await join({ email: 'sam@example.com', platform: 'mac-arm' });
  assert.deepEqual(await res.json(), { ok: true, verify: false });
  assert.equal(db.hashes.get('waitlist:platforms').get('windows'), '1');
  assert.equal(db.hashes.get('waitlist:platforms').get('mac-arm'), undefined, 'a repeat signup is not counted again');

  res = await join({ email: 'x@example.com', platform: 'linux' });
  assert.equal(db.hashes.get('waitlist:x@example.com').get('platform'), 'mac-arm', 'unknown platforms fall back to Apple silicon');
});

test('A retried request with the same key is answered once', async (t) => {
  const db = connect(t);
  const first = await join({ email: 'ada@example.com', platform: 'mac-intel' }, { 'idempotency-key': 'key-ada-0001' });
  const again = await join({ email: 'ada@example.com', platform: 'mac-intel' }, { 'idempotency-key': 'key-ada-0001' });
  assert.deepEqual(await again.json(), await first.json());
  assert.equal(db.hashes.get('waitlist:platforms').get('mac-intel'), '1');
});

test('Undo removes a signup only with the key that made it', async (t) => {
  const db = connect(t);
  await join({ email: 'lee@example.com', platform: 'windows' }, { 'idempotency-key': 'key-lee-0001' });

  assert.equal((await leave({ email: 'lee@example.com' }, 'key-someone-else')).status, 403);
  assert.ok(db.sets.get('waitlist:emails').has('lee@example.com'));

  const res = await leave({ email: 'lee@example.com' }, 'key-lee-0001');
  assert.equal(res.status, 200);
  assert.ok(!db.sets.get('waitlist:emails').has('lee@example.com'));
  assert.equal(db.hashes.get('waitlist:lee@example.com'), undefined);
  assert.equal(db.hashes.get('waitlist:platforms').get('windows'), '0');
});

test('Joining sends one welcome email, with no code to enter', async (t) => {
  const db = connect(t, { RESEND_API_KEY: 'resend-test', WAITLIST_FROM: 'Lasso <list@example.com>' });
  const res = await join({ email: 'kim@example.com', name: '<b>Kim</b>', platform: 'mac-intel' });
  assert.deepEqual(await res.json(), { ok: true, verify: false });

  assert.equal(db.emails.length, 1);
  const [{ from, to, subject, text, html }] = db.emails;
  assert.equal(from, 'Lasso <list@example.com>');
  assert.deepEqual(to, ['kim@example.com']);
  assert.equal(subject, 'You are on the Lasso waitlist');
  for (const version of [text, html]) {
    assert.match(version, /download link for macOS on Intel when your spot opens/);
    assert.match(version, /support@mylasso\.ca/);
    assert.doesNotMatch(version.replace(/<style>[\s\S]*?<\/style>/, ''), /code/i, 'nothing to enter');
  }
  assert.ok(html.includes('&lt;b&gt;Kim&lt;/b&gt;') && !html.includes('<b>Kim</b>'), 'a name cannot add markup');

  await join({ email: 'kim@example.com', name: 'Kim' });
  assert.equal(db.emails.length, 1, 'joining again sends nothing more');
});

test('The welcome email opens with the Lasso letters, dark in dark mode and still for less motion', async (t) => {
  const db = connect(t, { RESEND_API_KEY: 'resend-test' });
  await join({ email: 'kim@example.com', name: 'Kim' });
  const { html } = db.emails[0];

  assert.match(html, /<img[^>]+src="https:\/\/www\.mylasso\.ca\/assets\/img\/email\/lasso-letters\.gif"[^>]+alt="Lasso"/);
  assert.match(html, /<source media="\(prefers-color-scheme: dark\)" srcset="[^"]+lasso-letters-dark\.gif"/);
  assert.match(html, /<source media="\(prefers-reduced-motion: reduce\)" srcset="[^"]+lasso-letters\.png"/);
  for (const [, file] of html.matchAll(/https:\/\/www\.mylasso\.ca\/(assets\/[^"]+)/g)) {
    assert.ok(existsSync(new URL(`../website/${file}`, import.meta.url)), `${file} is on the site`);
  }
});

test('A signup stands when its email cannot be sent', async (t) => {
  const db = connect(t, { RESEND_API_KEY: 'resend-test' });
  t.mock.method(console, 'error', () => {});
  db.resend.status = 500;
  const res = await join({ email: 'kim@example.com', name: 'Kim' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, verify: false });
  assert.ok(db.sets.get('waitlist:emails').has('kim@example.com'));
});

test('Joining, undoing and joining again cannot flood an inbox', async (t) => {
  const db = connect(t, { RESEND_API_KEY: 'resend-test' });
  for (const key of ['key-kim-0001', 'key-kim-0002', 'key-kim-0003']) {
    assert.equal((await join({ email: 'kim@example.com' }, { 'idempotency-key': key })).status, 200);
    assert.equal((await leave({ email: 'kim@example.com' }, key)).status, 200);
  }
  assert.equal(db.emails.length, 1);
});

test('Bad requests, bots and floods are turned away', async (t) => {
  const db = connect(t);
  assert.equal((await join({ email: 'nope' })).status, 400);
  assert.equal((await join('{not json')).status, 400);
  assert.equal((await join({ email: 'bot@example.com', company: 'spam' })).status, 200);
  assert.ok(!db.sets.get('waitlist:emails')?.has('bot@example.com'), 'honeypot signups are dropped');

  for (let i = 0; i < 20; i++) await join({ email: `n${i}@example.com` });
  assert.equal((await join({ email: 'late@example.com' })).status, 429);
});

test('The waitlist reports when storage is not connected', async () => {
  delete process.env.KV_REST_API_URL; delete process.env.UPSTASH_REDIS_REST_URL;
  assert.equal((await join({ email: 'sam@example.com' })).status, 503);
});
