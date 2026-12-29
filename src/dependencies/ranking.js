import path from 'node:path';
import { HttpError } from '../history/errors.js';
import { BoundedCache } from '../cache.js';
import { isWholeFile } from './file-reference.js';
import { valueAnswerScore } from './value-cue.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_MS = 30 * 60 * 1000;
const RELEVANCE_BAND = 0.08;
const MAX_USAGE_BOOST = 0.06;
const clamp = (value, minimum = 0, maximum = 1) => Math.max(minimum, Math.min(maximum, value));
const normalized = (value) => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const tokens = (value) => [...new Set(normalized(value).match(/[\p{L}\p{N}_-]+/gu) ?? [])];
const decay = (age, halfLifeDays) => 2 ** (-Math.max(0, age) / (halfLifeDays * DAY_MS));
// Underscores and name separators are spelling: "birth weight" names the
// column birth_weight. Preserve punctuation carrying meaning, including C++,
// numeric signs/decimals, dates and units such as mg/mL.
const spelled = (value) => (/\p{L}/u.test(value) ? value.replace(/_/g, ' ')
  .replace(/(?<=[\p{L}\p{N}])[.-](?=\p{L})|(?<=\p{L})\.(?=\p{N})/gu, ' ')
  .replace(/\s+/g, ' ').trim() : '');
const capitalized = (text) => (typeof text === 'string' && text ? `${text[0].toUpperCase()}${text.slice(1)}` : text);

// Candidate pools use the same bands before their bounded index materialization.
export function recommendationRelevanceBand(score) {
  return Math.floor((score + 1e-9) / RELEVANCE_BAND);
}

const NO_MATCH = Object.freeze({ score: 0, direct: false, reason: null });

// Spaces and the marks a spelling reads as spaces: tab to return, " ", "-", "." and "_".
const isSpacing = (code) => code === 32 || (code >= 9 && code <= 13) || code === 45 || code === 46 || code === 95;

/**
 * Whether text could begin as the query does, by its first letter: nearly
 * every name in a large folder begins with another. Neither spelling changes
 * which letter comes first. A label can drop its file's name ("pressure_log
 * · included rows"), so the first letter after each dot counts too. Letters
 * outside ASCII are left to be compared in full.
 */
function startsLike(query) {
  let start = 0;
  while (isSpacing(query.charCodeAt(start))) start += 1;
  const first = query.charCodeAt(start);
  if (!(first <= 127)) return () => true;
  return (text) => {
    for (let from = 0; ;) {
      let index = from;
      while (isSpacing(text.charCodeAt(index))) index += 1;
      const letter = text.charCodeAt(index);
      if (letter > 127 || (letter >= 65 && letter <= 90 ? letter + 32 : letter) === first) return true;
      from = text.indexOf('\u00b7', index) + 1;
      if (!from) return false;
    }
  };
}

/** Text typed, spelled both ways names are compared with it; made once to match many candidates. */
function preparedQuery(input) {
  const query = normalized(input);
  const spelledQuery = spelled(query);
  const shortest = spelledQuery ? Math.min(query.length, spelledQuery.length) : query.length;
  const startsAlike = startsLike(query);
  // A sentence is longer than nearly every name, so most values are passed
  // over by their length alone: comparing only ever shortens one, but for the
  // one letter that takes more room in lower case.
  const longEnough = (value) => value != null && (String(value).length >= shortest || String(value).includes('\u0130'));
  const mayBegin = (value) => longEnough(value) && startsAlike(String(value));
  // Being the same also takes a space where the query has one.
  const spaced = query.includes(' ');
  return { query, spelledQuery, longEnough, mayBegin, mayEqual: (value) => mayBegin(value) && (!spaced || /\s/.test(value)) };
}

export function directRecommendationMatch(candidate, input) {
  return directMatch(candidate, preparedQuery(input));
}

/** The same for many candidates: how each directly matches `input`, which is read once. */
export function directMatcher(input) {
  const typed = preparedQuery(input);
  return (candidate) => directMatch(candidate, typed);
}

