// Encrypted-at-rest JSON envelope (AES-256-GCM) for local secrets:
// OAuth tokens/client secrets (connection-credentials.json) and the local
// Ed25519 signing key (ai-record/identity.json).
//
// Key resolution order:
//   1. `LASSO_SECRETS_KEY` environment variable (64 hex chars / 32 bytes,
//      supplied by Lasso.app from macOS Keychain on signed builds).
//   2. Per-library 0600 key file (`<dataDir>/.lasso-key`), created on demand.
//
// Reading transparently accepts legacy plaintext JSON files so existing
// installations upgrade smoothly on the next save.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ENVELOPE_VERSION = 1;
const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const KEY_FILENAME = '.lasso-key';

/** Environment variables carrying sensitive host secrets that must never be inherited by child processes. */
export const SECRET_ENV_KEYS = Object.freeze([
  'LASSO_SECRETS_KEY',
  'LASSO_API_TOKEN',
  'LASSO_DRIVE_TOKEN',
  'LASSO_DESKTOP_NONCE',
  'LASSO_GOOGLE_CLIENT_SECRET',
]);

// Master key captured from process.env at startup so LASSO_SECRETS_KEY can be deleted from process.env.
let capturedEnvMasterKey = null;

function parseHexKey(hex) {
  if (typeof hex !== 'string') return null;
  const trimmed = hex.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(trimmed)) return null;
  return Buffer.from(trimmed, 'hex');
}

/**
 * Captures `LASSO_SECRETS_KEY` into process memory and removes all sensitive `LASSO_*`
 * secret variables from `env` so spawned child processes (such as third-party AI CLIs)
 * cannot inherit them.
 */
export function captureProcessSecrets(env = process.env) {
  const fromEnv = parseHexKey(env?.LASSO_SECRETS_KEY);
  if (fromEnv) capturedEnvMasterKey = fromEnv;
  for (const key of SECRET_ENV_KEYS) {
    if (env && Object.hasOwn(env, key)) delete env[key];
  }
}

/** Returns a copy of `base` with all sensitive `LASSO_*` secret variables removed. */
export function sanitizedChildEnv(extra = {}, base = process.env) {
  const clean = { ...base };
  for (const key of SECRET_ENV_KEYS) delete clean[key];
  return { ...clean, ...extra };
}

function writePrivateAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, content, { mode: 0o600 });
  fs.renameSync(temp, file);
}

/** Loads or creates the 256-bit master key for `dataDir`. */
export function resolveMasterKey(dataDir, env = process.env) {
  const fromEnv = parseHexKey(env?.LASSO_SECRETS_KEY);
  if (fromEnv) return fromEnv;
  if (env === process.env && capturedEnvMasterKey) return capturedEnvMasterKey;
  if (!dataDir) return null;
  const keyFile = path.join(dataDir, KEY_FILENAME);
  try {
    const existing = parseHexKey(fs.readFileSync(keyFile, 'utf8'));
    if (existing) return existing;
  } catch { /* create below */ }
  const generated = crypto.randomBytes(KEY_BYTES);
  writePrivateAtomic(keyFile, `${generated.toString('hex')}\n`);
  return generated;
}

export function isEncryptedEnvelope(value) {
  return Boolean(
    value && typeof value === 'object'
    && value.v === ENVELOPE_VERSION
    && value.alg === ALGORITHM
    && typeof value.iv === 'string'
    && typeof value.tag === 'string'
    && typeof value.data === 'string',
  );
}

/** Encrypts a JSON-serializable object into an authenticated AES-256-GCM envelope string. */
export function sealSecretJson(dataDir, payload, env = process.env) {
  const key = resolveMasterKey(dataDir, env);
  if (!key) throw new Error('Cannot seal secrets without a master key or data directory.');
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope = {
    v: ENVELOPE_VERSION,
    alg: ALGORITHM,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  };
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

/** Reads an encrypted envelope or legacy plaintext JSON string; returns null on failure. */
export function openSecretJson(dataDir, rawText, env = process.env) {
  if (typeof rawText !== 'string' || !rawText.trim()) return null;
  let parsed;
  try { parsed = JSON.parse(rawText); } catch { return null; }
  if (!isEncryptedEnvelope(parsed)) return parsed;
  const key = resolveMasterKey(dataDir, env);
  if (!key) return null;
  try {
    const iv = Buffer.from(parsed.iv, 'base64');
    const tag = Buffer.from(parsed.tag, 'base64');
    const data = Buffer.from(parsed.data, 'base64');
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    return JSON.parse(decrypted);
  } catch {
    return null;
  }
}
