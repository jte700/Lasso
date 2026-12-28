// Where each AI coding tool keeps its hooks, and the entries Lasso adds
// there: Claude Code's settings, Codex's hooks.json, Gemini CLI's settings,
// Antigravity's hooks.json, Cursor's hooks.json and a file of Lasso's own in
// Copilot CLI's hooks folder. Each entry runs Lasso's hook with the tool's
// key. In Cursor and Antigravity, whose before-tool hooks decide whether an
// action may run, only the after-edit hooks are used, so Lasso never takes
// part in a permission. Other hooks in a file are left as they are.

import fs from 'node:fs';
import path from 'node:path';

export const MARKER = 'ai-hook.js';
const ours = (value) => JSON.stringify(value ?? null).includes(MARKER);

/** An event map without Lasso's entries; events left empty are dropped. */
function stripEvents(map) {
  const next = {};
  for (const [event, entries] of Object.entries(map ?? {})) {
    if (!Array.isArray(entries)) { next[event] = entries; continue; }
    const kept = entries.filter((entry) => !ours(entry));
    if (kept.length) next[event] = kept;
  }
  return next;
}

/** A target whose hooks sit under `hooks` in its file, by event. */
function eventsTarget({ key, name, file, present, detected = present, entries, header = {}, ownFile = false, note = null }) {
  const events = Object.keys(entries('command'));
  const without = (settings) => {
    const next = { ...settings };
    const hooks = stripEvents(settings.hooks);
    if (Object.keys(hooks).length) next.hooks = hooks; else delete next.hooks;
    return next;
  };
  return {
    key, name, file, present, detected, note, ownFile, events,
    remove: without,
    add(settings, command) {
      const base = without(settings);
      const hooks = { ...(base.hooks ?? {}) };
      for (const [event, entry] of Object.entries(entries(command))) hooks[event] = [...(hooks[event] ?? []), entry];
      return { ...header, ...base, hooks };
    },
    found: (settings) => events.filter((event) => (settings.hooks?.[event] ?? []).some(ours)).length,
    /** Whether only Lasso's hooks were there, so a file of Lasso's own can go. */
    empty: (settings) => !Object.keys(without(settings).hooks ?? {}).length,
  };
}

const exists = (...parts) => fs.existsSync(path.join(...parts));
// A command is one line for the tool's shell, or, for Claude Code on Windows, a program and its arguments.
const claudeEntry = (matcher, command) => ({ ...(matcher ? { matcher } : {}),
  hooks: [{ type: 'command', ...(typeof command === 'string' ? { command } : command), timeout: 10 }] });

const antigravity = {
  key: 'antigravity', name: 'Antigravity', ownFile: false, events: ['PostToolUse', 'PreInvocation'],
  file: (home) => path.join(home, '.gemini', 'config', 'hooks.json'),
  present: (home) => exists(home, '.gemini', 'config') || exists(home, '.gemini', 'antigravity') || exists(home, '.gemini', 'antigravity-cli'),
  detected: (home) => antigravity.present(home),
  note: 'Antigravity reports an edit once it is made.',
  // Its file maps a hook's name to its events.
  remove: (settings) => Object.fromEntries(Object.entries(settings).filter(([, value]) => !ours(value))),
  add(settings, command) {
    return { ...this.remove(settings), lasso: {
      PostToolUse: [{ matcher: 'write_file|edit_file', hooks: [{ type: 'command', command, timeout: 10 }] }],
      PreInvocation: [{ type: 'command', command, timeout: 10 }],
    } };
  },
  found: (settings) => ['PostToolUse', 'PreInvocation'].filter((event) => Object.values(settings)
    .some((hook) => ours(hook) && Array.isArray(hook?.[event]) && hook[event].some(ours))).length,
  empty: () => false,
};

/** The tools Lasso's hook can be installed in, in the order they are listed. */
export const HOOK_TARGETS = {
  claude: eventsTarget({
    key: 'claude', name: 'Claude Code',
    file: (home) => path.join(home, '.claude', 'settings.json'),
    // Asked to, Claude Code's hook is set up whether or not its settings exist yet, as it always was; set up by itself, only where Claude Code is.
    present: () => true,
    detected: (home) => exists(home, '.claude'),
    entries: (command) => ({
      PreToolUse: claudeEntry('Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell', command),
      PostToolUse: claudeEntry('Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell', command),
      UserPromptSubmit: claudeEntry(null, command),
    }),
  }),
  codex: eventsTarget({
    key: 'codex', name: 'Codex',
    file: (home) => path.join(home, '.codex', 'hooks.json'),
    present: (home) => exists(home, '.codex'),
    note: 'Codex runs a new hook only once you trust it: type /hooks in Codex and trust Lasso\'s.',
    entries: (command) => ({
      PreToolUse: claudeEntry('apply_patch|Edit|Write|Bash', command),
      PostToolUse: claudeEntry('apply_patch|Edit|Write|Bash', command),
      UserPromptSubmit: claudeEntry(null, command),
    }),
  }),
  gemini: eventsTarget({
    key: 'gemini', name: 'Gemini CLI',
    file: (home) => path.join(home, '.gemini', 'settings.json'),
    present: (home) => exists(home, '.gemini', 'settings.json'),
    entries: (command) => {
      // Gemini CLI counts a hook's timeout in milliseconds.
      const hook = { name: 'lasso', type: 'command', command, timeout: 10_000 };
      return {
        BeforeTool: { matcher: 'write_file|replace|run_shell_command', hooks: [hook] },
        AfterTool: { matcher: 'write_file|replace|run_shell_command', hooks: [hook] },
        BeforeAgent: { matcher: '*', hooks: [hook] },
      };
    },
  }),
  antigravity,
  cursor: eventsTarget({
    key: 'cursor', name: 'Cursor',
    file: (home) => path.join(home, '.cursor', 'hooks.json'),
    present: (home) => exists(home, '.cursor'),
    header: { version: 1 },
    note: 'Cursor reports an edit once it is made, and a command once it has finished.',
    entries: (command) => ({
      afterFileEdit: { command, timeout: 10 },
      postToolUse: { command, matcher: 'Shell', timeout: 10 },
      beforeSubmitPrompt: { command, timeout: 10 },
    }),
  }),
  copilot: eventsTarget({
    key: 'copilot', name: 'Copilot CLI', ownFile: true,
    file: (home) => path.join(home, '.copilot', 'hooks', 'lasso.json'),
    present: (home) => exists(home, '.copilot'),
    header: { version: 1 },
    // Named in Claude Code's way, Copilot sends Claude-shaped payloads and tool names.
    entries: (command) => ({
      PreToolUse: { type: 'command', command, matcher: 'Write|Edit|Bash', timeoutSec: 10 },
      PostToolUse: { type: 'command', command, matcher: 'Write|Edit|Bash', timeoutSec: 10 },
      UserPromptSubmit: { type: 'command', command, timeoutSec: 10 },
    }),
  }),
};
