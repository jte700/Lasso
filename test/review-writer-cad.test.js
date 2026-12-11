import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { extractLandXmlDocument } from '../src/dependencies/landxml-extraction.js';
import { extractDxfDocument } from '../src/dependencies/dxf-extraction.js';
import { extractIfcDocument } from '../src/dependencies/ifc-extraction.js';
import { extractStepDocument } from '../src/dependencies/step-extraction.js';
import { writeDxf } from '../src/review/dxf-edit.js';
import { stepString, writeStep } from '../src/review/step-edit.js';
import { stepReal, writeIfc } from '../src/review/ifc-edit.js';
import { writeLandXml } from '../src/review/landxml-edit.js';
import { checkWritten } from '../src/review/read-back.js';

const LANDXML = fs.readFileSync(new URL('./fixtures/drawings/juniper-site-plan.landxml', import.meta.url));
const LANDXML_FILE = { projectFileId: 'f', path: 'site.landxml', fileType: 'xml', contentHash: 'h' };

const annotationsOf = (bytes) => extractLandXmlDocument(bytes).pages[0].annotations;
const landXmlEdit = (label, after) => {
  const annotation = annotationsOf(LANDXML).find((item) => item.label === label);
  return { label, before: annotation.value, after, spot: { elementId: annotation.elementId, property: annotation.propertyName } };
};
test('A LandXML value stated in an attribute is rewritten there and nothing else in the file changes', () => {
  // Arrange
  const edit = landXmlEdit('Parcel Juniper Lot area', '1,862.25 m²');

  // Act
  const written = writeLandXml(LANDXML, LANDXML_FILE, edit);

  // Assert
  assert.match(written.toString(), /<Parcel name="Juniper Lot" area="1862.25">/);
  assert.equal(written.toString(), LANDXML.toString().replace('area="1850.5"', 'area="1862.25"'), 'nothing else in the file changed');
  assert.equal(annotationsOf(written).find((item) => item.label === 'Parcel Juniper Lot area').value, '1862.25 m²');
  assert.doesNotThrow(() => checkWritten(LANDXML_FILE, LANDXML, written, edit));
});

test('A LandXML station typed as a plan labels it is written in the file’s unit', () => {
  // Arrange
  const edit = landXmlEdit('Alignment Juniper Access Road start station', '0+012.50');

  // Act
  const written = writeLandXml(LANDXML, LANDXML_FILE, edit);

  // Assert
  assert.match(written.toString(), /<Alignment name="Juniper Access Road" length="125.75" staStart="12.5">/);
});

test('A value LandXML states in an element’s text is rewritten in its place among the numbers there', () => {
  // Arrange
  const point = annotationsOf(LANDXML).find((item) => /101/.test(item.label) && /elevation/i.test(item.label));
  const edit = { label: point.label, before: point.value, after: '100.5', spot: { elementId: point.elementId, property: point.propertyName } };

  // Act
  const written = writeLandXml(LANDXML, LANDXML_FILE, edit);

  // Assert
  assert.match(written.toString(), /<CgPoint name="101" desc="TOP OF CURB">5000.000 1000.000 100.5<\/CgPoint>/);
});

test('A LandXML value Lasso works out, or one typed in another unit, is refused', () => {
  // Arrange
  const derived = annotationsOf(LANDXML).find((item) => item.measurementBasis !== 'model-property');
  const area = landXmlEdit('Parcel Juniper Lot area', '2 ha');

  // Act and Assert
  assert.ok(derived, 'the fixture has a worked-out value');
  assert.throws(() => writeLandXml(LANDXML, LANDXML_FILE, { label: derived.label, before: derived.value, after: '2', spot: { elementId: derived.elementId, property: derived.propertyName } }), /works this value out/);
  assert.throws(() => writeLandXml(LANDXML, LANDXML_FILE, area), /Write the new value in m²/);
});

const IFC = fs.readFileSync(new URL('./fixtures/drawings/AC20-FZK-Haus.ifc', import.meta.url));
const IFC_FILE = { projectFileId: 'f', path: 'haus.ifc', fileType: 'ifc', contentHash: 'h' };
const ifcAnnotations = (bytes) => extractIfcDocument(bytes).pages[0].annotations;

test('An IFC property is rewritten in its own record, in the model’s unit, and only it reads differently', () => {
  // Arrange
  const area = ifcAnnotations(IFC).find((item) => item.label === 'Projekt-FZK-Haus Gross Area Planned');
  const edit = { label: area.label, before: area.value, after: '300.5', spot: { elementId: area.elementId, property: area.propertyName } };

  // Act
  const written = writeIfc(IFC, IFC_FILE, edit);

  // Assert
  assert.equal(ifcAnnotations(written).find((item) => item.label === area.label).value, '300.5 m²');
  const record = written.toString().match(new RegExp(`${area.propertyStepId}=[^;]*;`))[0];
  assert.match(record, /IFCAREAMEASURE\(300\.5\)/);
  assert.equal(written.length - IFC.length, '300.5'.length - IFC.toString().match(new RegExp(`${area.propertyStepId}=[^;]*IFCAREAMEASURE\\(([^)]*)\\)`))[1].length);
  assert.doesNotThrow(() => checkWritten(IFC_FILE, IFC, written, edit));
});

