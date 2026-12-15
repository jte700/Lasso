// POST   /api/waitlist   saves a signup (name, email, platform) and, when an email sender is configured, emails a welcome.
// DELETE /api/waitlist   removes a signup; allowed only with the Idempotency-Key that created it (the site's Undo).
// Requests carry an Idempotency-Key header, so a retry or double click is answered once. Storage: see _waitlist-store.mjs.

import { createHash } from 'node:crypto';
import { EMAIL, IDEMPOTENCY_KEY, PLATFORMS, clip, idempotent, json, readBody, redis, sendWelcome, withinRateLimit } from './_waitlist-store.mjs';

const hashKey = (key) => createHash('sha256').update(String(key)).digest('hex');

function siteOrigin(request) {
  const url = new URL(request.url);
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host;
  const proto = request.headers.get('x-forwarded-proto') || url.protocol.replace(':', '');
  return `${proto}://${host}`;
}

function isAllowedWrite(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return { ok: false, status: 415, error: 'send_json' };
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return { ok: false, status: 403, error: 'wrong_origin' };
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== siteOrigin(request)) return { ok: false, status: 403, error: 'wrong_origin' };
  return { ok: true };
}

// Atomic undo: verifies the hashed key and decrements the platform counter at most once (floor 0).
const ATOMIC_DELETE = `local owner = redis.call('HGET', KEYS[1], 'key')
if not owner or owner ~= ARGV[1] then return 0 end
local platform = redis.call('HGET', KEYS[1], 'platform') or 'mac-arm'
redis.call('SREM', 'waitlist:emails', ARGV[2])
redis.call('ZREM', 'waitlist:joined', ARGV[2])
redis.call('DEL', KEYS[1], KEYS[2])
local next = redis.call('HINCRBY', 'waitlist:platforms', platform, -1)
if next < 0 then redis.call('HSET', 'waitlist:platforms', platform, 0) end
return 1`;

async function join(run, request, body, key) {
  const email = clip(body.email, 254).toLowerCase();
  const name = clip(body.name, 80);
  const platform = PLATFORMS.has(body.platform) ? body.platform : 'mac-arm';
  const [added] = await run([['SADD', 'waitlist:emails', email]]);
  if (added === 1) {
    const now = Date.now();
    await run([
      ['HSET', `waitlist:${email}`, 'name', name, 'email', email, 'platform', platform, 'source', clip(body.source, 40), 'page', clip(body.page, 100),
        'country', clip(request.headers.get('x-vercel-ip-country'), 8), 'joinedAt', new Date(now).toISOString(), 'key', key ? hashKey(key) : ''],
      ['ZADD', 'waitlist:joined', now, email],
      ['HINCRBY', 'waitlist:platforms', platform, 1],
    ]);
    await sendWelcome(run, { email, name, platform });
  }
  // Never reveal whether an email was already on the waitlist; verify: false tells older clients no code is expected.
  return { status: 200, body: { ok: true, verify: false } };
}

export async function POST(request) {
  const check = isAllowedWrite(request);
  if (!check.ok) return json(check.status, { error: check.error });
  const body = await readBody(request);
  if (!body) return json(400, { error: 'bad_json' });
  if (body.company) return json(200, { ok: true, verify: false }); // honeypot: bots get a quiet success
  if (!EMAIL.test(clip(body.email, 254))) return json(400, { error: 'bad_email' });

  const run = redis();
  if (!run) return json(503, { error: 'not_configured' });
  try {
    if (!(await withinRateLimit(run, request))) return json(429, { error: 'rate_limited' });
    return await idempotent(run, request, (key) => join(run, request, body, key));
  } catch (err) {
    console.error('waitlist', err);
    return json(502, { error: 'store_failed' });
  }
}

export async function DELETE(request) {
  const check = isAllowedWrite(request);
  if (!check.ok) return json(check.status, { error: check.error });
  const body = await readBody(request);
  const key = request.headers.get('idempotency-key') || '';
  if (!body || !EMAIL.test(clip(body.email, 254)) || !IDEMPOTENCY_KEY.test(key)) return json(400, { error: 'bad_request' });
  const email = clip(body.email, 254).toLowerCase();

  const run = redis();
  if (!run) return json(503, { error: 'not_configured' });
  try {
    if (!(await withinRateLimit(run, request))) return json(429, { error: 'rate_limited' });
    const [removed] = await run([['EVAL', ATOMIC_DELETE, 2, `waitlist:${email}`, `waitlist:idem:${key}`, hashKey(key), email]]);
    if (removed !== 1) return json(403, { error: 'not_yours' });
    return json(200, { ok: true });
  } catch (err) {
    console.error('waitlist delete', err);
    return json(502, { error: 'store_failed' });
  }
}

export function GET() {
  return json(405, { error: 'method_not_allowed' });
}
