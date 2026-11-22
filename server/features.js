// Extra dashboard features: stop, plan approval, undo (checkpoints), git, shell + tests, uploads,
// project instructions, task management (rename/pin/archive/delete), export, and schedules.
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, ROOT } from './config.js';
import { requireAuth } from './auth.js';
import { saveRunMeta, stopRun } from './broker.js';
import { listProjectFiles, resolveProjectFolder, restoreFromCheckpoint } from './folders.js';

const validId = (id) => /^[\w-]+$/.test(id);
const BODY_CAP = 100_000;

function git(cwd, args, { timeout = 30_000, input } = {}) {
  return new Promise((resolve) => {
    const child = execFile('git', args, { cwd, timeout, maxBuffer: 8_000_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' } }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err?.code ?? 0, out: String(stdout || ''), err: String(stderr || err?.message || '') });
    });
    if (input != null) child.stdin.end(input);
  });
}
export const gitInfo = git;

export function registerFeatures(app, { getRun, runs, agents, startRun }) {
  const guard = (handler) => async (req, res) => {
    try {
      if (!validId(req.params.id || 'x')) return res.status(400).json({ error: 'Bad id' });
      await handler(req, res);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Something went wrong' });
    }
  };
  const withRun = (handler, { needFolder = false } = {}) => guard(async (req, res) => {
    const run = await getRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    if (needFolder && !run.folder) return res.status(400).json({ error: 'This task has no project folder.' });
    await handler(req, res, run);
  });

  // ---------------------------------------------------------------- stop + plan approval
  app.post('/api/runs/:id/stop', requireAuth, withRun((_req, res, run) => {
    if (!stopRun(run)) return res.status(409).json({ error: 'Nothing is running.' });
    res.json({ ok: true });
  }));
  app.post('/api/runs/:id/plan', requireAuth, withRun((req, res, run) => {
    const note = String(req.body?.note || '').slice(0, 2000);
    if (!run.settle('plan', { approve: req.body?.approve !== false, note })) return res.status(409).json({ error: 'There is no plan waiting for approval.' });
    res.json({ ok: true });
  }));

  // ---------------------------------------------------------------- undo (checkpoints)
  const changesFile = (run, turn) => path.join(run.dir, 'final', turn === 1 ? 'changes.json' : `changes-t${turn}.json`);
  async function loadChanges(run, turn) {
    return JSON.parse(await fs.readFile(changesFile(run, turn), 'utf8'));
  }
  app.post('/api/runs/:id/revert', requireAuth, withRun(async (req, res, run) => {
    if (run.busy) return res.status(409).json({ error: 'Wait for the team to finish (or stop it) before undoing.' });
    const turn = Number(req.body?.turn);
    if (!Number.isInteger(turn) || turn < 1) return res.status(400).json({ error: 'Bad message number' });
    const { changes } = await loadChanges(run, turn).catch(() => ({}));
    if (!changes) return res.status(404).json({ error: 'No recorded changes for that message.' });
    const status = (f) => (changes.created.includes(f) ? 'created' : changes.modified.includes(f) ? 'modified' : changes.deleted.includes(f) ? 'deleted' : null);
    const wanted = req.body?.file ? [String(req.body.file)] : [...changes.created, ...changes.modified, ...changes.deleted];
    const cp = path.join(run.dir, 'checkpoints', `t${turn}`);
    const done = [];
    const failed = [];
    for (const f of wanted) {
      const st = status(f);
      if (!st) { failed.push(`${f}: not part of that message`); continue; }
      try { await restoreFromCheckpoint(run.folder, cp, f, st); done.push(f); } catch (err) { failed.push(err.message); }
    }
    if (done.length) run.emit('reverted', `Undid ${done.length} file${done.length === 1 ? '' : 's'} from message ${turn}`, { revertedTurn: turn, files: done });
    res.json({ reverted: done, failed });
  }, { needFolder: true }));

  // ---------------------------------------------------------------- git
  app.get('/api/runs/:id/git', requireAuth, withRun(async (_req, res, run) => {
    const inside = await git(run.folder, ['rev-parse', '--is-inside-work-tree']);
    if (!inside.ok) return res.json({ isRepo: false });
    const [branch, status, remote, upstream, log] = await Promise.all([
      git(run.folder, ['branch', '--show-current']),
      git(run.folder, ['status', '--porcelain=v1', '-uall']),
      git(run.folder, ['remote', 'get-url', 'origin']),
      git(run.folder, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']),
      git(run.folder, ['log', '-5', '--pretty=%h\t%s\t%cr']),
    ]);
    const files = status.out.split('\n').filter(Boolean).slice(0, 300).map((l) => ({ code: l.slice(0, 2).trim() || '?', file: l.slice(3) }));
    const [behind, ahead] = upstream.ok ? upstream.out.trim().split(/\s+/).map(Number) : [null, null];
    res.json({
      isRepo: true, branch: branch.out.trim() || '(detached)', files, hasRemote: remote.ok, remote: remote.out.trim(),
      ahead, behind, hasUpstream: upstream.ok, worktreeOf: run.origin || null, runBranch: run.branch || null,
      log: log.out.split('\n').filter(Boolean).map((l) => { const [hash, subject, when] = l.split('\t'); return { hash, subject, when }; }),
    });
  }, { needFolder: true }));

  app.post('/api/runs/:id/git/commit', requireAuth, withRun(async (req, res, run) => {
    let message = String(req.body?.message || '').trim();
    await git(run.folder, ['add', '-A']);
    const staged = await git(run.folder, ['diff', '--cached', '--stat']);
    if (!staged.out.trim()) return res.status(400).json({ error: 'There is nothing to commit.' });
    if (!message) {
      const diff = (await git(run.folder, ['diff', '--cached', '--unified=1'])).out.slice(0, 12_000);
      const writer = agents[run.brokerId];
      try {
        const scratch = path.join(run.dir, 'scratch');
        await fs.mkdir(scratch, { recursive: true });
        message = (await writer.run({
          system: 'You write git commit messages. Reply with ONLY the message: a summary line under 72 characters in the imperative mood, optionally a blank line and a short body. No quotes, no markdown fences.',
          prompt: `Write the commit message for this change.\n\n${staged.out}\n\n${diff}`,
          meta: { role: 'plan', cwd: scratch, agentId: run.brokerId },
        })).replace(/^```\w*\n?|```$/g, '').trim().slice(0, 1000);
      } catch { /* fall through to a plain message */ }
      if (!message) message = 'Update project files';
    }
    const out = await git(run.folder, ['commit', '-m', message]);
    if (!out.ok) return res.status(400).json({ error: (out.err || out.out).trim().slice(-400) });
    res.json({ ok: true, message });
  }, { needFolder: true }));

  app.post('/api/runs/:id/git/branch', requireAuth, withRun(async (req, res, run) => {
    const name = String(req.body?.name || '').trim();
    if (!/^[\w][\w./-]{0,80}$/.test(name) || name.includes('..')) return res.status(400).json({ error: 'Use letters, numbers, dashes, dots or slashes for a branch name.' });
    const out = await git(run.folder, ['switch', '-c', name]);
    if (!out.ok) return res.status(400).json({ error: out.err.trim().slice(-300) });
    res.json({ ok: true });
  }, { needFolder: true }));

  app.post('/api/runs/:id/git/push', requireAuth, withRun(async (_req, res, run) => {
    const hasUp = (await git(run.folder, ['rev-parse', '--abbrev-ref', '@{upstream}'])).ok;
    const out = await git(run.folder, hasUp ? ['push'] : ['push', '-u', 'origin', 'HEAD'], { timeout: 90_000 });
    if (!out.ok) return res.status(400).json({ error: out.err.trim().slice(-400) });
    res.json({ ok: true, output: (out.err + out.out).trim().slice(-400) });
  }, { needFolder: true }));

  // ---------------------------------------------------------------- shell + tests
  const procs = new Map(); // sid -> child
  app.get('/api/runs/:id/scripts', requireAuth, withRun(async (_req, res, run) => {
    let scripts = {};
    try { scripts = JSON.parse(await fs.readFile(path.join(run.folder, 'package.json'), 'utf8')).scripts || {}; } catch { /* no package.json */ }
    const has = (n) => (scripts[n] ? n : null);
    res.json({ test: has('test'), build: has('build'), lint: has('lint'), dev: has('dev') || has('start') });
  }, { needFolder: true }));

  app.post('/api/runs/:id/exec', requireAuth, withRun((req, res, run) => {
    const cmd = String(req.body?.cmd || '').trim().slice(0, 2000);
    if (!cmd) return res.status(400).json({ error: 'Type a command first.' });
    if ([...procs.values()].filter((p) => p.runId === run.id).length >= 3) return res.status(409).json({ error: 'Three commands are already running. Stop one first.' });
    const sid = crypto.randomBytes(3).toString('hex');
    const child = spawn(process.env.SHELL || '/bin/sh', ['-c', cmd], { cwd: run.folder, env: { ...process.env, FORCE_COLOR: '0', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    procs.set(sid, { child, runId: run.id });
    run.emit('shell_start', cmd, { sid, cmd });
    let sent = 0;
    let buf = '';
    let timer = null;
    const flush = () => { timer = null; if (buf) { run.emit('shell_out', '', { sid, text: buf }); buf = ''; } };
    const onData = (d) => {
      if (sent >= BODY_CAP) return;
      const t = String(d).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').slice(0, BODY_CAP - sent);
      sent += t.length;
      buf += t;
      if (!timer) timer = setTimeout(flush, 250);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const kill = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); } };
    const limit = setTimeout(kill, 10 * 60_000);
    child.on('close', (code, signal) => {
      clearTimeout(limit);
      if (timer) clearTimeout(timer);
      flush();
      procs.delete(sid);
      run.emit('shell_end', '', { sid, code: code ?? -1, signal: signal || '' });
    });
    child.on('error', (err) => { onData(`Could not start: ${err.message}\n`); });
    res.json({ sid });
  }, { needFolder: true }));

  app.post('/api/runs/:id/exec/:sid/stop', requireAuth, withRun((req, res) => {
    const p = procs.get(req.params.sid);
    if (!p) return res.status(404).json({ error: 'That command is not running.' });
    try { process.kill(-p.child.pid, 'SIGTERM'); } catch { p.child.kill('SIGTERM'); }
    res.json({ ok: true });
  }));

  // ---------------------------------------------------------------- uploads (images for the agents)
  const IMG = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
  app.post('/api/uploads', requireAuth, guard(async (req, res) => {
    const m = String(req.body?.data || '').match(/^data:(image\/[\w+.-]+);base64,([\s\S]+)$/);
    const ext = m && IMG[m[1]];
    if (!ext) return res.status(400).json({ error: 'Attach a PNG, JPG, GIF or WebP image.' });
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 6_000_000) return res.status(413).json({ error: 'That image is over 6 MB.' });
    await fs.mkdir(config.uploadsDir, { recursive: true });
    const file = path.join(config.uploadsDir, `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}.${ext}`);
    await fs.writeFile(file, buf);
    res.json({ path: file });
  }));

  // ---------------------------------------------------------------- @file mentions before a run exists
  app.get('/api/fs/files', requireAuth, guard(async (req, res) => {
    const base = await resolveProjectFolder(req.query.path).catch(() => null);
    res.json({ files: base ? await listProjectFiles(base) : [] });
  }));

  // ---------------------------------------------------------------- project instructions (AGENTS.md / CLAUDE.md)
  const INSTR = ['AGENTS.md', 'CLAUDE.md'];
  app.get('/api/runs/:id/instructions', requireAuth, withRun(async (_req, res, run) => {
    const files = [];
    for (const name of INSTR) {
      const text = await fs.readFile(path.join(run.folder, name), 'utf8').catch(() => null);
      files.push({ name, exists: text != null, text: text ?? '' });
    }
    res.json({ files });
  }, { needFolder: true }));
  app.put('/api/runs/:id/instructions', requireAuth, withRun(async (req, res, run) => {
    const name = String(req.body?.name || '');
    const text = String(req.body?.text ?? '');
    if (!INSTR.includes(name)) return res.status(400).json({ error: 'Unknown file' });
    if (text.length > 100_000) return res.status(413).json({ error: 'That file is too long.' });
    await fs.writeFile(path.join(run.folder, name), text);
    res.json({ ok: true });
  }, { needFolder: true }));

  // ---------------------------------------------------------------- manage tasks
  app.patch('/api/runs/:id', requireAuth, withRun((req, res, run) => {
    if (typeof req.body?.title === 'string') run.title = req.body.title.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (typeof req.body?.pinned === 'boolean') run.pinned = req.body.pinned;
    if (typeof req.body?.archived === 'boolean') run.archived = req.body.archived;
    saveRunMeta(run);
    res.json({ ok: true });
  }));
  app.delete('/api/runs/:id', requireAuth, withRun(async (req, res, run) => {
    if (run.busy) return res.status(409).json({ error: 'Stop the task before deleting it.' });
    if (run.origin) await git(run.origin, ['worktree', 'remove', '--force', run.folder]);
    runs.delete(run.id);
    await fs.rm(run.dir, { recursive: true, force: true });
    res.json({ ok: true }); // your project folder is never touched
  }));

  app.get('/api/runs/:id/export', requireAuth, withRun((_req, res, run) => {
    const lines = [`# ${run.title || run.task}`, '', `- Started: ${new Date(run.createdAt).toLocaleString()}`, run.folder ? `- Folder: ${run.origin || run.folder}` : '', `- Team: ${run.workerIds.join(', ')} (broker: ${run.brokerId})`, ''];
    for (const ev of run.events) {
      if (ev.type === 'turn_start') lines.push(`## You`, '', ev.message, '');
      else if (ev.type === 'final') lines.push('## Team', '', ev.text, '');
      else if (ev.type === 'project_changes' && ev.total) lines.push(`_${ev.message}_`, '');
      else if (ev.type === 'stopped') lines.push(`_${ev.message}_`, '');
    }
    const name = (run.title || run.task).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'thread';
    res.setHeader('Content-Disposition', `attachment; filename="${name}.md"`);
    res.type('text/markdown').send(lines.join('\n'));
  }));

  // ---------------------------------------------------------------- schedules (recurring tasks)
  const schedFile = path.join(ROOT, 'data', 'schedules.json');
  let schedules = [];
  const load = async () => { schedules = JSON.parse(await fs.readFile(schedFile, 'utf8').catch(() => '[]')); };
  const save = async () => { await fs.mkdir(path.dirname(schedFile), { recursive: true }); await fs.writeFile(schedFile, JSON.stringify(schedules, null, 2)); };
  load();

  const pub = (s) => ({ ...s });
  app.get('/api/schedules', requireAuth, guard(async (_req, res) => res.json({ schedules: schedules.map(pub) })));
  app.post('/api/schedules', requireAuth, guard(async (req, res) => {
    const b = req.body || {};
    const task = String(b.task || '').trim();
    if (!task) return res.status(400).json({ error: 'Write the task to repeat.' });
    const workerIds = [...new Set(Array.isArray(b.agents) ? b.agents : [])].filter((id) => agents[id]?.available);
    if (!workerIds.length) return res.status(400).json({ error: 'Select at least one available agent.' });
    const kind = b.kind === 'daily' ? 'daily' : 'interval';
    const every = Math.max(5, Math.min(7 * 24 * 60, Number(b.every) || 60));
    const at = /^\d{2}:\d{2}$/.test(b.at || '') ? b.at : '09:00';
    let folder = null;
    try { folder = await resolveProjectFolder(b.folder); } catch (err) { return res.status(400).json({ error: err.message }); }
    const s = { id: crypto.randomBytes(4).toString('hex'), task, agents: workerIds, broker: b.broker || '', folder, mode: ['readonly', 'auto', 'full'].includes(b.mode) ? b.mode : 'readonly', kind, every, at, enabled: true, createdAt: Date.now(), lastRun: 0, lastDay: '', lastRunId: '' };
    schedules.push(s);
    await save();
    res.json({ schedule: pub(s) });
  }));
  app.post('/api/schedules/:sid/toggle', requireAuth, guard(async (req, res) => {
    const s = schedules.find((x) => x.id === req.params.sid);
    if (!s) return res.status(404).json({ error: 'Not found' });
    s.enabled = !s.enabled;
    await save();
    res.json({ schedule: pub(s) });
  }));
  app.post('/api/schedules/:sid/run', requireAuth, guard(async (req, res) => {
    const s = schedules.find((x) => x.id === req.params.sid);
    if (!s) return res.status(404).json({ error: 'Not found' });
    res.json({ id: await fire(s) });
  }));
  app.delete('/api/schedules/:sid', requireAuth, guard(async (req, res) => {
    schedules = schedules.filter((x) => x.id !== req.params.sid);
    await save();
    res.json({ ok: true });
  }));

  async function fire(s) {
    // Unattended runs never wait for approval, and default to read-only unless you chose otherwise.
    const id = await startRun({ task: s.task, agents: s.agents, broker: s.broker, folder: s.folder, mode: s.mode, planFirst: false, title: `⏱ ${s.task.slice(0, 50)}` });
    s.lastRun = Date.now();
    s.lastDay = new Date().toDateString();
    s.lastRunId = id;
    await save();
    return id;
  }
  setInterval(async () => {
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    for (const s of schedules) {
      if (!s.enabled) continue;
      const due = s.kind === 'daily' ? hhmm >= s.at && s.lastDay !== now.toDateString() : Date.now() - (s.lastRun || s.createdAt) >= s.every * 60_000;
      if (!due) continue;
      const last = runs.get(s.lastRunId);
      if (last?.busy) continue; // never pile up
      await fire(s).catch((err) => console.log(`Schedule "${s.task.slice(0, 30)}" could not start: ${err.message}`));
    }
  }, 30_000).unref();
}
