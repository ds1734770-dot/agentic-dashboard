# Contributing to Delta

Thanks for helping. Delta is a local-first app: a small Node server (`server/`) and plain browser JavaScript (`public/`), with no build step.

## Run it

```bash
git clone https://github.com/ds1734770-dot/agentic-dashboard.git
cd agentic-dashboard
npm install
npm run dev        # http://localhost:3000, restarts on server changes
npm test           # must pass before a pull request
```

Browser files in `public/` are served as they are: reload the page to see a change. Server changes need `npm run dev` (or a restart of `npm start`).

## Pull requests

- Keep a change small and focused; say what you changed and why.
- Add or update a test in `test/` for server behaviour (`node --test`, no network, no real agents).
- The UI sends no user-supplied text through `innerHTML`: agent output is untrusted, so use `textContent` or the helpers in `public/assets/md.js`.
- Anything that runs a command or touches the user's files needs a clear reason and must respect the checks in `server/folders.js` and `server/auth.js`.
- Don't commit `.env`, `data/` or `runs/` (they are git-ignored; they can hold logins and project files).

## Adding an agent

Add one entry to `server/agents/catalog.js` (command name, how to launch it, install hint). It then shows up in discovery, terminals and the Agents panel.
If the install hint is a plain `npm i -g …`, `brew install …`, `uv tool install …` or vendor `curl … | sh`, it also gets an **Install** button (see `server/installer.js`).

## Reporting security problems

Please don't open a public issue; see [SECURITY.md](SECURITY.md).
