// The catalog of AI coding agents Delta knows how to find on a user's computer.
// Detection only ever READS: it looks for a command on PATH, an installed app, a config folder, an environment
// variable NAME, or a local model server. It never runs a login command and never reads or sends a secret value.
//
// Per entry:
//   bins       command names to look for (first hit wins)
//   apps       macOS app bundle names (also Windows/Linux folder hints live in `dirs`)
//   dirs       config folders (relative to home) whose existence means "the user has used this tool"
//   envKeys    environment variable names that mean "an API key for this exists" (value is never read out)
//   terminal   interactive launch in a Delta terminal: { args }   (omit = not launchable from Delta)
//   headless   non-interactive "give it a task, get an answer" support used by the broker (omit = terminal only)
//   install    one-line install hint shown when the agent is missing
//   group      'cli' | 'ide' | 'open-model' for the UI
//
// Headless flags were checked against vendor docs for Gemini CLI, Cursor Agent and OpenCode (Nov 2026); GLM's endpoint
// against docs.z.ai. Kimi/DeepSeek endpoints and the install hints of the smaller CLIs were NOT re-verified: when unsure,
// an agent is terminal-only (the user runs it themselves), never run unattended.

export const CATALOG = [
  { id: 'claude-code', label: 'Claude Code', vendor: 'Anthropic', group: 'cli', bins: ['claude'], binEnv: 'CLAUDE_BIN', dirs: ['.claude'], apps: ['Claude.app'],
    terminal: { kindId: 'claude', args: [], dropEnv: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] }, headless: 'builtin',
    install: 'npm i -g @anthropic-ai/claude-code', site: 'https://claude.com/claude-code' },
  { id: 'codex', label: 'Codex', vendor: 'OpenAI', group: 'cli', bins: ['codex'], binEnv: 'CODEX_BIN', dirs: ['.codex'], apps: ['ChatGPT.app', 'Codex.app'],
    terminal: { kindId: 'codex', args: [], dropEnv: ['OPENAI_API_KEY', 'CODEX_API_KEY'] }, headless: 'builtin',
    install: 'npm i -g @openai/codex', site: 'https://github.com/openai/codex' },
  { id: 'antigravity', label: 'Antigravity', vendor: 'Google', group: 'cli', bins: ['agy'], binEnv: 'ANTIGRAVITY_BIN', dirs: ['.antigravity', '.gemini/antigravity'], apps: ['Antigravity.app'], winApps: ['Antigravity'],
    terminal: { kindId: 'antigravity', args: [], dropEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] }, headless: 'builtin',
    // The desktop app from the website is not enough: Delta needs the `agy` command, which Google installs with these.
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', installWin: 'irm https://antigravity.google/cli/install.ps1 | iex', site: 'https://antigravity.google' },
  { id: 'gemini-cli', label: 'Gemini CLI', vendor: 'Google', group: 'cli', bins: ['gemini'], binEnv: 'GEMINI_BIN', dirs: ['.gemini'], envKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    terminal: { kindId: 'gemini', args: [], dropEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] },
    headless: { args: (prompt) => ['-p', prompt], output: 'text', readOnlyDefault: true },
    install: 'npm i -g @google/gemini-cli', site: 'https://github.com/google-gemini/gemini-cli' },
  { id: 'cursor-agent', label: 'Cursor Agent', vendor: 'Cursor', group: 'cli', bins: ['cursor-agent', 'agent'], binEnv: 'CURSOR_AGENT_BIN', dirs: ['.cursor'], apps: ['Cursor.app'], envKeys: ['CURSOR_API_KEY'],
    terminal: { kindId: 'cursor', args: [], dropEnv: ['CURSOR_API_KEY'] },
    headless: { args: (prompt, { write }) => ['-p', '--trust', '--output-format', 'text', ...(write ? ['--force'] : []), prompt], output: 'text', needsTrust: true },
    install: 'curl https://cursor.com/install -fsS | bash', site: 'https://cursor.com/cli' },
  { id: 'opencode', label: 'OpenCode', vendor: 'SST', group: 'cli', bins: ['opencode'], binEnv: 'OPENCODE_BIN', dirs: ['.config/opencode', '.local/share/opencode'],
    terminal: { kindId: 'opencode', args: [] },
    headless: { args: (prompt) => ['run', prompt], output: 'text' },
    install: 'npm i -g opencode-ai', site: 'https://opencode.ai' },
  { id: 'qwen-code', label: 'Qwen Code', vendor: 'Alibaba', group: 'cli', bins: ['qwen'], binEnv: 'QWEN_BIN', dirs: ['.qwen'],
    terminal: { kindId: 'qwen', args: [] }, install: 'npm i -g @qwen-code/qwen-code', site: 'https://github.com/QwenLM/qwen-code' },
  { id: 'kimi-cli', label: 'Kimi Code', vendor: 'Moonshot', group: 'cli', bins: ['kimi'], binEnv: 'KIMI_BIN', dirs: ['.kimi'], envKeys: ['MOONSHOT_API_KEY'],
    terminal: { kindId: 'kimi', args: [] }, install: 'uv tool install kimi-cli', site: 'https://github.com/MoonshotAI/kimi-cli' },
  { id: 'copilot-cli', label: 'GitHub Copilot CLI', vendor: 'GitHub', group: 'cli', bins: ['copilot'], binEnv: 'COPILOT_BIN', dirs: ['.copilot'],
    terminal: { kindId: 'copilot', args: [] }, install: 'npm i -g @github/copilot', site: 'https://github.com/github/copilot-cli' },
  { id: 'amp', label: 'Amp', vendor: 'Sourcegraph', group: 'cli', bins: ['amp'], binEnv: 'AMP_BIN', dirs: ['.config/amp'],
    terminal: { kindId: 'amp', args: [] }, install: 'npm i -g @sourcegraph/amp', site: 'https://ampcode.com' },
  { id: 'droid', label: 'Droid', vendor: 'Factory', group: 'cli', bins: ['droid'], binEnv: 'DROID_BIN', dirs: ['.factory'],
    terminal: { kindId: 'droid', args: [] }, install: 'curl -fsSL https://app.factory.ai/cli | sh', site: 'https://factory.ai' },
  { id: 'goose', label: 'Goose', vendor: 'Block', group: 'cli', bins: ['goose'], binEnv: 'GOOSE_BIN', dirs: ['.config/goose'],
    terminal: { kindId: 'goose', args: [] }, install: 'brew install block-goose-cli', site: 'https://block.github.io/goose' },
  { id: 'aider', label: 'Aider', vendor: 'Aider', group: 'cli', bins: ['aider'], binEnv: 'AIDER_BIN', dirs: ['.aider'],
    terminal: { kindId: 'aider', args: [] }, install: 'python -m pip install aider-install && aider-install', site: 'https://aider.chat' },
  { id: 'crush', label: 'Crush', vendor: 'Charm', group: 'cli', bins: ['crush'], binEnv: 'CRUSH_BIN', dirs: ['.config/crush'],
    terminal: { kindId: 'crush', args: [] }, install: 'brew install charmbracelet/tap/crush', site: 'https://github.com/charmbracelet/crush' },
  { id: 'cline', label: 'Cline', vendor: 'Cline', group: 'cli', bins: ['cline'], binEnv: 'CLINE_BIN', dirs: ['.cline'],
    terminal: { kindId: 'cline', args: [] }, install: 'npm i -g cline', site: 'https://cline.bot' },

  // Editors with built-in agents: detected so the user sees the full picture, but they are apps, not terminal tools.
  { id: 'cursor-ide', label: 'Cursor (editor)', vendor: 'Cursor', group: 'ide', bins: ['cursor'], apps: ['Cursor.app'], dirs: ['.cursor'], install: 'Download from cursor.com', site: 'https://cursor.com' },
  { id: 'windsurf', label: 'Windsurf', vendor: 'Cognition', group: 'ide', bins: ['windsurf'], apps: ['Windsurf.app'], dirs: ['.codeium/windsurf'], install: 'Download from windsurf.com', site: 'https://windsurf.com' },
  { id: 'vscode-copilot', label: 'VS Code', vendor: 'Microsoft', group: 'ide', bins: ['code'], apps: ['Visual Studio Code.app'], dirs: ['.vscode'], install: 'Download from code.visualstudio.com', site: 'https://code.visualstudio.com' },
  { id: 'zed', label: 'Zed', vendor: 'Zed', group: 'ide', bins: ['zed'], apps: ['Zed.app'], dirs: ['.config/zed'], install: 'Download from zed.dev', site: 'https://zed.dev' },
];

