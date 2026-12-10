// The words of a one-line PDF that `textPdf` built, read back from its single
// Tj, so tests can check what a writer wrote without the PDF reader.

export function extractPdfText(bytes) {
  const found = /\((.*)\)\s*Tj/.exec(bytes.toString('latin1'));
  if (!found) throw new Error('No line of text in this PDF.');
  return found[1].replace(/\\([\\()])/g, '$1');
}
