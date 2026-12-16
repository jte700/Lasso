// Claude as a writer, through Claude Code signed in with the person's own
// Claude account, so writing is covered by their subscription and Lasso
// holds no key. Each prompt runs `claude -p` once, reading the answer as
// stream-json events. Claude Code is started as a writer and nothing more:
// Lasso's instructions replace its own, its built-in tools are switched off,
// the person's own settings, hooks and CLAUDE.md files are not read, and its
// only tools are Lasso's lookups, lent to that one run over HTTP
// (tool-endpoint.js). Nothing it does is saved as a session.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizedChildEnv } from '../secrets.js';
import { commandFor, HeldAnswer, lastLine, runCli, stopped } from './cli-writer.js';
import { runnable, WriterError } from './codex.js';

const AUTH_TIMEOUT_MS = 10_000;
// A sign-in found is trusted this long before it is checked again.
const SIGNED_IN_FOR_MS = 10 * 60 * 1000;
const SIGNED_OUT = /\bnot logged in\b|\b(log|sign) ?in\b|\/login|api key|authenticat/i;

const newestFirst = (left, right) => {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (b[index] ?? 0) - (a[index] ?? 0);
  }
  return 0;
};

/** The Claude Code the Claude app keeps for itself, newest version first. Null when there is none. */
function claudeAppsOwn(home) {
  const kept = path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code');
  let versions;
  try { versions = fs.readdirSync(kept).filter((name) => /^\d+(\.\d+)*$/.test(name)).sort(newestFirst); } catch { return null; }
  for (const version of versions) {
    let builds = [];
    try { builds = fs.readdirSync(path.join(kept, version)); } catch { continue; }
    const found = builds.map((build) => path.join(kept, version, build, 'claude.app', 'Contents', 'MacOS', 'claude')).find(runnable);
    if (found) return found;
  }
  return null;
}

/**
 * Where Claude Code is: LASSO_CLAUDE_PATH, one installed on the PATH or where
 * its installer, npm and Homebrew put it, or the Claude app's own copy. Null when there is none.
 */
export function findClaude({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env.LASSO_CLAUDE_PATH) return runnable(env.LASSO_CLAUDE_PATH) ? env.LASSO_CLAUDE_PATH : null;
  const name = platform === 'win32' ? 'claude.exe' : 'claude';
  const onPath = String(env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const usual = platform === 'win32' ? [] : [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), '/opt/homebrew/bin',
    '/usr/local/bin', path.join(home, '.npm-global', 'bin')];
  const installed = [...onPath, ...usual].map((directory) => path.join(directory, name)).find(runnable);
  return installed ?? (platform === 'darwin' ? claudeAppsOwn(home) : null);
}

/** What `claude auth status` says, or null when it could not be read (an older Claude Code). */
function authStatus(claude, cwd) {
  return new Promise((resolve) => {
    const { command, prefix } = commandFor(claude);
    execFile(command, [...prefix, 'auth', 'status'], { cwd, env: sanitizedChildEnv(), timeout: AUTH_TIMEOUT_MS }, (_error, stdout) => {
      try {
        const status = JSON.parse(String(stdout));
        resolve(status && typeof status === 'object' && 'loggedIn' in status ? status : null);
      } catch {
        resolve(null);
      }
    });
  });
}

/** Claude Code's stream events read into `answer`, a HeldAnswer. */
function readEvent(answer, message) {
  if (message.type !== 'stream_event') return;
  const event = message.event ?? {};
  if (event.type === 'message_start') answer.begin();
  else if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') answer.toolCalled();
  else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') answer.text(String(event.delta.text ?? ''));
  else if (event.type === 'message_delta' && event.delta?.stop_reason && event.delta.stop_reason !== 'tool_use') answer.end();
}

export class ClaudeWriter {
  /**
   * @param {{ claudePath?: string|null, workingDirectory: string, model?: string|null, effort?: string,
   *   endpoint: import('./tool-endpoint.js').WriterToolEndpoint, origin: () => string }} options
   *   `workingDirectory` is an empty folder Claude Code is started in; `origin()` is this server's address.
   */
  constructor({ claudePath = null, workingDirectory, model = 'sonnet', effort = 'low', endpoint, origin }) {
    this.claudePath = claudePath;
    this.workingDirectory = workingDirectory;
    this.model = model;
    this.effort = effort;
    this.endpoint = endpoint;
    this.origin = origin;
    this.account = null;
    this.signedInAt = 0;
    this.checking = null;
    this.children = new Set();
    // Started with --effort and --disable-slash-commands until a Claude Code refuses them.
    this.lean = true;
    this.closed = false;
  }

