# Delta

A local dashboard where AI coding agents work together. You describe a task; a **broker agent** plans it, hands the pieces to
your other agents (Claude Code, Codex, Gemini and more), reviews what they return and merges the result. You can also open
real terminals for each agent in a project folder (**Cowork**).

Delta runs **on your own computer**. Your files, your agent logins and your threads never leave it.

```
You ── Delta (localhost:3000) ──► BROKER ──► workers (Claude Code / Codex / Gemini / ...)
                                     ▲  │            │
                                     │  └── plan, review, merge
                                     └──── workers ask the broker; the broker asks another agent and relays (never direct)
```

## Quick start

One line installs everything (no git needed) and puts a **Delta** icon on your computer. Opening the icon starts Delta
in the background and opens it in your browser, like any app. You need **Node.js 20.12+**: the Windows line offers to
install it for you; on a Mac it offers Homebrew, or get it at [nodejs.org](https://nodejs.org).

**Windows**: open **PowerShell** (Start menu, type `PowerShell`) and paste:

```powershell
irm https://raw.githubusercontent.com/ds1734770-dot/agentic-dashboard/main/scripts/install.ps1 | iex
```

Nothing to paste into the old Command Prompt (CMD). If you are already in CMD, use this one line instead:

```bat
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/ds1734770-dot/agentic-dashboard/main/scripts/install.ps1 | iex"
```

**Mac / Linux**: open **Terminal** and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/ds1734770-dot/agentic-dashboard/main/scripts/install.sh | bash
```

Then open **Delta** from the Desktop or Start menu (Windows), Spotlight or Launchpad (Mac), or the applications menu (Linux).
Opening it again while it runs just brings up the browser tab.

- **Stop**: Windows: Start menu > *Stop Delta*. Mac/Linux: `~/.local/bin/delta stop` in Terminal (just `delta stop` if `~/.local/bin` is on your PATH), or the stop command the installer printed.
- **Update**: when a newer version is on GitHub, **Update available** appears in Delta's sidebar; press **Update now** (running agents and terminals close, your data stays). You can also run the same line again. Delta asks GitHub for this every few hours, sending only the repository name and version ids; put `DELTA_UPDATE_CHECK=off` in `~/.delta/.env` to turn it off.
- **Uninstall** (keeps your data in `~/.delta`): Windows `& ([scriptblock]::Create((irm https://raw.githubusercontent.com/ds1734770-dot/agentic-dashboard/main/scripts/install.ps1))) -Uninstall`;
  Mac/Linux `curl -fsSL https://raw.githubusercontent.com/ds1734770-dot/agentic-dashboard/main/scripts/install.sh | bash -s -- --uninstall`.

**Prefer git? (developers)** You need Node.js 20.12+ and git:

```bash
git clone https://github.com/ds1734770-dot/agentic-dashboard.git
cd agentic-dashboard
npm install
npm start          # or: npm run dev   (restarts itself when the code changes)
```

For the agents, install whichever tools you already use (Claude Code, Codex, ...). Delta finds them by itself. No agent
installed? The two built-in **Demo agents** need no keys, so you can try everything.

Open **http://localhost:3000**. The first time, Delta asks you to **create a password** (8+ characters, stored hashed on your computer). There is no default password.

- `npm run doctor` (or `delta doctor`) checks the install (Node version, terminals, port, data folder). `npm run scan` lists the agents found.
- Settings are optional: copy `.env.example` to `.env`.
- Data (threads, schedules, login) lives in the project folder when you run from a clone, otherwise in `~/.delta` (override with `DELTA_HOME`). The installed app runs from `%LOCALAPPDATA%\Delta\app` (Windows) or `~/.delta-app` (Mac/Linux) and logs to `~/.delta/logs/delta.log`.
- macOS and Linux are supported. Windows support was added (agents installed with `npm i -g`, PowerShell terminals, in-page folder picker) but is lightly tested; on Windows, project folders must be inside your user folder (`C:\Users\<you>`).
- If a terminal fails with `posix_spawnp failed`: `chmod +x node_modules/node-pty/prebuilds/*/spawn-helper`. `npm install` compiling `node-pty` needs the Xcode command line tools on macOS (`xcode-select --install`) or `build-essential` on Linux.

## Sharing Delta with others, without deploying anything

Delta is not a hosted service, and it should not become one. **Anyone who can sign in can run commands on the computer it runs on**
(terminals, Shell, the agents themselves). So there are two safe ways to share it:

**1. Everyone runs their own copy (recommended).** Your friend pastes the one install line from *Quick start* above. They get their own
password, their own threads, their own agent logins, and everything stays on their machine. Nothing to host, nothing to pay for.

**2. You reach your own Delta from another device (phone, laptop).** Use [Tailscale](https://tailscale.com), a private network
between your own devices:

```bash
tailscale serve --bg --https=8443 3000
# then open  https://<your-mac>.<your-tailnet>.ts.net:8443  on a device signed in to the same Tailscale account
```

Delta keeps listening on `127.0.0.1` only; Tailscale forwards to it, and the link works only for devices on your tailnet. The phone layout
(`mobile.css`) kicks in automatically. Folder dialogs open as an in-page list on the phone instead of a Finder window on the Mac.

**What not to do.** Don't open a public tunnel (ngrok, Cloudflare Tunnel, port forwarding) or set `HOST=0.0.0.0` to hand a stranger a link:
a password is then the only thing between the internet and a shell on your computer. If you must, set a long `DASHBOARD_PASSWORD`,
keep `TERMINALS_ALLOW_REMOTE` off, and treat every person with the link as someone with access to your machine. Also: Anthropic's terms
don't allow offering your Claude.ai login to other people, so a friend should sign in to their own Claude/ChatGPT.

## What you get

**Chat**: tasks with the broker's team
- **New task**: a single input with a `+` for files, plus plain-text choices under it: **Choose folder**, the agents, and the permission mode.
  Each new task starts with no folder; **Choose folder** opens your computer's own folder window (Finder on macOS, the Explorer folder window on Windows; an in-page list on Linux and other devices).
- **Permission mode** (dropdown): **Plan mode** (the broker shows its plan and waits for your OK), **Auto mode** (agents edit files in the folder) or **Bypass permissions** (agents may also run commands). The reply box in an open task has the same dropdown and starts in the mode the task used.
- **Attach anything**: click `+`, paste, or **drag and drop** photos, PDFs and other files onto the box (up to 20 MB each; program files are refused). Agents read them from Delta's uploads folder.
- **Threads**: every task is a conversation. Follow up and the same team carries on with the earlier messages and folder remembered. Threads survive a restart.
- **Live team picture** while it works; when done it folds to one line. The full log and files are under *Technical details*. If the broker needs you, its question appears in the chat.
- **Composer extras**: `@file` mentions, `/commands` (`/plan /readonly /edit /full /review /undo /commit /test /stop /export /new`), arrow-up prompt history, voice dictation (browsers that support it).
- **Side panel** (top-right icons, opens as a narrow panel you can drag wider):
  - **Terminal**: a real shell in the project folder, plus an *Agent output* tab showing what each agent is running.
  - **Changes**: files created, changed or deleted, as colored diffs. Discard one file or undo a whole message (the folder is checkpointed before each message).
  - **Files**: browse the project folder and open files. HTML files preview in an isolated frame.
  - **Git**: status, commit (the broker can write the message), new branch, push.
  - **Preview**: shows a running localhost app.
- **Sidebar**: search, pin, rename, archive, delete, folder groups, a "needs you" badge, optional browser notifications, **Schedules** (recurring unattended tasks), **Team knowledge** (what the broker knows about each agent), **Agents on this computer**, **Usage** (only for the `claude` / `codex` tools installed on this computer) and **Export** of a thread as Markdown.

**Cowork**: real terminals in a project folder
- Pick a folder, then open terminals for Shell, Claude Code, Codex, Gemini and more, or **Launch team…** to open several at once.
- Layouts: tabs, auto grid, side by side, stacked. Maximize, rename, restart or close any terminal. A bar at the bottom sends one prompt to all terminals, the focused one, or one agent type.
- Terminals keep running when you leave the view or refresh, and re-attach with their recent output. They stop when the Delta server stops.
- An optional browser and file pane sit next to the terminals.
- **Board**: every agent you start is remembered (`data/ledger.json`), grouped by project, with its state (working, waiting for you, stopped) and how long. Closing a terminal, refreshing the page or restarting Delta keeps the row; **Resume** reopens it (Claude picks its conversation back up by session id, Codex continues its latest session in that folder). Projects stay listed after their last agent is closed.
- The command bar on the Board starts a task: write it and press Enter. `/who` chooses the agent, `/where` the project folder (or click a project's name).
- `delta agents` lists the remembered sessions from any terminal, each with a link like `http://localhost:3000/#agent=<id>` that jumps straight to that agent. Ask another agent "where is the agent that was doing X?" and have it run this command.

### Agents are found automatically

On every start (and from **Agents on this computer** or `npm run scan`) Delta looks for AI agents already on your computer:

| Kind | Found | What Delta does with it |
|---|---|---|
| Claude Code, Codex, Antigravity | command on PATH | terminals **and** broker workers (your subscription login, no API key) |
| Gemini CLI, Cursor Agent, OpenCode | command on PATH | terminals **and** broker workers (one-shot text answers) |
| Qwen Code, Kimi, Copilot CLI, Amp, Droid, Goose, Aider, Crush, Cline | command on PATH | terminals |
| Cursor, Windsurf, VS Code, Zed | app / command | listed (editors, not terminal tools) |
| GLM (Z.ai), Kimi K2, DeepSeek | `ZAI_API_KEY`, `MOONSHOT_API_KEY`, `DEEPSEEK_API_KEY` set | opens Claude Code pointed at that provider |
| Ollama, LM Studio | running locally | lists the local open models |

Discovery only reads: it looks for programs, folders and key *names*, runs `<tool> --version`, and never reads a key's value or logs in for you.
**Agents that are missing have an Install button** in the panel. It runs the agent's install command (npm, uv, brew or the vendor's installer) on your computer, as you. The command comes from `server/agents/catalog.js` and must pass a strict allowlist; the browser only sends the agent's name.
Add a new agent by adding one entry to that catalog.

### The broker manages the team

Before it plans, the broker reads its **team notes**: which models each agent has, what each is good at and which effort levels it accepts. For every task it decides:
whether one agent is enough or the work should be split in parallel, whether it needs **research** first, which agent, **model and effort** fit each step, and which **different agent reviews** each step
(a command-line reviewer opens the real files read-only). Untick *Let the broker choose each agent's model and effort* in the agents menu to use each agent's own default.
Notes are saved in `data/knowledge.json` (Codex's model list comes from its own CLI; Claude's descriptions from Anthropic's docs when you press *Refresh from official sources*).

### Using your Claude / ChatGPT subscriptions

Two workers run the command-line tools you are already logged into, so no API key or API bill is needed:

| Worker | Tool | One-time setup |
|---|---|---|
| Claude Code | `claude -p` | `npm i -g @anthropic-ai/claude-code`, run `claude` and log in |
| ChatGPT Codex | `codex exec` | `npm i -g @openai/codex`, run `codex`, choose "Sign in with ChatGPT" |

(Or press **Install** in *Agents on this computer*.) Your plan's usage limits apply. The **Usage** pills in the sidebar show how much of each plan is used.
API keys are removed from these tools' environment on purpose, so they bill your subscription, not the API.

### How a run works

1. **Plan**: the broker splits the task into subtasks and assigns each to a worker (or asks you one question).
2. **Work**: workers run in parallel where possible. A worker that needs information asks the broker, which gets it from finished work or another agent.
3. **Review**: another agent approves each result or sends it back once with notes.
4. **Merge**: the broker combines everything into `final/result.md`.

Every run lives in `runs/<id>/` (`task.md`, `plan.json`, `agents/…`, `handoffs/*.json`, `final/result.md`, `log.jsonl`).

### Optional: Crazy session

A sidebar button that works through a queue of project ideas kept in a notes vault (Obsidian-style) using whichever of Claude or Codex has more plan room left.
It needs your own vault with a `check_ideas.py` queue checker; point Delta at it with `CRAZY_IDEAS_DIR` and `CRAZY_PROJECTS_DIR`. Ignore it if you don't have one.

### Reply from another device (webhook)

Set `NOTIFY_WEBHOOK_URL` and the broker POSTs `{runId, question, replyUrl}` whenever it needs you. Answer from anywhere:

```bash
curl -X POST "$PUBLIC_URL/api/runs/<runId>/reply" \
  -H "x-hook-token: $HOOK_TOKEN" -H "content-type: application/json" \
  -d '{"answer":"Beginners"}'
```

## Security

- By default **only this computer** can open Delta. Other websites can't call it (Origin check); login attempts are rate-limited; the password is stored as a salted hash.
- Terminals run only while `HOST=127.0.0.1`; for other devices set `TERMINALS_ALLOW_REMOTE=1` **and** a strong `DASHBOARD_PASSWORD`.
- Chosen folders must be inside your home folder (the whole home folder is refused as too broad); at most 12 terminals run at once.
- Dashboard secrets (password, session secret, hook token) are never passed to a terminal or agent.
- **Bypass permissions**, Shell and terminals let whoever is signed in run commands as you. See also [SECURITY.md](SECURITY.md) and [docs/PRODUCTION-READINESS.md](docs/PRODUCTION-READINESS.md).

## Where to customize

| Want to change… | Edit |
|---|---|
| Broker personality / rules | `BROKER_SYSTEM` in `server/broker.js` |
| Add or change an agent, default models | `server/agents/catalog.js`, `server/agents/index.js` |
| Limits (subtasks, retries, info requests) | `server/config.js` |
| Look and feel | `public/assets/style.css` (colors are variables at the top), `public/app.html` |
| What the broker knows | `server/knowledge.js` |
| Side panel / task terminal | `public/assets/pane.js`, `task-terminal.js`, `task-panels.css` |
| Cowork terminals (server / browser) | `server/terminals.js` / `public/assets/terminals.js` |
| Folder rules | `server/folders.js` |

## Development

```bash
npm test        # no network or real agents needed
npm run dev     # restart on changes
```

CI runs the tests on Linux and macOS (Node 20, 22, 24) and Windows (Node 22, 24). See [CONTRIBUTING.md](CONTRIBUTING.md). The `demos/` folder holds design experiments and is not part of the app.

## Known limits

- The API agents (Claude/ChatGPT/Kimi/Gemini keys) only chat; the subscription workers and CLI agents are the ones that edit files. Running commands is off for Claude Code unless you pick Bypass permissions or set `CLAUDE_CLI_TOOLS`.
- Antigravity has no public API, so Gemini stands in as a broker worker.
- One account per install; there are no user roles. It is a personal tool, not a team server.
- Windows support is new and lightly tested; there, one-click install covers agents installed with `npm i -g`, and Antigravity through Google's PowerShell installer. Not tested on a clean machine other than the author's.

## License

[MIT](LICENSE). Use it, change it, share it. Note that the AI agents you connect (Claude Code, Codex, ...) have their own terms.
