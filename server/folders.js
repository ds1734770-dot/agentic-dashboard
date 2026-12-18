// Project-folder helpers: validating a chosen folder, browsing folders for the picker,
// summarizing what's inside it for the broker, and detecting what the agents changed.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isInside, samePath } from './platform.js';

const HOME = os.homedir();
const IGNORE = new Set([
  'node_modules', '.git', '.next', '.nuxt', 'dist', 'build', 'target', '__pycache__',
  '.venv', 'venv', '.cache', '.DS_Store', '.idea', '.gradle', '.turbo',
]);
const MAX_FILES = 20_000;

let homeRealPromise;
const homeReal = () => (homeRealPromise ??= fs.realpath(HOME).catch(() => HOME));

async function resolveInsideHome(input) {
  const raw = String(input || '').trim();
  const tilde = raw === '~' || raw.startsWith('~/') || (process.platform === 'win32' && raw.startsWith('~\\'));
  const expanded = tilde ? path.join(HOME, raw.slice(1)) : raw;
  if (!path.isAbsolute(expanded)) throw new Error('Folder must be an absolute path.');
  let real;
  try {
    real = await fs.realpath(expanded);
  } catch {
    throw new Error('That folder does not exist.');
  }
  if (!(await fs.stat(real)).isDirectory()) throw new Error('That path is not a folder.');
  const home = await homeReal();
  // Windows compares case-insensitively: C:\Users\Ann and c:\users\ann are the same folder.
  if (!isInside(real, home)) throw new Error('For safety, the folder must be inside your home folder.');
  return real;
}

/** A folder agents are allowed to work in. Refuses the whole home folder: too broad. */
export async function resolveProjectFolder(input) {
  if (!String(input || '').trim()) return null;
  const real = await resolveInsideHome(input);
  if (samePath(real, await homeReal())) throw new Error('Pick a project folder inside your home folder, not the home folder itself.');
  return real;
}

/** Sub-folders of `input` (default: home) for the folder picker. */
export async function listFolders(input) {
  const dir = await resolveInsideHome(input || HOME);
  const home = await homeReal();
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    throw new Error("Can't read that folder.");
  }
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => ({ name: e.name, path: path.join(dir, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .slice(0, 500);
  const isGit = await fs.access(path.join(dir, '.git')).then(() => true, () => false);
  const isHome = samePath(dir, home);
  return { path: dir, parent: isHome ? null : path.dirname(dir), isHome, isGit, dirs };
}

/** A short text tree (2 levels) so the broker knows what's in the project. */
export async function treeSummary(root, { maxEntries = 120, maxDepth = 2 } = {}) {
  const lines = [];
  const walk = async (dir, depth) => {
    let entries = [];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (lines.length >= maxEntries) return;
      if (IGNORE.has(e.name) || e.name.startsWith('.')) continue;
      lines.push(`${'  '.repeat(depth)}${e.name}${e.isDirectory() ? '/' : ''}`);
      if (e.isDirectory() && depth < maxDepth) await walk(path.join(dir, e.name), depth + 1);
    }
  };
  await walk(root, 0);
  return lines.length ? lines.join('\n') : '(empty folder)';
}

/** Map of relative file path -> "size:mtime", used to see what changed during a run. */
export async function snapshot(root) {
  const files = new Map();
  let truncated = false;
  const walk = async (dir) => {
    let entries = [];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.size >= MAX_FILES) { truncated = true; return; }
      if (IGNORE.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) {
        try {
          const st = await fs.stat(full);
          files.set(path.relative(root, full), `${st.size}:${Math.round(st.mtimeMs)}`);
        } catch { /* file vanished */ }
      }
    }
  };
  await walk(root);
  return { files, truncated };
}

export function diffSnapshots(before, after, cap = 100) {
  const created = [];
  const modified = [];
  const deleted = [];
  for (const [file, sig] of after.files) {
    if (!before.files.has(file)) created.push(file);
    else if (before.files.get(file) !== sig) modified.push(file);
  }
  for (const file of before.files.keys()) if (!after.files.has(file)) deleted.push(file);
  return {
    created: created.slice(0, cap),
    modified: modified.slice(0, cap),
    deleted: deleted.slice(0, cap),
    truncated: before.truncated || after.truncated || created.length > cap || modified.length > cap || deleted.length > cap,
  };
}

// ------------------------------------------------------------------ text snapshots + diffs

const TEXT_NAME = /(\.(txt|md|markdown|json|jsonc|js|mjs|cjs|jsx|ts|tsx|css|scss|less|html?|xml|svg|ya?ml|toml|ini|cfg|conf|env|sh|bash|zsh|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sql|vue|svelte|astro|csv|tsv|log|gitignore)|^(Makefile|Dockerfile|README|LICENSE|\.env.*))$/i;
const MAX_TEXT_FILE = 200_000;
const MAX_TEXT_TOTAL = 10_000_000;

/** Contents of small text files, so changes can be shown as diffs after the agents finish. */
export async function snapshotText(root) {
  const files = new Map();
  let total = 0;
  const walk = async (dir) => {
    let entries = [];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (IGNORE.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { await walk(full); continue; }
      if (!e.isFile() || !TEXT_NAME.test(e.name)) continue;
      try {
        const st = await fs.stat(full);
        if (st.size > MAX_TEXT_FILE || total + st.size > MAX_TEXT_TOTAL) continue;
        const text = await fs.readFile(full, 'utf8');
        if (text.includes('\u0000')) continue;
        total += st.size;
        files.set(path.relative(root, full), text);
      } catch { /* skip */ }
    }
  };
  await walk(root);
  return files;
}

