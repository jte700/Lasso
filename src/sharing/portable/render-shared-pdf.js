// A new PDF containing only rasterized permitted pixels, for computers that
// cannot run scripts/render-shared-pdf.swift. The same requests, checks and
// looks: keep the two in step.
import fs from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { JPEG_QUALITY, cover, drawPage, fail, openPdf, picturePdf } from './pdf-pages.js';

const MAX_STROKES = 400;
const MAX_STROKE_POINTS = 2000;
// How each marking tool draws, as a share of the page's width.
const TOOLS = { PEN: [0.0032, 1, 'source-over'], MARKER: [0.009, 1, 'source-over'], HIGHLIGHTER: [0.024, 0.38, 'multiply'] };
const unit = (value) => Number.isFinite(value) && value >= 0 && value <= 1;

const [inputPath, optionsPath, outputPath] = process.argv.slice(2);
let request, document;
try {
  request = JSON.parse(fs.readFileSync(optionsPath, 'utf8'));
  document = await openPdf(fs.readFileSync(inputPath)).promise;
} catch { fail('The PDF could not be prepared for sharing.'); }
if (!['REDACTED', 'INDEXED', 'MARKED'].includes(request.mode) || document.numPages > 1000) fail('The PDF could not be prepared for sharing.');

/** Areas of the words of `text`, a line at a time, where they first stand. */
async function areasOf(text, only) {
  const tokens = text.split(/\s+/).map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(tokens.join('\\s*'), 'i');
  const numbers = only ? [only] : Array.from({ length: document.numPages }, (_, index) => index + 1);
  for (const number of numbers) {
    if (number < 1 || number > document.numPages) continue;
    const page = await document.getPage(number);
    const viewport = page.getViewport({ scale: 1, rotation: 0 });
    const items = (await page.getTextContent()).items.filter((item) => 'str' in item);
    let words = '';
    const runs = items.map((item) => {
      const start = words.length;
      words += item.str;
      const end = words.length;
      words += item.hasEOL ? '\n' : '';
      return { item, start, end };
    });
    const match = pattern.exec(words);
    if (!match) continue;
    const measure = createCanvas(1, 1).getContext('2d');
    measure.font = '10px sans-serif';
    return runs.filter((run) => run.end > match.index && run.start < match.index + match[0].length && run.item.str.trim()).map(({ item, start }) => {
      const from = Math.max(0, match.index - start), to = Math.min(item.str.length, match.index + match[0].length - start);
      const share = (length) => (length >= item.str.length ? 1 : measure.measureText(item.str.slice(0, length)).width / (measure.measureText(item.str).width || 1));
      const [left, baseline] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
      const height = Math.hypot(item.transform[2], item.transform[3]) || item.height;
      const x = left + item.width * share(from), width = item.width * (share(to) - share(from));
      const area = { page: number, x: x / viewport.width, y: (baseline - height * 0.95) / viewport.height, width: width / viewport.width, height: (height * 1.25) / viewport.height };
      area.x = Math.max(0, area.x); area.y = Math.max(0, area.y);
      area.width = Math.min(area.width, 1 - area.x); area.height = Math.min(area.height, 1 - area.y);
      return area;
    }).filter((area) => area.width > 0 && area.height > 0);
  }
  return [];
}

let regions = request.regions ?? [];
const strokes = request.strokes ?? [];
if (request.mode === 'MARKED') {
  if (!strokes.length || strokes.length > MAX_STROKES || !strokes.every((stroke) => TOOLS[stroke.tool] && /^#[0-9a-f]{6}$/i.test(stroke.color)
    && Number.isInteger(stroke.page) && stroke.page > 0 && stroke.page <= document.numPages && stroke.points.length >= 2
    && stroke.points.length % 2 === 0 && stroke.points.length <= MAX_STROKE_POINTS * 2 && stroke.points.every(unit))) fail('The markings could not be placed on this version.');
} else if (request.mode === 'INDEXED' && !regions.length) {
  const text = String(request.text ?? '').trim();
  if (!text || text.length > 100_000) fail('Select text or an area from the PDF before sharing.');
  regions = await areasOf(text, request.page);
}
if (request.mode !== 'MARKED' && (!regions.length || regions.length > 512 || !regions.every((region) => Number.isInteger(region.page) && region.page > 0
  && region.page <= document.numPages && [region.x, region.y, region.width, region.height].every(Number.isFinite) && region.x >= 0 && region.y >= 0
  && region.width > 0 && region.height > 0 && region.x + region.width <= 1.000001 && region.y + region.height <= 1.000001))) {
  fail('The PDF selection could not be located in this version.');
}

