// Reading a PDF's objects for the review's PDF writer: the syntax (numbers,
// names, strings, arrays, dictionaries, references, streams), the
// cross-reference as a table or a stream, objects packed in object streams,
// and Flate-compressed stream data. Values are plain JavaScript:
// { ref: [n, g] }, { name }, { string: Buffer, hex }, arrays, { dict: Map },
// and streams as { dict, data }.

import zlib from 'node:zlib';
import { HttpError } from '../../history/errors.js';
import { ascii85, asciiHex, lzw, runLength } from './filters.js';

const WHITE = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITERS = new Set('()<>[]{}/%'.split('').map((character) => character.charCodeAt(0)));
const isRegular = (byte) => !WHITE.has(byte) && !DELIMITERS.has(byte);
const ESCAPES = { n: 10, r: 13, t: 9, b: 8, f: 12 };

export const unreadable = (why = 'Lasso couldn’t read this PDF’s structure.') => new HttpError(422, why);

/** Reads PDF syntax from `bytes` starting at `at`. */
export class Lexer {
  constructor(bytes, at = 0) {
    this.bytes = bytes;
    this.at = at;
  }

  skip() {
    const { bytes } = this;
    while (this.at < bytes.length) {
      if (WHITE.has(bytes[this.at])) this.at += 1;
      else if (bytes[this.at] === 37) while (this.at < bytes.length && bytes[this.at] !== 10 && bytes[this.at] !== 13) this.at += 1;
      else break;
    }
  }

  word() {
    const start = this.at;
    while (this.at < this.bytes.length && isRegular(this.bytes[this.at])) this.at += 1;
    return this.bytes.toString('latin1', start, this.at);
  }

  literal() {
    const out = [];
    let depth = 1;
    this.at += 1;
    while (this.at < this.bytes.length) {
      const byte = this.bytes[this.at++];
      if (byte === 92) {
        const next = this.bytes[this.at++];
        const character = String.fromCharCode(next);
        if (ESCAPES[character] !== undefined) out.push(ESCAPES[character]);
        else if (next >= 48 && next <= 55) {
          let code = next - 48;
          for (let count = 0; count < 2 && this.bytes[this.at] >= 48 && this.bytes[this.at] <= 55; count += 1) code = code * 8 + this.bytes[this.at++] - 48;
          out.push(code & 0xff);
        } else if (next === 13) { if (this.bytes[this.at] === 10) this.at += 1; } else if (next !== 10) out.push(next);
        continue;
      }
      if (byte === 40) depth += 1;
      if (byte === 41 && (depth -= 1) === 0) break;
      out.push(byte);
    }
    return { string: Buffer.from(out), hex: false };
  }

  hex() {
    const end = this.bytes.indexOf(62, this.at);
    const digits = this.bytes.toString('latin1', this.at + 1, end).replace(/[^0-9a-f]/gi, '');
    this.at = end + 1;
    return { string: Buffer.from(digits.length % 2 ? `${digits}0` : digits, 'hex'), hex: true };
  }

  /** The next value, or an operator as { op } (in content streams and after `obj`). */
  value(depth = 0) {
    if (depth > 64) throw unreadable('PDF structure is nested too deeply.');
    this.skip();
    const byte = this.bytes[this.at];
    if (byte === undefined) return null;
    if (byte === 47) { this.at += 1; return { name: this.word() }; }
    if (byte === 40) return this.literal();
    if (byte === 60 && this.bytes[this.at + 1] === 60) {
      this.at += 2;
      const dict = new Map();
      for (;;) {
        this.skip();
        if (this.bytes[this.at] === undefined) throw unreadable();
        if (this.bytes[this.at] === 62) { this.at += 2; break; }
        const key = this.value(depth + 1);
        if (!key?.name && key?.name !== '') throw unreadable();
        dict.set(key.name, this.value(depth + 1));
      }
      return { dict };
    }
    if (byte === 60) return this.hex();
    if (byte === 91) {
      this.at += 1;
      const list = [];
      for (;;) {
        this.skip();
        if (this.bytes[this.at] === undefined) throw unreadable();
        if (this.bytes[this.at] === 93) { this.at += 1; return list; }
        const item = this.value(depth + 1);
        if (item === null) throw unreadable();
        list.push(item);
      }
    }
    if (byte === 93 || byte === 62 || byte === 41 || byte === 123 || byte === 125) { this.at += 1; return { op: String.fromCharCode(byte) }; }
    const word = this.word();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      // n g R is a reference.
      const save = this.at;
      if (/^\d+$/.test(word)) {
        this.skip();
        const generation = this.word();
        this.skip();
        if (/^\d+$/.test(generation) && this.bytes[this.at] === 82 && !isRegular(this.bytes[this.at + 1] ?? 32)) {
          this.at += 1;
          return { ref: [Number(word), Number(generation)] };
        }
        this.at = save;
      }
      return Number(word);
    }
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    if (!word) throw unreadable();
    return { op: word };
  }
}

