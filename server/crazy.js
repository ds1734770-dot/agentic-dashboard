// "Crazy session": you switch it on, and Delta works through your Crazy Ideas queue until the queue is empty,
// the limits run low, or you switch it off. There is no timer and no schedule; the button is the only trigger.
//
// The rules come from your vault (Crazy Ideas.md), and Delta follows them exactly:
//   - the queue and the "built" check belong to check_ideas.py, which lives next to the ideas. We run it, we never
//     re-implement it. An idea is built only when its `project_path` points to a folder that exists.
//   - each idea is built as a real project in <projectsDir>/<Idea Title>/
//   - when it is done we write that folder into the idea note's `project_path` (plus a Log line) and run the checker
//     again, so next time the idea shows as built and is skipped.
//
// Roles are chosen from your live plan limits (usage.js): the agent with MORE room left is the executor (it does the
// expensive building); the other one plans and reviews (cheap). Both run at a pinned model and effort ("max power"),
// not the broker's cost-saving default. A signed-in agent with too little room left is never picked, and when even the
// best one is below `minHeadroom` percent the session ends cleanly instead of failing half-way.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { requireAuth } from './auth.js';
import { DATA_DIR } from './config.js';
import { resolveProjectFolder } from './folders.js';
import { stopRun } from './broker.js';
import { loadKnowledge } from './knowledge.js';

const exec = promisify(execFile);
const FILE = path.join(DATA_DIR, 'crazy.json');
const HOME = os.homedir();

// usage.js provider key -> Delta agent id
const AGENT_OF = { claude: 'claude-code', chatgpt: 'codex' };
const NAME_OF = { 'claude-code': 'Claude', codex: 'Codex' };

const DEFAULT_SETTINGS = {
  ideasDir: process.env.CRAZY_IDEAS_DIR || path.join(HOME, 'Documents', 'FRIDAY', 'FRIDAY', '05 Knowledge', 'Crazy Ideas'),
  projectsDir: process.env.CRAZY_PROJECTS_DIR || path.join(HOME, 'Documents', 'Crazy Ideas Projects'),
  minHeadroom: 10, // % of a plan window that must still be free to start an idea
  claudeModel: 'sonnet', claudeEffort: 'high',
  codexModel: '', codexEffort: 'high', // '' = the newest "Astra" model on your ChatGPT plan
};

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const safeName = (s) => String(s).replace(/[/\\:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80);

/* ------------------------------------------------------------------ the vault (queue + notes) */

/** Runs check_ideas.py (it also refreshes the queue table in Crazy Ideas.md) and reads its report. */
export async function readQueue(ideasDir) {
  const script = path.join(ideasDir, 'check_ideas.py');
  await fs.access(script).catch(() => { throw new Error(`check_ideas.py was not found in ${ideasDir}`); });
  let out;
  try {
    out = (await exec('python3', [script], { cwd: ideasDir, timeout: 30_000, windowsHide: true })).stdout;
  } catch (err) {
    throw new Error(`check_ideas.py failed: ${String(err.stderr || err.message).trim().slice(-300)}`);
  }
  const items = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^\s+\[(idea|building|built|path-missing)\]\s+(.+?)\s*$/);
    if (m) items.push({ status: m[1], name: m[2] });
  }
  const count = out.match(/(\d+)\/(\d+) built/);
  return { built: count ? Number(count[1]) : items.filter((i) => i.status === 'built').length, total: items.length, items };
}

const noteFile = (ideasDir, name) => path.join(ideasDir, 'Ideas', `${name}.md`);

/** Writes the finished project's folder into the idea note, the way the vault expects, and logs it. */
export async function markBuilt(ideasDir, name, projectDir, how) {
  const file = noteFile(ideasDir, name);
  let text = await fs.readFile(file, 'utf8');
  text = /^project_path:.*$/m.test(text) ? text.replace(/^project_path:.*$/m, () => `project_path: ${projectDir}`) : text.replace(/^---\n/, () => `---\nproject_path: ${projectDir}\n`);
  text = text.replace(/^status:.*$/m, 'status: built');
  await fs.writeFile(file, `${text.replace(/\s*$/, '')}\n- ${today()} built by Delta Crazy session (${how}) → ${projectDir}\n`);
}

