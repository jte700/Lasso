// The server listens on loopback only, but any web page the user visits can
// still send it requests. Two checks keep other sites out:
//  - Host: a page whose own hostname is rebound to 127.0.0.1 ("DNS
//    rebinding") sends its own name here. Only loopback names are accepted,
//    except on public share pages, which may sit behind SHARE_BASE_URL.
//  - Origin: a cross-site form or text/plain fetch can POST without a CORS
//    preflight. Writes must come from this server's own pages or from a
//    client that sends no Origin, such as the desktop app.

import crypto from 'node:crypto';
import { TOOL_PATH } from '../writing/tool-endpoint.js';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SESSION_COOKIE = 'lasso_session';
// Routes reachable without a per-launch bearer token: health probe.
const PUBLIC_API_PATHS = new Set(['/api/health']);
// An AI writer's lookups (writing/tool-endpoint.js) are reached by a command line
// tool Lasso starts, which cannot be handed the bearer token without it showing
// in the process list and the tool's own logs. Each address carries a token of
// its own, open only while that one run writes, and answers 404 to any other.

function parseHost(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    return new URL(`http://${value}`);
  } catch {
    return null;
  }
}

function isPublicSharePath(pathname) {
  return pathname.startsWith('/d/');
}

function isOwnOrigin(origin, localPort) {
  if (typeof origin !== 'string' || origin === 'null') return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  return url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname) && port === localPort;
}

function tokenEquals(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function cookieValue(header, name) {
  if (typeof header !== 'string' || !header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

export function requiresApiAuth(pathname) {
  return pathname === '/inspect'
    || (pathname.startsWith('/api/') && !PUBLIC_API_PATHS.has(pathname) && !pathname.startsWith(TOOL_PATH));
}

export function hasBearerToken(request, apiToken) {
  if (!apiToken) return false;
  const auth = request.headers?.authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return false;
  return tokenEquals(auth.slice(7).trim(), apiToken);
}

export function hasValidApiToken(request, apiToken) {
  if (!apiToken) return true;
  if (hasBearerToken(request, apiToken)) return true;
  const session = cookieValue(request.headers?.cookie, SESSION_COOKIE);
  return tokenEquals(session, apiToken);
}

export function sessionCookieHeader(apiToken) {
  return `${SESSION_COOKIE}=${apiToken}; HttpOnly; SameSite=Strict; Path=/`;
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {string} pathname
 * @returns {string | null} why the request is refused, or null to serve it
 */
export function refusalReason(request, pathname) {
  const headers = request.headers ?? {};
  const host = parseHost(headers.host);
  if (!isPublicSharePath(pathname) && !LOOPBACK_HOSTNAMES.has(host?.hostname)) {
    return 'Lasso only answers requests addressed to this computer.';
  }
  const fetchSite = headers['sec-fetch-site'];
  // Block cross-site AND same-site (other localhost ports) browser requests on /api/* and /inspect.
  const foreignSite = typeof fetchSite === 'string' && fetchSite !== 'same-origin' && fetchSite !== 'none';
  const protectedRoute = pathname === '/inspect' || (pathname.startsWith('/api/') && !PUBLIC_API_PATHS.has(pathname));
  if (foreignSite && protectedRoute) {
    return 'Requests from other websites are not allowed.';
  }
  const origin = headers.origin;
  if (origin !== undefined && !isPublicSharePath(pathname) && !PUBLIC_API_PATHS.has(pathname)
    && !isOwnOrigin(origin, request.socket?.localPort)) {
    return 'Requests from other websites are not allowed.';
  }
  if (SAFE_METHODS.has(request.method)) return null;
  if (foreignSite) {
    return 'Requests from other websites are not allowed.';
  }
  return null;
}

/** Headers that stop other sites from framing, injecting scripts, or sniffing the workspace. */
export const WORKSPACE_PAGE_HEADERS = Object.freeze({
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
});
