// "A new version is ready": for copies put on a computer by scripts/install.ps1 / install.sh.
//
//   - Which version is this? GitHub writes the commit into server/build-info.txt when it makes the download (export-subst
//     in .gitattributes), so every push to main counts as a new version; nobody has to remember to bump a number.
//   - Is there a newer one? GitHub is asked which commits main has on top of that one (at most every few hours).
//     Only the repository name and the two commit ids are sent. DELTA_UPDATE_CHECK=off turns it off.
//   - Updating runs the same installer again, in "update" mode: it keeps your shortcuts, data and sign-in.
// A git checkout (no .delta-app marker) is a developer's copy: never checked, never touched.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOME_DIR, ROOT } from './config.js';
import { requireAuth } from './auth.js';

const REPO = 'ds1734770-dot/agentic-dashboard';
const BRANCH = 'main';
const API = `https://api.github.com/repos/${REPO}`;
const RAW = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/scripts`;
const CHECK_EVERY_MS = 3 * 3600_000;
const RESULT_FILE = path.join(HOME_DIR, 'logs', 'update-result.txt');

export function readBuild(root = ROOT) {
  let text = '';
  try { text = fs.readFileSync(path.join(root, 'server', 'build-info.txt'), 'utf8'); } catch { /* an older copy */ }
  const m = text.match(/^([0-9a-f]{40}) (\S+)/);
  return m ? { commit: m[1], date: m[2] } : null;
}
export const isInstalled = (root = ROOT) => fs.existsSync(path.join(root, '.delta-app'));

export function createUpdateChecker({ root = ROOT, fetchImpl = fetch, now = Date.now, env = process.env } = {}) {
  let last = { at: 0, result: null };
  let inflight = null;

  async function look() {
    const build = readBuild(root);
    const none = { available: false, current: build?.commit.slice(0, 7) || '', notes: [] };
    if (!build || !isInstalled(root) || env.DELTA_UPDATE_CHECK === 'off') return none;
    const ask = (url) => fetchImpl(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'delta-dashboard' }, signal: AbortSignal.timeout(10_000) });
    const res = await ask(`${API}/compare/${build.commit}...${BRANCH}`);
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const data = await res.json();
    if (!data.ahead_by) return none;
    const notes = (data.commits || []).map((c) => String(c.commit?.message || '').split('\n')[0].slice(0, 120))
      .filter((m) => m && !m.startsWith('Merge ')).reverse().slice(0, 8);
    return { available: true, current: build.commit.slice(0, 7), latest: String(data.commits?.at(-1)?.sha || '').slice(0, 7), count: data.ahead_by, notes };
  }

  return function check() {
    if (last.result && now() - last.at < CHECK_EVERY_MS) return Promise.resolve(last.result);
    inflight ||= look()
      // Offline or rate-limited: say nothing and try again at the next interval.
      .catch(() => last.result || { available: false, current: '', notes: [] })
      .then((result) => { last = { at: now(), result }; return result; })
      .finally(() => { inflight = null; });
    return inflight;
  };
}

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`; // a PowerShell single-quoted string

/** How to run the installer so that it outlives this server (which it stops). Pure, so both systems can be tested. */
export function updaterCommand({ script, log, platform = process.platform, root = ROOT, env = process.env }) {
  const win = platform === 'win32';
  const childEnv = {
    ...env, DELTA_UPDATE: '1', DELTA_YES: '1',
    DELTA_INSTALL_DIR: win ? path.win32.dirname(root) : root, // Windows keeps the app in <install dir>\app
    DELTA_UPDATE_RESULT: RESULT_FILE,
  };
  if (!win) return { file: 'bash', args: ['-c', 'exec bash "$0" >>"$1" 2>&1', script, log], env: childEnv };
  // `delta stop` ends Delta's whole process tree (taskkill /T), so the installer must not be part of it: a short-lived
  // PowerShell starts it and leaves, which cuts the parent chain.
  const ps = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const inner = `& ${psQuote(script)} *>> ${psQuote(log)}`;
  const encoded = Buffer.from(inner, 'utf16le').toString('base64');
  const outer = `Start-Process -WindowStyle Hidden -WorkingDirectory ${psQuote(env.USERPROFILE || os.homedir())} -FilePath ${psQuote(ps)} -ArgumentList '-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}'`;
  return { file: ps, args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(outer, 'utf16le').toString('base64')], env: childEnv };
}

let startedAt = 0;
async function startUpdate({ fetchImpl = fetch } = {}) {
  const win = process.platform === 'win32';
  const name = win ? 'install.ps1' : 'install.sh';
  let text;
  if (process.env.DELTA_UPDATE_SCRIPT) text = fs.readFileSync(process.env.DELTA_UPDATE_SCRIPT, 'utf8'); // tests
  else {
    const res = await fetchImpl(`${RAW}/${name}`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Could not download the update (GitHub answered ${res.status}).`);
    text = await res.text();
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-update-'));
  const script = path.join(dir, name);
  fs.writeFileSync(script, text);
  fs.mkdirSync(path.dirname(RESULT_FILE), { recursive: true });
  fs.rmSync(RESULT_FILE, { force: true });
  const log = path.join(HOME_DIR, 'logs', 'update.log');
  const c = updaterCommand({ script, log });
  const child = spawn(c.file, c.args, { env: c.env, cwd: os.homedir(), stdio: 'ignore', detached: !win, windowsHide: true });
  child.on('error', (e) => fs.writeFileSync(RESULT_FILE, `error: ${e.message}`));
  child.unref();
  startedAt = Date.now();
}

/** '' while unknown, 'ok', or 'error: ...' (written by the installer). */
const updateResult = () => { try { return fs.readFileSync(RESULT_FILE, 'utf8').replace(/^\uFEFF/, '').trim(); } catch { return ''; } };

export function registerUpdate(app) {
  const check = createUpdateChecker();
  // Only someone sitting at this computer may update it (a phone coming through Tailscale sees the notice only).
  const atThisComputer = (req) => ['localhost', '127.0.0.1', '[::1]'].includes(String(req.headers.host || '').replace(/:\d+$/, ''))
    && !req.headers['x-forwarded-for'] && !req.headers['tailscale-user-login'];

  app.get('/api/update', requireAuth, async (req, res) => {
    res.set('cache-control', 'no-store').json({ ...(await check()), canApply: atThisComputer(req), result: updateResult(), pid: process.pid });
  });
  app.post('/api/update', requireAuth, async (req, res) => {
    if (!isInstalled()) return res.status(409).json({ error: 'This copy was not installed with the install line, so update it the way you got it (git pull).' });
    if (!atThisComputer(req)) return res.status(403).json({ error: 'Update from the computer that runs Delta.' });
    if (Date.now() - startedAt < 5 * 60_000 && !updateResult()) return res.json({ started: true }); // already running
    try { await startUpdate(); res.json({ started: true, pid: process.pid }); } catch (err) { res.status(502).json({ error: err.message }); }
  });
}
