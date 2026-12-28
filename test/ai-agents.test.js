// Every frontier AI's coding tool that offers hooks reports what it writes
// to Lasso as Claude Code does: Codex, Gemini CLI, Antigravity, Cursor and
// Copilot CLI each send their own payload, which Lasso's hook reads into the
// same spool line. A tool that runs many models credits the model's maker.
// Lasso's hook never approves or blocks anything: in tools whose before-tool
// hook decides permissions, only the after-edit hooks are used.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { appendToSpool, hookReply, spoolLines } from '../src/cli/ai-hook.js';
import { HOOK_TARGETS, hookCommand, hookStatus, runHooksCommand, withLasso } from '../src/cli/ai-hooks-install.js';
import { agentForModel } from '../src/provenance/ai-agents.js';
import { agentActor } from '../src/provenance/marks.js';
import { removeAtExit } from './fixtures/cleanup.js';

const BEFORE = '# Pump trial\n\nThe pump ran for six hours.\n';
const AFTER = `${BEFORE}The flow rate held at 4.2 L/min throughout.\n`;
const ADDED = 'The flow rate held at 4.2 L/min throughout.';
const self = { id: 'human:self', displayName: 'Adel', actorType: 'HUMAN_SELF' };

function folder(t) {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-ai-agents-')));
  const root = path.join(sandbox, 'Notes');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'notes.md'), BEFORE);
  // Written well before any command a test runs, as a folder's files are.
  const anHourAgo = new Date(Date.now() - 3_600_000);
  fs.utimesSync(path.join(root, 'notes.md'), anHourAgo, anHourAgo);
  const application = createApplication({ dataDir: path.join(sandbox, 'library'), watchProjects: false, port: 0 });
  t.after(async () => {
    await application.close();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });
  const project = application.timeline.importProject(root, self, { watch: false }).project;
  const library = application.config.dataDir;
  const file = (name) => path.join(root, name);
  /** One hook event as `agent`'s tool sends it. */
  const hook = async (agent, input) => {
    const lines = await spoolLines(input, { library, agent });
    for (const line of lines) appendToSpool(library, line);
    return lines;
  };
  const save = async () => {
    application.timeline.capture(project.id, self);
    await application.authorship.settled();
  };
  const answer = () => application.authorship.forPath(file('notes.md'));
  return { application, root, file, hook, save, answer, sandbox };
}

const written = (answer) => answer.spans.map((span) => span.text);

test('Codex\'s apply_patch is read for every file it names, and its edits are ChatGPT\'s through Codex', async (t) => {
  const notes = folder(t);
  const patch = `*** Begin Patch\n*** Update File: notes.md\n@@\n The pump ran for six hours.\n+${ADDED}\n*** End Patch\n`;
  const call = { session_id: 's1', cwd: notes.root, model: 'gpt-5.5-codex', tool_name: 'apply_patch', tool_use_id: 'call-1',
    tool_input: { command: patch } };
  await notes.hook('codex', { hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: notes.root, prompt: 'Add the flow rate' });
  await notes.hook('codex', { hook_event_name: 'PreToolUse', ...call });
  fs.writeFileSync(notes.file('notes.md'), AFTER);
  await notes.hook('codex', { hook_event_name: 'PostToolUse', ...call });
  await notes.save();

  const answer = notes.answer();
  assert.deepEqual(written(answer), [ADDED]);
  assert.equal(answer.marks[0].agent.name, 'ChatGPT');
  assert.equal(answer.marks[0].tool, 'Codex');
  assert.equal(answer.marks[0].model, 'gpt-5.5-codex');
  assert.equal(answer.marks[0].prompt, 'Add the flow rate');
});

test('A patch naming several files gives one spool line per file Lasso follows', async (t) => {
  const notes = folder(t);
  const patch = '*** Begin Patch\n*** Add File: a.md\n+One\n*** Update File: notes.md\n@@\n+Two\n*** Add File: /elsewhere/b.md\n+Three\n*** End Patch';

  const lines = await notes.hook('codex', { hook_event_name: 'PreToolUse', session_id: 's1', cwd: notes.root, tool_name: 'apply_patch',
    tool_use_id: 'call-2', tool_input: { command: patch } });

  assert.deepEqual(lines.map((line) => path.basename(line.path)), ['a.md', 'notes.md']);
  assert.equal(new Set(lines.map((line) => line.key)).size, 2);
});

