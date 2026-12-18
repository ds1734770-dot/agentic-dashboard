import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

// ---- credentials. There is NO default password. The owner either sets DASHBOARD_PASSWORD in .env, or creates a
// password the first time they open the dashboard (only possible from this same computer). Only a salted scrypt
// hash is stored, in <data>/auth.json (mode 0600), together with a random session secret so logins survive restarts.
const AUTH_FILE = path.join(config.dataDir, 'auth.json');
let stored = {};
try { stored = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); } catch { /* first run */ }
function saveStored() {
  fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
  fs.writeFileSync(AUTH_FILE, JSON.stringify(stored), { mode: 0o600 });
}
if (!config.secret) {
  if (!stored.secret) { stored.secret = crypto.randomBytes(32).toString('hex'); try { saveStored(); } catch { /* read-only: sessions end on restart */ } }
  config.secret = stored.secret;
}
if (stored.user && !process.env.DASHBOARD_USER) config.user = stored.user;

const hashPassword = (pw, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
function checkHash(pw, record) {
  const [salt, hash] = String(record || '').split(':');
  if (!salt || !hash) return false;
  const a = Buffer.from(hash, 'hex');
  const b = crypto.scryptSync(pw, salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** True until a password exists (env or created on first run). */
export const setupRequired = () => !config.envPassword && !stored.hash;
export const hasOwnPassword = () => !setupRequired();

/** Persist a new password (used by first-run setup and by `delta set-password`). */
export function setPassword(password, user) {
  stored.hash = hashPassword(password);
  if (user) stored.user = user;
  saveStored();
  if (user && !process.env.DASHBOARD_USER) config.user = user;
}

const COOKIE = 'ad_session';
const MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const hmac = (data) => crypto.createHmac('sha256', config.secret).update(data).digest('base64url');

function makeToken(user) {
  const body = Buffer.from(JSON.stringify({ user, exp: Date.now() + MAX_AGE_SECONDS * 1000 })).toString('base64url');
  return `${body}.${hmac(body)}`;
}

function readToken(token) {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig || !safeEqual(sig, hmac(body))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function isAuthed(req) {
  return Boolean(readToken(parseCookies(req.headers.cookie)[COOKIE]));
}

/** True if the request carries the external hook token (for the toy / phone reply). */
export function hasHookToken(req) {
  const t = req.headers['x-hook-token'];
  return Boolean(config.hookToken && typeof t === 'string' && safeEqual(t, config.hookToken));
}

export function requireAuth(req, res, next) {
  if (isAuthed(req)) return next();
  res.status(401).json({ error: 'Not logged in' });
}

// Very small brute-force guard: max 8 attempts per IP per minute.
const attempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const recent = (attempts.get(ip) || []).filter((t) => now - t < 60_000);
  recent.push(now);
  attempts.set(ip, recent);
  return recent.length > 8;
}

const cookie = (req, value, maxAge) => `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${req.secure ? '; Secure' : ''}`;

export function loginHandler(req, res) {
  if (setupRequired()) return res.status(409).json({ error: 'Create your account first.', setupRequired: true });
  if (tooManyAttempts(req.ip)) return res.status(429).json({ error: 'Too many attempts. Wait a minute.' });
  const { username, password } = req.body || {};
  const passOk = typeof password === 'string' && (config.envPassword ? safeEqual(password, config.envPassword) : checkHash(password, stored.hash));
  if (typeof username === 'string' && safeEqual(username, config.user) && passOk) {
    res.setHeader('Set-Cookie', cookie(req, makeToken(username), MAX_AGE_SECONDS));
    return res.json({ ok: true });
  }
  res.status(401).json({ error: 'Wrong username or password' });
}

export function logoutHandler(req, res) {
  res.setHeader('Set-Cookie', cookie(req, '', 0));
  res.json({ ok: true });
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
/** The browser is on this computer: the Host it used is a loopback name and no proxy forwarded the request. */
export function isLocalRequest(req) {
  const host = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return LOCAL_HOSTS.has(host) && !req.headers['x-forwarded-for'] && !req.headers['tailscale-user-login'];
}

// `userFixed`: DASHBOARD_USER pins the username, so the setup form shows it instead of asking for one.
export const authState = (_req, res) => res.json({ setupRequired: setupRequired(), user: config.user, userFixed: Boolean(process.env.DASHBOARD_USER) });

const USERNAME_RE = /^[\p{L}\p{N}._@-]{1,40}$/u;
export const validUsername = (u) => USERNAME_RE.test(u);

/** First-run: create the account (username + password). Allowed once, and only from this computer, so a stranger can't claim a shared install. */
export function setupHandler(req, res) {
  if (!setupRequired()) return res.status(409).json({ error: 'An account already exists. Sign in instead.' });
  if (!isLocalRequest(req)) return res.status(403).json({ error: 'Open Delta on the computer it is installed on to create your account.' });
  // Shape checks come before the attempt counter: they reveal nothing, and a typo shouldn't burn the minute's attempts.
  const { username, password, confirm } = req.body || {};
  const user = typeof username === 'string' ? username.trim() : '';
  if (!user) return res.status(400).json({ error: 'Pick a username.' });
  if (!USERNAME_RE.test(user)) return res.status(400).json({ error: 'Usernames are 1–40 letters, numbers, dots, dashes, underscores or @.' });
  if (process.env.DASHBOARD_USER && user !== config.user) return res.status(400).json({ error: `This install's username is fixed to "${config.user}" (DASHBOARD_USER).` });
  if (typeof password !== 'string' || password.length < 8) return res.status(400).json({ error: 'Use at least 8 characters.' });
  if (password.length > 200) return res.status(400).json({ error: 'That password is too long.' });
  if (confirm !== undefined && confirm !== password) return res.status(400).json({ error: "The two passwords don't match." });
  if (tooManyAttempts(req.ip)) return res.status(429).json({ error: 'Too many attempts. Wait a minute.' });
  try { setPassword(password, user); } catch { return res.status(500).json({ error: "Couldn't save the password. Check that Delta can write to its data folder." }); }
  res.setHeader('Set-Cookie', cookie(req, makeToken(user), MAX_AGE_SECONDS));
  res.json({ ok: true });
}
