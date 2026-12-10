// Accepted notes written into STEP models: a part's name is rewritten in the
// PRODUCT record that states it, and every other byte is kept. Sizes are
// measured from the part's solid geometry and stay with the CAD app.

import { extractStepDocument } from '../dependencies/step-extraction.js';
import { refusedIn, splicedUtf8 } from './cad-values.js';
import { argumentSpans } from './ifc-edit.js';

const APP = 'the CAD app';

/** Words as a STEP string: apostrophes and backslashes doubled, other characters as \X2\ hex. */
export function stepString(text) {
  const body = [...text].map((character) => {
    if (character === "'") return "''";
    if (character === '\\') return '\\\\';
    const code = character.codePointAt(0);
    if (code >= 0x20 && code < 0x7f) return character;
    return code > 0xffff ? '' : `\\X2\\${code.toString(16).toUpperCase().padStart(4, '0')}\\X0\\`;
  }).join('');
  return `'${body}'`;
}

/** A STEP model with the noted part's name rewritten in its PRODUCT record. */
export function writeStep(bytes, file, edit) {
  const annotations = extractStepDocument(bytes).pages?.[0]?.annotations ?? [];
  const noted = annotations.find((item) => item.elementId === edit.spot?.elementId && item.propertyName === edit.spot?.property)
    ?? annotations.find((item) => item.label === edit.label);
  if (!noted) throw refusedIn(APP, 'Lasso couldn’t find this value in the model.');
  if (noted.featureType !== 'name') throw refusedIn(APP, 'Lasso measures this from the part’s solid geometry, so it can’t write it.');
  const name = String(edit.after ?? '').replace(/\s+/g, ' ').trim();
  if (!name) throw refusedIn(APP, 'The suggestion is empty.');
  const decoded = bytes.toString('utf8');
  if (!Buffer.from(decoded, 'utf8').equals(bytes)) throw refusedIn(APP, 'This model isn’t saved as UTF-8, so Lasso won’t write into it.');
  // Comments are blanked to spaces of the same length, so places found here are places in the file.
  const source = decoded.replace(/'(?:[^']|'')*'|\/\*[\s\S]*?\*\//g, (part) => (part.startsWith('/*') ? ' '.repeat(part.length) : part));
  const head = new RegExp(`(?:^|;)\\s*${noted.stepId}\\s*=\\s*PRODUCT\\s*\\(`, 'i').exec(source);
  const spans = head ? argumentSpans(source, head.index + head[0].length - 1) : null;
  // The name is the second argument; a product with no name is called by its id, the first.
  const named = spans?.[1] && /'[^']/.test(source.slice(spans[1].start, spans[1].end)) ? spans[1] : spans?.[0];
  if (!named) throw refusedIn(APP, 'Lasso couldn’t tell where the model states this name.');
  const lead = source.slice(named.start, named.end).match(/^\s*/)[0].length;
  const trail = source.slice(named.start, named.end).match(/\s*$/)[0].length;
  return splicedUtf8(bytes, decoded, named.start + lead, named.end - trail, stepString(name));
}

export const stepWriter = Object.freeze({ name: 'step', handles: (file) => /\.(?:step|stp)$/i.test(file.path ?? ''), write: writeStep });
