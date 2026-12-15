// The ways a PDF packs a stream that the PDF writer reads besides Flate:
// ASCII85 and ASCIIHex text encodings, LZW (older PDFs), and run lengths.

export const MAX_PDF_STREAM_BYTES = 32 * 1024 * 1024;

function checkLimit(length, maxBytes) {
  if (length > maxBytes) throw new Error('PDF stream exceeds maximum decoded size.');
}

/** ASCII85: five characters for four bytes, `z` for four zeros, ending at `~>`. */
export function ascii85(data, maxBytes = MAX_PDF_STREAM_BYTES) {
  let text = data.toString('latin1').replace(/\s/g, '');
  if (text.startsWith('<~')) text = text.slice(2);
  const end = text.indexOf('~>');
  if (end >= 0) text = text.slice(0, end);
  const out = [];
  let group = [];
  const flush = (count) => {
    while (group.length < 5) group.push(84);
    const value = group.reduce((sum, digit) => sum * 85 + digit, 0);
    const bytes = [Math.floor(value / 16777216) % 256, Math.floor(value / 65536) % 256, Math.floor(value / 256) % 256, value % 256];
    out.push(...bytes.slice(0, count));
    checkLimit(out.length, maxBytes);
    group = [];
  };
  for (const character of text) {
    if (character === 'z' && !group.length) { out.push(0, 0, 0, 0); checkLimit(out.length, maxBytes); continue; }
    group.push(character.charCodeAt(0) - 33);
    if (group.length === 5) flush(4);
  }
  if (group.length) flush(group.length - 1);
  return Buffer.from(out);
}

/** ASCIIHex: two hex digits a byte, ending at `>`. */
export function asciiHex(data, maxBytes = MAX_PDF_STREAM_BYTES) {
  const text = data.toString('latin1').split('>')[0].replace(/[^0-9a-f]/gi, '');
  checkLimit(Math.ceil(text.length / 2), maxBytes);
  return Buffer.from(text.length % 2 ? `${text}0` : text, 'hex');
}

/** LZW as PDFs write it: codes from 9 to 12 bits, 256 clears, 257 ends, widths growing one code early unless told not to. */
export function lzw(data, earlyChange = 1, maxBytes = MAX_PDF_STREAM_BYTES) {
  const out = [];
  let table = [];
  const reset = () => { table = Array.from({ length: 258 }, (_, index) => (index < 256 ? [index] : null)); };
  reset();
  let width = 9;
  let previous = null;
  let bits = 0;
  let buffer = 0;
  for (const byte of data) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= width) {
      const code = (buffer >> (bits - width)) & ((1 << width) - 1);
      bits -= width;
      buffer &= (1 << bits) - 1;
      if (code === 256) { reset(); width = 9; previous = null; continue; }
      if (code === 257) return Buffer.from(out);
      const entry = table[code] ?? (previous && code === table.length ? [...previous, previous[0]] : null);
      if (!entry) return Buffer.from(out);
      checkLimit(out.length + entry.length, maxBytes);
      for (let i = 0; i < entry.length; i += 1) out.push(entry[i]);
      if (previous && table.length < 4096) table.push([...previous, entry[0]]);
      previous = entry;
      if (table.length + earlyChange >= 1 << width && width < 12) width += 1;
    }
  }
  return Buffer.from(out);
}

/** RunLength: a length byte, then that many bytes plus one, or one byte repeated 257 less it; 128 ends. */
export function runLength(data, maxBytes = MAX_PDF_STREAM_BYTES) {
  const out = [];
  for (let at = 0; at < data.length;) {
    const length = data[at++];
    if (length === 128) break;
    if (length < 128) {
      const slice = data.subarray(at, at + length + 1);
      checkLimit(out.length + slice.length, maxBytes);
      for (let i = 0; i < slice.length; i += 1) out.push(slice[i]);
      at += length + 1;
    } else {
      const count = 257 - length;
      checkLimit(out.length + count, maxBytes);
      const fill = data[at];
      for (let i = 0; i < count; i += 1) out.push(fill);
      at += 1;
    }
  }
  return Buffer.from(out);
}