test('Gemini CLI\'s write tools are Gemini\'s', async (t) => {
  const notes = folder(t);
  const call = { session_id: 'g1', cwd: notes.root, tool_name: 'replace', tool_input: { file_path: notes.file('notes.md'), old_string: 'a', new_string: 'b' } };
  await notes.hook('gemini', { hook_event_name: 'BeforeTool', ...call });
  fs.writeFileSync(notes.file('notes.md'), AFTER);
  await notes.hook('gemini', { hook_event_name: 'AfterTool', ...call });
  await notes.save();

  const answer = notes.answer();
  assert.deepEqual(written(answer), [ADDED]);
  assert.deepEqual([answer.marks[0].agent.name, answer.marks[0].tool], ['Gemini', 'Gemini CLI']);
});

test('Antigravity\'s edit, heard only after it is made, is Gemini\'s from the version Lasso held', async (t) => {
  const notes = folder(t);
  fs.writeFileSync(notes.file('notes.md'), AFTER);
  await notes.hook('antigravity', { hookEventName: 'PostToolUse', conversationId: 'a1', cwd: notes.root, modelName: 'gemini-3-pro',
    toolCall: { id: 'step-4', name: 'edit_file', args: { Path: notes.file('notes.md'), Target: 'x', Replacement: 'y' } } });
  await notes.save();

  const answer = notes.answer();
  assert.deepEqual(written(answer), [ADDED]);
  assert.deepEqual([answer.marks[0].agent.name, answer.marks[0].tool, answer.marks[0].model], ['Gemini', 'Antigravity', 'gemini-3-pro']);
});

test('Cursor credits the model\'s maker, and a command it ran is read from its duration', async (t) => {
  const notes = folder(t);
  await notes.hook('cursor', { hook_event_name: 'beforeSubmitPrompt', conversation_id: 'c1', model: 'claude-4.5-sonnet',
    workspace_roots: [notes.root], prompt: 'Add the flow rate' });
  fs.writeFileSync(notes.file('notes.md'), AFTER);
  await notes.hook('cursor', { hook_event_name: 'afterFileEdit', conversation_id: 'c1', generation_id: 'gen-1', model: 'claude-4.5-sonnet',
    workspace_roots: [notes.root], file_path: notes.file('notes.md'), edits: [{ old_string: '', new_string: ADDED }] });
  await notes.save();
  const shell = await notes.hook('cursor', { hook_event_name: 'postToolUse', conversation_id: 'c1', model: 'composer-1',
    tool_name: 'Shell', tool_use_id: 'tool-9', tool_input: { command: 'npm run build' }, duration: 4000, cwd: notes.root });

  const answer = notes.answer();
  assert.deepEqual(written(answer), [ADDED]);
  assert.deepEqual([answer.marks[0].agent.name, answer.marks[0].tool, answer.marks[0].prompt], ['Claude', 'Cursor', 'Add the flow rate']);
  assert.equal(shell[0].agent, 'Cursor');
  assert.equal(shell[0].command, 'npm run build');
  assert.equal(Date.parse(shell[0].at) - Date.parse(shell[0].startedAt), 4000);
});

test('A command heard only when it finished is recorded from when it began, and a file it wrote is its tool\'s', async (t) => {
  const notes = folder(t);
  const started = new Date(Date.now() - 2000);
  fs.writeFileSync(notes.file('notes.md'), AFTER);
  const finished = new Date();
  appendToSpool(notes.application.config.dataDir, { v: 1, at: finished.toISOString(), startedAt: started.toISOString(), agent: 'Grok',
    tool: 'Cursor', session: 'c2', event: 'post', key: 'tool-10', toolName: 'Bash', command: 'node write.js', cwd: notes.root });
  await notes.save();

  const answer = notes.answer();
  assert.deepEqual(written(answer), [ADDED]);
  assert.deepEqual([answer.marks[0].agent.name, answer.marks[0].kind], ['Grok', 'command']);
});

test('Copilot CLI\'s Claude-shaped payload with its own argument names is Copilot\'s', async (t) => {
  const notes = folder(t);
  const call = { session_id: 'p1', cwd: notes.root, tool_name: 'Edit', tool_input: JSON.stringify({ path: notes.file('notes.md') }) };
  await notes.hook('copilot', { hook_event_name: 'PreToolUse', ...call });
  fs.writeFileSync(notes.file('notes.md'), AFTER);
  await notes.hook('copilot', { hook_event_name: 'PostToolUse', ...call });
  await notes.save();

  const answer = notes.answer();
  assert.deepEqual(written(answer), [ADDED]);
  assert.deepEqual([answer.marks[0].agent.name, answer.marks[0].tool], ['Copilot', 'Copilot CLI']);
});

