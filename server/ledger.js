// The agent ledger: a small file on disk that remembers every agent session you started and every project folder you
// worked in, so closing a terminal, refreshing the page or restarting Delta never makes you lose track of them.
//
// Terminals themselves live in the server's memory (terminals.js). The ledger is the durable side of that:
//   - sessions: one record per piece of work: which agent, which folder, what you asked, when it was last active,
//     and (for Claude) the session id that lets `claude --resume` pick the conversation back up.
//   - projects: the folders you have opened, kept until you remove them yourself (closing the last agent in a
//     folder does not close the project).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.js';

const FILE = path.join(config.dataDir, 'ledger.json');
const MAX_SESSIONS = 300;
const SAVE_EVERY_MS = 4000;

/** @typedef {'live'|'closed'|'ended'|'lost'} Phase  live = a terminal process is running now; closed = you closed it; ended = the program exited; lost = Delta stopped while it ran */
let data = { sessions: {}, projects: [] };
let dirty = false;
let timer = null;

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (raw && typeof raw === 'object') data = { sessions: raw.sessions || {}, projects: Array.isArray(raw.projects) ? raw.projects : [] };
  } catch { /* first run, or an unreadable file: start empty */ }
  // Whatever was running when Delta last stopped is not running now.
  for (const r of Object.values(data.sessions)) {
    if (r.phase === 'live') { r.phase = 'lost'; r.endedAt = r.endedAt || r.lastActiveAt || Date.now(); dirty = true; }
  }
  if (dirty) flushSync();
}

function flushSync() {
  clearTimeout(timer); timer = null;
  if (!dirty) return;
  dirty = false;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, FILE);
  } catch { dirty = true; /* try again on the next change */ }
}
function touch() {
  dirty = true;
  if (!timer) { timer = setTimeout(flushSync, SAVE_EVERY_MS); timer.unref?.(); }
}

/** Keeps the file small: forget the oldest stopped sessions beyond the cap. Live ones are never dropped. */
function trim() {
  const all = Object.values(data.sessions);
  if (all.length <= MAX_SESSIONS) return;
  const stopped = all.filter((r) => r.phase !== 'live').sort((a, b) => (a.lastActiveAt || 0) - (b.lastActiveAt || 0));
  for (const r of stopped.slice(0, all.length - MAX_SESSIONS)) delete data.sessions[r.id];
}

load();

export const ledger = {
  file: FILE,
  flush: flushSync,
  get: (id) => data.sessions[id] || null,
  all: () => Object.values(data.sessions),
  projects: () => [...data.projects],

  /** A terminal was started (or resumed: the same id comes back to life). */
  start(rec) {
    const prev = data.sessions[rec.id];
    data.sessions[rec.id] = {
      task: '', sessionId: '', ...prev, ...rec,
      phase: 'live', endedAt: 0, exitCode: null, lastActiveAt: Date.now(), resumes: (prev?.resumes || 0) + (prev ? 1 : 0),
    };
    this.addProject(rec.cwd);
    trim(); touch();
    return data.sessions[rec.id];
  },
  /** Change fields (title, task, last activity ...). Cheap: written to disk a few seconds later. */
  update(id, patch) {
    const r = data.sessions[id];
    if (!r) return null;
    Object.assign(r, patch); touch();
    return r;
  },
  /** The terminal stopped. Plain shells are not kept: there is nothing to come back to. */
  stop(id, phase, extra = {}) {
    const r = data.sessions[id];
    if (!r) return;
    if (r.kind === 'shell') { delete data.sessions[id]; touch(); return; }
    Object.assign(r, { phase, endedAt: Date.now(), ...extra });
    touch();
  },
  forget(id) { if (data.sessions[id]) { delete data.sessions[id]; touch(); } },

  addProject(folder) {
    if (!folder || data.projects.includes(folder)) return false;
    data.projects.push(folder); touch();
    return true;
  },
  /** Stop listing a project and forget its stopped sessions (live ones keep it listed: the caller checks). */
  removeProject(folder) {
    data.projects = data.projects.filter((p) => p !== folder);
    for (const r of Object.values(data.sessions)) if (r.cwd === folder && r.phase !== 'live') delete data.sessions[r.id];
    touch();
  },
  /** Bring back a stopped session's folder if it has been removed meanwhile. */
  ensureProject(folder) { this.addProject(folder); },
};

// ---------------------------------------------------------------- finding a Claude conversation on disk
const CLAUDE_PROJECTS = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

/** The saved conversation file for this session id, or '' when Claude Code has none. */
function claudeSessionFile(cwd, sessionId) {
  if (!sessionId || !/^[\w-]{8,64}$/.test(sessionId)) return '';
  try {
    // Claude names each project folder after the working directory with every non-alphanumeric character as "-"
    const own = path.join(CLAUDE_PROJECTS, String(cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`);
    if (fs.existsSync(own)) return own;
    for (const d of fs.readdirSync(CLAUDE_PROJECTS)) {
      const f = path.join(CLAUDE_PROJECTS, d, `${sessionId}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  } catch { /* no Claude folder yet */ }
  return '';
}

/** True when Claude Code has a saved conversation with this session id (so `--resume <id>` will work). */
export function claudeSessionExists(cwd, sessionId) { return Boolean(claudeSessionFile(cwd, sessionId)); }

const titles = new Map(); // file -> { mtime, size, title }
/** The one-line title Claude Code gives a conversation (an "ai-title" line in its file), newest wins. '' when there is none yet. */
export function claudeTitle(cwd, sessionId) {
  const file = claudeSessionFile(cwd, sessionId);
  if (!file) return '';
  try {
    const st = fs.statSync(file);
    const hit = titles.get(file);
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.title;
    const len = Math.min(st.size, 2_000_000); // the title lines are appended over time: the end of the file is enough
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, st.size - len); } finally { fs.closeSync(fd); }
    let title = '';
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.includes('"ai-title"')) continue;
      try { const o = JSON.parse(line); if (o.type === 'ai-title' && o.aiTitle) title = String(o.aiTitle).replace(/\s+/g, ' ').trim().slice(0, 200); } catch { /* a cut-off first line */ }
    }
    titles.set(file, { mtime: st.mtimeMs, size: st.size, title });
    return title;
  } catch { return ''; }
}