// Open-model providers. These are not separate programs: Delta runs them through an agent CLI (see `via`) or talks to
// a local model server. Detection looks for the key NAME in the environment, or models served on this computer.
export const OPEN_MODELS = [
  { id: 'glm', label: 'GLM (Z.ai)', vendor: 'Z.ai', envKeys: ['ZAI_API_KEY', 'ZHIPU_API_KEY', 'GLM_API_KEY'], via: 'claude-code',
    // Z.ai's Anthropic-compatible endpoint: Claude Code talks to GLM when these two variables are set (docs.z.ai/devpack).
    launchEnv: (key, env) => ({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: key, API_TIMEOUT_MS: '3000000', ...(env.GLM_MODEL ? { ANTHROPIC_MODEL: env.GLM_MODEL } : {}) }),
    install: 'Get a GLM Coding Plan key at z.ai, then set ZAI_API_KEY', site: 'https://docs.z.ai/devpack/quick-start' },
  { id: 'kimi-k2', label: 'Kimi K2 (Moonshot)', vendor: 'Moonshot', envKeys: ['MOONSHOT_API_KEY'], via: 'claude-code',
    launchEnv: (key) => ({ ANTHROPIC_BASE_URL: 'https://api.moonshot.ai/anthropic', ANTHROPIC_AUTH_TOKEN: key }),
    install: 'Get a key at platform.moonshot.ai, then set MOONSHOT_API_KEY', site: 'https://platform.moonshot.ai' },
  { id: 'deepseek', label: 'DeepSeek', vendor: 'DeepSeek', envKeys: ['DEEPSEEK_API_KEY'], via: 'claude-code',
    launchEnv: (key) => ({ ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: key }),
    install: 'Get a key at platform.deepseek.com, then set DEEPSEEK_API_KEY', site: 'https://platform.deepseek.com' },
  { id: 'openrouter', label: 'OpenRouter', vendor: 'OpenRouter', envKeys: ['OPENROUTER_API_KEY'], via: 'opencode', install: 'Get a key at openrouter.ai, then set OPENROUTER_API_KEY', site: 'https://openrouter.ai' },
];

// Local model servers (open models running on this computer: Llama, Qwen, GLM, DeepSeek, gpt-oss...).
export const LOCAL_SERVERS = [
  { id: 'ollama', label: 'Ollama', url: 'http://127.0.0.1:11434/api/tags', bins: ['ollama'], apps: ['Ollama.app'], parse: (j) => (j.models || []).map((m) => m.name), install: 'brew install ollama', site: 'https://ollama.com' },
  { id: 'lm-studio', label: 'LM Studio', url: 'http://127.0.0.1:1234/v1/models', bins: ['lms'], apps: ['LM Studio.app'], parse: (j) => (j.data || []).map((m) => m.id), install: 'Download from lmstudio.ai', site: 'https://lmstudio.ai' },
];
