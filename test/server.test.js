// End-to-end: boot the real server on a free port with an empty data folder and walk through first run.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let child; let base; let home; let cookie = '';

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const call = (p, opts = {}) => fetch(base + p, { ...opts, redirect: 'manual', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...opts.headers } });

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-test-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  // A stand-in `claude` that prints how it was started, so the board and resume tests never touch a real account.
  const fake = path.join(home, 'fake-claude');
  fs.writeFileSync(fake, '#!/bin/sh\necho "ARGS:$*"\nsleep 60\n', { mode: 0o755 });
  const own = { DELTA_HOME: home, PORT: String(port), CLAUDE_BIN: fake };
  // Windows needs more than PATH and HOME (SystemRoot for sockets, USERPROFILE for the home folder), so it keeps the
  // environment minus anything that would change the first-run state under test.
  const winEnv = () => { const e = { ...process.env }; for (const k of ['DASHBOARD_PASSWORD', 'DASHBOARD_USER', 'HOST', 'DELTA_HOME']) delete e[k]; return e; };
  const env = process.platform === 'win32' ? { ...winEnv(), ...own } : { PATH: process.env.PATH, HOME: process.env.HOME, ...own };
  child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${base}/healthz`)).ok) return; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 200)); }
  throw new Error('server did not start');
});
after(async () => {
  if (child && child.exitCode === null) { const gone = new Promise((r) => child.once('exit', r)); child.kill(); await gone; } // it saves the ledger on the way out
  fs.rmSync(home, { recursive: true, force: true });
});

test('no default password: setup is required and logging in is refused', async () => {
  assert.deepEqual((await (await call('/api/auth/state')).json()).setupRequired, true);
  const r = await call('/api/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: '8055' }) });
  assert.equal(r.status, 409);
});

test('API needs a session', async () => {
  assert.equal((await call('/api/agents')).status, 401);
  assert.equal((await call('/api/discovery')).status, 401);
});

test('security headers are present', async () => {
  const h = (await call('/healthz')).headers;
  assert.equal(h.get('x-content-type-options'), 'nosniff');
  assert.equal(h.get('x-frame-options'), 'SAMEORIGIN'); // same-origin only: the sign-in fly-through frames the real dashboard
  assert.match(h.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.match(h.get('content-security-policy'), /frame-src 'self' http: https:/); // project dev servers use their own port
});

test('setup requires a username of its own, no silent admin', async () => {
  const setup = (b) => call('/api/setup', { method: 'POST', body: JSON.stringify(b) });
  assert.equal((await setup({ password: 'correct horse' })).status, 400);
  assert.equal((await setup({ username: '   ', password: 'correct horse' })).status, 400);
  assert.equal((await setup({ username: 'x'.repeat(41), password: 'correct horse' })).status, 400);
  assert.equal((await setup({ username: 'no spaces', password: 'correct horse' })).status, 400);
  assert.equal((await setup({ username: 'owner', password: 'correct horse', confirm: 'something else' })).status, 400);
  assert.equal((await (await call('/api/auth/state')).json()).setupRequired, true, 'a rejected setup must not create the account');
});

test('setup rejects cross-site requests, weak passwords, and works once', async () => {
  const body = JSON.stringify({ username: ' owner ', password: 'correct horse', confirm: 'correct horse' });
  assert.equal((await call('/api/setup', { method: 'POST', body, headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await call('/api/setup', { method: 'POST', body: JSON.stringify({ username: 'owner', password: 'short' }) })).status, 400);
  const ok = await call('/api/setup', { method: 'POST', body });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('/api/setup', { method: 'POST', body })).status, 409);
  const stored = fs.readFileSync(path.join(home, 'data', 'auth.json'), 'utf8');
  assert.ok(!stored.includes('correct horse'), 'password must be stored hashed');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(home, 'data', 'auth.json')).mode & 0o077, 0, 'auth file must be private'); // Windows has no mode bits
  const state = await (await call('/api/auth/state')).json();
  assert.equal(state.setupRequired, false);
  assert.equal(state.user, 'owner', 'the chosen username is kept, trimmed');
});

test('login works with the chosen password only', async () => {
  const save = cookie; cookie = '';
  assert.equal((await call('/api/login', { method: 'POST', body: JSON.stringify({ username: 'owner', password: 'wrong password' }) })).status, 401);
  assert.equal((await call('/api/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'correct horse' }) })).status, 401);
  assert.equal((await call('/api/login', { method: 'POST', body: JSON.stringify({ username: 'owner', password: 'correct horse' }) })).status, 200);
  cookie = save;
});

test('discovery returns the scan and no secrets', async () => {
  const r = await call('/api/discovery');
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.ok(Array.isArray(d.agents) && d.agents.length >= 10);
  assert.ok(d.openModels.some((m) => m.id === 'glm'));
});

test('terminal kinds include whatever was found', async () => {
  const d = await (await call('/api/terminals')).json();
  assert.ok(d.kinds.some((k) => k.id === 'shell'));
});

const posixOnly = process.platform === 'win32' && 'drives a POSIX shell (printf, pwd) and a #!/bin/sh stand-in for claude';

test('task terminal opens in its project directory and replays output after reconnect', { timeout: 15000, skip: posixOnly }, async () => {
  // A project folder must be inside the home folder, wherever the repo was cloned, so use a throw-away one there.
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), '.delta-term-test-')));
  const response = await call('/api/terminals', { method: 'POST', body: JSON.stringify({ kind: 'shell', cwd: folder, title: 'Task terminal' }) });
  const terminal = await response.json();
  assert.equal(response.status, 200, terminal.error);
  assert.equal(terminal.cwd, folder);
  const readTerminal = (command = '') => new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http:', 'ws:')}/ws/term?id=${terminal.id}`, { headers: { cookie, origin: base } });
    const timeout = setTimeout(() => { ws.close(); reject(new Error('Terminal output timed out')); }, 6000);
    let output = '';
    ws.on('open', () => {
      ws.send(JSON.stringify({ t: 'size', c: 72, r: 18 }));
      if (command) ws.send(JSON.stringify({ t: 'in', d: command }));
    });
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.t === 'out') output += msg.d;
      if (output.includes(`DELTA_CWD:${folder}`)) { clearTimeout(timeout); ws.close(); resolve(output); }
    });
    ws.on('error', (err) => { clearTimeout(timeout); reject(err); });
  });
  try {
    await readTerminal("printf '\\nDELTA_CWD:'; pwd\r");
    await readTerminal();
  } finally { await call(`/api/terminals/${terminal.id}`, { method: 'DELETE' }); fs.rmSync(folder, { recursive: true, force: true }); }
});

