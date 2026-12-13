import test from 'node:test';
import assert from 'node:assert/strict';
import { drawingDescriptors } from '../src/dependencies/drawing-objects.js';
import { compareFeatures } from '../src/dependencies/step-correspondence.js';
import { buildStepView } from '../src/dependencies/step-geometry.js';
import { BRACKET, bracketPart, fixtureAssembly } from './fixtures/step-models.js';

function objects(text, versionId = 'V1') {
  const file = { path: 'Fixture.step', projectFileId: 'file', contentHash: versionId };
  return drawingDescriptors(file, Buffer.from(text)).descriptors
    .filter(obj => obj.metadata.threadFeature)
    .map(obj => ({ ...obj, id: obj.key, versionId }));
}
const single = (x = 20, radius = 4) => bracketPart({ holes: [{ center: [x, 15], radius }] });
const renumbered = text => text.replace(/#(\d+)/g, (_, id) => '#' + (Number(id) + 5000));

test('individual STEP holes retain location across resizing, reordering, renumbering and splitting', () => {
  const before = objects(bracketPart());
  const holes = [{ ...BRACKET.holes[0], radius: 4.25, split: true }, ...BRACKET.holes.slice(1)].reverse();
  const after = objects(renumbered(bracketPart({ holes })), 'V2');
  assert.equal(before.length, 5);
  assert.equal(new Set(before.map(item => item.id)).size, 5);
  const result = compareFeatures(before, after);
  assert.equal(result.matches.length, 5);
  assert.equal(result.matches.filter(pair => pair.status === 'unchanged').length, 4);
  const pair = result.matches.find(match => match.status === 'modified');
  assert.equal(pair.beforeId, pair.afterId);
  assert.equal(pair.origin, 'inferred');
  assert.ok(pair.confidence < 1);
  assert.equal(pair.afterVersionId, 'V2');
  assert.deepEqual(pair.before.center, [20, 15, 5]);
  assert.deepEqual(pair.after.adjacentSurfaces, ['plane', 'plane']);
  assert.notEqual(pair.before.signature, pair.after.signature);
  assert.deepEqual(pair.changes, { diameter: { before: 8, after: 8.5, units: 'mm' } });
  assert.equal(pair.faceCorrespondence.topology, 'split');
  assert.equal(pair.faceCorrespondence.before.length, 1);
  assert.equal(pair.faceCorrespondence.after.length, 2);
  const reverse = compareFeatures(after, before).matches.find(match => match.status === 'modified');
  assert.equal(reverse.faceCorrespondence.topology, 'merged');
});

test('a single nominal anchor highlights just that hole, and repeated placements share a design feature', async () => {
  const text = fixtureAssembly();
  const features = objects(text);
  const pin = features.find(item => item.metadata.threadFeature.kind === 'cylinder');
  assert.equal(pin.metadata.instances, 2);
  const picked = features.find(item => item.metadata.threadFeature.center.join() === '20,15,5');
  assert.equal(picked.type, 'DRAWING_ANNOTATION');
  const view = await buildStepView(Buffer.from(text), picked.anchor);
  const selected = view.elements.filter(element => element.selected).flatMap(element => element.cylinders);
  assert.equal(selected.length, 1);
  assert.deepEqual(selected[0].center, [20, 15, 0]);
  assert.equal(selected[0].radius, 4);
  const removed = Buffer.from(bracketPart({ holes: BRACKET.holes.slice(1) }));
  await assert.rejects(buildStepView(removed, picked.anchor), /not present/);
});

test('same size at a different location or on an unrelated part is unmatched', () => {
  const before = objects(single());
  for (const text of [single(25), single().replace("PRODUCT('Bracket'", "PRODUCT('Unrelated'")]) {
    const after = objects(text);
    const result = compareFeatures(before, after);
    assert.deepEqual(result.matches, []);
    assert.deepEqual(result.unmatchedBefore, [before[0].id]);
    assert.deepEqual(result.unmatchedAfter, [after[0].id]);
  }
});

test('colliding nominal centers remain individually selectable without creating false revision links', () => {
  const before = objects(single());
  const after = objects(bracketPart({ holes: [{ center: [20, 15], radius: 4 }, { center: [20, 15], radius: 4.25 }] }));
  assert.equal(after.length, 2);
  assert.notEqual(after[0].id, after[1].id);
  assert.ok(after.every(item => item.metadata.threadFeature.ambiguous && item.id !== before[0].id));
  const result = compareFeatures(before, after);
  assert.deepEqual(result.matches, []);
  assert.deepEqual(result.ambiguous[0].afterIds, after.map(item => item.id));
});

test('explicit IDs can follow a relocated feature while generated file-local identifiers cannot', () => {
  function withId(text, value) {
    const surfaceId = objects(text)[0].metadata.threadFeature.surfaceId;
    return text.replace('ENDSEC;\nEND-ISO', `#8000=ID_ATTRIBUTE('${value}',#${surfaceId});\nENDSEC;\nEND-ISO`);
  }
  const from = objects(withId(single(), 'HOLE-17'));
  const to = objects(withId(single(25), 'HOLE-17'));
  assert.equal(from[0].id, to[0].id);
  const [pair] = compareFeatures(from, to).matches;
  assert.equal(pair.evidence, 'native-id');
  assert.deepEqual(pair.changes.center.after, [25, 15, 5]);
  assert.equal(objects(withId(single(), 'SA #234'))[0].metadata.threadFeature.nativeId, null);
});

test('revision comparison normalizes units and axial direction without changing source values', () => {
  const before = objects(single());
  const after = structuredClone(before);
  const f = after[0].metadata.threadFeature;
  f.units = 'in';
  f.mmPerUnit = 25.4;
  f.center = f.center.map(v => v / 25.4);
  f.axis = [0, 0, -1];
  f.diameter /= 25.4;
  f.length /= 25.4;
  const [pair] = compareFeatures(before, after).matches;
  assert.equal(pair.status, 'unchanged');
  assert.equal(pair.after.units, 'in');
  assert.equal(pair.after.diameter, 8 / 25.4);
});

test('disconnected coaxial bores retain distinct centers and do not include the gap in their depth', () => {
  // Place two solids in one part, separated by 10 mm along the common axis.
  const text = single();
  const bodyId = text.match(/#(\d+)=MANIFOLD_SOLID_BREP/)[1];
  const upper = renumbered(text).split('DATA;\n')[1].split('=APPLICATION_CONTEXT')[0]
    .split('\n').slice(0, -1).join('\n').replace(/CARTESIAN_POINT\('',\(([^,]+),([^,]+),([^)]+)\)\)/g,
      (_, x, y, z) => `CARTESIAN_POINT('',(${x},${y},${Number(z) + 20}.))`);
  const pair = text.replace("ADVANCED_BREP_SHAPE_REPRESENTATION('',(",
    `ADVANCED_BREP_SHAPE_REPRESENTATION('',(#${Number(bodyId) + 5000},`)
    .replace('ENDSEC;\nEND-ISO', upper + '\nENDSEC;\nEND-ISO');
  const features = objects(pair).map(item => item.metadata.threadFeature);
  assert.deepEqual(features.map(f => f.center), [[20, 15, 5], [20, 15, 25]]);
  assert.deepEqual(features.map(f => f.length), [10, 10]);
  assert.notEqual(features[0].surfaceId, features[1].surfaceId);
});

test('the same STEP part exported in inches keeps its identity and original measurements', () => {
  const before = objects(single());
  const inches = bracketPart({ unit: 'in', holes: [{ center: [20, 15], radius: 4 }] })
    .replace(/CARTESIAN_POINT\('',\(([^)]+)\)\)/g, (_, coords) =>
      `CARTESIAN_POINT('',(${coords.split(',').map(n => Number(n) / 25.4).join(',')}))`)
    .replace(/((?:CIRCLE|CYLINDRICAL_SURFACE|VECTOR)\('',#\d+,)([^)]+)\)/g,
      (_, prefix, n) => prefix + (Number(n) / 25.4) + ')');
  const after = objects(inches);
  assert.equal(before[0].id, after[0].id);
  const [pair] = compareFeatures(before, after).matches;
  assert.equal(pair.status, 'unchanged');
  assert.equal(pair.after.signature, pair.before.signature);
  assert.equal(pair.after.units, 'in');
  assert.equal(pair.after.diameter, 8 / 25.4);
});
