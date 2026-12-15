// What an account can do, on Postgres. HTTP stays in handlers.mjs; this file
// takes plain values and answers with plain values or an AccountError.
//
// Rules worth knowing before changing anything here:
//  - An address belongs to no one until a code sent to it comes back. Until
//    then a second sign-up with the same address simply replaces the first.
//  - Answers never say whether an address has an account: sign-up, a resent
//    code and a forgotten password look the same either way, and a wrong
//    address or a wrong password are one error.
//  - A reset or changed password signs the account out everywhere else.

import { PASSWORD_COST, codeHash, hashPassword, needsRehash, newCode, newToken, pkceChallenge, sameText, sha256, verifyPassword } from './secrets.mjs';

export class AccountError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CODE = /^\d{6}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9._~-]{16,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// RFC 8252 §7.3: a native app listens on an unprivileged loopback port of its own choosing.
const LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d{4,5})\/account\/callback$/;

/** The apps that may sign in through the browser, and the name a person sees for each. */
export const CLIENTS = Object.freeze({
  'lasso-mac': 'Lasso for Mac',
  'lasso-windows': 'Lasso for Windows',
  'lasso-cli': 'The lasso command',
});

export const LIFETIMES = Object.freeze({
  webSession: 30 * 86_400_000,
  appSession: 365 * 86_400_000,
  code: 10 * 60_000,
  grant: 5 * 60_000,
  // last_seen_at is written at most this often, so reading a session is usually one query.
  seen: 3_600_000,
});
const CODE_ATTEMPTS = 5;
const PASSWORD = { min: 8, max: 200 };

// [limit, window in seconds] per bucket.
const RATES = {
  signup: [10, 3600],
  signin: [60, 3600],
  signinFailures: [10, 900],
  signinFailuresGlobal: [50, 900],
  codeCheck: [30, 3600],
  mail: [5, 3600],
  token: [30, 3600],
  write: [60, 3600],
};

const ipKey = (ip) => sha256(String(ip || 'unknown')).slice(0, 32);

const clip = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
export const normalEmail = (value) => clip(value, 254).toLowerCase();

function checkEmail(email) {
  if (!EMAIL.test(email)) throw new AccountError(400, 'bad_email');
}
function checkPassword(password) {
  if (typeof password !== 'string' || password.length < PASSWORD.min) throw new AccountError(400, 'short_password');
  if (password.length > PASSWORD.max) throw new AccountError(400, 'long_password');
}

/** What the person and their apps are told about an account. */
export function publicUser(row) {
  return {
    id: row.user_id ?? row.id,
    email: row.email,
    name: row.name,
    emailVerified: Boolean(row.email_verified_at),
    createdAt: new Date(row.user_created_at ?? row.created_at).toISOString(),
  };
}

