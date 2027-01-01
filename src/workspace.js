import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { isBusy, isLocked, transaction, waitingBriefly } from './db.js';
import { HttpError } from './history/errors.js';
import { normalizeProjectRootPath } from './history/service.js';
import { runSliced, runSync } from './history/work.js';
import { directoryIssue, directoryNote } from './directory-issues.js';
import { workspacePredictionMethods } from './workspace-prediction.js';
import { workspaceTerminalMethods } from './workspace-terminal.js';
import { workspaceCloudMethods } from './workspace-cloud.js';
import { distinctRanked, tag } from './workspace-ranking.js';
import { WorkspaceTokenRouter } from './dependencies/workspace-router.js';

const systemActor = { id: 'system:workspace', displayName: 'Lasso', actorType: 'SYSTEM' };
// An enabled folder that failed to start, for example on a drive that was not
// mounted yet, is retried when it reappears, at most this often.
const ACTIVATION_RETRY_MS = 30_000;
// One that failed only because another process was writing to the library is
// tried again this soon, whether or not anything asks for the folder.
const LOCKED_RETRY_MS = 1_000;
const UNAVAILABLE_MESSAGE = 'The folder is not available. Lasso will use it again when it reappears.';
// Above this many directories, availability checks are cached briefly and
// refreshed asynchronously so typing and polling never stall on hundreds of
// synchronous fs.statSync calls.
const LARGE_WORKSPACE_DIRECTORIES = 20;
const AVAILABILITY_CACHE_MS = 5_000;

// Where each phase of reading a folder sits on its progress bar. Reading files
// is mostly disk time; indexing parses them and takes most of the work, and
// warming reads PDFs' text for search. A re-read has no files to fetch, so its
// indexing fills the bar.
const PROGRESS_SPANS = {
  adding: { listing: [0, 0.04], reading: [0.04, 0.3], indexing: [0.3, 0.82], saving: [0.82, 0.85], warming: [0.85, 0.99] },
  updating: { listing: [0, 0.08], reading: [0.08, 0.3], indexing: [0.3, 0.82], saving: [0.82, 0.85], warming: [0.85, 0.99] },
  rereading: { indexing: [0, 0.95], saving: [0.95, 0.99] },
};

/**
 * How far one folder has got through being added, brought up to date or
 * re-read. Steps report their own units; this maps them onto one bar that
 * only moves forward, so a phase that starts over never moves it back.
 */
class DirectoryProgress {
  constructor({ kind, rootPath, name, pending }) {
    this.kind = kind;
    this.rootPath = rootPath;
    this.name = name;
    this.pending = pending;
    this.phase = 'waiting';
    this.fraction = 0;
  }

  report(step) {
    const span = PROGRESS_SPANS[this.kind][step?.phase];
    if (!span) return;
    // Listing cannot know its total, so it approaches the end of its span.
    const share = step.phase === 'listing' ? (step.files ?? 0) / ((step.files ?? 0) + 2_000)
      : step.total > 0 ? Math.min(1, step.done / step.total) : 1;
    this.phase = step.phase;
    this.fraction = Math.max(this.fraction, span[0] + (span[1] - span[0]) * share);
  }

  toJSON() {
    return { kind: this.kind, phase: this.phase, percent: Math.min(99, Math.floor(this.fraction * 100)) };
  }
}

// The code is kept so a permission macOS withheld can be told from a failure of Lasso's own.
function activationError(error) {
  const missing = error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
  return { message: missing ? UNAVAILABLE_MESSAGE : error.message, code: error?.code ?? null };
}

/** A live selection over real projects. Snapshots and writes keep their owner. */
export class WorkspaceService {
  constructor({ timeline, dependencies, terminal }) {
    this.timeline = timeline;
    this.dependencies = dependencies;
    this.terminal = terminal;
    this.db = timeline.db;
    this.errors = new Map();
    this.closed = false;
    this.ready = Promise.resolve();
    this.mutations = Promise.resolve();
    this.mutationVersion = 0;
    this.mutatedDuringRestore = new Set();
    this.availabilityCache = new Map();
    this.availabilityRefreshedAt = 0;
    this.availabilityRefreshInFlight = null;
    this.renameChecks = new Map();
    this.activationRetries = new Map();
    // Folders to try again because the library was locked, and the timer that will.
    this.lockedFolders = new Set();
    this.lockedRetry = null;
    // Folders being added, brought up to date or re-read, by project id.
    this.indexing = new Map();
    this.router = new WorkspaceTokenRouter(dependencies);
    timeline.workspace = this;
    dependencies.workspace = this;
  }

