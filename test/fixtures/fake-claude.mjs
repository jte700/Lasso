// A stand-in for Claude Code in tests: `claude auth status` and `claude -p`
// with stream-json output, answered by a script instead of a model. Given a
// prompt on stdin, it connects to the MCP server named in --mcp-config, says
// a few words and calls lasso_search for the prompt's last word (words said
// before a tool call, which are not the answer), then writes a sentence
// citing the first value it was shown.
//
// What it does differently is chosen by the prompt and by FAKE_CLAUDE_*:
//   prompt contains "fail"      the run ends with a usage-limit error
//   prompt contains "slow"      one delta, then it waits to be stopped
//   FAKE_CLAUDE_SIGNED_OUT=1    auth status reports it is not logged in
//   FAKE_CLAUDE_REJECT_FLAGS=1  started with --effort, it refuses to run
//   FAKE_CLAUDE_LOG=<file>      each run's arguments, tools and stop are appended there

import fs from 'node:fs';

const argv = process.argv.slice(2);
const log = (entry) => { if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(entry)}\n`); };
const emit = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const event = (body) => emit({ type: 'stream_event', event: body });

if (argv[0] === 'auth' && argv[1] === 'status') {
  const signedIn = !process.env.FAKE_CLAUDE_SIGNED_OUT;
  process.stdout.write(`${JSON.stringify({ loggedIn: signedIn, authMethod: signedIn ? 'claude.ai' : 'none', subscriptionType: signedIn ? 'pro' : null })}\n`);
  process.exit(signedIn ? 0 : 1);
}
// The test runner runs every file under test/, this one included: run that way, it has nothing to do.
if (!argv.includes('-p')) process.exit(0);
if (process.env.FAKE_CLAUDE_REJECT_FLAGS && argv.includes('--effort')) {
  process.stderr.write("error: unknown option '--effort'\n");
  process.exit(1);
}
const option = (name) => argv[argv.indexOf(name) + 1];
log({ args: argv, pid: process.pid });
process.on('SIGTERM', () => { log({ stopped: true }); process.exit(143); });

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const url = JSON.parse(option('--mcp-config')).mcpServers.lasso.url;
let nextId = 1;
async function rpc(method, params) {
  const id = method.startsWith('notifications/') ? undefined : nextId++;
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  return id === undefined ? response.status : (await response.json()).result;
}

await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } });
await rpc('notifications/initialized', {});
const { tools } = await rpc('tools/list', {});
log({ url, tools: tools.map((tool) => tool.name) });
emit({ type: 'system', subtype: 'init', tools: tools.map((tool) => `mcp__lasso__${tool.name}`), mcp_servers: [{ name: 'lasso', status: 'connected' }] });

if (/fail/.test(prompt)) {
  emit({ type: 'result', subtype: 'success', is_error: true, result: 'You have reached your usage limit.' });
  process.exit(1);
}

const message = (deltas, stop, toolUse = false) => {
  event({ type: 'message_start', message: { role: 'assistant' } });
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  for (const text of deltas) event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
  event({ type: 'content_block_stop', index: 0 });
  if (toolUse) event({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', name: 'mcp__lasso__lasso_search', input: {} } });
  if (stop) event({ type: 'message_delta', delta: { stop_reason: stop } });
  event({ type: 'message_stop' });
};

// The person's prompt is the first line; Lasso's own first search follows it.
const word = prompt.trim().split('\n')[0].split(/\s+/).at(-1);
message(['Let me look ', 'that up.'], 'tool_use', true);
const shown = (await rpc('tools/call', { name: 'lasso_search', arguments: { queries: [word] } })).content[0].text;
const found = /\[(\d+)\] ([^\n:]+): ([^\n]+)/.exec(shown);

if (/slow/.test(prompt)) {
  event({ type: 'message_start', message: { role: 'assistant' } });
  // Past the length words are held for, so they arrive at once.
  event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `Starting ${'.'.repeat(200)}` } });
  setInterval(() => {}, 1000);
} else {
  message(found ? [`${found[2]} is [[${found[1]}|`, `${found[3]}]]`, '. Nothing else is known.'] : ['Nothing is known.'], 'end_turn');
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'done' });
}
