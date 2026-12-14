// What writers run as a command line tool once per prompt have in common
// (Claude Code in claude.js, the Copilot CLI in copilot.js): starting the
// tool with the prompt on stdin or in its arguments, reading its answer one JSON line at a time,
// stopping it, and telling the answer from what the model said before
// looking something up.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { sanitizedChildEnv } from '../secrets.js';
import { WriterError } from './codex.js';

// Words said before a tool call ("Let me look that up") are not the answer.
// A message's words are held until they pass this length or the message ends without a tool call.
const COMMENTARY_CHARACTERS = 160;
const NODE_SCRIPT = /\.(c|m)?js$/;

export const stopped = () => new WriterError('Stopped.', { code: 'writer-stopped' });
export const lastLine = (text) => text.trim().split('\n').at(-1)?.trim() ?? '';

/** The first line's worth of a file, read without reading the rest: Claude Code is a large binary. */
function opening(file) {
  let descriptor;
  try {
    descriptor = fs.openSync(file, 'r');
    const start = Buffer.alloc(64);
    return start.subarray(0, fs.readSync(descriptor, start, 0, start.length, 0)).toString('latin1');
  } catch {
    return '';
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

/**
 * How to start the tool at `file`. A Node script (npm installs the Copilot CLI's
 * launcher as one) runs on this server's own Node, since the Mac app's server may have
 * no `node` on its PATH for the script's first line to find.
 */
export function commandFor(file) {
  let real = file;
  try { real = fs.realpathSync(file); } catch { return { command: file, prefix: [] }; }
  if (NODE_SCRIPT.test(real)) return { command: process.execPath, prefix: [real] };
  if (/^#!.*\bnode\b/.test(opening(real))) return { command: process.execPath, prefix: [real] };
  return { command: file, prefix: [] };
}

/** An answer read from a stream: words given to `onText`, words said before a tool call dropped. */
export class HeldAnswer {
  constructor(onText) {
    this.onText = onText;
    this.held = '';
    this.flowing = false;
  }

  /** A new message from the model begins: its first words are held again. */
  begin() {
    this.held = '';
    this.flowing = false;
  }

  /** The model called a tool: what it said just before is dropped. */
  toolCalled() {
    this.held = '';
  }

  text(words) {
    if (this.flowing) { this.onText(words); return; }
    this.held += words;
    if (this.held.length > COMMENTARY_CHARACTERS) this.end();
  }

  /** The message ended without a tool call: what was held is the answer. */
  end() {
    if (this.held) this.onText(this.held);
    this.held = '';
    this.flowing = true;
  }
}

/**
 * Runs `file` with `args`, `input` on stdin, and each JSON line of its output
 * given to `onMessage`. Resolves when it exits with how it went; `signal`
 * stops it, and so does closing every child in `children`.
 */
export function runCli({ file, args, cwd, env = sanitizedChildEnv(), input, onMessage, signal, children }) {
  const { command, prefix } = commandFor(file);
  const safeEnv = sanitizedChildEnv({}, env);
  return new Promise((resolve) => {
    const child = spawn(command, [...prefix, ...args], { cwd, env: safeEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    children.add(child);
    let stderr = '';
    let heard = false;
    let halted = false;
    let failure = null;
    const halt = () => { halted = true; child.kill(); };
    signal?.addEventListener('abort', halt, { once: true });
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-2000); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    createInterface({ input: child.stdout }).on('line', (text) => {
      heard = true;
      let message;
      try { message = JSON.parse(text); } catch { return; }
      if (message && typeof message === 'object') onMessage(message);
    });
    child.once('error', (error) => { failure = error; });
    child.once('close', (code) => {
      children.delete(child);
      signal?.removeEventListener('abort', halt);
      resolve({ code, stderr, heard, halted, failure });
    });
  });
}