  /** Bumps an in-memory revision whenever workspace membership, active state, or errors change. */
  touchRevision() {
    this.mutationVersion += 1;
  }

  /** Refreshes cached directory availability asynchronously for large workspaces. */
  scheduleAvailabilityRefresh(rows) {
    if (this.closed || this.availabilityRefreshInFlight) return;
    this.availabilityRefreshInFlight = Promise.all(rows.map(async (row) => {
      if (row.workspace_removed) return;
      try {
        const stat = await fs.promises.stat(row.root_path);
        this.availabilityCache.set(row.id, stat.isDirectory());
      } catch {
        this.availabilityCache.set(row.id, false);
      }
    })).finally(() => {
      this.availabilityRefreshedAt = Date.now();
      this.availabilityRefreshInFlight = null;
    });
  }

  /** Returns cached or fresh availability map for active/known directories. */
  directoryAvailability(projectsList = null, { forceFresh = false } = {}) {
    const projects = projectsList ?? this.projects();
    if (!forceFresh && projects.length > LARGE_WORKSPACE_DIRECTORIES
      && this.availabilityCache.size > 0
      && Date.now() - this.availabilityRefreshedAt < AVAILABILITY_CACHE_MS) {
      const missing = projects.filter((p) => !this.availabilityCache.has(p.id));
      for (const p of missing) {
        let available = false;
        try { available = fs.statSync(p.rootPath).isDirectory(); } catch { /* disconnected or removed */ }
        this.availabilityCache.set(p.id, available);
      }
      return this.availabilityCache;
    }
    if (!forceFresh && projects.length > LARGE_WORKSPACE_DIRECTORIES && this.availabilityCache.size > 0) {
      const rows = projects.map((p) => ({ id: p.id, root_path: p.rootPath, workspace_removed: 0 }));
      this.scheduleAvailabilityRefresh(rows);
      return this.availabilityCache;
    }
    const available = this.followRenamedRoots();
    for (const [id, ok] of available) this.availabilityCache.set(id, ok);
    this.availabilityRefreshedAt = Date.now();
    return available;
  }

  projects() {
    return this.db.prepare(`SELECT p.id, p.name, p.root_path, p.workspace_active,
      p.current_snapshot_id, s.version FROM projects p
      LEFT JOIN snapshots s ON s.id = p.current_snapshot_id
      WHERE p.workspace_removed = 0 ORDER BY p.created_at, p.id`).all()
      .map((p) => ({ id: p.id, name: p.name, rootPath: p.root_path,
        active: Boolean(p.workspace_active), currentSnapshotId: p.current_snapshot_id, currentVersion: p.version }));
  }

  isActive(projectId) {
    return Boolean(this.db.prepare('SELECT workspace_active FROM projects WHERE id = ?').get(projectId)?.workspace_active);
  }

  requireActive(projectId) {
    if (!this.isActive(projectId)) throw new HttpError(409, 'Enable this work directory in the Lasso menu first.');
    const project = this.timeline.getProject(projectId);
    let available = false;
    try { available = fs.statSync(project.rootPath).isDirectory(); } catch { /* disconnected or removed */ }
    if (!available || this.errors.has(projectId)) throw new HttpError(409, 'The enabled work directory is unavailable.');
  }

  activeProjects() {
    const projects = this.projects();
    const available = this.directoryAvailability(projects);
    return projects.filter((p) => {
      if (!p.active || this.errors.has(p.id) || !this.serving(p)) return false;
      const known = available.get(p.id);
      if (known !== undefined) return known;
      try { return fs.statSync(p.rootPath).isDirectory(); } catch { return false; }
    });
  }

  /**
   * Whether a folder can answer suggestions. One being read keeps answering
   * from its last index until a new version is recorded; that version's
   * index is then built in slices, and asking it first would build it at once.
   */
  serving(project) {
    return !this.indexing.has(project.id) || this.dependencies.isIndexed(project.currentSnapshotId);
  }

  revision(knownAvailable = null, knownProjects = null) {
    const projects = knownProjects ?? this.projects();
    const available = knownAvailable ?? this.directoryAvailability(projects);
    return projects.map((p) => {
      const ok = available.get(p.id) ?? (() => {
        try { return fs.statSync(p.rootPath).isDirectory(); } catch { return false; }
      })();
      return `${p.id}:${Number(p.active)}:${Number(ok)}:${p.currentSnapshotId}:${Number(this.serving(p))}:${this.errors.get(p.id)?.message ?? ''}`;
    }).join('|');
  }

