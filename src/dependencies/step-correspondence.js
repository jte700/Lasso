// The legacy STEP dimension index groups equal sizes. This second view of
// the same B-rep addresses individual nominal features in part coordinates.
// A feature can be used by many assembly occurrences.
import { createHash } from 'node:crypto';
import { formatLength } from './step-model.js';

const MAX_FEATURES = 2_000;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const rounded = (value, digits) => Number(value.toFixed(digits));
const mm = (value, scale) => rounded(value * scale, 6);

// Use the midpoint of the bounded axis. The STEP placement can be any point
// along that axis and an exporter may reverse its direction.
function canonicalAxis(direction) {
  const axis = direction.map(value => rounded(value, 9));
  return axis.find(value => value !== 0) < 0 ? axis.map(value => -value || 0) : axis;
}

const partKey = f => f.productId || f.part;
function locus(f) {
  return [partKey(f), f.kind, f.center.map(x => mm(x, f.mmPerUnit)), canonicalAxis(f.axis)];
}
function identity(f) {
  return f.nativeId ? [partKey(f), f.kind, 'native', f.nativeId] : locus(f);
}
function groupBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const id = JSON.stringify(key(item));
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  return groups;
}

// Neighboring faces are useful evidence even when a CAD writer splits
// a bore into half-cylinders. Ignore internal seams and source ordering.
function featureOf(part, c, faceById, model) {
  const { unit, explicitIds } = model;
  const mmPerUnit = unit.convertedToMm ? 1 : unit.mm;
  const center = c.center.map((x, i) => x + c.axis[i] * (c.h0 + c.h1) / 2);
  const faceIds = new Set(c.faceIds);
  const neighbors = new Set();
  for (const key of c.edgeKeys) {
    for (const id of part.edges.get(key).faces) if (!faceIds.has(id)) neighbors.add(id);
  }
  const adjacentSurfaces = [...neighbors].map(id => faceById.get(id)?.surface.kind ?? 'unknown').sort();
  const nativeIds = new Set();
  for (const id of faceIds) {
    const explicit = explicitIds.get(faceById.get(id)?.surface.id) || explicitIds.get(id);
    if (explicit) nativeIds.add(explicit);
  }
  const feature = {
    kind: c.kind, part: part.key, productId: part.productId || null, frame: 'part',
    nativeId: nativeIds.size === 1 ? [...nativeIds][0] : null,
    center, axis: canonicalAxis(c.axis), diameter: 2 * c.radius, length: c.h1 - c.h0,
    units: unit.label, mmPerUnit, uncertainty: part.tolerance,
    surface: 'cylinder', faceIds: [...faceIds], surfaceId: c.surfaceId, adjacentSurfaces,
    // The dimensions come from analytic geometry. Classifying the feature
    // from face orientation does not establish the designer's intent.
    origin: 'inferred', confidence: 0.95, verification: 'unverified',
  };
  feature.signature = digest([locus(feature), mm(feature.diameter, mmPerUnit), mm(feature.length, mmPerUnit), adjacentSurfaces]);
  return feature;
}

/** Shared by indexing and preview, so the highlighted edges always belong to
 * the version from which the annotation was extracted. */
export function individualStepFeatures(model, sourceHash) {
  const byPart = model.parts.map(() => []);
  const items = [];
  let omitted = 0;
  if (!model.unit) return { byPart, omitted };
  model.parts.forEach((part, index) => {
    if (!part.unitKnown || !part.cylinders.length) return;
    const faceById = new Map(part.faces.map(face => [face.id, face]));
    for (const c of part.cylinders) {
      if (!c.full || !['hole', 'cylinder'].includes(c.kind) || c.h1 - c.h0 <= part.featureTolerance) continue;
      if (items.length >= MAX_FEATURES) { omitted++; continue; }
      const data = featureOf(part, c, faceById, model);
      const name = `Ø${formatLength(data.diameter)} ${data.units} ${data.kind} at (${data.center.map(formatLength).join(', ')})`;
      items.push({ index, name, type: c.kind, edgeKeys: c.edgeKeys, cylinders: [c], data });
    }
  });
  for (const candidates of groupBy(items, item => identity(item.data)).values()) {
    candidates.forEach((item, ordinal) => {
      // Duplicate identifiers and coincident nominal features are inspectable,
      // but a version-local selection must never silently follow the next file.
      const data = item.data;
      data.ambiguous = candidates.length > 1;
      const key = data.ambiguous ? [identity(data), sourceHash, ordinal] : identity(data);
      item.featureId = `feature:${digest(key).slice(0, 32)}`;
      byPart[item.index].push(item);
    });
  }
  return { byPart, omitted };
}