/** The names a candidate goes by, as typed text is compared with them. */
function namesOf(candidate, source) {
  const candidatePath = normalized(candidate.path ?? source.path);
  const filename = path.posix.basename(candidatePath);
  const stem = filename.slice(0, filename.length - path.posix.extname(filename).length);
  // A file is named by its file name. What is inside it (a passage, row,
  // column, cell or measurement) is named only by its own words; otherwise
  // every cell of "pressure_log.csv" would directly match "pres".
  const partOfFile = isPartOfFile(source);
  // Some parts are labelled after their file ("pressure_log · included rows",
  // "analysis.ipynb · cell 3"); that much of the label is the file's name too.
  const fileLabels = partOfFile && stem ? [`${filename} · `, `${stem} · `] : [];
  const ownName = (name) => fileLabels.reduce((value, prefix) => (value.startsWith(prefix) ? value.slice(prefix.length) : value), name);
  return [...(partOfFile ? [] : [candidatePath, filename, stem]), candidate.label, candidate.name, source.label]
    .map(normalized).map(ownName).filter(Boolean);
}

const isPartOfFile = (source) => ['PDF_EXCERPT', 'TEXT_EXCERPT'].includes(source.metadata?.componentType)
  || (Boolean(source.objectType) && !isWholeFile(source));

function directMatch(candidate, { query, spelledQuery, longEnough, mayBegin, mayEqual }) {
  if (!query) return NO_MATCH;
  const source = candidate.object ?? candidate;
  // A file also goes by the last part of its path, whatever letter that starts with.
  const mayBeNamed = [candidate.label, candidate.name, source.label].some(mayBegin)
    || (!isPartOfFile(source) && longEnough(candidate.path ?? source.path));
  const names = mayBeNamed ? namesOf(candidate, source) : [];
  const spelledNames = spelledQuery ? names.filter((name) => name.length >= spelledQuery.length).map(spelled) : [];
  if (names.includes(query) || spelledNames.includes(spelledQuery)) {
    return { score: 1, direct: true, exact: true, reason: 'Exact name match' };
  }
  const metadata = source.metadata ?? {};
  const anchor = source.anchor ?? {};
  const identifiers = [source.id, source.objectKey, metadata.variable, metadata.column, metadata.symbol,
    metadata.identifier, metadata.citationKey, metadata.doi, metadata.pmid,
    anchor.identifier, anchor.key, anchor.path].filter(mayEqual).map(normalized);
  if (identifiers.includes(query)) return { score: 1, direct: true, exact: true, reason: 'Exact identifier match' };
  if (mayEqual(source.valueText) && normalized(source.valueText) === query) {
    return { score: 1, direct: true, exact: true, reason: 'Exact value match' };
  }
  if (query.length >= 2 && (names.some((name) => name.startsWith(query))
    || (spelledQuery.length >= 2 && spelledNames.some((name) => name.startsWith(spelledQuery))))) {
    return { score: 0.9, direct: true, reason: 'Name starts with your query' };
  }
  return NO_MATCH;
}

function textMatch(candidate, prepared) {
  const { query } = prepared;
  const direct = directMatch(candidate, prepared);
  if (direct.direct || !query) return direct;
  const queryTokens = tokens(query);
  const source = candidate.object ?? candidate;
  const candidateTokens = new Set(tokens(`${candidate.path ?? source.path} ${candidate.label ?? source.label} ${source.searchText ?? ''}`));
  const overlap = queryTokens.filter((token) => candidateTokens.has(token)).length;
  return {
    score: queryTokens.length ? 0.75 * overlap / queryTokens.length : 0,
    direct: false,
    reason: overlap ? 'Matches your query' : null,
  };
}

function finiteOption(value, fallback, minimum, maximum) {
  return Number.isFinite(value) ? clamp(value, minimum, maximum) : fallback;
}

/** File-level, project-scoped ranking shared by explicit Lasso and typing. */
// About what one file or object entry of a ranked snapshot takes in memory.
const RANKED_ENTRY_BYTES = 200;

export class RecommendationRanking {
  constructor(timeline, { now = Date.now, budget = null } = {}) {
    this.timeline = timeline;
    this.db = timeline.db;
    this.now = now;
    this.snapshotCache = new BoundedCache({ maxEntries: 256, maxWeight: 200_000,
      weight: (snapshot) => snapshot.files.size + snapshot.objects.size,
      budget, bytes: (snapshot) => (snapshot.files.size + snapshot.objects.size) * RANKED_ENTRY_BYTES });
    this.usageCache = new BoundedCache({ maxEntries: 512 });
  }

  close() {
    this.snapshotCache.clear();
    this.usageCache.clear();
  }
  invalidateSnapshot(snapshotId) { this.snapshotCache.delete(snapshotId); }

