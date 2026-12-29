// Keeps the Mac's PDF reader (scripts/extract-drawing-layout.swift) started
// between PDFs. Starting PDFKit takes about 50 ms and reading a short PDF one
// or two, so a folder of them is read with one start instead of one each.
//
// Only worker threads use it: they can wait for an answer without holding up
// the server. The reader ends a moment after its last PDF, and by itself when
// the thread that started it does, because its input then ends (one stuck on
// a PDF, after a minute).

import { spawn } from 'node:child_process';

// Shorter than a parked worker's own wait (file-extract-pool.js), so the
// reader has ended before its worker is stopped.
const IDLE_MS = 1_500;
const NEWLINE = 0x0a;

let reader = null;
// A reader from before `--serve`, by path: it takes the word for a PDF's path.
const cannotServe = new Set();

function startReader(executable, pageLimit) {
  const child = spawn(executable, ['--serve', String(pageLimit)], { stdio: ['pipe', 'pipe', 'ignore'] });
  const started = { child, executable, pageLimit, chunks: [], bytes: 0, serving: false, stopped: false, ask: null, idle: null };
  const finish = (answer) => {
    const { ask } = started;
    started.ask = null;
    ask?.(answer);
  };
  started.stop = () => {
    clearTimeout(started.idle);
    if (reader === started) reader = null;
    started.stopped = true;
    child.kill('SIGKILL');
    finish(null);
  };
  child.stdout.on('data', (chunk) => {
    let rest = chunk;
    for (let end = rest.indexOf(NEWLINE); end >= 0; end = rest.indexOf(NEWLINE)) {
      if (started.bytes + end > started.maxOutput) { started.stop(); return; }
      const line = Buffer.concat([...started.chunks, rest.subarray(0, end)]).toString('utf8');
      started.chunks = [];
      started.bytes = 0;
      rest = rest.subarray(end + 1);
      if (started.serving) finish(line);
      else started.serving = line === '{"serving":true}';
    }
    if (!rest.length) return;
    started.chunks.push(rest);
    started.bytes += rest.length;
    if (started.bytes > started.maxOutput) started.stop();
  });
  // It ended without being asked to: an older reader, or a PDF that crashed it.
  const ended = () => {
    if (!started.serving && !started.stopped) cannotServe.add(executable);
    started.stop();
  };
  child.on('error', ended);
  child.on('close', ended);
  child.stdin.on('error', () => { /* `close` says so too */ });
  return started;
}

/**
 * What the reader says of the PDF at `input`, shaped like a spawnSync result,
 * or null when it could not be asked, for the caller to start one of its own.
 */
export function servedLayout(executable, input, pageLimit, { timeoutMs, maxOutput }) {
  // A path is one line: one that holds a line break would be answered twice.
  if (cannotServe.has(executable) || reader?.ask || /[\r\n]/.test(input)) return Promise.resolve(null);
  if (reader && (reader.executable !== executable || reader.pageLimit !== pageLimit)) stopReader();
  reader ??= startReader(executable, pageLimit);
  const asked = reader;
  asked.maxOutput = maxOutput;
  clearTimeout(asked.idle);
  return new Promise((resolve) => {
    const limit = setTimeout(() => {
      asked.ask = null;
      asked.stop();
      // Asking a second reader would only take as long again.
      resolve({ error: new Error(`spawnSync ${executable} ETIMEDOUT`) });
    }, timeoutMs);
    asked.ask = (line) => {
      clearTimeout(limit);
      if (line !== null) asked.idle = setTimeout(stopReader, IDLE_MS);
      resolve(line === null ? null : { stdout: line, status: 0 });
    };
    asked.child.stdin.write(`${input}\n`);
  });
}

/** Ends the reader once it has nothing to read; the next PDF starts another. */
export function stopReader() {
  if (!reader || reader.ask) return;
  clearTimeout(reader.idle);
  reader.child.stdin.end();
  reader = null;
}
