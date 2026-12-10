import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { buildModelPreview } from '../src/dependencies/model-preview.js';

const actor = { id: 'ai:landxml-overview-test', displayName: 'LandXML overview test', actorType: 'AI_AGENT' };

const CIVIL_SURVEY = Buffer.from([
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">',
  ' <Units><Metric linearUnit="meter" areaUnit="squareMeter" diameterUnit="millimeter"/></Units>',
  ' <Project name="Juniper Hub Site"/>',
  ' <Parcels name="Juniper Site"><Parcel name="Juniper Lot" area="1850.5"/></Parcels>',
  ' <Alignments name="Site Access"><Alignment name="Juniper Access Road" length="125.75"/></Alignments>',
  ' <PipeNetworks><PipeNetwork name="Storm"><Pipes>',
  '  <Pipe name="JH-P1" length="42.5"><CircPipe diameter="300"/></Pipe>',
  ' </Pipes><Structs><Struct name="JH-MH1" elevRim="101.2" elevSump="98.1"/></Structs></PipeNetwork></PipeNetworks>',
  '</LandXML>',
].join('\n'));
const SITE_PLAN = fs.readFileSync(new URL('./fixtures/drawings/juniper-site-plan.landxml', import.meta.url));

test('A whole LandXML file without coordinates reads as every property table it holds, in file order', async () => {
  // Act
  const preview = await buildModelPreview({ path: 'Survey.landxml', content: CIVIL_SURVEY });

  // Assert
  assert.equal(preview.kind, 'property-tables');
  assert.deepEqual(preview.tables.map((table) => table.title), ['Parcels', 'Alignments', 'Storm pipes', 'Storm structures']);
  const pipes = preview.tables.find((table) => table.title === 'Storm pipes');
  assert.deepEqual(pipes.headers, ['Pipe', 'Length', 'Diameter']);
  assert.deepEqual(pipes.rows, [['JH-P1', '42.5 m', '300 mm']]);
  const structures = preview.tables.find((table) => table.title === 'Storm structures');
  assert.deepEqual(structures.headers, ['Structure', 'Rim elevation', 'Sump elevation', 'Depth']);
  assert.deepEqual(structures.rows, [['JH-MH1', '101.2 m', '98.1 m', '3.1 m']]);
  assert.equal(preview.title, 'Juniper Hub Site');
  assert.ok(!JSON.stringify(preview).includes('<'), 'no XML markup reaches the viewer');
});

test('A whole LandXML file with coordinates draws as its plan with nothing selected', async () => {
  // Act
  const preview = await buildModelPreview({ path: 'Site.landxml', content: SITE_PLAN });

  // Assert
  assert.equal(preview.kind, 'model-plan');
  assert.ok(preview.elements.length > 0);
  assert.equal(preview.elements.some((element) => element.selected), false);
  assert.ok(preview.tables.length > 0, 'its property tables come with the plan');
});

test('A LandXML export saved as .xml is drawn the same way, and other XML is left alone', async () => {
  // Act
  const civil = await buildModelPreview({ path: 'Civil-Export.xml', content: CIVIL_SURVEY });
  const feed = await buildModelPreview({ path: 'feed.xml', content: Buffer.from('<rss><channel><title>News</title></channel></rss>') });

  // Assert
  assert.equal(civil.kind, 'property-tables');
  assert.equal(feed, null);
});

test('The snapshot preview route serves a LandXML file whole, as The Loop review card asks for it', { timeout: 60000 }, async (t) => {
  // Arrange
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-landxml-overview-'));
  const root = path.join(directory, 'Civil');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'Survey.landxml'), CIVIL_SURVEY);
  const app = createApplication({ dataDir: path.join(directory, 'history'), watchProjects: false });
  t.after(async () => { await app.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const { project, snapshot } = app.timeline.importProject(root, actor, { watch: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  // Act
  const response = await fetch(`${base}/api/snapshots/${snapshot?.id ?? app.timeline.getProject(project.id).currentSnapshotId}/preview?path=Survey.landxml`);
  const { preview } = await response.json();

  // Assert
  assert.equal(response.status, 200);
  assert.equal(preview.kind, 'property-tables');
  assert.equal(preview.tables.length, 4);
});
