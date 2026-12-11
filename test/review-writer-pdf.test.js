// The PDF writer: a noted passage's words are taken off the page and the new
// words set where they stood, in the passage's own font when it can spell
// them, saved as an update after the file's own bytes. Everything else on
// the page stays where it was.

import test from 'node:test';
import assert from 'node:assert/strict';
import { objectsFromFile } from '../src/dependencies/file-objects.js';
import { PdfFile, streamData } from '../src/review/pdf/syntax.js';
import { pdfWriter } from '../src/review/pdf/text-edit.js';
import { ascii85, asciiHex, lzw, runLength } from '../src/review/pdf/filters.js';
import { linesPdf } from './fixtures/pdf-builder.js';

const file = { path: 'site.pdf', fileType: 'pdf', projectFileId: 'file-1' };
const LINES = ['Soil was dry at the east trench.', 'Water stood in the west pit.'];

/** The page's text as Lasso's own PDF reader reads it. */
const pageText = (bytes) => objectsFromFile(file, bytes).map((object) => object.value ?? '').sort((a, b) => b.length - a.length)[0];

const edit = (before, after) => ({ objectId: null, spot: { page: 1, bbox: null }, place: 'Page 1', label: before, before, after });

test('A noted sentence is rewritten in place, and the rest of the page reads as before', () => {
  // Arrange
  const bytes = linesPdf(LINES);

  // Act
  const written = pdfWriter.write(bytes, file, edit(LINES[0], 'Soil was damp at the east trench.'));

  // Assert
  assert.match(pageText(written), /Soil was damp at the east trench\./);
  assert.match(pageText(written), /Water stood in the west pit\./);
  assert.doesNotMatch(pageText(written), /dry/);
  assert.deepEqual(written.subarray(0, bytes.length), bytes, 'the update is added after the file’s own bytes');
});

test('A compressed page with its cross-reference in a stream is rewritten the same way', () => {
  // Arrange
  const bytes = linesPdf(LINES, { compressed: true, xrefStream: true });

  // Act
  const written = pdfWriter.write(bytes, file, edit(LINES[1], 'Water stood in the north pit.'));

  // Assert
  assert.match(pageText(written), /Water stood in the north pit\./);
  assert.match(pageText(written), /Soil was dry at the east trench\./);
});

test('Words longer than the old ones reflow following text on the line at 100% width instead of smushing', () => {
  // Arrange
  const bytes = linesPdf(['Soil was dry. Water stood in the west pit.']);

  // Act
  const written = pdfWriter.write(bytes, file, edit('Soil was dry.', 'Soil was drier.'));

  // Assert
  assert.match(pageText(written), /Soil was drier\./);
  assert.match(pageText(written), /Water stood in the west pit\./);
  const pdf = new PdfFile(written);
  const content = streamData(pdf, pdf.resolve(pdf.pages()[0].page.dict.get('Contents'))).toString('latin1');
  const scales = [...content.matchAll(/ ([\d.]+) Tz /g)].map((match) => Number(match[1]));
  assert.ok(scales.length > 0 && scales.every((scale) => scale === 100), `expected 100% glyph width, got ${scales}`);
});

test('Words that outgrow a wrapped paragraph line flow cleanly onto its continuation line at 100% width', () => {
  // Arrange
  const bytes = linesPdf([
    'A fictional residential renovation. The separate KIT reference IFC is used only to',
    'test model previews.',
    'Room quantities',
  ]);

  // Act
  const written = pdfWriter.write(bytes, file, edit('A fictional residential renovation.', 'A genuinely non-fictional residential renovation.'));

  // Assert
  const text = pageText(written);
  assert.match(text, /A genuinely non-fictional residential renovation\./);
  assert.match(text, /The separate KIT reference IFC is used only to/);
  assert.match(text, /test model previews\./);
  const pdf = new PdfFile(written);
  const content = streamData(pdf, pdf.resolve(pdf.pages()[0].page.dict.get('Contents'))).toString('latin1');
  const scales = [...content.matchAll(/ ([\d.]+) Tz /g)].map((match) => Number(match[1]));
  assert.ok(scales.length > 0 && scales.every((scale) => scale === 100), `expected 100% glyph width, got ${scales}`);
});

