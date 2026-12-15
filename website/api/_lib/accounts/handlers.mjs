// /api/account/<route>: the account service over HTTP.
//
//   POST   signup    {email, password, name}     emails a code; same answer whether or not the address has an account
//   POST   verify    {email, code}               confirms the address and signs this browser in
//   POST   resend    {email}                     another confirmation code
//   POST   signin    {email, password}           signs this browser in (403 unverified: a new code was sent)
//   POST   signout                               ends this session
//   POST   forgot    {email}                     emails a reset code
//   POST   reset     {email, code, password}     new password; every other session ends
//   GET    me                                    who is signed in
//   PATCH  me        {name}
//   DELETE me        {password}                  deletes the account and everything recorded about it
//   POST   password  {current, password}         changes it; every other session ends
//   GET    sessions                              where the account is signed in
//   DELETE sessions  ?id=<id>, or none for every session but this one
//   POST   authorize {clientId, redirectUri, codeChallenge, codeChallengeMethod, state}   browser half of a desktop sign-in
//   POST   token     {grantType, code, codeVerifier, clientId, redirectUri, deviceName}  app half: returns the app's token
//
// A browser is signed in by an HttpOnly cookie; an app sends its token as a
// Bearer header. Two checks keep other sites out: every write is JSON (so a
// cross-site page needs a CORS preflight, which is never granted), and a
// browser's write must come from this site's own origin. The token route
// takes no browser at all, as the share upload route does not.

import { AccountError } from './service.mjs';

export const COOKIE = '__Host-lasso_account';
const MAX_BODY = 16 * 1024;
const HEADERS = {
  'content-type': 'application/json',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

function json(status, body, cookie = null) {
  const headers = new Headers(HEADERS);
  if (cookie) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

export function sessionCookie(session) {
  if (!session) return `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
  const seconds = Math.max(0, Math.floor((Date.parse(session.expiresAt) - Date.now()) / 1000));
  return `${COOKIE}=${session.token}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
}

function cookieToken(request) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
  }
  return null;
}

function bearerToken(request) {
  const header = request.headers.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

// Vercel sets x-vercel-forwarded-for itself; a client's own forwarding headers are not trusted.
const clientIp = (request) => request.headers.get('x-vercel-forwarded-for')?.split(',')[0].trim() || 'unknown';
const country = (request) => request.headers.get('x-vercel-ip-country') || null;

function siteOrigin(request) {
  const url = new URL(request.url);
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host;
  const proto = request.headers.get('x-forwarded-proto') || url.protocol.replace(':', '');
  return `${proto}://${host}`;
}

/** A browser's write must come from this site. Cookie-authenticated writes require a matching Origin. */
function fromThisSite(request) {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  const origin = request.headers.get('origin');
  const hasCookie = Boolean(cookieToken(request));
  if (origin === null) return !hasCookie;
  return origin === siteOrigin(request);
}

async function readJson(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) throw new AccountError(415, 'send_json');
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY) throw new AccountError(413, 'too_large');
  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY) throw new AccountError(413, 'too_large');
  try {
    const body = JSON.parse(raw);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* answered below */ }
  throw new AccountError(400, 'bad_json');
}

function routeOf(request) {
  const url = new URL(request.url);
  // vercel.json rewrites /api/account/<route> to /api/account?route=<route>.
  return url.searchParams.get('route') ?? url.pathname.replace(/^\/api\/account\/?/, '');
}

/**
 * `accounts` is the service from createAccounts, or a function that returns
 * one (or a promise of one, or null when there is no database).
 */
