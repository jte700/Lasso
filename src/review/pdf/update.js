// An incremental update: new versions of objects added after a PDF's own
// bytes, with a cross-reference section that points back to the one before.
// The file's earlier bytes are never touched, as PDF signatures and other
// readers expect. The new section is a stream when the file's was one.

import zlib from 'node:zlib';
import { serialize } from './syntax.js';

/**
 * `pdf.bytes` with `objects` ({ number, value } or { number, dict, data } for a
 * stream) added as an update.
 */
export function appendUpdate(pdf, objects) {
  const parts = [pdf.bytes, Buffer.from(pdf.bytes[pdf.bytes.length - 1] === 10 ? '' : '\n')];
  let length = parts.reduce((sum, part) => sum + part.length, 0);
  const offsets = new Map();
  for (const object of objects) {
    offsets.set(object.number, length);
    const body = object.data
      ? Buffer.concat([Buffer.from(`${object.number} 0 obj\n${serialize({ dict: new Map([...object.dict, ['Length', object.data.length]]) })}\nstream\n`),
        object.data, Buffer.from('\nendstream\nendobj\n')])
      : Buffer.from(`${object.number} 0 obj\n${serialize(object.value)}\nendobj\n`);
    parts.push(body);
    length += body.length;
  }
  const kept = ['Root', 'Info', 'ID'].filter((key) => pdf.trailer.has(key)).map((key) => [key, pdf.trailer.get(key)]);
  if (pdf.xrefIsStream) {
    const number = Math.max(pdf.size, ...objects.map((object) => object.number + 1));
    offsets.set(number, length);
    const numbers = [...offsets.keys()].sort((a, b) => a - b);
    const rows = numbers.map((key) => {
      const row = Buffer.alloc(6);
      row[0] = 1;
      row.writeUInt32BE(offsets.get(key), 1);
      return row.subarray(0, 6);
    });
    const data = zlib.deflateSync(Buffer.concat(rows.map((row) => Buffer.concat([row.subarray(0, 5), Buffer.from([0])]))));
    const dict = new Map([['Type', { name: 'XRef' }], ['Size', number + 1], ['W', [1, 4, 1]],
      ['Index', numbers.flatMap((key) => [key, 1])], ['Prev', pdf.startxref], ['Filter', { name: 'FlateDecode' }], ...kept,
      ['Length', data.length]]);
    parts.push(Buffer.from(`${number} 0 obj\n${serialize({ dict })}\nstream\n`), data,
      Buffer.from(`\nendstream\nendobj\nstartxref\n${length}\n%%EOF\n`));
    return Buffer.concat(parts);
  }
  const numbers = [...offsets.keys()].sort((a, b) => a - b);
  let xref = 'xref\n';
  for (const number of numbers) xref += `${number} 1\n${String(offsets.get(number)).padStart(10, '0')} 00000 n \n`;
  const size = Math.max(pdf.size, ...numbers.map((number) => number + 1));
  const trailer = new Map([['Size', size], ...kept, ['Prev', pdf.startxref]]);
  parts.push(Buffer.from(`${xref}trailer\n${serialize({ dict: trailer })}\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}
