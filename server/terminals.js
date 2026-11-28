// Real interactive terminals in the browser: shells and agent CLIs (Claude Code, Codex, Antigravity) running in a
// project folder, attached to xterm.js over a WebSocket. A terminal keeps running (and keeps its recent output)
// when the page is closed or refreshed, so you can re-attach later.
//
// SECURITY: this is remote code execution on this computer. Therefore it is only enabled when the dashboard
// listens on loopback, unless you opt in with TERMINALS_ALLOW_REMOTE=1 *and* set your own password.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { findBinary } from './agents/cli.js';
import { CATALOG, OPEN_MODELS } from './agents/catalog.js';
import { openModelLaunch } from './discovery.js';
import { isAuthed, requireAuth } from './auth.js';
import { config } from './config.js';
import { resolveProjectFolder } from './folders.js';

const MAX_TERMINALS = 12;
const MAX_BUFFER = 200_000; // chars of recent output replayed when you re-attach
const EXITED_TTL_MS = 10 * 60_000;
const QUIET_MS = 2000; // no output for this long = the terminal is idle (waiting for you)
// Output this soon after your own input (typing, mouse moves, focus, a resize) is the program redrawing for you,
// not the agent working: it never starts a working stretch (it can continue one that is already running).
const ECHO_MS = 1000;
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

const CORE = ['shell', 'claude', 'codex', 'antigravity']; // always listed (with install help); others appear once found
const KINDS = {
  shell: { label: 'Shell', desc: 'Your login shell in the folder' },
  claude: { label: 'Claude', desc: 'claude (subscription login)', bins: ['claude'], envBin: 'CLAUDE_BIN', dropEnv: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] },
  codex: { label: 'Codex', desc: 'codex (ChatGPT login)', bins: ['codex'], envBin: 'CODEX_BIN', dropEnv: ['OPENAI_API_KEY', 'CODEX_API_KEY'] },
  antigravity: { label: 'Antigravity', desc: 'agy (Antigravity login)', bins: ['agy'], envBin: 'ANTIGRAVITY_BIN', dropEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] },
};
// Every other agent in the discovery catalog becomes a terminal type automatically (Gemini CLI, Cursor Agent, OpenCode ...).
for (const def of CATALOG) {
  const t = def.terminal;
  if (!t || KINDS[t.kindId]) continue;
  KINDS[t.kindId] = { label: def.label, desc: `${def.bins[0]} (${def.vendor})`, bins: def.bins, envBin: def.binEnv, args: t.args || [], dropEnv: t.dropEnv || [] };
}
// Open models run through an agent CLI with the provider's endpoint (GLM, Kimi K2, DeepSeek ... via Claude Code).
// The key is read from the dashboard's environment here, on the server, and goes only into that one child process.
for (const m of OPEN_MODELS) {
  if (m.via !== 'claude-code' || !m.launchEnv || KINDS[m.id]) continue;
  KINDS[m.id] = { label: m.label, desc: `Claude Code running ${m.label}`, bins: ['claude'], envBin: 'CLAUDE_BIN', dropEnv: ['ANTHROPIC_API_KEY'], openModel: m.id };
}
const kindBin = (k) => {
  for (const name of k.bins || []) { const p = findBinary(name, name === k.bins[0] && k.envBin ? process.env[k.envBin] : undefined); if (p) return p; }
  return null;
};
// Never hand the dashboard's own secrets to a child process.
const SECRET_ENV = ['DASHBOARD_PASSWORD', 'DASHBOARD_USER', 'SESSION_SECRET', 'HOOK_TOKEN', 'NOTIFY_WEBHOOK_URL'];
// Markers left by a parent Claude Code session (if the dashboard was started from one) confuse a fresh session.
const PARENT_AGENT_ENV = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_CHILD_SESSION|CLAUDE_CODE_(CHILD|MESSAGING|SESSION|EXECPATH|ENTRYPOINT|SSE))/;

const sessions = new Map();
let ptyModule = null;

async function loadPty() {
  if (ptyModule) return ptyModule;
  // npm sometimes drops the executable bit on node-pty's helper (then spawn fails with "posix_spawnp failed").
  try {
    const dir = path.join(path.dirname(fileURLToPath(import.meta.resolve('node-pty'))), '..', 'prebuilds');
    for (const d of fs.readdirSync(dir)) {
      const helper = path.join(dir, d, 'spawn-helper');
      if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
    }
  } catch { /* not fatal */ }
  const m = await import('node-pty');
  ptyModule = m.default || m;
  return ptyModule;
}

function availability() {
  const out = {};
  for (const [id, k] of Object.entries(KINDS)) {
    if (id === 'shell') out[id] = true;
    else if (k.openModel) out[id] = Boolean(openModelLaunch(k.openModel) && kindBin(k));
    else out[id] = Boolean(kindBin(k));
  }
  return out;
}

