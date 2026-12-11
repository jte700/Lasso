// Where a part of a file sits, so a review note can be pinned on the file
// itself: a PDF passage's page and box, a slide, a Word paragraph, a drawing
// element and its property. Read from the object's anchor and metadata as its
// reader recorded them; nothing here opens the file.

import { compareOrder, placeOf, readingOrder } from '../loop/change-detail.js';
import { shownCell } from '../loop/sheets.js';

/** Parts of one file a review lists, page or slide first: enough for most models' every property. */
export const MAX_SPOTS = 5000;
const MAX_TEXT = 2000;

const clip = (text) => (text == null ? null : String(text).length > MAX_TEXT ? `${String(text).slice(0, MAX_TEXT)}…` : String(text));
const boxOf = (bbox) => (bbox && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(bbox[key]))
  ? { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height } : null);

/**
 * Where an object sits in its file: { page, bbox } for a PDF passage or
 * annotation (bbox as shares of the page from its top left, or null when its
 * words were not found on the page), { slide, bbox }, { paragraph }, or
 * { elementId, property, bbox } for a drawing's element. Null when the
 * reader recorded no place.
 */
export function spotOf(anchor, metadata = {}) {
  if (!anchor) return null;
  if (Number.isInteger(anchor.slideNumber)) return { slide: anchor.slideNumber, bbox: boxOf(anchor.bbox) };
  if (Number.isInteger(anchor.pageNumber)) return { page: anchor.pageNumber, bbox: boxOf(anchor.bbox) };
  if (anchor.kind === 'text-excerpt' && metadata?.format === 'DOCUMENT' && Number.isInteger(anchor.lineStart)) {
    return { paragraph: (anchor.lineStart + 1) / 2 };
  }
  const elementId = anchor.elementId ?? metadata?.elementId ?? null;
  if (elementId != null) {
    return { elementId: String(elementId), property: anchor.propertyName ?? metadata?.propertyName ?? null, bbox: boxOf(anchor.bbox) };
  }
  return null;
}

/** A value Lasso works out from others (an area from lines, a depth from elevations, a size from the solid) rather than one the file states. */
export const workedOut = (object) => Boolean(object.metadata?.measurementBasis)
  && !['model-property', 'model-text'].includes(object.metadata.measurementBasis);

/** Whether a writer could change this part: not a worked-out value, nor a drawing or model as a whole. */
export const editable = (object) => object.objectType !== 'DRAWING' && !workedOut(object);

/** What a part reads as in a review: its value when it has one, otherwise its words. */
export function shownValue(object) {
  return clip(object.valueText != null ? shownCell(null, object.valueText) : object.label);
}

/**
 * The parts of one file as a review offers them to be noted: each with the
 * object and version it is, its place in the file's words, and its spot.
 */
export function fileSpots(objects, filePath) {
  return objects.filter((object) => object.path === filePath)
    .map((object) => ({
      objectId: object.id, versionId: object.versionId, objectType: object.objectType,
      place: placeOf(object.anchor, object.metadata, filePath), label: clip(object.label), value: shownValue(object),
      spot: spotOf(object.anchor, object.metadata), editable: editable(object), order: readingOrder(object.anchor),
    }))
    .sort((left, right) => compareOrder(left.order, right.order))
    .slice(0, MAX_SPOTS)
    .map(({ order, ...spot }) => spot);
}