const numbers = request.mode === 'INDEXED' ? [...new Set(regions.map((region) => region.page))].sort((a, b) => a - b)
  : Array.from({ length: document.numPages }, (_, index) => index + 1);
const pages = [];
for (const number of numbers) {
  const page = await document.getPage(number);
  // Areas and strokes are placed on the page as its file lays it out, before a reader turns it.
  const plain = page.getViewport({ scale: 1, rotation: 0 });
  if (!(plain.width > 0 && plain.height > 0 && plain.width <= 100_000 && plain.height <= 100_000)) fail('Unsupported PDF page dimensions.');
  const selected = regions.filter((region) => region.page === number)
    .map((region) => ({ x: region.x * plain.width, y: region.y * plain.height, width: region.width * plain.width, height: region.height * plain.height, effect: region.effect }));
  const bounds = request.mode === 'INDEXED' ? {
    x: Math.min(...selected.map((area) => area.x)), y: Math.min(...selected.map((area) => area.y)),
    right: Math.max(...selected.map((area) => area.x + area.width)), bottom: Math.max(...selected.map((area) => area.y + area.height)),
  } : { x: 0, y: 0, right: plain.width, bottom: plain.height };
  const size = [bounds.right - bounds.x, bounds.bottom - bounds.y];
  const scale = Math.min(2, 3200 / Math.max(...size));
  const drawn = await drawPage(page, scale, { rotation: 0 });
  page.cleanup();
  const canvas = createCanvas(Math.max(1, Math.ceil(size[0] * scale)), Math.max(1, Math.ceil(size[1] * scale)));
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.save();
  if (request.mode === 'INDEXED') {
    context.beginPath();
    for (const area of selected) context.rect((area.x - bounds.x) * scale, (area.y - bounds.y) * scale, area.width * scale, area.height * scale);
    context.clip();
  }
  context.drawImage(drawn, -bounds.x * scale, -bounds.y * scale);
  context.restore();
  if (request.mode === 'MARKED') {
    for (const stroke of strokes.filter((entry) => entry.page === number)) {
      const [width, alpha, blend] = TOOLS[stroke.tool];
      context.save();
      context.globalCompositeOperation = blend;
      context.globalAlpha = alpha;
      context.strokeStyle = stroke.color;
      context.lineWidth = width * canvas.width;
      context.lineCap = context.lineJoin = 'round';
      context.beginPath();
      for (let index = 0; index < stroke.points.length; index += 2) context.lineTo(stroke.points[index] * canvas.width, stroke.points[index + 1] * canvas.height);
      // A single point is a dot.
      if (stroke.points.length === 2) context.lineTo(stroke.points[0] * canvas.width + 0.01, stroke.points[1] * canvas.height);
      context.stroke();
      context.restore();
    }
  }
  if (request.mode === 'REDACTED') {
    for (const area of selected) {
      // Whole pixels, and one more on each side, leave no soft edge of what is covered.
      const left = Math.max(0, Math.floor(area.x * scale) - 1), top = Math.max(0, Math.floor(area.y * scale) - 1);
      cover(context, { x: left, y: top, width: Math.min(canvas.width, Math.ceil((area.x + area.width) * scale) + 1) - left,
        height: Math.min(canvas.height, Math.ceil((area.y + area.height) * scale) + 1) - top }, area.effect);
    }
  }
  pages.push({ jpeg: canvas.toBuffer('image/jpeg', JPEG_QUALITY), pixels: [canvas.width, canvas.height], size, turn: ((page.rotate % 360) + 360) % 360 });
}

try {
  fs.writeFileSync(outputPath, picturePdf(pages));
} catch { fail('The safe PDF could not be saved.'); }
process.exit(0);
