// Terminal-workspace side panes: the file browser/editor and the "detect my dev server" helper for the browser pane.
// Every path is resolved against a project folder that must be inside the user's home folder (see resolveProjectFolder),
// and symlinks cannot be used to step outside of it.
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { requireAuth } from './auth.js';
import { resolveProjectFolder } from './folders.js';

const HIDE = new Set(['.git', '.DS_Store', 'node_modules']);
const MAX_READ = 1_000_000;
const MAX_WRITE = 900_000; // stays under the 1 MB JSON body limit
// 5000 and 7000 are left out on purpose: macOS AirPlay Receiver listens there, which is not a dev server
const DEV_PORTS = [3000, 3001, 4173, 4200, 5173, 5174, 8000, 8080, 8888, 9000];

/** `rel` inside `root`, with symlinks resolved. For a file that does not exist yet, the parent folder is checked instead. */
async function inside(root, rel, { mustExist = true } = {}) {
  const target = path.resolve(root, String(rel || '.'));
  const within = (p) => p === root || p.startsWith(root + path.sep);
  try {
    const real = await fs.realpath(target);
    return within(real) ? real : null;
  } catch {
    if (mustExist) return null;
    try {
      const parent = await fs.realpath(path.dirname(target));
      return within(parent) ? path.join(parent, path.basename(target)) : null;
    } catch { return null; }
  }
}

const probe = (port) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port });
  const done = (ok) => { s.destroy(); resolve(ok); };
  s.setTimeout(350, () => done(false));
  s.once('connect', () => done(true));
  s.once('error', () => done(false));
});

export function registerWorkspace(app, { dashboardPort }) {
  const guard = (handler) => async (req, res) => {
    try { await handler(req, res); } catch (err) { res.status(err.status || 400).json({ error: err.message || 'Something went wrong.' }); }
  };
  const rootOf = async (value) => {
    const root = await resolveProjectFolder(value);
    if (!root) throw Object.assign(new Error('Choose a project folder first.'), { status: 400 });
    return root;
  };

  // One level of a folder, folders first. The tree loads lazily as you open folders.
  app.get('/api/ws/tree', requireAuth, guard(async (req, res) => {
    const root = await rootOf(req.query.root);
    const dir = await inside(root, req.query.path);
    if (!dir) return res.status(400).json({ error: 'Bad path' });
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const items = entries
      .filter((e) => !HIDE.has(e.name) && !e.isSymbolicLink() && (e.isDirectory() || e.isFile()))
      .map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file' }))
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : a.type === 'dir' ? -1 : 1))
      .slice(0, 1000);
    res.json({ path: path.relative(root, dir), items });
  }));

  app.get('/api/ws/file', requireAuth, guard(async (req, res) => {
    const root = await rootOf(req.query.root);
    const file = await inside(root, req.query.path);
    if (!file) return res.status(404).json({ error: 'File not found' });
    const st = await fs.stat(file);
    if (!st.isFile()) return res.status(400).json({ error: 'That is not a file.' });
    if (st.size > MAX_READ) return res.status(413).json({ error: 'This file is too large to open here (over 1 MB).' });
    const buf = await fs.readFile(file);
    if (buf.subarray(0, 8000).includes(0)) return res.status(415).json({ error: 'This looks like a binary file, so it cannot be edited as text.' });
    res.json({ path: path.relative(root, file), size: st.size, mtime: st.mtimeMs, text: buf.toString('utf8') });
  }));

  // Save. `mtime` is the version the editor loaded: if an agent changed the file since, the save is refused (409) unless `force`.
  app.put('/api/ws/file', requireAuth, guard(async (req, res) => {
    const root = await rootOf(req.body?.root);
    const text = String(req.body?.text ?? '');
    if (Buffer.byteLength(text) > MAX_WRITE) return res.status(413).json({ error: 'This file is too large to save from here.' });
    const file = await inside(root, req.body?.path, { mustExist: false });
    if (!file || file === root) return res.status(400).json({ error: 'Bad path' });
    let existing = null;
    try { existing = await fs.stat(file); } catch { /* new file */ }
    if (existing && !existing.isFile()) return res.status(400).json({ error: 'That is not a file.' });
    if (existing && !req.body?.force && Number(req.body?.mtime) && Math.abs(existing.mtimeMs - Number(req.body.mtime)) > 1) {
      return res.status(409).json({ error: 'This file changed on disk after you opened it.', mtime: existing.mtimeMs });
    }
    await fs.writeFile(file, text, 'utf8');
    res.json({ ok: true, mtime: (await fs.stat(file)).mtimeMs });
  }));

  // Cheap mtime check so the editor can notice when an agent edits the open file.
  app.get('/api/ws/stat', requireAuth, guard(async (req, res) => {
    const root = await rootOf(req.query.root);
    const file = await inside(root, req.query.path);
    if (!file) return res.json({ exists: false });
    const st = await fs.stat(file);
    res.json({ exists: true, mtime: st.mtimeMs });
  }));

  // Which common dev-server ports on this computer are answering (never the dashboard itself).
  app.get('/api/ws/detect', requireAuth, guard(async (_req, res) => {
    const ports = DEV_PORTS.filter((p) => p !== dashboardPort);
    const open = (await Promise.all(ports.map(async (p) => ((await probe(p)) ? p : null)))).filter(Boolean);
    res.json({ servers: open.map((p) => ({ port: p, url: `http://localhost:${p}/` })) });
  }));
}
