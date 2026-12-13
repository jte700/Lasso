// Recording bytes are owned by history. Manual transcripts live in the same
// immutable source object index as excerpts, with millisecond media anchors.
import fs from 'node:fs';
import path from 'node:path';
import { HttpError, VersionConflictError } from '../history/errors.js';
import { sha } from './basics.js';
import { mapObjectRow, objectDescriptor } from './object-descriptors.js';

const MAX_SEGMENTS = 20_000;
const MAX_WORDS = 400;
const MAX_TIME_MS = 86_400_000;
const fail = (message) => { throw new HttpError(400, message); };

function text(value, limit, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) fail(`Invalid audio ${field}.`);
  return value.trim();
}

function interval(value, from, to) {
  const { startMs, endMs } = value ?? {};
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)
    || startMs < from || endMs > to || endMs <= startMs) {
    fail('Audio timestamps must be increasing whole milliseconds inside the source interval.');
  }
  return { startMs, endMs };
}

// Read chunk headers only, even for long meetings. PCM and float WAVE have
// a constant sample stride. Compressed formats require a decoder for duration.
function waveDuration(blobPath, size) {
  const handle = fs.openSync(blobPath, 'r');
  try {
    const header = Buffer.alloc(16);
    const read = (at, bytes) => fs.readSync(handle, header, 0, bytes, at) === bytes;
    if (!read(0, 12) || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') return null;
    const limit = Math.min(size, header.readUInt32LE(4) + 8);
    let stride, sampleRate, dataBytes;
    for (let at = 12, n = 0; at + 8 <= limit && n < 1024 && read(at, 8); n += 1) {
      const id = header.toString('ascii', 0, 4);
      const length = header.readUInt32LE(4);
      at += 8;
      if (at + length > limit) return null;
      if (id === 'fmt ' && length >= 16 && read(at, 16)) {
        if (![1, 3, 65534].includes(header.readUInt16LE(0))) return null;
        stride = header.readUInt16LE(12);
        sampleRate = header.readUInt32LE(4);
      }
      if (id === 'data') dataBytes = length;
      if (stride && sampleRate && dataBytes) return Math.ceil(Math.floor(dataBytes / stride) * 1000 / sampleRate);
      at += length + (length % 2);
    }
    return null;
  } finally {
    fs.closeSync(handle);
  }
}

function validatedSegments(input, durationMs) {
  if (!Array.isArray(input) || !input.length || input.length > MAX_SEGMENTS) {
    fail(`Supply between 1 and ${MAX_SEGMENTS} timed transcript segments.`);
  }
  const seen = new Set();
  return input.map((value) => {
    const { startMs, endMs } = interval(value, 0, Math.min(durationMs ?? Infinity, MAX_TIME_MS));
    const speaker = value.speaker == null ? null : text(value.speaker, 128, 'speaker');
    const track = Number.isSafeInteger(value.track) && value.track >= 0 ? String(value.track)
      : value.track == null ? null : text(value.track, 128, 'track');
    const key = JSON.stringify([startMs, endMs, track, speaker]);
    if (seen.has(key)) fail('Duplicate audio segment for the same speaker and track.');
    seen.add(key);
    const segment = { startMs, endMs, speaker, track, transcript: text(value.transcript, 4000, 'transcript'),
      transcriptOrigin: 'user-supplied' };
    if (value.words != null) {
      if (!Array.isArray(value.words) || value.words.length > MAX_WORDS) fail('Invalid audio word list.');
      let previous = startMs;
      segment.words = value.words.map((word) => {
        const times = interval(word, previous, endMs);
        previous = times.endMs;
        return { text: text(word.text, 256, 'word'), ...times };
      });
    }
    // Summaries never replace the attributed transcript, label or quoted text.
    if (value.summary != null) {
      segment.summary = text(value.summary, 4000, 'summary');
      segment.summaryOrigin = 'ai-generated';
    }
    return segment;
  }).sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

// Re-reading an older snapshot must never see a later transcript. Match the
// file identity as well as the hash so two copies can have different speakers.
function transcriptAt(db, file, base) {
  if (!base) return [];
  const row = db.prepare(`SELECT i.snapshot_id FROM thread_audio_imports i
    JOIN snapshots s ON s.id = i.snapshot_id JOIN snapshots b ON b.id = ?
    WHERE i.project_file_id = ? AND i.content_hash = ? AND s.project_id = b.project_id
      AND s.version <= b.version ORDER BY s.version DESC LIMIT 1`).get(base, file.projectFileId, file.contentHash);
  if (!row) return [];
  return db.prepare(`SELECT v.metadata_json FROM thread_audio_segments a
    JOIN scientific_object_versions v ON v.id = a.version_id WHERE a.snapshot_id = ?
    ORDER BY a.start_ms, a.end_ms`).all(row.snapshot_id).map((item) => JSON.parse(item.metadata_json).threadAudio);
}

export function audioDescriptors(db, file, base, audioImport) {
  const segments = audioImport?.file.projectFileId === file.projectFileId
    ? audioImport.segments : transcriptAt(db, file, base);
  const format = path.extname(file.path).slice(1).toUpperCase();
  const name = path.basename(file.path);
  const source = { type: 'DOCUMENT', path: file.path, contentHash: file.contentHash };
  return [
    objectDescriptor({ ...source, key: `${file.projectFileId}:audio`, label: name,
      metadata: { format, componentType: 'AUDIO', origin: 'recording', segmentCount: segments.length } }),
    ...segments.map((segment) => {
      const { startMs, endMs, speaker, track, transcript } = segment;
      // A correction at the same position versions the transcript. An edit to
      // the recording requires new timing evidence, even at the same offsets.
      const fingerprint = sha(JSON.stringify([file.contentHash, startMs, endMs, track, speaker]));
      return objectDescriptor({ ...source, key: `${file.projectFileId}:audio-segment:${fingerprint}`,
        label: [speaker, transcript.slice(0, 110)].filter(Boolean).join(' · '), value: transcript,
        anchor: { kind: 'audio-time', startMs, endMs, track, speaker },
        metadata: { format, componentType: 'AUDIO_SEGMENT', parentTitle: name,
          textExcerpt: transcript, threadAudio: segment } });
    }),
  ];
}

function segmentObjects(timeline, snapshotId, file) {
  return timeline.objectVersions.forPath(snapshotId, file.path)
    .filter((row) => row.object_key.startsWith(`${file.projectFileId}:audio-segment:`))
    .map((row) => mapObjectRow(row))
    .sort((a, b) => a.anchor.startMs - b.anchor.startMs || a.anchor.endMs - b.anchor.endMs);
}

/** Written inside the index transaction. Only the imported audio bytes are pinned. */
export function recordAudioImport(services, snapshotId, { file }) {
  services.db.prepare('INSERT INTO thread_audio_imports(snapshot_id, project_file_id, content_hash) VALUES (?, ?, ?)')
    .run(snapshotId, file.projectFileId, file.contentHash);
  const insert = services.db.prepare('INSERT INTO thread_audio_segments(snapshot_id, start_ms, end_ms, version_id) VALUES (?, ?, ?, ?)');
  for (const object of segmentObjects(services.timeline, snapshotId, file)) {
    insert.run(snapshotId, object.anchor.startMs, object.anchor.endMs, object.versionId);
  }
}

/** Replace this recording's complete transcript as a new, immutable reading. */
export function importThreadAudio(dependencies, projectId, audioPath, input, actor, expectedSnapshotId) {
  if (dependencies.recordOnly?.()) throw new HttpError(409, 'Transcript indexing is disabled in record-only mode.');
  const { timeline } = dependencies;
  const current = timeline.getProject(projectId).currentSnapshotId;
  if (expectedSnapshotId != null && current !== expectedSnapshotId) throw new VersionConflictError(expectedSnapshotId, current);
  if (typeof audioPath !== 'string' || !audioPath) fail('The path to an indexed audio file is required.');
  const file = timeline.snapshotFile(current, audioPath);
  if (file?.fileType !== 'audio') throw new HttpError(404, 'Audio recording not found in this project.');
  const blob = timeline.blobs.rawPath(file.contentHash);
  const wave = /\.wav$/i.test(file.path);
  const duration = wave ? waveDuration(blob, file.size) : null;
  if (wave && !duration) fail('The recording needs a readable PCM or float WAVE header.');
  const segments = validatedSegments(input, duration);
  const author = actor ?? { id: 'human-self:local', displayName: 'Local user', actorType: 'HUMAN_SELF' };
  const { snapshot, changed } = dependencies.reindex(projectId, author, {
    expectedSnapshotId: current, reason: 'Imported timed transcript', audioImport: { file, segments },
  });
  return { snapshot, changed, segments: segmentObjects(timeline, snapshot.id, file) };
}

export function threadAudioUrl(object) {
  const { id, versionId, snapshotId } = object;
  if (!id || !versionId || !snapshotId) throw new HttpError(400, 'Audio playback requires an object, version and snapshot.');
  const query = new URLSearchParams({ version: versionId, snapshot: snapshotId });
  const audio = object.metadata?.threadAudio;
  const fragment = audio ? `#t=${audio.startMs / 1000},${audio.endMs / 1000}` : '';
  return `/api/dependency-objects/${encodeURIComponent(id)}/audio?${query}${fragment}`;
}
