// Synthetic inputs for the local demo and integration tests. The two models
// use the project's STEP fixture writer. All other files are ordinary inputs
// to Lasso's existing readers, including the cached value of a real formula.
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { BRACKET, bracketPart } from '../test/fixtures/step-models.js';
import { writeZip } from '../src/dependencies/zip-archive.js';
import { linkThread } from '../src/dependencies/digital-thread.js';
import { importThreadAudio } from '../src/dependencies/thread-audio.js';
import { associateRecords } from '../src/dependencies/thread-records.js';

const actor = { id: 'human:demo-engineer', displayName: 'Demo engineer', actorType: 'HUMAN_SELF' };
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006';
const sheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
function workbook() {
  const entries = {
    '[Content_Types].xml': `<Types xmlns="${pkg}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${sheet}" xmlns:r="${office}"><sheets><sheet name="Fit" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${sheet}"><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Feature</t></is></c><c r="B1" t="inlineStr"><is><t>Base mm</t></is></c>
      <c r="C1" t="inlineStr"><is><t>Allowance mm</t></is></c><c r="D1" t="inlineStr"><is><t>Diameter mm</t></is></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>Lower left mount</t></is></c><c r="B2"><v>8</v></c>
      <c r="C2"><v>0.5</v></c><c r="D2"><f>B2+C2</f><v>8.5</v></c></row>
    </sheetData></worksheet>`,
  };
  return writeZip(Object.entries(entries).map(([name, xml]) => ({ name, content: Buffer.from(xml) })));
}

export const registration = {
  frame: 'fixture-1', units: 'cm', toleranceMm: 0.1, uncertaintyMm: 0.005, resolutionMm: 0.01,
  matrix: [[0, -1, 0, 50], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
};
export const files = { model: 'Bracket.step', execution: 'Operations.csv', telemetry: 'Telemetry.csv', inspection: 'Inspection.csv' };
const requirementText = allowance => '# Engineering requirement R17\n\nThe lower left mounting hole must provide ' +
  allowance + ' mm of extra clearance for the protective coating.\n';
const sourcePath = 'Requirements.md';

export function createThreadFixture(app, root) {
  const { timeline, dependencies } = app;
  fs.mkdirSync(root);
  // Make both editions available to inspect side by side outside the watched folder.
  const revisions = path.join(path.dirname(root), 'revisions');
  fs.mkdirSync(revisions);
  const write = (filename, data) => fs.writeFileSync(path.join(root, filename), data);
  write(files.model, bracketPart());
  fs.copyFileSync(path.join(root, files.model), path.join(revisions, 'Bracket-A.step'));
  const start = performance.now();
  const { project } = timeline.importProject(root, actor, { watch: false });
  const before = project.currentSnapshotId;
  dependencies.ensureIndex(project.id, before);
  let indexingMs = performance.now() - start;

  // Reverse the hole order and split one face while resizing only one bore.
  write(files.model, bracketPart({ holes: BRACKET.holes.map((hole, i) => i ? hole : { ...hole, radius: 4.25, split: true }).reverse() }));
  fs.copyFileSync(path.join(root, files.model), path.join(revisions, 'Bracket-B.step'));
  write(sourcePath, requirementText('0.5'));
  write('Process plan.md', '# Operation 17\n\nFinish the lower left mounting bore to the revised design diameter before final inspection.\n');
  write('Clearance.xlsx', workbook());
  write(files.execution, 'record,occurrence,kind,x,y,z,operation,start,end,parameter\n' +
    'OP-17,Bracket-001,hole,1.5,3,0.5,Finish bore,2026-01-05T09:00:01-05:00,2026-01-05T14:00:04.500Z,Nominal 8.5 mm\n');
  write(files.inspection, 'record,occurrence,kind,x,y,z,characteristic,measured,units,timestamp,result,run\n' +
    'QA-17,Bracket-001,hole,1.501,3,0.5,Diameter,8.51,mm,2026-01-05T14:12:01Z,Pass,OP-17\n');
  write(files.telemetry, 'record,occurrence,run,timestamp,parameter\n' +
    'T-01,Bracket-001,OP-17,2026-01-05T14:00:01Z,Load 18 percent\n' +
    'T-02,Bracket-001,OP-17,2026-01-05T14:00:04.500Z,Idle\n');
  write('Review.wav', fs.readFileSync(new URL('../test/fixtures/engineering-review.wav', import.meta.url)));
  const second = performance.now();
  timeline.capture(project.id, actor, { source: 'EXPLICIT_CHECKPOINT' });
  dependencies.ensureIndex(project.id);
  const transcript = importThreadAudio(dependencies, project.id, 'Review.wav', [
    { speaker: 'Reviewer', track: 1, startMs: 0, endMs: 1709, transcript: 'What changed on the bracket?' },
    { speaker: 'Designer', track: 1, startMs: 2209, endMs: 8359,
      transcript: 'Approve eight point five millimeters for the mounting hole. The coating needs an extra half millimeter of clearance.' },
  ], actor);
  indexingMs += performance.now() - second;
  const snapshotId = transcript.snapshot.id;
  const view = app.terminal.graph.digitalThread(project.id);
  const sources = dependencies.objectsAt(project.id, snapshotId);
  function select(file, predicate) {
    const objects = sources.filter(object => object.path === file && predicate(object));
    if (objects.length !== 1) throw new Error('Demo expected one source for ' + file + ', got ' + objects.length);
    return objects[0];
  }
  const sentence = item => item.metadata.excerptType === 'sentence';
  const requirement = select(sourcePath, sentence);
  const calculation = select('Clearance.xlsx', item => item.metadata.formula);
  const plan = select('Process plan.md', sentence);
  const hole = select(files.model, item => item.metadata.threadFeature?.diameter === 8.5);
  const decision = transcript.segments[1];
  const execution = select(files.execution, item => item.objectType === 'DATASET_ROW');
  const links = [
    { dependent: calculation, source: requirement, type: 'derived_from' },
    { dependent: hole, source: requirement, type: 'influenced_by' },
    { dependent: hole, source: calculation, type: 'derived_from' },
    { dependent: hole, source: decision, type: 'influenced_by' },
    { dependent: plan, source: hole, type: 'derived_from' },
    { dependent: execution, source: plan, type: 'generated_from' },
  ];
  const associationStart = performance.now();
  linkThread(dependencies, project.id, links);
  const observations = associateRecords(dependencies, project.id, { snapshotId, ...files, registration });
  const linkMs = performance.now() - associationStart;
  const comparison = view.compare(files.model, before, snapshotId);
  const editRequirement = () => {
    write(sourcePath, requirementText('0.6'));
    timeline.capture(project.id, actor, { source: 'EXPLICIT_CHECKPOINT' });
    dependencies.ensureIndex(project.id);
    return app.terminal.graph.digitalThread(project.id);
  };
  return { project, before, snapshotId, hole, requirement, decision, calculation, plan, execution, comparison,
    observations, indexingMs, linkMs, view, editRequirement };
}