test('A model\'s name says which AI made it, and every frontier AI has a name of its own', () => {
  assert.equal(agentForModel('claude-opus-5-5'), 'Claude');
  assert.equal(agentForModel('gpt-5.5'), 'ChatGPT');
  assert.equal(agentForModel('o4-mini'), 'ChatGPT');
  assert.equal(agentForModel('gemini-3-pro'), 'Gemini');
  assert.equal(agentForModel('grok-code-fast-1'), 'Grok');
  assert.equal(agentForModel('deepseek-v4'), 'DeepSeek');
  assert.equal(agentForModel('devstral-medium'), 'Mistral');
  assert.equal(agentForModel('llama-5'), 'Meta AI');
  assert.equal(agentForModel('qwen3-coder'), 'Qwen');
  assert.equal(agentForModel('kimi-k2'), 'Kimi');
  assert.equal(agentForModel('composer-1'), null);
  assert.equal(agentForModel(null), null);
  for (const [name, id] of [['DeepSeek', 'agent:deepseek'], ['Meta AI', 'agent:meta-ai'], ['Qwen', 'agent:qwen'], ['Kimi', 'agent:kimi'], ['Cursor', 'agent:cursor']]) {
    assert.equal(agentActor(name).id, id);
  }
});

test('Lasso\'s hook answers each tool the way it lets the action go on unchanged', () => {
  assert.equal(hookReply('claude', 'PreToolUse'), '');
  assert.equal(hookReply('codex', 'PreToolUse'), '');
  assert.equal(hookReply('copilot', 'PreToolUse'), '');
  assert.equal(hookReply('gemini', 'BeforeTool'), '{}');
  assert.equal(hookReply('antigravity', 'PostToolUse'), '{}');
  assert.equal(hookReply('cursor', 'afterFileEdit'), '{}');
  assert.equal(hookReply('cursor', 'beforeSubmitPrompt'), '{"continue":true}');
});

/** A home folder holding the settings folders of the tools named. */
function home(t, tools) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-home-'));
  removeAtExit(folder);
  for (const tool of tools) fs.mkdirSync(path.join(folder, tool), { recursive: true });
  return folder;
}

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('Installing puts Lasso\'s hook into every AI tool on this Mac, beside hooks already there, and removing takes it out', (t) => {
  const folder = home(t, ['.claude', '.codex', '.cursor', '.copilot', '.gemini/config']);
  const cursorFile = path.join(folder, '.cursor', 'hooks.json');
  const theirs = { version: 1, hooks: { afterFileEdit: [{ command: './hooks/format.sh' }] } };
  fs.writeFileSync(cursorFile, JSON.stringify(theirs));

  const first = runHooksCommand('install', { home: folder });
  runHooksCommand('install', { home: folder });

  const codex = read(path.join(folder, '.codex', 'hooks.json'));
  const cursor = read(cursorFile);
  const copilot = read(path.join(folder, '.copilot', 'hooks', 'lasso.json'));
  const antigravity = read(path.join(folder, '.gemini', 'config', 'hooks.json'));
  assert.equal(first.code, 0);
  assert.match(first.text, /Claude Code/);
  assert.match(first.text, /Codex/);
  assert.match(first.text, /\/hooks/);
  assert.equal(codex.hooks.PreToolUse.length, 1);
  assert.match(codex.hooks.PreToolUse[0].hooks[0].command, /ai-hook\.js"? --agent codex$/);
  assert.equal(codex.hooks.UserPromptSubmit.length, 1);
  assert.deepEqual(Object.keys(cursor.hooks).sort(), ['afterFileEdit', 'beforeSubmitPrompt', 'postToolUse']);
  assert.equal(cursor.hooks.afterFileEdit.length, 2);
  assert.equal(cursor.hooks.preToolUse, undefined);
  assert.equal(copilot.version, 1);
  assert.deepEqual(Object.keys(copilot.hooks).sort(), ['PostToolUse', 'PreToolUse', 'UserPromptSubmit']);
  assert.deepEqual(Object.keys(antigravity.lasso).sort(), ['PostToolUse', 'PreInvocation']);
  assert.equal(fs.existsSync(path.join(folder, '.gemini', 'settings.json')), false);

  const removed = runHooksCommand('remove', { home: folder });

  assert.equal(removed.code, 0);
  assert.deepEqual(read(cursorFile), theirs);
  assert.equal(fs.existsSync(path.join(folder, '.copilot', 'hooks', 'lasso.json')), false);
  assert.deepEqual(read(path.join(folder, '.codex', 'hooks.json')), {});
  assert.deepEqual(read(path.join(folder, '.gemini', 'config', 'hooks.json')), {});
});

test('One tool can be named, and its settings are made when it has none', (t) => {
  const folder = home(t, []);

  const outcome = runHooksCommand('install', { home: folder, agent: 'gemini' });
  const status = runHooksCommand('status', { home: folder });

  const gemini = read(path.join(folder, '.gemini', 'settings.json'));
  assert.equal(outcome.code, 0);
  assert.deepEqual(Object.keys(gemini.hooks).sort(), ['AfterTool', 'BeforeAgent', 'BeforeTool']);
  assert.equal(gemini.hooks.BeforeTool[0].hooks[0].timeout, 10000);
  assert.match(status.text, /Gemini CLI: Lasso records/);
  assert.equal(runHooksCommand('install', { home: folder, agent: 'nobody' }).code, 2);
  assert.deepEqual(Object.keys(HOOK_TARGETS), ['claude', 'codex', 'gemini', 'antigravity', 'cursor', 'copilot']);
});

test('With no other AI tool on this Mac, Claude Code\'s hook goes in as before, and the reply says how to name another', (t) => {
  const folder = home(t, []);

  const outcome = runHooksCommand('install', { home: folder });

  assert.equal(outcome.code, 0);
  assert.deepEqual(outcome.tools.map((tool) => tool.name), ['Claude Code']);
  assert.ok(fs.existsSync(path.join(folder, '.claude', 'settings.json')));
  assert.match(outcome.text, /lasso hooks install codex/);
});

test('Claude Code\'s hook still records as it did, named as Claude\'s by default', async (t) => {
  const notes = folder(t);
  const call = { session_id: 's9', cwd: notes.root, tool_name: 'Edit', tool_use_id: crypto.randomUUID(), tool_input: { file_path: notes.file('notes.md') } };
  await notes.hook(undefined, { hook_event_name: 'PreToolUse', ...call });
  fs.writeFileSync(notes.file('notes.md'), AFTER);
  await notes.hook(undefined, { hook_event_name: 'PostToolUse', ...call });
  await notes.save();

  assert.deepEqual([notes.answer().marks[0].agent.name, notes.answer().marks[0].tool], ['Claude', 'Claude Code']);
});

test('Syncing sets up every AI tool found, leaves Claude Code out when it is not on this Mac, and changes nothing the second time', (t) => {
  const folder = home(t, ['.codex', '.copilot']);

  const first = runHooksCommand('sync', { home: folder });
  const again = runHooksCommand('sync', { home: folder });

  assert.equal(first.code, 0);
  assert.deepEqual(first.tools.map((tool) => tool.name), ['Codex', 'Copilot CLI']);
  assert.equal(fs.existsSync(path.join(folder, '.claude')), false);
  assert.deepEqual(again.tools, []);
  assert.match(again.text, /up to date/);
});

test('Syncing adds a tool installed since, and rewrites a hook whose script has moved', (t) => {
  const folder = home(t, ['.codex']);
  const codexFile = path.join(folder, '.codex', 'hooks.json');
  fs.writeFileSync(codexFile, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command',
    command: '"/old/node" "/Applications/Old Lasso.app/Contents/Resources/app/src/cli/ai-hook.js" --agent codex' }] }] } }));
  fs.mkdirSync(path.join(folder, '.cursor'));

  const synced = runHooksCommand('sync', { home: folder });

  const codex = read(codexFile);
  assert.deepEqual(synced.tools.map((tool) => tool.name), ['Codex', 'Cursor']);
  assert.equal(codex.hooks.PreToolUse.length, 1);
  assert.doesNotMatch(codex.hooks.PreToolUse[0].hooks[0].command, /Old Lasso/);
  assert.ok(fs.existsSync(path.join(folder, '.cursor', 'hooks.json')));
});

