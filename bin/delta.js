#!/usr/bin/env node
// The `delta` command: start the dashboard, scan for agents, check the install, or set the password.
//   delta               start the dashboard and open it in the browser (if Delta already runs: just open the browser)
//   delta --no-open     start without opening the browser
//   delta --open        open the browser even when not started from a terminal
//   delta launch        start Delta in the background (log in <data>/logs/delta.log) and open the browser; what the Delta icon runs
//   delta stop          stop the Delta that is running in the background
//   delta scan          list every AI agent and open-model setup found on this computer
//   delta agents        list every agent session Delta remembers, with a link that jumps to it
//   delta doctor        check that this install will work (Node version, terminals, data folder, port)
//   delta set-password  choose a new dashboard password
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const cmd = process.argv[2] && !process.argv[2].startsWith('-') ? process.argv[2] : 'start';
const flag = (f) => process.argv.includes(f);

if (flag('--version') || flag('-v')) { console.log(pkg.version); process.exit(0); }
if (flag('--help') || flag('-h') || cmd === 'help') {
  console.log(`Delta ${pkg.version}\n\n  delta               start the dashboard (opens your browser; if it already runs, just opens the browser)\n  delta --no-open     start without opening the browser\n  delta --open        open the browser even when not run from a terminal\n  delta launch        start Delta in the background and open the browser (what the Delta icon does)\n  delta stop          stop the Delta that is running (started by the icon, delta launch or delta)\n  delta scan          list the AI agents and open models found on this computer\n  delta agents        list the agent sessions Delta remembers (--json for scripts)\n  delta doctor        check this install\n  delta set-password  choose a new dashboard password\n  delta --version\n\nSettings go in a .env file in the folder you run it from, or in ~/.delta/.env. See .env.example.`);
  process.exit(0);
}

// Same floor as package.json "engines": 20.12 added process.loadEnvFile, used just below.
const [major, minor] = process.versions.node.split('.').map(Number);
const nodeOk = major > 20 || (major === 20 && minor >= 12);
if (!nodeOk) { console.error(`Delta needs Node.js 20.12 or newer (you have ${process.versions.node}). Get it at https://nodejs.org`); process.exit(1); }

// Settings files: ./.env first, then ~/.delta/.env (variables already in the environment always win).
for (const f of [path.join(process.cwd(), '.env'), path.join(process.env.DELTA_HOME || path.join(os.homedir(), '.delta'), '.env')]) {
  try { if (fs.existsSync(f)) process.loadEnvFile(f); } catch { /* unreadable: ignore */ }
}

const portFree = (port, host) => new Promise((res) => {
  const s = net.createServer().once('error', () => res(false)).once('listening', () => s.close(() => res(true)));
  s.listen(port, host);
});

// The browser opens when asked (--open, or `launch`), or by default when run from a terminal; --no-open (or DELTA_NO_OPEN=1) always wins.
const wantOpen = !flag('--no-open') && process.env.DELTA_NO_OPEN !== '1' && (flag('--open') || cmd === 'launch' || Boolean(process.stdout.isTTY));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const URL_HOME = `http://localhost:${PORT}`;
// Where to knock to see whether Delta is up: a wildcard listener answers on 127.0.0.1.
const probeHost = (h) => (['0.0.0.0', '::', ''].includes(h) ? '127.0.0.1' : h.includes(':') ? `[${h}]` : h);

