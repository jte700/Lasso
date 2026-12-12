// This Lasso's Lasso account: who is signed in, starting and finishing a
// sign-in through the browser, and signing out (account/account-link.js).
//
//   GET  /api/account            who is signed in (?check=1 asks the site first)
//   POST /api/account/sign-in    {clientId?, deviceName?} → {url} to open in the browser
//   POST /api/account/sign-out
//   GET  /api/account/picture    the person's picture (PNG or JPEG), 404 with none
//   PUT  /api/account/picture    the image's bytes as the body → {picture}
//   DELETE /api/account/picture  back to the person's colour and letters → {picture: null}
//   GET  /account/callback       where the browser comes back; checks its own state

import { readJson, sendBinary, sendHtml, sendJson, signInPage } from './responses.js';
import { readPictureBody } from '../account/profile-picture.js';
import { CALLBACK_PATH } from '../account/account-link.js';

/** Answers the request when it is one of these routes; whether it did. */
export async function accountRoutes({ request, response, url, pathname, account }) {
  if (request.method === 'GET' && pathname === CALLBACK_PATH) {
    try {
      const user = await account.finish(Object.fromEntries(url.searchParams));
      sendHtml(response, 200, signInPage('You are signed in to Lasso', `Lasso is signed in as ${user.email}. You can close this tab and return to Lasso.`, true));
    } catch (error) {
      if ((error.status ?? 500) >= 500) console.error(error);
      sendHtml(response, error.status ?? 500, signInPage('Lasso could not sign in',
        (error.status ?? 500) >= 500 ? 'An unexpected error occurred. Try again from Lasso.' : error.message, false));
    }
    return true;
  }
  if (!pathname.startsWith('/api/account')) return false;
  if (request.method === 'GET' && pathname === '/api/account') {
    const status = url.searchParams.get('check') === '1' ? await account.refresh() : account.status();
    sendJson(response, 200, { ...status, picture: account.picture.stamp() });
    return true;
  }
  if (pathname === '/api/account/picture') return pictureRoute({ request, response, picture: account.picture });
  if (request.method === 'POST' && pathname === '/api/account/sign-in') {
    const body = await readJson(request, 4096).catch(() => ({}));
    sendJson(response, 200, account.begin({ clientId: body?.clientId, deviceName: body?.deviceName }));
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/account/sign-out') {
    sendJson(response, 200, await account.signOut());
    return true;
  }
  return false;
}

/** The person's picture: read, set or taken away. */
async function pictureRoute({ request, response, picture }) {
  if (request.method === 'GET') {
    const kept = picture.read();
    if (!kept) sendJson(response, 404, { error: 'No profile picture is set.' });
    else sendBinary(response, 200, kept.bytes, kept.type, { 'cache-control': 'no-store' });
    return true;
  }
  if (request.method === 'PUT') {
    sendJson(response, 200, { picture: picture.save(await readPictureBody(request)) });
    return true;
  }
  if (request.method === 'DELETE') {
    picture.remove();
    sendJson(response, 200, { picture: null });
    return true;
  }
  return false;
}