test('On Windows each tool is given a command its own shell can run', () => {
  const plain = { platform: 'win32', node: 'C:\\Lasso\\runtime\\node.exe', script: 'C:\\Lasso\\app\\src\\cli\\ai-hook.js' };
  const spaced = { ...plain, node: 'C:\\Users\\A B\\node.exe' };

  // A bare path runs in Command Prompt and in PowerShell alike.
  assert.equal(hookCommand({ ...plain, agent: 'gemini' }),
    'C:\\Lasso\\runtime\\node.exe --disable-warning=ExperimentalWarning C:\\Lasso\\app\\src\\cli\\ai-hook.js --agent gemini');
  assert.match(hookCommand({ ...spaced, agent: 'cursor' }), /^& "C:\\Users\\A B\\node\.exe" /);
  assert.match(hookCommand({ ...spaced, agent: 'codex' }), /^"C:\\Users\\A B\\node\.exe" /);
  const claude = hookCommand(spaced);
  const settings = withLasso({}, claude);
  assert.deepEqual(claude, { command: spaced.node, args: ['--disable-warning=ExperimentalWarning', spaced.script] });
  assert.deepEqual(settings.hooks.PreToolUse[0].hooks, [{ type: 'command', ...claude, timeout: 10 }]);
  assert.match(settings.hooks.PreToolUse[0].matcher, /PowerShell/);
  assert.equal(hookStatus(settings).installed, true);
  assert.match(hookStatus(settings).command, /ai-hook\.js"$/);
  assert.deepEqual(HOOK_TARGETS.claude.remove(settings), {});
});
