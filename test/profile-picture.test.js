import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { PICTURE_LIMIT } from '../src/account/profile-picture.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('picture')]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('picture')]);

async function localLasso(t) {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-picture-'));
  const application = createApplication({ dataDir: path.join(sandbox, 'history'), watchProjects: false, port: 0, apiToken: 'local-token', syncConnections: false });
  t.after(async () => {
    await application.close();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });
  await new Promise((resolve) => application.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${application.server.address().port}`;
  const api = (route, { method = 'GET', body, type } = {}) => fetch(`${base}${route}`, {
    method, body, headers: { authorization: 'Bearer local-token', ...(type ? { 'content-type': type } : {}) },
  });
  return { application, api };
}

test('No picture is set at first, so the person keeps their colour and letters', async (t) => {
  const { api } = await localLasso(t);

  const status = await (await api('/api/account')).json();
  const picture = await api('/api/account/picture');

  assert.equal(status.picture, null);
  assert.equal(picture.status, 404);
});

test('A picture set is served back, named in the account status, and removed again', async (t) => {
  const { application, api } = await localLasso(t);

  const saved = await api('/api/account/picture', { method: 'PUT', body: PNG, type: 'image/png' });
  const stamp = (await saved.json()).picture;
  const served = await api('/api/account/picture');
  const status = await (await api('/api/account')).json();

  assert.equal(saved.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), PNG);
  assert.equal(status.picture.version, stamp.version);
  assert.ok(fs.existsSync(path.join(application.config.dataDir, 'account', 'picture.png')));

  const removed = await (await api('/api/account/picture', { method: 'DELETE' })).json();
  assert.equal(removed.picture, null);
  assert.equal((await api('/api/account/picture')).status, 404);
});

test('A new picture replaces the old one, whatever kind each is', async (t) => {
  const { application, api } = await localLasso(t);

  await api('/api/account/picture', { method: 'PUT', body: PNG, type: 'image/png' });
  await api('/api/account/picture', { method: 'PUT', body: JPEG, type: 'image/jpeg' });
  const served = await api('/api/account/picture');

  assert.equal(served.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), JPEG);
  assert.equal(fs.existsSync(path.join(application.config.dataDir, 'account', 'picture.png')), false);
});

test('Bytes that are not a PNG or JPEG, or too large, are refused and keep the picture there', async (t) => {
  const { api } = await localLasso(t);
  await api('/api/account/picture', { method: 'PUT', body: PNG, type: 'image/png' });

  const text = await api('/api/account/picture', { method: 'PUT', body: '<svg></svg>', type: 'image/svg+xml' });
  const empty = await api('/api/account/picture', { method: 'PUT', body: Buffer.alloc(0), type: 'image/png' });
  const large = await api('/api/account/picture', { method: 'PUT', body: Buffer.concat([PNG, Buffer.alloc(PICTURE_LIMIT)]), type: 'image/png' });
  const kept = await api('/api/account/picture');

  assert.equal(text.status, 415);
  assert.equal(empty.status, 415);
  assert.equal(large.status, 413);
  assert.deepEqual(Buffer.from(await kept.arrayBuffer()), PNG);
});

test('The picture needs the API token like every other account route', async (t) => {
  const { application } = await localLasso(t);
  const base = `http://127.0.0.1:${application.server.address().port}`;

  const response = await fetch(`${base}/api/account/picture`);

  assert.equal(response.status, 401);
});
