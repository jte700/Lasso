// Pages drawn with pdf.js and a canvas, and PDFs made of pictures: what the
// portable share renderers have in common. They stand in for the Mac's Swift
// programs wherever those cannot run, and give the same pixels their meaning.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const JPEG_QUALITY = 85;
const packageRoot = path.dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
// pdf.js requires a trailing "/"; Node's fs also accepts "/" in Windows paths.
const asset = (name) => `${path.join(packageRoot, name).split(path.sep).join('/')}/`;

/** Ends the program with a message its caller can show. */
export function fail(message) {
  fs.writeSync(2, message);
  process.exit(2);
}

/** Opens a PDF with only local fonts and tables. */
export function openPdf(data) {
  return getDocument({ data: new Uint8Array(data), verbosity: 0, isEvalSupported: false, cMapUrl: asset('cmaps'), cMapPacked: true,
    standardFontDataUrl: asset('standard_fonts'), wasmUrl: asset('wasm'), useSystemFonts: false, maxImageSize: 64_000_000, fontExtraProperties: true });
}

/** A page drawn on white, `scale` pixels to a point, turned as readers show it. */
export async function drawPage(page, scale, { rotation = page.rotate } = {}) {
  const viewport = page.getViewport({ scale, rotation });
  const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport, background: '#ffffff' }).promise;
  return canvas;
}

const WORD_WIDTHS = [1.2, 0.7, 1.65, 1, 0.85, 1.4];

/**
 * A soft texture made only from synthetic marks. Blurring the source itself
 * would still disclose its shapes and colours, so those pixels never enter it.
 * Keep it like blurImage in scripts/render-shared-pdf.swift.
 */
export function blurTexture(width, height) {
  const scale = Math.min(2, 1024 / Math.max(width, height));
  const canvas = createCanvas(Math.max(1, Math.ceil(width * scale)), Math.max(1, Math.ceil(height * scale)));
  const marks = createCanvas(canvas.width, canvas.height);
  const context = marks.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, marks.width, marks.height);
  context.scale(scale, scale);
  context.fillStyle = 'rgb(97, 97, 97)';
  const rows = Math.max(1, Math.ceil(height / 17));
  const line = height / rows;
  const thickness = Math.min(6, Math.max(2, line * 0.4));
  for (let row = 0; row < rows; row += 1) {
    let x = 3 + (row % 2) * 2;
    const end = width - 3 - (row % 3) * Math.min(width * 0.08, 18);
    for (let word = row; x < end; word += 1) {
      const mark = Math.min(WORD_WIDTHS[word % WORD_WIDTHS.length] * line, end - x);
      context.fillRect(x, row * line + (line - thickness) / 2, mark, thickness);
      x += mark + Math.max(3, line * 0.3);
    }
  }
  const soft = canvas.getContext('2d');
  soft.fillStyle = '#ffffff';
  soft.fillRect(0, 0, canvas.width, canvas.height);
  soft.filter = `blur(${Math.max(2, Math.min(4, line * 0.24)) * scale}px)`;
  soft.drawImage(marks, 0, 0);
  return canvas;
}

/** Covers one area so nothing of what is under it is left. */
export function cover(context, { x, y, width, height }, effect) {
  context.globalCompositeOperation = 'source-over';
  context.globalAlpha = 1;
  context.fillStyle = effect === 'BLANK' ? 'rgb(20, 20, 20)' : '#ffffff';
  context.fillRect(x, y, width, height);
  if (effect !== 'BLANK') context.drawImage(blurTexture(width, height), x, y, width, height);
}

/**
 * A PDF whose pages are JPEG pictures and nothing else: no text, no
 * annotations and no metadata of the document they were drawn from.
 * @param {{jpeg: Buffer, pixels: [number, number], size: [number, number], turn?: number}[]} pages sizes in points,
 *   and how far a reader turns the page
 */
export function picturePdf(pages) {
  const parts = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  const offsets = [];
  let length = parts[0].length;
  const push = (...pieces) => { for (const piece of pieces) { const bytes = Buffer.isBuffer(piece) ? piece : Buffer.from(piece, 'latin1'); parts.push(bytes); length += bytes.length; } };
  const object = (number, ...pieces) => { offsets[number] = length; push(`${number} 0 obj\n`, ...pieces, '\nendobj\n'); };
  const points = (value) => Number(value.toFixed(3));
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${4 + index * 3} 0 R`).join(' ')}] >>`);
  object(3, '<< /Creator (Lasso) >>');
  pages.forEach(({ jpeg, pixels, size, turn = 0 }, index) => {
    const first = 4 + index * 3;
    const drawing = `q ${points(size[0])} 0 0 ${points(size[1])} 0 0 cm /P Do Q`;
    object(first, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${points(size[0])} ${points(size[1])}]${turn ? ` /Rotate ${turn}` : ''} /Resources << /XObject << /P ${first + 2} 0 R >> >> /Contents ${first + 1} 0 R >>`);
    object(first + 1, `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`);
    object(first + 2, `<< /Type /XObject /Subtype /Image /Width ${pixels[0]} /Height ${pixels[1]} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream');
  });
  const start = length;
  const count = 4 + pages.length * 3;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let number = 1; number < count; number += 1) push(`${String(offsets[number]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return Buffer.concat(parts);
}