  /** Starts reporting progress for a folder; `pending` lists one not recorded yet. */
  beginIndexing(projectId, { kind, rootPath = null, name = null, pending = false }) {
    const progress = new DirectoryProgress({ kind, rootPath, name, pending });
    this.indexing.set(projectId, progress);
    this.touchRevision();
    return progress;
  }

  endIndexing(projectId, progress) {
    if (this.indexing.get(projectId) === progress) {
      this.indexing.delete(projectId);
      this.touchRevision();
    }
  }

  /** Runs steps in slices, reporting to `progress` and stopping if Lasso shuts down. */
  runIndexing(steps, progress) {
    return runSliced(steps, {
      onProgress: (step) => progress.report(step),
      cancelled: () => (this.closed ? new HttpError(503, 'Lasso is shutting down.') : null),
    });
  }

  /**
   * `options.pending` also lists folders chosen but not recorded yet, for the
   * menu that shows their progress. Other clients cannot open them yet.
   */
  state(options = {}) {
    const knownProjects = this.projects();
    const availableMap = this.directoryAvailability(knownProjects, { forceFresh: knownProjects.length <= LARGE_WORKSPACE_DIRECTORIES });
    const projects = knownProjects.length <= LARGE_WORKSPACE_DIRECTORIES ? this.projects() : knownProjects;
    const counts = new Map(this.timeline.listProjects().map((p) => [p.id, p.fileCount]));
    const directories = projects.map((p) => {
      const drive = this.timeline.drives?.projectState(p.id) ?? {};
      const serving = this.serving(p);
      // A disconnected drive kept by the user stays searchable from its saved index.
      if (drive.availability === 'offline') {
        return { ...p, ...drive, fileCount: counts.get(p.id) ?? 0, available: true, serving, error: null, issue: null, note: null };
      }
      const available = availableMap.get(p.id) ?? (() => {
        try { return fs.statSync(p.rootPath).isDirectory(); } catch { return false; }
      })();
      // While a folder is read, its row shows how far that has got instead of
      // the problem the read may be about to fix.
      const progress = this.indexing.get(p.id);
      if (progress && available) {
        return { ...p, ...drive, fileCount: counts.get(p.id) ?? 0, available, serving, error: null, issue: null, note: null,
          indexing: progress.toJSON() };
      }
      const failure = this.errors.get(p.id) ?? null;
      return { ...p, ...drive, fileCount: counts.get(p.id) ?? 0, available, serving,
        error: failure?.message ?? (available ? null : 'Directory is unavailable.'),
        ...this.problemsFor(p, available, failure) };
    });
    // A folder still being read for the first time has no record yet.
    const listedIds = new Set(directories.map((directory) => directory.id));
    for (const [id, progress] of options.pending ? this.indexing : []) {
      if (!progress.pending || listedIds.has(id)) continue;
      directories.push({ id, name: progress.name, rootPath: progress.rootPath, active: true, currentSnapshotId: null,
        currentVersion: null, fileCount: 0, available: true, serving: false, pending: true,
        error: null, issue: null, note: null, indexing: progress.toJSON() });
    }
    // Connected apps are indexed as folders Lasso manages. They answer
    // suggestions like any directory but are listed with the apps.
    const counted = directories.map((directory) => this.withCloudCount(directory));
    const connected = counted.filter((p) => this.connections?.ownsRoot(p.rootPath));
    const connectedIds = new Set(connected.map((p) => p.id));
    return { directories: counted.filter((p) => !connectedIds.has(p.id)),
      connections: this.connections?.describe(connected) ?? [], revision: this.revision(availableMap, projects),
      // The cloud drives the menu offers to connect, connected or not.
      cloudDrives: this.connections?.cloudOffers() ?? [],
      projectUses: this.projectUses(),
      activeProjectIds: directories.filter((p) => p.active && p.available && !p.error && p.serving).map((p) => p.id) };
  }

  /**
   * Suggestions accepted from each folder or connected app, by project id,
   * one per source and session as ranking counts them. The Mac's held ⌥Tab
   * list shows the most used first.
   */
  projectUses() {
    const rows = this.db.prepare(`SELECT project_id, COUNT(*) AS uses FROM recommendation_usage
      WHERE kind = 'accept' GROUP BY project_id`).all();
    return Object.fromEntries(rows.map((row) => [row.project_id, Number(row.uses)]));
  }

