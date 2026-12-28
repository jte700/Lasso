// A document as pages for computers that cannot run
// scripts/render-document-pages.swift, with the same commands. Word and
// PowerPoint draw their own files on Windows when they are installed; the
// other commands need nothing but Node.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeZip } from '../../dependencies/zip-archive.js';
import { JPEG_QUALITY, drawPage, fail, openPdf, picturePdf } from './pdf-pages.js';

const SLIDE_WIDTH = 960;
const SLIDE_PIXELS = 1920;
const MAX_PAGES = 1000;
const MARGIN = 72;
const MAX_PICTURE_PIXELS = 2400;
const OFFICE_TIMEOUT_MS = 110_000;

// The paths go in as JSON on standard input, never as part of the script.
// The files are copies in Lasso's own temporary folder, opened read-only with macros off.
const OFFICE = {
  word: `$job = [Console]::In.ReadToEnd() | ConvertFrom-Json
$word = New-Object -ComObject Word.Application
try {
  $word.Visible = $false; $word.DisplayAlerts = 0; $word.AutomationSecurity = 3
  $document = $word.Documents.Open($job.input, $false, $true, $false)
  $document.ExportAsFixedFormat($job.output, 17)
  $document.Close(0)
} finally { $word.Quit(0) }`,
  // PowerPoint is one program for everyone, so it is quit only when Lasso started it.
  slides: `$job = [Console]::In.ReadToEnd() | ConvertFrom-Json
$running = @(Get-Process POWERPNT -ErrorAction SilentlyContinue).Count -gt 0
$program = New-Object -ComObject PowerPoint.Application
try {
  $before = $program.AutomationSecurity; $program.AutomationSecurity = 3
  foreach ($slide in $job.slides) {
    try {
      $deck = $program.Presentations.Open($slide.input, -1, 0, 0)
      $height = [int][Math]::Round(${SLIDE_PIXELS} * $deck.PageSetup.SlideHeight / $deck.PageSetup.SlideWidth)
      $deck.Slides.Item(1).Export($slide.output, 'JPG', ${SLIDE_PIXELS}, $height)
      $deck.Close()
    } catch { [Console]::Error.WriteLine($_.Exception.Message) }
  }
  $program.AutomationSecurity = $before
} finally { if (-not $running) { $program.Quit() } }`,
};

function office(script, job, missing) {
  if (process.platform !== 'win32') fail(missing);
  const shell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { input: JSON.stringify(job), encoding: 'utf8', timeout: OFFICE_TIMEOUT_MS, windowsHide: true });
  return result.status === 0;
}

function wordPages(input, output) {
  const missing = 'Lasso needs Microsoft Word on this computer to lay out a Word document’s pages.';
  if (!office(OFFICE.word, { input, output }, missing) || !fs.existsSync(output)) fail(missing);
}

function slideImages(folder, slides) {
  const missing = 'Lasso needs Microsoft PowerPoint on this computer to draw slides.';
  if (!slides.length || slides.length > MAX_PAGES) fail('The presentation has no slides to show.');
  const job = { slides: slides.map((input) => ({ input, output: path.join(folder, `${path.basename(input, path.extname(input))}.jpg`) })) };
  office(OFFICE.slides, job, missing);
  if (!job.slides.some(({ output }) => fs.existsSync(output))) fail(missing);
}

async function slidePages(output, slides) {
  if (!slides.length || slides.length > MAX_PAGES) fail('The presentation has no slides to show.');
  let shape = [16, 9], drawn = 0;
  const pages = [];
  for (const [index, file] of slides.entries()) {
    const jpeg = fs.readFileSync(file);
    const image = jpeg.length ? await loadImage(jpeg).catch(() => null) : null;
    if (image) { shape = [image.width, image.height]; drawn += 1; }
    const size = [SLIDE_WIDTH, Math.round((SLIDE_WIDTH * shape[1]) / shape[0])];
    if (image) { pages.push({ jpeg, pixels: [image.width, image.height], size }); continue; }
    const canvas = createCanvas(...size);
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, ...size);
    context.fillStyle = 'rgb(115, 115, 115)';
    context.font = '22px sans-serif';
    context.textAlign = 'center';
    context.fillText(`Slide ${index + 1} couldn’t be drawn.`, size[0] / 2, size[1] / 2);
    pages.push({ jpeg: canvas.toBuffer('image/jpeg', JPEG_QUALITY), pixels: size, size });
  }
  if (!drawn) fail('The slides couldn’t be drawn.');
  fs.writeFileSync(output, picturePdf(pages));
}

