// A page of an indexed document as a picture, which the Windows app shows in
// its card, its passage picker and its share composer.

import path from 'node:path';
import { HttpError } from '../history/errors.js';
import { buildPagePdf } from '../sharing/document-pages.js';
import { pagePicture } from '../sharing/page-picture.js';
import { match, readJson, sendBinary } from './responses.js';

const MAX_TEXT = 4000;
const MAX_WORDS = 40;
const WIDTHS = { least: 200, most: 2400, usual: 1040 };
const PDF_ONLY = new Set(['.pdf']);
// Laid out as pages first, as a marked copy of them is.
const LAID_OUT = new Set(['.pdf', '.docx', '.pptx']);

/** Why pages could not be laid out, when it is something the person can change, such as installing Word. */
export const needsOffice = (error) => (/^Lasso needs /.test(error.message) ? error.message : null);

/** Answers the request when it is this route; whether it did. */
export async function pagePictureRoutes({ request, response, pathname, timeline, objectShares }) {
  const parameters = match(pathname, /^\/api\/dependency-objects\/([^/]+)\/page-picture$/);
  if (request.method !== 'POST' || !parameters || !objectShares) return false;
  const body = await readJson(request);
  const resolved = objectShares.describe(parameters[0], body.versionId ?? null, { snapshotId: body.snapshotId ?? null });
  if (resolved.status !== 'OK') throw new HttpError(404, 'Indexed object not found.');
  const filePath = resolved.internal.filePath;
  if (!(body.pages === true ? LAID_OUT : PDF_ONLY).has(path.extname(filePath).toLowerCase())) throw new HttpError(415, 'This file has no pages to show.');
  const file = timeline.snapshotFile(resolved.internal.snapshotId, filePath);
  const content = file && timeline.blobs.has(file.contentHash) ? timeline.blobs.get(file.contentHash) : null;
  if (!content) throw new HttpError(404, 'The document is unavailable.');
  const width = Number(body.width);
  const asked = {
    page: Number.isInteger(body.page) && body.page > 0 ? body.page : 1,
    width: Number.isFinite(width) ? Math.min(WIDTHS.most, Math.max(WIDTHS.least, Math.round(width))) : WIDTHS.usual,
    accent: /^#[0-9a-f]{6}$/i.test(body.accent ?? '') ? body.accent : '#177DFF',
    text: String(body.text ?? '').slice(0, MAX_TEXT),
    words: (Array.isArray(body.words) ? body.words : []).slice(0, MAX_WORDS).map((word) => String(word).slice(0, 80)),
    layout: body.layout === true,
  };
  let answer;
  try {
    answer = await pagePicture(await buildPagePdf({ path: file.path, content, contentHash: file.contentHash }), asked);
  } catch (error) {
    console.error('Lasso could not draw page %d of %s: %s', asked.page, filePath, error.message);
    throw new HttpError(422, needsOffice(error) ?? 'This page couldn’t be drawn.');
  }
  sendBinary(response, 200, answer, 'application/json; charset=utf-8', { 'cache-control': 'no-store' });
  return true;
}