  /**
   * A folder's issue, for its badge, and its note, for its tooltip. Indexing
   * problems are read only for a folder in use: a paused one is not indexed
   * again until it is switched on, which reports them afresh.
   */
  problemsFor(project, available, activationFailure) {
    const inUse = project.active && available && !activationFailure;
    const failures = inUse ? this.terminal.indexing.failures(project.id) : [];
    return {
      issue: directoryIssue({
        available,
        activationError: activationFailure,
        readerBehind: inUse && this.dependencies.indexFreshness(project.id).stale,
        failures,
      }),
      note: directoryNote(failures),
    };
  }

  /** Applies the fix the folder's issue offers. Only Lasso's own problems have one. */
  async fixIssue(projectId, actor = systemActor) {
    const directory = this.state().directories.find((entry) => entry.id === projectId);
    if (!directory) throw new HttpError(404, 'Work directory not found.');
    if (!directory.issue?.fix) throw new HttpError(409, 'There is nothing for Lasso to fix in this folder.');
    if (directory.issue.kind === 'ACTIVATION') return this.toggle(projectId, true, actor);
    const kind = directory.issue.kind === 'READER' ? 'rereading' : 'updating';
    const progress = this.beginIndexing(projectId, { kind });
    return this.enqueue(async () => {
      try {
        if (kind === 'rereading') {
          await this.runIndexing(this.dependencies.reindexSteps(projectId, actor, { reason: 'fixed from the work directory list' }), progress);
        } else {
          // A checkpoint reads every file again, so the files that failed are retried.
          await this.runIndexing(this.timeline.captureSteps(projectId, actor, {
            source: 'EXPLICIT_CHECKPOINT', prepare: (capture) => this.dependencies.ensureIndexSteps(projectId, capture.snapshot.id),
          }), progress);
          await this.runIndexing(this.dependencies.ensureIndexSteps(projectId), progress);
        }
      } finally {
        this.endIndexing(projectId, progress);
      }
      return this.state();
    }).finally(() => this.endIndexing(projectId, progress));
  }

  async restore() {
    // Reconcile independently, so an unavailable volume cannot prevent other
    // enabled folders from starting. Each is read in slices, so the menu and
    // suggestions from folders already started are served meanwhile.
    for (const p of this.projects().filter((p) => p.active)) {
      await yieldTurn();
      if (this.closed) return;
      if (this.mutatedDuringRestore.has(p.id) || !this.isActive(p.id)) continue;
      const progress = this.beginIndexing(p.id, { kind: 'updating' });
      try { await this.runIndexing(this.patientSteps(this.activationSteps(p.id, systemActor)), progress); }
      catch (error) {
        if (this.closed) return;
        this.activationFailed(p.id, error);
      } finally {
        this.endIndexing(p.id, progress);
      }
    }
    this.mutatedDuringRestore.clear();
    this.upgradeReaders();
    // Changes counts read every enabled folder's whole value history. Read it
    // now, off the server's thread, rather than when the library first asks.
    this.readValueHistory().catch(() => {});
  }

  /** Reads the enabled folders' value history off the server's thread, once each. */
  readValueHistory() {
    return this.terminal.graph.readFolderHistories(this.activeProjects().map((project) => project.id));
  }

  /**
   * Folders indexed by an older reader are read again with the current one,
   * one at a time and behind anything the user asked for. A reading that
   * matches what is recorded only notes the reader; one that differs is
   * recorded as a new version, as Re-read Files would. Until it runs, or if
   * it fails, the folder offers Re-read Files.
   */
  upgradeReaders() {
    for (const project of this.projects()) {
      if (!project.active || this.errors.has(project.id) || !this.dependencies.indexFreshness(project.id).stale) continue;
      this.enqueue(async () => {
        if (!this.isActive(project.id) || this.errors.has(project.id)
          || !this.dependencies.indexFreshness(project.id).stale) return;
        const progress = this.beginIndexing(project.id, { kind: 'rereading' });
        try {
          await this.runIndexing(this.dependencies.reindexSteps(project.id, systemActor,
            { reason: "Lasso's file reader was updated" }), progress);
        } finally {
          this.endIndexing(project.id, progress);
        }
      }).catch((error) => {
        if (!this.closed) console.error(`Re-reading ${project.rootPath} with the current reader failed:`, error.message);
      });
    }
  }

  /** Records why an enabled folder could not be started, and tries it again soon if the library was only locked. */
  activationFailed(projectId, error) {
    this.errors.set(projectId, activationError(error));
    this.touchRevision();
    if (!isBusy(error)) return;
    this.lockedFolders.add(projectId);
    this.retryOnceUnlocked();
  }

