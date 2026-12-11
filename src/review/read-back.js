// A written file read back before it is saved: the file's own reader runs on
// the new bytes, and the change is kept only when the part the note names now
// reads as suggested and nothing else in the file reads differently. A part
// that holds the noted words (the paragraph around a sentence, the page
// around a passage) may change with them, and so may a value worked out from
// the noted one.

import { objectsFromFile } from '../dependencies/file-objects.js';
import { HttpError } from '../history/errors.js';
import { ooxmlHasText } from './ooxml-edit.js';
import { pdfHasText } from './pdf/text-edit.js';
import { workedOut } from './spots.js';

// Thousands separators aside, so "1,850 m²" reads as "1850 m²".
const words = (text) => String(text ?? '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1').replace(/\s+/g, ' ').trim().toLowerCase();
// A value a reader works out from others (a slope from two inverts) follows the value it comes from.
const signature = (object) => `${object.key}\u0000${words(object.label)}\u0000${words(object.value)}`;
const readsOf = (object) => [words(object.value), words(object.label)].filter(Boolean);

/** Whether `text` is the noted words, holds them, or is a piece of them. */
const touches = (text, noted) => Boolean(noted) && (text.includes(noted) || noted.includes(text));

/**
 * The parts that read differently between two versions of a file, as
 * { removed, added } descriptor lists.
 */
export function changedParts(file, beforeBytes, afterBytes) {
  const before = objectsFromFile(file, beforeBytes);
  const after = objectsFromFile(file, afterBytes);
  const kept = new Set(before.map(signature));
  const now = new Set(after.map(signature));
  return { removed: before.filter((object) => !now.has(signature(object))), added: after.filter((object) => !kept.has(signature(object))) };
}

/**
 * Throws unless `afterBytes` reads as `beforeBytes` with only the noted part
 * changed from `edit.before` to `edit.after`.
 */
export function checkWritten(file, beforeBytes, afterBytes, edit) {
  const [was, now] = [words(edit.before), words(edit.after)];
  const { removed, added } = changedParts(file, beforeBytes, afterBytes);
  let landed = !now || added.some((object) => readsOf(object).some((text) => text.includes(now)));
  // Words highlighted directly on a page (such as a short heading Lasso's passage reader skips) are verified in the page itself.
  if (!landed && !edit.objectId) {
    if (file.fileType === 'pdf' || /\.pdf$/i.test(file.path ?? '')) {
      landed = pdfHasText(afterBytes, edit.spot?.page ?? null, edit.spot?.bbox ?? null, edit.after);
    } else if (/\.(?:docx|pptx)$/i.test(file.path ?? '')) {
      landed = ooxmlHasText(afterBytes, file, edit.spot ?? null, edit.after);
    }
  }
  const strays = [...removed.map((object) => [object, was]), ...added.map((object) => [object, now])]
    .filter(([object, noted]) => !workedOut(object) && !readsOf(object).some((text) => touches(text, noted)));
  if (!landed || strays.length) {
    throw new HttpError(409, 'The change didn’t read back as suggested, so the file was left as it was. Make it in the file’s own app.');
  }
}