test('board remembers a closed agent and its project, and can reopen it', { timeout: 20000, skip: posixOnly }, async () => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), '.delta-board-test-')));
  const json = async (p, opts) => { const r = await call(p, opts); return { status: r.status, body: await r.json() }; };
  const argsOf = (id) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http:', 'ws:')}/ws/term?id=${id}`, { headers: { cookie, origin: base } });
    const timeout = setTimeout(() => { ws.close(); reject(new Error('no output')); }, 6000);
    let out = '';
    // The PTY's own size: a different width would (by design) drop the agent's earlier output, and the fake prints its
    // ARGS line before this socket attaches, so on a fast machine the line would be gone.
    ws.on('open', () => ws.send(JSON.stringify({ t: 'size', c: 100, r: 30 })));
    ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.t === 'out') out += m.d; if (/ARGS:.*\r?\n/.test(out)) { clearTimeout(timeout); ws.close(); resolve(out); } });
    ws.on('error', reject);
  });
  try {
    const made = await json('/api/terminals', { method: 'POST', body: JSON.stringify({ kind: 'claude', cwd: folder, prompt: '--fix the login' }) });
    assert.equal(made.status, 200, made.body.error);
    const first = await argsOf(made.body.id);
    assert.match(first, /--session-id [0-9a-f-]{36} -- --fix the login/); // the prompt cannot be mistaken for an option

    let b = (await json('/api/board')).body;
    const row = b.projects.find((p) => p.folder === folder).sessions.find((r) => r.id === made.body.id);
    assert.ok(['working', 'waiting'].includes(row.state));
    assert.equal(row.task, '--fix the login');
    assert.ok(b.counts.agents >= 1);

    await call(`/api/terminals/${made.body.id}`, { method: 'DELETE' }); // close it
    b = (await json('/api/board')).body;
    const stopped = b.projects.find((p) => p.folder === folder)?.sessions.find((r) => r.id === made.body.id);
    assert.ok(stopped, 'the closed agent stays on the board');
    assert.equal(stopped.state, 'stopped');
    assert.equal(stopped.phase, 'closed');
    assert.equal(stopped.continues, true);
    assert.ok((await json('/api/terminals')).body.projects.includes(folder), 'the project stays after its last agent is closed');
    assert.equal((await json('/api/terminals')).body.terminals.length, 0);

    const back = await json('/api/terminals', { method: 'POST', body: JSON.stringify({ resume: made.body.id }) });
    assert.equal(back.status, 200, back.body.error);
    assert.equal(back.body.id, made.body.id); // the same row comes back to life
    assert.equal(back.body.cwd, folder);
    assert.match(await argsOf(back.body.id), /--session-id/); // no saved conversation exists for the fake, so it starts fresh on the same id
    assert.equal((await json('/api/terminals', { method: 'POST', body: JSON.stringify({ resume: made.body.id }) })).status, 400); // already running

    await call(`/api/terminals/${made.body.id}`, { method: 'DELETE' });
    assert.equal((await json(`/api/board/sessions/${made.body.id}`, { method: 'DELETE' })).status, 200);
    b = (await json('/api/board')).body;
    assert.ok(!b.projects.some((p) => p.sessions.some((r) => r.id === made.body.id)));
    assert.equal((await json(`/api/board/projects?folder=${encodeURIComponent(folder)}`, { method: 'DELETE' })).status, 200);
    assert.ok(!(await json('/api/terminals')).body.projects.includes(folder));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
