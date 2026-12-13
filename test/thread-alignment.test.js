import test from 'node:test';
import assert from 'node:assert/strict';
import { alignObservation, executionInterval, containsTime } from '../src/dependencies/thread-alignment.js';

const fixture = { frame: 'fixture', units: 'cm', toleranceMm: 0.1, uncertaintyMm: 0.01, resolutionMm: 0.02,
  matrix: [[0,-1,0,50], [1,0,0,0], [0,0,1,0], [0,0,0,1]] };
const observation = { x: '1.5', y: '3', z: '0.5', kind: 'hole' };
const feature = { id: 'one', metadata: { threadFeature: { kind: 'hole', center: [20,15,5], mmPerUnit: 1, part: 'Bracket' } } };

test('A feature center is associated in part coordinates with stated units, rotation and translation', () => {
  const result = alignObservation(observation, [feature], fixture);
  assert.equal(result.object, feature);
  assert.equal(result.details.errorMm, 0);
  assert.deepEqual(result.details.pointMm, [20,15,5]);
  assert.deepEqual(result.details.matrix, fixture.matrix);
  assert.equal(alignObservation({ ...observation, y: '3.009' }, [feature], fixture).status, 'unmatched');
  assert.equal(alignObservation({ ...observation, y: '3.001' }, [feature], fixture).status, 'matched');
});

test('Unrelated geometry, bad transforms, missing coordinates and ambiguous features produce no link', () => {
  assert.equal(alignObservation(observation, [feature, { ...feature, id: 'two' }], fixture).status, 'ambiguous');
  assert.equal(alignObservation({ ...observation, x: '11' }, [feature], fixture).status, 'unmatched');
  assert.equal(alignObservation({ ...observation, kind: 'cylinder' }, [feature], fixture).status, 'unmatched');
  for (const invalid of [{ matrix: undefined }, { units: 'unknown' }, { uncertaintyMm: -1 },
    { matrix: [[-1,0,0,0], [0,1,0,0], [0,0,1,0], [0,0,0,1]] }]) {
    assert.throws(() => alignObservation(observation, [feature], { ...fixture, ...invalid }));
  }
  assert.throws(() => alignObservation({ ...observation, z: '' }, [feature], fixture));
});

test('Only complete time intervals with an explicit offset are used, including start and excluding end', () => {
  const start = '2026-01-05T09:00:01-05:00', end = '2026-01-05T14:00:04.500Z';
  const interval = executionInterval(start, end);
  assert.equal(interval.endMs - interval.startMs, 3500);
  assert.equal(containsTime(interval, '2026-01-05T14:00:01Z'), true);
  assert.equal(containsTime(interval, end), false);
  for (const bad of ['', null, '2026-01-05T10:10:10', '2026-02-31T00:00:00Z', end]) {
    assert.throws(() => executionInterval(bad, end));
  }
  assert.throws(() => executionInterval(end, start));
});
