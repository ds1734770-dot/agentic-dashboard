// "Usage" panel backend: the session and weekly limits of every AI subscription that is signed in on this computer.
//   - Claude:  the login Claude Code keeps in the macOS Keychain (item "Claude Code-credentials"), or
//              ~/.claude/.credentials.json elsewhere. Numbers come from api.anthropic.com/api/oauth/usage.
//   - ChatGPT: the login the Codex CLI keeps in ~/.codex/auth.json. Numbers come from chatgpt.com/backend-api/wham/usage.
// A provider that is not signed in here is simply left out. One whose login has run out is listed as "expired" so the
// panel can offer a Sign in button (see signin.js). The browser only ever receives percentages and reset times: tokens,
// e-mail addresses and account ids stay on this server and are never logged or written anywhere.
//
// Caveat: both endpoints are the ones the official CLIs use, but neither is a documented public API, so the shapes can
// change. The normalizers are deliberately forgiving.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { requireAuth } from './auth.js';
import { createSignin } from './signin.js';
import { findBinary } from './platform.js';

const run = promisify(execFile);
const CLAUDE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CHATGPT_URL = 'https://chatgpt.com/backend-api/wham/usage';
const KEYCHAIN_SERVICE = 'Claude Code-credentials';

const LABELS = {
  five_hour: 'Current session',
  seven_day: 'Weekly · all models',
  seven_day_opus: 'Weekly · Opus',
  seven_day_sonnet: 'Weekly · Sonnet',
  seven_day_oauth_apps: 'Weekly · other apps',
};
const SHORT = { five_hour: '5-hour window', seven_day: 'resets weekly' };
const ORDER = ['five_hour', 'seven_day', 'seven_day_sonnet', 'seven_day_opus'];

export class UsageError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* ------------------------------------------------------------------ Claude */

/** The Claude Code login on this computer: { accessToken, expiresAt, subscriptionType, rateLimitTier }. */
export async function readClaudeLogin() {
  let raw = '';
  if (process.platform === 'darwin') {
    try {
      raw = (await run('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'], { timeout: 15_000 })).stdout.trim();
    } catch { /* not in the keychain (or access was declined): fall through to the file */ }
  }
  if (!raw) {
    raw = await fs.readFile(path.join(os.homedir(), '.claude', '.credentials.json'), 'utf8').catch(() => '');
  }
  if (!raw) throw new UsageError('no-login', 'No Claude login on this computer.');
  let login;
  try { login = JSON.parse(raw).claudeAiOauth; } catch { /* handled below */ }
  if (!login?.accessToken) throw new UsageError('no-login', 'Claude Code is signed in with an API key, not a Claude subscription.');
  return login;
}

const prettyKey = (k) => k.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const clampPct = (n) => Math.max(0, Math.min(100, Math.round(n * 10) / 10));

/** Turns Anthropic's answer into { limits: [{ id, label, note, percent, resetsAt }], extra }. */
export function normalizeUsage(data) {
  const limits = [];
  for (const [id, v] of Object.entries(data || {})) {
    if (id === 'extra_usage' || !v || typeof v !== 'object' || typeof v.utilization !== 'number') continue; // extra_usage has its own section; skips nulls
    limits.push({
      id,
      label: LABELS[id] || prettyKey(id),
      note: SHORT[id] || '',
      percent: clampPct(v.utilization),
      resetsAt: v.resets_at ? new Date(v.resets_at).toISOString() : null,
    });
  }
  const rank = (id) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);
  limits.sort((a, b) => rank(a.id) - rank(b.id));

  const x = data?.extra_usage;
  const extra = x && x.is_enabled
    ? {
        percent: typeof x.utilization === 'number' ? clampPct(x.utilization) : null,
        used: typeof x.used_credits === 'number' ? x.used_credits : null, // minor units (cents)
        limit: typeof x.monthly_limit === 'number' ? x.monthly_limit : null,
      }
    : null;
  return { limits, extra };
}

/** "Pro", "Max 5x", ... (the panel adds the provider name). */
export const claudePlan = (login) => {
  const t = String(login.subscriptionType || '').toLowerCase();
  const tier = String(login.rateLimitTier || '').match(/(\d+)x/)?.[1];
  if (!t) return '';
  return `${t[0].toUpperCase()}${t.slice(1)}${t === 'max' && tier ? ` ${tier}x` : ''}`;
};

/* ----------------------------------------------------------------- ChatGPT */

