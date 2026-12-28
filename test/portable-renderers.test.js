// The share renderers Windows uses, run here on any computer: their output
// must hold only the pixels a recipient may see, as the Mac's does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { drawPage, openPdf, picturePdf } from '../src/sharing/portable/pdf-pages.js';
import { zipBytes, readZip } from '../src/dependencies/zip-archive.js';
import { minimalPdf } from './fixtures/portable-pdf.js';
import { removeAtExit } from './fixtures/cleanup.js';

const program = (name) => fileURLToPath(new URL(`../src/sharing/portable/${name}.js`, import.meta.url));
const folder = () => { const made = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-portable-')); removeAtExit(made); return made; };

async function shared(source, request) {
  const root = folder();
  const [input, options, output] = ['in.pdf', 'options.json', 'out.pdf'].map((name) => path.join(root, name));
  fs.writeFileSync(input, source);
  fs.writeFileSync(options, JSON.stringify(request));
  execFileSync(process.execPath, [program('render-shared-pdf'), input, options, output]);
  const bytes = fs.readFileSync(output);
  const document = await openPdf(bytes).promise;
  const page = await document.getPage(1);
  const canvas = await drawPage(page, 1);
  return { bytes, document, page, canvas, dark: (x, y, width, height) => darkness(canvas, x, y, width, height) };
}

/** How many clearly dark pixels an area holds. */
function darkness(canvas, x, y, width, height) {
  const { data } = canvas.getContext('2d').getImageData(x, y, width, height);
  let count = 0;
  for (let index = 0; index < data.length; index += 4) if (data[index] < 90 && data[index + 1] < 90 && data[index + 2] < 90) count += 1;
  return count;
}

// One line of text near the top and one near the middle of a letter page.
const source = minimalPdf([[[50, 740, 'PRIVATE ACCOUNT 72918'], [50, 400, 'A public sentence']], [[50, 740, 'The second page']]]);

test('a redacted PDF is pictures only, with nothing of the covered words', async () => {
  const region = { page: 1, x: 0.05, y: 0.03, width: 0.6, height: 0.06 };
  for (const effect of ['BLUR', 'BLANK']) {
    const { bytes, document, page, dark } = await shared(source, { mode: 'REDACTED', regions: [{ ...region, effect }] });
    assert.equal(document.numPages, 2);
    assert.deepEqual((await page.getTextContent()).items.filter((item) => item.str?.trim()), []);
    assert.doesNotMatch(bytes.toString('latin1'), /PRIVATE|72918/);
    assert.ok(dark(40, 380, 200, 30) > 20, 'what is not covered is still there');
    if (effect === 'BLUR') assert.equal(dark(40, 30, 300, 40), 0, 'no sharp letter is left');
    else assert.ok(dark(40, 30, 300, 40) > 11_000, 'the area is solid');
  }
});

test('a blurred area looks the same whatever was under it', async () => {
  const other = minimalPdf([[[50, 740, 'SOMETHING ELSE'], [50, 400, 'A public sentence']]]);
  const request = { mode: 'REDACTED', regions: [{ page: 1, x: 0.05, y: 0.03, width: 0.6, height: 0.06, effect: 'BLUR' }] };
  const [first, second] = [await shared(source, request), await shared(other, request)];
  const pixels = ({ canvas }) => Buffer.from(canvas.getContext('2d').getImageData(40, 30, 300, 40).data);
  assert.ok(pixels(first).equals(pixels(second)));
});

test('an excerpt keeps only its own words and pages', async () => {
  const { document, page } = await shared(source, { mode: 'INDEXED', regions: [], text: 'A public  sentence', page: 1 });
  const { width, height } = page.getViewport({ scale: 1 });
  assert.equal(document.numPages, 1);
  assert.ok(width < 200 && height < 40, `${width} by ${height}`);
});

test('a marked copy draws each stroke where it was drawn', async () => {
  const { dark } = await shared(source, { mode: 'MARKED', strokes: [{ tool: 'MARKER', color: '#1D1D1F', page: 1, points: [0.2, 0.8, 0.7, 0.8] }] });
  assert.ok(dark(130, 628, 280, 12) > 800);
  assert.equal(dark(130, 660, 280, 40), 0);
});

test('a request that does not fit the document is refused', () => {
  const root = folder();
  fs.writeFileSync(path.join(root, 'in.pdf'), source);
  for (const request of [{ mode: 'REDACTED', regions: [] }, { mode: 'REDACTED', regions: [{ page: 9, x: 0, y: 0, width: 0.5, height: 0.5 }] },
    { mode: 'MARKED', strokes: [{ tool: 'SPRAY', color: '#000000', page: 1, points: [0, 0] }] }, { mode: 'INDEXED', text: 'not in there' }, { mode: 'OPEN' }]) {
    fs.writeFileSync(path.join(root, 'options.json'), JSON.stringify(request));
    const result = spawnSync(process.execPath, [program('render-shared-pdf'), path.join(root, 'in.pdf'), path.join(root, 'options.json'), path.join(root, 'out.pdf')], { encoding: 'utf8' });
    assert.equal(result.status, 2, JSON.stringify(request));
    assert.ok(result.stderr.length > 10);
    assert.ok(!fs.existsSync(path.join(root, 'out.pdf')));
  }
});

test('a redacted picture is a new PNG with the area covered', async () => {
  const root = folder();
  const canvas = createCanvas(400, 200);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ff0000';
  context.fillRect(0, 0, 400, 200);
  fs.writeFileSync(path.join(root, 'in.jpg'), canvas.toBuffer('image/jpeg'));
  fs.writeFileSync(path.join(root, 'options.json'), JSON.stringify({ regions: [{ x: 0.5, y: 0, width: 0.5, height: 1, effect: 'BLANK' }] }));
  execFileSync(process.execPath, [program('render-shared-image'), path.join(root, 'in.jpg'), path.join(root, 'options.json'), path.join(root, 'out.png')]);
  const image = await loadImage(fs.readFileSync(path.join(root, 'out.png')));
  const seen = createCanvas(image.width, image.height).getContext('2d');
  seen.drawImage(image, 0, 0);
  assert.deepEqual([image.width, image.height], [400, 200]);
  assert.ok(seen.getImageData(100, 100, 1, 1).data[0] > 240);
  assert.ok(seen.getImageData(300, 100, 1, 1).data[0] < 30);
});

test('a PDF becomes a Word document, and a page with no text a picture in it', () => {
  const root = folder();
  const canvas = createCanvas(100, 100);
  const pages = path.join(root, 'pictures');
  fs.mkdirSync(pages);
  fs.writeFileSync(path.join(root, 'scan.pdf'), picturePdf([{ jpeg: canvas.toBuffer('image/jpeg'), pixels: [100, 100], size: [300, 300] }]));
  fs.writeFileSync(path.join(root, 'text.pdf'), source);
  const convert = (name) => {
    execFileSync(process.execPath, [program('render-document-pages'), 'pdf-docx', path.join(root, name), path.join(root, 'out.docx'), pages, 'Marker']);
    return { document: zipBytes(readZip(fs.readFileSync(path.join(root, 'out.docx'))).get('word/document.xml')).toString('utf8'),
      manifest: JSON.parse(fs.readFileSync(path.join(pages, 'pictures.json'), 'utf8')) };
  };
  const text = convert('text.pdf');
  assert.match(text.document, /A public sentence/);
  assert.match(text.document, /<w:br w:type="page"\/><\/w:r><w:r>.*The second page/);
  assert.deepEqual(text.manifest.pictures, []);
  const scan = convert('scan.pdf');
  assert.match(scan.document, /<w:t>Marker1<\/w:t>/);
  assert.deepEqual(scan.manifest.pictures, [{ page: 1, file: 'page-1.jpg', width: 300, height: 300 }]);
});