export function createAccountHandlers({ accounts, random = Math.random } = {}) {
  const service = async () => (typeof accounts === 'function' ? accounts() : accounts);

  async function signedIn(request, svc, { browserOnly = false } = {}) {
    const bearer = bearerToken(request);
    const who = await svc.authenticate(bearer ?? cookieToken(request));
    if (!who) throw new AccountError(401, 'signed_out');
    who.viaCookie = !bearer;
    // Desktop app tokens (365-day lifetime) are restricted to GET me and POST signout.
    if (browserOnly && (!who.viaCookie || who.session.kind !== 'web')) {
      throw new AccountError(403, 'browser_only');
    }
    return who;
  }

  const routes = {
    'POST signup': async (svc, request, body) => json(200, { ok: true, ...await svc.signUp({ ...body, ip: clientIp(request) }) }),
    'POST resend': async (svc, request, body) => json(200, { ok: true, ...await svc.resendVerification({ ...body, ip: clientIp(request) }) }),
    'POST verify': async (svc, request, body) => {
      const { user, session } = await svc.verifyEmail({ ...body, ip: clientIp(request), country: country(request) });
      return json(200, { user }, sessionCookie(session));
    },
    'POST signin': async (svc, request, body) => {
      const { user, session } = await svc.signIn({ ...body, ip: clientIp(request), country: country(request) });
      return json(200, { user }, sessionCookie(session));
    },
    'POST forgot': async (svc, request, body) => json(200, { ok: true, ...await svc.forgotPassword({ ...body, ip: clientIp(request) }) }),
    'POST reset': async (svc, request, body) => {
      const { user, session } = await svc.resetPassword({ ...body, ip: clientIp(request), country: country(request) });
      return json(200, { user }, sessionCookie(session));
    },
    'POST signout': async (svc, request) => {
      const who = await signedIn(request, svc).catch(() => null);
      if (who) await svc.signOut(who);
      return json(200, { ok: true }, sessionCookie(null));
    },
    'GET me': async (svc, request) => {
      const who = await signedIn(request, svc);
      return json(200, { user: who.user, session: { id: who.session.id, kind: who.session.kind, expiresAt: who.session.expiresAt }, hasPassword: who.hasPassword });
    },
    'PATCH me': async (svc, request, body) => json(200, { user: await svc.rename(await signedIn(request, svc, { browserOnly: true }), body.name) }),
    'DELETE me': async (svc, request, body) => {
      await svc.deleteAccount(await signedIn(request, svc, { browserOnly: true }), body, { ip: clientIp(request) });
      return json(200, { ok: true }, sessionCookie(null));
    },
    'POST password': async (svc, request, body) => {
      await svc.changePassword(await signedIn(request, svc, { browserOnly: true }), body, { ip: clientIp(request) });
      return json(200, { ok: true });
    },
    'GET sessions': async (svc, request) => json(200, { sessions: await svc.sessions(await signedIn(request, svc, { browserOnly: true })) }),
    'DELETE sessions': async (svc, request) => {
      const who = await signedIn(request, svc, { browserOnly: true });
      const id = new URL(request.url).searchParams.get('id');
      if (id) await svc.revokeSession(who, id);
      else await svc.revokeOtherSessions(who);
      return json(200, { ok: true });
    },
    'POST authorize': async (svc, request, body) => {
      const who = await signedIn(request, svc, { browserOnly: true });
      return json(200, await svc.authorizeApp(who, body));
    },
    'POST token': async (svc, request, body) => {
      if (body.grantType !== 'authorization_code') throw new AccountError(400, 'unsupported_grant_type');
      const { user, session } = await svc.exchangeAppCode({ ...body, ip: clientIp(request), country: country(request) });
      return json(200, { token: session.token, expiresAt: session.expiresAt, sessionId: session.id, user });
    },
  };
  // Writes that need a JSON body; the rest read only the URL.
  const withBody = new Set(['POST signup', 'POST resend', 'POST verify', 'POST signin', 'POST forgot', 'POST reset', 'PATCH me', 'DELETE me', 'POST password', 'POST authorize', 'POST token']);

  return async function handle(request) {
    const key = `${request.method} ${routeOf(request)}`;
    const route = routes[key];
    if (!route) return json(Object.keys(routes).some((name) => name.endsWith(` ${routeOf(request)}`)) ? 405 : 404, { error: 'not_found' });
    try {
      if (key === 'POST token') {
        if (request.headers.has('origin')) throw new AccountError(403, 'desktop_only');
      } else if (request.method !== 'GET' && !fromThisSite(request)) {
        throw new AccountError(403, 'wrong_origin');
      }
      const body = withBody.has(key) ? await readJson(request) : {};
      const svc = await service();
      if (!svc) throw new AccountError(503, 'not_configured');
      const response = await route(svc, request, body);
      if (random() < 0.02) await svc.sweep().catch((error) => console.error('account sweep', error));
      return response;
    } catch (error) {
      if (error instanceof AccountError) return json(error.status, { error: error.code });
      console.error('account', error);
      return json(502, { error: 'unavailable' });
    }
  };
}
