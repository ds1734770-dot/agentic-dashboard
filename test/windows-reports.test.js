// The four problems reported from a friend's Windows laptop, as tests that run on any computer.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { pickFolder, prewarmPicker } from '../server/folderDialog.js';
import { findBinary, refreshPath } from '../server/platform.js';
import { buildAgents, refreshAgents } from '../server/agents/index.js';
import { createUsageService } from '../server/usage.js';
import { createUpdateChecker, readBuild, updaterCommand } from '../server/update.js';

const temp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `delta-${name}-`));
const put = (file, text = '') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, { mode: 0o755 }); return file; };

// ---- 1. ChatGPT usage on a computer without Codex
test('usage: a saved login without the tool installed is not shown', async () => {
  let read = 0;
  const provider = (key, installed) => ({
    key, name: key, short: key, ttl: 0, installed: () => installed,
    readLogin: async () => { read++; return {}; },
    fetchUsage: async () => ({ limits: [{ id: 'a', percent: 1 }] }),
  });
  const usage = createUsageService({ providers: { claude: provider('claude', true), chatgpt: provider('chatgpt', false) } });
  assert.deepEqual((await usage.getAll()).providers.map((p) => p.key), ['claude']);
  assert.equal(read, 1, 'the login of a tool that is not installed is not even read');
});

// ---- 2. an agent installed while Delta is running
test('agents: Antigravity is found where Google\'s Windows installer puts it, even with no PATH entry', () => {
  const local = temp('local');
  const exe = put(path.join(local, 'agy', 'bin', 'agy.exe'));
  assert.equal(findBinary('agy', undefined, { platform: 'win32', env: { PATH: '', LOCALAPPDATA: local, APPDATA: local }, home: local }), exe);
});

test('agents: folders added to the saved Windows PATH after start are picked up', async () => {
  const env = { Path: 'C:\\Windows;C:\\Tools\\' };
  await refreshPath({ platform: 'win32', env, read: async () => 'c:\\tools;C:\\New\\bin;;C:\\Windows' });
  assert.equal(env.Path, 'C:\\Windows;C:\\Tools\\;C:\\New\\bin');
  await refreshPath({ platform: 'win32', env, read: async () => { throw new Error('no PowerShell'); } });
  assert.equal(env.Path, 'C:\\Windows;C:\\Tools\\;C:\\New\\bin', 'a failed read keeps the PATH');
});

test('agents: a newly installed agent joins the broker team without a restart', { skip: process.platform === 'win32' && 'uses a shell script' }, () => {
  const dir = temp('agy');
  const env = { AGY: '', ANTIGRAVITY_BIN: path.join(dir, 'agy') };
  const agents = buildAgents(env);
  const same = agents;
  assert.equal(agents.antigravity.available, false);
  put(env.ANTIGRAVITY_BIN, '#!/bin/sh\n');
  refreshAgents(agents, env);
  assert.equal(same.antigravity.available, true);
});

// ---- 3. the folder window
function fakePowerShell(spawned) {
  return (_file, _args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => child.emit('close', 1);
    child.options = options;
    child.sent = '';
    child.stdin.on('data', (d) => { child.sent += d; });
    child.stdin.on('end', () => {
      child.stdout.write(`PATH:${Buffer.from(Buffer.from(child.sent.trim(), 'base64').toString() + '\\picked').toString('base64')}\r\n`);
      setImmediate(() => child.emit('close', 0));
    });
    spawned.push(child);
    return child;
  };
}

test('folder window: one PowerShell stands by, is used by the click, and the next one is made ready', async () => {
  const spawned = [];
  const spawnImpl = fakePowerShell(spawned);
  prewarmPicker({ platform: 'win32', spawnImpl });
  prewarmPicker({ platform: 'win32', spawnImpl });
  assert.equal(spawned.length, 1, 'only one stands by');
  assert.equal(spawned[0].options.env.DELTA_PICK_WAIT, '1');
  const r = await pickFolder({ platform: 'win32', startDir: 'C:\\Users\\Été', spawnImpl });
  assert.deepEqual(r, { path: 'C:\\Users\\Été\\picked' });
  assert.equal(spawned.length, 2, 'used the waiting one, then started the next');
  assert.equal(spawned[0].stdin.writableEnded, true);
  assert.equal(spawned[1].stdin.writableEnded, false);
});