/** The idea could not be finished (blocked, failed or stopped): keep it in the queue, say why in its Log. */
export async function markBlocked(ideasDir, name, why) {
  const file = noteFile(ideasDir, name);
  let text = await fs.readFile(file, 'utf8');
  if (/^status:/m.test(text)) text = text.replace(/^status:.*$/m, 'status: building');
  await fs.writeFile(file, `${text.replace(/\s*$/, '')}\n- ${today()} Delta Crazy session: not finished. ${String(why).replace(/\s+/g, ' ').slice(0, 300)}\n`);
}

/* ------------------------------------------------------------------ roles from live limits */

/** Free room per agent, from /api/usage's shape: { providers: [{ key, state, limits: [{ id, percent, resetsAt }] }] }. */
export function headroomOf(usageAll) {
  const out = {};
  for (const p of usageAll?.providers || []) {
    const id = AGENT_OF[p.key];
    if (!id) continue;
    if (p.state !== 'ok') { out[id] = { id, state: p.state, free: null, used: null, resetsAt: null }; continue; }
    // We run Sonnet, so the Opus-only weekly bar is irrelevant; every other bar can stop us.
    const limits = (p.limits || []).filter((l) => l.id !== 'seven_day_opus');
    const worst = limits.reduce((a, l) => (l.percent > (a?.percent ?? -1) ? l : a), null);
    out[id] = { id, state: 'ok', used: worst ? worst.percent : 0, free: worst ? Math.max(0, 100 - worst.percent) : 100, bar: worst?.id || '', resetsAt: worst?.resetsAt || null };
  }
  return out;
}

/**
 * The agent with more room executes; the other plans and reviews. Returns { planner, executor, why } or { stop }.
 * Only agents that are installed here AND signed in with a readable plan count. One usable agent does both jobs.
 */
export function chooseRoles(headroom, available, minHeadroom) {
  const usable = Object.values(headroom).filter((h) => h.state === 'ok' && available[h.id]);
  if (!usable.length) return { stop: 'No signed-in Claude or Codex plan could be read, so Delta cannot tell how much room is left. Open Usage and sign in.' };
  usable.sort((a, b) => b.free - a.free || (a.id === 'codex' ? -1 : 1));
  const [best, other] = usable;
  if (best.free < minHeadroom) {
    const when = best.resetsAt ? ` The ${NAME_OF[best.id]} window resets ${new Date(best.resetsAt).toLocaleString()}.` : '';
    return { stop: `Limits are nearly used up (best: ${NAME_OF[best.id]} has ${Math.round(best.free)}% left, the minimum is ${minHeadroom}%).${when}` };
  }
  const planner = other && other.free >= 3 ? other : best;
  const why = other
    ? `${NAME_OF[best.id]} has ${Math.round(best.free)}% left and ${NAME_OF[other.id]} has ${Math.round(other.free)}%: ${NAME_OF[best.id]} builds, ${NAME_OF[planner.id]} plans and reviews.`
    : `Only ${NAME_OF[best.id]} is available (${Math.round(best.free)}% left): it plans, builds and reviews.`;
  return { planner: planner.id, executor: best.id, why };
}

/** The pinned "max power" model and effort for each agent, checked against what this account really offers. */
export function pinFor(knowledge, settings) {
  const claude = knowledge?.agents?.['claude-code'];
  const codex = knowledge?.agents?.codex;
  const astra = codex?.models?.find((m) => /astra/i.test(m.id))?.id; // the catalog lists newest first
  return {
    'claude-code': { model: settings.claudeModel || claude?.defaultModel || '', effort: settings.claudeEffort },
    codex: { model: settings.codexModel || astra || codex?.defaultModel || '', effort: settings.codexEffort },
  };
}

/* ------------------------------------------------------------------ the task given to the team */

