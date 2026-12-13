// A typed projection of the existing object/version index and timeline links.
// A dependent points to its evidence. Neither endpoint is rebound to a newer
// version when the project changes. Current-state checks only mark reviews.
import { transaction } from '../db.js';
import { isDeepStrictEqual } from 'node:util';
import { HttpError } from '../history/errors.js';
import { mapObjectRow } from './object-descriptors.js';
import { threadAudioUrl } from './thread-audio.js';
import { compareFeatures } from './step-correspondence.js';

const TYPES = new Set(['derived_from', 'transformed_from', 'measured_from', 'generated_from',
  'referenced_by', 'validated_by', 'supersedes', 'influenced_by']);
const invalid = message => { throw new HttpError(400, message); };
const missing = () => { throw new HttpError(404, 'Indexed source unavailable in this scope or revision.'); };
const key = object => object.id + '/' + object.versionId + (object.objectType === 'DATASET_ROW' ? '/' + object.contentHash : '');

function requirePin(dependencies, projectId, pin) {
  if (![pin?.id, pin?.versionId, pin?.snapshotId].every(value => typeof value === 'string' && value)) {
    invalid('A link endpoint requires id, versionId and snapshotId.');
  }
  const row = dependencies.timeline.objectVersions.at(pin.snapshotId, pin.id);
  if (!row || row.project_id !== projectId || row.version_id !== pin.versionId) missing();
  return mapObjectRow(row);
}

/** Insert a batch atomically. Only internal adapters can assert extracted or
 * inferred relationships. The local API accepts manual links. */