test('folder window: if the standing-by one says nothing, the direct way is used', async () => {
  const starts = [];
  const spawnImpl = (_f, _a, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.kill = () => {};
    const waiting = options.env.DELTA_PICK_WAIT === '1';
    starts.push(waiting ? 'standby' : 'direct');
    if (!waiting) setImmediate(() => { child.stdout.write('CANCELLED\r\n'); setImmediate(() => child.emit('close', 0)); });
    else child.stdin.on('finish', () => setImmediate(() => child.emit('close', 0)));
    return child;
  };
  await pickFolder({ platform: 'win32', startDir: 'C:\\x', spawnImpl }); // uses up the picker the test above left waiting
  starts.length = 0;
  assert.deepEqual(await pickFolder({ platform: 'win32', startDir: 'C:\\x', spawnImpl }), { cancelled: true });
  assert.deepEqual(starts, ['direct', 'standby'], 'the waiting one said nothing, so one was opened directly');
});

// ---- 4. updates
const SHA = 'a'.repeat(40);
const install = () => {
  const root = temp('app');
  put(path.join(root, '.delta-app'));
  put(path.join(root, 'server', 'build-info.txt'), `${SHA} 2027-01-01T10:00:00+05:30\n`);
  return root;
};
const github = (body, calls) => async (url) => { calls.push(url); return { ok: true, json: async () => body }; };

test('update: commits on main that this copy lacks are offered, with what changed', async () => {
  const calls = [];
  const check = createUpdateChecker({ root: install(), env: {}, fetchImpl: github({ ahead_by: 2, commits: [{ sha: 'b'.repeat(40), commit: { message: 'Fix the folder window\n\nmore' } }, { sha: 'c'.repeat(40), commit: { message: 'Merge pull request #3' } }] }, calls) });
  const r = await check();
  assert.equal(r.available, true);
  assert.deepEqual(r.notes, ['Fix the folder window']);
  await check();
  assert.equal(calls.length, 1, 'asked once, then cached');
  assert.match(calls[0], new RegExp(`/compare/${SHA}\\.\\.\\.main$`));
});

test('update: silent when up to date, offline, switched off, or a developer checkout', async () => {
  const root = install();
  assert.equal((await createUpdateChecker({ root, env: {}, fetchImpl: github({ ahead_by: 0, commits: [] }, []) })()).available, false);
  assert.equal((await createUpdateChecker({ root, env: {}, fetchImpl: async () => { throw new Error('offline'); } })()).available, false);
  const calls = [];
  assert.equal((await createUpdateChecker({ root, env: { DELTA_UPDATE_CHECK: 'off' }, fetchImpl: github({ ahead_by: 9 }, calls) })()).available, false);
  fs.rmSync(path.join(root, '.delta-app'));
  assert.equal((await createUpdateChecker({ root, env: {}, fetchImpl: github({ ahead_by: 9 }, calls) })()).available, false);
  assert.equal(calls.length, 0);
});

test('update: a downloaded copy knows which commit it was made from', () => {
  const root = temp('zip');
  const tar = path.join(root, 'a.tar');
  // what GitHub does when it makes the zip: apply export-subst from the committed .gitattributes
  const repo = temp('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' }).toString();
  git('init', '-q');
  put(path.join(repo, '.gitattributes'), fs.readFileSync('.gitattributes', 'utf8'));
  put(path.join(repo, 'server', 'build-info.txt'), fs.readFileSync('server/build-info.txt', 'utf8').replace(/^[0-9a-f]{40}.*$/m, '$Format:%H %cI$'));
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
  git('archive', '--format=tar', '-o', tar, 'HEAD');
  execFileSync('tar', ['-xf', 'a.tar'], { cwd: root });
  assert.equal(readBuild(root)?.commit, git('rev-parse', 'HEAD').trim());
});

test('update: the installer runs in update mode, and on Windows outside Delta\'s process tree', () => {
  const win = updaterCommand({ script: "C:\\Temp\\it's\\install.ps1", log: 'C:\\l.log', platform: 'win32', root: 'C:\\Users\\A\\AppData\\Local\\Delta\\app', env: {} });
  assert.equal(win.env.DELTA_INSTALL_DIR, 'C:\\Users\\A\\AppData\\Local\\Delta');
  assert.equal(win.env.DELTA_UPDATE, '1');
  const outer = Buffer.from(win.args.at(-1), 'base64').toString('utf16le');
  assert.match(outer, /^Start-Process /);
  const inner = Buffer.from(outer.match(/-EncodedCommand ([A-Za-z0-9+/=]+)'/)[1], 'base64').toString('utf16le');
  assert.equal(inner, "& 'C:\\Temp\\it''s\\install.ps1' *>> 'C:\\l.log'");
  const mac = updaterCommand({ script: '/tmp/i.sh', log: '/tmp/l', platform: 'darwin', root: '/Users/a/.delta-app', env: {} });
  assert.deepEqual([mac.file, mac.env.DELTA_INSTALL_DIR, mac.args.at(-2)], ['bash', '/Users/a/.delta-app', '/tmp/i.sh']);
  assert.ok(!('PORT' in win.env) && !('PORT' in mac.env), 'an update never invents a port');
});
