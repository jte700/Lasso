// A stand-in for GitHub's Copilot CLI in tests: `copilot -p <prompt>` with
// JSON output, answered by a script instead of a model, in the event shapes
// the real CLI writes. It connects to the MCP server named in
// --additional-mcp-config, says a few words and calls lasso_search for the
// last word of the person's request (words said before a tool call, which are
// not the answer), then writes a sentence citing the first value it was shown.
//
// What it does differently is chosen by the prompt and by FAKE_COPILOT_*:
//   prompt contains "fail"       the run ends with a quota error
//   prompt contains "slow"       one delta, then it waits to be stopped
//   FAKE_COPILOT_SIGNED_OUT=1    it finds no sign-in, as the real CLI says it
//   FAKE_COPILOT_LOG=<file>      each run's arguments, environment, tools and stop are appended there

import fs from 'node:fs';

const argv = process.argv.slice(2);
const log = (entry) => { if (process.env.FAKE_COPILOT_LOG) fs.appendFileSync(process.env.FAKE_COPILOT_LOG, `${JSON.stringify(entry)}\n`); };
const emit = (type, data = {}) => process.stdout.write(`${JSON.stringify({ type, data })}\n`);
const finish = (exitCode) => {
  process.stdout.write(`${JSON.stringify({ type: 'result', sessionId: 'fake', exitCode })}\n`);
  process.exit(exitCode);
};

// The test runner runs every file under test/, this one included: run that way, it has nothing to do.
if (!argv.includes('-p')) process.exit(0);
const option = (name) => argv[argv.indexOf(name) + 1];
const prompt = option('-p');
log({ args: argv, pid: process.pid, pluginDirOnly: process.env.COPILOT_PLUGIN_DIR_ONLY ?? null });
process.on('SIGTERM', () => { log({ stopped: true }); process.exit(143); });

if (process.env.FAKE_COPILOT_SIGNED_OUT) {
  process.stderr.write('Error: No authentication information found.\n\nTo authenticate, you can use any of the following methods:\n'
    + "  • Start 'copilot' and run the '/login' command\n");
  finish(1);
}

const url = JSON.parse(option('--additional-mcp-config')).mcpServers.lasso.url;
let nextId = 1;
async function rpc(method, params) {
  const id = method.startsWith('notifications/') ? undefined : nextId++;
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  return id === undefined ? response.status : (await response.json()).result;
}

await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-copilot', version: '0' } });
await rpc('notifications/initialized', {});
const { tools } = await rpc('tools/list', {});
log({ url, tools: tools.map((tool) => tool.name) });
emit('session.start', { sessionId: 'fake', producer: 'copilot-agent' });

if (/fail/.test(prompt)) {
  emit('session.error', { errorType: 'quota', message: 'You have exceeded your Copilot quota.' });
  finish(1);
}

const message = (deltas, toolRequests = []) => {
  emit('assistant.message_start', { messageId: String(nextId) });
  for (const deltaContent of deltas) emit('assistant.message_delta', { messageId: String(nextId), deltaContent });
  emit('assistant.message', { messageId: String(nextId), content: deltas.join(''), toolRequests });
};

// The person's request is the line after Lasso's instructions; Lasso's own first search follows it.
const word = prompt.split("The user's request:\n\n")[1].split('\n')[0].trim().split(/\s+/).at(-1);
message(['Let me look ', 'that up.'], [{ toolCallId: 'call-1', name: 'lasso-lasso_search' }]);
emit('tool.execution_start', { toolCallId: 'call-1', toolName: 'lasso-lasso_search', arguments: { queries: [word] }, mcpServerName: 'lasso' });
const shown = (await rpc('tools/call', { name: 'lasso_search', arguments: { queries: [word] } })).content[0].text;
emit('tool.execution_complete', { toolCallId: 'call-1', success: true });
const found = /\[(\d+)\] ([^\n:]+): ([^\n]+)/.exec(shown);

if (/slow/.test(prompt)) {
  emit('assistant.message_start', { messageId: 'slow' });
  // Past the length words are held for, so they arrive at once.
  emit('assistant.message_delta', { messageId: 'slow', deltaContent: `Starting ${'.'.repeat(200)}` });
  setInterval(() => {}, 1000);
} else {
  message(found ? [`${found[2]} is [[${found[1]}|`, `${found[3]}]]`, '. Nothing else is known.'] : ['Nothing is known.']);
  emit('assistant.turn_end', { turnId: '0' });
  finish(0);
}
