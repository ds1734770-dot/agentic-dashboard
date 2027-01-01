import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { WebSocketServer } from 'ws';
import { config, DATA_DIR, ROOT } from './config.js';
import { authState, hasHookToken, isAuthed, loginHandler, logoutHandler, requireAuth, setupHandler, setupRequired } from './auth.js';
import { loadScan, rescan } from './discovery.js';
import { installJobs, startInstall, withInstallInfo } from './installer.js';
import { buildAgents, pickBroker, publicAgentInfo, refreshAgents } from './agents/index.js';
import { createRun, rehydrateRun, sendMessage } from './broker.js';
import { gitInfo, registerFeatures } from './features.js';
import { pickFolder, prewarmPicker } from './folderDialog.js';
import { listFolders, listProjectFiles, resolveProjectFolder } from './folders.js';
import { loadKnowledge, refreshKnowledge } from './knowledge.js';
import { registerTerminals } from './terminals.js';
import { registerUsage } from './usage.js';
import { registerUpdate } from './update.js';
import { registerCrazy } from './crazy.js';
import { registerWorkspace } from './workspace.js';

const agents = buildAgents();
const runs = new Map(); // live runs in memory; finished ones are read back from disk

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback'); // Tailscale serve / a local reverse proxy: trust X-Forwarded-* only from this computer

// Security headers on every response. The CSP allows what the app uses today (own scripts/styles, inline styles,
// data/blob images, websockets back to itself) and nothing from other sites.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN'); // own pages only: the sign-in fly-through shows the real dashboard in a frame (enter.js)
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' ws: wss:; frame-src 'self' http: https:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'");
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
});
// Cross-site request forgery: a browser always sends Origin on cross-site writes. It must be this server.
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Cross-site request refused.' }); } catch { return res.status(403).json({ error: 'Bad origin.' }); } }
  next();
});
app.get('/healthz', (_req, res) => res.json({ ok: true, app: 'delta', pid: process.pid, uptime: Math.round(process.uptime()) })); // for uptime checks and `delta stop`/`delta launch` (is it Delta, which process); reveals nothing else
const jsonSmall = express.json({ limit: '1mb' });
const jsonBig = express.json({ limit: '30mb' }); // file uploads (20 MB of file, base64-encoded)
app.use((req, res, next) => (req.path === '/api/uploads' ? jsonBig : jsonSmall)(req, res, next));

const PUBLIC = path.join(ROOT, 'public');

/** A live run from memory, or a finished one rebuilt from disk (so threads survive restarts). */
async function getRun(id) {
  if (runs.has(id)) return runs.get(id);
  const dir = path.join(config.runsDir, id);
  try {
    const meta = JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8'));
    const log = await fs.readFile(path.join(dir, 'log.jsonl'), 'utf8').catch(() => '');
    const events = log.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const run = rehydrateRun({ meta, events, agents, config });
    runs.set(id, run);
    return run;
  } catch {
    return null;
  }
}
const runMeta = (r) => ({
  id: r.id, task: r.task, status: r.status, createdAt: r.createdAt, workers: r.workerIds, broker: r.brokerId,
  folder: r.folder, turns: r.turn, busy: r.busy, autoModels: r.autoModels,
  title: r.title, pinned: r.pinned, archived: r.archived, origin: r.origin, branch: r.branch, mode: r.mode, planFirst: r.planFirst,
});
const validId = (id) => /^[\w-]+$/.test(id);

// ---- pages
app.get('/login', (_req, res) => res.sendFile(path.join(PUBLIC, 'login.html')));
// public product page (no sign-in needed)
app.get('/platform', (_req, res) => res.sendFile(path.join(PUBLIC, 'platform.html')));
app.use('/assets', express.static(path.join(PUBLIC, 'assets')));
// xterm.js (the terminal widget), served from node_modules so the dashboard works offline
app.use('/vendor/xterm', express.static(path.join(ROOT, 'node_modules', '@xterm', 'xterm')));
app.use('/vendor/xterm-fit', express.static(path.join(ROOT, 'node_modules', '@xterm', 'addon-fit')));
app.get('/', (req, res) => (isAuthed(req) ? res.sendFile(path.join(PUBLIC, 'app.html')) : res.redirect('/login')));

// ---- auth
app.get('/api/auth/state', authState);
app.post('/api/setup', setupHandler);
app.post('/api/login', loginHandler);
app.post('/api/logout', logoutHandler);
app.get('/api/me', requireAuth, (_req, res) => res.json({ user: config.user }));

// ---- agents
app.get('/api/agents', requireAuth, (_req, res) => {
  res.json({ agents: publicAgentInfo(agents), broker: pickBroker(agents, config.brokerAgent) });
});

