// The waitlist's storage, limits and email, used by /api/waitlist. Vercel does not route files that start with "_".
// Storage is Upstash Redis over its REST API, so the site needs no package.json or install step.
//
// Keys:
//   waitlist:emails          set of every email, so a repeat signup is not counted twice
//   waitlist:joined          sorted set, email scored by signup time (ms)
//   waitlist:<email>         hash: name, email, platform, source, page, country, joinedAt
//   waitlist:platforms       hash: mac-arm / mac-intel / windows counters
//   waitlist:idem:<key>      the JSON answer already given for an Idempotency-Key (24 hours)
//   waitlist:mailed:<email>  set once the welcome email goes out (1 hour), so joining, undoing and joining again sends one
//   waitlist:rl:<ip>         requests from one address this hour (rate limit)

import { createHash } from 'node:crypto';
import { letter } from './_lib/accounts/mail.mjs';

// Each platform, as the form and the email name it.
export const PLATFORMS = new Map([['mac-arm', 'macOS on Apple silicon'], ['mac-intel', 'macOS on Intel'], ['windows', 'Windows']]);
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9._-]{8,80}$/;
const MAILED_TTL_SECONDS = 3600;
const IDEMPOTENCY_TTL_SECONDS = 86400;
const REQUESTS_PER_HOUR = 20;

export const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export const clip = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

// The Vercel Upstash integration names these KV_REST_API_*; a database made in Upstash's own console uses UPSTASH_REDIS_REST_*.
export function redis(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return async (commands) => {
    const response = await fetch(`${url.replace(/\/$/, '')}/pipeline`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(commands) });
    if (!response.ok) throw new Error(`redis ${response.status}`);
    const results = await response.json();
    const failed = results.find((r) => r.error);
    if (failed) throw new Error(`redis ${failed.error}`);
    return results.map((r) => r.result);
  };
}

const MAX_BODY_BYTES = 16 * 1024;

export async function readBody(request) {
  try {
    const length = Number(request.headers.get('content-length') || 0);
    if (length > MAX_BODY_BYTES) return null;
    const raw = await request.text();
    if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return null;
    const body = JSON.parse(raw);
    return body && typeof body === 'object' ? body : null;
  } catch (err) {
    return null;
  }
}

export async function withinRateLimit(run, request) {
  // Prefer Vercel's trusted edge header rather than the spoofable leftmost x-forwarded-for.
  const vercelIp = (request.headers.get('x-vercel-forwarded-for') || '').split(',')[0].trim();
  const realIp = (request.headers.get('x-real-ip') || '').trim();
  const forwarded = (request.headers.get('x-forwarded-for') || '').split(',').map((s) => s.trim()).filter(Boolean).at(-1) || '';
  const ip = vercelIp || realIp || forwarded || 'unknown';
  const ipHash = createHash('sha256').update(ip).digest('hex').slice(0, 32);
  const [hits] = await run([['INCR', `waitlist:rl:${ipHash}`], ['EXPIRE', `waitlist:rl:${ipHash}`, 3600, 'NX']]);
  return hits <= REQUESTS_PER_HOUR;
}

/* Idempotency: the first request with a key does the work and stores its answer;
   any repeat of that key gets the stored answer and does nothing. */
export async function idempotent(run, request, work) {
  const key = request.headers.get('idempotency-key') || '';
  if (!IDEMPOTENCY_KEY.test(key)) { const { status, body } = await work(''); return json(status, body); }
  const slot = `waitlist:idem:${key}`;
  const [claimed] = await run([['SET', slot, 'pending', 'NX', 'EX', IDEMPOTENCY_TTL_SECONDS]]);
  if (claimed !== 'OK') {
    const [stored] = await run([['GET', slot]]);
    if (stored && stored !== 'pending') { const { status, body } = JSON.parse(stored); return json(status, body); }
    return json(409, { error: 'in_progress' });
  }
  try {
    const { status, body, remember = true } = await work(key);
    if (remember) await run([['SET', slot, JSON.stringify({ status, body }), 'EX', IDEMPOTENCY_TTL_SECONDS]]);
    else await run([['DEL', slot]]);
    return json(status, body);
  } catch (err) {
    await run([['DEL', slot]]); // a failed attempt must stay retryable under the same key
    throw err;
  }
}

/* Sends the welcome email with Resend when RESEND_API_KEY is set, at most once an hour to an address. The signup is
   saved by then and stands whether or not the email goes out, so a failure is only logged. */
export async function sendWelcome(run, { email, name, platform }, env = process.env) {
  if (!env.RESEND_API_KEY) return;
  try {
    const [first] = await run([['SET', `waitlist:mailed:${email}`, '1', 'NX', 'EX', MAILED_TTL_SECONDS]]);
    if (first !== 'OK') return;
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: env.WAITLIST_FROM || 'Lasso <support@mylasso.ca>',
        to: [email],
        ...letter({ kind: 'waitlist', name, platform: PLATFORMS.get(platform) }),
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`resend ${response.status}`);
  } catch (err) {
    console.error('waitlist welcome', err);
  }
}
