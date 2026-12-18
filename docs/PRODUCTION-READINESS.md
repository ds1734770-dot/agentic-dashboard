# Delta: production readiness review

Reviewed 2026-11-26 against the code in this repository. "Done" means implemented and covered by `npm test` (12 tests) or run by hand; "Open" means not done.

## What Delta is, for the review
A local-first app: a Node server on the user's own computer that runs the user's own AI agent CLIs (Claude Code, Codex, ...) in real terminals and as a team led by a broker. It is installed per user; there is no central server holding other people's data. That shapes every item below: the biggest risks are *what the app can do on the user's machine* and *what it sends out*, not multi-tenant hosting.

## 1. Security

| Item | State |
|---|---|
| Default password `8055` printed at start-up | **Fixed.** No default. First run: the owner creates a password in the browser (local computer only, 8+ chars). Stored as a salted scrypt hash in `<data>/auth.json` (mode 0600). `DASHBOARD_PASSWORD` in `.env` still works; `delta set-password` changes it. |
| Session secret regenerated each start | **Fixed.** Random secret persisted, so sign-ins survive restarts. |
| Cross-site request forgery | **Fixed.** Every non-GET `/api` call with a foreign `Origin` is refused (terminal sockets already checked this). |
| Security headers | **Fixed.** CSP (own origin + Google Fonts), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS when served over HTTPS. Cookie gets `Secure` over HTTPS (Tailscale serve / proxy; `trust proxy` is loopback only). |
| Login brute force | Existing limit: 8 tries/minute/IP. Kept; also applied to setup. |
| Terminals = remote code execution | Existing guard kept: off unless the server listens on loopback, or `TERMINALS_ALLOW_REMOTE=1`. The "must not be the default password" rule is gone because there is no default. |
| Dependency vulnerabilities | `npm audit --omit=dev`: 0. CI fails on high. |
| CSP still allows `'unsafe-inline'` scripts/styles | **Open.** The pages use inline `<script>`/`style=`. Removing them is a refactor of every HTML page; `frame-ancestors`, `base-uri`, `form-action` and same-origin connect are already strict. |
| Rate limits beyond login | **Open.** No limit on run creation or terminal spawn (terminals are capped at 12). |
| Single user only | **By design.** One account, no roles. Fine for a local tool; not for a shared team server. |

## 2. Install and distribution

| Item | State |
|---|---|
| One command to run | **Done.** `bin/delta.js` (`delta`, `delta scan`, `delta doctor`, `delta set-password`, `--version`). Opens the browser on start. |
| Data in the install folder | **Fixed.** `~/.delta` for an installed copy (git checkout keeps using the project folder; `DELTA_HOME` overrides). |
| Package contents | `files` limits the package to `bin`, `server`, `public`, `.env.example`, `README.md` (the `demos/` folder is 104 MB and stays out). |
| `package.json` has `"private": true` | Kept on purpose so nothing is published to npm by accident. The code is MIT-licensed on GitHub; remove `private` and pick a final package name before any `npm publish`. |
| Native module (`node-pty`) | `delta doctor` checks it loads and prints the fix (Xcode tools / build-essential). Prebuilt binaries cover macOS and Linux x64/arm64 on current Node. **Open:** not tested on a clean machine, Linux, or Windows. |
| Windows | **Added, lightly tested.** `server/platform.js`: discovery honours PATHEXT and `%APPDATA%\npm`; npm `.cmd` shims run as `node <script>` (other `.cmd` files through `cmd.exe` with escaped arguments); stopping kills the process tree (`taskkill /T`); Shell terminals open PowerShell; one-click install only for `npm i -g` agents. CI runs on `windows-latest` (Node 22, 24). **Open:** never run by hand on a real Windows machine. |
| Installers / auto-update | **Open.** No signed `.dmg`/installer, no update check. A signed macOS app (Electron or Tauri wrapper) is the usual next step for non-developers. |
| Fonts from Google | **Open.** Two pages load Google Fonts. It breaks the "works offline / nothing leaves your computer" claim; self-host the files and drop the CSP exception. |

## 3. Agent integration (your request)

Discovery runs on every start, on demand, and shows itself once to a new user right after first sign-in. Code: `server/discovery.js`, catalog in `server/agents/catalog.js` (add one entry to support a new agent).

