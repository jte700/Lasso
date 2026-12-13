// The CSV adapter supplies observations of a feature's center in a declared
// frame. A rigid matrix maps millimeters in that frame into part millimeters.
// An association is a hypothesis even when the reported error is zero.
import { rigidMatrix } from '../agent/structural/adapters.js';
import { HttpError } from '../history/errors.js';

const MILLIMETERS = new Map([['mm', 1], ['cm', 10], ['m', 1000], ['in', 25.4], ['ft', 304.8], ['µm', 0.001]]);
const invalid = message => { throw new HttpError(400, message); };
export function decimal(value) {
  const number = typeof value === 'number' ? value :
    typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isFinite(number) ? number : invalid('A finite numeric measurement is required.');
}

export function normalizeFrame(input = {}) {
  if (!input || typeof input !== 'object') invalid('Supply a coordinate frame.');
  const { frame, units, scale = 1, toleranceMm, resolutionMm = 0, uncertaintyMm = 0 } = input;
  if (typeof frame !== 'string' || !frame.trim() || !MILLIMETERS.has(units)) invalid('Specify a coordinate frame and supported units.');
  if (![scale, toleranceMm, resolutionMm, uncertaintyMm].every(Number.isFinite)
    || scale <= 0 || toleranceMm <= 0 || resolutionMm < 0 || uncertaintyMm < 0) invalid('Invalid scale, tolerance or uncertainty.');
  let matrix;
  try { matrix = rigidMatrix(input.matrix, 'Part registration'); }
  catch (error) { invalid(error.message); }
  return { frame, units, scale, toleranceMm, resolutionMm, uncertaintyMm, matrix };
}

export function alignObservation(observation, objects, registration) {
  const frame = normalizeFrame(registration);
  const { units, matrix, toleranceMm, uncertaintyMm, resolutionMm } = frame;
  const coordinates = [observation.x, observation.y, observation.z].map(decimal);
  const pointMm = matrix.slice(0, 3).map(row => decimal(row[3] + coordinates.reduce(
    (sum, value, i) => sum + row[i] * value * MILLIMETERS.get(units) * frame.scale, 0)));
  const margin = uncertaintyMm + resolutionMm / 2;
  const candidates = [];
  for (const object of objects) {
    const feature = object.metadata.threadFeature;
    if (feature?.kind !== observation.kind || !feature?.center || !(feature.mmPerUnit > 0)
      || (observation.part && observation.part !== feature.part)) continue;
    const errorMm = Math.hypot(...pointMm.map((value, i) => value - feature.center[i] * feature.mmPerUnit));
    if (errorMm <= toleranceMm + margin) candidates.push({ object, errorMm });
  }
  if (candidates.length > 1 || candidates[0]?.object.metadata.threadFeature.ambiguous) return { status: 'ambiguous' };
  if (!candidates.length || candidates[0].errorMm + margin > toleranceMm) return { status: 'unmatched' };
  const { object, errorMm } = candidates[0];
  const confidence = Math.min(object.metadata.threadFeature.confidence ?? 1,
    0.99, Math.max(0, 1 - (errorMm + margin) / toleranceMm));
  return { status: 'matched', object, confidence,
    details: { ...frame, coordinates, pointMm, errorMm, part: object.metadata.threadFeature.part } };
}

// Accept timestamps at millisecond precision only. Date.parse alone silently
// normalizes impossible calendar dates and assumes local time for bare dates.
export function timestampMs(text) {
  const match = typeof text === 'string' && /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(text);
  const time = match && Date.parse(text);
  if (!Number.isFinite(time) || new Date(match[1]).toISOString().slice(0, 10) !== match[1]) {
    invalid('Provide a valid ISO timestamp with a time zone and at most three fractional digits.');
  }
  return time;
}

export function executionInterval(start, end) {
  const startMs = timestampMs(start), endMs = timestampMs(end);
  if (endMs <= startMs) invalid('An operation must end after it starts.');
  return { start, end, startMs, endMs };
}

export function containsTime(interval, timestamp) {
  const time = timestampMs(timestamp);
  return time >= interval.startMs && time < interval.endMs;
}