const splitLines = (t) => {
  if (!t) return [];
  const a = t.split('\n');
  if (a[a.length - 1] === '') a.pop();
  return a;
};

/** A small line diff: common start/end trimmed, then an LCS on the middle. Returns hunks of [type, text]. */
export function diffLines(oldText, newText, { context = 3, maxLines = 1500 } = {}) {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const A = a.slice(start, endA);
  const B = b.slice(start, endB);
  if (A.length * B.length > 4_000_000) return { tooLarge: true, additions: B.length, deletions: A.length, hunks: [] };

  const n = A.length;
  const m = B.length;
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = A[i] === B[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { ops.push({ t: ' ', s: A[i] }); i++; j++; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) ops.push({ t: '-', s: A[i++] });
    else ops.push({ t: '+', s: B[j++] });
  }
  while (i < n) ops.push({ t: '-', s: A[i++] });
  while (j < m) ops.push({ t: '+', s: B[j++] });

  const prefix = a.slice(Math.max(0, start - context), start).map((s) => ({ t: ' ', s }));
  const suffix = a.slice(endA, endA + context).map((s) => ({ t: ' ', s }));
  const all = [...prefix, ...ops, ...suffix];
  const additions = ops.filter((o) => o.t === '+').length;
  const deletions = ops.filter((o) => o.t === '-').length;

  const keep = new Array(all.length).fill(false);
  all.forEach((o, k) => {
    if (o.t === ' ') return;
    for (let x = Math.max(0, k - context); x <= Math.min(all.length - 1, k + context); x++) keep[x] = true;
  });
  let oldNo = start - prefix.length + 1;
  let newNo = oldNo;
  const hunks = [];
  let cur = null;
  let lineCount = 0;
  let truncated = false;
  all.forEach((o, k) => {
    const here = { old: oldNo, new: newNo };
    if (o.t !== '+') oldNo++;
    if (o.t !== '-') newNo++;
    if (!keep[k]) { cur = null; return; }
    if (lineCount >= maxLines) { truncated = true; return; }
    if (!cur) { cur = { oldStart: here.old, newStart: here.new, lines: [] }; hunks.push(cur); }
    cur.lines.push([o.t, o.s.length > 400 ? `${o.s.slice(0, 400)}…` : o.s]);
    lineCount++;
  });
  return { additions, deletions, hunks, truncated };
}

/** Per-file diffs for what changed in a run. `beforeText` comes from snapshotText() before the agents started. */
export async function buildDiffs(root, changes, beforeText, { maxFiles = 60 } = {}) {
  const out = [];
  const readNow = async (file) => {
    try {
      const full = path.join(root, file);
      const st = await fs.stat(full);
      if (st.size > MAX_TEXT_FILE || !TEXT_NAME.test(path.basename(file))) return null;
      const text = await fs.readFile(full, 'utf8');
      return text.includes('\u0000') ? null : text;
    } catch { return null; }
  };
  const groups = [['created', changes.created], ['modified', changes.modified], ['deleted', changes.deleted]];
  for (const [status, files] of groups) {
    for (const file of files) {
      if (out.length >= maxFiles) break;
      const old = status === 'created' ? '' : beforeText.get(file);
      const now = status === 'deleted' ? '' : await readNow(file);
      if (old === undefined || now === null) {
        out.push({ file, status, additions: 0, deletions: 0, hunks: [], note: 'Binary or large file: no text diff.' });
        continue;
      }
      out.push({ file, status, ...diffLines(old, now) });
    }
  }
  return out;
}

// ------------------------------------------------------------------ file list, checkpoints, restore

/** Flat list of project files (relative paths), skipping heavy folders. Used by the filter and @mentions. */
export async function listProjectFiles(base, cap = 4000) {
  const files = [];
  const queue = [['', 0]];
  while (queue.length && files.length < cap) {
    const [rel, depth] = queue.shift();
    const entries = await fs.readdir(path.join(base, rel), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (IGNORE.has(e.name) || e.isSymbolicLink()) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (depth < 10) queue.push([p, depth + 1]); } else if (files.length < cap) files.push(p);
    }
  }
  return files;
}

const CP_MAX_FILE = 20_000_000;
const CP_MAX_TOTAL = 250_000_000;

/** Copy the project's files into `dest` so a turn can be undone later. Skips very large files. */
export async function makeCheckpoint(root, dest) {
  await fs.rm(dest, { recursive: true, force: true });
  let total = 0;
  let saved = 0;
  let skipped = 0;
  for (const rel of await listProjectFiles(root, MAX_FILES)) {
    try {
      const src = path.join(root, rel);
      const st = await fs.stat(src);
      if (st.size > CP_MAX_FILE || total + st.size > CP_MAX_TOTAL) { skipped++; continue; }
      const target = path.join(dest, rel);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(src, target);
      total += st.size;
      saved++;
    } catch { skipped++; }
  }
  return { saved, skipped };
}

const insideRoot = (root, rel) => {
  const full = path.resolve(root, rel);
  return full.startsWith(path.resolve(root) + path.sep) ? full : null;
};

/** Undo one file: delete it if the turn created it, otherwise copy the checkpointed version back. */
export async function restoreFromCheckpoint(root, cpDir, rel, status) {
  const target = insideRoot(root, rel);
  const backup = insideRoot(cpDir, rel);
  if (!target || !backup) throw new Error('Bad path');
  if (status === 'created') { await fs.rm(target, { force: true }); return; }
  try { await fs.access(backup); } catch { throw new Error(`No saved copy of ${rel} (it may have been too large to back up).`); }
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(backup, target);
}
