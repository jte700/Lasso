import path from 'node:path';
import { importThreadAudio } from '../dependencies/thread-audio.js';
import { AUDIO_MIME } from '../history/file-types.js';
import { HttpError } from '../history/errors.js';
import { sendFileRange } from './file-range.js';
import { actorFrom, match, readJson, sendJson } from './responses.js';

/** Local, authenticated routes only. No public share token or arbitrary path lookup. */
export async function serveThreadAudio({ request, response, pathname, url, objectShares, timeline, dependencies }) {
  const project = match(pathname, /^\/api\/projects\/([^/]+)\/audio-transcript$/);
  if (request.method === 'POST' && project) {
    const body = await readJson(request, 8 * 1024 * 1024);
    if (!body.expectedSnapshotId) throw new HttpError(400, 'A recording snapshot is required.');
    const actor = body.actor || body.actorName ? actorFrom(body) : undefined;
    const { changed, snapshot, segments } = importThreadAudio(dependencies, project[0], body.path, body.segments,
      actor, body.expectedSnapshotId);
    sendJson(response, changed ? 201 : 200, { changed, snapshotId: snapshot.id,
      segments: segments.map(({ id, versionId, anchor }) => ({ id, versionId, anchor })) });
    return true;
  }

  const audio = match(pathname, /^\/api\/dependency-objects\/([^/]+)\/audio$/);
  if (!audio || !['GET', 'HEAD'].includes(request.method) || !objectShares) return false;
  const version = url.searchParams.get('version');
  const snapshotId = url.searchParams.get('snapshot');
  if (!version || !snapshotId) throw new HttpError(400, 'Audio playback requires a version and snapshot.');
  const resolved = objectShares.describe(audio[0], version, { snapshotId });
  // describe() may fall back to a nearby snapshot for navigation. Audio must
  // play only the exact recording that the transcript or citation points to.
  if (resolved.status !== 'OK' || resolved.internal.snapshotId !== snapshotId
    || resolved.internal.versionId !== version || !['AUDIO', 'AUDIO_SEGMENT'].includes(resolved.source.metadata.componentType)) {
    throw new HttpError(404, 'Audio source not found at this revision.');
  }
  const file = timeline.snapshotFile(snapshotId, resolved.internal.filePath);
  if (file?.fileType !== 'audio') throw new HttpError(404, 'Audio recording not found.');
  sendFileRange(request, response, timeline.blobs.rawPath(file.contentHash), AUDIO_MIME[path.extname(file.path).toLowerCase()]);
  return true;
}
