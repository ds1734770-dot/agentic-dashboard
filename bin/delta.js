#!/usr/bin/env node
// The `delta` command: start the dashboard, scan for agents, check the install, or set the password.
//   delta               start the dashboard and open it in the browser
//   delta --no-open     start without opening the browser
//   delta scan          list every AI agent and open-model setup found on this computer
//   delta doctor        check that this install will work (Node version, terminals, data folder, port)
//   delta set-password  choose a new dashboard password
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const cmd = process.argv[2] && !process.argv[2].startsWith('-') ? process.argv[2] : 'start';
const flag = (f) => process.argv.includes(f);

if (flag('--version') || flag('-v')) { console.log(pkg.version); process.exit(0); }
if (flag('--help') || flag('-h') || cmd === 'help') {
  console.log(`Delta ${pkg.version}\n\n  delta               start the dashboard (opens your browser)\n  delta --no-open     start without opening the browser\n  delta scan          list the AI agents and open models found on this computer\n  delta doctor        check this install\n  delta set-password  choose a new dashboard password\n  delta --version\n\nSettings go in a .env file in the folder you run it from, or in ~/.delta/.env. See .env.example.`);
  process.exit(0);
}

const major = Number(process.versions.node.split('.')[0]);
if (major < 20) { console.error(`Delta needs Node.js 20 or newer (you have ${process.versions.node}). Get it at https://nodejs.org`); process.exit(1); }

// Settings files: ./.env first, then ~/.delta/.env (variables already in the environment always win).
for (const f of [path.join(process.cwd(), '.env'), path.join(process.env.DELTA_HOME || path.join(os.homedir(), '.delta'), '.env')]) {
  try { if (fs.existsSync(f)) process.loadEnvFile(f); } catch { /* unreadable: ignore */ }
}

const portFree = (port, host) => new Promise((res) => {
  const s = net.createServer().once('error', () => res(false)).once('listening', () => s.close(() => res(true)));
  s.listen(port, host);
});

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

if (cmd === 'doctor') {
  let bad = 0;
  const line = (ok, text, fix) => { if (!ok) bad++; console.log(` ${ok ? '✓' : '✗'} ${text}${!ok && fix ? `\n    → ${fix}` : ''}`); };
  console.log(`\nDelta ${pkg.version} doctor\n`);
  line(major >= 20, `Node.js ${process.versions.node}`, 'Install Node.js 20 or newer');
  const { HOME_DIR, DATA_DIR } = await import('../server/config.js');
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.accessSync(DATA_DIR, fs.constants.W_OK); line(true, `Data folder is writable (${DATA_DIR})`); } catch { line(false, `Data folder is not writable (${DATA_DIR})`, `Set DELTA_HOME to a folder you own (current: ${HOME_DIR})`); }
  try { await import('node-pty'); line(true, 'Terminals (node-pty) load'); } catch (e) { line(false, `Terminals can't load: ${String(e.message).split('\n')[0]}`, 'Install build tools (macOS: xcode-select --install; Linux: build-essential, python3) and run: npm rebuild node-pty'); }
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
  const { setPassword } = await import('../server/auth.js');
  const a = await ask('New password (8+ characters): ', true);
  if (a.length < 8) { console.error('Too short.'); process.exit(1); }
  if (a !== await ask('Again: ', true)) { console.error("They don't match."); process.exit(1); }
  setPassword(a);
  console.log('Password changed. Restart Delta if it is running (existing sign-ins stay valid until they expire).');
  process.exit(0);
}

if (cmd !== 'start') { console.error(`Unknown command "${cmd}". Try: delta --help`); process.exit(1); }

const port = Number(process.env.PORT || 3000);
if (!(await portFree(port, process.env.HOST || '127.0.0.1'))) {
  console.error(`Port ${port} is already in use. Delta may already be running: open http://localhost:${port}\nOr choose another port: PORT=3100 delta`);
  process.exit(1);
}
await import('../server/index.js');
if (!flag('--no-open') && process.stdout.isTTY) {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', `http://localhost:${port}`] : [`http://localhost:${port}`];
  setTimeout(() => execFile(opener, args, () => {}), 700);
}
