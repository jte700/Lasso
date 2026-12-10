// The writers a review uses to put an accepted note into a file Lasso reads
// into values: a PDF passage, a Word paragraph, a slide's words, a drawing's
// stated value or label, a STEP part's name. Each writer changes only the
// part the note names and returns the file's new bytes; the review reads them
// back before anything is saved (`read-back.js`). Text, code, CSV and
// workbooks are written by `file-edits.js` at a line or cell, not here.
//
// A writer: { name, handles(file) → boolean, write(bytes, file, edit) → Buffer },
// where `edit` is { objectId, spot, place, label, before, after }.

import { dxfWriter } from './dxf-edit.js';
import { ifcWriter } from './ifc-edit.js';
import { landXmlWriter } from './landxml-edit.js';
import { docxWriter, pptxWriter } from './ooxml-edit.js';
import { pdfWriter } from './pdf/text-edit.js';
import { stepWriter } from './step-edit.js';

/** The writers Lasso has, in the order they are asked. */
export const VALUE_WRITERS = Object.freeze([pdfWriter, docxWriter, pptxWriter, landXmlWriter, ifcWriter, dxfWriter, stepWriter]);

/** The writer for this file, or null when its kind is left to its own app. */
export function valueWriter(writers, file) {
  if (!file) return null;
  return writers.find((writer) => writer.handles(file)) ?? null;
}