  /** The Claude Code to run: the one this was given, else the one found. Null when neither can be run. */
  located() {
    return this.claudePath ? (runnable(this.claudePath) ? this.claudePath : null) : findClaude();
  }

  /** Whether a Claude Code to run was found; nothing is started. */
  get installed() {
    return this.located() !== null;
  }

  /** The Claude plan the account is on, once signed in. */
  get plan() {
    return this.account?.subscriptionType ?? null;
  }

  /** Resolves once Claude Code is found and signed in. */
  ready() {
    if (this.closed) return Promise.reject(stopped());
    if (Date.now() - this.signedInAt < SIGNED_IN_FOR_MS) return Promise.resolve();
    this.checking ??= this.checkSignIn().finally(() => { this.checking = null; });
    return this.checking;
  }

  async checkSignIn() {
    const claude = this.located();
    if (!claude) {
      throw new WriterError('Claude is not set up on this computer. Install Claude Code and sign in to it.', { code: 'writer-missing' });
    }
    fs.mkdirSync(this.workingDirectory, { recursive: true });
    const status = await authStatus(claude, this.workingDirectory);
    if (this.closed) throw stopped();
    if (status?.loggedIn === false) {
      throw new WriterError('Claude is not signed in. Run claude in Terminal and sign in, then try again.', { code: 'writer-signed-out' });
    }
    this.account = status;
    this.signedInAt = Date.now();
  }

  /** Nothing is kept running between prompts. */
  restAfterUse() {}

  /**
   * Writes an answer to `prompt`, as CodexAppServer.write does: `onText` is
   * given the answer as it arrives, `callTool(name, arguments)` answers the
   * tools in `tools`, `onTool` is told of each call, and `signal` stops it.
   */
  async write({ instructions, tools = [], prompt, onText, callTool, onTool = () => {}, signal }) {
    await this.ready();
    if (signal?.aborted) throw stopped();
    const lent = this.endpoint.lend({ tools, callTool: (name, input) => { onTool(name, input); return callTool(name, input); } });
    const run = { url: `${this.origin()}${lent.path}`, instructions, tools, prompt, onText, signal };
    try {
      return await this.run(run);
    } catch (error) {
      if (error.code !== 'writer-refused-flags' || !this.lean) throw error;
      // This Claude Code does not know a flag Lasso gives it. It is started without them.
      this.lean = false;
      return await this.run(run);
    } finally {
      lent.close();
    }
  }

  args({ url, instructions, tools }) {
    const servers = { mcpServers: { lasso: { type: 'http', url } } };
    return ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--system-prompt', instructions, '--tools', '', '--mcp-config', JSON.stringify(servers), '--strict-mcp-config',
      '--allowedTools', tools.map((tool) => `mcp__lasso__${tool.name}`).join(','), '--setting-sources', '',
      '--no-session-persistence', ...(this.model ? ['--model', this.model] : []),
      ...(this.lean ? ['--effort', this.effort, '--disable-slash-commands'] : [])];
  }

  async run({ url, instructions, tools, prompt, onText, signal }) {
    const claude = this.located();
    if (!claude) throw new WriterError('Claude is not set up on this computer.', { code: 'writer-missing' });
    const answer = new HeldAnswer(onText);
    let result = null;
    const ran = await runCli({ file: claude, args: this.args({ url, instructions, tools }), cwd: this.workingDirectory, input: prompt,
      signal, children: this.children,
      onMessage: (message) => { if (message.type === 'result') result = message; else readEvent(answer, message); } });
    if (ran.halted || this.closed) throw stopped();
    if (ran.failure) throw new WriterError(`Claude could not be started: ${ran.failure.message}`);
    if (result && !result.is_error && result.subtype === 'success') {
      answer.end();
      return;
    }
    throw this.failed({ result, ...ran });
  }

  /** The WriterError for a run that ended without an answer. */
  failed({ result, code, heard, stderr }) {
    if (!result && !heard && /unknown option|unknown argument/i.test(stderr)) {
      return new WriterError('This Claude Code does not know a flag Lasso gave it.', { code: 'writer-refused-flags' });
    }
    const said = result ? String(result.result ?? (Array.isArray(result.errors) ? result.errors.join(' ') : '')).trim() : lastLine(stderr);
    if (SIGNED_OUT.test(said)) {
      this.signedInAt = 0;
      return new WriterError('Claude is not signed in. Run claude in Terminal and sign in, then try again.', { code: 'writer-signed-out' });
    }
    return new WriterError(said ? `Claude could not write this: ${said}` : `Claude could not write this (it stopped with ${code ?? 'a signal'}).`);
  }

  close() {
    this.closed = true;
    for (const child of this.children) child.kill();
    this.children.clear();
  }
}
