// The `delta` command as the Delta icon uses it: opening it twice, the pid file, `delta stop`, `delta launch`.
// Every run gets an empty DELTA_HOME and a free port, and runs from that folder so no real .env is read.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'delta.js');
const homes = [];
const started = [];

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function scratch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-cli-'));
  homes.push(home);
  return home;
}
function envFor(home, port) {
  const own = { DELTA_HOME: home, PORT: String(port) };
  if (process.platform !== 'win32') return { PATH: process.env.PATH, HOME: process.env.HOME, ...own };
  const e = { ...process.env };
  for (const k of ['DASHBOARD_PASSWORD', 'DASHBOARD_USER', 'HOST', 'DELTA_HOME']) delete e[k];
  return { ...e, ...own };
}
/** Run `delta <args>` to the end: { code, out }. */
const run = (home, port, args) => new Promise((res) => {
  execFile(process.execPath, [BIN, ...args], { cwd: home, env: envFor(home, port), timeout: 90_000 }, (err, stdout, stderr) => {
    res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: stdout + stderr });
  });
});
async function health(port) {
  try { const r = await fetch(`http://127.0.0.1:${port}/healthz`); return r.ok ? await r.json() : null; } catch { return null; }
}
async function waitFor(fn, ms = 15_000) {
  for (let t = 0; t < ms; t += 150) { const v = await fn(); if (v) return v; await sleep(150); }
  return null;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

after(async () => {
  for (const pid of started) { if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } }
  await sleep(300);
  for (const h of homes) fs.rmSync(h, { recursive: true, force: true });
});

test('a second start on the same port opens the running Delta instead of failing; pid file; stop', async () => {
  const home = scratch();
  const port = await freePort();
  const child = spawn(process.execPath, [BIN, '--no-open'], { cwd: home, env: envFor(home, port), stdio: 'ignore' });
  started.push(child.pid);
  const exited = new Promise((r) => child.once('exit', r));
  const h = await waitFor(() => health(port));
  assert.ok(h, 'server did not start');
  assert.equal(h.app, 'delta');
  assert.equal(h.pid, child.pid);

  const pidFile = path.join(home, 'data', 'delta.pid');
  const info = await waitFor(() => { try { return JSON.parse(fs.readFileSync(pidFile, 'utf8')); } catch { return null; } });
  assert.equal(info.pid, child.pid);
  assert.equal(info.port, port);

  const again = await run(home, port, ['--no-open']);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /already running/);
  assert.doesNotMatch(again.out, /in use|another program/);

  const launch = await run(home, port, ['launch', '--no-open']);
  assert.equal(launch.code, 0, launch.out);
  assert.match(launch.out, /already running/);

  const stop = await run(home, port, ['stop']);
  assert.equal(stop.code, 0, stop.out);
  assert.match(stop.out, /stopped/);
  await exited;
  assert.equal(fs.existsSync(pidFile), false, 'pid file must be removed');
  assert.equal(await health(port), null);

  const twice = await run(home, port, ['stop']);
  assert.equal(twice.code, 0, twice.out);
  assert.match(twice.out, /not running/);
});

test('a port held by another program is still an error', async () => {
  const home = scratch();
  const port = await freePort();
  // Some other web server that even answers /healthz with JSON, just not Delta's.
  const other = http.createServer((_q, res) => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); });
  await new Promise((r) => other.listen(port, '127.0.0.1', r));
  try {
    const start = await run(home, port, ['--no-open']);
    assert.equal(start.code, 1, start.out);
    assert.match(start.out, /another program/);
    const launch = await run(home, port, ['launch', '--no-open']);
    assert.equal(launch.code, 1, launch.out);
    assert.match(launch.out, /another program/);
  } finally {
    other.closeAllConnections();
    other.close();
  }
});

test('stop leaves a stale pid file alone if that pid is not Delta', async () => {
  const home = scratch();
  const port = await freePort();
  fs.mkdirSync(path.join(home, 'data'), { recursive: true });
  // This test process is alive but is not a Delta answering on `port`: it must not be killed.
  fs.writeFileSync(path.join(home, 'data', 'delta.pid'), JSON.stringify({ pid: process.pid, port }));
  const r = await run(home, port, ['stop']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /not running/);
  assert.equal(fs.existsSync(path.join(home, 'data', 'delta.pid')), false, 'the stale file is cleaned up');
});

test('launch starts Delta in the background with a log, then stop ends it', async () => {
  const home = scratch();
  const port = await freePort();
  const r = await run(home, port, ['launch', '--no-open']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Delta is running/);
  const h = await health(port);
  assert.equal(h?.app, 'delta', 'still up after the launcher exited');
  started.push(h.pid);
  assert.match(fs.readFileSync(path.join(home, 'logs', 'delta.log'), 'utf8'), /starting Delta/);
  const stop = await run(home, port, ['stop']);
  assert.equal(stop.code, 0, stop.out);
  assert.equal(await waitFor(async () => (await health(port)) === null, 5000), true);
  assert.equal(alive(h.pid), false);
});