  /** Tries the folders again that a lock on the library stopped, once it is let go of. Asking takes no time. */
  retryOnceUnlocked() {
    this.lockedRetry ??= setTimeout(() => {
      this.lockedRetry = null;
      if (this.closed) return;
      if (isLocked(this.db)) {
        this.retryOnceUnlocked();
        return;
      }
      const folders = [...this.lockedFolders];
      this.lockedFolders.clear();
      for (const projectId of folders) {
        if (this.errors.has(projectId) && this.isActive(projectId)) this.scheduleRecoveryActivation(projectId);
      }
    }, LOCKED_RETRY_MS).unref();
  }

  /**
   * Activation steps of a folder nobody is waiting for. While another process
   * holds the library, each write waits only briefly before the folder is put
   * off, so the server answers in between.
   */
  *patientSteps(steps) {
    if (!isLocked(this.db)) return yield* steps;
    let reply;
    try {
      for (;;) {
        const step = waitingBriefly(this.db, () => steps.next(reply));
        if (step.done) return step.value;
        reply = yield step.value;
      }
    } finally {
      steps.return();
    }
  }

  /** Starts an enabled folder that failed earlier and is present again, reconciling in slices off the request path. */
  retryActivation(row) {
    if (this.closed || !row.workspace_active || !this.errors.has(row.id) || this.lockedFolders.has(row.id)) return;
    if (Date.now() - (this.activationRetries.get(row.id) ?? 0) < ACTIVATION_RETRY_MS) return;
    this.activationRetries.set(row.id, Date.now());
    this.scheduleRecoveryActivation(row.id);
  }

  /**
   * Restores watching immediately so polls and tests see the directory live,
   * while running full scan/index/cache warming asynchronously in slices.
   */
  scheduleRecoveryActivation(projectId) {
    try {
      const project = this.timeline.getProject(projectId);
      const offline = this.timeline.drives?.projectState(projectId).availability === 'offline';
      if (!offline) {
        if (!fs.statSync(project.rootPath).isDirectory()) throw new HttpError(400, 'The work directory is unavailable.');
        this.timeline.watchProject(projectId, systemActor);
      }
      this.errors.delete(projectId);
      this.touchRevision();
    } catch (error) {
      this.activationFailed(projectId, error);
      return;
    }
    void this.enqueue(async () => {
      if (this.closed || !this.isActive(projectId)) return;
      const progress = this.beginIndexing(projectId, { kind: 'updating' });
      try { await this.runIndexing(this.patientSteps(this.activationSteps(projectId, systemActor)), progress); }
      catch (error) {
        if (!this.closed) this.activationFailed(projectId, error);
      } finally {
        this.endIndexing(projectId, progress);
      }
    }).catch(() => {});
  }

