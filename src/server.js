import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createConfig } from './config.js';
import { captureProcessSecrets } from './secrets.js';
import { openDatabase, unlessLocked } from './db.js';
import { TimelineService } from './history/service.js';
import { RfiService } from './history/rfi.js';
import { BlobRetention } from './history/retention.js';
import { BlobCompaction } from './history/blob-compaction.js';
import { PredictiveProvenanceService } from './dependencies/service.js';
import { createRequestHandler } from './http/api.js';
import { ObjectShareService } from './sharing/object-share.js';
import { HostedSharePublisher } from './sharing/hosted-share.js';
import { RemovableDriveService } from './drives/service.js';
import { createTerminal } from './terminal/service.js';
import { WorkspaceService } from './workspace.js';
import { ConnectionService } from './connections/service.js';
import { AccountLink } from './account/account-link.js';
import { LoopService } from './loop/service.js';
import { ReviewService } from './review/service.js';
import { WritingService } from './writing/service.js';
import { AuthorshipService } from './provenance/authorship.js';
import { watchParent } from './parent-watchdog.js';
import { releaseToSystem } from './memory.js';

const FORCE_CLOSE_AFTER_MS = 1000;
// The desktop app force-quits a server that has not exited after 3 seconds.
const SHUTDOWN_DEADLINE_MS = 2500;

// What the desktop apps ask for on a timer whether or not anyone is using
// Lasso: the folder list and badge counts every 15 s and mounted drives every 5 s.
// Counting them as use would keep the server from ever going quiet.
const BACKGROUND_POLLS = new Set(['GET /api/workspace', 'POST /api/drives/sync', 'GET /api/loop/summary', 'GET /api/reviews']);

function isBackgroundPoll(request) {
  const pathname = (request.url ?? '').split('?', 1)[0];
  return BACKGROUND_POLLS.has(`${request.method} ${pathname}`);
}

/**
 * Lets the caches use their whole budget while requests arrive. Once nothing
 * has been asked of the server for `idleMs`, and no index has finished in that
 * time, shrinks them to the budget's floor and gives freed memory back to the
 * system. One unref'd timer; nothing runs while the server stays idle.
 */
function quietUpkeep(budget, idleMs, release) {
  let timer = null;
  const quiet = () => { timer = null; budget.idle(); release(); };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(quiet, idleMs);
    timer.unref();
  };
  return {
    /** A request someone is waiting on. */
    active() { budget.active(); later(); },
    /** Work done without a request, such as indexing a save. */
    worked: later,
    close() { clearTimeout(timer); timer = null; },
  };
}

