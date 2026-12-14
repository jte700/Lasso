// Word documents as Word writes them, and Macs with Lasso following a folder
// of them, for the tests of the record a document carries.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../../src/server.js';
import { readZip, writeZip, zipBytes } from '../../src/dependencies/zip-archive.js';

const TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
  + '</Types>';
const PACKAGE_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
  + '</Relationships>';
const DOCUMENT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
  + '</Relationships>';
const CORE = 'docProps/core.xml';

export const body = (paragraphs) => '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
  + `${paragraphs.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;

/** The document properties Word writes, naming who saved last. */
export const coreXml = (savedBy) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
  + 'xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Adel</dc:creator>'
  + `<cp:lastModifiedBy>${savedBy}</cp:lastModifiedBy></cp:coreProperties>`;

/** A Word document as Word writes one, a paragraph per entry; `savedBy` is the name Word saved it under. */
export function docx(paragraphs, { savedBy = null } = {}) {
  return writeZip([
    { name: '[Content_Types].xml', content: Buffer.from(TYPES) },
    { name: '_rels/.rels', content: Buffer.from(PACKAGE_RELS) },
    { name: 'word/document.xml', content: Buffer.from(body(paragraphs)) },
    { name: 'word/_rels/document.xml.rels', content: Buffer.from(DOCUMENT_RELS) },
    { name: 'word/styles.xml', content: Buffer.from('<w:styles/>') },
    ...(savedBy ? [{ name: CORE, content: Buffer.from(coreXml(savedBy)) }] : []),
  ]);
}

/** The document saved again by Word with new words: every other part, the record among them, kept. */
export function savedInWord(buffer, paragraphs, { savedBy = null } = {}) {
  const entries = readZip(buffer);
  const written = [...entries.values()].map((entry) => {
    if (entry.name === 'word/document.xml') return { name: entry.name, content: Buffer.from(body(paragraphs)) };
    if (entry.name === CORE && savedBy) return { name: CORE, content: Buffer.from(coreXml(savedBy)) };
    return entry;
  });
  if (savedBy && !entries.has(CORE)) written.push({ name: CORE, content: Buffer.from(coreXml(savedBy)) });
  return writeZip(written);
}

const escapeXml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * A Word document whose paragraphs hold links, as Word writes a link pasted
 * from a web page: each paragraph is a list of plain words and
 * { text, link } pieces, each link a hyperlink related to its address.
 */
export function linkedDocx(paragraphs, { savedBy = null } = {}) {
  const links = [];
  const run = (text) => `<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
  const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>'
    + paragraphs.map((pieces) => `<w:p>${pieces.map((piece) => {
      if (typeof piece === 'string') return run(piece);
      links.push(piece.link);
      return `<w:hyperlink r:id="rIdLink${links.length}" w:history="1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr>`
        + `<w:t>${escapeXml(piece.text)}</w:t></w:r></w:hyperlink>`;
    }).join('')}</w:p>`).join('') + '</w:body></w:document>';
  const rels = DOCUMENT_RELS.replace('</Relationships>', `${links.map((link, index) => `<Relationship Id="rIdLink${index + 1}" `
    + `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(link)}" TargetMode="External"/>`).join('')}</Relationships>`);
  return writeZip([
    { name: '[Content_Types].xml', content: Buffer.from(TYPES) },
    { name: '_rels/.rels', content: Buffer.from(PACKAGE_RELS) },
    { name: 'word/document.xml', content: Buffer.from(xml) },
    { name: 'word/_rels/document.xml.rels', content: Buffer.from(rels) },
    { name: 'word/styles.xml', content: Buffer.from('<w:styles/>') },
    ...(savedBy ? [{ name: CORE, content: Buffer.from(coreXml(savedBy)) }] : []),
  ]);
}

export const part = (buffer, name) => zipBytes(readZip(buffer).get(name), 1 << 24).toString('utf8');

/** One person's Mac with Lasso following a Documents folder. */
export function mac(t, name, files = {}, { carry = true } = {}) {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-ai-record-')));
  const root = path.join(sandbox, 'Documents');
  fs.mkdirSync(root);
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(root, file), content);
  const application = createApplication({ dataDir: path.join(sandbox, 'library'), watchProjects: false, port: 0, aiRecordSettleMs: 0 });
  t.after(async () => {
    await application.close();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });
  application.authorship.identity.update({ name, ...(carry ? { carry: true } : {}) });
  const self = { id: 'human:self', displayName: name, actorType: 'HUMAN_SELF' };
  const project = application.timeline.importProject(root, self, { watch: false }).project;
  const file = (relative) => path.join(root, relative);
  /** A save Lasso hears of, as its folder watcher does. */
  const save = async () => {
    application.timeline.capture(project.id, self);
    await application.authorship.settled();
  };
  const stamp = async () => {
    await application.authorship.stampPending();
    await application.authorship.settled();
  };
  /** The document saved in Word on this Mac: Word's owner file is beside it while it writes, and gone once it closes. */
  const editInWord = async (relative, content) => {
    const owner = path.join(root, path.dirname(relative), `~$${path.basename(relative).slice(2)}`);
    fs.writeFileSync(owner, name);
    fs.writeFileSync(file(relative), content);
    application.timeline.savedHere.note(project.id, root, relative);
    fs.rmSync(owner);
    await save();
  };
  const elsewhere = (relative, content) => {
    const target = path.join(sandbox, 'Downloads', relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return target;
  };
  return { application, project, root, sandbox, file, save, stamp, editInWord, elsewhere, self };
}
