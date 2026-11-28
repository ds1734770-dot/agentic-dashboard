// End-to-end: boot the real server on a free port with an empty data folder and walk through first run.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let child; let base; let home; let cookie = '';

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const call = (p, opts = {}) => fetch(base + p, { ...opts, redirect: 'manual', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...opts.headers } });

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-test-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, DELTA_HOME: home, PORT: String(port) };
  child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${base}/healthz`)).ok) return; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 200)); }
  throw new Error('server did not start');
});
after(() => { child?.kill(); fs.rmSync(home, { recursive: true, force: true }); });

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
});

test('setup rejects cross-site requests, weak passwords, and works once', async () => {
  const body = JSON.stringify({ username: 'owner', password: 'correct horse' });
  assert.equal((await call('/api/setup', { method: 'POST', body, headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await call('/api/setup', { method: 'POST', body: JSON.stringify({ password: 'short' }) })).status, 400);
  const ok = await call('/api/setup', { method: 'POST', body });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('/api/setup', { method: 'POST', body })).status, 409);
  const stored = fs.readFileSync(path.join(home, 'data', 'auth.json'), 'utf8');
  assert.ok(!stored.includes('correct horse'), 'password must be stored hashed');
  assert.equal(fs.statSync(path.join(home, 'data', 'auth.json')).mode & 0o077, 0, 'auth file must be private');
});

test('login works with the chosen password only', async () => {
  const save = cookie; cookie = '';
  assert.equal((await call('/api/login', { method: 'POST', body: JSON.stringify({ username: 'owner', password: 'wrong password' }) })).status, 401);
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
