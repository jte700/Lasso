import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECENT_TOUCH_WINDOW_MS } from './history/blob-store.js';
import { DEFAULT_CACHE_BYTES, IDLE_CACHE_BYTES } from './cache.js';
import { SEARCH_INDEX_OBJECTS } from './dependencies/constants.js';

export const ACTOR_TYPES = new Set([
  'HUMAN_SELF',
  'HUMAN_COLLABORATOR',
  'AI_AGENT',
  'SYSTEM',
]);

export const CHANGE_TYPES = new Set(['ADDED', 'DELETED', 'RENAMED', 'MOVED', 'MODIFIED']);

/**
 * App registrations that connected apps sign in with: from the environment,
 * or written into the app by a build that had them (desktop/build.sh).
 */
function connectorApps() {
  let built = {};
  try { built = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../connector-apps.json', import.meta.url)), 'utf8')); }
  catch { /* this build has none of its own */ }
  return {
    microsoft: { clientId: process.env.LASSO_MICROSOFT_CLIENT_ID || built.microsoft?.clientId || null },
    google: { clientId: process.env.LASSO_GOOGLE_CLIENT_ID || built.google?.clientId || null,
      clientSecret: process.env.LASSO_GOOGLE_CLIENT_SECRET || built.google?.clientSecret || null },
    dropbox: { clientId: process.env.LASSO_DROPBOX_CLIENT_ID || built.dropbox?.clientId || null },
  };
}

// A version keeps its bytes while it is among this many of its file's newest…
const DEFAULT_RETAINED_VERSIONS = 10;
// …or was the file's content within this many days. A count alone would keep
// only minutes of work in a folder whose every save is recorded.
const DEFAULT_RETAINED_DAYS = 30;
// Cleanup starts this long after the last capture, so it never competes with a burst of saves.
const DEFAULT_RETENTION_IDLE_MS = 60_000;
// Bytes stored, or found again by a capture, this recently are never
// released. Another Lasso sharing the data folder stores a file's bytes
// before it records them, and its captures cannot be seen from here.
const DEFAULT_RETENTION_GRACE_MS = 6 * 60 * 60 * 1000;

/** A whole number no smaller than `minimum`; anything else reads as the default. */
function wholeNumber(value, fallback, minimum) {
  const number = Number(value ?? fallback);
  return Number.isInteger(number) && number >= minimum ? number : fallback;
}

export function createConfig(overrides = {}) {
  const currentDataDir = path.join(process.cwd(), '.lasso-data');
  const previousDataDir = path.join(process.cwd(), '.colab-dry-data');
  const dataDir = path.resolve(
    overrides.dataDir ?? process.env.LASSO_DATA_DIR ?? process.env.COLAB_DRY_DATA_DIR
      ?? (fs.existsSync(currentDataDir) || !fs.existsSync(previousDataDir) ? currentDataDir : previousDataDir),
  );

  const shareBaseUrl = overrides.shareBaseUrl ?? process.env.SHARE_BASE_URL ?? 'https://www.mylasso.ca';
  const shareOrigin = new URL(shareBaseUrl);
  const localSharing = ['localhost', '127.0.0.1', '[::1]'].includes(shareOrigin.hostname);
  if ((!localSharing && shareOrigin.protocol !== 'https:') || !['http:', 'https:'].includes(shareOrigin.protocol)
      || shareOrigin.username || shareOrigin.password || shareOrigin.pathname !== '/' || shareOrigin.search || shareOrigin.hash) {
    throw new Error('SHARE_BASE_URL must be an HTTPS origin (HTTP loopback is allowed for local development).');
  }
  // Lasso accounts live on the same site as shared links unless ACCOUNT_BASE_URL names another.
  const accountOrigin = new URL(overrides.accountBaseUrl ?? process.env.ACCOUNT_BASE_URL ?? shareOrigin.origin);
  if (!['https:', 'http:'].includes(accountOrigin.protocol)
      || (accountOrigin.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(accountOrigin.hostname))) {
    throw new Error('ACCOUNT_BASE_URL must be an HTTPS origin (HTTP loopback is allowed for local development).');
  }
  return {
    dataDir,
    databasePath: overrides.databasePath ?? path.join(dataDir, 'timeline.sqlite'),
    blobDir: overrides.blobDir ?? path.join(dataDir, 'blobs'),
    // What every derived-data cache may hold together, and the floor they
    // shrink to once the server has had no requests for cacheIdleMs.
    cacheBytes: wholeNumber(overrides.cacheBytes ?? process.env.LASSO_CACHE_MB * 1024 * 1024, DEFAULT_CACHE_BYTES, 0),
    cacheIdleBytes: wholeNumber(overrides.cacheIdleBytes, IDLE_CACHE_BYTES, 0),
    cacheIdleMs: wholeNumber(overrides.cacheIdleMs, 60_000, 0),
    // Folders with more indexed objects than this are searched through a compact index (search-index.js).
    searchIndexObjects: wholeNumber(overrides.searchIndexObjects ?? process.env.LASSO_SEARCH_INDEX_OBJECTS, SEARCH_INDEX_OBJECTS, 0),
    // AI writers (src/writing): the Codex CLI ChatGPT writes through, found on its own when unset, and
    // the model and reasoning effort it is asked for. An unset model is the one Codex itself is set to.
    codexPath: overrides.codexPath ?? null,
    writerModel: overrides.writerModel ?? process.env.LASSO_WRITER_MODEL ?? null,
    writerEffort: overrides.writerEffort ?? process.env.LASSO_WRITER_EFFORT ?? 'low',
    // Claude Code, which Claude writes through, found on its own when unset, and the model it is asked for.
    claudePath: overrides.claudePath ?? null,
    claudeWriterModel: overrides.claudeWriterModel ?? process.env.LASSO_CLAUDE_WRITER_MODEL ?? 'sonnet',
    // GitHub's Copilot CLI, which Copilot writes through, and the model it is asked for (none: Copilot picks from the person's plan).
    copilotPath: overrides.copilotPath ?? null,
    copilotWriterModel: overrides.copilotWriterModel ?? process.env.LASSO_COPILOT_WRITER_MODEL ?? null,
    // Raw copies of compressed blobs, for readers that are handed a path.
    rawBlobCacheDir: overrides.rawBlobCacheDir ?? path.join(dataDir, 'derived', 'raw-blobs'),
    // Compressing (zstd) text versions that no folder holds any longer, in
    // idle batches. A file's current version always stays raw, where earlier
    // builds read it. On unless switched off (LASSO_BLOB_COMPRESSION=off);
    // `npm run blobs:decompress` turns compressed blobs back into raw ones.
    blobCompressionEnabled: overrides.blobCompressionEnabled ?? process.env.LASSO_BLOB_COMPRESSION !== 'off',
    // How long after the last capture compression waits before its first batch.
    blobCompressionIdleMs: wholeNumber(overrides.blobCompressionIdleMs, DEFAULT_RETENTION_IDLE_MS, 0),
    // Bytes stored or found again this recently are neither compressed nor released.
    blobTouchWindowMs: wholeNumber(overrides.blobTouchWindowMs, RECENT_TOUCH_WINDOW_MS, 0),
    // Releasing the bytes of old versions cannot be undone, so it stays off
    // unless switched on. With it off nothing is ever released.
    blobRetentionEnabled: overrides.blobRetentionEnabled ?? process.env.LASSO_BLOB_RETENTION === 'on',
    // With it on, a version keeps its bytes while it is among its file's
    // newest versions, or stopped being the file's content this recently.
    blobRetentionVersions: wholeNumber(overrides.blobRetentionVersions ?? process.env.LASSO_BLOB_RETENTION_VERSIONS,
      DEFAULT_RETAINED_VERSIONS, 1),
    blobRetentionDays: wholeNumber(overrides.blobRetentionDays ?? process.env.LASSO_BLOB_RETENTION_DAYS,
      DEFAULT_RETAINED_DAYS, 0),
    // How long after the last capture cleanup waits before its first batch.
    blobRetentionIdleMs: wholeNumber(overrides.blobRetentionIdleMs, DEFAULT_RETENTION_IDLE_MS, 0),
    blobRetentionGraceMs: wholeNumber(overrides.blobRetentionGraceMs, DEFAULT_RETENTION_GRACE_MS, 0),
    port: Number(overrides.port ?? process.env.PORT ?? 4317),
    // Production publication uses HTTPS; loopback origins keep development local.
    shareBaseUrl: shareOrigin.origin,
    accountBaseUrl: accountOrigin.origin,
    hostedSharing: !localSharing,
    shareFetch: overrides.shareFetch,
    watchDebounceMs: Number(overrides.watchDebounceMs ?? process.env.LASSO_WATCH_DEBOUNCE_MS
      ?? process.env.COLAB_WATCH_DEBOUNCE_MS ?? 2500),
    // Saves that keep arriving cannot postpone a capture longer than this.
    watchMaxWaitMs: Number(overrides.watchMaxWaitMs ?? process.env.LASSO_WATCH_MAX_WAIT_MS ?? 15000),
    watchProjects: overrides.watchProjects ?? true,
    driveToken: overrides.driveToken ?? process.env.LASSO_DRIVE_TOKEN ?? null,
    apiToken: overrides.apiToken ?? process.env.LASSO_API_TOKEN ?? null,
    publicDir: overrides.publicDir ?? fileURLToPath(new URL('../public', import.meta.url)),
    // Connected apps are read again on a schedule; tests sync by hand.
    syncConnections: overrides.syncConnections ?? true,
    // Without a registration of Lasso's own, one is entered in the Connect window.
    connectorApps: overrides.connectorApps ?? connectorApps(),
    // Pause between Notion requests, within its rate limit.
    notionSpacingMs: overrides.notionSpacingMs ?? 340,
    // iCloud Drive's folder on a Mac, offered as a cloud drive when it is there.
    icloudDrivePath: overrides.icloudDrivePath
      ?? path.join(os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs'),
    platform: overrides.platform ?? process.platform,
    // Finds and downloads files a cloud drive keeps online alone; tests stand in for macOS here.
    cloudPlaceholders: overrides.cloudPlaceholders ?? null,
    // A Word document is left this long after its last save before Lasso writes its AI record into it.
    aiRecordSettleMs: wholeNumber(overrides.aiRecordSettleMs, 3000, 0),
  };
}
