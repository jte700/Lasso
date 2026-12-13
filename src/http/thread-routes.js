import { linkThread } from '../dependencies/digital-thread.js';
import { associateRecords } from '../dependencies/thread-records.js';
import { readThread } from '../dependencies/thread-query.js';
import { HttpError } from '../history/errors.js';
import { match, readJson, sendJson } from './responses.js';

export async function threadRoutes({ request, response, pathname, terminal, dependencies }) {
  const route = match(pathname, /^\/api\/projects\/([^/]+)\/digital-thread\/(query|link|associate)$/);
  if (!route || request.method !== 'POST') return false;
  const [projectId, action] = route;
  const body = await readJson(request);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a thread request.');
  if (action === 'link') {
    const { type, source, dependent, confidence, reason } = body;
    if (reason != null && typeof reason !== 'string') throw new HttpError(400, 'Expected a written reason.');
    const [linkId] = linkThread(dependencies, projectId, [{ type, source, dependent, confidence,
      origin: 'manual', details: reason ? { reason } : null }]);
    sendJson(response, 201, { linkId });
  } else if (action === 'associate') {
    sendJson(response, 200, associateRecords(dependencies, projectId, body));
  } else {
    const view = terminal.graph.digitalThread(projectId);
    sendJson(response, 200, readThread(view, body.operation ?? 'query_digital_thread', body));
  }
  return true;
}
