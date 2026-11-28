// One-click install of coding agents from the Agents panel.
//
// Safety: the browser only sends an agent id. The command is taken from Delta's own catalog (server/agents/catalog.js)
// and must also match a strict allowlist below, so nothing the browser or a web page sends can ever become a shell command.
// It runs as the current user (no sudo), in a login shell so npm / brew / uv are found, with the dashboard's secrets removed.
import { spawn } from 'node:child_process';
import { CATALOG, LOCAL_SERVERS } from './agents/catalog.js';

const SAFE = [
  /^npm i -g [@\w./-]+$/,
  /^brew install [\w./-]+$/,
  /^uv tool install [\w.-]+$/,
  /^curl (?:-[a-zA-Z]+ )?https:\/\/[\w./-]+(?: -[a-zA-Z]+)? \| (?:ba)?sh$/,
  /^python3? -m pip install aider-install && aider-install$/,
];
const SECRET_ENV = /(PASSWORD|SECRET|TOKEN|API_KEY|HOOK)/i;

/** The shell command that installs this agent, or '' when it can't be done automatically (a download, a key...). */
export function installCommandFor(def) {
  const cmd = String(def?.install || '').trim();
  return SAFE.some((re) => re.test(cmd)) ? cmd : '';
}

const defs = () => [...CATALOG.filter((d) => d.group === 'cli'), ...LOCAL_SERVERS];
const findDef = (id) => defs().find((d) => d.id === id);

/** Mark each not-yet-installed agent in a scan result with whether Delta can install it itself. */
export function withInstallInfo(scan) {
  if (!scan) return scan;
  const mark = (item) => ({ ...item, canInstall: !item.installed && Boolean(installCommandFor(findDef(item.id))), job: jobs.get(item.id) ? publicJob(jobs.get(item.id)) : null });
  return { ...scan, agents: scan.agents.map(mark), localServers: scan.localServers.map(mark) };
}

const jobs = new Map(); // id -> { state: 'running' | 'failed' | 'done', log, message }
const publicJob = (j) => ({ state: j.state, message: j.message || '', tail: j.log.trim().split('\n').slice(-1)[0]?.slice(0, 200) || '' });
export const installJobs = () => Object.fromEntries([...jobs].map(([id, j]) => [id, publicJob(j)]));

/** Start installing `id`. `onDone` runs after a successful install (used to rescan). Returns the job's public state. */
export function startInstall(id, { env = process.env, onDone = async () => true } = {}) {
  const def = findDef(id);
  const cmd = installCommandFor(def);
  if (!def) throw Object.assign(new Error('Unknown agent.'), { status: 404 });
  if (!cmd) throw Object.assign(new Error(`${def.label} can't be installed automatically. Use the Download link instead.`), { status: 400 });
  if (jobs.get(id)?.state === 'running') return publicJob(jobs.get(id));
  if (process.platform === 'win32') throw Object.assign(new Error('One-click install is available on macOS and Linux.'), { status: 400 });

  const tool = cmd.split(' ')[0];
  const script = `command -v ${tool} >/dev/null 2>&1 || { echo "${tool} is not installed on this computer, so ${def.label} can't be installed yet. Install ${tool} first."; exit 127; }\n${cmd}`;
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_ENV.test(k)));
  const job = { state: 'running', log: `$ ${cmd}\n`, message: '' };
  jobs.set(id, job);
  const child = spawn('/bin/bash', ['-lc', script], { env: { ...clean, NONINTERACTIVE: '1', CI: '1', HOMEBREW_NO_AUTO_UPDATE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const add = (b) => { job.log = (job.log + b).slice(-6000); };
  child.stdout.on('data', add);
  child.stderr.on('data', add);
  const timer = setTimeout(() => { job.message = 'Timed out after 10 minutes.'; child.kill('SIGTERM'); }, 10 * 60_000);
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
