#!/usr/bin/env node
// Claude Code runs this on its hooks (installed by `lasso hooks install`), as
// do Codex, Gemini CLI, Antigravity, Cursor and Copilot CLI, each with
// `--agent <tool>` so its payload is read its way (`ai-hook-events.js`):
// before and after each file edit and command, and on each prompt. It writes
// one line per event to a spool beside the Lasso library, which Lasso reads
// to know which words the AI wrote: for a file edit, the file's text before
// and after; for a command, when it ran; for a prompt, its words. It reads
// only the folders Lasso follows, never blocks the tool (it always exits 0),
// and does nothing when there is no Lasso library on this computer.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hookCall } from './ai-hook-events.js';
import { HOOK_AGENTS, creditFor } from '../provenance/ai-agents.js';

const LONGEST_FILE = 4 * 1024 * 1024;
/** A spool this large is left alone: Lasso has not read it for a long while. */
const LARGEST_SPOOL = 64 * 1024 * 1024;
const TRANSCRIPT_TAIL = 256 * 1024;

/** The library a hook writes beside: LASSO_DATA_DIR, else the Mac or Windows app's; null when there is none. */
export function libraryFolder(env = process.env, home = os.homedir(), platform = process.platform) {
  const named = env.LASSO_DATA_DIR ?? env.COLAB_DRY_DATA_DIR;
  const candidates = named ? [path.resolve(named)] : [
    platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Lasso', 'data') : null,
    platform === 'win32' && env.APPDATA ? path.join(env.APPDATA, 'Lasso', 'data') : null,
  ].filter(Boolean);
  return candidates.find((folder) => fs.existsSync(path.join(folder, 'timeline.sqlite'))) ?? null;
}

/** The folders Lasso follows, read from its library without changing it. */
async function followedFolders(library) {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(library, 'timeline.sqlite'), { readOnly: true });
    try {
      return db.prepare('SELECT root_path FROM projects').all().map((row) => {
        try { return fs.realpathSync(row.root_path); } catch { return path.resolve(row.root_path); }
      });
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

/** A file's text and hash: '' for a file not there yet, null text for one too large or not text. */
function fileNow(file) {
  let bytes;
  try { bytes = fs.readFileSync(file); } catch (error) { return error.code === 'ENOENT' ? { text: '', hash: null } : null; }
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  if (bytes.length > LONGEST_FILE || bytes.subarray(0, 8192).includes(0)) return { text: null, hash };
  return { text: bytes.toString('utf8'), hash };
}

/** The model the session's last answer came from, read from the end of its transcript. */
function modelOf(transcript) {
  if (typeof transcript !== 'string' || !transcript) return null;
  try {
    const handle = fs.openSync(transcript, 'r');
    try {
      const size = fs.fstatSync(handle).size;
      const length = Math.min(size, TRANSCRIPT_TAIL);
      const buffer = Buffer.alloc(length);
      fs.readSync(handle, buffer, 0, length, size - length);
      const found = [...buffer.toString('utf8').matchAll(/"model"\s*:\s*"([^"]{3,80})"/g)];
      return found.at(-1)?.[1] ?? null;
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return null;
  }
}

/**
 * The spool lines one hook event writes, as `agent`'s tool sent it (Claude
 * Code's when none is named): a prompt, or a file edit's start or finish
 * (one line per file Lasso follows), or a command's. Empty when the event
 * concerns nothing Lasso follows.
 */
export async function spoolLines(input, { library, agent = 'claude', now = new Date() }) {
  const known = HOOK_AGENTS[agent] ? agent : 'claude';
  const call = hookCall(input, { now });
  if (!call) return [];
  const model = call.model ?? (call.phase === 'post' ? null : modelOf(call.transcript));
  const base = { v: 1, at: now.toISOString(), agent: creditFor(known, model), tool: HOOK_AGENTS[known].tool, session: call.session };
  if (call.phase === 'prompt') return [{ ...base, event: 'prompt', prompt: call.prompt.slice(0, 4000), model }];
  if (call.toolName === 'Bash') {
    return [{ ...base, event: call.phase, key: call.key, toolName: 'Bash', model, cwd: call.cwd ?? null,
      command: call.command == null ? undefined : call.command.slice(0, 4000), startedAt: call.startedAt ?? undefined }];
  }
  const folders = await followedFolders(library);
  const lines = [];
  for (const named of call.paths) {
    let file = path.resolve(call.cwd ?? process.cwd(), named);
    try { file = fs.realpathSync(file); } catch { /* not written yet */ }
    if (!folders.some((root) => file.startsWith(`${root}${path.sep}`))) continue;
    const current = fileNow(file);
    if (!current) continue;
    // A patch naming several files is one call; each file's start and finish pair by the file.
    const key = call.paths.length > 1 ? `${call.key}:${file}` : call.key;
    lines.push({ ...base, event: call.phase, key, toolName: call.toolName, model, path: file, text: current.text, hash: current.hash });
  }
  return lines;
}

/** The first spool line one hook event writes, or null: Claude Code's hook, as it was first written. */
export async function spoolLine(input, options) {
  return (await spoolLines(input, options))[0] ?? null;
}

/**
 * What the hook prints for `agent`'s tool so the action goes on unchanged:
 * nothing where silence is the default, an empty JSON object where the tool
 * reads stdout as JSON, and Cursor's go-ahead for a prompt.
 */
export function hookReply(agent, eventName) {
  if (agent === 'cursor') return String(eventName).toLowerCase() === 'beforesubmitprompt' ? '{"continue":true}' : '{}';
  return agent === 'gemini' || agent === 'antigravity' ? '{}' : '';
}

/** Appends a line to the spool, as one write. */
export function appendToSpool(library, line) {
  const folder = path.join(library, 'ai-hooks');
  fs.mkdirSync(folder, { recursive: true });
  const spool = path.join(folder, 'spool.jsonl');
  try { if (fs.statSync(spool).size > LARGEST_SPOOL) return false; } catch { /* none yet */ }
  fs.appendFileSync(spool, `${JSON.stringify(line)}\n`);
  return true;
}

async function readInput(stdin) {
  const chunks = [];
  for await (const chunk of stdin) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

/** The tool a hook was installed for, from its `--agent <key>` argument. */
export function agentArgument(argv = process.argv) {
  const at = argv.indexOf('--agent');
  return at !== -1 && HOOK_AGENTS[argv[at + 1]] ? argv[at + 1] : 'claude';
}

export async function runHook({ stdin = process.stdin, stdout = process.stdout, env = process.env, agent = agentArgument() } = {}) {
  let eventName = '';
  try {
    const input = await readInput(stdin);
    eventName = input?.hook_event_name ?? input?.hookEventName ?? '';
    const library = libraryFolder(env);
    if (library) for (const line of await spoolLines(input, { library, agent })) appendToSpool(library, line);
  } catch {
    // A hook that fails must not stop the AI's tool; the edit simply goes unrecorded.
  }
  // Always the answer that lets the action go on as it would have: Lasso's hook never approves or blocks anything.
  const reply = hookReply(agent, eventName);
  if (reply) stdout.write(reply);
  return 0;
}

const isEntryPoint = process.argv[1] && (() => {
  try { return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]); } catch { return false; }
})();
if (isEntryPoint) runHook().then((code) => process.exit(code));