test('An IFC quantity is rewritten as a STEP real', () => {
  // Arrange
  const quantity = ifcAnnotations(IFC).find((item) => item.propertySet === 'BaseQuantities' && item.numericValue > 0);
  const edit = { label: quantity.label, before: quantity.value, after: '12', spot: { elementId: quantity.elementId, property: quantity.propertyName } };

  // Act
  const written = writeIfc(IFC, IFC_FILE, edit);

  // Assert
  const record = written.toString().match(new RegExp(`${quantity.propertyStepId}=[^;]*;`))[0];
  assert.match(record, /,12\.(?:,|\))/, record);
  assert.equal(stepReal(1.5e-7), '1.5E-7');
  assert.equal(stepReal(290), '290.');
});

const DXF = fs.readFileSync(new URL('./fixtures/drawings/cedar-lane-residence-realistic.dxf', import.meta.url));
const DXF_FILE = { projectFileId: 'f', path: 'cedar.dxf', fileType: 'dxf', contentHash: 'h' };
const dxfAnnotations = (bytes) => extractDxfDocument(bytes).pages[0].annotations;

test('A DXF label is rewritten in its own entity, and the room it names is renamed with it', () => {
  // Arrange
  const label = dxfAnnotations(DXF).find((item) => item.value === 'KITCHEN / DINING 101');
  const edit = { label: label.label, before: label.value, after: 'KITCHEN 101', spot: { elementId: label.elementId, property: 'Text' } };

  // Act
  const written = writeDxf(DXF, DXF_FILE, edit);

  // Assert
  assert.equal(written.toString(), DXF.toString().replace(/(\n *1\r?\n)KITCHEN \/ DINING 101(\r?\n)/, '$1KITCHEN 101$2'), 'only the words changed');
  assert.ok(dxfAnnotations(written).some((item) => item.kind === 'area' && item.label === 'KITCHEN 101'));
  assert.doesNotThrow(() => checkWritten(DXF_FILE, DXF, written, edit));
});

test('A DXF area is refused, since it is worked out from the drawing’s lines', () => {
  // Arrange
  const area = dxfAnnotations(DXF).find((item) => item.kind === 'area');

  // Act and Assert
  assert.throws(() => writeDxf(DXF, DXF_FILE, { label: area.label, before: area.value, after: '20 m²', spot: { elementId: area.elementId, property: 'Area' } }), /works out areas/);
});

const STEP = fs.readFileSync(new URL('./fixtures/drawings/nist_ctc_01_asme1_rd.stp', import.meta.url));
const STEP_FILE = { projectFileId: 'f', path: 'part.stp', fileType: 'step', contentHash: 'h' };
const stepAnnotations = (bytes) => extractStepDocument(bytes).pages[0].annotations;

test('A STEP part is renamed in its PRODUCT record, and its sizes read as before under the new name', () => {
  // Arrange
  const name = stepAnnotations(STEP).find((item) => item.propertyName === 'Name');
  const edit = { label: name.label, before: name.value, after: "Test plate 1 (Teo's)", spot: { elementId: name.elementId, property: 'Name' } };

  // Act
  const written = writeStep(STEP, STEP_FILE, edit);

  // Assert
  assert.match(written.toString().match(new RegExp(`${name.stepId}\\s*=\\s*PRODUCT\\s*\\([^;]*;`))[0], /'Test plate 1 \(Teo''s\)'/);
  const after = stepAnnotations(written);
  assert.equal(after.find((item) => item.propertyName === 'Name').value, "Test plate 1 (Teo's)");
  assert.deepEqual(after.filter((item) => item.propertyName !== 'Name').map((item) => item.value),
    stepAnnotations(STEP).filter((item) => item.propertyName !== 'Name').map((item) => item.value));
  assert.doesNotThrow(() => checkWritten(STEP_FILE, STEP, written, edit));
});

test('A STEP size is refused, since it is measured from the solid', () => {
  // Arrange
  const size = stepAnnotations(STEP).find((item) => item.kind === 'length');

  // Act and Assert
  assert.throws(() => writeStep(STEP, STEP_FILE, { label: size.label, before: size.value, after: '810 mm', spot: { elementId: size.elementId, property: size.propertyName } }), /solid geometry/);
  assert.equal(stepString('Ø35'), "'\\X2\\00D8\\X0\\35'");
});

test('A review lists which parts of a drawing can be written: stated values and labels, not worked-out sizes or the whole model', async () => {
  // Arrange
  const { fileSpots } = await import('../src/review/spots.js');
  const part = (id, objectType, measurementBasis) => ({
    id, path: 'plan.dxf', objectType, label: id, valueText: '1', anchor: { kind: 'cad-property' }, metadata: { measurementBasis },
  });
  const objects = [
    part('stated', 'DRAWING_ANNOTATION', 'model-property'),
    part('label', 'DRAWING_ANNOTATION', 'model-text'),
    part('area', 'DRAWING_ANNOTATION', 'geometry'),
    part('depth', 'DRAWING_ANNOTATION', 'computed-from-elevations'),
    part('model', 'DRAWING', undefined),
  ];

  // Act
  const editable = Object.fromEntries(fileSpots(objects, 'plan.dxf').map((spot) => [spot.objectId, spot.editable]));

  // Assert
  assert.deepEqual(editable, { stated: true, label: true, area: false, depth: false, model: false });
});

test('A DXF label is named by what it is and its layer, not by its handle', () => {
  // Act
  const label = dxfAnnotations(DXF).find((item) => item.value === 'KITCHEN / DINING 101');

  // Assert
  assert.match(label.label, /^Text( on \S+)?$/);
  assert.ok(!label.label.includes(label.elementId), 'the handle stays its key');
});