export function createApplication(overrides = {}) {
  const config = createConfig(overrides);
  const db = openDatabase(config);
  const timeline = new TimelineService(db, config);
  const rfi = new RfiService(timeline);
  const dependencies = new PredictiveProvenanceService(timeline, rfi);
  timeline.dependencies = dependencies;
  rfi.dependencies = dependencies;
  const objectShares = new ObjectShareService(db, timeline, config);
  const terminal = createTerminal({ timeline, dependencies, objectShares });
  const drives = new RemovableDriveService(timeline, dependencies, config);
  const workspace = new WorkspaceService({ timeline, dependencies, terminal });
  const connections = new ConnectionService({ db, timeline, dependencies, workspace, config, fetchImpl: overrides.fetch });
  const loop = new LoopService({ timeline, dependencies, terminal, workspace, objectShares });
  const writing = new WritingService({ workspace, dependencies, config });
  const reviews = new ReviewService({ timeline, writing, ...(overrides.reviewWriters ? { writers: overrides.reviewWriters } : {}) });
  // What an AI wrote into each file, kept as saves are recorded.
  const authorship = new AuthorshipService({ db, timeline, config });
  timeline.authorship = authorship;
  dependencies.recordOnly = () => authorship.identity.settings().recordOnly;
  // The person at this Mac is shown by the name they sign AI records with, never "Desktop".
  timeline.personName = () => authorship.identity.settings().name;
  // A library another process is writing to takes the name at the next start instead.
  unlessLocked(db, () => timeline.nameThisMac());
  // Off unless config.blobRetentionEnabled is set; then it runs only between captures.
  const retention = new BlobRetention({ db, timeline, config });
  // On unless config.blobCompressionEnabled is false; it compresses only versions no folder holds now.
  const compaction = new BlobCompaction({ db, timeline, config });
  // Wired before the folders are restored, so their first indexes count as work.
  const caches = quietUpkeep(timeline.memoryBudget, config.cacheIdleMs, overrides.releaseToSystem ?? releaseToSystem);
  dependencies.onIndexed = caches.worked;
  if (config.watchProjects) workspace.ready = workspace.restore();
  retention.start();
  compaction.start();
  connections.start();
  // This Lasso's Lasso account, signed in through the browser.
  const account = new AccountLink({ dataDir: config.dataDir, baseUrl: config.accountBaseUrl, port: () => config.port, fetchImpl: overrides.fetch });
  const handle = createRequestHandler(timeline, rfi, dependencies, config, objectShares, terminal, workspace, connections, loop, writing, reviews, authorship, account);
  objectShares.publisher = new HostedSharePublisher({ config, db, handler: handle, account });
  const server = http.createServer((request, response) => {
    if (!isBackgroundPoll(request)) caches.active();
    return handle(request, response);
  });
  // Resolve ephemeral desktop ports before any share links are generated.
  server.on('listening', () => { config.port = server.address().port; });
  let closing;
  return {
    config,
    db,
    timeline,
    rfi,
    dependencies,
    objectShares,
    terminal,
    drives,
    workspace,
    connections,
    loop,
    writing,
    reviews,
    authorship,
    account,
    retention,
    compaction,
    server,
    close() {
      if (closing) return closing;
      retention.close();
      compaction.close();
      caches.close();
      writing.close();
      authorship.close();
      connections.close();
      workspace.close();
      timeline.close();
      dependencies.close();
      terminal.close();
      closing = new Promise((resolve, reject) => {
        if (!server.listening) {
          db.close();
          resolve();
          return;
        }
        server.close((error) => {
          db.close();
          if (error) reject(error);
          else resolve();
        });
        // close() waits for every open connection. Drop idle keep-alive
        // sockets now and any request still open shortly after, so a stalled
        // client cannot hold the database open until the app force-quits it.
        server.closeIdleConnections();
        setTimeout(() => server.closeAllConnections(), FORCE_CLOSE_AFTER_MS).unref();
      });
      return closing;
    },
  };
}

// realpath handles a symlinked checkout and Windows drive-letter casing.
const isEntryPoint = process.argv[1] && (() => {
  try { return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]); }
  catch { return false; }
})();
if (isEntryPoint) {
  const desktopNonce = process.env.LASSO_DESKTOP_NONCE || null;
  const expectedParentPid = Number(process.env.LASSO_PARENT_PID);
  let generatedApiToken = null;
  if (!process.env.LASSO_API_TOKEN) {
    generatedApiToken = crypto.randomBytes(32).toString('base64url');
  }
  const application = createApplication(generatedApiToken ? { apiToken: generatedApiToken } : {});
  if (generatedApiToken) {
    fs.mkdirSync(application.config.dataDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(application.config.dataDir, 'api.token'), `${generatedApiToken}\n`, { mode: 0o600 });
  }
  // Remove sensitive host secrets from process.env before any child process (AI CLIs, helpers) can spawn.
  captureProcessSecrets(process.env);
  const preferredPort = application.config.port;
  application.server.on('error', error => {
    if (desktopNonce && error.code === 'EADDRINUSE' && application.config.port === preferredPort && preferredPort !== 0) {
      application.config.port = 0;
      application.server.listen(0, '127.0.0.1');
    } else {
      console.error(error);
      application.close().finally(() => process.exit(1));
    }
  });
  application.server.on('listening', () => {
    console.log(`Lasso is running at http://127.0.0.1:${application.config.port}`);
    console.log(`History data: ${application.config.dataDir}`);
    if (desktopNonce) {
      console.log(`LASSO_READY ${JSON.stringify({ port: application.config.port, nonce: desktopNonce })}`);
    }
  });
  application.server.listen(preferredPort, '127.0.0.1');
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    setTimeout(() => process.exit(0), SHUTDOWN_DEADLINE_MS).unref();
    application.close().finally(() => process.exit(0));
  };
  if (desktopNonce) {
    // Only the parent holding this child's private stdin can request shutdown.
    // EOF also closes the child if its desktop host exits unexpectedly.
    const control = createInterface({ input: process.stdin });
    control.on('line', line => {
      if (line === `LASSO_SHUTDOWN ${desktopNonce}`) shutdown();
    });
    control.on('close', shutdown);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  watchParent({
    expectedParentPid,
    onOrphaned: () => {
      console.log('Lasso app is no longer running; stopping its server.');
      shutdown();
    },
  });
}
