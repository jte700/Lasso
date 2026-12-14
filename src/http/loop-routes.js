// The Loop, the Mac app's library window. Read-only apart from visits.

import { downloadDisposition } from '../sharing/share-download.js';
import { readJson, sendJson, sendBinary } from './responses.js';

/** Answers the request when it is one of these routes; whether it did. */
export async function loopRoutes({ request, response, url, pathname, loop }) {
  await (async () => {
    // The Loop, the Mac app's library window. Read-only apart from visits.
    if (loop && pathname.startsWith('/api/loop')) {
      if (request.method === 'GET' && pathname === '/api/loop') {
        // The window asks every few seconds; an unchanged library is not sent again.
        // Checked before building, so a poll after a visit does not rebuild the library.
        const known = loop.currentTag();
        if (request.headers['if-none-match'] === known) {
          response.writeHead(304, { etag: known, 'cache-control': 'no-cache' });
          return response.end();
        }
        const { json, tag } = loop.current();
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8',
          'content-length': json.byteLength, 'cache-control': 'no-cache', etag: tag });
        return response.end(json);
      }
      if (request.method === 'GET' && pathname === '/api/loop/summary') {
        const known = `"s-${loop.currentTag().slice(1, -1)}"`;
        if (request.headers['if-none-match'] === known) {
          response.writeHead(304, { etag: known, 'cache-control': 'no-cache' });
          return response.end();
        }
        const { json, tag } = loop.summary();
        if (request.headers['if-none-match'] === tag) {
          response.writeHead(304, { etag: tag, 'cache-control': 'no-cache' });
          return response.end();
        }
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8',
          'content-length': json.byteLength, 'cache-control': 'no-cache', etag: tag });
        return response.end(json);
      }
      if (request.method === 'GET' && pathname === '/api/loop/sources') {
        return sendJson(response, 200, loop.sourcesPage({
          directory: url.searchParams.get('directory') || null,
          query: url.searchParams.get('q') ?? '',
          offset: url.searchParams.get('offset') ?? 0,
          limit: url.searchParams.get('limit') ?? 100,
        }));
      }
      if (request.method === 'GET' && pathname === '/api/loop/history') {
        return sendJson(response, 200, loop.historyPage({
          directory: url.searchParams.get('directory') || null,
          offset: url.searchParams.get('offset') ?? 0,
          limit: url.searchParams.get('limit') ?? 50,
        }));
      }
      if (request.method === 'GET' && pathname === '/api/loop/links') {
        return sendJson(response, 200, loop.linksPage({
          tab: url.searchParams.get('tab') || 'outgoing',
          offset: url.searchParams.get('offset') ?? 0,
          limit: url.searchParams.get('limit') ?? 100,
        }));
      }
      if (request.method === 'GET' && pathname === '/api/loop/network') {
        return sendJson(response, 200, loop.networkView({
          directory: url.searchParams.get('directory') || null,
          maxFiles: url.searchParams.get('maxFiles') ?? 80,
        }));
      }
      if (request.method === 'GET' && pathname === '/api/loop/review') {
        return sendJson(response, 200, loop.reviewPage({
          offset: url.searchParams.get('offset') ?? 0,
          limit: url.searchParams.get('limit') ?? 100,
          kind: url.searchParams.get('kind') || null,
          query: url.searchParams.get('q') ?? '',
          includeDismissed: url.searchParams.get('includeDismissed') === '1',
        }));
      }
      if (request.method === 'POST' && pathname === '/api/loop/notifications/dismiss') {
        return sendJson(response, 200, loop.dismissNotifications(await readJson(request, 256 * 1024)));
      }
      if (request.method === 'DELETE' && pathname === '/api/loop/notifications/dismiss') {
        return sendJson(response, 200, loop.restoreNotifications(await readJson(request, 256 * 1024)));
      }
      if (request.method === 'POST' && pathname === '/api/loop/visits') {
        return sendJson(response, 200, { visit: loop.recordVisit(await readJson(request, 16 * 1024)) });
      }
      if (request.method === 'GET' && pathname === '/api/loop/change') {
        return sendJson(response, 200, { change: loop.change({ id: url.searchParams.get('id') }) });
      }
      const file = { directoryId: url.searchParams.get('directory'), path: url.searchParams.get('path') };
      if (request.method === 'GET' && pathname === '/api/loop/share-target') {
        return sendJson(response, 200, { target: loop.shareTarget(file) });
      }
      if (request.method === 'GET' && pathname === '/api/loop/sheet') {
        return sendJson(response, 200, loop.sheet({ ...file, version: url.searchParams.get('version') }));
      }
      if (request.method === 'GET' && pathname === '/api/loop/passages') {
        return sendJson(response, 200, loop.passages(file));
      }
      if (request.method === 'GET' && pathname === '/api/loop/file') {
        // Saved as a file for Quick Look, never shown as a page of this origin.
        const copy = loop.fileContent(file);
        return sendBinary(response, 200, copy.content, 'application/octet-stream', {
          'content-disposition': downloadDisposition(copy.name),
          'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        });
      }
    }
  })();
  return response.headersSent || response.writableEnded;
}