export function createAccounts({ db, mail = null, now = () => new Date(), passwordCost = PASSWORD_COST }) {
  const at = () => now();
  const later = (ms) => new Date(at().getTime() + ms);
  const one = async (text, params) => (await db.query(text, params)).rows[0] ?? null;

  // Fixed windows; one row per bucket and window.
  async function hit(bucket, [, seconds]) {
    const start = new Date(Math.floor(at().getTime() / (seconds * 1000)) * seconds * 1000);
    const row = await one(`INSERT INTO rate_limits (bucket, window_start, hits) VALUES ($1, $2, 1)
      ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limits.hits + 1 RETURNING hits`, [bucket, start]);
    return row.hits;
  }
  async function hits(bucket, [, seconds]) {
    const start = new Date(Math.floor(at().getTime() / (seconds * 1000)) * seconds * 1000);
    const row = await one('SELECT hits FROM rate_limits WHERE bucket = $1 AND window_start = $2', [bucket, start]);
    return row?.hits ?? 0;
  }
  async function limit(name, key) {
    const rate = RATES[name];
    if (await hit(`${name}:${key}`, rate) > rate[0]) throw new AccountError(429, 'rate_limited');
  }

  const event = (userId, kind, { sessionId = null, country = null } = {}) => db.query(
    'INSERT INTO account_events (user_id, kind, session_id, country, at) VALUES ($1, $2, $3, $4, $5)',
    [userId, kind, sessionId, country || null, at()],
  );

  const userByEmail = (email) => one('SELECT * FROM users WHERE email = $1', [email]);

  function needMail() {
    if (!mail) throw new AccountError(503, 'email_not_configured');
  }

  async function sendCode(user, purpose) {
    const code = newCode();
    await db.query(`INSERT INTO email_codes (email, purpose, code_hash, attempts_left, expires_at, created_at)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (email, purpose) DO UPDATE SET code_hash = excluded.code_hash, attempts_left = excluded.attempts_left,
        expires_at = excluded.expires_at, created_at = excluded.created_at`,
    [user.email, purpose, codeHash(user.email, purpose, code), CODE_ATTEMPTS, later(LIFETIMES.code), at()]);
    await mail({ to: user.email, kind: purpose, name: user.name, code });
  }

  // A code is spent by a right guess or by running out of tries, whichever comes first.
  // Returns the exact same error code whether no active code exists or the code mismatches,
  // preventing deterministic account-existence enumeration.
  async function takeCode(email, purpose, code) {
    if (!CODE.test(clip(code, 6))) throw new AccountError(400, 'bad_code');
    const row = await one(`UPDATE email_codes SET attempts_left = attempts_left - 1
      WHERE email = $1 AND purpose = $2 AND expires_at > $3 AND attempts_left > 0 RETURNING code_hash`, [email, purpose, at()]);
    if (!row) throw new AccountError(400, 'bad_code');
    if (!sameText(row.code_hash, codeHash(email, purpose, clip(code, 6)))) throw new AccountError(400, 'bad_code');
    const taken = await one('DELETE FROM email_codes WHERE email = $1 AND purpose = $2 AND code_hash = $3 RETURNING 1', [email, purpose, row.code_hash]);
    if (!taken) throw new AccountError(400, 'bad_code');
  }

  async function openSession(user, { kind, clientId = null, deviceName = null, country = null }) {
    const token = newToken();
    const expiresAt = later(kind === 'app' ? LIFETIMES.appSession : LIFETIMES.webSession);
    const row = await one(`INSERT INTO sessions (user_id, token_hash, kind, client_id, device_name, country, created_at, last_seen_at, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8) RETURNING id`,
    [user.id, sha256(token), kind, clientId, deviceName ? clip(deviceName, 80) : null, country ? clip(country, 8) : null, at(), expiresAt]);
    return { id: row.id, token, kind, expiresAt: expiresAt.toISOString() };
  }

  return {
    async signUp({ email: given, password, name, ip = 'unknown' }) {
      needMail();
      const email = normalEmail(given);
      checkEmail(email);
      checkPassword(password);
      const ipHash = ipKey(ip);
      await limit('signup', ipHash);
      await limit('mail', email);
      await limit('mail', `ip:${ipHash}`);
      const existing = await userByEmail(email);
      if (existing?.email_verified_at) {
        // Equalize timing with new signups so verified addresses cannot be distinguished by scrypt latency.
        await hashPassword(password, passwordCost);
        await mail({ to: email, kind: 'exists', name: existing.name });
        return { verify: true };
      }
      const hash = await hashPassword(password, passwordCost);
      const user = await one(`INSERT INTO users (email, name, password_hash, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)
        ON CONFLICT (email) DO UPDATE SET name = excluded.name, password_hash = excluded.password_hash, updated_at = excluded.updated_at
        WHERE users.email_verified_at IS NULL
        RETURNING *`, [email, clip(name, 80), hash, at()]);
      // Verified between the read and the write: the address has an owner after all.
      if (!user) await mail({ to: email, kind: 'exists', name: clip(name, 80) });
      else await sendCode(user, 'verify');
      return { verify: true };
    },

    async resendVerification({ email: given, ip = 'unknown' }) {
      needMail();
      const email = normalEmail(given);
      checkEmail(email);
      await limit('mail', email);
      await limit('mail', `ip:${ipKey(ip)}`);
      const user = await userByEmail(email);
      if (user && !user.email_verified_at) await sendCode(user, 'verify');
      return { sent: true };
    },

    async verifyEmail({ email: given, code, ip = 'unknown', country = null }) {
      const email = normalEmail(given);
      checkEmail(email);
      await limit('codeCheck', ipKey(ip));
      await takeCode(email, 'verify', code);
      const user = await one('UPDATE users SET email_verified_at = COALESCE(email_verified_at, $2), updated_at = $2 WHERE email = $1 RETURNING *', [email, at()]);
      if (!user) throw new AccountError(400, 'bad_code');
      const session = await openSession(user, { kind: 'web', country });
      await event(user.id, 'verified', { sessionId: session.id, country });
      return { user: publicUser(user), session };
    },

    async signIn({ email: given, password, ip = 'unknown', country = null }) {
      const email = normalEmail(given);
      checkEmail(email);
      if (typeof password !== 'string' || !password || password.length > PASSWORD.max) throw new AccountError(401, 'wrong_credentials');
      const ipHash = ipKey(ip);
      await limit('signin', ipHash);
      // Key lockouts by (email, ip) so a single attacker IP cannot lock out the account owner from another IP,
      // while a higher global per-email cap still defends against distributed credential stuffing.
      const pairFailures = `signinFailures:${email}:${ipHash}`;
      const globalFailures = `signinFailuresGlobal:${email}`;
      if (await hits(pairFailures, RATES.signinFailures) >= RATES.signinFailures[0]
          || await hits(globalFailures, RATES.signinFailuresGlobal) >= RATES.signinFailuresGlobal[0]) {
        throw new AccountError(429, 'too_many_attempts');
      }
      const user = await userByEmail(email);
      // An unknown address costs the same time as a wrong password.
      const right = user?.password_hash ? await verifyPassword(password, user.password_hash) : (await hashPassword(password, passwordCost), false);
      if (!right) {
        await hit(pairFailures, RATES.signinFailures);
        await hit(globalFailures, RATES.signinFailuresGlobal);
        if (user) await event(user.id, 'signin_failed', { country });
        throw new AccountError(401, 'wrong_credentials');
      }
      if (needsRehash(user.password_hash, passwordCost)) {
        await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, await hashPassword(password, passwordCost)]);
      }
      if (!user.email_verified_at) {
        if (mail && await hit(`mail:${email}`, RATES.mail) <= RATES.mail[0]) await sendCode(user, 'verify');
        throw new AccountError(403, 'unverified');
      }
      const session = await openSession(user, { kind: 'web', country });
      await event(user.id, 'signin', { sessionId: session.id, country });
      return { user: publicUser(user), session };
    },

    /** The person a session token belongs to, or null. */
    async authenticate(token) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
      const row = await one(`SELECT s.id AS session_id, s.kind, s.client_id, s.last_seen_at, s.expires_at,
          u.id AS user_id, u.email, u.name, u.email_verified_at, u.created_at AS user_created_at, u.password_hash
        FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > $2`, [sha256(token), at()]);
      if (!row) return null;
      if (at().getTime() - new Date(row.last_seen_at).getTime() > LIFETIMES.seen) {
        await db.query('UPDATE sessions SET last_seen_at = $2 WHERE id = $1', [row.session_id, at()]);
      }
      return {
        user: publicUser(row),
        userId: row.user_id,
        hasPassword: Boolean(row.password_hash),
        session: { id: row.session_id, kind: row.kind, clientId: row.client_id, expiresAt: new Date(row.expires_at).toISOString() },
      };
    },

    async signOut(who) {
      await db.query('DELETE FROM sessions WHERE id = $1', [who.session.id]);
      await event(who.userId, 'signout', { sessionId: who.session.id });
    },

    async sessions(who) {
      const { rows } = await db.query(`SELECT id, kind, client_id, device_name, country, created_at, last_seen_at, expires_at
        FROM sessions WHERE user_id = $1 AND expires_at > $2 ORDER BY last_seen_at DESC`, [who.userId, at()]);
      return rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        app: row.client_id ? CLIENTS[row.client_id] ?? row.client_id : null,
        deviceName: row.device_name,
        country: row.country,
        createdAt: new Date(row.created_at).toISOString(),
        lastSeenAt: new Date(row.last_seen_at).toISOString(),
        current: row.id === who.session.id,
      }));
    },

    async revokeSession(who, id) {
      await limit('write', who.userId);
      if (typeof id !== 'string' || !UUID.test(id)) throw new AccountError(404, 'not_found');
      const gone = await one('DELETE FROM sessions WHERE id = $1 AND user_id = $2 RETURNING id', [id, who.userId]);
      if (!gone) throw new AccountError(404, 'not_found');
      await event(who.userId, 'session_revoked', { sessionId: id });
    },

    async revokeOtherSessions(who) {
      await limit('write', who.userId);
      await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [who.userId, who.session.id]);
      await event(who.userId, 'sessions_revoked', { sessionId: who.session.id });
    },

    async rename(who, name) {
      await limit('write', who.userId);
      const row = await one('UPDATE users SET name = $2, updated_at = $3 WHERE id = $1 RETURNING *', [who.userId, clip(name, 80), at()]);
      return publicUser(row);
    },

    async changePassword(who, { current, password }, { ip = 'unknown' } = {}) {
      await limit('write', who.userId);
      checkPassword(password);
      const user = await one('SELECT * FROM users WHERE id = $1', [who.userId]);
      if (!user) throw new AccountError(401, 'signed_out');
      if (!user.password_hash) throw new AccountError(403, 'password_reset_required');
      const failures = `signinFailures:${user.email}:${ipKey(ip)}`;
      const userFailures = `passwordFailures:${user.id}`;
      if (await hits(failures, RATES.signinFailures) >= RATES.signinFailures[0]
          || await hits(userFailures, RATES.signinFailures) >= RATES.signinFailures[0]) {
        throw new AccountError(429, 'too_many_attempts');
      }
      if (typeof current !== 'string' || !current || current.length > PASSWORD.max
          || !await verifyPassword(current, user.password_hash)) {
        await hit(failures, RATES.signinFailures);
        await hit(userFailures, RATES.signinFailures);
        throw new AccountError(401, 'wrong_credentials');
      }
      await db.query('UPDATE users SET password_hash = $2, updated_at = $3 WHERE id = $1', [user.id, await hashPassword(password, passwordCost), at()]);
      await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [user.id, who.session.id]);
      await event(user.id, 'password_changed', { sessionId: who.session.id });
    },

    async forgotPassword({ email: given, ip = 'unknown' }) {
      needMail();
      const email = normalEmail(given);
      checkEmail(email);
      await limit('mail', email);
      await limit('mail', `ip:${ipKey(ip)}`);
      const user = await userByEmail(email);
      if (user) await sendCode(user, 'reset');
      return { sent: true };
    },

    async resetPassword({ email: given, code, password, ip = 'unknown', country = null }) {
      const email = normalEmail(given);
      checkEmail(email);
      checkPassword(password);
      await limit('codeCheck', ipKey(ip));
      await takeCode(email, 'reset', code);
      // The code proves the address too, so an account never confirmed is confirmed now.
      const user = await one(`UPDATE users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, $3), updated_at = $3
        WHERE email = $1 RETURNING *`, [email, await hashPassword(password, passwordCost), at()]);
      if (!user) throw new AccountError(400, 'bad_code');
      await db.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
      const session = await openSession(user, { kind: 'web', country });
      await event(user.id, 'password_reset', { sessionId: session.id, country });
      return { user: publicUser(user), session };
    },

    async deleteAccount(who, { password }, { ip = 'unknown' } = {}) {
      await limit('write', who.userId);
      const user = await one('SELECT * FROM users WHERE id = $1', [who.userId]);
      if (!user) throw new AccountError(401, 'signed_out');
      if (!user.password_hash) throw new AccountError(403, 'password_reset_required');
      const failures = `signinFailures:${user.email}:${ipKey(ip)}`;
      const userFailures = `passwordFailures:${user.id}`;
      if (await hits(failures, RATES.signinFailures) >= RATES.signinFailures[0]
          || await hits(userFailures, RATES.signinFailures) >= RATES.signinFailures[0]) {
        throw new AccountError(429, 'too_many_attempts');
      }
      if (typeof password !== 'string' || !password || password.length > PASSWORD.max
          || !await verifyPassword(password, user.password_hash)) {
        await hit(failures, RATES.signinFailures);
        await hit(userFailures, RATES.signinFailures);
        throw new AccountError(401, 'wrong_credentials');
      }
      await db.query('DELETE FROM users WHERE id = $1', [user.id]);
    },

    /** Step one of a desktop sign-in: the signed-in browser hands the app's loopback address a one-time code. */
    async authorizeApp(who, { clientId, redirectUri, codeChallenge, codeChallengeMethod, state }) {
      await limit('write', who.userId);
      if (!Object.hasOwn(CLIENTS, clientId ?? '')) throw new AccountError(400, 'unknown_client');
      const match = typeof redirectUri === 'string' ? LOOPBACK.exec(redirectUri) : null;
      const port = match ? Number(match[1]) : 0;
      if (!match || !Number.isInteger(port) || port < 1024 || port > 65535) throw new AccountError(400, 'bad_redirect');
      if (codeChallengeMethod !== 'S256' || !CHALLENGE.test(codeChallenge ?? '')) throw new AccountError(400, 'bad_challenge');
      if (!STATE.test(state ?? '')) throw new AccountError(400, 'bad_state');
      let redirect;
      try { redirect = new URL(redirectUri); } catch { throw new AccountError(400, 'bad_redirect'); }
      const code = newToken();
      await db.query(`INSERT INTO app_grants (code_hash, user_id, client_id, redirect_uri, code_challenge, expires_at, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7)`, [sha256(code), who.userId, clientId, redirectUri, codeChallenge, later(LIFETIMES.grant), at()]);
      redirect.searchParams.set('code', code);
      redirect.searchParams.set('state', state);
      return { redirect: redirect.toString(), app: CLIENTS[clientId] };
    },

    /** Step two: the app trades the code and its PKCE verifier for a session of its own. */
    async exchangeAppCode({ code, codeVerifier, clientId, redirectUri, deviceName, ip = 'unknown', country = null }) {
      await limit('token', ipKey(ip));
      if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) throw new AccountError(400, 'invalid_grant');
      const grant = await one('DELETE FROM app_grants WHERE code_hash = $1 RETURNING *', [sha256(code)]);
      const fits = grant && new Date(grant.expires_at) > at() && grant.client_id === clientId && grant.redirect_uri === redirectUri
        && typeof codeVerifier === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)
        && sameText(pkceChallenge(codeVerifier), grant.code_challenge);
      if (!fits) throw new AccountError(400, 'invalid_grant');
      const user = await one('SELECT * FROM users WHERE id = $1', [grant.user_id]);
      if (!user) throw new AccountError(400, 'invalid_grant');
      const session = await openSession(user, { kind: 'app', clientId, deviceName, country });
      await event(user.id, 'app_signin', { sessionId: session.id, country });
      return { user: publicUser(user), session };
    },

    /** Drops what has expired. Called now and then by the handlers, so no scheduled job is needed. */
    async sweep() {
      const t = at();
      await db.query('DELETE FROM sessions WHERE expires_at <= $1', [t]);
      await db.query('DELETE FROM email_codes WHERE expires_at <= $1', [t]);
      await db.query('DELETE FROM app_grants WHERE expires_at <= $1', [t]);
      await db.query('DELETE FROM rate_limits WHERE window_start < $1', [new Date(t.getTime() - 3_600_000)]);
      await db.query('DELETE FROM account_events WHERE at < $1', [new Date(t.getTime() - 90 * 86_400_000)]);
    },
  };
}
