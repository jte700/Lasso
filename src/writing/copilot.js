// GitHub Copilot as a writer, through GitHub's Copilot CLI signed in with the
// person's own GitHub account (its own sign-in, or the GitHub CLI's), so each
// prompt counts against their Copilot plan and Lasso holds no key. Each prompt
// runs `copilot -p` once, reading the answer as JSON events. The CLI is
// started as a writer and nothing more: its only tools are Lasso's lookups,
// lent to that one run over HTTP (tool-endpoint.js); its built-in MCP
// servers, the person's own MCP servers and plugins, and their custom
// instructions are left out; nothing is synced to GitHub. Copilot keeps its
// own system prompt, so Lasso's instructions open the prompt itself. The CLI
// keeps each run as a session of its own, named "Lasso".

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizedChildEnv } from '../secrets.js';
import { HeldAnswer, lastLine, runCli, stopped } from './cli-writer.js';
import { runnable, WriterError } from './codex.js';

const SESSION_NAME = 'Lasso';
const SIGNED_OUT = /no authentication information|not (signed|logged) in|\/login|gh auth login|bad credentials|\b401\b/i;
const SIGN_IN = 'Copilot is not signed in. Run copilot in Terminal and type /login, then try again.';

/**
 * Where the Copilot CLI is: LASSO_COPILOT_PATH, or one installed on the PATH
 * or where its installer, Homebrew and npm put it. Null when there is none.
 */
export function findCopilot({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env.LASSO_COPILOT_PATH) return runnable(env.LASSO_COPILOT_PATH) ? env.LASSO_COPILOT_PATH : null;
  const names = platform === 'win32' ? ['copilot.exe', 'copilot.cmd'] : ['copilot'];
  const onPath = String(env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const usual = platform === 'win32' ? [] : [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin',
    path.join(home, '.npm-global', 'bin')];
  return [...onPath, ...usual].flatMap((directory) => names.map((name) => path.join(directory, name))).find(runnable) ?? null;
}

/** JSON that may hold comments and trailing commas, as Copilot's own files may. Null when it cannot be read. */
function looseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(text.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/,(\s*[}\]])/g, '$1'));
    } catch {
      return null;
    }
  }
}

/** The names of the MCP servers the person set up for Copilot, so a writer run can leave them off. */
export function ownMcpServers({ env = process.env, home = os.homedir() } = {}) {
  const folder = env.COPILOT_HOME || path.join(home, '.copilot');
  let text;
  try { text = fs.readFileSync(path.join(folder, 'mcp-config.json'), 'utf8'); } catch { return []; }
  const servers = looseJson(text)?.mcpServers;
  return servers && typeof servers === 'object' ? Object.keys(servers).filter((name) => name !== 'lasso') : [];
}

/** The prompt Copilot is given: Lasso's instructions, then the person's request. */
export function copilotPrompt(instructions, prompt) {
  return `${instructions}\n\n---\nThe user's request:\n\n${prompt}`;
}

/** The Copilot CLI's JSON events read into `answer`, a HeldAnswer. */
function readEvent(answer, event) {
  const data = event.data ?? {};
  if (event.type === 'assistant.message_start') answer.begin();
  else if (event.type === 'assistant.message_delta') answer.text(String(data.deltaContent ?? ''));
  else if (event.type === 'tool.execution_start') answer.toolCalled();
  else if (event.type === 'assistant.message') {
    if (Array.isArray(data.toolRequests) && data.toolRequests.length) answer.toolCalled();
    else answer.end();
  }
}

export class CopilotWriter {
  /**
   * @param {{ copilotPath?: string|null, workingDirectory: string, model?: string|null,
   *   endpoint: import('./tool-endpoint.js').WriterToolEndpoint, origin: () => string, home?: string }} options
   *   `workingDirectory` is an empty folder the CLI is started in; `origin()` is this server's address.
   *   With no `model`, Copilot picks one from the person's plan.
   */
  constructor({ copilotPath = null, workingDirectory, model = null, endpoint, origin, home = os.homedir() }) {
    this.copilotPath = copilotPath;
    this.workingDirectory = workingDirectory;
    this.model = model;
    this.endpoint = endpoint;
    this.origin = origin;
    this.home = home;
    this.children = new Set();
    this.closed = false;
  }