const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

const jwtExpiry = (token) => {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString()).exp * 1000 || 0; } catch { return 0; }
};

/** The Codex CLI's ChatGPT login: { accessToken, accountId, expiresAt }. */
export async function readCodexLogin() {
  const raw = await fs.readFile(path.join(codexHome(), 'auth.json'), 'utf8').catch(() => '');
  if (!raw) throw new UsageError('no-login', 'No ChatGPT login on this computer.');
  let t;
  try { t = JSON.parse(raw).tokens; } catch { /* handled below */ }
  if (!t?.access_token) throw new UsageError('no-login', 'Codex is signed in with an API key, not a ChatGPT plan.');
  return { accessToken: t.access_token, accountId: t.account_id || '', expiresAt: jwtExpiry(t.access_token) };
}

const windowNote = (secs) => (secs && secs <= 6 * 3600 ? '5-hour window' : secs && secs >= 6 * 86400 ? 'resets weekly' : secs ? `${Math.round(secs / 3600)}-hour window` : '');
const windowLabel = (secs, fallback) => (secs && secs <= 6 * 3600 ? 'Current session' : secs && secs >= 6 * 86400 ? 'Weekly' : fallback);

/** Turns ChatGPT's answer into { limits, plan }. */
export function normalizeChatgpt(data, now = Date.now()) {
  const limits = [];
  const add = (id, w, fallback) => {
    if (!w || typeof w.used_percent !== 'number') return;
    const at = typeof w.reset_at === 'number' ? w.reset_at * 1000 : typeof w.reset_after_seconds === 'number' ? now + w.reset_after_seconds * 1000 : null;
    limits.push({ id, label: windowLabel(w.limit_window_seconds, fallback), note: windowNote(w.limit_window_seconds), percent: clampPct(w.used_percent), resetsAt: at ? new Date(at).toISOString() : null });
  };
  add('primary', data?.rate_limit?.primary_window, 'Current session');
  add('secondary', data?.rate_limit?.secondary_window, 'Weekly');
  const t = String(data?.plan_type || '');
  return { limits, plan: t ? `${t[0].toUpperCase()}${t.slice(1)}` : '' };
}

/* --------------------------------------------------------------- providers */

function statusToError(res, who, fixHint) {
  if (res.status === 401 || res.status === 403) return new UsageError('expired', `Your ${who} login has expired. ${fixHint}`);
  if (res.status === 429) return new UsageError('rate-limited', `${who} asked us to slow down. Showing the last numbers.`);
  return new UsageError('http', `${who}'s usage service answered ${res.status}.`);
}

