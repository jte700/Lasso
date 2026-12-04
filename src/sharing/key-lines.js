// Lines of a text file that look like they hold a key, password or token,
// so a share can warn before the file leaves the Mac. Only a warning: the
// share is never refused, and nothing here is sent anywhere.

import path from 'node:path';
import { detectFileType, isTextualType } from '../history/file-types.js';

/** Bytes and lines read at most, and findings kept, so a huge file stays quick. */
const MOST_BYTES = 4 * 1024 * 1024;
const MOST_LINES = 50_000;
const MOST_LINE_LENGTH = 4000;
const MOST_FINDINGS = 200;
/** A written-out value shorter than this is a word, not a secret. */
const SHORTEST_VALUE = 8;

/** Keys in the formats their services publish, which need no name beside them. */
const PUBLISHED_KEYS = [
  { kind: 'private key', pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/ },
  { kind: 'access key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: 'token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,}|xox[abprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{20,})/ },
  { kind: 'token', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { kind: 'API key', pattern: /\b(?:sk-[A-Za-z0-9_-]{20,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{35}|SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})/ },
];

/** A password inside an address: scheme://user:password@host. */
const ADDRESS_PASSWORD = /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/'"]+:([^\s@/'"]+)@/i;

/** name = value, name: value, name => value, and the quoted or bare value. */
const ASSIGNMENT = /["']?([A-Za-z_][\w.-]*)["']?\s*(?:=>|:=|=|:)\s*(?:"([^"\\\n]*)"|'([^'\\\n]*)'|([^\s,;(){}[\]#'"]+)(\()?)/g;

/** Names that hold a secret, and what to call it. */
const SECRET_NAMES = [
  { kind: 'password', pattern: /pass(?:word|wd|phrase)?(?![a-z])|pwd/i },
  { kind: 'private key', pattern: /private[_-]?key/i },
  { kind: 'token', pattern: /token/i },
  { kind: 'API key', pattern: /api[_-]?key|access[_-]?key|secret[_-]?key|client[_-]?key/i },
  { kind: 'secret', pattern: /secret|credential/i },
];

/** A value of words alone, such as caller_supplied_tokenizer: a setting, not a key. Passwords can be words, so they still count. */
const WORDS_ONLY = /^[A-Za-z]+(?:[_.\-/][A-Za-z]+)*$/;

/** Values that stand in for a secret rather than being one. */
const PLACEHOLDER = /^(?:x+|\*+|\.+|-+|changeme|change[_-]?me|password\d*|passw(?:or)?d|secret|example|sample|dummy|placeholder|redacted|none|null|nil|undefined|true|false|todo|tbd|your[_ -].*|.*(?:example|placeholder).*|<.*>|\$\{.*\}|\{\{.*\}\}|%\(.*\)s|\$[A-Za-z_]\w*)$/i;

/**
 * The lines of `text` that look like they hold a secret, each once and in
 * order: [{ line (1-based), kind }]. A key in a published format counts
 * wherever it is; a value written beside a name such as password, token or
 * api_key counts when it is long enough and is not a placeholder, an
 * environment lookup or a call.
 */
export function keyLines(text) {
  const found = [];
  const lines = String(text ?? '').split(/\r\n?|\n/, MOST_LINES);
  for (const [index, whole] of lines.entries()) {
    const kind = lineKind(whole.slice(0, MOST_LINE_LENGTH));
    if (kind) found.push({ line: index + 1, kind });
    if (found.length >= MOST_FINDINGS) break;
  }
  return found;
}

/** keyLines for a file Lasso reads as text; nothing for any other kind. */
export function keyLinesInFile(filePath, content) {
  if (!content || !readsAsText(filePath)) return [];
  const bytes = Buffer.isBuffer(content) ? content.subarray(0, MOST_BYTES) : Buffer.from(String(content));
  return keyLines(bytes.toString('utf8'));
}

function readsAsText(filePath) {
  const name = path.basename(String(filePath ?? '')).toLowerCase();
  // ".env" has no extension to Node, and ".env.local" ends in its stage.
  if (/^\.env(?:\.|$)/.test(name)) return true;
  const type = detectFileType(name);
  return isTextualType(type) || type === 'xml';
}

function lineKind(line) {
  const published = PUBLISHED_KEYS.find(({ pattern }) => pattern.test(line));
  if (published) return published.kind;
  const address = line.match(ADDRESS_PASSWORD);
  if (address && writtenOut(address[1], { bare: false, shortest: 4 })) return 'password';
  for (const match of line.matchAll(ASSIGNMENT)) {
    const [, name, doubled, single, bare, call] = match;
    const named = SECRET_NAMES.find(({ pattern }) => pattern.test(name));
    if (!named || call) continue;
    const value = doubled ?? single ?? bare;
    if (named.kind !== 'password' && WORDS_ONLY.test(value)) continue;
    if (writtenOut(value, { bare: bare !== undefined })) return named.kind;
  }
  return null;
}

/** Whether a value is a secret written out, rather than a stand-in, a word or a reference. */
function writtenOut(value, { bare, shortest = SHORTEST_VALUE }) {
  if (!value || value.length < shortest || /\s/.test(value)) return false;
  if (PLACEHOLDER.test(value) || value.includes('://')) return false;
  // A bare value must look made up, not like a name or a property path:
  // config.secret, process.env.TOKEN and settings.API_KEY are references.
  if (bare) return /\d/.test(value) && /[A-Za-z]/.test(value) && !/^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)+$/.test(value);
  return true;
}
