// Lasso's lookups lent to one writer run as an MCP server over HTTP, for
// writers that take their tools that way (Claude Code). Each run gets its own
// address with an unguessable token, open only while it writes; the server
// listens on 127.0.0.1 alone. Only what a tool server needs of streamable
// HTTP is answered: initialize, ping, tools/list and tools/call, each with
// one JSON reply, and notifications with 202. Nothing is streamed back.

import { randomBytes } from 'node:crypto';
import { PROTOCOL_VERSIONS } from '../agent/mcp.js';

const SERVER_VERSION = '1.0.0';
const TOKEN_BYTES = 24;
export const TOOL_PATH = '/api/writing/tools/';

const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
const refuse = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

export class WriterToolEndpoint {
  constructor() {
    this.lent = new Map();
  }

  /**
   * Opens `tools` to one writer: `callTool(name, input)` answers each call.
   * Returns the path to give the writer and `close()`, after which the path answers 404.
   */
  lend({ tools, callTool }) {
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    this.lent.set(token, { tools, callTool });
    return { path: `${TOOL_PATH}${token}`, close: () => this.lent.delete(token) };
  }

  /** Whether `token` names a run still writing. */
  isOpen(token) {
    return this.lent.has(token);
  }

  /** The JSON-RPC reply to `body` (one message or a batch), or null when it held only notifications. */
  async answer(token, body) {
    const run = this.lent.get(token);
    if (!run) return null;
    if (Array.isArray(body)) {
      const replies = (await Promise.all(body.map((message) => this.answerOne(run, message)))).filter(Boolean);
      return replies.length ? replies : null;
    }
    return this.answerOne(run, body);
  }

  async answerOne(run, message) {
    if (message === null || typeof message !== 'object' || typeof message.method !== 'string') {
      return refuse(message?.id, -32600, 'Not a JSON-RPC request.');
    }
    // A notification (no id) needs no reply.
    if (message.id === undefined) return null;
    const { id, method, params = {} } = message;
    if (method === 'initialize') {
      const asked = params.protocolVersion;
      return reply(id, { protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} }, serverInfo: { name: 'lasso', version: SERVER_VERSION } });
    }
    if (method === 'ping') return reply(id, {});
    if (method === 'tools/list') {
      return reply(id, { tools: run.tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema,
        annotations: { readOnlyHint: true, openWorldHint: false } })) });
    }
    if (method === 'tools/call') {
      try {
        const text = await run.callTool(params.name, params.arguments ?? {});
        return reply(id, { content: [{ type: 'text', text: String(text) }] });
      } catch (error) {
        return reply(id, { content: [{ type: 'text', text: `Failed: ${error.message}` }], isError: true });
      }
    }
    return refuse(id, -32601, `Lasso does not offer ${method}.`);
  }
}
