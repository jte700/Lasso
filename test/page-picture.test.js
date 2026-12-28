// A document's page as a picture with its words' places, as the Windows app asks for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { createApplication } from '../src/server.js';
import { pagePicture } from '../src/sharing/page-picture.js';
import { minimalPdf } from './fixtures/portable-pdf.js';
import { removeAtExit } from './fixtures/cleanup.js';

const source = minimalPdf([[[50, 740, 'The site opens on Monday']], [[50, 740, 'Heading of the second page'], [50, 400, 'Delivery windows narrowed from four hours'], [50, 384, 'to two hours last week']]]);
const asked = { page: 2, width: 612, accent: '#FF0000', text: 'windows narrowed from four hours to two', words: ['narrowed'], layout: true };

async function pixel(answer, x, y) {
  const image = await loadImage(Buffer.from(answer.picture, 'base64'));
  const context = createCanvas(image.width, image.height).getContext('2d');
  context.drawImage(image, 0, 0);
  return [...context.getImageData(Math.round(x * image.width), Math.round(y * image.height), 1, 1).data];
}

test('a page comes with its words in place, its cited passage tinted, and the size of every page', async () => {
  const answer = JSON.parse(await pagePicture(source, asked));
  assert.deepEqual([answer.page, answer.pages, answer.rotation], [2, 2, 0]);
  assert.deepEqual(answer.sizes, [[612, 792], [612, 792]]);
  assert.deepEqual(answer.words.map((word) => word.text).slice(0, 9), ['Heading', 'of', 'the', 'second', 'page', 'Delivery', 'windows', 'narrowed', 'from']);
  const word = (text) => answer.words.find((entry) => entry.text === text);
  const redness = async (entry) => { const [red, green] = await pixel(answer, entry.x + entry.width / 2, entry.y + 0.001); return red - green; };
  assert.ok(Math.abs(word('Delivery').x - 50 / 612) < 0.01 && Math.abs(word('Delivery').y - (792 - 400 - 12) / 792) < 0.01);
  assert.ok(answer.focus > 0.45 && answer.focus < 0.5);
  assert.ok(await redness(word('Delivery')) < 10, 'only the passage is tinted');
  assert.ok(await redness(word('windows')) > 30);
  assert.ok(await redness(word('narrowed')) > await redness(word('windows')) + 20, 'the matched word stands out');
});

test('a page past the end is the last one, and words that are not there tint nothing', async () => {
  const answer = JSON.parse(await pagePicture(source, { ...asked, page: 40, text: 'nowhere in this document' }));
  assert.equal(answer.page, 2);
  assert.equal(answer.focus, null);
});

test('what is not a PDF is refused', async () => {
  await assert.rejects(pagePicture(Buffer.from('plain words'), asked), /could not be read/);
});

test('the route draws an indexed PDF, and refuses a file with no pages', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-page-picture-'));
  removeAtExit(root);
  const folder = path.join(root, 'Site');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'Plan.pdf'), source);
  fs.writeFileSync(path.join(folder, 'Budget.csv'), 'item,cost\nSteel,1200\n');
  const app = createApplication({ dataDir: path.join(root, 'state'), watchProjects: false });
  const server = await new Promise((resolve) => { const listening = app.server.listen(0, '127.0.0.1', () => resolve(listening)); });
  t.after(async () => { server.close(); await app.close(); });
  await app.workspace.add([folder], { id: 'system:pages', displayName: 'Site', actorType: 'SYSTEM' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const { objects } = await (await fetch(`${base}/api/workspace/source-library`)).json();
  const ask = (name, body) => {
    const object = objects.find((entry) => entry.path === name);
    return fetch(`${base}/api/dependency-objects/${encodeURIComponent(object.id)}/page-picture`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ versionId: object.versionId, ...body }) });
  };
  const drawn = await ask('Plan.pdf', { page: 1, accent: 'red; drop', width: 1e9, layout: true, pages: true });
  const answer = await drawn.json();
  assert.equal(drawn.status, 200);
  assert.equal(answer.words.map((word) => word.text).join(' '), 'The site opens on Monday');
  assert.ok(Buffer.from(answer.picture, 'base64').subarray(0, 2).equals(Buffer.from([0xff, 0xd8])));
  assert.equal((await ask('Budget.csv', { page: 1 })).status, 415);
});
