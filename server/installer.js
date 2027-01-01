// One-click install of coding agents from the Agents panel.
//
// Safety: the browser only sends an agent id. The command is taken from Delta's own catalog (server/agents/catalog.js)
// and must also match a strict allowlist below, so nothing the browser or a web page sends can ever become a shell command.
// It runs as the current user (no sudo), in a login shell so npm / brew / uv are found, with the dashboard's secrets removed.
// On Windows only `npm i -g` and a vendor's PowerShell installer (`installWin`) can run; curl | bash and brew are macOS/Linux.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { CATALOG, LOCAL_SERVERS } from './agents/catalog.js';
import { findBinary, killTree, spawnProgram } from './platform.js';

const SAFE = [
  /^npm i -g [@\w./-]+$/,
  /^brew install [\w./-]+$/,
  /^uv tool install [\w.-]+$/,
  /^curl (?:-[a-zA-Z]+ )?https:\/\/[\w./-]+(?: -[a-zA-Z]+)? \| (?:ba)?sh$/,
  /^python3? -m pip install aider-install && aider-install$/,
];
const WIN_INSTALLER = /^irm https:\/\/[\w./-]+\.ps1 \| iex$/;
const SECRET_ENV = /(PASSWORD|SECRET|TOKEN|API_KEY|HOOK)/i;

/** The command that installs this agent on this kind of computer, or '' when it can't be done automatically (a download, a key...). */
export function installCommandFor(def, platform = process.platform) {
  if (platform === 'win32' && def?.installWin) return WIN_INSTALLER.test(def.installWin) ? def.installWin : '';
  const cmd = String(def?.install || '').trim();
  return SAFE.some((re) => re.test(cmd)) ? cmd : '';
}

const NPM_GLOBAL = /^npm i -g /;
/** Can this computer run the install command itself? Windows: only `npm i -g ...`. */
export function canInstallHere(def, platform = process.platform) {
  const cmd = installCommandFor(def, platform);
  return Boolean(cmd) && (platform !== 'win32' || NPM_GLOBAL.test(cmd) || WIN_INSTALLER.test(cmd));
}
/** The install line to show a person. Windows never gets a brew / curl | bash line it can't run. */
export function installHint(def, platform = process.platform) {
  if (platform !== 'win32') return def.install;
  if (def.installWin) return def.installWin;
  return /^(brew|curl) /.test(def.install) ? `Download from ${def.site}` : def.install;
}

const defs = () => [...CATALOG.filter((d) => d.group === 'cli'), ...LOCAL_SERVERS];
const findDef = (id) => defs().find((d) => d.id === id);

/** Mark each not-yet-installed agent in a scan result with whether Delta can install it itself. */
export function withInstallInfo(scan) {
  if (!scan) return scan;
  const mark = (item) => ({ ...item, canInstall: !item.installed && canInstallHere(findDef(item.id)), job: jobs.get(item.id) ? publicJob(jobs.get(item.id)) : null });
  return { ...scan, agents: scan.agents.map(mark), localServers: scan.localServers.map(mark) };
}

const jobs = new Map(); // id -> { state: 'running' | 'failed' | 'done', log, message }
const publicJob = (j) => ({ state: j.state, message: j.message || '', tail: j.log.trim().split('\n').slice(-1)[0]?.slice(0, 200) || '' });
export const installJobs = () => Object.fromEntries([...jobs].map(([id, j]) => [id, publicJob(j)]));

/** Start installing `id`. `onDone` runs after a successful install (used to rescan). Returns the job's public state. */
export function startInstall(id, { env = process.env, onDone = async () => true } = {}) {
  const def = findDef(id);
  const cmd = installCommandFor(def);
  const ps = process.platform === 'win32' && WIN_INSTALLER.test(cmd);
  if (!def) throw Object.assign(new Error('Unknown agent.'), { status: 404 });
  if (!cmd) throw Object.assign(new Error(`${def.label} can't be installed automatically. Use the Download link instead.`), { status: 400 });
  if (jobs.get(id)?.state === 'running') return publicJob(jobs.get(id));
  const win = process.platform === 'win32';
  if (win && !canInstallHere(def, 'win32')) throw Object.assign(new Error(`${def.label} can't be installed from Delta on Windows (its installer is a macOS/Linux command). Install it from ${def.site || 'its website'}, then scan again.`), { status: 400 });
  const npm = win && !ps ? findBinary('npm') : null;
  if (win && !ps && !npm) throw Object.assign(new Error(`npm is not installed on this computer, so ${def.label} can't be installed yet. Install Node.js (it includes npm) first.`), { status: 400 });

  const tool = cmd.split(' ')[0];
  const script = `command -v ${tool} >/dev/null 2>&1 || { echo "${tool} is not installed on this computer, so ${def.label} can't be installed yet. Install ${tool} first."; exit 127; }\n${cmd}`;
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_ENV.test(k)));
  const job = { state: 'running', log: `$ ${cmd}\n`, message: '' };
  jobs.set(id, job);
  const childEnv = { ...clean, NONINTERACTIVE: '1', CI: '1', HOMEBREW_NO_AUTO_UPDATE: '1' };
  // Windows: the vendor's PowerShell installer, or npm.cmd with the allowlisted words (no shell metacharacters can get
  // through the patterns above).
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = ps
    ? spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    : win
    ? spawnProgram(npm, cmd.split(' ').slice(1), { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn('/bin/bash', ['-lc', script], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  const add = (b) => { job.log = (job.log + b).slice(-6000); };
  child.stdout.on('data', add);
  child.stderr.on('data', add);
  const timer = setTimeout(() => { job.message = 'Timed out after 10 minutes.'; killTree(child, 'SIGTERM'); }, 10 * 60_000);
  const fail = (message) => { job.state = 'failed'; job.message = message; };
  child.on('error', (err) => { clearTimeout(timer); fail(err.message); });
  child.on('close', async (code) => {
    clearTimeout(timer);
    if (job.message) return fail(job.message);
    if (code !== 0) {
      const lines = job.log.trim().split('\n').filter(Boolean);
      return fail(lines.slice(-1)[0] || `The install command stopped with code ${code}.`);
    }
    try {
      const found = await onDone(); // rescan: did the program really show up?
      if (found) job.state = 'done';
      else fail(`The install finished, but Delta can't find ${def.label} yet. Open a new terminal window and try again.`);
    } catch (err) { fail(err.message); }
  });
  return publicJob(job);
}