  /** Objects recorded at a snapshot after it was indexed, such as rows of a large table. */
  noteObjects(snapshotId, objects) {
    const cached = this.snapshotCache.get(snapshotId);
    for (const object of cached ? objects : []) cached.objects.add(`${object.id}\u0000${object.path}`);
  }

  indexedSnapshot(projectId, snapshotId) {
    const cached = this.snapshotCache.get(snapshotId);
    if (cached) return cached.projectId === projectId ? cached : null;
    const row = this.db.prepare(`SELECT s.project_id, i.snapshot_id AS indexed
      FROM snapshots s LEFT JOIN snapshot_object_indexes i ON i.snapshot_id = s.id
      WHERE s.id = ? AND s.project_id = ?`).get(snapshotId, projectId);
    if (!row) return null;
    const files = this.timeline.snapshotFiles(snapshotId);
    const store = this.timeline.objectVersions;
    // Every object of a large folder is too many to list for each snapshot
    // ranked; whether one is at the snapshot is asked of the index instead,
    // and verified paths are memoized for this immutable snapshot.
    const listed = !row.indexed || store.indexedCount(snapshotId) <= this.timeline.config.searchIndexObjects;
    const verifiedPaths = listed ? null : new Map();
    const MAX_VERIFIED_PATHS = 8_192;
    const remember = (objectId, filePath) => {
      if (verifiedPaths.size >= MAX_VERIFIED_PATHS) verifiedPaths.delete(verifiedPaths.keys().next().value);
      verifiedPaths.set(objectId, filePath);
      return filePath;
    };
    const snapshot = {
      projectId,
      files: new Map(files.map((file) => [file.path, { path: file.path, project_file_id: file.projectFileId }])),
      pathsById: new Map(files.map((file) => [file.projectFileId, file.path])),
      objects: listed ? new Set(store.locations(snapshotId).filter((version) => version.project_id === projectId)
        .map((version) => `${version.object_id}\u0000${version.path}`)) : {
        size: 0,
        add: (key) => {
          const [objectId, filePath] = key.split('\u0000');
          remember(objectId, filePath);
        },
      },
      // Asked for every candidate ranked.
      holds: listed ? (objectId, filePath) => snapshot.objects.has(`${objectId}\u0000${filePath}`)
        : (objectId, filePath) => (verifiedPaths.has(objectId) ? verifiedPaths.get(objectId)
          : remember(objectId, store.pathAt(snapshotId, objectId))) === filePath,
    };
    // A partially built index can acquire objects later. Cache only completed,
    // immutable snapshots so validation never rejects newly indexed sources.
    if (row.indexed) this.snapshotCache.set(snapshotId, snapshot);
    return snapshot;
  }

  record(projectId, { path: filePath, kind, sessionId, documentPath } = {}) {
    if (!['accept', 'open'].includes(kind)) {
      throw new HttpError(400, 'Recommendation usage must be an acceptance or deliberate open.');
    }
    if (typeof filePath !== 'string' || !filePath.length || filePath.length > 4096) {
      throw new HttpError(400, 'An indexed file path is required.');
    }
    if (sessionId != null && (typeof sessionId !== 'string' || !sessionId.trim()
      || sessionId.length > 128 || /[\u0000-\u001f\u007f]/.test(sessionId))) {
      throw new HttpError(400, 'Recommendation session IDs must contain 1 to 128 printable characters.');
    }
    const project = this.timeline.getProject(projectId);
    const file = this.timeline.snapshotFile(project.currentSnapshotId, filePath);
    if (!file) throw new HttpError(404, 'Recommendation file is not in the current project.');
    const document = typeof documentPath === 'string'
      ? this.timeline.snapshotFile(project.currentSnapshotId, documentPath) : null;
    const time = Math.trunc(this.now());
    const session = sessionId == null ? `time:${Math.floor(time / SESSION_MS)}` : `client:${sessionId.trim()}`;
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO recommendation_usage (
        project_id, project_file_id, kind, session_id, document_project_file_id, occurred_at_ms, last_used_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(projectId, file.projectFileId, kind, session, document?.projectFileId ?? null, time, time);
    if (!Number(result.changes)) {
      this.db.prepare(`UPDATE recommendation_usage SET last_used_at_ms = MAX(last_used_at_ms, ?)
        WHERE project_id = ? AND project_file_id = ? AND kind = ? AND session_id = ?`)
        .run(time, projectId, file.projectFileId, kind, session);
    }
    if (document) {
      this.db.prepare(`INSERT OR IGNORE INTO recommendation_document_usage
        (project_id, project_file_id, kind, session_id, document_project_file_id) VALUES (?, ?, ?, ?, ?)`)
        .run(projectId, file.projectFileId, kind, session, document.projectFileId);
    }
    this.usageCache.clear();
    return { recorded: Number(result.changes) > 0, path: file.path, kind, projectFileId: file.projectFileId };
  }

