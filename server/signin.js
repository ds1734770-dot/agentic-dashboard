// In-panel sign-in for the Usage panel. Runs the provider's own CLI login (the same one you would type in a terminal)
// and relays the link and one-time code to the browser. The CLI stores the new login itself; we never see a password
// and never touch the credential files.
//
// WARNING: both CLIs clear the existing login the moment a sign-in starts (Codex deletes ~/.codex/auth.json), so only
// start one when the user clicked "Sign in".
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { findBinary, launchSpec } from './platform.js';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const MAX_MS = 15 * 60_000;      // device codes expire after 15 minutes
const KEEP_RESULT_MS = 60_000;   // how long "done" / "failed" stays readable

export const SIGNIN = {
  claude: { cmd: 'claude', args: ['auth', 'login', '--claudeai'], hosts: ['claude.ai', 'claude.com', 'anthropic.com'], label: 'Claude' },
  chatgpt: { cmd: 'codex', args: ['login', '--device-auth'], hosts: ['openai.com', 'chatgpt.com'], label: 'ChatGPT' },
};

const hostOk = (url, hosts) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch { return false; }
};

/** Pulls { url, code } out of whatever the CLI printed so far. Exported for tests. */
export function parseSigninOutput(text, hosts) {
  const clean = String(text).replace(ANSI, '');
  const url = (clean.match(/https:\/\/[^\s)>"']+/g) || []).find((u) => hostOk(u, hosts)) || null;
  // Codex prints e.g. "3A27-Z2L8G" on the line after "Enter this one-time code".
  const code = clean.match(/one-time code[^\n]*\n\s*([A-Z0-9]{4,}-[A-Z0-9]{4,})/i)?.[1] || null;
  return { url, code };
}

export function createSignin({ spawnImpl = spawn, onDone = () => {}, now = Date.now } = {}) {
  const sessions = new Map(); // provider -> { phase, url, code, message, child, startedAt, endedAt }

  const view = (s) => (s ? { phase: s.phase, url: s.url, code: s.code, message: s.message } : { phase: 'idle' });

  function settle(provider, s, phase, message = '') {
    if (s.phase === 'done' || s.phase === 'failed' || s.phase === 'idle') return;
    s.phase = phase; s.message = message; s.endedAt = now();
    clearTimeout(s.timer);
    if (phase === 'done') onDone(provider);
  }

  function status(provider) {
    const s = sessions.get(provider);
    if (s && s.endedAt && now() - s.endedAt > KEEP_RESULT_MS) { sessions.delete(provider); return view(null); }
    return view(s);
  }

  function start(provider) {
    const spec = SIGNIN[provider];
    if (!spec) return null;
    const existing = sessions.get(provider);
    if (existing && (existing.phase === 'starting' || existing.phase === 'code')) return view(existing);

    const s = { phase: 'starting', url: null, code: null, message: '', child: null, startedAt: now(), endedAt: 0, out: '', timer: 0 };
    sessions.set(provider, s);
    // The CLIs usually live in ~/.local/bin, which a server started from a launcher may not have on its PATH.
    const PATH = [process.env.PATH, path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter);
    let child;
    try {
      const opts = { env: { ...process.env, PATH, NO_COLOR: '1', FORCE_COLOR: '0' }, stdio: ['pipe', 'pipe', 'pipe'] };
      if (process.platform === 'win32') {
        // Windows: spawn() does not try claude.cmd for a bare `claude`, and a .cmd needs launchSpec (see platform.js).
        const l = launchSpec(findBinary(spec.cmd) || spec.cmd, spec.args);
        child = spawnImpl(l.file, l.args, { ...opts, ...l.options });
      } else child = spawnImpl(spec.cmd, spec.args, opts);
    } catch (err) {
      settle(provider, s, 'failed', `Could not start ${spec.cmd}: ${err.message}`);
      return view(s);
    }
    s.child = child;
    s.timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } settle(provider, s, 'failed', 'The sign-in took too long. Try again.'); }, MAX_MS);
    const feed = (chunk) => {
      s.out = (s.out + chunk).slice(-20_000);
      const found = parseSigninOutput(s.out, spec.hosts);
      if (found.url && s.phase === 'starting') s.phase = 'code';
      if (found.url) s.url = found.url;
      if (found.code) s.code = found.code;
    };
    child.stdout?.on('data', (c) => feed(c.toString()));
    child.stderr?.on('data', (c) => feed(c.toString()));
    child.on('error', (err) => settle(provider, s, 'failed', err.code === 'ENOENT' ? `${spec.cmd} is not installed on this computer.` : err.message));
    child.on('close', (exit) => {
      if (exit === 0) settle(provider, s, 'done');
      else settle(provider, s, 'failed', 'The sign-in did not finish. Try again.');
    });
    return view(s);
  }

  function cancel(provider) {
    const s = sessions.get(provider);
    if (!s || s.endedAt) return view(s);
    s.phase = 'idle'; s.endedAt = now(); clearTimeout(s.timer);
    try { s.child?.kill(); } catch { /* already gone */ }
    sessions.delete(provider);
    return view(null);
  }

  return { start, status, cancel };
}
