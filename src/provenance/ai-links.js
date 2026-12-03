// Links an AI cited, found by the mark the AI itself puts in their
// addresses: ChatGPT adds utm_source=chatgpt.com (and, in its first months
// of search, utm_source=openai) to the links in its answers, and the mark
// stays when an answer is copied into a document. A link with it says
// ChatGPT cited that page; it says nothing of who wrote the words around it.

import { decodeXml } from '../dependencies/document-extraction.js';
import { readZip, zipBytes } from '../dependencies/zip-archive.js';

/** The marks an AI writes into the addresses it cites, and the AI that writes each. */
const CITATION_MARKS = [
  { pattern: /[?&#]utm_source=chatgpt\.com(?:[&#]|$)/i, agent: 'ChatGPT', evidence: 'utm_source=chatgpt.com' },
  { pattern: /[?&#]utm_source=openai(?:[&#]|$)/i, agent: 'ChatGPT', evidence: 'utm_source=openai' },
];
const LONGEST_PART = 32 * 1024 * 1024;
/** The most links one file's answer names. */
const MOST_LINKS = 200;
const MARKDOWN_LINK = /\[([^\]\n]{1,500})\]\((https?:\/\/[^\s)]{1,2000})\)/g;
const BARE_LINK = /https?:\/\/[^\s<>"')\]]{1,2000}/g;

/** The AI whose mark an address carries, as { agent, evidence }, or null. */
export function citedBy(address) {
  const found = CITATION_MARKS.find((mark) => mark.pattern.test(String(address ?? '')));
  return found ? { agent: found.agent, evidence: found.evidence } : null;
}

function hostOf(address) {
  try { return new URL(address).hostname; } catch { return null; }
}

const trace = (s, e, address, cited) => ({ s, e, agent: cited.agent, evidence: cited.evidence, host: hostOf(address), address });

/** Links an AI cited in plain or Markdown text, as [{ s, e, agent, evidence, host, address }]. */
export function textLinks(text) {
  const found = [];
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const cited = citedBy(match[2]);
    if (cited) found.push(trace(match.index, match.index + match[0].length, match[2], cited));
  }
  for (const match of text.matchAll(BARE_LINK)) {
    const cited = citedBy(match[0]);
    const inside = found.some((link) => match.index >= link.s && match.index < link.e);
    if (cited && !inside) found.push(trace(match.index, match.index + match[0].length, match[0], cited));
  }
  return found.sort((a, b) => a.s - b.s).slice(0, MOST_LINKS);
}

const part = (entries, name) => {
  const entry = entries.get(name);
  return entry ? zipBytes(entry, LONGEST_PART)?.toString('utf8') ?? null : null;
};

/** The words of some of a paragraph's XML, as Lasso's readable text writes them. */
const wordsOf = (xml) => decodeXml([...xml.replace(/<w:tab\b[^>]*\/>/gi, '<w:t>\t</w:t>').replace(/<w:br\b[^>]*\/>/gi, '<w:t> </w:t>')
  .matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi)].map((match) => match[1]).join(''));
const evened = (text) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\s+/g, ' ');

/** The external links of a Word document's main part, by relationship id. */
function linkTargets(entries) {
  const targets = new Map();
  const rels = part(entries, 'word/_rels/document.xml.rels') ?? '';
  for (const match of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = match[0].match(/\bId="([^"]*)"/)?.[1];
    const type = match[0].match(/\bType="([^"]*)"/)?.[1] ?? '';
    const target = match[0].match(/\bTarget="([^"]*)"/)?.[1];
    if (id && target && /\/hyperlink$/.test(type)) targets.set(id, decodeXml(target));
  }
  return targets;
}

/**
 * Links an AI cited in a Word document, placed in its readable `text` (a
 * paragraph a line): each link's words found in its paragraph's line, at
 * the place the words before it in the paragraph say.
 */
export function wordLinks(buffer, text) {
  let entries;
  try { entries = readZip(buffer); } catch { return []; }
  const xml = entries ? part(entries, 'word/document.xml') : null;
  if (!xml || text == null) return [];
  const targets = linkTargets(entries);
  if (![...targets.values()].some((target) => citedBy(target))) return [];
  const lines = new Map();
  let at = 0;
  for (const line of text.split('\n')) {
    if (!lines.has(line)) lines.set(line, at);
    at += line.length + 1;
  }
  const found = [];
  for (const paragraph of xml.split(/<\/w:p>/i)) {
    const lineStart = lines.get(evened(wordsOf(paragraph)).trim());
    if (lineStart === undefined) continue;
    const line = evened(wordsOf(paragraph)).trim();
    for (const match of paragraph.matchAll(/<w:hyperlink\b([^>]*)>([\s\S]*?)<\/w:hyperlink>/gi)) {
      const address = targets.get(match[1].match(/\br:id="([^"]*)"/)?.[1]);
      const cited = address ? citedBy(address) : null;
      const words = evened(wordsOf(match[2])).trim();
      if (!cited || !words) continue;
      const before = evened(wordsOf(paragraph.slice(0, match.index))).trimStart().length;
      const offset = nearest(line, words, before);
      if (offset !== -1) found.push(trace(lineStart + offset, lineStart + offset + words.length, address, cited));
    }
  }
  return found.sort((a, b) => a.s - b.s).slice(0, MOST_LINKS);
}

/** Where `words` sit in `line` closest to `estimate`, or -1. */
function nearest(line, words, estimate) {
  let best = -1;
  for (let index = line.indexOf(words); index !== -1; index = line.indexOf(words, index + 1)) {
    if (best === -1 || Math.abs(index - estimate) < Math.abs(best - estimate)) best = index;
  }
  return best;
}
