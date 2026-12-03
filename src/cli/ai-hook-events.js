// What a coding tool's hook payload says, read the same way whichever tool
// sent it. Claude Code, Codex and Copilot CLI (in its Claude-shaped form)
// send snake_case fields; Gemini CLI names its events BeforeTool and
// AfterTool; Antigravity sends camelCase with a toolCall; Cursor reports an
// edit once made (afterFileEdit) and a command when it finished. Each
// becomes { phase, key, session, model, prompt, toolName, paths, command,
// cwd, startedAt }: a prompt, or the start or finish of a file edit or a
// command. Nothing here reads a file or the library.

import crypto from 'node:crypto';

const PRE = new Set(['pretooluse', 'beforetool']);
const POST = new Set(['posttooluse', 'aftertool', 'afterfileedit']);
const PROMPT = new Set(['userpromptsubmit', 'userpromptsubmitted', 'beforeagent', 'beforesubmitprompt', 'preinvocation']);

/** Tools that run a shell command. */
const SHELL_TOOLS = new Set(['bash', 'shell', 'run_shell_command', 'run_command', 'exec_command', 'powershell', 'terminal']);
/** Tools that write or edit a file named in their arguments. */
const FILE_TOOLS = new Set(['write', 'edit', 'multiedit', 'notebookedit', 'write_file', 'replace', 'edit_file', 'create',
  'str_replace_editor', 'str_replace', 'search_replace', 'multi_edit', 'apply_patch']);
/** The argument names tools give the file they write. */
const PATH_FIELDS = ['file_path', 'path', 'Path', 'notebook_path', 'absolute_path', 'target_file', 'filePath', 'TargetFile'];
const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm;

const text = (value) => (typeof value === 'string' && value.trim() ? value : null);

/** Arguments as an object, from an object or a JSON string. */
function argumentsOf(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** The files a patch in Codex's apply_patch form adds, changes, removes or moves to. */
export function patchFiles(patch) {
  if (typeof patch !== 'string' || !patch.includes('*** ')) return [];
  const found = [];
  for (const match of patch.matchAll(PATCH_FILE)) {
    const named = (match[1] ?? match[2]).trim();
    if (named && !found.includes(named)) found.push(named);
  }
  return found;
}

function commandOf(input) {
  const command = input.command ?? input.CommandLine ?? input.cmd;
  if (Array.isArray(command)) return command.map(String).join(' ');
  return typeof command === 'string' ? command : null;
}

/** The files a file tool writes, by its arguments; a patch may name several. */
function pathsOf(toolName, input, payload) {
  const patch = toolName === 'apply_patch' ? (typeof input === 'string' ? input : input.command ?? input.input ?? input.patch) : null;
  if (patch) return patchFiles(patch);
  for (const field of PATH_FIELDS) {
    const named = text(input[field]) ?? text(payload[field]);
    if (named) return [named];
  }
  return [];
}

/** How long a finished command ran, in ms, when the payload says. */
function durationOf(payload) {
  const value = Number(payload.duration ?? payload.duration_ms);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * What one hook payload reports, or null when it reports nothing Lasso
 * records. `now` stamps it; a finished command's start is `now` less its
 * duration.
 */
export function hookCall(payload, { now = new Date() } = {}) {
  if (!payload || typeof payload !== 'object') return null;
  const eventName = String(payload.hook_event_name ?? payload.hookEventName ?? '').toLowerCase();
  const session = text(payload.session_id) ?? text(payload.sessionId) ?? text(payload.conversation_id) ?? text(payload.conversationId);
  const model = text(payload.model) ?? text(payload.modelName) ?? text(payload.model_id);
  const cwd = text(payload.cwd) ?? text(payload.workspace_roots?.[0]) ?? text(payload.workspacePaths?.[0]);
  const base = { session, model, cwd, transcript: text(payload.transcript_path) ?? text(payload.transcriptPath) };
  if (PROMPT.has(eventName)) {
    const prompt = text(payload.prompt) ?? text(payload.lastUserInput);
    return prompt ? { ...base, phase: 'prompt', prompt } : null;
  }
  const phase = PRE.has(eventName) ? 'pre' : POST.has(eventName) ? 'post' : null;
  if (!phase) return null;
  const edited = eventName === 'afterfileedit';
  const toolName = edited ? 'write' : String(payload.tool_name ?? payload.toolName ?? payload.toolCall?.name ?? '');
  const tool = toolName.toLowerCase();
  const input = argumentsOf(payload.tool_input ?? payload.toolArgs ?? payload.toolCall?.args);
  const key = text(payload.tool_use_id) ?? text(payload.toolCall?.id) ?? (edited ? text(payload.generation_id) : null)
    ?? crypto.createHash('sha1').update(`${session}\n${toolName}\n${JSON.stringify(input)}\n${payload.file_path ?? ''}`).digest('hex');
  if (SHELL_TOOLS.has(tool)) {
    const command = commandOf(input);
    // A shell command that is itself a patch (Codex runs apply_patch through its shell too) writes the files it names.
    const patched = patchFiles(command);
    if (patched.length) return { ...base, phase, key, toolName: 'Edit', paths: patched };
    const duration = phase === 'post' ? durationOf(payload) : null;
    return { ...base, phase, key, toolName: 'Bash', command,
      startedAt: duration === null ? null : new Date(now.getTime() - duration).toISOString() };
  }
  if (!FILE_TOOLS.has(tool)) return null;
  const paths = pathsOf(tool, input, payload);
  return paths.length ? { ...base, phase, key, toolName: 'Edit', paths } : null;
}
