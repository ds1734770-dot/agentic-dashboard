# Delta

A dashboard where several AI agents co-work on one task, led by a **broker agent**.

```
You ── dashboard ──► BROKER ──► workers (Claude / ChatGPT / Kimi / Gemini / demo)
                       ▲  │            │
                       │  └── plan, review, merge
                       └──── workers ask the broker for info; the broker fetches it
                             from another agent and relays it (never direct)
```

## Install and run

Needs Node.js 20.12 or newer (https://nodejs.org).

```bash
npm install
npm start               # or: npm run dev   (restarts itself when the code changes)
```

Open http://localhost:3000. **The first time, Delta asks you to create your password** (8+ characters, stored hashed in its data folder).
There is no default password. To manage it yourself, set `DASHBOARD_PASSWORD` in `.env`; `npx delta set-password` changes it later.
Settings are optional: copy `.env.example` to `.env`.

The `delta` command (`bin/delta.js`) also offers `delta scan` (list agents found), `delta doctor` (check the install) and `delta --help`.
Data lives in the project folder when you run from a git checkout, otherwise in `~/.delta` (override with `DELTA_HOME`).

The product page is at http://localhost:3000/platform (no sign-in needed). Its animations are vanilla ports of [React Bits](https://reactbits.dev) components in `public/assets/site/`.
By default only this computer can open the dashboard; set `HOST=0.0.0.0` in `.env` to allow other devices (use a strong password if you do; terminals stay off remotely unless `TERMINALS_ALLOW_REMOTE=1`).
The two **Demo agents** need no keys, so you can try the whole flow immediately.
Put `[[ask]]` in a task to watch the broker pause and ask you a question.

## Agents are found automatically

On every start (and from **Agents on this computer** in the sidebar, or `delta scan`) Delta looks for AI agents already on the computer:

| Kind | Found | What Delta does with it |
|---|---|---|
| Claude Code, Codex, Antigravity | command on PATH | terminals **and** broker workers (subscription login, no API key) |
| Gemini CLI, Cursor Agent, OpenCode | command on PATH | terminals **and** broker workers (one-shot text answers) |
| Qwen Code, Kimi, Copilot CLI, Amp, Droid, Goose, Aider, Crush, Cline | command on PATH | terminals |
| Cursor, Windsurf, VS Code, Zed | app / command | listed (editors, not terminal tools) |
| GLM (Z.ai), Kimi K2, DeepSeek | `ZAI_API_KEY`, `MOONSHOT_API_KEY`, `DEEPSEEK_API_KEY` set | opens Claude Code pointed at that provider |
| Ollama, LM Studio | running on this computer | lists the local open models (GLM, Qwen, Llama, ...) |

Discovery only reads: it looks for programs, folders and key *names*, runs `<tool> --version`, and never reads a key's value, logs in for you, or changes another tool's settings.
The catalog is one file, `server/agents/catalog.js`: add an entry and the new agent appears everywhere.

## Working in a project folder

On the home page, click **Choose folder** (above the task box) and pick a folder inside your home folder.
The subscription workers (Claude Code, Codex) then read and edit the real files there; the API agents can only advise.

- The broker is told what's in the folder and to give parallel subtasks separate files.
- When the run finishes, **Changes in your folder** lists what was created, modified or deleted.
- Without a folder, workers use their own folder inside the run (`runs/<id>/agents/<agent>/workspace/`).
- The whole home folder is refused as too broad. If the folder isn't a git repo, the page warns you, because changes are hard to undo. `git init` first if it matters.
- Your last folder and agent choices are remembered in the browser.

## Threads: keep chatting with the team

Every task is a conversation. After the team answers, type a follow-up in the box at the bottom and the same team
carries on, with the earlier messages, results and folder remembered. Simple messages ("thanks", "explain that part")
are answered by the broker directly without calling any agent. Threads survive a server restart.

While the team works you see a live picture: the broker on top, the agents below, small lights travelling the wires
(delegating, reporting, asking for information). When the work is done it folds into one line you can expand; the full
log and files are under "Technical details". If the broker needs you, its question appears in the chat and you answer
in the same box.

## The broker manages the team

Before it plans, the broker reads its **team notes** (Team tab): which models each agent has, what each is good at,
and which effort levels they accept. Then, for every task, it decides on its own:

- whether one agent is enough or the work should be split and run in parallel;
- whether the topic needs **research** first (a research step can use the web, and later steps wait for it);
- which agent, **model and effort** (low/medium/high…) fit each step: light and quick for simple parts, stronger for hard ones;
- which **different agent reviews** each step. A command-line reviewer (Claude Code or Codex) opens the real files read-only.

Untick *Let the broker choose each agent's model and effort* (agents menu) to use each agent's own default model instead.

Where the notes come from, all saved in `data/knowledge.json`:
- **Codex**: the model catalog the Codex CLI downloads from OpenAI for your account (`~/.codex/models_cache.json`).
- **Claude Code**: model aliases read from the installed CLI; descriptions read from Anthropic's official docs when you press
  *Refresh from official sources* (a Claude Code call with web tools). Until then they are marked unverified.
- API agents (Claude/ChatGPT/Kimi/Gemini) use the model set in `.env`; the broker cannot change it.
If a chosen model is rejected, the agent retries once with its default model.

## Terminal workspace: real terminals in a folder

Click **Terminal workspace** in the sidebar, pick a project folder, then **New terminal** (Shell, Claude Code, Codex, Gemini)
or **Launch team…** to open several at once. They are real terminals, not simulations.

- Layouts: auto grid, side by side, stacked. Maximize, rename, restart or close any terminal.
- The bar at the bottom sends one command or prompt to all terminals in the folder, the focused one, or one agent type.
- Terminals keep running when you leave the view or refresh the page; they re-attach with their recent output.
  They stop when the dashboard server stops. Exited terminals are cleaned up after 10 minutes.
- Agent terminals use your logged-in subscriptions (API keys are removed from their environment, like the broker's workers).
  Dashboard secrets (password, session secret, hook token) are never passed to any terminal.
- Needs `node-pty` (installed with `npm install`). If a terminal fails with `posix_spawnp failed`, run
  `chmod +x node_modules/node-pty/prebuilds/*/spawn-helper` (the server also tries to do this itself).

**Security.** A terminal can run any command as you. So: terminals only work while `HOST=127.0.0.1`; for other devices set
`TERMINALS_ALLOW_REMOTE=1` **and** your own `DASHBOARD_PASSWORD`. Requests from other websites are refused (Origin check),
the folder must be inside your home folder, and at most 12 terminals run at once. Use a strong password: it is the only thing between a sign-in and a shell on your computer.

## The side panel (top-right icons)

- **Terminals**: the broker on top, one terminal per agent below. Each shows what it is running (the command, tool calls,
  Codex output), its model, effort and mode (edits files / read-only / no tools / web research).
- **Changes**: the files the agents created, changed or deleted, as colored diffs.
- **Files**: browse the project folder and open files. HTML files have a *Preview* that runs in an isolated frame.
- **Team**: what the broker knows about its agents, with a refresh button.

## Workspace features

- **Stop** (■ button or Esc) kills the running agents. **Plan first** (checkbox or `/plan`) shows the broker's plan and waits for your OK.
- **Access modes** per task: *Edit files* (default), *Read-only*, *Full access* (agents may also run commands).
- **Undo**: before each message the folder is checkpointed (up to 5 messages kept, files over 20 MB skipped). In **Changes**, discard one file or undo a whole message.
- **Git** tab: status, commit (the broker can write the message), new branch, push. Tick *isolated git worktree* when starting a task to work on its own branch (`ad/<id>`) without touching your folder.
- **Shell** tab: your own terminal in the project folder, with Run tests / Build / Lint buttons and "Ask the team to fix this" on failures. **Preview** tab shows a running localhost app.
- **Composer**: `@file` mentions, `/commands` (`/plan /readonly /edit /full /review /undo /commit /test /stop /export /new`), image attach or paste, arrow-up prompt history, voice dictation (browsers that support it).
- **Project** tab: edit `AGENTS.md` / `CLAUDE.md` (agents read them every run) and see calls, time, tokens and cost per agent.
- **Sidebar**: search, pin, rename, archive, delete, folder groups, "needs you" badge, optional browser notifications, **Schedules** for recurring unattended tasks, **Export** a thread as Markdown.

The Shell tab and Full access let anyone who can log in run commands as you. Keep `HOST` at its default (this computer only) unless you use a strong password.

## How a run works

1. **Plan** – the broker analyzes the task and splits it into subtasks (JSON), assigning each to a worker.
   If it truly can't proceed it asks you one question (the `needs_human` hook).
2. **Work** – workers run in parallel where dependencies allow. A worker that needs information replies with
   `[[REQUEST_INFO from="kimi"]]question[[/REQUEST_INFO]]`; the broker answers from finished work or asks the right agent.
3. **Review** – the broker approves each result or sends it back once with notes.
4. **Merge** – the broker combines everything into `final/result.md`.

Every run lives in `runs/<id>/`: `task.md`, `plan.json`, `agents/<agent>/…`, `handoffs/*.json`, `final/result.md`, `log.jsonl`.

## Using your Claude Pro / ChatGPT Plus subscriptions

Two workers run the command-line tools you are logged into, so no API key or API bill is needed:

| Worker | Tool | One-time setup |
|---|---|---|
| Claude Code (subscription) | `claude -p` | `npm i -g @anthropic-ai/claude-code`, then run `claude` and log in |
| ChatGPT Codex (subscription) | `codex exec` | `npm i -g @openai/codex`, then run `codex` and choose "Sign in with ChatGPT" |

Restart the dashboard afterwards; the chips turn available. Unlike the API agents, these can read and write files:
each gets its own folder, `runs/<id>/agents/<agent>/workspace/`, and can read the rest of the run folder.
Plan / review / merge calls run with no tools (Claude) or a read-only sandbox (Codex).

Good to know:
- Your plan's usage limits apply, so long or many runs can hit them. Keep early tasks small.
- Anthropic's terms don't allow offering Claude.ai login to other people, so keep this dashboard for yourself.
- Anthropic has announced (then reportedly paused) a change that would bill `claude -p` against a separate monthly credit.
  Check [the support article](https://support.claude.com/en/articles/15036540-use-the-clau) for the current state.
- API keys are removed from these two tools' environment so they bill your subscription, not the API.

## The "Sophia toy" hook

Set `NOTIFY_WEBHOOK_URL` and the broker POSTs `{runId, question, replyUrl}` whenever it needs you.
Reply from any device with:

```bash
curl -X POST "$PUBLIC_URL/api/runs/<runId>/reply" \
  -H "x-hook-token: $HOOK_TOKEN" -H "content-type: application/json" \
  -d '{"answer":"Beginners"}'
```

## Where to customize

| Want to change… | Edit |
|---|---|
| Broker personality / rules | `BROKER_SYSTEM` in `server/broker.js` |
| Add or change an agent, default models | `server/agents/index.js` |
| Limits (subtasks, retries, info requests) | `server/config.js` |
| Look and feel | `public/assets/style.css` (colors are variables at the top), `public/app.html` |
| What the broker knows / how it manages | `server/knowledge.js`, planning text in `server/broker.js` |
| Side panel (terminals, changes, files, team) | `public/assets/pane.js` |
| Terminal workspace (server / browser) | `server/terminals.js` / `public/assets/terminals.js` |
| Folder rules (what may be chosen) | `server/folders.js` |

## Current limits (good next steps)

- The API agents only chat: they return text that the server saves as files. The subscription workers above can use
  file tools; running commands (Bash) is off by default for Claude Code — enable it with `CLAUDE_CLI_TOOLS`.
- Antigravity has no public API that I know of; Gemini stands in for it.
- One login from `.env`; add real user accounts when you need more than one person.
