// `lasso hooks install | remove | status [tool]`: Lasso's hook in each AI
// coding tool's own settings (Claude Code, Codex, Gemini CLI, Antigravity,
// Cursor, Copilot CLI; where each keeps them is in `ai-hook-targets.js`), so
// Lasso records what they write into the folders it follows. With no tool
// named, every tool found on this Mac is set up, and Claude Code always;
// `sync`, which the Mac app runs at each launch, sets up only tools found.
// Other hooks are left as they are; a copy of a settings file is kept beside
// it before the first change.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOOK_TARGETS, MARKER } from './ai-hook-targets.js';

export { HOOK_TARGETS };

const HOOK_SCRIPT = fileURLToPath(new URL('./ai-hook.js', import.meta.url));
const USAGE = `Usage: lasso hooks install | remove | status | sync [${Object.keys(HOOK_TARGETS).join(' | ')}]`;

export function claudeSettingsPath(home = os.homedir()) {
  return HOOK_TARGETS.claude.file(home);
}

const QUIET = '--disable-warning=ExperimentalWarning';

/**
 * The command a tool runs: this Node and this checkout's (or app's) hook script, told which tool it is for.
 * On Windows no one line suits every tool's shell. Claude Code uses Git Bash or PowerShell, so it is given the
 * program and its arguments, which it runs with no shell. The others use Command Prompt or PowerShell: both run
 * a bare path, but PowerShell only prints a quoted one unless `&` comes first, which Command Prompt refuses.
 */
export function hookCommand({ node = process.execPath, script = HOOK_SCRIPT, agent = 'claude', platform = process.platform } = {}) {
  const told = agent === 'claude' ? '' : ` --agent ${agent}`;
  if (platform !== 'win32') return `"${node}" ${QUIET} "${script}"${told}`;
  if (agent === 'claude') return { command: node, args: [QUIET, script] };
  if (/^[\w.:\\~-]+$/.test(node + script)) return `${node} ${QUIET} ${script}${told}`;
  // Codex runs its hooks in Command Prompt.
  return `${agent === 'codex' ? '' : '& '}"${node}" ${QUIET} "${script}"${told}`;
}

function readSettings(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch {
    throw new Error(`${file} is not valid JSON, so Lasso left it alone. Fix it, then run this again.`);
  }
}

function writeSettings(file, settings) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const backup = `${file}.before-lasso`;
  if (fs.existsSync(file) && !fs.existsSync(backup)) fs.copyFileSync(file, backup);
  const temporary = `${file}.lasso-${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`);
  fs.renameSync(temporary, file);
}

/** Claude Code's settings without Lasso's hook entries. */
export function withoutLasso(settings) {
  return HOOK_TARGETS.claude.remove(settings);
}

/** Claude Code's settings with Lasso's hook on file edits, commands and prompts, once. */
export function withLasso(settings, command = hookCommand()) {
  return HOOK_TARGETS.claude.add(settings, command);
}

/** Whether Lasso's hook is in a tool's settings, and whether its script is still there. */
function statusIn(target, settings) {
  const found = target.found(settings);
  const run = ourCommand(settings);
  const command = run && typeof run === 'object' ? [run.command, ...run.args].map((part) => `"${part}"`).join(' ') : run;
  const script = command?.match(/"([^"]*ai-hook\.js)"|(\S*ai-hook\.js)/)?.slice(1).find(Boolean) ?? null;
  return { installed: found === target.events.length, partial: found > 0 && found < target.events.length,
    command, scriptFound: script ? fs.existsSync(script) : false };
}

/** The first command in a tool's settings that runs Lasso's hook, as `hookCommand` writes it, or null. */
function ourCommand(value) {
  if (typeof value === 'string') return value.includes(MARKER) ? value : null;
  if (!value || typeof value !== 'object') return null;
  if (typeof value.command === 'string' && Array.isArray(value.args) && ourCommand(value.args)) return { command: value.command, args: value.args };
  for (const inner of Object.values(value)) {
    const found = ourCommand(inner);
    if (found) return found;
  }
  return null;
}

/** Whether Lasso's hook is in Claude Code's settings (`settings`). */
export function hookStatus(settings) {
  return statusIn(HOOK_TARGETS.claude, settings);
}

/** Whether Lasso's hook is in Claude Code's settings, for `/status`; null when the settings cannot be read. */
export function hookState({ home = os.homedir() } = {}) {
  try { return hookStatus(readSettings(claudeSettingsPath(home))); } catch { return null; }
}