export function linkThread(dependencies, projectId, links) {
  if (!Array.isArray(links) || links.length > 2000) invalid('Supply at most 2,000 links per batch.');
  const { db, timeline } = dependencies;
  const get = db.prepare(`SELECT link_id, p.metadata_json FROM digital_thread_edges e JOIN provenance_links p ON p.id = e.link_id
    WHERE dependent_snapshot = ? AND dependent_id = ?
    AND source_snapshot = ? AND source_id = ? AND edge_type = ?`);
  const insert = db.prepare(`INSERT INTO digital_thread_edges(link_id, project_id, dependent_id, source_id,
    dependent_version, source_version, dependent_snapshot, source_snapshot, edge_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  return transaction(db, () => links.map(input => {
    const { type, origin = 'manual', confidence = null, details = null } = input ?? {};
    if (!TYPES.has(type) || !['manual', 'inferred', 'deterministic'].includes(origin)) invalid('Invalid thread relationship.');
    if ((confidence !== null || origin === 'inferred') && !(Number.isFinite(confidence) && confidence >= 0 && confidence <= 1)) {
      invalid('Specify confidence between zero and one.');
    }
    if (details != null && (typeof details !== 'object' || Array.isArray(details) || JSON.stringify(details).length > 8192)) {
      invalid('Record details must be a small object.');
    }
    const dependent = requirePin(dependencies, projectId, input.dependent);
    const source = requirePin(dependencies, projectId, input.source);
    if (key(dependent) === key(source)) invalid('A node cannot depend on itself.');
    if (type === 'supersedes' && source.snapshotVersion >= dependent.snapshotVersion) invalid('Supersession requires an earlier source.');
    const existing = get.get(dependent.snapshotId, dependent.id, source.snapshotId, source.id, type);
    const thread = { type, origin, confidence, details };
    if (existing) {
      if (!isDeepStrictEqual(JSON.parse(existing.metadata_json).thread, JSON.parse(JSON.stringify(thread)))) {
        throw new HttpError(409, 'Different evidence already exists for these endpoints. Provide a new revision.');
      }
      return existing.link_id;
    }
    const link = timeline.addProvenanceLink(projectId, {
      relation: 'DEPENDS_ON', fromSnapshotId: dependent.snapshotId, fromPath: dependent.path, fromAnchor: dependent.anchor,
      toSnapshotId: source.snapshotId, toPath: source.path, toAnchor: source.anchor,
      metadata: { thread },
    });
    insert.run(link.id, projectId, dependent.id, source.id, dependent.versionId, source.versionId,
      dependent.snapshotId, source.snapshotId, type);
    return link.id;
  }));
}

// A full re-index can record the identical reading with a new version id.
// A row's label alone cannot vouch for its cells. For a CSV record conservatively
// require the original file hash too, even if only another row was edited.
function sameEvidence(a, b) {
  if (!a || !b || a.id !== b.id || a.path !== b.path) return false;
  if ((!a.anchor || a.objectType === 'DATASET_ROW' || a.objectType === 'DRAWING' || a.metadata.threadAudio)
    && a.contentHash !== b.contentHash) return false;
  return a.versionId === b.versionId || (a.label === b.label && a.valueText === b.valueText
    && JSON.stringify(a.anchor) === JSON.stringify(b.anchor) && JSON.stringify(a.metadata) === JSON.stringify(b.metadata));
}

const endpointQuery = `SELECT e.*, p.created_at, p.metadata_json, p.from_path, p.to_path
  FROM digital_thread_edges e JOIN provenance_links p ON p.id = e.link_id
  WHERE e.project_id = ? AND `;

/** A short-lived read view. Access checks apply to every hop and revision,
 * before a path, a count, a review flag or a piece of evidence can escape. */
export class ThreadView {
  constructor(dependencies, projectId, { head, allows = () => true } = {}) {
    this.dependencies = dependencies;
    this.versions = dependencies.timeline.objectVersions;
    this.projectId = projectId;
    this.head = head ?? dependencies.timeline.getProject(projectId).currentSnapshotId;
    this.allows = allows;
    this.objects = new Map();
    this.assets = new Map();
    this.edges = new Map();
    this.select = {};
    this.cut = false;
  }

  snapshot(snapshotId) {
    if (typeof snapshotId !== 'string' || !this.dependencies.db.prepare(`SELECT 1 FROM snapshots s
      JOIN snapshot_object_indexes i ON i.snapshot_id = s.id WHERE s.id = ? AND s.project_id = ?`).get(snapshotId, this.projectId)) missing();
    return snapshotId;
  }

  get(id, snapshotId = this.head) {
    if (typeof id !== 'string' || typeof snapshotId !== 'string') missing();
    const cacheKey = snapshotId + '/' + id;
    if (!this.objects.has(cacheKey)) {
      const row = this.versions.at(snapshotId, id);
      this.objects.set(cacheKey, row?.project_id === this.projectId && this.allows(row.path) ? mapObjectRow(row) : null);
    }
    return this.objects.get(cacheKey);
  }

  require(id, snapshotId, versionId) {
    const object = this.get(id, snapshotId);
    if (!object || (versionId && object.versionId !== versionId)) missing();
    return object;
  }

  atPath(path, snapshotId = this.head) {
    if (typeof path !== 'string' || !path || !this.allows(path)) missing();
    return this.versions.forPath(this.snapshot(snapshotId), path)
      .filter(row => row.project_id === this.projectId).map(row => mapObjectRow(row));
  }

  features(path, snapshotId = this.head) {
    if (path) return this.atPath(path, snapshotId).filter(object => object.metadata.threadFeature);
    const { rows, version } = this.versions.resolvedTypes(this.snapshot(snapshotId), ['DRAWING_ANNOTATION']);
    const at = { snapshotId, version, hashOf: this.versions.fileHashes(snapshotId) };
    return rows.filter(row => this.allows(row.path) && row.metadata_json.includes('"threadFeature"'))
      .map(row => mapObjectRow(row, at)).filter(object => object.metadata.threadFeature);
  }

  compare(path, before, after = this.head) {
    if (!path || !before) invalid('Provide a STEP path and beforeSnapshotId.');
    const left = this.features(path, before), right = this.features(path, after);
    if (!left.length && !right.length) missing();
    return { projectId: this.projectId, path, beforeSnapshotId: before, afterSnapshotId: after, ...compareFeatures(left, right) };
  }

  neighbors(object, direction) {
    const cacheKey = direction + '/' + object.snapshotId + '/' + key(object);
    if (this.edges.has(cacheKey)) return this.edges.get(cacheKey);
    const up = direction === 'upstream';
    this.select[direction] ??= this.dependencies.db.prepare(endpointQuery + (up ? 'e.dependent_id = ?' : 'e.source_id = ?'));
    const result = [];
    for (const row of this.select[direction].iterate(this.projectId, object.id)) {
      if (!this.allows(row.from_path) || !this.allows(row.to_path)) continue;
      const own = up ? 'dependent' : 'source', other = up ? 'source' : 'dependent';
      const pin = this.get(object.id, row[own + '_snapshot']);
      if (!sameEvidence(object, pin)) continue;
      const next = this.get(row[other + '_id'], row[other + '_snapshot']);
      if (!next || next.versionId !== row[other + '_version']) continue;
      const metadata = JSON.parse(row.metadata_json).thread;
      const headRow = this.versions.nearestVersion(this.head, next.id);
      if (headRow && !this.allows(headRow.path)) continue;
      const source = up ? next : pin;
      result.push({ object: next, edge: { id: row.link_id, createdAt: row.created_at, ...metadata,
        sourceChanged: !sameEvidence(source, this.get(source.id)),
        dependentId: row.dependent_id, sourceId: row.source_id,
        dependentVersion: row.dependent_version, sourceVersion: row.source_version,
        dependentSnapshot: row.dependent_snapshot, sourceSnapshot: row.source_snapshot } });
      if (result.length >= 256) { this.cut = true; break; }
    }
    this.edges.set(cacheKey, result);
    return result;
  }

  // Traverse a bounded connected component, never jumping between revisions.
  walk(object, directions) {
    const seen = new Map([[key(object), object]]);
    const edges = new Map();
    for (const item of seen.values()) {
      for (const direction of directions) {
        for (const { object: next, edge } of this.neighbors(item, direction)) {
          if (edges.has(edge.id)) continue;
          if (edges.size >= 512 || (!seen.has(key(next)) && seen.size >= 256)) {
            this.cut = true;
            return { seen, edges };
          }
          edges.set(edge.id, edge);
          seen.set(key(next), next);
        }
      }
    }
    return { seen, edges };
  }

  needsReview(object) {
    // Superseding a revision deliberately keeps old evidence. That fact
    // alone must never make every new revision look stale.
    const queue = new Map([[key(object), object]]);
    for (const item of queue.values()) {
      for (const { object: source, edge } of this.neighbors(item, 'upstream')) {
        if (edge.type === 'supersedes') continue;
        if (edge.sourceChanged) return true;
        if (queue.has(key(source))) continue;
        if (queue.size >= 256) { this.cut = true; return true; }
        queue.set(key(source), source);
      }
    }
    return false;
  }

  kind(object) {
    return object.metadata.threadFeature?.kind ?? (object.metadata.threadAudio ? 'audio'
      : object.metadata.formula ? 'formula' : object.anchor?.kind ?? object.objectType);
  }

  node(object) {
    const { id, projectId, path, snapshotId, versionId, snapshotVersion, contentHash, anchor, label, valueText, metadata } = object;
    const feature = metadata.threadFeature, audio = metadata.threadAudio;
    const kind = this.kind(object);
    const assetKey = snapshotId + '/' + path;
    if (!this.assets.has(assetKey)) this.assets.set(assetKey, this.dependencies.timeline.snapshotFile(snapshotId, path));
    const asset = this.assets.get(assetKey);
    const inspect = '/inspect?' + new URLSearchParams({ object: id, snapshot: snapshotId, version: versionId });
    return { id, projectId, path, snapshotId, snapshotVersion, versionId, contentHash, anchor, label, valueText, kind, inspect,
      assetId: asset?.projectFileId, assetModifiedMs: asset?.mtimeMs, modality: feature ? '3d' : asset?.fileType,
      needsReview: this.needsReview(object), feature, audio: audio ? { ...audio, url: threadAudioUrl(object) } : undefined };
  }

  revisions(object) {
    return this.dependencies.objectHistory(object.id, { limit: 32 }).flatMap(entry => {
      if (!entry.versionId || entry.snapshotVersion >= object.snapshotVersion) return [];
      const row = this.versions.versionById(entry.versionId);
      if (!row || row.project_id !== this.projectId || !this.allows(row.path)) return [];
      const previous = mapObjectRow(row);
      return sameEvidence(previous, object) ? [] : [{ ...this.node(previous), changedAt: entry.changedAt }];
    });
  }

  inspect(object, { siblings = false } = {}) {
    const related = direction => this.neighbors(object, direction).map(({ object: item, edge }) => ({ edge, node: this.node(item) }));
    const node = this.node(object);
    // Picker options are links. Avoid walking every other feature's graph.
    const features = siblings && object.metadata.format === 'STEP'
      ? this.features(object.path, object.snapshotId).map(({ id, label, anchor, snapshotId, versionId }) =>
        ({ id, label, anchor, snapshotId, versionId })) : [];
    return { node, upstream: related('upstream'), downstream: related('downstream'), features,
      revisions: this.revisions(object), needsReview: node.needsReview, truncated: this.cut };
  }

  trace(object, directions = ['upstream', 'downstream']) {
    const { seen, edges } = this.walk(object, directions);
    return { root: object.id, nodes: [...seen.values()].map(item => this.node(item)), edges: [...edges.values()], truncated: this.cut };
  }

  impact(object) {
    const current = this.trace(object, ['downstream']);
    // Edited passages can receive a new object id. Follow Lasso's passage
    // history for impact only, without attaching old links to the new text.
    const earlier = this.revisions(object).filter(pin =>
      this.neighbors(this.require(pin.id, pin.snapshotId), 'downstream').length);
    return { ...current, earlierCitations: earlier, truncated: this.cut };
  }
}

export function inspectThread(dependencies, source) {
  if (!source?.projectId) return null;
  const view = new ThreadView(dependencies, source.projectId);
  if (!source.metadata.threadAudio && source.metadata.format !== 'STEP'
      && !view.neighbors(source, 'upstream').length && !view.neighbors(source, 'downstream').length) return null;
  return view.inspect(source, { siblings: true });
}