/** The /healthz answer when a Delta is listening on `port`, else null (nothing there, or some other program). */
async function deltaAt(port, host = HOST) {
  try {
    const r = await fetch(`http://${probeHost(host)}:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return null;
    const j = await r.json();
    // app:'delta' since the installers; older copies answered just {ok, uptime}
    return j && (j.app === 'delta' || (j.ok === true && typeof j.uptime === 'number' && Object.keys(j).length === 2)) ? j : null;
  } catch { return null; }
}

/** Open a page in the default browser. Resolves once the opener has been handed the URL (at most 3 s). */
const openBrowser = (url) => new Promise((res) => {
  const [opener, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  const t = setTimeout(res, 3000);
  try { execFile(opener, args, { windowsHide: true }, () => { clearTimeout(t); res(); }).unref(); } catch { clearTimeout(t); res(); }
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(question, hidden) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) { rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); else if (s === '\r\n' || s === '\n') rl.output.write(s); }; }
  return new Promise((res) => rl.question(question, (a) => { rl.close(); res(a); }));
}

if (cmd === 'scan') {
  const { scanSystem } = await import('../server/discovery.js');
  const r = await scanSystem();
  const mark = (b) => (b ? '✓' : '·');
  console.log(`\nAgents on this computer (${r.tookMs} ms)\n`);
  for (const a of r.agents.filter((x) => x.group === 'cli')) console.log(` ${mark(a.installed)} ${a.label.padEnd(20)} ${a.installed ? `${a.version ? `v${a.version}  ` : ''}${a.path}` : `not installed  →  ${a.install}`}`);
  const ides = r.agents.filter((x) => x.group === 'ide' && x.installed);
  if (ides.length) console.log(`\n Editors: ${ides.map((a) => a.label).join(', ')}`);
  console.log('\nOpen models');
  for (const m of r.openModels) console.log(` ${mark(m.ready)} ${m.label.padEnd(20)} ${m.ready ? `ready via ${m.viaLabel}` : m.hasKey ? `${m.keyName} set, but ${m.viaLabel} is not installed` : `no key  →  ${m.install}`}`);
  for (const s of r.localServers) console.log(` ${mark(s.running)} ${s.label.padEnd(20)} ${s.running ? `running, ${s.models.length} models${s.models.length ? `: ${s.models.slice(0, 5).join(', ')}` : ''}` : s.installed ? 'installed, not running' : `not installed  →  ${s.install}`}`);
  console.log();
  process.exit(0);
}

if (cmd === 'agents') {
  // What the Board shows, from the terminal: handy when another agent is asked "where is the agent that was doing X?".
  const { DATA_DIR } = await import('../server/config.js');
  let data = { sessions: {}, projects: [] };
  try { data = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'ledger.json'), 'utf8')); } catch { /* nothing recorded yet */ }
  const port = Number(process.env.PORT || 3000);
  const base = process.env.PUBLIC_URL || `http://localhost:${port}`;
  const up = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok, () => false);
  const home = os.homedir();
  const rows = Object.values(data.sessions || {}).map((r) => {
    // "live" in the file only means something while Delta is running; otherwise it was lost when Delta stopped
    const state = r.phase === 'live' ? (up ? 'running' : 'stopped (Delta was not running)') : r.phase === 'closed' ? 'closed' : r.phase === 'ended' ? 'quit' : 'stopped (Delta restarted)';
    return { id: r.id, agent: r.title, kind: r.kind, folder: r.cwd, task: r.task || '', state, running: r.phase === 'live' && up, lastActiveAt: r.lastActiveAt || 0, createdAt: r.createdAt || 0, link: `${base}/#agent=${r.id}` };
  }).sort((a, b) => a.createdAt - b.createdAt);
  if (flag('--json')) { console.log(JSON.stringify({ dashboardRunning: up, sessions: rows }, null, 2)); process.exit(0); }
  const ago = (t) => { const s = Math.max(0, (Date.now() - t) / 1000); return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 172_800 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86_400)}d ago`; };
  if (!rows.length) { console.log('\nNo agent sessions recorded yet. Start one from the Delta board.\n'); process.exit(0); }
  console.log(`\nAgent sessions (Delta is ${up ? 'running' : 'not running'})\n`);
  for (const folder of [...new Set([...(data.projects || []), ...rows.map((r) => r.folder)])]) {
    const mine = rows.filter((r) => r.folder === folder);
    if (!mine.length) continue;
    console.log(` ${folder.startsWith(home) ? `~${folder.slice(home.length)}` : folder}`);
    for (const r of mine) console.log(`   ${r.running ? '●' : '○'} ${r.agent.padEnd(12)} ${r.state.padEnd(30)} ${ago(r.lastActiveAt).padEnd(9)} ${r.task.slice(0, 60)}\n       ${r.link}`);
  }
  console.log(`\nOpen a link in your browser: a stopped agent is reopened and picks its conversation back up.\n`);
  process.exit(0);
}

if (cmd === 'doctor') {
  let bad = 0;
  const line = (ok, text, fix) => { if (!ok) bad++; console.log(` ${ok ? '✓' : '✗'} ${text}${!ok && fix ? `\n    → ${fix}` : ''}`); };
  console.log(`\nDelta ${pkg.version} doctor\n`);
  line(nodeOk, `Node.js ${process.versions.node}`, 'Install Node.js 20.12 or newer');
  const { HOME_DIR, DATA_DIR } = await import('../server/config.js');
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.accessSync(DATA_DIR, fs.constants.W_OK); line(true, `Data folder is writable (${DATA_DIR})`); } catch { line(false, `Data folder is not writable (${DATA_DIR})`, `Set DELTA_HOME to a folder you own (current: ${HOME_DIR})`); }
  try { await import('node-pty'); line(true, 'Terminals (node-pty) load'); } catch (e) { line(false, `Terminals can't load: ${String(e.message).split('\n')[0]}`, 'Install build tools (macOS: xcode-select --install; Linux: build-essential, python3; Windows: Visual Studio Build Tools) and run: npm rebuild node-pty'); }
  const port = Number(process.env.PORT || 3000);
  line(await portFree(port, process.env.HOST || '127.0.0.1'), `Port ${port} is free`, `Something else uses port ${port}. Set PORT in .env`);
  const { scanSystem } = await import('../server/discovery.js');
  const r = await scanSystem();
  const n = r.agents.filter((a) => a.group === 'cli' && a.installed).length;
  console.log(` ${n ? '✓' : '·'} ${n} coding agent${n === 1 ? '' : 's'} found${n ? '' : ' (install Claude Code, Codex, Gemini CLI or Cursor Agent; the Demo flow works without any)'}`);
  console.log(bad ? `\n${bad} problem${bad === 1 ? '' : 's'} to fix.\n` : '\nAll good.\n');
  process.exit(bad ? 1 : 0);
}

