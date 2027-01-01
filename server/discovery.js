// Agent discovery: finds every AI agent and open-model setup on the computer Delta is installed on.
// Runs automatically on first start (and on every start), and on demand from the dashboard ("Scan again").
//
// Safety rules, because this runs on a stranger's computer:
//   - read-only: looks for files, folders, commands and environment variable NAMES; never reads a secret's value
//     into the result, never runs a login/auth command, never writes to another tool's config;
//   - the only programs executed are `<tool> --version`, with a short timeout and the dashboard's own secrets removed;
//   - local model servers are only asked on 127.0.0.1.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findBinary } from './agents/cli.js';
import { execProgram, refreshPath } from './platform.js';
import { CATALOG, LOCAL_SERVERS, OPEN_MODELS } from './agents/catalog.js';
import { installHint } from './installer.js';

const SECRET_ENV = /(PASSWORD|SECRET|TOKEN|API_KEY|HOOK)/i;
const exists = (p) => fs.access(p).then(() => true, () => false);

/** An environment safe to hand to `--version`: no keys, no dashboard secrets. */
function cleanEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!SECRET_ENV.test(k)) out[k] = v;
  return out;
}

function versionOf(bin, env) {
  return new Promise((resolve) => {
    execProgram(bin, ['--version'], { timeout: 4000, env: cleanEnv(env), windowsHide: true }, (err, stdout) => {
      if (err) return resolve('');
      const m = String(stdout).match(/\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/);
      resolve(m ? m[0] : '');
    });
  });
}

/** The desktop app, if it is here. macOS: *.app bundles. Windows: the per-user (or all-users) program folder of that name. */
async function findApp(names = [], winNames = []) {
  let dirs = [];
  if (process.platform === 'darwin') dirs = ['/Applications', path.join(os.homedir(), 'Applications')];
  else if (process.platform === 'win32') {
    dirs = [path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs'), process.env.ProgramFiles].filter(Boolean);
    names = winNames;
  }
  if (!names.length) return null;
  for (const d of dirs) for (const n of names) if (await exists(path.join(d, n))) return path.join(d, n);
  return null;
}

async function anyDir(rels = []) {
  for (const r of rels) if (await exists(path.join(os.homedir(), r))) return true;
  return false;
}

async function askLocal(server) {
  try {
    const res = await fetch(server.url, { signal: AbortSignal.timeout(1200) });
    if (!res.ok) return { running: false, models: [] };
    return { running: true, models: server.parse(await res.json()).slice(0, 60) };
  } catch {
    return { running: false, models: [] };
  }
}

/** Scan this computer. Returns plain JSON that is safe to send to the browser. */
export async function scanSystem(env = process.env) {
  const t0 = Date.now();
  await refreshPath(); // Windows: see tools installed after Delta started

  const agents = await Promise.all(CATALOG.map(async (def) => {
    let bin = null;
    for (const name of def.bins || []) { bin = findBinary(name, def.binEnv && name === def.bins[0] ? env[def.binEnv] : undefined); if (bin) break; }
    const app = await findApp(def.apps, def.winApps);
    const configured = await anyDir(def.dirs);
    const keyNames = (def.envKeys || []).filter((k) => env[k]);
    // A coding agent counts only when its command is here: the desktop app alone can't be run from Delta.
    const installed = Boolean(bin || (def.group !== 'cli' && app));
    return {
      id: def.id, label: def.label, vendor: def.vendor, group: def.group, site: def.site, install: installHint(def),
      installed, path: bin || app || '', via: bin ? 'command' : app ? 'app' : '', appOnly: Boolean(app && !bin && def.group === 'cli'), command: def.bins?.[0] || '',
      version: bin ? await versionOf(bin, env) : '',
      usedBefore: configured, // a config folder exists: the user has run it at least once
      keyNames, // names only
      terminal: Boolean(bin && def.terminal), terminalKind: def.terminal?.kindId || '',
      headless: Boolean(bin && def.headless),
    };
  }));

  const have = Object.fromEntries(agents.map((a) => [a.id, a]));
  const openModels = OPEN_MODELS.map((m) => {
    const keyName = m.envKeys.find((k) => env[k]) || '';
    const viaOk = Boolean(have[m.via]?.installed && have[m.via]?.terminal);
    return {
      id: m.id, label: m.label, vendor: m.vendor, site: m.site, install: m.install, via: m.via,
      viaLabel: have[m.via]?.label || m.via, keyName, hasKey: Boolean(keyName),
      // ready = a key is present AND the agent CLI that speaks to it is installed
      ready: Boolean(keyName) && viaOk && m.via === 'claude-code',
    };
  });

  const localServers = await Promise.all(LOCAL_SERVERS.map(async (s) => {
    let bin = null;
    for (const n of s.bins) { bin = findBinary(n); if (bin) break; }
    const app = await findApp(s.apps);
    const live = await askLocal(s);
    return { id: s.id, label: s.label, site: s.site, install: installHint(s), installed: Boolean(bin || app || live.running), running: live.running, models: live.models };
  }));
  // Open models that are already running locally (GLM, Qwen, DeepSeek, Llama, gpt-oss ...) are worth surfacing by name.
  const localOpen = localServers.flatMap((s) => s.models.map((m) => ({ server: s.label, model: m })));

  return {
    scannedAt: new Date().toISOString(), tookMs: Date.now() - t0, platform: process.platform,
    agents, openModels, localServers, localOpen,
    summary: {
      installed: agents.filter((a) => a.installed).length,
      ready: agents.filter((a) => a.terminal).length,
      openModelsReady: openModels.filter((m) => m.ready).length + localOpen.length,
    },
  };
}

/** For a ready open-model entry, the environment to start its agent CLI with. The key is read here, on the server only. */
export function openModelLaunch(id, env = process.env) {
  const def = OPEN_MODELS.find((m) => m.id === id);
  if (!def) return null;
  const keyName = def.envKeys.find((k) => env[k]);
  if (!keyName || !def.launchEnv) return null;
  return { via: def.via, env: def.launchEnv(env[keyName], env) };
}

// ---- cache: the last scan is kept in memory and on disk so the dashboard can show it instantly.
let cached = null;
let scanning = null;

export async function loadScan(file) {
  if (cached) return cached;
  try { cached = JSON.parse(await fs.readFile(file, 'utf8')); } catch { /* none yet */ }
  return cached;
}

export function rescan(file, env = process.env) {
  if (scanning) return scanning;
  scanning = scanSystem(env)
    .then(async (result) => {
      cached = result;
      await fs.mkdir(path.dirname(file), { recursive: true }).catch(() => {});
      await fs.writeFile(file, JSON.stringify(result, null, 2)).catch(() => {});
      return result;
    })
    .finally(() => { scanning = null; });
  return scanning;
}
