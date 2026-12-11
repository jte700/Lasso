// Passwords, tokens and codes. Nothing secret is stored as it was given:
// passwords become scrypt hashes, tokens and codes the hex of their SHA-256.

import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const KEY_BYTES = 32;

// OWASP's scrypt setting: N = 2^17, r = 8, p = 1, which takes 128 MiB and a few hundred
// milliseconds. Tests pass a smaller N; a hash records its own, so either verifies.
export const PASSWORD_COST = Object.freeze({ logN: 17, r: 8, p: 1 });

function scryptOptions({ logN, r, p }) {
  const N = 2 ** logN;
  return { N, r, p, maxmem: 256 * N * r };
}

/** scrypt$<log2 N>$<r>$<p>$<salt>$<hash>, salt and hash in base64url. */
export async function hashPassword(password, cost = PASSWORD_COST) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, KEY_BYTES, scryptOptions(cost));
  return ['scrypt', cost.logN, cost.r, cost.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

function parseHash(stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [logN, r, p] = parts.slice(1, 4).map(Number);
  if (![logN, r, p].every(Number.isInteger) || logN < 10 || logN > 20 || r < 1 || r > 32 || p < 1 || p > 4) return null;
  return { cost: { logN, r, p }, salt: Buffer.from(parts[4], 'base64url'), key: Buffer.from(parts[5], 'base64url') };
}

/** Whether `password` is the one `stored` was made from. */
export async function verifyPassword(password, stored) {
  const parsed = parseHash(stored);
  if (!parsed || parsed.key.length !== KEY_BYTES) return false;
  const key = await scryptAsync(password.normalize('NFKC'), parsed.salt, KEY_BYTES, scryptOptions(parsed.cost));
  return timingSafeEqual(key, parsed.key);
}

/** Whether a hash was made with less work than `cost` asks for now, so the next sign-in should hash again. */
export function needsRehash(stored, cost = PASSWORD_COST) {
  const parsed = parseHash(stored);
  return !parsed || parsed.cost.logN < cost.logN || parsed.cost.r < cost.r || parsed.cost.p < cost.p;
}

/** 256 random bits, URL-safe: session tokens and desktop sign-in codes. */
export const newToken = () => randomBytes(32).toString('base64url');

/** A six-digit code for an email. */
export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export const sha256 = (value) => createHash('sha256').update(String(value)).digest('hex');

/** A code is hashed with its address and purpose, so one cannot be replayed for another. */
export const codeHash = (email, purpose, code) => sha256(`${purpose}:${email}:${code}`);

/** PKCE S256: base64url(SHA-256(verifier)). */
export const pkceChallenge = (verifier) => createHash('sha256').update(String(verifier)).digest('base64url');

export function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