if (cmd === 'set-password') {
  const { setPassword, setupRequired, validUsername } = await import('../server/auth.js');
  // No account yet: create it here, with a username the owner chooses (never a silent "admin").
  let user;
  if (setupRequired() && !process.env.DASHBOARD_USER) {
    user = (await ask('Username: ')).trim();
    if (!validUsername(user)) { console.error('Usernames are 1–40 letters, numbers, dots, dashes, underscores or @.'); process.exit(1); }
  }
  const a = await ask('New password (8+ characters): ', true);
  if (a.length < 8) { console.error('Too short.'); process.exit(1); }
  if (a !== await ask('Again: ', true)) { console.error("They don't match."); process.exit(1); }
  setPassword(a, user);
  console.log(`${user ? `Account "${user}" created` : 'Password changed'}. Restart Delta if it is running (existing sign-ins stay valid until they expire).`);
  process.exit(0);
}

if (cmd === 'stop') {
  const { DATA_DIR } = await import('../server/config.js');
  const file = path.join(DATA_DIR, 'delta.pid');
  let info = null;
  try { info = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none */ }
  const h = info ? await deltaAt(info.port, info.host) : null;
  // Only stop the process the pid file names if Delta still answers as that process: a stale file must never kill
  // an unrelated program that happens to have been given the same pid later.
  if (!info || !alive(info.pid) || !h || (h.pid && h.pid !== info.pid)) {
    if (info) fs.rmSync(file, { force: true });
    if (await deltaAt(PORT)) { console.error(`A Delta is running on port ${PORT}, but not one this copy started. Stop it where it was started (Ctrl+C in its terminal).`); process.exit(1); }
    console.log('Delta is not running.');
    process.exit(0);
  }
  if (process.platform === 'win32') {
    // No signals on Windows: end Delta and the terminals it started (taskkill /T), as the server does for agents.
    await new Promise((res) => execFile('taskkill', ['/pid', String(info.pid), '/T', '/F'], { windowsHide: true }, () => res()));
  } else {
    process.kill(info.pid, 'SIGTERM'); // the server closes its terminals and exits by itself
  }
  for (let i = 0; i < 50 && alive(info.pid); i++) await sleep(200);
  if (alive(info.pid) && process.platform !== 'win32') { try { process.kill(info.pid, 'SIGKILL'); } catch { /* gone */ } await sleep(200); }
  if (alive(info.pid)) { console.error(`Delta (pid ${info.pid}) did not stop.`); process.exit(1); }
  fs.rmSync(file, { force: true });
  console.log('Delta stopped.');
  process.exit(0);
}

