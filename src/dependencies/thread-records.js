// Adapt already indexed CSV records. The source of every observation is its
// actual table row. The caller chooses the model revision and the registration.
import { HttpError } from '../history/errors.js';
import { alignObservation, containsTime, decimal, executionInterval, normalizeFrame, timestampMs } from './thread-alignment.js';
import { ThreadView, linkThread } from './digital-thread.js';

const reject = message => { throw new HttpError(400, message); };
const required = (value, field) => value?.trim() || reject('Missing ' + field + '.');

function records(view, path) {
  if (typeof path !== 'string' || !/\.csv$/i.test(path)) reject('Provide an indexed CSV path.');
  const cells = new Map(), rows = [];
  let rowCount = 0;
  for (const object of view.atPath(path)) {
    const anchor = object.anchor;
    if (anchor?.kind === 'table-summary' && anchor.metric === 'row-count') rowCount = object.metadata.rows;
    if (anchor?.kind === 'table-row') {
      const columns = object.metadata.columns;
      if (new Set(columns).size !== columns.length) reject('Duplicate CSV column.');
      rows.push(object);
    }
    if (anchor?.kind !== 'table-cell') continue;
    if (!cells.has(anchor.rowIndex)) cells.set(anchor.rowIndex, Object.create(null));
    const row = cells.get(anchor.rowIndex);
    if (Object.hasOwn(row, anchor.column)) reject('Duplicate CSV column.');
    row[anchor.column] = object.valueText;
  }
  if (!rows.length || rows.length !== rowCount || new Set(rows.map(o => o.anchor.rowKey)).size !== rows.length) {
    reject('Use a small indexed CSV with a unique text label in the first column of every row.');
  }
  return rows.map(object => ({ object, values: cells.get(object.anchor.rowIndex) ?? {} }));
}

/** Spatially associate design features with specific manufactured parts.
 * Inspection and telemetry rows naming a run must also agree with that run.
 * Skipped rows remain searchable as ordinary CSV evidence. */
export function associateRecords(dependencies, projectId, input) {
  const { snapshotId, model, execution, inspection, telemetry, registration } = input ?? {};
  if (!snapshotId || !model || (!execution && !inspection)) reject('Supply a snapshot, model and at least one CSV file.');
  const view = new ThreadView(dependencies, projectId, { head: snapshotId });
  const features = view.features(model);
  if (!features.length) reject('No individually indexed features in that model.');
  const frame = normalizeFrame(registration);
  const runs = new Map(), links = [], results = [];
  for (const [stage, path] of Object.entries({ execution, inspection, telemetry })) {
    if (!path) continue;
    for (const { object, values } of records(view, path)) {
      const record = object.anchor.rowKey;
      const source = { stage, record, objectId: object.id, path };
      try {
        const occurrence = required(values.occurrence, 'part occurrence');
        const run = values.run ? runs.get(values.run) : null;
        if (stage === 'telemetry') {
          if (!run || run.occurrence !== occurrence || !containsTime(run.interval, values.timestamp)) {
            reject('No matching execution interval.');
          }
          const details = { stage, occurrence, timestamp: values.timestamp, parameter: required(values.parameter, 'parameter') };
          links.push({ dependent: object, source: run.object, type: 'measured_from', origin: 'deterministic', confidence: 1, details });
          results.push({ ...source, status: 'matched', featureId: run.feature.id, details });
          continue;
        }
        const association = alignObservation(values, features, frame);
        if (association.status !== 'matched') {
          results.push({ ...source, status: association.status });
          continue;
        }
        const feature = association.object;
        const details = { ...association.details, stage, occurrence };
        if (stage === 'execution') {
          const interval = executionInterval(values.start, values.end);
          Object.assign(details, interval, { operation: required(values.operation, 'operation'), parameter: values.parameter });
          runs.set(record, { object, occurrence, feature, interval });
        } else {
          const time = timestampMs(values.timestamp);
          if (values.run && (!run || run.feature.id !== feature.id || run.occurrence !== occurrence || time < run.interval.endMs)) {
            reject('Inspection does not agree with the specified operation, part or time.');
          }
          const measured = decimal(values.measured);
          const units = required(values.units, 'inspection units');
          if (!['mm', 'in', 'cm', 'm', 'µm'].includes(units)) reject('Unknown inspection units.');
          Object.assign(details, { timestamp: values.timestamp, characteristic: required(values.characteristic, 'characteristic'),
            measured, units, registrationUnits: frame.units, result: values.result, run: values.run });
          if (run) links.push({ dependent: object, source: run.object, type: 'measured_from',
            origin: 'deterministic', confidence: 1, details: { stage, occurrence, run: values.run } });
        }
        links.push({ dependent: object, source: feature, type: stage === 'execution' ? 'generated_from' : 'measured_from',
          origin: 'inferred', confidence: association.confidence, details });
        results.push({ ...source, status: 'matched', featureId: feature.id, details });
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        results.push({ ...source, status: 'invalid', reason: error.message });
      }
    }
  }
  return { results, linkIds: linkThread(dependencies, projectId, links) };
}