  /**
   * A folder renamed in place keeps its inode, and so do the files inside it.
   * Find it among its old siblings and move the directory's record there, so
   * its history, colour and enabled state stay linked. Folders recorded before
   * root identities existed are recognised by their indexed files' inodes.
   */
  followRenamedRoots() {
    const rows = this.db.prepare(`SELECT id, name, root_path, root_inode, workspace_active, workspace_removed,
      current_snapshot_id FROM projects`).all();
    const taken = new Set(rows.map((row) => row.root_path));
    const available = new Map();
    const inodeOf = (target) => {
      try {
        const stat = fs.statSync(target, { bigint: true });
        return stat.isDirectory() ? stat.ino.toString() : null;
      } catch { return null; }
    };
    for (const row of rows) {
      if (row.workspace_removed) continue;
      const inode = inodeOf(row.root_path);
      if (inode) {
        available.set(row.id, true);
        if (row.root_inode !== inode) this.db.prepare('UPDATE projects SET root_inode = ? WHERE id = ?').run(inode, row.id);
        this.renameChecks.delete(row.id);
        this.retryActivation(row);
        continue;
      }
      available.set(row.id, false);
      // A deleted or ejected folder stays missing; do not list its parent on every call.
      if (Date.now() - (this.renameChecks.get(row.id) ?? 0) < 2_000) continue;
      this.renameChecks.set(row.id, Date.now());
      const files = this.timeline.snapshotFiles(row.current_snapshot_id)
        .filter((file) => file.inode != null).slice(0, 8);
      const holdsFiles = (candidate) => {
        // Atomic saves replace some inodes; unrelated folders share none.
        const matched = files.filter((file) => {
          try { return String(fs.statSync(path.join(candidate, file.path), { bigint: true }).ino) === String(file.inode); }
          catch { return false; }
        }).length;
        return files.length > 0 && matched * 2 >= files.length;
      };
      if (!row.root_inode && !files.length) continue;
      const parent = path.dirname(row.root_path);
      let entries;
      try { entries = fs.readdirSync(parent, { withFileTypes: true }); } catch { continue; }
      const renamed = entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(parent, entry.name))
        .find((candidate) => !taken.has(candidate)
          && ((row.root_inode && inodeOf(candidate) === row.root_inode) || holdsFiles(candidate)));
      if (!renamed) continue;
      let root;
      try { root = fs.realpathSync(renamed); } catch { continue; }
      if (taken.has(root)) continue;
      taken.delete(row.root_path); taken.add(root);
      this.relink(row, root);
      available.set(row.id, true);
    }
    return available;
  }

  relink(row, root) {
    // Keep a custom display name; a name that was just the folder's follows it.
    const name = row.name === path.basename(row.root_path) ? path.basename(root) : row.name;
    this.db.prepare('UPDATE projects SET root_path = ?, name = ? WHERE id = ?').run(root, name, row.id);
    this.timeline.unwatchProject(row.id);
    this.timeline.scanCaches.delete(row.id);
    this.errors.delete(row.id);
    this.renameChecks.delete(row.id);
    this.availabilityCache.set(row.id, true);
    this.touchRevision();
    if (!row.workspace_active) return;
    this.scheduleRecoveryActivation(row.id);
  }

  activate(projectId, actor) {
    return runSync(this.activationSteps(projectId, actor));
  }

  /** The same, in slices, reporting to `progress`. */
  activateAsync(projectId, actor, progress) {
    return this.runIndexing(this.activationSteps(projectId, actor), progress);
  }

  *activationSteps(projectId, actor) {
    const project = this.timeline.getProject(projectId);
    // An offline drive's saved index is served as it is; the drive service
    // reconciles and watches the folder again when the drive returns.
    const offline = this.timeline.drives?.projectState(projectId).availability === 'offline';
    if (!offline) {
      if (!fs.statSync(project.rootPath).isDirectory()) throw new HttpError(400, 'The work directory is unavailable.');
      yield* this.timeline.captureSteps(projectId, actor, {
        source: 'OPEN_RECONCILE', prepare: (capture) => this.dependencies.ensureIndexSteps(projectId, capture.snapshot.id),
      });
    }
    yield* this.dependencies.ensureIndexSteps(projectId);
    yield* this.dependencies.warmPredictionCacheSteps(projectId);
    this.errors.delete(projectId);
    this.activationRetries.delete(projectId);
    if (offline) return;
    this.timeline.watchProject(projectId, actor);
    if (this.timeline.config.watchProjects && !this.timeline.watchers.has(projectId)) {
      throw new HttpError(400, 'The work directory could not be watched.');
    }
  }

  enqueue(callback) {
    const operation = this.mutations.then(async () => {
      if (this.closed) throw new HttpError(503, 'Lasso is shutting down.');
      return callback();
    });
    this.mutations = operation.catch(() => {});
    return operation;
  }

  add(rootPaths, actor = systemActor) {
    if (!Array.isArray(rootPaths) || !rootPaths.length || rootPaths.some((p) => typeof p !== 'string' || !p.trim())) {
      throw new HttpError(400, 'Choose one or more work directories.');
    }
    // Validate every choice before importing, including aliases to one root.
    let roots;
    try {
      roots = [...new Set(rootPaths.map((input) => {
        try {
          const root = fs.realpathSync(normalizeProjectRootPath(input));
          if (!fs.statSync(root).isDirectory()) throw new Error();
          return root;
        } catch { throw new HttpError(400, `Work directory is unavailable: ${input}`); }
      }))];
    } catch (error) {
      return Promise.reject(error);
    }
    // Each folder is listed with its progress from the moment it is chosen,
    // under the id it will keep, while earlier ones are still being read.
    const plans = roots.map((root) => {
      const known = this.db.prepare('SELECT id, name, workspace_active, workspace_removed FROM projects WHERE root_path = ?').get(root);
      const projectId = known?.id ?? crypto.randomUUID();
      const ready = known && known.workspace_active && !known.workspace_removed && !this.errors.has(known.id);
      const progress = ready ? null : this.beginIndexing(projectId, {
        kind: known ? 'updating' : 'adding', rootPath: root, name: known?.name ?? path.basename(root),
        pending: !known || Boolean(known.workspace_removed),
      });
      return { root, projectId, progress };
    });
    const finish = () => { for (const { projectId, progress } of plans) if (progress) this.endIndexing(projectId, progress); };
    return this.enqueue(async () => {
      try {
        for (const { root, projectId, progress } of plans) {
          await yieldTurn();
          if (this.closed) throw new HttpError(503, 'Lasso is shutting down.');
          const reported = progress ?? this.beginIndexing(projectId, { kind: 'updating' });
          try { await this.addRoot(root, projectId, reported, actor); }
          finally { this.endIndexing(projectId, reported); }
        }
      } finally {
        finish();
      }
      return this.state();
    }).finally(finish);
  }

  async addRoot(root, projectId, progress, actor) {
    // The new folder's first index is built before anything hears of it.
    const imported = await this.runIndexing(this.timeline.importProjectSteps(root, actor, {
      watch: false, projectId, prepare: (result) => this.dependencies.ensureIndexSteps(result.project.id),
    }), progress);
    const id = imported.project.id;
    this.db.prepare('UPDATE projects SET workspace_active = 1, workspace_removed = 0 WHERE id = ?').run(id);
    this.availabilityCache.set(id, true);
    this.touchRevision();
    try {
      if (imported.imported) {
        await this.runIndexing(this.dependencies.warmPredictionCacheSteps(id), progress);
        this.timeline.watchProject(id, actor);
        if (this.timeline.config.watchProjects && !this.timeline.watchers.has(id)) {
          throw new HttpError(400, 'The work directory could not be watched.');
        }
        this.errors.delete(id);
      } else {
        if (id !== projectId) {
          this.endIndexing(projectId, progress);
          this.indexing.set(id, progress);
        }
        try { await this.activateAsync(id, actor, progress); }
        finally { this.endIndexing(id, progress); }
      }
    } catch (error) {
      if (this.closed) throw error;
      this.db.prepare('UPDATE projects SET workspace_active = 0 WHERE id = ?').run(id);
      this.timeline.unwatchProject(id);
      this.timeline.scanCaches.delete(id);
      this.errors.set(id, activationError(error));
      throw new HttpError(400, `Could not add the work directory: ${activationError(error).message}`);
    }
  }

  toggle(projectId, active, actor = systemActor) {
    if (typeof active !== 'boolean') throw new HttpError(400, 'Directory active state must be true or false.');
    return this.toggleMany([{ id: projectId, active }], actor);
  }

  /** Pauses and resumes multiple directories in one enqueued operation. */
  toggleMany(changes, actor = systemActor) {
    if (!Array.isArray(changes) || !changes.length) {
      throw new HttpError(400, 'Choose one or more work directories to update.');
    }
    const normalized = [];
    const seen = new Set();
    for (const change of changes) {
      if (!change || typeof change.id !== 'string' || !change.id.trim() || typeof change.active !== 'boolean') {
        throw new HttpError(400, 'Each directory change must include an id and a boolean active state.');
      }
      if (!seen.has(change.id)) {
        seen.add(change.id);
        normalized.push({ id: change.id, active: change.active });
      }
    }
    return this.enqueue(async () => {
      for (const { id } of normalized) this.timeline.getProject(id);
      const paused = normalized.filter((change) => !change.active);
      const enabled = normalized.filter((change) => change.active);
      if (paused.length) {
        const stmt = this.db.prepare('UPDATE projects SET workspace_active = 0 WHERE id = ?');
        transaction(this.db, () => { for (const { id } of paused) stmt.run(id); });
        for (const { id } of paused) {
          this.mutatedDuringRestore.add(id);
          this.timeline.unwatchProject(id);
          this.timeline.scanCaches.delete(id);
          this.errors.delete(id);
        }
        this.touchRevision();
      }
      let activatedAny = false;
      for (const { id } of enabled) {
        this.mutatedDuringRestore.add(id);
        if (!this.isActive(id) || this.errors.has(id)) {
          // Record activation only after a successful reconcile. A failed
          // folder selection must not claim that it is ready for suggestions.
          this.db.prepare('UPDATE projects SET workspace_active = 1 WHERE id = ?').run(id);
          this.touchRevision();
          const progress = this.beginIndexing(id, { kind: 'updating' });
          try {
            await this.activateAsync(id, actor, progress);
            activatedAny = true;
            this.availabilityCache.set(id, true);
          } catch (error) {
            if (this.closed) throw error;
            this.db.prepare('UPDATE projects SET workspace_active = 0 WHERE id = ?').run(id);
            this.timeline.unwatchProject(id);
            this.errors.set(id, activationError(error));
            this.touchRevision();
            if (normalized.length === 1) {
              throw new HttpError(400, `Could not enable the work directory: ${activationError(error).message}`);
            }
          } finally {
            this.endIndexing(id, progress);
          }
        }
      }
      if (activatedAny) this.upgradeReaders();
      return this.state();
    });
  }

  /**
   * Takes a folder out of the menu without touching it on disk. Its history
   * is kept, so choosing the same folder again restores it.
   */
  remove(projectId) {
    return this.removeMany([projectId]);
  }

  /** Removes several folders in one step. An unknown id removes none of them. */
  removeMany(projectIds) {
    if (!Array.isArray(projectIds) || !projectIds.length
      || projectIds.some((id) => typeof id !== 'string' || !id.trim())) {
      throw new HttpError(400, 'Choose one or more work directories to remove.');
    }
    const ids = [...new Set(projectIds)];
    return this.enqueue(() => {
      for (const projectId of ids) this.timeline.getProject(projectId);
      const removal = this.db.prepare('UPDATE projects SET workspace_active = 0, workspace_removed = 1 WHERE id = ?');
      transaction(this.db, () => { for (const projectId of ids) removal.run(projectId); });
      for (const projectId of ids) {
        this.mutatedDuringRestore.add(projectId);
        this.timeline.unwatchProject(projectId);
        this.timeline.scanCaches.delete(projectId);
        this.errors.delete(projectId);
        this.renameChecks.delete(projectId);
        this.availabilityCache.delete(projectId);
        this.router.remove(projectId);
      }
      this.touchRevision();
      return this.state();
    });
  }

  sourceValuePlan(objectId) {
    const owner = this.db.prepare('SELECT project_id FROM scientific_objects WHERE id = ?').get(objectId);
    if (!owner) throw new HttpError(404, 'Indexed source not found.');
    this.requireActive(owner.project_id);
    const destinations = this.activeProjects();
    const plans = destinations.filter((project) => project.id === owner.project_id
      || this.dependencies.currentDependencies(project.id).some((d) => d.source.id === objectId))
      .map((project) => ({ project, plan: this.dependencies.planSourceValueUpdate(project.id, objectId) }));
    const original = plans.find(({ project }) => project.id === owner.project_id)?.plan;
    if (!original) throw new HttpError(409, 'The source directory is unavailable.');
    return { ...original,
      edits: plans.flatMap(({ project, plan }) => plan.edits.map((edit) => ({ ...edit,
        projectId: project.id, projectName: project.name }))),
      rewrites: plans.reduce((sum, { plan }) => sum + plan.rewrites, 0),
      relinks: plans.reduce((sum, { plan }) => sum + plan.relinks, 0),
      manual: plans.reduce((sum, { plan }) => sum + plan.manual, 0),
      alreadyCurrent: plans.reduce((sum, { plan }) => sum + plan.alreadyCurrent, 0),
      documents: plans.flatMap(({ project, plan }) => plan.documents.map((documentPath) => ({
        path: documentPath, projectId: project.id, projectName: project.name }))),
      // Pin every destination head, including folders without edits. A newly
      // linked document must invalidate a previously reviewed workspace plan.
      projects: destinations.map((project) => ({ projectId: project.id,
        snapshotId: this.timeline.getProject(project.id).currentSnapshotId })) };
  }

  applySourceValuePlan(objectId, action, actor, plan) {
    if (action === 'apply') {
      // Validate every destination before changing the first directory.
      for (const { projectId } of plan.projects) {
        this.dependencies.validateSourceValueUpdate(projectId, {
          ...plan, edits: plan.edits.filter((edit) => edit.projectId === projectId),
        }, actor);
      }
    }
    const results = [];
    for (const { projectId } of plan.projects) {
      if (!plan.edits.some((edit) => edit.projectId === projectId)) continue;
      const value = action === 'keep'
        ? this.dependencies.keepCurrentValue(projectId, objectId, actor)
        : this.dependencies.applySourceValueUpdate(projectId, objectId, actor);
      results.push({ projectId, ...value });
    }
    return { projects: results, applied: results.flatMap((r) => (r.applied ?? []).map((edit) => ({ ...edit, projectId: r.projectId }))),
      kept: results.flatMap((r) => (r.kept ?? []).map((edit) => ({ ...edit, projectId: r.projectId }))) };
  }

  search(query, options = {}) {
    return distinctRanked(this.activeProjects().flatMap((project) => this.dependencies.search(project.id, query, {
      ...options, documentPath: options.documentProjectId === project.id ? options.documentPath : null,
    }).map((object) => tag(object, project))), options.limit ?? 30);
  }
}

// Prediction and the terminal live in their own files.
Object.assign(WorkspaceService.prototype, workspacePredictionMethods, workspaceTerminalMethods, workspaceCloudMethods);

// Kept here too for code that imports it from the workspace.
export { distinctRanked };