// MARK: A PDF as a Word document

const xml = (text) => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A page's text as Word paragraphs: its lines, with their size, weight and slant. */
async function paragraphs(page) {
  const content = await page.getTextContent();
  // Fonts load with the page's drawing, and their real names say which are bold.
  await page.getOperatorList();
  const face = (name) => { try { return String(page.commonObjs.get(name)?.name ?? ''); } catch { return ''; } };
  const lines = [];
  let line = [], baseline = null;
  for (const item of content.items) {
    if (!('str' in item)) continue;
    const y = item.transform[5], size = Math.hypot(item.transform[2], item.transform[3]) || 11;
    if (line.length && baseline !== null && Math.abs(y - baseline) > size * 0.5) { lines.push(line); line = []; }
    if (item.str) { line.push({ text: item.str, size, face: face(item.fontName) }); baseline = y; }
    if (item.hasEOL && line.length) { lines.push(line); line = []; }
  }
  if (line.length) lines.push(line);
  return lines.filter((runs) => runs.some((run) => run.text.trim())).map((runs) => runs.map((run) => {
    const name = run.face.replace(/^[A-Z]{6}\+/, '');
    const family = name.split(/[-,]/)[0].replace(/(?:PS)?MT$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
    const properties = `${family ? `<w:rFonts w:ascii="${xml(family)}" w:hAnsi="${xml(family)}" w:cs="${xml(family)}"/>` : ''}${/bold|black|heavy/i.test(name) ? '<w:b/>' : ''}`
      + `${/italic|oblique/i.test(name) ? '<w:i/>' : ''}<w:sz w:val="${Math.max(2, Math.round(run.size * 2))}"/>`;
    return `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${xml(run.text)}</w:t></w:r>`;
  }).join(''));
}

async function pdfWord(input, output, folder, marker) {
  const document = await openPdf(fs.readFileSync(input)).promise.catch(() => fail('The PDF could not be read.'));
  if (document.numPages > MAX_PAGES) fail('The PDF has too many pages to convert.');
  const pictures = [], body = [];
  let paper = null;
  for (let number = 1; number <= document.numPages; number += 1) {
    const page = await document.getPage(number);
    const { width, height } = page.getViewport({ scale: 1 });
    paper ??= { width, height };
    let written = await paragraphs(page);
    if (!written.length) {
      const file = `page-${number}.jpg`;
      const canvas = await drawPage(page, Math.min(2, MAX_PICTURE_PIXELS / Math.max(width, height)));
      fs.writeFileSync(path.join(folder, file), canvas.toBuffer('image/jpeg', JPEG_QUALITY));
      pictures.push({ page: number, file, width, height });
      written = [`<w:r><w:t>${marker}${number}</w:t></w:r>`];
    }
    page.cleanup();
    if (number > 1) written[0] = `<w:r><w:br w:type="page"/></w:r>${written[0]}`;
    body.push(...written.map((runs) => `<w:p>${runs}</w:p>`));
  }
  const twips = (points) => Math.round(points * 20);
  const main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const office2006 = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const files = {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
      + '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': `${head}<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office2006}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="${relationships}"></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="${main}" xmlns:r="${office2006}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body.join('')}`
      + `<w:sectPr><w:pgSz w:w="${twips(paper.width)}" w:h="${twips(paper.height)}"/><w:pgMar w:top="${twips(MARGIN)}" w:right="${twips(MARGIN)}" w:bottom="${twips(MARGIN)}" w:left="${twips(MARGIN)}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  };
  fs.writeFileSync(output, writeZip(Object.entries(files).map(([name, text]) => ({ name, content: Buffer.from(text, 'utf8') }))));
  fs.writeFileSync(path.join(folder, 'pictures.json'), JSON.stringify({ paper, margin: MARGIN, pictures }));
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'docx' && rest.length === 2) wordPages(...rest);
else if (command === 'slides' && rest.length >= 2) await slidePages(rest[0], rest.slice(1));
else if (command === 'slide-images' && rest.length >= 2) slideImages(rest[0], rest.slice(1));
else if (command === 'pdf-docx' && rest.length === 4) await pdfWord(...rest);
else fail('Usage: render-document-pages docx <input> <output> | slides <output> <slide>... | slide-images <folder> <slide>... | pdf-docx <input> <output> <folder> <marker>');
process.exit(0);