/** A stream's data with its filters undone: Flate, LZW, ASCII85, ASCIIHex and RunLength; image encodings refuse. */
export function streamData(pdf, stream) {
  const filter = pdf.resolve(stream.dict.get('Filter'));
  const filters = (Array.isArray(filter) ? filter : filter ? [filter] : []).map((item) => pdf.resolve(item)?.name);
  if (filters.length > 4) throw unreadable('PDF stream chains too many filters.');
  const MAX_STREAM = 32 * 1024 * 1024;
  const parmsOf = (index) => {
    const parms = pdf.resolve(stream.dict.get('DecodeParms'));
    const one = Array.isArray(parms) ? pdf.resolve(parms[index]) : parms;
    return one?.dict ?? new Map();
  };
  let data = stream.data;
  filters.forEach((name, index) => {
    const parms = parmsOf(index);
    if (name === 'FlateDecode' || name === 'Fl') data = zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_STREAM });
    else if (name === 'LZWDecode' || name === 'LZW') data = lzw(data, pdf.resolve(parms.get('EarlyChange')) ?? 1, MAX_STREAM);
    else if (name === 'ASCII85Decode' || name === 'A85') data = ascii85(data, MAX_STREAM);
    else if (name === 'ASCIIHexDecode' || name === 'AHx') data = asciiHex(data, MAX_STREAM);
    else if (name === 'RunLengthDecode' || name === 'RL') data = runLength(data, MAX_STREAM);
    else throw unreadable(`Lasso doesn\u2019t write PDFs whose pages are packed with ${name}.`);
    if (data.length > MAX_STREAM) throw unreadable('PDF stream exceeds maximum decoded size.');
    const predictor = pdf.resolve(parms.get('Predictor'));
    if (predictor && predictor >= 10) data = unpredict(data, pdf.resolve(parms.get('Columns')) ?? 1);
  });
  return data;
}

/** PNG "Up" prediction, as cross-reference streams use it. */
function unpredict(data, columns) {
  const width = columns + 1;
  const rows = [];
  let previous = Buffer.alloc(columns);
  for (let at = 0; at + width <= data.length; at += width) {
    const type = data[at];
    const row = Buffer.from(data.subarray(at + 1, at + width));
    for (let index = 0; index < columns; index += 1) {
      const left = index ? row[index - 1] : 0;
      if (type === 2) row[index] = (row[index] + previous[index]) & 0xff;
      else if (type === 1) row[index] = (row[index] + left) & 0xff;
      else if (type !== 0) throw unreadable();
    }
    rows.push(row);
    previous = row;
  }
  return Buffer.concat(rows);
}

/** A PDF's objects, read through its cross-reference. */
export class PdfFile {
  constructor(bytes) {
    this.bytes = bytes;
    this.offsets = new Map();
    this.packed = new Map();
    this.cache = new Map();
    const start = bytes.lastIndexOf('startxref');
    if (start < 0) throw unreadable();
    this.startxref = Number(/startxref\s+(\d+)/.exec(bytes.toString('latin1', start, start + 40))?.[1]);
    this.trailer = null;
    this.xrefIsStream = false;
    const seen = new Set();
    for (let at = this.startxref; Number.isFinite(at) && !seen.has(at);) {
      seen.add(at);
      const trailer = this.readSection(at);
      this.trailer ??= trailer;
      at = this.resolve(trailer.get('Prev'));
    }
    if (!this.trailer) throw unreadable();
  }

  /** One cross-reference section; entries already known from a later section win. */
  readSection(at) {
    const lexer = new Lexer(this.bytes, at);
    lexer.skip();
    if (this.bytes.toString('latin1', lexer.at, lexer.at + 4) === 'xref') {
      lexer.at += 4;
      let seenEntries = 0;
      for (;;) {
        lexer.skip();
        const first = lexer.value();
        if (first?.op === 'trailer') return lexer.value().dict;
        const count = lexer.value();
        if (!Number.isInteger(first) || !Number.isInteger(count) || count < 0 || seenEntries + count > 1_000_000) {
          throw unreadable('PDF cross-reference table is invalid or too large.');
        }
        seenEntries += count;
        for (let index = 0; index < count; index += 1) {
          lexer.skip();
          const [offset, generation, kind] = this.bytes.toString('latin1', lexer.at, lexer.at + 18).trim().split(/\s+/);
          lexer.at += 18;
          if (kind === 'n' && !this.offsets.has(first + index) && !this.packed.has(first + index)) this.offsets.set(first + index, Number(offset));
          void generation;
        }
      }
    }
    if (at === this.startxref) this.xrefIsStream = true;
    const stream = this.objectAt(at);
    const widths = stream.dict.get('W').map(Number);
    const size = stream.dict.get('Size');
    const index = stream.dict.get('Index') ?? [0, size];
    const data = streamData(this, stream);
    const width = widths.reduce((sum, value) => sum + value, 0);
    const field = (row, which) => {
      let value = 0;
      const from = widths.slice(0, which).reduce((sum, item) => sum + item, 0);
      for (let byte = 0; byte < widths[which]; byte += 1) value = value * 256 + data[row * width + from + byte];
      return value;
    };
    let row = 0;
    for (let pair = 0; pair < index.length; pair += 2) {
      for (let number = index[pair]; number < index[pair] + index[pair + 1]; number += 1, row += 1) {
        if (this.offsets.has(number) || this.packed.has(number)) continue;
        const type = widths[0] ? field(row, 0) : 1;
        if (type === 1) this.offsets.set(number, field(row, 1));
        if (type === 2) this.packed.set(number, { stream: field(row, 1), index: field(row, 2) });
      }
    }
    return stream.dict;
  }

