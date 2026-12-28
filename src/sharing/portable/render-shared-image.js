// A redacted picture for computers that cannot run scripts/render-shared-image.swift:
// a fresh PNG with its masked areas covered and none of the original's metadata.
import fs from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { cover, fail } from './pdf-pages.js';

const MAX_SIDE = 2400;
const MAX_REGIONS = 64;

const [inputPath, optionsPath, outputPath] = process.argv.slice(2);
let image, regions;
try {
  regions = JSON.parse(fs.readFileSync(optionsPath, 'utf8')).regions;
  image = await loadImage(fs.readFileSync(inputPath));
} catch { fail('The picture or its redactions could not be read.'); }
if (!regions?.length || regions.length > MAX_REGIONS || !regions.every((region) => [region.x, region.y, region.width, region.height].every(Number.isFinite)
  && region.x >= 0 && region.y >= 0 && region.width > 0 && region.height > 0 && region.x + region.width <= 1.000001 && region.y + region.height <= 1.000001)) {
  fail('The redactions are not areas of the picture.');
}
// A drawing with no pixels of its own is drawn twice its size, so it stays sharp.
const natural = /\.svg$/i.test(inputPath) ? 2 : 1;
const scale = Math.min(1, MAX_SIDE / Math.max(image.width * natural, image.height * natural, 1)) * natural;
const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
const context = canvas.getContext('2d');
context.drawImage(image, 0, 0, canvas.width, canvas.height);
for (const region of regions) {
  const left = Math.max(0, Math.floor(region.x * canvas.width) - 1), top = Math.max(0, Math.floor(region.y * canvas.height) - 1);
  cover(context, { x: left, y: top, width: Math.min(canvas.width, Math.ceil((region.x + region.width) * canvas.width) + 1) - left,
    height: Math.min(canvas.height, Math.ceil((region.y + region.height) * canvas.height) + 1) - top }, region.effect);
}
try { fs.writeFileSync(outputPath, canvas.toBuffer('image/png')); } catch { fail('The shared picture could not be saved.'); }
process.exit(0);
