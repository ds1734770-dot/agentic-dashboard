// Drives the whole Crazy session loop in-process: a temp vault with the real check_ideas.py, stubbed agents, usage
// numbers and runs. No server, no network, no real agent is started.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Needs your own Crazy Ideas vault's queue checker: CHECK_IDEAS_SCRIPT=/path/to/check_ideas.py npm test (skipped otherwise)
const SCRIPT = process.env.CHECK_IDEAS_SCRIPT || '';
const hasChecker = await fs.access(SCRIPT).then(() => true, () => false);

test('session: builds ideas in order, records paths, picks roles from limits, stops when the queue is empty', { skip: !hasChecker }, async () => {
  const root = await fs.mkdtemp(path.join(os.homedir(), '.delta-crazy-test-'));
  process.env.DELTA_HOME = path.join(root, 'home');
  process.env.CRAZY_IDEAS_DIR = path.join(root, 'Crazy Ideas');
  process.env.CRAZY_PROJECTS_DIR = path.join(root, 'Projects');
  try {
    const ideas = process.env.CRAZY_IDEAS_DIR;
    await fs.mkdir(path.join(ideas, 'Ideas'), { recursive: true });
    await fs.copyFile(SCRIPT, path.join(ideas, 'check_ideas.py'));
    await fs.writeFile(path.join(ideas, 'Crazy Ideas.md'), '# x\n<!-- QUEUE:START -->\n<!-- QUEUE:END -->\n');
    const note = (pr) => `---\ntype: crazy-idea\nstatus: idea\nproject_path: \ncaptured: 2026-11-27\npriority: ${pr}\n---\n\n# T\n\n## The idea\nmake a thing\n\n## Log\n- captured\n`;
    await fs.writeFile(path.join(ideas, 'Ideas', 'First Idea.md'), note(1));
    await fs.writeFile(path.join(ideas, 'Ideas', 'Second Idea.md'), note(2));
    await fs.writeFile(path.join(ideas, 'Ideas', 'Blocked Idea.md'), note(3));

    const { registerCrazy } = await import('../server/crazy.js');
    const routes = {};
    const app = { get: (p, ...h) => { routes[`GET ${p}`] = h.at(-1); }, post: (p, ...h) => { routes[`POST ${p}`] = h.at(-1); } };
    const call = async (key, { body = {}, query = {} } = {}) => {
      let out; let code = 200;
      const res = { set() { return res; }, status(c) { code = c; return res; }, json(v) { out = v; return res; } };
      await routes[key]({ body, query }, res);
      return { code, out };
    };

    const started = [];
    const runs = new Map();
    const startRun = async (body) => {
      const id = `run-${started.length + 1}`;
      started.push(body);
      const blocked = body.title.includes('Blocked Idea');
      const run = { id, status: 'completed', stopped: false, events: [], busy: true };
      run.finished = (async () => {
        await new Promise((r) => setTimeout(r, 20));
        await fs.writeFile(path.join(body.folder, 'README.md'), '# built');
        run.events.push({ type: 'final', text: blocked ? 'BLOCKED: needs a paid API\nrest' : 'done' });
        run.busy = false;
      })();
      runs.set(id, run);
      return id;
    };
    // Claude 80% used, Codex 0% used: Codex must build, Claude must plan.
    const usage = { getAll: async () => ({ providers: [
      { key: 'claude', state: 'ok', limits: [{ id: 'five_hour', percent: 80 }] },
      { key: 'chatgpt', state: 'ok', limits: [{ id: 'primary', percent: 0 }] },
    ] }) };
    const agents = { 'claude-code': { available: true, label: 'Claude Code' }, codex: { available: true, label: 'Codex' } };
    registerCrazy(app, { startRun, runs, agents, usage });

    const pre = await call('GET /api/crazy');
    assert.equal(pre.out.next.name, 'First Idea');
    assert.equal(pre.out.roles.executor, 'codex');
    assert.equal(pre.out.roles.planner, 'claude-code');
    assert.equal(pre.out.on, false);

    assert.equal((await call('POST /api/crazy/start')).code, 200);
    assert.equal((await call('POST /api/crazy/start')).code, 409); // already running
    for (let i = 0; i < 100 && (await call('GET /api/crazy', { query: { light: '1' } })).out.on; i++) await new Promise((r) => setTimeout(r, 50));
    const end = (await call('GET /api/crazy')).out;

    assert.equal(end.on, false);
    assert.equal(started.length, 3);
    assert.deepEqual(started.map((s) => s.title.slice(2)), ['First Idea', 'Second Idea', 'Blocked Idea']); // priority order
    for (const s of started) {
      assert.deepEqual(s.agents, ['codex']);
      assert.equal(s.broker, 'claude-code');
      assert.equal(s.mode, 'full');
      assert.equal(s.planFirst, false);
      assert.equal(s.pin['claude-code'].effort, 'high');
      assert.equal(s.pin.codex.effort, 'high');
      assert.match(s.task, /Crazy idea: /);
      assert.match(s.task, /never ask any/);
    }
    const first = await fs.readFile(path.join(ideas, 'Ideas', 'First Idea.md'), 'utf8');
    assert.match(first, /^project_path: .*Projects\/First Idea$/m);
    assert.equal((await fs.stat(path.join(root, 'Projects', 'First Idea', 'README.md'))).isFile(), true);
    const blockedNote = await fs.readFile(path.join(ideas, 'Ideas', 'Blocked Idea.md'), 'utf8');
    assert.match(blockedNote, /^project_path: *$/m); // not recorded as built
    assert.match(blockedNote, /Blocked: needs a paid API/);
    assert.equal(end.queue.built, 2);
    assert.match(end.endedReason, /blocked or failed/);
    assert.deepEqual(end.done.map((d) => d.result), ['built', 'built', 'blocked']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