| Agent | Found by | In Delta |
|---|---|---|
| Claude Code, Codex, Antigravity | command | terminals + broker workers (already existed) |
| **Gemini CLI** | `gemini` | terminal + broker worker (`gemini -p`) |
| **Cursor Agent** | `cursor-agent` or `agent`; Cursor.app | terminal + broker worker (`-p --trust`, `--force` only in "Full access" tasks) |
| OpenCode | `opencode` | terminal + broker worker (`opencode run`) |
| Qwen Code, Kimi, Copilot CLI, Amp, Droid, Goose, Aider, Crush, Cline | command | terminal only |
| Cursor, Windsurf, VS Code, Zed | app / command | listed only (they are editors) |
| **GLM (Z.ai)** | `ZAI_API_KEY` | Claude Code opened against `api.z.ai/api/anthropic` (per docs.z.ai) |
| Kimi K2, DeepSeek | `MOONSHOT_API_KEY`, `DEEPSEEK_API_KEY` | same mechanism |
| Ollama, LM Studio | running on localhost | lists the local models (GLM, Qwen, Llama, ...) |

Safety of discovery (tested): it never puts a key's value in its result, never runs a login command, never edits another tool's config; the only programs it runs are `<tool> --version` with secrets removed from the environment.

**Not verified, so please do not oversell yet**
- Headless flags were checked against vendor docs for Gemini CLI, Cursor Agent and OpenCode only, and none of them has been run for real here (none is installed on this computer). The first real run of each may need a flag tweak.
- The Kimi K2 and DeepSeek Anthropic-compatible endpoints and the install hints for the smaller CLIs were not re-checked.
- GLM through a real key has not been run; the launch environment is covered by a unit test, the network path is not.
- Google's docs say Gemini CLI is being replaced by Antigravity CLI for some account types; Antigravity is already supported.
- Cursor's admin setting "Disable CLI headless mode" will make Cursor Agent fail as a broker worker on those teams.
- The new "Agents on this computer" panel was syntax-checked and its API tested, but I have not looked at it in a browser. Do that before showing the board.
- New agent types use a generic spark icon in terminals; branded icons are a design task.

## 4. Legal and policy: needs your decision before outside users
1. **License.** `package.json` says `UNLICENSED` and there is no `LICENSE` file. Choose one (MIT/Apache for open source, or a commercial EULA).
2. **Usage panel reads other tools' logins.** `server/usage.js` reads Claude Code's OAuth token from the macOS Keychain and calls Anthropic's and OpenAI's *undocumented* usage endpoints; `server/signin.js` runs their login commands. Everything else in Delta drives the official CLIs, which is clean; this is different, can break without notice, and may conflict with those vendors' terms for subscription logins. Recommend: ship it **off by default** behind an explicit opt-in, or remove it for the public build. I did not change it without your say-so.
3. **Brand names.** The product names (Claude, Codex, Cursor, Gemini, GLM...) are trademarks of their owners. Showing "works with" is normal; avoid logos that imply endorsement without permission.
4. **Third-party code.** GSAP (vendored in `public/assets/vendor/`) is free under GSAP's own license, which has restrictions; confirm it fits a commercial product. Add a `THIRD-PARTY-NOTICES` file (xterm.js, express, ws, node-pty are MIT).
5. **Privacy.** Delta sends nothing to any server of yours. State that plainly, and note the CLIs it launches talk to their own vendors. No telemetry exists; if you add crash/usage analytics, it must be opt-in.

## 4b. Reliability and operations
| Item | State |
|---|---|
| Health endpoint | **Done.** `/healthz`. |
| Graceful shutdown, unhandled rejections | **Done** (logged, terminals killed on exit). |
| Structured logs / log file | **Open.** `console.log` only (9 call sites). |
| Backups / retention | **Open.** Run folders grow without limit (this machine: 75 MB of `runs/`). Add a retention setting. |
| CI | **Done.** `.github/workflows/ci.yml`: macOS + Linux, Node 20/22/24, tests, scan, audit. Not run yet (needs the repo on GitHub). |
| Tests | 12 passing: catalog, secret-leak, GLM launch, first-run auth, CSRF, headers, API access. **Open:** nothing yet covers the broker, terminals I/O, or the browser UI. |

## 5. Suggested order before the board demo
1. Restart the server, open the dashboard, and look at the Agents panel (needs a real-eyes check).
2. Decide the license and the Usage-panel question (section 4).
3. Install Gemini CLI or Cursor Agent, run `delta scan`, then run one broker task with each; fix any flag.
4. Test a clean install on a second Mac (`npm i -g` from the package, `delta doctor`).
5. Self-host the fonts; decide on a signed macOS app for non-developer users.
