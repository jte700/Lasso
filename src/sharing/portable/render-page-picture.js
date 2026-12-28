// One page of a PDF as a picture, with where each of its words stands: what a
// client that cannot draw PDFs itself, such as the Windows app, shows and
// lets someone select from. The PDF comes on standard input, the answer is JSON.
import fs from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { drawPage, fail, openPdf } from './pdf-pages.js';

const MAX_SIZES = 1000;
const MAX_WORDS = 12_000;
const QUALITY = 88;
const PASSAGE_ALPHA = 0.24;
const WORD_ALPHA = 0.42;
const measure = createCanvas(1, 1).getContext('2d');
measure.font = '20px sans-serif';
const letters = (text) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const round = (value) => Math.round(value * 1e5) / 1e5;

/** Every word on the page as readers see it, in 0...1 of the page from its top left. */
async function wordsOf(page) {
  const viewport = page.getViewport({ scale: 1 });
  const { items, styles } = await page.getTextContent();
  const words = [];
  for (const item of items) {
    if (!item.str?.trim() || words.length >= MAX_WORDS) continue;
    const [a, b, c, d, x, y] = item.transform;
    const height = Math.hypot(c, d) || item.height;
    const run = Math.hypot(a, b) || 1;
    const along = [a / run, b / run], up = [c / (height || 1), d / (height || 1)];
    const style = styles[item.fontName] ?? {};
    const ascent = (Number.isFinite(style.ascent) && style.ascent > 0 ? Math.min(style.ascent, 1.1) : 0.85) * height;
    const descent = (Number.isFinite(style.descent) ? Math.min(Math.abs(style.descent), 0.35) : 0.22) * height;
    const whole = measure.measureText(item.str).width || 1;
    for (const match of item.str.matchAll(/\S+/g)) {
      // A run says only how wide it is as a whole, so a word's share of it is
      // measured. It places a highlight, and never says what is redacted.
      const from = (measure.measureText(item.str.slice(0, match.index)).width / whole) * item.width;
      const to = (measure.measureText(item.str.slice(0, match.index + match[0].length)).width / whole) * item.width;
      const corners = [[from, ascent], [to, ascent], [to, -descent], [from, -descent]].map(([s, t]) => viewport
        .convertToViewportPoint(x + along[0] * s + up[0] * t, y + along[1] * s + up[1] * t));
      const left = Math.max(0, Math.min(...corners.map((corner) => corner[0]))), top = Math.max(0, Math.min(...corners.map((corner) => corner[1])));
      const right = Math.min(viewport.width, Math.max(...corners.map((corner) => corner[0]))), bottom = Math.min(viewport.height, Math.max(...corners.map((corner) => corner[1])));
      if (right <= left || bottom <= top) continue;
      words.push({ text: match[0], x: round(left / viewport.width), y: round(top / viewport.height),
        width: round((right - left) / viewport.width), height: round((bottom - top) / viewport.height) });
    }
  }
  return words;
}

/** The words `text` covers on the page, by their letters alone, since a PDF breaks lines and joins where its source did not. */
function covered(words, text) {
  const wanted = letters(text);
  if (wanted.length < 2) return [];
  let joined = '';
  const spans = words.map((word) => { const start = joined.length; joined += letters(word.text); return [start, joined.length]; });
  // The end of a long passage may be on the next page.
  for (let length = wanted.length; length >= Math.min(wanted.length, 24); length = Math.floor(length * 0.7)) {
    const at = joined.indexOf(wanted.slice(0, length));
    if (at >= 0) return words.filter((_, index) => spans[index][1] > at && spans[index][0] < at + length);
  }
  return [];
}

/** Neighbouring words as one bar to a line, so a tint has no gaps or overlaps. */
function bars(words) {
  const lines = [];
  for (const word of words) {
    const line = lines.at(-1);
    if (line && Math.abs(line.y + line.height / 2 - word.y - word.height / 2) < line.height * 0.5 && word.x >= line.x) {
      const right = Math.max(line.x + line.width, word.x + word.width), bottom = Math.max(line.y + line.height, word.y + word.height);
      line.y = Math.min(line.y, word.y); line.width = right - line.x; line.height = bottom - line.y;
    } else lines.push({ ...word });
  }
  return lines;
}

const request = JSON.parse(process.argv[2]);
const document = await openPdf(fs.readFileSync(0)).promise.catch(() => fail('This PDF could not be read.'));
const number = Math.min(Math.max(1, request.page), document.numPages);
const page = await document.getPage(number);
const natural = page.getViewport({ scale: 1 });
const canvas = await drawPage(page, Math.min(3, request.width / natural.width, 4000 / natural.height));
const words = await wordsOf(page);
const context = canvas.getContext('2d');
const passage = request.text ? covered(words, request.text) : [];
const named = new Set((request.words ?? []).map(letters).filter(Boolean));
context.globalCompositeOperation = 'multiply';
context.fillStyle = request.accent;
const tint = (areas, alpha) => {
  context.globalAlpha = alpha;
  for (const area of areas) context.fillRect(area.x * canvas.width, area.y * canvas.height, area.width * canvas.width, area.height * canvas.height);
};
tint(bars(passage), PASSAGE_ALPHA);
tint(passage.filter((word) => named.has(letters(word.text))), WORD_ALPHA);
const sizes = [];
if (request.layout) {
  for (let index = 1; index <= Math.min(document.numPages, MAX_SIZES); index += 1) {
    const { width, height } = index === number ? natural : (await document.getPage(index)).getViewport({ scale: 1 });
    sizes.push([Math.round(width * 100) / 100, Math.round(height * 100) / 100]);
  }
}
const answer = JSON.stringify({ page: number, pages: document.numPages, width: natural.width, height: natural.height, rotation: ((page.rotate % 360) + 360) % 360,
  focus: passage.length ? round(Math.min(...passage.map((word) => word.y))) : null, picture: canvas.toBuffer('image/jpeg', QUALITY).toString('base64'),
  ...(request.layout ? { words, sizes } : {}) });
// A pipe takes a picture this size in parts, so the program ends once all of it is through.
process.stdout.write(answer, () => process.exit(0));
