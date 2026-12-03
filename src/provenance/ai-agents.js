// The frontier AIs Lasso names, and the coding tools whose hooks report what
// they write. A tool that runs one maker's models is credited to that AI
// (Codex's edits are ChatGPT's); a tool that runs many (Cursor, Copilot) is
// credited to the maker of the model its payload names, or to itself when
// the payload names none Lasso knows. Kept small: the hook loads it on
// every tool call.

/** Each AI by the start of its name, as a key of lower-case letters and digits. */
export const KNOWN_AGENTS = [
  ['claude', 'Claude'], ['anthropic', 'Claude'],
  ['chatgpt', 'ChatGPT'], ['codex', 'ChatGPT'], ['openai', 'ChatGPT'],
  ['gemini', 'Gemini'], ['antigravity', 'Gemini'],
  ['copilot', 'Copilot'], ['perplexity', 'Perplexity'], ['mistral', 'Mistral'], ['lechat', 'Mistral'],
  ['grok', 'Grok'], ['deepseek', 'DeepSeek'], ['metaai', 'Meta AI'], ['qwen', 'Qwen'], ['kimi', 'Kimi'],
  ['cursor', 'Cursor'],
];

/** Model names by maker: each pattern is tested against the whole name, lower case. */
const MODEL_MAKERS = [
  [/^(?:anthropic\/)?claude/, 'Claude'],
  [/^(?:openai\/)?(?:gpt|chatgpt|codex|o\d)(?:\b|[-.\d])/, 'ChatGPT'],
  [/^(?:google\/)?gemini/, 'Gemini'],
  [/^(?:x-?ai\/)?grok/, 'Grok'],
  [/^(?:deepseek\/)?deepseek/, 'DeepSeek'],
  [/^(?:mistral(?:ai)?\/)?(?:mistral|devstral|codestral|magistral|ministral|mixtral)/, 'Mistral'],
  [/^(?:meta(?:-llama)?\/)?llama/, 'Meta AI'],
  [/^(?:qwen\/)?qwen/, 'Qwen'],
  [/^(?:moonshot(?:ai)?\/)?kimi/, 'Kimi'],
];

/** The AI whose model this is, or null for a name no maker is known for. */
export function agentForModel(model) {
  const name = String(model ?? '').trim().toLowerCase();
  if (!name) return null;
  return MODEL_MAKERS.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/**
 * The coding tools whose hooks Lasso reads, by the key its hook is
 * installed with: the tool's name as cards say it, and the AI its writing
 * is credited to (null: the maker of the model each payload names).
 */
export const HOOK_AGENTS = {
  claude: { tool: 'Claude Code', agent: 'Claude' },
  codex: { tool: 'Codex', agent: 'ChatGPT' },
  gemini: { tool: 'Gemini CLI', agent: 'Gemini' },
  antigravity: { tool: 'Antigravity', agent: 'Gemini' },
  cursor: { tool: 'Cursor', agent: null, fallback: 'Cursor' },
  copilot: { tool: 'Copilot CLI', agent: null, fallback: 'Copilot' },
};

/** The AI a tool's write is credited to, given the model its payload names. */
export function creditFor(agentKey, model) {
  const known = HOOK_AGENTS[agentKey] ?? HOOK_AGENTS.claude;
  return known.agent ?? agentForModel(model) ?? known.fallback;
}
