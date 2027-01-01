// Run by CI on a real Windows machine, against a copy that scripts/install.ps1 has just installed. It walks through what a
// friend does: sign up, install Antigravity from the Agents panel, install another tool by hand, and press Update.
// It changes the user's PATH and installs software, so it refuses to run anywhere but CI.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

assert.ok(process.env.CI && process.platform === 'win32', 'CI on Windows only');
const base = `http://127.0.0.1:${process.env.PORT}`;
const home = process.env.DELTA_HOME;
let cookie = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = (p, body) => fetch(base + p, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', cookie } });
const json = async (p, body) => (await call(p, body)).json();
const step = (s) => console.log(`\n== ${s}`);
const until = async (what, minutes, check) => {
  for (const end = Date.now() + minutes * 60_000; Date.now() < end; await sleep(3000)) {
    try { const v = await check(); if (v) return v; } catch (e) { if (e.fatal) throw e; /* else: restarting */ }
  }
  const log = (f) => { try { return fs.readFileSync(path.join(home, 'logs', f), 'utf8').slice(-4000); } catch { return '(none)'; } };
  throw new Error(`timed out waiting for ${what}\n--- delta.log\n${log('delta.log')}\n--- update.log\n${log('update.log')}`);
};
const agent = (scan, id) => scan.agents.find((a) => a.id === id);

step('create the account');
const password = crypto.randomUUID();
const setup = await call('/api/setup', { username: 'tester', password, confirm: password });
assert.equal(setup.status, 200);
cookie = setup.headers.get('set-cookie').split(';')[0];

step('a ChatGPT login without the Codex tool shows no usage');
fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.CODEX_HOME, 'auth.json'), JSON.stringify({ tokens: { access_token: 'not-a-real-token' } }));
assert.ok(!(await json('/api/usage')).providers.some((p) => p.key === 'chatgpt'));

step('install Antigravity with the button');
assert.equal(agent(await json('/api/discovery/rescan', {}), 'antigravity').canInstall, true);
assert.equal((await call('/api/agents/install', { id: 'antigravity' })).status, 200);
await until('the Antigravity install', 10, async () => {
  const job = (await json('/api/agents/install')).jobs.antigravity;
  if (job.state === 'failed') throw Object.assign(new Error(job.message), { fatal: true });
  return job.state === 'done';
});
const agy = agent(await json('/api/discovery/rescan', {}), 'antigravity');
console.log(agy.path, agy.version);
assert.ok(agy.installed && agy.terminal);
assert.ok((await json('/api/agents')).agents.find((a) => a.id === 'antigravity').available, 'joins the broker team without a restart');

step('a tool installed by hand while Delta runs is found by Scan again');
assert.equal(agent(await json('/api/discovery/rescan', {}), 'opencode').installed, false);
const bin = path.join(process.env.RUNNER_TEMP, 'hand installed');
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, 'opencode.cmd'), '@echo 1.2.3\r\n');
execFileSync('powershell', ['-NoProfile', '-Command', `[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ';${bin}', 'User')`]);
assert.equal(agent(await json('/api/discovery/rescan', {}), 'opencode').installed, true);

step('press Update: Delta is replaced, restarts, keeps the account and the start-at-sign-in icon');
const startup = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Delta.lnk');
assert.ok(fs.existsSync(startup), 'the test puts the start-at-sign-in icon there first');
const before = (await json('/healthz')).pid;
assert.equal((await call('/api/update', {})).status, 200);
await until('the new Delta', 8, async () => {
  const pid = (await json('/healthz')).pid;
  return pid && pid !== before;
});
const result = await until('the installer to finish', 3, () => fs.readFileSync(path.join(home, 'logs', 'update-result.txt'), 'utf8').trim());
assert.equal(result, 'ok');
assert.ok(fs.existsSync(startup), 'start-at-sign-in was kept');
assert.equal((await call('/api/me')).status, 200, 'still signed in');
console.log('\nAll Windows checks passed.');