if (cmd === 'launch') {
  // What the Delta icon runs: start the server in the background with its output in a log file, wait until it answers,
  // open the browser, and exit. Opening the icon again while Delta runs just opens the browser.
  if (await deltaAt(PORT)) {
    console.log(`Delta is already running: ${URL_HOME}`);
    if (wantOpen) await openBrowser(URL_HOME);
    process.exit(0);
  }
  if (!(await portFree(PORT, HOST))) { console.error(`Port ${PORT} is used by another program. Choose another port: put PORT=3100 in ~/.delta/.env`); process.exit(1); }
  const { HOME_DIR } = await import('../server/config.js');
  const logDir = path.join(HOME_DIR, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const log = path.join(logDir, 'delta.log');
  try { if (fs.statSync(log).size > 5 * 1024 * 1024) fs.renameSync(log, `${log}.old`); } catch { /* no log yet */ }
  const fd = fs.openSync(log, 'a');
  fs.writeSync(fd, `\n--- ${new Date().toISOString()} starting Delta ${pkg.version} (node ${process.versions.node})\n`);
  // macOS/Linux: its own session, so closing the terminal (or the app script ending) does not stop it.
  // Windows: not "detached" (that would give it no console at all, and every program it starts without windowsHide,
  // like git, would flash a console window). It shares this launcher's console instead, which is why the Delta icon
  // (launch.ps1) starts the launcher with Start-Process -WindowStyle Hidden: a console of its own that nobody sees.
  // A Windows child outlives its parent anyway.
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--no-open'], {
    cwd: os.homedir(), env: process.env, stdio: ['ignore', fd, fd], detached: process.platform !== 'win32', windowsHide: true,
  });
  let exited = null;
  child.once('exit', (code) => { exited = code ?? 1; });
  child.unref();
  fs.closeSync(fd);
  for (let i = 0; i < 120 && exited === null; i++) { // up to 60 s: the first start on Windows can be slow (antivirus scans)
    if (await deltaAt(PORT)) {
      console.log(`Delta is running: ${URL_HOME}\nLog: ${log}\nStop it with: delta stop`);
      if (wantOpen) await openBrowser(URL_HOME);
      process.exit(0);
    }
    await sleep(500);
  }
  let tail = '';
  try { tail = fs.readFileSync(log, 'utf8').split('\n').slice(-15).join('\n'); } catch { /* unreadable */ }
  console.error(`Delta did not start${exited !== null ? ` (it exited with code ${exited})` : ' within 60 seconds'}. Log: ${log}\n${tail}`);
  process.exit(1);
}

if (cmd !== 'start') { console.error(`Unknown command "${cmd}". Try: delta --help`); process.exit(1); }

if (!(await portFree(PORT, HOST))) {
  // Opening Delta twice (a second double-click on the icon) is not an error: show the one that runs.
  if (await deltaAt(PORT)) {
    console.log(`Delta is already running: ${URL_HOME}`);
    if (wantOpen) await openBrowser(URL_HOME);
    process.exit(0);
  }
  console.error(`Port ${PORT} is used by another program.\nChoose another port: PORT=3100 delta   (or put PORT=3100 in ~/.delta/.env)`);
  process.exit(1);
}
const { DATA_DIR } = await import('../server/config.js');
await import('../server/index.js');
// A pid file, so `delta stop` can find this server. Removed on the way out (Ctrl+C, SIGTERM, delta stop on macOS/Linux).
const pidFile = path.join(DATA_DIR, 'delta.pid');
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, port: PORT, host: HOST, startedAt: Date.now() }));
  process.on('exit', () => {
    try { if (JSON.parse(fs.readFileSync(pidFile, 'utf8')).pid === process.pid) fs.rmSync(pidFile, { force: true }); } catch { /* already gone */ }
  });
} catch { /* read-only data folder: doctor reports it; stop just won't find this one */ }
if (wantOpen) setTimeout(() => openBrowser(URL_HOME), 700);