function policy() {
  const loopback = LOOPBACK.has(config.host);
  const allowRemote = process.env.TERMINALS_ALLOW_REMOTE === '1';
  if (!loopback && !allowRemote) {
    return { enabled: false, reason: `Terminals are off because the dashboard listens on ${config.host}. A terminal can run any command on this computer. Keep HOST=127.0.0.1, or set TERMINALS_ALLOW_REMOTE=1 and your own DASHBOARD_PASSWORD.` };
  }
  return { enabled: true, warning: !loopback ? 'Anyone who can sign in can run commands on this computer. Use a strong password.' : '' };
}

/** Browsers always send Origin on WebSocket handshakes and cross-site POSTs. It must match the Host we were reached at. */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser client (curl): still needs the session cookie
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

/** `working`: printed output in the last QUIET_MS; `workingMs`: how long this stretch of work has lasted; `task`: the last prompt typed into it. */
const publicInfo = (s) => {
  const now = Date.now();
  const working = !s.exited && s.lastOut > 0 && now - s.lastOut < QUIET_MS;
  return {
    id: s.id, kind: s.kind, title: s.title, cwd: s.cwd, createdAt: s.createdAt, exited: s.exited, exitCode: s.exitCode,
    task: s.task, working, workingMs: working ? now - s.busySince : 0,
  };
};

async function spawnSession({ kind, cwd, title }) {
  const def = KINDS[kind];
  if (!def) throw new Error('Unknown terminal type.');
  if (sessions.size >= MAX_TERMINALS) throw new Error(`At most ${MAX_TERMINALS} terminals at once. Close one first.`);
  const folder = await resolveProjectFolder(cwd);
  if (!folder) throw new Error('Choose a project folder first.');

  let file;
  let args = [];
  if (kind === 'shell') {
    file = process.env.SHELL || '/bin/zsh';
    args = ['-l'];
  } else {
    file = kindBin(def);
    if (!file) throw new Error(`${def.label} is not installed on this computer.`);
    args = [...(def.args || [])];
  }
  // "Claude 1", "Claude 2", "Codex 1" ...: the lowest number not already used in this folder
  const taken = new Set([...sessions.values()].filter((x) => x.cwd === folder && x.kind === kind).map((x) => x.num));
  let num = 1;
  while (taken.has(num)) num++;
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'delta' };
  for (const key of Object.keys(env)) if (PARENT_AGENT_ENV.test(key)) delete env[key];
  for (const key of [...SECRET_ENV, ...(def.dropEnv || [])]) delete env[key];
  if (def.openModel) {
    const launch = openModelLaunch(def.openModel);
    if (!launch) throw new Error(`${def.label} needs its API key in the environment (see Agents > Open models).`);
    Object.assign(env, launch.env);
  }

  const pty = await loadPty();
  const proc = pty.spawn(file, args, { name: 'xterm-256color', cols: 100, rows: 30, cwd: folder, env });
  const s = {
    id: crypto.randomBytes(6).toString('hex'), kind, cwd: folder, createdAt: Date.now(),
    num, title: String(title || '').slice(0, 40) || `${def.label} ${num}`,
    proc, buffer: '', cols: 100, rows: 30, clients: new Set(), exited: false, exitCode: null, exitedAt: 0,
    task: '', lastOut: 0, busySince: 0, lastIn: 0,
  };
  proc.onData((d) => {
    const now = Date.now();
    const running = s.lastOut > 0 && now - s.lastOut < QUIET_MS;
    if (running || now - s.lastIn >= ECHO_MS) {
      if (!running) s.busySince = now; // a new stretch of work starts
      s.lastOut = now;
    }
    s.buffer += d;
    if (s.buffer.length > MAX_BUFFER) s.buffer = s.buffer.slice(-MAX_BUFFER);
    const msg = JSON.stringify({ t: 'out', d });
    for (const ws of s.clients) if (ws.readyState === ws.OPEN) ws.send(msg);
  });
  proc.onExit(({ exitCode }) => {
    s.exited = true; s.exitCode = exitCode; s.exitedAt = Date.now();
    const msg = JSON.stringify({ t: 'exit', code: exitCode });
    for (const ws of s.clients) if (ws.readyState === ws.OPEN) ws.send(msg);
  });
  sessions.set(s.id, s);
  return s;
}

function destroy(s) {
  try { if (!s.exited) s.proc.kill(); } catch { /* already gone */ }
  for (const ws of s.clients) { try { ws.close(); } catch { /* ignore */ } }
  sessions.delete(s.id);
}

