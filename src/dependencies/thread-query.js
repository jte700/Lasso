// Local HTTP and the scoped MCP tools share one read contract. Every returned
// address can be opened against its original snapshot in Source Inspector.
import { HttpError } from '../history/errors.js';

export const THREAD_READS = {
  get_feature_provenance: 'Inspect a STEP feature, its earlier versions and direct evidence by id.',
  get_geometry_dependencies: 'Read upstream and downstream links for a feature id, including confidence.',
  trace_feature_to_source: 'Follow upstream links from a STEP feature to original evidence.',
  compare_geometry_revisions: 'Compare a STEP path at beforeSnapshotId and snapshotId (defaults to the indexed head).',
  find_affected_features: 'Trace potential downstream impact from a source id at its cited snapshotId. Check needsReview for actual changes.',
  retrieve_audio_segment: 'Resolve a cited audio id or find segments at path and optional atMs. Returns original playback references and attributed transcript.',
  query_digital_thread: 'Start here. List features, search a path for source ids, or follow all connected evidence by id. Filter by text or kind.',
};

const bad = message => { throw new HttpError(400, message); };
export function readThread(view, operation, args = {}) {
  if (!Object.hasOwn(THREAD_READS, operation)) bad('Unknown digital thread query.');
  const { id, path, snapshotId = view.head, versionId, beforeSnapshotId, atMs, text, kind, limit = 40, offset = 0 } = args;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) bad('Invalid thread page.');
  if (atMs != null && (!Number.isSafeInteger(atMs) || atMs < 0)) bad('atMs must be a nonnegative integer.');
  view.snapshot(snapshotId);
  if (operation === 'compare_geometry_revisions') return view.compare(path, beforeSnapshotId, snapshotId);
  const audio = operation === 'retrieve_audio_segment';
  if (!id && (operation === 'query_digital_thread' || audio)) {
    if (audio && !path) bad('Supply an audio id or path.');
    const words = String(text ?? '').toLowerCase().trim().split(/\s+/);
    const objects = path ? view.atPath(path, snapshotId) : view.features(null, snapshotId);
    const matches = objects.filter(object => {
      const segment = object.metadata.threadAudio;
      if (audio && !segment) return false;
      if (atMs != null && !(segment?.startMs <= atMs && atMs < segment.endMs)) return false;
      if (kind && kind !== view.kind(object)) return false;
      return words.every(word => object.searchText.includes(word));
    });
    if (audio) matches.sort((a, b) => a.anchor.startMs - b.anchor.startMs);
    return { projectId: view.projectId, snapshotId, total: matches.length, nextOffset: matches.length > offset + limit ? offset + limit : null,
      nodes: matches.slice(offset, offset + limit).map(object => view.node(object)), truncated: view.cut };
  }
  const object = view.require(id, snapshotId, versionId);
  if (operation === 'query_digital_thread') return view.trace(object);
  if (operation === 'find_affected_features') return view.impact(object);
  if (audio) {
    if (!object.metadata.threadAudio) bad('Select a timestamped audio segment.');
    if ((path && path !== object.path) || (atMs != null && !(object.anchor.startMs <= atMs && atMs < object.anchor.endMs))) {
      bad('The cited interval does not match that path or timestamp.');
    }
    return view.node(object);
  }
  if (!object.metadata.threadFeature) bad('Select an individual STEP feature.');
  if (operation === 'trace_feature_to_source') return view.trace(object, ['upstream']);
  if (operation === 'get_geometry_dependencies') return view.trace(object);
  return view.inspect(object);
}