// ---- agent discovery: every agent / open-model setup found on this computer
const DISCOVERY_FILE = path.join(DATA_DIR, 'discovery.json');
const scanAgents = async () => { const scan = await rescan(DISCOVERY_FILE); refreshAgents(agents); return scan; };
app.get('/api/discovery', requireAuth, async (_req, res) => {
  res.json(withInstallInfo((await loadScan(DISCOVERY_FILE)) || (await scanAgents())));
});
app.post('/api/discovery/rescan', requireAuth, async (_req, res) => {
  try { res.json(withInstallInfo(await scanAgents())); } catch (err) { res.status(500).json({ error: err.message }); }
});

// One-click install of a missing agent. The browser sends only the id; the command comes from the catalog (server/installer.js).
app.get('/api/agents/install', requireAuth, (_req, res) => res.json({ jobs: installJobs() }));
app.post('/api/agents/install', requireAuth, (req, res) => {
  try {
    const id = String(req.body?.id || '');
    const job = startInstall(id, { onDone: async () => {
      const scan = await scanAgents();
      return [...scan.agents, ...scan.localServers].some((x) => x.id === id && x.installed);
    } });
    res.json({ job });
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

// ---- folder picker: lists sub-folders (inside your home folder only)
app.get('/api/fs/list', requireAuth, async (req, res) => {
  try {
    res.json(await listFolders(req.query.path));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---- the computer's own folder dialog (Finder on macOS, the Explorer folder window on Windows), opened on the
// computer running the dashboard. Anything else gets { unsupported } and the browser shows its in-page folder list.
let picking = false;
app.post('/api/fs/pick', requireAuth, async (req, res) => {
  const local = ['127.0.0.1', '::1', 'localhost'].includes(config.host);
  // The window opens on THIS computer, so only offer it to a browser that is on this computer. A phone reaching the
  // dashboard through Tailscale / a proxy arrives from loopback too, but with a forwarded header and a non-local Host.
  const hostName = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const sameMachine = ['localhost', '127.0.0.1', '::1'].includes(hostName) && !req.headers['x-forwarded-for'] && !req.headers['tailscale-user-login'];
  if (!['darwin', 'win32'].includes(process.platform) || !local || !sameMachine) return res.json({ unsupported: true });
  if (picking) return res.json({ busy: true }); // a second click while the window opens is not an error
  picking = true;
  let r;
  try { r = await pickFolder({ startDir: os.homedir() }); } finally { picking = false; }
  if (!r.path) return res.json(r);
  try { res.json({ path: await resolveProjectFolder(r.path) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// ---- the broker's memory of its team (models, strengths, effort levels)
let refreshing = false;
app.get('/api/knowledge', requireAuth, async (_req, res) => {
  const k = await loadKnowledge(agents);
  res.json({ updatedAt: k.updatedAt, notes: k.notes, agents: k.agents, refreshing });
});
app.post('/api/knowledge/refresh', requireAuth, async (_req, res) => {
  if (refreshing) return res.status(409).json({ error: 'A refresh is already running.' });
  refreshing = true;
  try {
    const scratch = path.join(DATA_DIR, 'scratch');
    const claude = agents['claude-code'];
    const askClaude = claude?.available
      ? (prompt) => claude.run({ system: '', prompt, meta: { role: 'refresh', cwd: scratch } })
      : null;
    const { knowledge, report } = await refreshKnowledge(agents, askClaude);
    res.json({ updatedAt: knowledge.updatedAt, notes: knowledge.notes, agents: knowledge.agents, report });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    refreshing = false;
  }
});

// ---- browse the project folder (or the run folder) from the dashboard, read-only
async function browseBase(req, res) {
  const run = await getRun(req.params.id);
  if (!run || !validId(req.params.id)) { res.status(404).json({ error: 'Run not found' }); return null; }
  return fs.realpath(run.folder || run.dir).catch(() => { res.status(404).json({ error: 'Folder not found' }); return null; });
}
async function insideBase(base, rel) {
  try {
    const real = await fs.realpath(path.resolve(base, String(rel || '.')));
    return real === base || real.startsWith(base + path.sep) ? real : null;
  } catch { return null; }
}
const HIDDEN = new Set(['.git', '.DS_Store']);
app.get('/api/runs/:id/project', requireAuth, async (req, res) => {
  const base = await browseBase(req, res);
  if (!base) return;
  const dir = await insideBase(base, req.query.path);
  if (!dir) return res.status(400).json({ error: 'Bad path' });
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const out = [];
    for (const e of entries) {
      if (HIDDEN.has(e.name) || out.length >= 500) continue;
      const item = { name: e.name, type: e.isDirectory() ? 'dir' : 'file', size: 0 };
      if (e.isFile()) item.size = (await fs.stat(path.join(dir, e.name)).catch(() => ({ size: 0 }))).size;
      out.push(item);
    }
    out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : a.type === 'dir' ? -1 : 1));
    const rel = path.relative(base, dir).split(path.sep).join('/'); // the file tree speaks '/' on Windows too
    res.json({ root: path.basename(base), path: rel, parent: rel ? path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel) : null, entries: out });
  } catch {
    res.status(400).json({ error: "Can't read that folder." });
  }
});
app.get('/api/runs/:id/project/tree', requireAuth, async (req, res) => {
  const base = await browseBase(req, res);
  if (!base) return;
  res.json({ files: await listProjectFiles(base) });
});
app.get('/api/runs/:id/project/file', requireAuth, async (req, res) => {
  const base = await browseBase(req, res);
  if (!base) return;
  const file = await insideBase(base, req.query.path);
  if (!file) return res.status(400).json({ error: 'Bad path' });
  try {
    const st = await fs.stat(file);
    if (!st.isFile()) return res.status(400).json({ error: 'Not a file' });
    if (st.size > 600_000) return res.status(413).json({ error: 'This file is too large to open here (over 600 KB).' });
    const buf = await fs.readFile(file);
    if (buf.subarray(0, 8000).includes(0)) return res.status(415).json({ error: 'This looks like a binary file, so it cannot be shown as text.' });
    res.json({ name: path.basename(file), path: path.relative(base, file).split(path.sep).join('/'), size: st.size, text: buf.toString('utf8') });
  } catch {
    res.status(404).json({ error: 'File not found' });
  }
});
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
app.get('/api/runs/:id/project/raw', requireAuth, async (req, res) => {
  const base = await browseBase(req, res);
  if (!base) return;
  const file = await insideBase(base, req.query.path);
  const type = file && IMAGE_TYPES[path.extname(file).toLowerCase()];
  if (!file || !type) return res.status(415).json({ error: 'Only images can be shown this way.' });
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(file);
});

// ---- runs
/** Validate a request and start a run. Used by the New task box and by schedules. */
async function startRun(body) {
  const fail = (message) => Object.assign(new Error(message), { status: 400 });
  const task = String(body?.task || '').trim();
  const workerIds = [...new Set(Array.isArray(body?.agents) ? body.agents : [])].filter((id) => agents[id]?.available);
  if (!task) throw fail('Write a task first.');
  if (!workerIds.length) throw fail('Select at least one available agent.');

  let folder = null;
  try { folder = await resolveProjectFolder(body?.folder); } catch (err) { throw fail(err.message); }

  const brokerId = pickBroker(agents, body?.broker || config.brokerAgent);
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const id = `${stamp}-${crypto.randomBytes(2).toString('hex')}`;

  // Optional: work in an isolated git worktree on its own branch, so your folder stays untouched until you merge.
  let origin = null;
  let branch = null;
  if (body?.worktree && folder) {
    const inside = await gitInfo(folder, ['rev-parse', '--is-inside-work-tree']);
    if (!inside.ok) throw fail('A worktree needs a git repository. Run `git init` in the folder first.');
    const wt = path.join(config.runsDir, id, 'worktree');
    branch = `ad/${id}`;
    const added = await gitInfo(folder, ['worktree', 'add', '-b', branch, wt]);
    if (!added.ok) throw fail(`Could not create a worktree: ${added.err.trim().slice(-200)}`);
    origin = folder;
    folder = await fs.realpath(wt);
  }

  const extra = {
    mode: body?.mode, planFirst: Boolean(body?.planFirst), title: String(body?.title || '').slice(0, 120), origin, branch, pin: body?.pin || null,
  };
  const run = createRun({ id, task, workerIds, brokerId, folder, autoModels: body?.autoModels !== false, agents, config, extra });
  runs.set(id, run);
  return id;
}
app.post('/api/runs', requireAuth, async (req, res) => {
  try {
    res.json({ id: await startRun(req.body) });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});
registerFeatures(app, { getRun, runs, agents, startRun });
registerWorkspace(app, { dashboardPort: config.port });
const usage = registerUsage(app);
registerUpdate(app);
registerCrazy(app, { startRun, runs, agents, usage });
const terminals = registerTerminals(app);

app.get('/api/runs', requireAuth, async (_req, res) => {
  const out = [];
  try {
    const names = (await fs.readdir(config.runsDir)).filter(validId).sort().reverse().slice(0, 200);
    for (const name of names) {
      const live = runs.get(name);
      if (live) {
        out.push({ id: live.id, task: live.task, status: live.status, createdAt: live.createdAt, folder: live.folder, title: live.title, pinned: live.pinned, archived: live.archived, origin: live.origin });
        continue;
      }
      try {
        out.push(JSON.parse(await fs.readFile(path.join(config.runsDir, name, 'meta.json'), 'utf8')));
      } catch { /* skip folders without meta */ }
    }
  } catch { /* no runs yet */ }
  res.json({ runs: out });
});

app.get('/api/runs/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  if (!validId(id)) return res.status(400).json({ error: 'Bad id' });
  const run = await getRun(id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  res.json({ meta: runMeta(run), events: run.events });
});

// Continue a thread: send a follow-up message.
app.post('/api/runs/:id/messages', requireAuth, async (req, res) => {
  const { id } = req.params;
  if (!validId(id)) return res.status(400).json({ error: 'Bad id' });
  const message = String(req.body?.message || '').trim();
  if (!message) return res.status(400).json({ error: 'Write a message first.' });
  if (message.length > 20000) return res.status(400).json({ error: 'That message is too long.' });
  const run = await getRun(id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  const missing = [run.brokerId, ...run.workerIds].filter((a) => !agents[a]?.available);
  if (missing.length) return res.status(409).json({ error: `These agents are no longer available: ${missing.join(', ')}. Start a new task instead.` });
  if (!sendMessage(run, message, { mode: req.body?.mode, planFirst: typeof req.body?.planFirst === 'boolean' ? req.body.planFirst : undefined, modeOnce: ['readonly', 'auto', 'full'].includes(req.body?.modeOnce) ? req.body.modeOnce : undefined })) return res.status(409).json({ error: 'The team is still working on the last message.' });
  res.json({ ok: true });
});

// Reply to a broker question: from the dashboard (logged in) or an external device (hook token).
app.post('/api/runs/:id/reply', (req, res) => {
  if (!isAuthed(req) && !hasHookToken(req)) return res.status(401).json({ error: 'Not allowed' });
  const run = runs.get(req.params.id);
  const answer = String(req.body?.answer || '').trim();
  if (!run) return res.status(404).json({ error: 'Run not found (or finished)' });
  if (!answer) return res.status(400).json({ error: 'Empty answer' });
  if (!run.reply(answer)) return res.status(409).json({ error: 'The broker is not waiting for an answer' });
  res.json({ ok: true });
});

// Read one file produced by a run (outputs, handoffs, plan...).
app.get('/api/runs/:id/file', requireAuth, async (req, res) => {
  const { id } = req.params;
  const rel = String(req.query.path || '');
  if (!validId(id) || !rel) return res.status(400).json({ error: 'Bad request' });
  const base = path.resolve(config.runsDir, id);
  const target = path.resolve(base, rel);
  if (!target.startsWith(base + path.sep)) return res.status(400).json({ error: 'Bad path' });
  try {
    res.type('text/plain').send(await fs.readFile(target, 'utf8'));
  } catch {
    res.status(404).json({ error: 'File not found' });
  }
});

// ---- live updates
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  if (terminals.handleUpgrade(req, socket, head)) return;
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws' || !isAuthed(req)) return socket.destroy();
  const runId = url.searchParams.get('run') || '';
  if (!validId(runId)) return socket.destroy();
  getRun(runId).then((run) => {
    if (!run) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      const from = Number(url.searchParams.get('from') || 0);
      for (const ev of run.events.slice(from)) ws.send(JSON.stringify(ev));
      const listener = (ev) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(ev));
      run.listeners.add(listener);
      ws.on('close', () => run.listeners.delete(listener));
    });
  });
});

loadKnowledge(agents).catch(() => {}); // warm the broker's memory of its team
scanAgents().then((r) => console.log(`Agent scan: ${r.summary.installed} installed, ${r.summary.ready} usable in terminals, ${r.summary.openModelsReady} open-model setups (${r.tookMs} ms)`)).catch((e) => console.log(`Agent scan failed: ${e.message}`));

server.listen(config.port, config.host, () => {
  if (config.host === '127.0.0.1') prewarmPicker(); // Windows: have the folder window ready for the first "New chat"
  console.log(`\nDelta running at http://localhost:${config.port}${config.host === '127.0.0.1' ? '  (this computer only)' : `  (listening on ${config.host})`}`);
  console.log(setupRequired() ? `First run: open http://localhost:${config.port} on this computer to create your account.` : `Sign in as "${config.user}" with the password you chose.`);
  const ready = Object.values(agents).filter((a) => a.available && !a.demo).map((a) => a.label);
  console.log(`Real agents ready: ${ready.length ? ready.join(', ') : 'none yet (install and log in to Claude Code, Codex or Antigravity)'}`);
  console.log(`Broker: ${agents[pickBroker(agents, config.brokerAgent)].label}\n`);
});

// Never crash silently or leave terminals behind.
process.on('unhandledRejection', (err) => console.error('Unhandled error:', err));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { console.log(`\n${sig}: shutting down`); server.close(); setTimeout(() => process.exit(0), 500).unref(); });
