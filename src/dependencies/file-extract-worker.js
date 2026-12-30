// Extracts source objects from heavy file formats (PDF, STEP, IFC, DXF,
// LandXML, DOCX, PPTX) on a worker thread so indexing never stalls live
// keystroke predictions or Loop requests.

import { parentPort } from 'node:worker_threads';
import { extractDrawingDocumentServed } from './drawing-extraction.js';
import { objectsFromFile } from './file-objects.js';
import { slideSignatures } from './deck-parts.js';

parentPort.on('message', async ({ id, file, buffer, cachedSlides }) => {
  try {
    let problem = null;
    const report = (code, reason) => { problem ??= { code, reason }; };
    let slideCache = null;
    const newSlides = [];
    if (cachedSlides) {
      const known = new Map(cachedSlides);
      slideCache = {
        signatures: (zip) => new Map((slideSignatures(zip) ?? []).map(({ part, signature }) => [part, signature])),
        get: (signature) => known.get(signature),
        set: (signature, reading) => {
          known.set(signature, reading);
          newSlides.push([signature, reading]);
        },
      };
    }
    const bytes = Buffer.from(buffer);
    const drawing = file.fileType === 'pdf' ? await extractDrawingDocumentServed(bytes) : null;
    let pdfText = null;
    const objects = objectsFromFile(file, bytes, report, { slideCache, drawing, keepText: (text) => { pdfText = text; } });
    parentPort.postMessage({ id, objects, problem, newSlides, pdfText });
  } catch (error) {
    parentPort.postMessage({ id, error: error?.message ?? 'File extraction failed.' });
  }
});