  // Resolve paths from stable file IDs in one query, so a rename retains usage.
  usage(projectId) {
    const project = this.timeline.getProject(projectId);
    return this.usageForProject(project);
  }

  usageForProject(project) {
    const time = this.now();
    const bucket = Math.floor(time / 60_000);
    const cacheKey = `${project.id}:${project.currentSnapshotId ?? ''}:${bucket}`;
    const cached = this.usageCache.get(cacheKey);
    if (cached) return cached;
    const current = project.currentSnapshotId ? this.timeline.files.manifest(project.currentSnapshotId).byId : new Map();
    const rows = this.db.prepare(`
      SELECT u.* FROM recommendation_usage u
      WHERE u.project_id = ?
      ORDER BY u.last_used_at_ms DESC, u.project_file_id, u.kind, u.session_id
    `).all(project.id).filter((row) => current.has(row.project_file_id))
      .map((row) => ({ ...row, path: current.get(row.project_file_id).path }));
    const documentsByFile = new Map();
    for (const row of this.db.prepare(`SELECT DISTINCT project_file_id, document_project_file_id
      FROM recommendation_document_usage WHERE project_id = ?
      ORDER BY project_file_id, document_project_file_id`).all(project.id)) {
      if (!documentsByFile.has(row.project_file_id)) documentsByFile.set(row.project_file_id, new Set());
      documentsByFile.get(row.project_file_id).add(row.document_project_file_id);
    }
    const byFile = new Map();
    for (const row of rows) {
      let item = byFile.get(row.project_file_id);
      if (!item) {
        item = {
          projectFileId: row.project_file_id, path: row.path, acceptedSessions: 0, openedSessions: 0,
          lastUsedAt: row.last_used_at_ms, recentScore: 0, decayedFrequency: 0,
          documentProjectFileIds: documentsByFile.get(row.project_file_id) ?? new Set(),
        };
        byFile.set(row.project_file_id, item);
      }
      const weight = row.kind === 'accept' ? 1 : 0.35;
      const age = time - row.occurred_at_ms;
      item[row.kind === 'accept' ? 'acceptedSessions' : 'openedSessions'] += 1;
      item.recentScore = Math.max(item.recentScore, weight * decay(time - row.last_used_at_ms, 3));
      item.decayedFrequency += weight * decay(age, 14);
      if (row.document_project_file_id) item.documentProjectFileIds.add(row.document_project_file_id);
    }
    const result = [...byFile.values()].map((item) => {
      // Saturation keeps a heavily used file from accumulating unlimited weight.
      const frequencyScore = 1 - Math.exp(-item.decayedFrequency / 5);
      return {
        ...item,
        documentProjectFileIds: [...item.documentProjectFileIds],
        frequencyScore,
        usageBoost: Math.min(MAX_USAGE_BOOST, 0.04 * item.recentScore + 0.02 * frequencyScore),
      };
    });
    this.usageCache.set(cacheKey, result);
    return result;
  }

  relatedFilePaths(project, document, relatedPaths) {
    const related = new Set(relatedPaths.filter((item) => typeof item === 'string'));
    if (!document) return related;
    // Select latest versions in bulk, including removals before filtering. Resolve
    // historical source paths back through file identity to survive source renames.
    const rows = this.db.prepare(`
      WITH latest AS (
        SELECT v.*, ROW_NUMBER() OVER (PARTITION BY v.dependency_id ORDER BY s.version DESC, v.rowid DESC) AS position
        FROM claim_dependencies d
        JOIN claim_dependency_versions v ON v.dependency_id = d.id
        JOIN snapshots s ON s.id = v.snapshot_id
        WHERE d.project_id = ? AND d.document_project_file_id = ? AND s.version <= ?
      )
      SELECT v.source_object_id, v.source_snapshot_id
      FROM latest v
      WHERE v.position = 1 AND v.is_removed = 0 AND v.status != 'BROKEN'
    `).all(project.id, document.projectFileId, project.currentVersion);
    for (const row of rows) {
      const source = this.timeline.objectVersions.nearestVersion(row.source_snapshot_id, row.source_object_id);
      const origin = source ? this.timeline.snapshotFile(row.source_snapshot_id, source.path) : null;
      const current = origin ? this.timeline.snapshotFileById(project.currentSnapshotId, origin.projectFileId) : null;
      if (current) related.add(current.path);
    }
    return related;
  }