  /** The Copilot CLI to run: the one this was given, else the one found. Null when neither can be run. */
  located() {
    return this.copilotPath ? (runnable(this.copilotPath) ? this.copilotPath : null) : findCopilot({ home: this.home });
  }

  /** Whether a Copilot CLI to run was found; nothing is started. */
  get installed() {
    return this.located() !== null;
  }

  /** The CLI does not say the person's plan before a prompt. */
  get plan() {
    return null;
  }

  /** Resolves once the CLI is found; whether it is signed in shows at the first prompt. */
  async ready() {
    if (this.closed) throw stopped();
    if (!this.located()) {
      throw new WriterError('Copilot is not set up on this computer. Install the GitHub Copilot CLI and sign in to it.', { code: 'writer-missing' });
    }
  }

  /** Nothing is kept running between prompts. */
  restAfterUse() {}

  /** Writes an answer to `prompt`, as CodexAppServer.write does. */
  async write({ instructions, tools = [], prompt, onText, callTool, onTool = () => {}, signal }) {
    await this.ready();
    if (signal?.aborted) throw stopped();
    const lent = this.endpoint.lend({ tools, callTool: (name, input) => { onTool(name, input); return callTool(name, input); } });
    try {
      fs.mkdirSync(this.workingDirectory, { recursive: true });
      await this.run({ url: `${this.origin()}${lent.path}`, tools, prompt: copilotPrompt(instructions, prompt), onText, signal });
    } finally {
      lent.close();
    }
  }

  args({ url, tools, prompt }) {
    const servers = { mcpServers: { lasso: { type: 'http', url, tools: tools.map((tool) => tool.name) } } };
    return ['-p', prompt, '--output-format', 'json', '--stream', 'on', '--additional-mcp-config', JSON.stringify(servers),
      '--available-tools', ...tools.map((tool) => `lasso-${tool.name}`), '--allow-tool', 'lasso',
      '--disable-builtin-mcps', ...ownMcpServers({ home: this.home }).flatMap((name) => ['--disable-mcp-server', name]),
      '--no-custom-instructions', '--no-ask-user', '--sync-session=off', '--no-auto-update', '--no-color', '-n', SESSION_NAME,
      ...(this.model ? ['--model', this.model] : [])];
  }

  async run({ url, tools, prompt, onText, signal }) {
    const copilot = this.located();
    if (!copilot) throw new WriterError('Copilot is not set up on this computer.', { code: 'writer-missing' });
    const answer = new HeldAnswer(onText);
    let result = null;
    let error = null;
    // Plugins are found only where Lasso names them, which is nowhere; strip all host secrets.
    const env = sanitizedChildEnv({ COPILOT_PLUGIN_DIR_ONLY: 'true', NO_COLOR: '1' });
    const ran = await runCli({ file: copilot, args: this.args({ url, tools, prompt }), cwd: this.workingDirectory, env, input: '',
      signal, children: this.children,
      onMessage: (event) => {
        if (event.type === 'result') result = event;
        else if (/\.error$/.test(String(event.type))) error = String(event.data?.message ?? '');
        else readEvent(answer, event);
      } });
    if (ran.halted || this.closed) throw stopped();
    if (ran.failure) throw new WriterError(`Copilot could not be started: ${ran.failure.message}`);
    if (result?.exitCode === 0 && !error) {
      answer.end();
      return;
    }
    throw this.failed({ said: error, ...ran });
  }

  /** The WriterError for a run that ended without an answer. */
  failed({ said, code, stderr }) {
    const lines = stderr.trim().split('\n').map((line) => line.trim()).filter(Boolean);
    const why = String(said ?? '').trim() || lines.find((line) => /error/i.test(line))?.replace(/^error:\s*/i, '') || lastLine(stderr);
    if (SIGNED_OUT.test(why) || SIGNED_OUT.test(stderr)) return new WriterError(SIGN_IN, { code: 'writer-signed-out' });
    return new WriterError(why ? `Copilot could not write this: ${why}` : `Copilot could not write this (it stopped with ${code ?? 'a signal'}).`);
  }

  close() {
    this.closed = true;
    for (const child of this.children) child.kill();
    this.children.clear();
  }
}
