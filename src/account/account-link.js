// This Lasso signed in to a Lasso account. The person signs in on
// mylasso.ca/account/ in their own browser; this half follows RFC 8252, as
// connected apps do (connections/oauth.js): a PKCE pair and a state made
// here, the site sending a one-time code back to this computer's loopback
// address, and the code traded for a token of this app's own. The token is
// sealed beside the library (secrets.js) and never leaves this server: the
// Mac app asks the routes in http/account-routes.js, which answer without it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HttpError } from '../history/errors.js';
import { pkcePair } from '../connections/oauth.js';
import { openSecretJson, sealSecretJson } from '../secrets.js';
import { ProfilePicture } from './profile-picture.js';

export const CALLBACK_PATH = '/account/callback';
// A sign-in left open in the browser expires after this long.
export const SIGN_IN_TIMEOUT_MS = 15 * 60_000;
const CLIENTS = new Set(['lasso-mac', 'lasso-windows', 'lasso-cli']);
const FILE = path.join('account', 'session.json');

function defaultClient() {
  return process.platform === 'win32' ? 'lasso-windows' : 'lasso-mac';
}

function defaultDeviceName() {
  try { return os.hostname().replace(/\.local$/i, '').slice(0, 80) || 'This computer'; } catch { return 'This computer'; }
}

export class AccountLink {
  constructor({ dataDir, baseUrl, port, fetchImpl = globalThis.fetch, now = Date.now }) {
    this.dataDir = dataDir;
    this.baseUrl = baseUrl;
    // The desktop app's server learns its port only once it listens.
    this.portOf = typeof port === 'function' ? port : () => port;
    this.fetch = fetchImpl;
    this.now = now;
    this.pending = new Map();
    // The person's picture, kept whether or not they are signed in.
    this.picture = new ProfilePicture({ dataDir });
  }

  get file() { return path.join(this.dataDir, FILE); }

  stored() {
    try { return openSecretJson(this.dataDir, fs.readFileSync(this.file, 'utf8')); } catch { return null; }
  }

  save(record) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, sealSecretJson(this.dataDir, record), { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }

  forget() {
    fs.rmSync(this.file, { force: true });
  }

  /** What the Mac app shows: who is signed in, never the token. */
  status() {
    const record = this.stored();
    const signingIn = [...this.pending.values()].some((entry) => this.now() - entry.startedAt < SIGN_IN_TIMEOUT_MS);
    if (!record?.token || record.baseUrl !== this.baseUrl) return { signedIn: false, signingIn, site: this.baseUrl };
    return { signedIn: true, signingIn, site: this.baseUrl, user: record.user, since: record.signedInAt, deviceName: record.deviceName };
  }

  /** The token for calls to the site on this person's behalf, or null. */
  token() {
    const record = this.stored();
    return record?.token && record.baseUrl === this.baseUrl ? record.token : null;
  }

  /** Step one: the address of the site's sign-in page, for the app to open in the browser. */
  begin({ clientId = defaultClient(), deviceName = defaultDeviceName() } = {}) {
    if (!CLIENTS.has(clientId)) throw new HttpError(400, 'Unknown app.');
    for (const [key, entry] of this.pending) if (this.now() - entry.startedAt >= SIGN_IN_TIMEOUT_MS) this.pending.delete(key);
    const { verifier, challenge } = pkcePair();
    const state = crypto.randomBytes(24).toString('base64url');
    const redirectUri = `http://127.0.0.1:${this.portOf()}${CALLBACK_PATH}`;
    this.pending.set(state, { verifier, redirectUri, clientId, deviceName: String(deviceName).slice(0, 80), startedAt: this.now() });
    const url = new URL('/account/', this.baseUrl);
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', state,
    }).toString();
    return { url: url.toString() };
  }

  /** Step two, when the browser comes back to the loopback address: the code traded for this app's token. */
  async finish(query) {
    const entry = typeof query.state === 'string' ? this.pending.get(query.state) : null;
    if (!entry || this.now() - entry.startedAt >= SIGN_IN_TIMEOUT_MS) {
      throw new HttpError(400, 'This sign-in has expired. Start again from Lasso.');
    }
    this.pending.delete(query.state);
    if (query.error) throw new HttpError(400, 'Sign-in was cancelled.');
    if (typeof query.code !== 'string' || !query.code) throw new HttpError(400, 'The site sent no sign-in code.');
    let response;
    try {
      response = await this.fetch(new URL('/api/account/token', this.baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          grantType: 'authorization_code', code: query.code, codeVerifier: entry.verifier,
          clientId: entry.clientId, redirectUri: entry.redirectUri, deviceName: entry.deviceName,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new HttpError(502, `Cannot reach ${new URL(this.baseUrl).host}. Check your connection and try again.`);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok || typeof body.token !== 'string') throw new HttpError(400, 'The site did not accept this sign-in. Start again from Lasso.');
    this.save({
      baseUrl: this.baseUrl, token: body.token, sessionId: body.sessionId, expiresAt: body.expiresAt,
      user: body.user, deviceName: entry.deviceName, signedInAt: new Date(this.now()).toISOString(),
    });
    return body.user;
  }

  /** Asks the site who the token belongs to now; a token the site no longer knows is forgotten. */
  async refresh() {
    const token = this.token();
    if (!token) return this.status();
    let response;
    try {
      response = await this.fetch(new URL('/api/account/me', this.baseUrl), {
        headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return { ...this.status(), offline: true };
    }
    if (response.status === 401) {
      this.forget();
      return this.status();
    }
    if (response.ok) {
      const body = await response.json().catch(() => null);
      if (body?.user) this.save({ ...this.stored(), user: body.user });
    }
    return this.status();
  }

  /** Ends this app's session on the site, when it can be reached, and forgets the token either way. */
  async signOut() {
    const token = this.token();
    if (token) {
      await this.fetch(new URL('/api/account/signout', this.baseUrl), {
        method: 'POST', headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
    }
    this.forget();
    return this.status();
  }
}