/** Each tool found on this Mac (and Claude Code), with whether Lasso's hook is in it; a tool whose settings cannot be read says why. */
export function hookStates({ home = os.homedir() } = {}) {
  return Object.values(HOOK_TARGETS).filter((target) => target.present(home)).map((target) => {
    try { return { key: target.key, name: target.name, ...statusIn(target, readSettings(target.file(home))) }; }
    catch (error) { return { key: target.key, name: target.name, installed: false, partial: false, error: error.message }; }
  });
}

const listed = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const OTHERS = 'Name another tool to set it up: lasso hooks install codex (or gemini, antigravity, cursor, copilot).';

function install(targets, home) {
  const tools = targets.map((target) => {
    const file = target.file(home);
    writeSettings(file, target.add(readSettings(file), hookCommand({ agent: target.key })));
    return { key: target.key, name: target.name, ok: true, text: `Lasso records what it writes. Hook added to ${file}.` };
  });
  const names = tools.map((tool) => tool.name);
  const notes = targets.map((target) => target.note).filter(Boolean);
  const onlyClaude = names.length === 1 && targets[0].key === 'claude';
  return { code: 0, tools, text: [
    `Lasso now records what ${listed(names)} ${names.length === 1 ? 'writes' : 'write'} into your Lasso folders.`,
    ...tools.map((tool) => `${tool.name}: hook added to ${HOOK_TARGETS[tool.key].file(home)}.`),
    ...notes,
    'Each tool picks the hook up in new sessions.',
    ...(onlyClaude ? [OTHERS] : []),
  ].join('\n') };
}

/**
 * What Lasso does by itself (at each launch of the Mac app): its hook goes
 * into every AI tool on this Mac that lacks it or whose hook runs another
 * script than this one (the app moved, or an older copy), and nowhere else.
 */
function sync(home) {
  const stale = Object.values(HOOK_TARGETS).filter((target) => target.detected(home)).filter((target) => {
    const settings = readSettings(target.file(home));
    const found = statusIn(target, settings);
    return !found.installed || JSON.stringify(ourCommand(settings)) !== JSON.stringify(hookCommand({ agent: target.key }));
  });
  if (!stale.length) return { code: 0, tools: [], text: 'Lasso\'s hooks are up to date in every AI tool on this Mac.' };
  return install(stale, home);
}

function remove(targets, home) {
  const tools = [];
  for (const target of targets) {
    const file = target.file(home);
    if (!fs.existsSync(file)) continue;
    const settings = readSettings(file);
    const status = statusIn(target, settings);
    if (!status.installed && !status.partial) continue;
    if (target.ownFile && target.empty(settings)) fs.rmSync(file, { force: true });
    else writeSettings(file, target.remove(settings));
    tools.push({ key: target.key, name: target.name, ok: true, text: `Lasso's hook was taken out of ${file}.` });
  }
  if (!tools.length) return { code: 0, tools, text: 'Lasso\'s hook was in no AI tool\'s settings.' };
  return { code: 0, tools, text: tools.map((tool) => `${tool.name}: ${tool.text}`).join('\n') };
}

function status(targets, home) {
  const tools = targets.map((target) => {
    const found = statusIn(target, readSettings(target.file(home)));
    const subject = target.key === 'claude' ? 'Claude' : target.name;
    if (found.installed && found.scriptFound) return { key: target.key, name: target.name, ok: true, text: `Lasso records what ${subject} writes.` };
    if (found.installed) return { key: target.key, name: target.name, ok: false,
      text: `Lasso's hook is set, but its script has moved. Run \`lasso hooks install${target.key === 'claude' ? '' : ` ${target.key}`}\` again.` };
    return { key: target.key, name: target.name, ok: false,
      text: `not recorded. Run \`lasso hooks install${target.key === 'claude' ? '' : ` ${target.key}`}\` to record what ${subject} writes into your Lasso folders.` };
  });
  return { code: tools.every((tool) => tool.ok) ? 0 : 1, tools, text: tools.map((tool) => `${tool.name}: ${tool.text}`).join('\n') };
}

/** Runs `lasso hooks <action> [tool]`; returns { code, text, tools }. */
export function runHooksCommand(action = 'status', { home = os.homedir(), agent = null } = {}) {
  if (agent && !HOOK_TARGETS[agent]) return { code: 2, tools: [], text: USAGE };
  const chosen = agent ? [HOOK_TARGETS[agent]] : Object.values(HOOK_TARGETS).filter((target) => target.present(home));
  try {
    if (action === 'install') return install(chosen, home);
    if (action === 'sync') return sync(home);
    if (action === 'remove') return remove(agent ? chosen : Object.values(HOOK_TARGETS), home);
    if (action === 'status') return status(chosen, home);
    return { code: 2, tools: [], text: USAGE };
  } catch (error) {
    return { code: 1, tools: [], text: error.message };
  }
}