  rank(projectId, candidates, options = {}) {
    const project = this.timeline.getProject(projectId);
    const typed = preparedQuery(options.query);
    const { query } = typed;
    const limit = Math.trunc(finiteOption(options.limit, 8, 0, candidates.length));
    if (!limit || !candidates.length) return [];
    const minimumScore = finiteOption(options.minimumScore, 0, 0, 1);
    const maxPerFile = Math.trunc(finiteOption(options.maxPerFile, 2, 1, Math.max(1, candidates.length)));
    const document = typeof options.documentPath === 'string'
      ? this.timeline.snapshotFile(project.currentSnapshotId, options.documentPath) : null;
    const related = this.relatedFilePaths(project, document, Array.isArray(options.relatedPaths) ? options.relatedPaths : []);
    const usageByFile = new Map(this.usageForProject(project).map((item) => [item.projectFileId, item]));
    // Validate the actual indexed snapshot, including explicitly pinned sources.
    // Resolve its file identity to the current path for usage and relationships.
    const snapshots = [...new Set([project.currentSnapshotId, ...candidates.map((candidate) =>
      (candidate.object ?? candidate).snapshotId).filter((value) => typeof value === 'string')])];
    const indexed = new Map(snapshots.map((snapshotId) => [snapshotId, this.indexedSnapshot(projectId, snapshotId)]));
    const current = indexed.get(project.currentSnapshotId);
    const objectIdentity = (source) => source.objectId ?? (source.objectType ? source.id : null);
    const prepared = candidates.flatMap((candidate, index) => {
      const source = candidate.object ?? candidate;
      if (source.projectId != null && source.projectId !== projectId) return [];
      const snapshotId = source.snapshotId ?? project.currentSnapshotId;
      const filePath = candidate.path ?? source.path;
      const snapshot = indexed.get(snapshotId);
      const file = snapshot?.files.get(filePath);
      if (!file) return [];
      const sourceId = objectIdentity(source);
      // Retrieval already supplied the score and explanation for most callers.
      // Preserve direct-match protection without tokenizing the same source a
      // second time merely to calculate an unused fallback score.
      const scored = Number.isFinite(candidate.score);
      // A score given with a candidate is its relevance, so one under the
      // minimum is left out before its names are matched.
      if (scored && clamp(candidate.score) < minimumScore) return [];
      const match = scored && candidate.reasons?.[0] != null
        ? directMatch(candidate, typed) : textMatch(candidate, typed);
      const relevanceScore = scored ? clamp(candidate.score) : match.score;
      if (relevanceScore < minimumScore) return [];
      const usage = usageByFile.get(file.project_file_id);
      const documentUsed = Boolean(document && usage?.documentProjectFileIds.includes(document.projectFileId));
      const relationship = related.has(current?.pathsById.get(file.project_file_id) ?? file.path) || documentUsed;
      const contextScore = finiteOption(candidate.contextScore, 0, 0, 1);
      const explicitTier = Number.isInteger(candidate.matchTier) && candidate.matchTier >= 0 && candidate.matchTier <= 3;
      const tier = !query ? 3 : match.direct ? 0 : explicitTier ? candidate.matchTier
        : relevanceScore > 0 ? 1 : relationship ? 2 : 3;
      const reason = tier === 0 ? (match.direct ? match.reason : null) ?? candidate.reasons?.[0] ?? 'Direct match'
        : query && contextScore > 0 ? 'Matches your sentence context'
          : !query && usage?.recentScore > 0.05 ? 'Recently used in this project'
          : !query && usage?.frequencyScore > 0.01 ? 'Frequently used in this project'
        : relationship ? (documentUsed ? 'Used with this document' : 'Used in this document')
          : tier <= 1 ? candidate.reasons?.[0] ?? match.reason ?? 'Matches your context'
            : usage?.recentScore > 0.05 ? 'Recently used in this project'
              : usage?.frequencyScore > 0.01 ? 'Frequently used in this project' : 'Available in this project';
      const ranking = {
        // A figure whose row the sentence named, asked for with "was" or "is" (value-cue.js).
        answersValue: valueAnswerScore(source, options.valueRequest),
        tier, relevanceScore, relevanceBand: recommendationRelevanceBand(relevanceScore),
        // Only an exact name, identifier or value is most specific. A name the
        // query begins, and a match only its caller vouches for (a drawing
        // type, a cited value), rank together by how well they matched.
        directSpecificity: tier === 0 ? (match.direct && match.exact ? 2 : 1) : 0,
        contextScore, usageBoost: usage?.usageBoost ?? 0, relationship,
        // Reasons are shown beside each suggestion; callers write some in lower case.
        reason: capitalized(reason),
        recentScore: usage?.recentScore ?? 0, frequencyScore: usage?.frequencyScore ?? 0,
        acceptedSessions: usage?.acceptedSessions ?? 0, openedSessions: usage?.openedSessions ?? 0,
        lastUsedAt: usage?.lastUsedAt ?? null,
      };
      const fileKey = candidate.diversityKey && candidate.diversityKey !== filePath
        ? candidate.diversityKey : source.objectType === 'REFERENCE' ? source.id : file.project_file_id;
      return [{ candidate: { ...candidate, score: candidate.score ?? relevanceScore, ranking }, index, fileKey,
        holds: source.objectType || source.objectId != null ? () => snapshot.holds(sourceId, filePath) : null }];
    });

    prepared.sort((left, right) => {
      const a = left.candidate.ranking;
      const b = right.candidate.ranking;
      return a.tier - b.tier
        // Within a tier, so a typed number's own match still comes first.
        || b.answersValue - a.answersValue
        || b.directSpecificity - a.directSpecificity
        || (query ? b.relevanceBand - a.relevanceBand : 0)
        || (query ? b.contextScore - a.contextScore : 0)
        || (query ? Number(b.relationship) - Number(a.relationship)
          : b.recentScore - a.recentScore || b.frequencyScore - a.frequencyScore)
        || (query ? (b.relevanceScore + b.usageBoost) - (a.relevanceScore + a.usageBoost)
          : Number(b.relationship) - Number(a.relationship))
        || b.relevanceScore - a.relevanceScore
        // Preserve the caller's established scientific/source tie preferences.
        || left.index - right.index
        || String(left.candidate.path ?? '').localeCompare(String(right.candidate.path ?? ''))
        || String(left.candidate.id ?? '').localeCompare(String(right.candidate.id ?? ''));
    });
    // Asking a large folder's index whether it still records an object is a
    // lookup each, so only the candidates about to be offered are asked about,
    // best first. One that is gone is passed over as if never given.
    const recorded = (item) => {
      item.recorded ??= item.holds?.() ?? true;
      return item.recorded;
    };
    const first = options.diversify === false ? null : prepared.find(recorded);
    if (!first || !prepared.some((item) => item.fileKey !== first.fileKey && recorded(item))) {
      const result = [];
      for (const item of prepared) {
        if (result.length >= limit) break;
        if (recorded(item)) result.push(item.candidate);
      }
      return result;
    }

    // Diversity operates within each tier and close relevance band. An extra
    // exact match remains ahead of a weaker context match from another file.
    const groups = new Map();
    for (const item of prepared) {
      const ranking = item.candidate.ranking;
      const key = `${ranking.tier}:${ranking.answersValue}:${ranking.directSpecificity}:${query ? ranking.relevanceBand : 0}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    const counts = new Map();
    const result = [];
    for (const group of groups.values()) {
      let remaining = group;
      while (remaining.length && result.length < limit) {
        const usedThisRound = new Set();
        const deferred = [];
        for (let index = 0; index < remaining.length && result.length < limit; index += 1) {
          const item = remaining[index];
          const { candidate, fileKey } = item;
          if ((counts.get(fileKey) ?? 0) >= maxPerFile) continue;
          if (usedThisRound.has(fileKey)) {
            deferred.push(item);
          } else if (recorded(item)) {
            result.push(candidate);
            counts.set(fileKey, (counts.get(fileKey) ?? 0) + 1);
            usedThisRound.add(fileKey);
          }
        }
        remaining = deferred;
      }
      if (result.length >= limit) break;
    }
    return result;
  }
}
