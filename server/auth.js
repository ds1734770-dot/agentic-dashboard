import crypto from 'node:crypto';
import { config } from './config.js';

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

export function loginHandler(req, res) {
  if (tooManyAttempts(req.ip)) return res.status(429).json({ error: 'Too many attempts. Wait a minute.' });
  const { username, password } = req.body || {};
  if (typeof username === 'string' && typeof password === 'string' && safeEqual(username, config.user) && safeEqual(password, config.password)) {
    res.setHeader('Set-Cookie', `${COOKIE}=${makeToken(username)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${MAX_AGE_SECONDS}`);
    return res.json({ ok: true });
  }
  res.status(401).json({ error: 'Wrong username or password' });
}

export function logoutHandler(_req, res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  res.json({ ok: true });
}
