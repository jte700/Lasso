// Accepted notes written into LandXML: a value the file states (a parcel's
// area, an alignment's station, a pipe's material, a point's elevation) is
// rewritten where the file states it, in an attribute or in an element's
// text, and every other byte is kept. Values Lasso works out from others
// (a slope from two inverts, a depth) are refused: the values they come from
// are what changes them.

import { extractLandXmlDocument, isLandXmlContent } from '../dependencies/landxml-extraction.js';
import { numeric } from '../dependencies/landxml-elements.js';
import { parseXml } from '../dependencies/xml-tree.js';
import { HttpError } from '../history/errors.js';
import { refusedIn, splicedUtf8, typedNumber, xmlEscaped } from './cad-values.js';

const APP = 'the civil design app';
const BOM = '﻿';
// A station is this many of the file's linear units.
const STATION_SIZE = Object.freeze({ metric: 1000, imperial: 100 });

/** The element at `path`, searched depth first. */
function elementAt(root, path) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (node.path === path) return node;
    if (path.startsWith(`${node.path}/`)) stack.push(...node.children);
  }
  return null;
}

/** Where in the element's tag an attribute's value sits, as character offsets in the file. */
function attributeSpan(node, attribute) {
  const escaped = attribute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = node.raw.match(new RegExp(`(\\s${escaped}\\s*=\\s*)(["'])([\\s\\S]*?)\\2`));
  if (!match) return null;
  const start = node.offset + match.index + match[1].length + 1;
  return { start, end: start + match[3].length, text: match[3] };
}

/** Where the element's own text sits before its first child, as character offsets. */
function textSpan(node, source) {
  if (node.raw.endsWith('/>')) return null;
  const start = node.offset + node.raw.length;
  const end = source.indexOf('<', start);
  return end < 0 ? null : { start, end, text: source.slice(start, end) };
}

/**
 * The one place in the element that states `annotation`: its named
 * attribute, or the attribute or number in its text that reads as the value.
 */
function statedAt(node, source, annotation) {
  const named = annotation.sourcePropertyPath?.match(/\/@([^/]+)$/)?.[1];
  if (named) return attributeSpan(node, named);
  const old = annotation.numericValue;
  const text = textSpan(node, source);
  const places = [];
  for (const attribute of Object.keys(node.attributes)) {
    const span = attributeSpan(node, attribute);
    const same = old == null ? span?.text.trim() === annotation.originalValue : numeric(span?.text) === old;
    if (span && same) places.push(span);
  }
  if (text && old == null && text.text.trim() === annotation.originalValue) {
    const lead = text.text.length - text.text.trimStart().length;
    places.push({ start: text.start + lead, end: text.start + lead + text.text.trim().length });
  }
  if (text && old != null) {
    for (const token of text.text.matchAll(/\S+/g)) {
      if (numeric(token[0]) === old) places.push({ start: text.start + token.index, end: text.start + token.index + token[0].length });
    }
  }
  return places.length === 1 ? places[0] : null;
}

/** What to write for the new value: the words, or the number as typed in the file's unit. */
function writtenValue(annotation, edit, imperial) {
  if (annotation.kind === 'text') {
    const words = String(edit.after ?? '').trim();
    if (!words) throw refusedIn(APP, 'The suggestion is empty.');
    return xmlEscaped(words);
  }
  const station = annotation.kind === 'station' ? (imperial ? STATION_SIZE.imperial : STATION_SIZE.metric) : null;
  return typedNumber(edit.after, edit.before ?? annotation.value, APP, { station }).text;
}

/** A LandXML file with the noted value rewritten where the file states it. */
export function writeLandXml(bytes, file, edit) {
  const decoded = bytes.toString('utf8');
  const skip = decoded.startsWith(BOM) ? Buffer.byteLength(BOM) : 0;
  const source = decoded.startsWith(BOM) ? decoded.slice(1) : decoded;
  if (!Buffer.from(decoded, 'utf8').equals(bytes)) throw refusedIn(APP, 'This file isn’t saved as UTF-8, so Lasso won’t write into it.');
  const drawing = extractLandXmlDocument(bytes);
  const annotations = drawing.pages?.[0]?.annotations ?? [];
  const annotation = annotations.find((item) => item.elementId === edit.spot?.elementId && item.propertyName === edit.spot?.property)
    ?? annotations.find((item) => item.label === edit.label);
  if (!annotation) throw refusedIn(APP, 'Lasso couldn’t find this value in the file.');
  if (annotation.measurementBasis !== 'model-property') {
    throw new HttpError(409, 'Lasso works this value out from others in the file, so it isn’t written on its own. Change the values it comes from, or make this change in the civil design app.');
  }
  const root = parseXml(source);
  const node = elementAt(root, annotation.sourcePropertyPath.replace(/\/@[^/]+$/, ''));
  const place = node ? statedAt(node, source, annotation) : null;
  if (!place) throw refusedIn(APP, 'Lasso couldn’t tell where the file states this value.');
  const imperial = /<Imperial\b/.test(source.slice(0, 4096));
  return splicedUtf8(bytes, source, place.start, place.end, writtenValue(annotation, edit, imperial), skip);
}

export const landXmlWriter = Object.freeze({
  name: 'landxml',
  // A .xml file is LandXML only when its opening bytes say so: other XML is refused as Lasso couldn't find the value.
  handles: (file) => /\.(?:landxml|xml)$/i.test(file.path ?? ''),
  write: (bytes, file, edit) => {
    if (!/\.landxml$/i.test(file.path ?? '') && !isLandXmlContent(bytes)) throw refusedIn('its own app', 'Lasso writes only LandXML among XML files.');
    return writeLandXml(bytes, file, edit);
  },
});
