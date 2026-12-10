// Small PDFs built the ways real ones are saved, for the PDF writer's tests:
// a page of lines in one font, its content stream compressed or not, its
// cross-reference a table or a compressed stream, and encrypted or not.

import zlib from 'node:zlib';

const escape = (text) => text.replace(/[\\()]/g, (character) => `\\${character}`);

/**
 * A one-page PDF drawing `lines` from (72, 720) down, 14 points apart, in
 * `font` at 12 points. `compressed` deflates the content stream, `xrefStream`
 * writes the cross-reference as a stream, `encrypted` names an /Encrypt entry.
 */
export function linesPdf(lines, { font = 'Helvetica', compressed = false, xrefStream = false, encrypted = false } = {}) {
  const text = lines.map((line, index) => `BT /F1 12 Tf 72 ${720 - index * 14} Td (${escape(line)}) Tj ET`).join('\n');
  const data = compressed ? zlib.deflateSync(Buffer.from(text, 'latin1')) : Buffer.from(text, 'latin1');
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>'),
    Buffer.concat([Buffer.from(`<< /Length ${data.length}${compressed ? ' /Filter /FlateDecode' : ''} >>\nstream\n`), data, Buffer.from('\nendstream')]),
    Buffer.from(`<< /Type /Font /Subtype /Type1 /BaseFont /${font} /Encoding /WinAnsiEncoding >>`),
  ];
  const parts = [Buffer.from('%PDF-1.5\n')];
  let length = parts[0].length;
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    parts.push(chunk);
    length += chunk.length;
  });
  const extra = encrypted ? ' /Encrypt << /Filter /Standard /V 1 /R 2 >>' : '';
  if (xrefStream) {
    const number = objects.length + 1;
    const rows = [Buffer.from([0, 0, 0, 0, 0xff, 0xff])];
    for (const offset of [...offsets, length]) rows.push(Buffer.from([1, (offset >> 16) & 0xff, (offset >> 8) & 0xff, offset & 0xff, 0, 0]));
    const table = zlib.deflateSync(Buffer.concat(rows));
    parts.push(Buffer.concat([Buffer.from(`${number} 0 obj\n<< /Type /XRef /Size ${number + 1} /W [1 3 2] /Root 1 0 R /Filter /FlateDecode /Length ${table.length}${extra} >>\nstream\n`),
      table, Buffer.from(`\nendstream\nendobj\nstartxref\n${length}\n%%EOF\n`)]));
    return Buffer.concat(parts);
  }
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${extra} >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}
