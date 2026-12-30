// Reuses a small idle-expiring worker for heavy file extraction (PDF, CAD,
// LandXML, DOCX, PPTX) gated by the shared worker pool so a folder full of
// documents never cold-boots one V8 isolate per file or starves the main thread.

import { Worker } from 'node:worker_threads';
import { pooled } from '../worker-pool.js';

const WORKER_URL = new URL('./file-extract-worker.js', import.meta.url);
const WORKER_MEMORY_MB = 512;
const IDLE_WORKER_MS = 3_000;
const MAX_IDLE_WORKERS = 2;

const idleWorkers = [];
let nextId = 1;

function parkWorker(worker) {
  if (idleWorkers.length >= MAX_IDLE_WORKERS) {
    void worker.terminate();
    return;
  }
  worker.unref();
  const entry = { worker, timer: null };
  entry.timer = setTimeout(() => {
    const index = idleWorkers.indexOf(entry);
    if (index >= 0) idleWorkers.splice(index, 1);
    void worker.terminate();
  }, IDLE_WORKER_MS);
  entry.timer.unref?.();
  idleWorkers.push(entry);
}

function takeWorker() {
  const entry = idleWorkers.pop();
  if (entry) {
    clearTimeout(entry.timer);
    return entry.worker;
  }
  const worker = new Worker(WORKER_URL, {
    resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB },
  });
  worker.unref();
  return worker;
}

/**
 * Extracts objects for `file` off the main thread under `worker-pool`'s turn
 * limit. Returns `{ objects, problem, newSlides, pdfText }`, or `null` if the
 * worker failed so the caller can decide how to handle it. `pdfText` is a PDF's
 * text as `objectsFromFile` gives it to `keepText`, null for other files.
 */
export function extractFileOffThread(file, buffer, { cachedSlides = null } = {}) {
  return pooled(({ signal, heard }) => new Promise((resolve, reject) => {
    const worker = takeWorker();
    const id = nextId++;
    let settled = false;
    const cleanup = () => {
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
      signal.removeEventListener('abort', onAbort);
    };
    const onMessage = (message) => {
      if (message?.id !== id) return;
      heard();
      if (settled) return;
      settled = true;
      cleanup();
      parkWorker(worker);
      if (message.error) reject(new Error(message.error));
      else resolve({ objects: message.objects, problem: message.problem, newSlides: message.newSlides ?? [], pdfText: message.pdfText ?? null });
    };
    const onError = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate();
      reject(error);
    };
    const onExit = (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`The file reader stopped (${code}).`));
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate();
      reject(signal.reason);
    };
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    signal.addEventListener('abort', onAbort, { once: true });
    // Copy into a plain Uint8Array view so Buffer pool slabs are never transferred or detached.
    const view = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    worker.postMessage({ id, file, buffer: view, cachedSlides });
  }));
}
