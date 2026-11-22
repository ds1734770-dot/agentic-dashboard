import { anthropicAgent } from './anthropic.js';
import { openaiCompatAgent } from './openaiCompat.js';
import { claudeCliAgent, codexCliAgent, findBinary } from './cli.js';
import { mockAgent } from './mock.js';

// To add a new agent: add one entry here. `run({system, prompt, meta}) -> Promise<string>`.
// kind: 'api' = pay-per-token API key, 'cli' = a command-line tool you are logged into, 'demo' = fake.
// Model names are defaults — override them in .env if your account uses different ones.
const DEFINITIONS = [
  {
    id: 'claude-code',
    label: 'Claude Code (subscription)',
    kind: 'cli',
    bin: 'claude',
    binEnv: 'CLAUDE_BIN',
    modelEnv: 'CLAUDE_CLI_MODEL',
    hint: 'Install Claude Code (npm i -g @anthropic-ai/claude-code), run `claude` once to log in, then restart.',
    make: ({ bin, env }) =>
      claudeCliAgent({ bin, tools: env.CLAUDE_CLI_TOOLS || 'Read,Write,Edit,Glob,Grep' }),
  },
  {
    id: 'codex',
    label: 'ChatGPT Codex (subscription)',
    kind: 'cli',
    bin: 'codex',
    binEnv: 'CODEX_BIN',
    modelEnv: 'CODEX_CLI_MODEL',
    hint: 'Install Codex (npm i -g @openai/codex), run `codex` once and choose "Sign in with ChatGPT", then restart.',
    make: ({ bin }) => codexCliAgent({ bin }),
  },
  {
    id: 'claude',
    label: 'Claude (API)',
    kind: 'api',
    envKey: 'ANTHROPIC_API_KEY',
    modelEnv: 'CLAUDE_MODEL',
    model: 'claude-sonnet-5-5',
    make: ({ apiKey, model }) => anthropicAgent({ apiKey, model }),
  },
  {
    id: 'chatgpt',
    label: 'ChatGPT (API)',
    kind: 'api',
    envKey: 'OPENAI_API_KEY',
    modelEnv: 'OPENAI_MODEL',
    model: 'gpt-4o',
    make: ({ apiKey, model }) => openaiCompatAgent({ apiKey, model, baseUrl: 'https://api.openai.com/v1', name: 'OpenAI' }),
  },
  {
    id: 'kimi',
    label: 'Kimi',
    kind: 'api',
    envKey: 'MOONSHOT_API_KEY',
    modelEnv: 'KIMI_MODEL',
    model: 'kimi-k2-0905-preview',
    make: ({ apiKey, model }) => openaiCompatAgent({ apiKey, model, baseUrl: 'https://api.moonshot.ai/v1', name: 'Kimi' }),
  },
  {
    id: 'gemini',
    label: 'Gemini',
    kind: 'api',
    envKey: 'GEMINI_API_KEY',
    modelEnv: 'GEMINI_MODEL',
    model: 'gemini-2.5-pro',
    make: ({ apiKey, model }) =>
      openaiCompatAgent({ apiKey, model, baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', name: 'Gemini' }),
  },
  { id: 'demo-a', label: 'Demo agent A', kind: 'demo', model: 'no key needed', make: () => mockAgent() },
  { id: 'demo-b', label: 'Demo agent B', kind: 'demo', model: 'no key needed', make: () => mockAgent() },
];

/** Returns { [id]: { id, label, kind, model, available, hint, cli, run } } */
export function buildAgents(env = process.env) {
  const agents = {};
  for (const def of DEFINITIONS) {
    const apiKey = def.envKey ? env[def.envKey] : '';
    const bin = def.kind === 'cli' ? findBinary(def.bin, env[def.binEnv]) : null;
    const model = (def.modelEnv && env[def.modelEnv]) || def.model || '';
    const available = def.kind === 'demo' || (def.kind === 'cli' ? Boolean(bin) : Boolean(apiKey));
    agents[def.id] = {
      id: def.id,
      label: def.label,
      kind: def.kind,
      cli: def.kind === 'cli',
      demo: def.kind === 'demo',
      model: def.kind === 'cli' ? model || 'your plan login' : model,
      available,
      hint: def.hint || (def.envKey ? `Add ${def.envKey} to .env to enable` : ''),
      bin,
      run: available
        ? def.make({ apiKey, model, bin, env })
        : async () => { throw new Error(`${def.label} is not set up`); },
    };
    const run = agents[def.id].run;
    if (!run.describe) {
      run.describe = () => ({ cmd: def.kind === 'demo' ? 'demo agent (simulated)' : `${def.label} API request`, model: model || 'default', effort: '', mode: def.kind === 'demo' ? 'simulated' : 'text only (cannot edit files)' });
    }
  }
  return agents;
}

export function publicAgentInfo(agents) {
  return Object.values(agents).map(({ run, bin, ...info }) => info);
}

/** Pick the broker: explicit choice, else the first available real agent, else a demo agent. */
export function pickBroker(agents, preferred) {
  if (preferred && agents[preferred]?.available) return preferred;
  const order = ['claude', 'claude-code', 'chatgpt', 'codex', 'kimi', 'gemini', 'demo-a'];
  return order.find((id) => agents[id]?.available) || 'demo-a';
}