function buildTask(name, note, projectDir) {
  return `# Crazy idea: ${name}

${note.trim()}

# What to do
Build this idea as a REAL, working project, completely, in this folder: ${projectDir}
- Plan it properly, build everything that makes it work end to end, run it and test it yourself, then fix what is broken. Aim for something the owner can open and use today, not a sketch.
- Put a README.md at the top of the folder: what it is, how to run it (exact commands), what works, what is left.
- Use the idea note's "What it should do" and "Done when" as the definition of done. Where the note is vague, decide sensibly yourself. Nobody is available to answer questions, so never ask any; pick the simplest reasonable choice and say what you chose in the README.
- Work only inside ${projectDir}. Installing a project's own dependencies there is fine.

# Rules that always apply
- Paper trading only; never touch real money or real accounts.
- Never write secrets, keys or passwords into any file.
- No signing up for services, no paid services or paid APIs, no downloading large datasets.
- Never message other people. Never push to GitHub or deploy anywhere; this stays a local folder.
- If the idea cannot be built without breaking one of these rules, build everything that is possible, then make the first line of your final message "BLOCKED: <what is blocking it>".`;
}

/* ------------------------------------------------------------------ the session */

export function registerCrazy(app, { startRun, runs, agents, usage }) {
  let store = { settings: { ...DEFAULT_SETTINGS }, history: [] };
  const ready = fs.readFile(FILE, 'utf8').then((raw) => {
    const saved = JSON.parse(raw);
    store = { settings: { ...DEFAULT_SETTINGS, ...(saved.settings || {}) }, history: Array.isArray(saved.history) ? saved.history.slice(-50) : [] };
  }).catch(() => {});
  const save = async () => { await fs.mkdir(path.dirname(FILE), { recursive: true }); await fs.writeFile(FILE, JSON.stringify(store, null, 2)); };

  // A session never survives a restart: switching on is always your own act, since it spends plan limits.
  const S = { on: false, stopping: false, startedAt: 0, current: null, skipped: new Set(), done: [], endedReason: '', queue: null };
  const available = () => Object.fromEntries(Object.keys(NAME_OF).map((id) => [id, Boolean(agents[id]?.available)]));

  const log = (entry) => { const e = { at: Date.now(), ...entry }; S.done.push(e); store.history.push(e); store.history = store.history.slice(-50); save().catch(() => {}); };

  async function preview() {
    const { settings } = store;
    const queue = await readQueue(settings.ideasDir);
    S.queue = queue;
    const headroom = headroomOf(await usage.getAll());
    const roles = chooseRoles(headroom, available(), settings.minHeadroom);
    const next = queue.items.find((i) => i.status !== 'built' && !S.skipped.has(i.name)) || null;
    return { queue, headroom, roles, next };
  }

  const hasFiles = async (dir) => (await fs.readdir(dir).catch(() => [])).some((n) => !n.startsWith('.'));

  async function buildOne(item, roles) {
    const { settings } = store;
    const projectDir = path.join(settings.projectsDir, safeName(item.name));
    await fs.mkdir(projectDir, { recursive: true });
    const folder = await resolveProjectFolder(projectDir);
    const note = await fs.readFile(noteFile(settings.ideasDir, item.name), 'utf8');
    const knowledge = await loadKnowledge(agents);
    const id = await startRun({
      task: buildTask(item.name, note, folder), agents: [roles.executor], broker: roles.planner, folder, mode: 'full', planFirst: false,
      title: `⚡ ${item.name}`.slice(0, 120), pin: pinFor(knowledge, settings),
    });
    const run = runs.get(id);
    S.current = { name: item.name, runId: id, projectDir: folder, planner: roles.planner, executor: roles.executor, why: roles.why, startedAt: Date.now() };
    // Nobody is there to answer: if the broker asks a question anyway, tell it to decide.
    const nudge = setInterval(() => { if (run.status === 'waiting_for_human') run.reply('Nobody is available to answer. Decide yourself with the simplest sensible choice and carry on.'); }, 4000);
    try { await run.finished; } finally { clearInterval(nudge); }

    const finalText = [...run.events].reverse().find((e) => e.type === 'final')?.text || '';
    const blocked = finalText.match(/^\s*BLOCKED:\s*(.+)$/m)?.[1];
    const how = `planner ${NAME_OF[roles.planner]}, builder ${NAME_OF[roles.executor]}`;
    if (run.status === 'completed' && !blocked && await hasFiles(folder)) {
      await markBuilt(settings.ideasDir, item.name, folder, how);
      log({ idea: item.name, result: 'built', runId: id, path: folder, how });
    } else {
      const why = blocked ? `Blocked: ${blocked}` : run.stopped ? 'Stopped by you.' : run.status !== 'completed' ? `The run ended as "${run.status}".` : 'The run finished but left no files.';
      await markBlocked(settings.ideasDir, item.name, why);
      S.skipped.add(item.name);
      log({ idea: item.name, result: run.stopped ? 'stopped' : blocked ? 'blocked' : 'failed', runId: id, why });
    }
    S.current = null;
  }

  async function loop() {
    try {
      while (S.on && !S.stopping) {
        const p = await preview();
        if (!p.next) { S.endedReason = p.queue.items.some((i) => i.status !== 'built') ? 'Done for now: the ideas left were blocked or failed this session (see their Log lines).' : 'The queue is empty: every idea is built.'; break; }
        if (p.roles.stop) { S.endedReason = p.roles.stop; break; }
        await buildOne(p.next, p.roles);
      }
      if (!S.endedReason) S.endedReason = 'Stopped by you.';
    } catch (err) {
      S.endedReason = `Stopped: ${err.message}`;
      if (S.current) { log({ idea: S.current.name, result: 'failed', why: err.message }); S.current = null; }
    } finally {
      S.on = false; S.stopping = false;
      readQueue(store.settings.ideasDir).then((q) => { S.queue = q; }).catch(() => {});
    }
  }

  const view = async ({ light = false } = {}) => {
    await ready;
    const out = { settings: store.settings, on: S.on, stopping: S.stopping, startedAt: S.startedAt, current: S.current, done: S.done.slice(-20), endedReason: S.endedReason, history: store.history.slice(-10) };
    if (light) return out; // cheap: for the sidebar button, which polls. No checker run, no usage lookup.
    try {
      out.pins = pinFor(await loadKnowledge(agents), store.settings);
      if (S.on) {
        out.queue = S.queue;
        out.headroom = headroomOf(await usage.getAll());
      } else {
        const p = await preview();
        Object.assign(out, { queue: p.queue, headroom: p.headroom, roles: p.roles, next: p.next });
      }
    } catch (err) { out.error = err.message; }
    return out;
  };

  app.get('/api/crazy', requireAuth, async (req, res) => { res.set('cache-control', 'no-store').json(await view({ light: req.query.light === '1' })); });

  app.post('/api/crazy/start', requireAuth, async (_req, res) => {
    await ready;
    if (S.on) return res.status(409).json({ error: 'The Crazy session is already running.' });
    try {
      S.skipped = new Set();
      const p = await preview();
      if (!p.next) return res.status(409).json({ error: 'Nothing to build: the queue is empty (or every idea is built). Say "crazy idea: …" to add one.' });
      if (p.roles.stop) return res.status(409).json({ error: p.roles.stop });
    } catch (err) { return res.status(409).json({ error: err.message }); }
    Object.assign(S, { on: true, stopping: false, startedAt: Date.now(), current: null, done: [], endedReason: '' });
    loop();
    res.json({ ok: true });
  });

  // now=false: finish the idea in progress, then stop. now=true: abort it too (the idea stays in the queue).
  app.post('/api/crazy/stop', requireAuth, async (req, res) => {
    if (!S.on) return res.json({ ok: true });
    S.stopping = true;
    if (req.body?.now && S.current) stopRun(runs.get(S.current.runId), 'Crazy session stopped');
    res.json({ ok: true });
  });

  app.post('/api/crazy/settings', requireAuth, async (req, res) => {
    await ready;
    if (S.on) return res.status(409).json({ error: 'Stop the session before changing settings.' });
    const b = req.body || {};
    const next = { ...store.settings };
    try {
      for (const key of ['ideasDir', 'projectsDir']) {
        if (typeof b[key] !== 'string' || !b[key].trim()) continue;
        const p = path.resolve(b[key].trim().replace(/^~(?=$|\/)/, HOME));
        if (!p.startsWith(`${HOME}${path.sep}`)) throw new Error('Both folders must be inside your home folder.');
        next[key] = p;
      }
      if (b.minHeadroom != null) next.minHeadroom = Math.max(0, Math.min(90, Number(b.minHeadroom) || 0));
      await fs.access(path.join(next.ideasDir, 'check_ideas.py')).catch(() => { throw new Error(`check_ideas.py is not in ${next.ideasDir}`); });
    } catch (err) { return res.status(400).json({ error: err.message }); }
    store.settings = next;
    await save();
    res.json({ ok: true });
  });
}