export const PROVIDERS = {
  claude: {
    key: 'claude', name: 'Claude', short: 'CL', ttl: 45_000,
    installed: () => Boolean(findBinary('claude', process.env.CLAUDE_BIN)),
    readLogin: readClaudeLogin,
    async fetchUsage(login, fetchImpl) {
      const res = await fetchImpl(CLAUDE_URL, {
        headers: { authorization: `Bearer ${login.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20', 'user-agent': 'delta-dashboard' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw statusToError(res, 'Claude', 'Sign in again to see your limits.');
      const { limits, extra } = normalizeUsage(await res.json());
      return { limits, extra, plan: claudePlan(login) };
    },
  },
  chatgpt: {
    key: 'chatgpt', name: 'ChatGPT', short: 'GPT', ttl: 20_000,
    // A saved login alone is not enough: other apps and old installs leave ~/.codex/auth.json behind.
    installed: () => Boolean(findBinary('codex', process.env.CODEX_BIN)),
    readLogin: readCodexLogin,
    async fetchUsage(login, fetchImpl, now) {
      // Never call with a token we know has lapsed. We do not refresh it ourselves: refresh tokens rotate, and a
      // second client refreshing can sign Codex out. Signing in again (signin.js) is the safe way back.
      if (login.expiresAt && login.expiresAt < now()) throw new UsageError('expired', 'Your ChatGPT login has expired. Sign in again to see your limits.');
      const res = await fetchImpl(CHATGPT_URL, {
        headers: { authorization: `Bearer ${login.accessToken}`, ...(login.accountId ? { 'chatgpt-account-id': login.accountId } : {}), 'user-agent': 'delta-dashboard' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw statusToError(res, 'ChatGPT', 'Sign in again to see your limits.');
      return normalizeChatgpt(await res.json(), now());
    },
  },
};

export function createUsageService({ providers = PROVIDERS, fetchImpl = fetch, now = Date.now } = {}) {
  const slots = new Map(Object.keys(providers).map((k) => [k, { cache: null, inflight: null, retryAfter: 0 }]));
  const head = (p) => ({ key: p.key, name: p.name, short: p.short });

  async function fetchFresh(p, slot) {
    const login = await p.readLogin(); // throws 'no-login' when this provider is not signed in here
    let entry;
    try {
      const got = await p.fetchUsage(login, fetchImpl, now);
      if (!got.limits.length) throw new UsageError('empty', `${p.name} answered, but with no limits we recognise.`);
      entry = { ...head(p), state: 'ok', plan: got.plan || '', limits: got.limits, extra: got.extra || null, fetchedAt: new Date(now()).toISOString() };
    } catch (err) {
      if (!(err instanceof UsageError) || err.code === 'no-login') throw err;
      if (err.code === 'expired') {
        entry = { ...head(p), state: 'expired', message: err.message, fetchedAt: new Date(now()).toISOString() };
      } else {
        if (err.code === 'rate-limited') slot.retryAfter = now() + 2 * 60_000;
        // Keep showing the last good numbers; with none yet, say what went wrong instead of hiding the provider.
        if (slot.cache?.entry.state === 'ok') return { ...slot.cache.entry, stale: true, warning: err.message };
        entry = { ...head(p), state: 'error', message: err.message, fetchedAt: new Date(now()).toISOString() };
      }
    }
    slot.cache = { at: now(), entry };
    return entry;
  }

  async function one(p) {
    const slot = slots.get(p.key);
    if (p.installed && !p.installed()) { slot.cache = null; return null; } // the tool is not on this computer
    const age = slot.cache ? now() - slot.cache.at : Infinity;
    if (slot.cache && age < p.ttl) return slot.cache.entry;
    if (slot.cache && now() < slot.retryAfter) return { ...slot.cache.entry, stale: true, warning: 'Showing the last numbers; the live ones are not reachable right now.' };
    slot.inflight ||= fetchFresh(p, slot).finally(() => { slot.inflight = null; });
    try {
      return await slot.inflight;
    } catch (err) {
      if (err instanceof UsageError && err.code === 'no-login') { slot.cache = null; return null; } // not signed in here: leave it out
      throw err;
    }
  }

  return {
    /** Every provider that is signed in on this computer, in a stable order. */
    async getAll() {
      const settled = await Promise.all(Object.values(providers).map((p) => one(p).catch((err) => ({ ...head(p), state: 'error', message: err?.message || 'Could not load usage.' }))));
      return { providers: settled.filter(Boolean), fetchedAt: new Date(now()).toISOString() };
    },
    /** Forget what we know about a provider (after a new sign-in) so the next read is fresh. */
    forget(key) { const s = slots.get(key); if (s) { s.cache = null; s.retryAfter = 0; } },
  };
}

export function registerUsage(app, opts) {
  const usage = createUsageService(opts);
  const signin = createSignin({ onDone: (key) => usage.forget(key) });

  app.get('/api/usage', requireAuth, async (_req, res) => {
    res.set('cache-control', 'no-store');
    try {
      res.json(await usage.getAll());
    } catch {
      res.status(502).json({ error: 'failed', message: 'Could not reach the usage service.' });
    }
  });

  const known = (req, res) => {
    if (['claude', 'chatgpt'].includes(req.params.provider)) return true;
    res.status(404).json({ error: 'unknown-provider' });
    return false;
  };
  app.get('/api/usage/signin/:provider', requireAuth, (req, res) => { if (known(req, res)) res.set('cache-control', 'no-store').json(signin.status(req.params.provider)); });
  app.post('/api/usage/signin/:provider', requireAuth, async (req, res) => {
    if (!known(req, res)) return;
    // Only a provider that is listed as expired may start a sign-in: starting one clears the current login.
    const { providers } = await usage.getAll().catch(() => ({ providers: [] }));
    const entry = providers.find((p) => p.key === req.params.provider);
    if (entry?.state !== 'expired') return res.status(409).json({ error: 'not-needed', message: 'That login is still working.' });
    res.json(signin.start(req.params.provider));
  });
  app.delete('/api/usage/signin/:provider', requireAuth, (req, res) => { if (known(req, res)) res.json(signin.cancel(req.params.provider)); });
  return usage;
}