  /** The object written at a byte offset: `n g obj value [stream] endobj`. */
  objectAt(offset) {
    const lexer = new Lexer(this.bytes, offset);
    lexer.value(); lexer.value();
    if (lexer.value()?.op !== 'obj') throw unreadable();
    const value = lexer.value();
    lexer.skip();
    if (value?.dict && this.bytes.toString('latin1', lexer.at, lexer.at + 6) === 'stream') {
      let start = lexer.at + 6;
      if (this.bytes[start] === 13) start += 1;
      if (this.bytes[start] === 10) start += 1;
      const declared = this.resolve(value.dict.get('Length'));
      const end = Number.isInteger(declared) && this.bytes.toString('latin1', start + declared, start + declared + 20).includes('endstream')
        ? start + declared : this.bytes.indexOf('endstream', start);
      let trimmed = end;
      while (trimmed > start && (this.bytes[trimmed - 1] === 10 || this.bytes[trimmed - 1] === 13) && end !== start + declared) trimmed -= 1;
      return { dict: value.dict, data: this.bytes.subarray(start, trimmed) };
    }
    return value;
  }

  /** Object `number`, from its offset or its object stream. */
  object(number) {
    if (this.cache.has(number)) return this.cache.get(number);
    let value = null;
    if (this.offsets.has(number)) value = this.objectAt(this.offsets.get(number));
    else if (this.packed.has(number)) {
      const { stream } = this.packed.get(number);
      const holder = this.object(stream);
      const data = streamData(this, holder);
      const count = this.resolve(holder.dict.get('N'));
      const first = this.resolve(holder.dict.get('First'));
      const header = new Lexer(data);
      for (let item = 0; item < count; item += 1) {
        const packedNumber = header.value();
        const offset = header.value();
        if (packedNumber === number) value = new Lexer(data, first + offset).value();
      }
    }
    this.cache.set(number, value);
    return value;
  }

  resolve(value) {
    let current = value;
    for (let depth = 0; current?.ref && depth < 32; depth += 1) current = this.object(current.ref[0]);
    return current;
  }

  /** The highest object number in use, so new objects follow it. */
  get size() {
    return Math.max(this.resolve(this.trailer.get('Size')) ?? 0, ...[...this.offsets.keys(), ...this.packed.keys()].map((key) => key + 1));
  }

  /** The page objects in order, each { number, page, resources } with inherited resources resolved. */
  pages() {
    const out = [];
    const walk = (reference, inherited, depth) => {
      if (depth > 64) throw unreadable();
      const node = this.resolve(reference);
      if (!node?.dict) return;
      const resources = node.dict.has('Resources') ? this.resolve(node.dict.get('Resources')) : inherited;
      const type = this.resolve(node.dict.get('Type'))?.name;
      if (type === 'Pages' || node.dict.has('Kids')) {
        for (const kid of this.resolve(node.dict.get('Kids')) ?? []) walk(kid, resources, depth + 1);
      } else out.push({ number: reference.ref?.[0], page: node, resources });
    };
    const root = this.resolve(this.trailer.get('Root'));
    walk(root.dict.get('Pages'), null, 0);
    return out;
  }
}

/** A value written back as PDF syntax. */
export function serialize(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(5)));
  if (Array.isArray(value)) return `[${value.map(serialize).join(' ')}]`;
  if (value.ref) return `${value.ref[0]} ${value.ref[1]} R`;
  if (value.name !== undefined) return `/${value.name}`;
  if (value.string) return `<${value.string.toString('hex')}>`;
  if (value.dict) return `<<${[...value.dict].map(([key, item]) => `/${key} ${serialize(item)}`).join(' ')}>>`;
  if (value.op) return value.op;
  throw unreadable();
}
