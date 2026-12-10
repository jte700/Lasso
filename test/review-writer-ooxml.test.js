import assert from 'node:assert/strict';
import test from 'node:test';

import { extractDocxFullText } from '../src/dependencies/document-extraction.js';
import { readPresentation } from '../src/dependencies/presentation-extraction.js';
import { readZip, writeZip, zipBytes } from '../src/dependencies/zip-archive.js';
import { rewriteRow, writeDocx, writePptx } from '../src/review/ooxml-edit.js';
import { checkWritten } from '../src/review/read-back.js';
import { bulletDeck } from './fixtures/presentations.js';
import { docx } from './fixtures/word-documents.js';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const WORD_FILE = { projectFileId: 'f', path: 'report.docx', fileType: 'document', contentHash: 'h' };
const DECK_FILE = { projectFileId: 'f', path: 'budget.pptx', fileType: 'presentation', contentHash: 'h' };

/** A Word document whose paragraphs are given as XML, each a list of runs. */
function wordWith(paragraphs) {
  const xml = `<w:document ${W}><w:body>${paragraphs.map((runs) => `<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr>${runs.join('')}</w:p>`).join('')}</w:body></w:document>`;
  const zip = readZip(docx(['placeholder']));
  return writeZip([...zip.values()].map((entry) => (entry.name === 'word/document.xml' ? { name: entry.name, content: Buffer.from(xml) } : entry)));
}
const part = (bytes, name) => zipBytes(readZip(bytes).get(name), 1 << 24).toString('utf8');

test('A Word passage split across runs is rewritten in the run it began in, and only it reads differently', () => {
  // Arrange
  const bytes = wordWith([
    ['<w:r><w:t>Site report for the east trench.</w:t></w:r>'],
    ['<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Soil was </w:t></w:r>', '<w:r><w:t>dry at the east</w:t></w:r>',
      '<w:r><w:t xml:space="preserve"> trench on Monday. Water stood in the pit.</w:t></w:r>'],
  ]);
  const edit = { before: 'Soil was dry at the east trench on Monday.', after: 'Soil was wet at the west trench on Monday.', spot: { paragraph: 2 } };

  // Act
  const written = writeDocx(bytes, WORD_FILE, edit);

  // Assert
  assert.equal(extractDocxFullText(written), 'Site report for the east trench.\n\nSoil was wet at the west trench on Monday. Water stood in the pit.');
  assert.match(part(written, 'word/document.xml'), /<w:b\/><\/w:rPr><w:t xml:space="preserve">Soil was wet at the west trench on Monday\.<\/w:t>/);
  assert.match(part(written, 'word/document.xml'), /<w:t xml:space="preserve"> Water stood in the pit\.<\/w:t>/, 'the rest of the last run is kept with its formatting');
  assert.doesNotThrow(() => checkWritten(WORD_FILE, bytes, written, edit));
  assert.equal(part(written, 'word/styles.xml'), part(bytes, 'word/styles.xml'), 'other parts are copied as they were');
});

test('Words with XML characters are written escaped and read back as typed', () => {
  // Arrange
  const bytes = wordWith([['<w:r><w:t>Cost &amp; time were fine.</w:t></w:r>']]);
  const edit = { before: 'Cost & time were fine.', after: 'Cost & time were < 5% over.' };

  // Act
  const written = writeDocx(bytes, WORD_FILE, edit);

  // Assert
  assert.equal(extractDocxFullText(written), 'Cost & time were < 5% over.');
  assert.match(part(written, 'word/document.xml'), /Cost &amp; time were &lt; 5% over\./);
});

test('A Word change is refused when its words are not in the document', () => {
  // Arrange
  const bytes = docx(['Soil was dry.']);

  // Act and Assert
  assert.throws(() => writeDocx(bytes, WORD_FILE, { before: 'Water stood in the pit.', after: 'Water drained.' }), /couldn’t find these words/);
});

test('A slide line is rewritten on its slide, and the deck reads back with only it changed', () => {
  // Arrange
  const bytes = bulletDeck([{ title: 'Budget', lines: ['Spend was 1,200 in March.', 'Hiring paused'] }, { title: 'Plan', lines: ['Spend was 1,200 in March.'] }]);
  const edit = { before: 'Spend was 1,200 in March.', after: 'Spend was 1,450 in March.', spot: { slide: 2 } };

  // Act
  const written = writePptx(bytes, DECK_FILE, edit);

  // Assert
  const slides = readPresentation(written).slides.map((slide) => slide.blocks?.map((block) => block.text).join('\n') ?? JSON.stringify(slide));
  assert.match(slides[1], /1,450/, 'the noted slide changed');
  assert.match(slides[0], /1,200/, 'the same words on another slide are left');
  assert.equal(part(written, 'ppt/slides/slide1.xml'), part(bytes, 'ppt/slides/slide1.xml'));
  assert.doesNotThrow(() => checkWritten(DECK_FILE, bytes, written, edit));
});

test('A deck change is refused when its words are on no slide', () => {
  // Arrange
  const bytes = bulletDeck([{ title: 'Budget', lines: ['Hiring paused'] }]);

  // Act and Assert
  assert.throws(() => writePptx(bytes, DECK_FILE, { before: 'Spend was high.', after: 'Spend was low.' }), /couldn’t find these words/);
});

test('A slide table row changes only the cells whose words differ', () => {
  // Arrange
  const cell = (text) => `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>${text}</a:t></a:r></a:p></a:txBody></a:tc>`;
  const row = (cells) => `<a:tr h="370840">${cells.map(cell).join('')}</a:tr>`;
  const slide = `<p:sld xmlns:a="a" xmlns:p="p"><a:tbl>${row(['Metric', 'Target', 'Actual'])}${row(['Latency', '250 ms', '212 ms'])}${row(['Uptime', '212 ms', '99%'])}</a:tbl></p:sld>`;

  // Act
  const written = rewriteRow(slide, 'Latency · 250 ms · 212 ms', 'Latency · 250 ms · 199 ms');

  // Assert
  assert.equal(written, slide.replace(row(['Latency', '250 ms', '212 ms']), row(['Latency', '250 ms', '199 ms'])));
});
