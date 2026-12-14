// Extracts source objects from heavy file formats (PDF, STEP, IFC, DXF,
// LandXML, DOCX, PPTX) on a worker thread so indexing never stalls live
// keystroke predictions or Loop requests.

import { parentPort } from 'node:worker_threads';
import { objectsFromFile } from './file-objects.js';
import { slideSignatures } from './deck-parts.js';

parentPort.on('message', ({ id, file, buffer, cachedSlides }) => {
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
    const objects = objectsFromFile(file, Buffer.from(buffer), report, { slideCache });
    parentPort.postMessage({ id, objects, problem, newSlides });
  } catch (error) {
    parentPort.postMessage({ id, error: error?.message ?? 'File extraction failed.' });
  }
});