/**
 * Resize the PTY to the browser's size. Output already in the buffer was drawn for the OLD width: replayed into a
 * different width it hard-wraps mid-word and overlaps (the garbled panes). An agent (Claude, Codex, Antigravity)
 * redraws its whole screen when the size changes, so for agents the stale output is dropped and the fresh redraw
 * takes its place. A plain shell does not redraw, so its history is kept.
 */
function applySize(s, c, r) {
  s.lastIn = Date.now(); // the redraw that follows is the program answering the resize, not new work
  if (c === s.cols && r === s.rows) return;
  const widthChanged = c !== s.cols;
  s.cols = c; s.rows = r;
  try { s.proc.resize(c, r); } catch { /* exited */ }
  if (widthChanged && s.kind !== 'shell') s.buffer = '';
}

export function registerTerminals(app) {
  const pol = policy();
  const wss = new WebSocketServer({ noServer: true });
  const guard = (req, res, next) => {
    if (!pol.enabled) return res.status(403).json({ error: pol.reason });
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Cross-site request refused.' });
    next();
  };

  app.get('/api/terminals', requireAuth, (_req, res) => {
    res.json({
      enabled: pol.enabled, reason: pol.reason || '', warning: pol.warning || '', max: MAX_TERMINALS,
      kinds: (() => { const av = availability(); return Object.entries(KINDS).filter(([id]) => CORE.includes(id) || av[id]).map(([id, k]) => ({ id, label: k.label, desc: k.desc, available: av[id], open: Boolean(k.openModel) })); })(),
      terminals: pol.enabled ? [...sessions.values()].map(publicInfo) : [],
    });
  });

  app.post('/api/terminals', requireAuth, guard, async (req, res) => {
    try {
      const s = await spawnSession(req.body || {});
      res.json(publicInfo(s));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.patch('/api/terminals/:id', requireAuth, guard, (req, res) => {
    const s = sessions.get(req.params.id);
    if (!s) return res.status(404).json({ error: 'No such terminal.' });
    if (typeof req.body?.title === 'string' && req.body.title.trim()) s.title = req.body.title.trim().slice(0, 40);
    if (typeof req.body?.task === 'string') s.task = req.body.task.replace(/\s+/g, ' ').trim().slice(0, 300);
    res.json(publicInfo(s));
  });

  app.delete('/api/terminals/:id', requireAuth, guard, (req, res) => {
    const s = sessions.get(req.params.id);
    if (s) destroy(s);
    res.json({ ok: true });
  });

  // WebSocket: {t:'in',d} keystrokes, {t:'size',c,r} resize  ->  {t:'out',d} output, {t:'exit',code}
  wss.on('connection', (ws, s) => {
    // The replay is raw output, so it is only faithful when it was drawn at the width the browser is about to use.
    // Wait for the browser's size (it sends it first thing), apply it, and only then replay (see applySize).
    let replayed = false;
    const replay = () => {
      if (replayed || ws.readyState !== ws.OPEN) return;
      replayed = true;
      s.clients.add(ws);
      if (s.buffer) ws.send(JSON.stringify({ t: 'out', d: s.buffer }));
      if (s.exited) ws.send(JSON.stringify({ t: 'exit', code: s.exitCode }));
    };
    const waitForSize = setTimeout(replay, 1500); // an old client that never sends a size still gets its history
    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.t === 'size') {
        const c = Math.floor(Number(m.c)); const r = Math.floor(Number(m.r));
        if (!s.exited && c >= 2 && c <= 500 && r >= 2 && r <= 200) applySize(s, c, r);
        replay();
        return;
      }
      if (s.exited) return;
      if (m.t === 'in' && typeof m.d === 'string' && m.d.length <= 100_000) { s.lastIn = Date.now(); s.proc.write(m.d); }
    });
    ws.on('close', () => { clearTimeout(waitForSize); s.clients.delete(ws); });
  });

  /** Called by the server's single 'upgrade' handler. Returns true if it took the connection. */
  const handleUpgrade = (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws/term') return false;
    const s = sessions.get(url.searchParams.get('id') || '');
    if (!pol.enabled || !isAuthed(req) || !sameOrigin(req) || !s) { socket.destroy(); return true; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, s));
    return true;
  };

  setInterval(() => {
    for (const s of sessions.values()) if (s.exited && Date.now() - s.exitedAt > EXITED_TTL_MS && !s.clients.size) sessions.delete(s.id);
  }, 60_000).unref();
  const killAll = () => { for (const s of sessions.values()) { try { s.proc.kill(); } catch { /* ignore */ } } };
  process.on('exit', killAll);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { killAll(); process.exit(0); });

  console.log(pol.enabled ? `Terminals: on${pol.warning ? ` (warning: ${pol.warning})` : ''}` : `Terminals: OFF. ${pol.reason}`);
  return { handleUpgrade };
}