export function stepFeatureAnnotation(item, model, instances) {
  const { featureId, name, data } = item;
  const { part, kind, units, diameter, length, surfaceId, faceIds } = data;
  const label = `${part} · ${name}`;
  const value = `Ø${formatLength(diameter)} × ${formatLength(length)} ${units}`;
  return {
    id: featureId, label, entityName: part, entityType: kind.toUpperCase(), elementId: part,
    featureId, featureName: name, featureType: 'nominal', kind: 'feature',
    value, units, instances, productId: data.productId, stepId: `#${surfaceId}`,
    measurementBasis: 'geometry', extractionMethod: 'step_brep_geometry',
    rawText: `${label} · ${value}. Inferred from cylindrical faces ${faceIds.map(id => '#' + id).join(', ')}.\n${model.recordText(surfaceId)}`,
    confidence: data.confidence, threadFeature: data,
  };
}

const featureOfObject = object => object.metadata.threadFeature;
function comparePair(before, after) {
  const a = featureOfObject(before), b = featureOfObject(after);
  const changes = {};
  for (const field of ['diameter', 'length']) {
    const x = mm(a[field], a.mmPerUnit), y = mm(b[field], b.mmPerUnit);
    if (x !== y) changes[field] = { before: x, after: y, units: 'mm' };
  }
  const [, , oldCenter, oldAxis] = locus(a), [, , newCenter, newAxis] = locus(b);
  if (oldCenter.some((n, i) => n !== newCenter[i])) changes.center = { before: oldCenter, after: newCenter, units: 'mm' };
  if (oldAxis.some((n, i) => n !== newAxis[i])) changes.axis = { before: oldAxis, after: newAxis };
  const from = a.faceIds, to = b.faceIds;
  const topology = from.length < to.length ? 'split' : from.length > to.length ? 'merged' : 'same-count';
  const evidence = a.nativeId ? 'native-id' : 'part-center-axis';
  const neighborhoodAgrees = JSON.stringify(a.adjacentSurfaces) === JSON.stringify(b.adjacentSurfaces);
  return {
    beforeId: before.id, afterId: after.id, beforeVersionId: before.versionId, afterVersionId: after.versionId,
    before: a, after: b, status: Object.keys(changes).length ? 'modified' : 'unchanged', changes,
    origin: a.nativeId ? 'deterministic' : 'inferred', evidence, neighborhoodAgrees,
    confidence: a.nativeId ? 1 : !neighborhoodAgrees ? 0.75 : a.signature === b.signature ? 0.99 : 0.95,
    faceCorrespondence: { before: from, after: to, topology },
  };
}

/** Compare one model's nominal features across two versions in linear time.
 * File-local face numbers are evidence only. Never resolve a tie by row order,
 * or match an unrelated hole solely because its diameter is the same. */
export function compareFeatures(beforeObjects, afterObjects) {
  const index = objects => groupBy(objects.filter(object => object.metadata?.threadFeature),
    object => identity(featureOfObject(object)));
  const before = index(beforeObjects), after = index(afterObjects);
  const matches = [], ambiguous = [], unmatchedBefore = [], unmatchedAfter = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const left = before.get(key) ?? [], right = after.get(key) ?? [];
    if (!left.length) unmatchedAfter.push(...right.map(object => object.id));
    else if (!right.length) unmatchedBefore.push(...left.map(object => object.id));
    else if (left.length !== 1 || right.length !== 1 || [...left, ...right].some(object => featureOfObject(object).ambiguous)) {
      ambiguous.push({ beforeIds: left.map(object => object.id), afterIds: right.map(object => object.id),
        reason: 'Non-unique nominal feature identity' });
    } else matches.push(comparePair(left[0], right[0]));
  }
  return { matches, ambiguous, unmatchedBefore, unmatchedAfter };
}