test('A change on one line of a passage of several lines redraws only that line, so the others keep their place and font', () => {
  // Arrange
  const bytes = linesPdf(['LIVING 101', '6 x 4 m = 24 m2']);

  // Act
  const written = pdfWriter.write(bytes, file, edit('LIVING 101 6 x 4 m = 24 m2', 'LIVING 101 6 x 5 m = 30 m2'));

  // Assert
  const pdf = new PdfFile(written);
  const content = streamData(pdf, pdf.resolve(pdf.pages()[0].page.dict.get('Contents'))).toString('latin1');
  assert.match(content, /\(LIVING 101\) Tj/, 'the unchanged first line is drawn as it was');
  assert.doesNotMatch(content, /LIVING 101 6 x/, 'the lines are not run together');
  assert.match(pageText(written), /6 x 5 m = 30 m2/);
});

test('Words that need more room than the passage has are refused, to be made in the PDF’s own app', () => {
  // Arrange
  const bytes = linesPdf(['Soil was dry.', 'Water stood in the west pit.']);

  // Act
  const refused = () => pdfWriter.write(bytes, file, edit('Soil was dry.', 'Soil was very much wetter than anyone on the crew expected after the storm.'));

  // Assert
  assert.throws(refused, /more room than the passage has/);
});

test('An encrypted PDF is refused', () => {
  // Arrange
  const bytes = linesPdf(LINES, { encrypted: true });

  // Act
  const refused = () => pdfWriter.write(bytes, file, edit(LINES[0], 'Soil was damp at the east trench.'));

  // Assert
  assert.throws(refused, /encrypted/);
});

test('Words the page does not hold are refused rather than guessed at', () => {
  // Arrange
  const bytes = linesPdf(LINES);

  // Act
  const refused = () => pdfWriter.write(bytes, file, edit('Gravel was found at the south wall.', 'Sand was found.'));

  // Assert
  assert.throws(refused, /couldn’t find/);
});

test('Pages packed as ASCII85, ASCIIHex, LZW or run lengths are read like compressed ones', () => {
  // Arrange
  const text = Buffer.from('BT /F1 12 Tf 72 720 Td (Soil was dry.) Tj ET');
  const lzwText = Buffer.from([0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01]);

  // Act
  const decoded = {
    ascii85: ascii85(Buffer.from(`<~${encode85(text)}~>`)),
    asciiHex: asciiHex(Buffer.from(`${text.toString('hex')}>`)),
    runLength: runLength(Buffer.from([text.length - 1, ...text, 128])),
    lzw: lzw(lzwText),
  };

  // Assert
  assert.equal(decoded.ascii85.toString(), text.toString());
  assert.equal(decoded.asciiHex.toString(), text.toString());
  assert.equal(decoded.runLength.toString(), text.toString());
  assert.equal(decoded.lzw.toString('latin1'), '-----A---B', 'the LZW example from the PDF reference');
});

/** ASCII85 as a PDF writer makes it, for the decoder above. */
function encode85(bytes) {
  let out = '';
  for (let at = 0; at < bytes.length; at += 4) {
    const chunk = Buffer.alloc(4);
    bytes.copy(chunk, 0, at, Math.min(at + 4, bytes.length));
    let value = chunk.readUInt32BE(0);
    const digits = [];
    for (let index = 0; index < 5; index += 1) { digits.unshift(String.fromCharCode((value % 85) + 33)); value = Math.floor(value / 85); }
    out += digits.slice(0, Math.min(4, bytes.length - at) + 1).join('');
  }
  return out;
}
