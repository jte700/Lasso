// Accepted notes written into IFC models: a property's or quantity's number
// (a space's floor area, a wall's height) is rewritten in the one STEP record
// that states it, in the model's own unit, and every other byte is kept.
// Geometry is left to the authoring app.

import { extractIfcDocument } from '../dependencies/ifc-extraction.js';
import { refusedIn, splicedUtf8, typedNumber } from './cad-values.js';

const APP = 'the modelling app';

/** The record's arguments as character spans of `source`, from the `(` after its type to its `)`. */
export function argumentSpans(source, open) {
  const spans = [];
  let depth = 0;
  let start = open + 1;
  for (let index = open + 1; index < source.length; index += 1) {
    const character = source[index];
    if (character === "'") {
      index = source.indexOf("'", index + 1);
      while (source[index + 1] === "'") index = source.indexOf("'", index + 2);
      if (index < 0) return null;
    } else if (character === '(') depth += 1;
    else if (character === ')' && depth > 0) depth -= 1;
    else if ((character === ',' || character === ')') && depth === 0) {
      spans.push({ start, end: index });
      if (character === ')') return spans;
      start = index + 1;
    }
  }
  return null;
}

/** A number as STEP writes a real: always with a point ("290.", "1.5E-3"). */
export function stepReal(value) {
  const text = String(Number(value.toPrecision(12))).toUpperCase();
  const [mantissa, exponent] = text.split('E');
  const pointed = mantissa.includes('.') ? mantissa : `${mantissa}.`;
  return exponent ? `${pointed}E${exponent}` : pointed;
}

/** Where the record `#id` states its number: a quantity's fourth argument, or the measure inside a property's third. */
function numberSpan(source, stepId) {
  const id = String(stepId).replace(/^#/, '');
  const head = new RegExp(`(?:^|;)\\s*#${id}\\s*=\\s*(IFC[A-Z0-9_]+)\\s*\\(`, 'i').exec(source);
  if (!head) return null;
  const type = head[1].toUpperCase();
  const spans = argumentSpans(source, head.index + head[0].length - 1);
  if (!spans) return null;
  const quantity = type.startsWith('IFCQUANTITY');
  const span = spans[quantity ? 3 : 2];
  if (!span) return null;
  const text = source.slice(span.start, span.end);
  const number = quantity ? text.match(/^(\s*)([^\s]+)/) : text.match(/^(\s*IFC[A-Z0-9_]+\s*\(\s*)([^)\s]+)/i);
  if (!number) return null;
  const start = span.start + number[1].length;
  return { start, end: start + number[2].length };
}

/** An IFC model with the noted property's number rewritten in its own record. */
export function writeIfc(bytes, file, edit) {
  const model = extractIfcDocument(bytes);
  const annotations = model.pages?.[0]?.annotations ?? [];
  const annotation = annotations.find((item) => item.elementId === edit.spot?.elementId && item.propertyName === edit.spot?.property
    && (!edit.label || item.label === edit.label))
    ?? annotations.find((item) => item.label === edit.label);
  if (!annotation) throw refusedIn(APP, 'Lasso couldn’t find this value in the model.');
  const typed = typedNumber(edit.after, edit.before ?? annotation.value, APP);
  const decoded = bytes.toString('utf8');
  if (!Buffer.from(decoded, 'utf8').equals(bytes)) throw refusedIn(APP, 'This model isn’t saved as UTF-8, so Lasso won’t write into it.');
  // Comments are blanked to spaces of the same length, so places found here are places in the file.
  const source = decoded.replace(/'(?:[^']|'')*'|\/\*[\s\S]*?\*\//g, (part) => (part.startsWith('/*') ? ' '.repeat(part.length) : part));
  const place = numberSpan(source, annotation.propertyStepId);
  if (!place) throw refusedIn(APP, 'Lasso couldn’t tell where the model states this value.');
  return splicedUtf8(bytes, decoded, place.start, place.end, stepReal(typed.value / (annotation.unitFactor || 1)));
}

export const ifcWriter = Object.freeze({ name: 'ifc', handles: (file) => /\.ifc$/i.test(file.path ?? ''), write: writeIfc });
