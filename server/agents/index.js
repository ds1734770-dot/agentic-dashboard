import { claudeCliAgent, codexCliAgent, antigravityCliAgent, genericCliAgent, findBinary } from './cli.js';
import { CATALOG } from './catalog.js';

// What a Claude Code worker may do in "Edit files" mode. Beyond file tools it may run and test the code
// (node, npm test / run scripts, pytest) so it can check its own work, but not arbitrary shell commands.
// Override with CLAUDE_CLI_TOOLS in .env (use "Full access" mode in the composer for everything).
const DEFAULT_CLAUDE_TOOLS = [
  'Read', 'Write', 'Edit', 'Glob', 'Grep',
  'Bash(node:*)', 'Bash(npm test:*)', 'Bash(npm run test:*)', 'Bash(npm run build:*)', 'Bash(npm run lint:*)',
  'Bash(python3 -m pytest:*)', 'Bash(pytest:*)', 'Bash(git status:*)', 'Bash(git diff:*)',
].join(',');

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
      claudeCliAgent({ bin, tools: env.CLAUDE_CLI_TOOLS || DEFAULT_CLAUDE_TOOLS }),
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
    id: 'antigravity',
    label: 'Antigravity (subscription)',
    kind: 'cli',
    bin: 'agy',
    binEnv: 'ANTIGRAVITY_BIN',
    modelEnv: 'ANTIGRAVITY_CLI_MODEL',
    hint: 'Install Antigravity and make sure the `agy` command is on your PATH (or set ANTIGRAVITY_BIN in .env), sign in once, then restart.',
    make: ({ bin }) => antigravityCliAgent({ bin }),
  },
];

// Agents found by discovery that can run a one-shot task become broker workers too (Gemini CLI, Cursor Agent, OpenCode ...).
for (const c of CATALOG) {
  if (!c.headless || c.headless === 'builtin' || DEFINITIONS.some((d) => d.id === c.id)) continue;
  DEFINITIONS.push({
    id: c.id, label: `${c.label} (${c.vendor})`, kind: 'cli', bin: c.bins[0], altBins: c.bins.slice(1), binEnv: c.binEnv,
    hint: `Install ${c.label}: ${c.install}, sign in once, then restart.`,
    make: ({ bin }) => genericCliAgent({ bin, label: c.label, headless: c.headless, dropEnv: [] }),
  });
}

/** Returns { [id]: { id, label, kind, model, available, hint, cli, run } } */
export function buildAgents(env = process.env) {
  const agents = {};
  for (const def of DEFINITIONS) {
    const apiKey = def.envKey ? env[def.envKey] : '';
    const bin = def.kind === 'cli' ? [def.bin, ...(def.altBins || [])].map((n) => findBinary(n, n === def.bin ? env[def.binEnv] : undefined)).find(Boolean) || null : null;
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

/** After a scan or an install: take newly installed agents into the broker's team without a restart (same object). */
export function refreshAgents(agents, env = process.env) {
  return Object.assign(agents, buildAgents(env));
}

export function publicAgentInfo(agents) {
  return Object.values(agents).map(({ run, bin, ...info }) => info);
}

/** Pick the broker: explicit choice, else the first available real agent, else a demo agent. */
export function pickBroker(agents, preferred) {
  if (preferred && agents[preferred]?.available) return preferred;
  const order = ['claude-code', 'codex', 'antigravity'];
  return order.find((id) => agents[id]?.available) || 'claude-code';
}
