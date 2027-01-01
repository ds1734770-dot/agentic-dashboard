// Dashboard UI. All agent output is inserted with textContent / the safe markdown renderer
// (never innerHTML) because it is untrusted text.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const k of kids) node.append(k);
  return node;
};
const baseName = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p; // Windows paths use \
const FOLDER_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const CHEVRON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

// Remembered choices (folder, agents…). localStorage can be unavailable, so never depend on it.
const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
  },
};

const state = {
  agents: [],
  selected: new Set(),
  broker: '',
  folder: null, // a new task always starts with no folder: you pick one each time
  autoModels: store.get('ad.autoModels', true) !== false,
  // Permission mode of a new task: 'plan' (show the plan, wait for OK), 'auto' (edit files) or 'full' (bypass permissions)
  permMode: ['plan', 'auto', 'full'].includes(store.get('ad.permMode', '')) ? store.get('ad.permMode', '') : (store.get('ad.mode', 'auto') === 'full' ? 'full' : store.get('ad.planFirst', false) || store.get('ad.mode', 'auto') === 'readonly' ? 'plan' : 'auto'),
  worktree: false,
  search: '',
  showArchived: false,
  notify: store.get('ad.notify', false),
  folderIsGit: null,
  recent: store.get('ad.recent', []),
  runId: null,
  meta: null,
  events: [],
  ws: null,
  pickerPath: null,
  openTeams: new Set(), // finished turns whose team picture the user expanded
  openTech: new Set(), // turns whose technical details are open
  fileView: null, // { turn, file, text }
  forceScroll: false,
};

async function api(path, options) {
  const res = await fetch(path, options);
  if (res.status === 401) { location.href = '/login'; throw new Error('Not logged in'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
const post = (path, body) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// The computer's own folder window takes a moment to appear (mostly on Windows). Say so at once and ignore repeat clicks.
let pickingFolder = false;
async function pickNativeFolder() {
  if (pickingFolder) return { busy: true };
  pickingFolder = true;
  const note = document.createElement('div');
  note.className = 'pick-note';
  note.setAttribute('role', 'status');
  note.innerHTML = '<span class="u-spin"></span><span>Opening the folder window… If you don’t see it, check the taskbar or Dock.</span>'; // static text
  document.body.append(note);
  try { return await post('/api/fs/pick', {}); } finally { pickingFolder = false; note.remove(); }
}

const labelOf = (id) => (state.agents.find((a) => a.id === id)?.label || id).replace(/ \(.*\)$/, '');
const fmtSeconds = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);

// ============================================================ home / composer

async function loadAgents() {
  const { agents, broker } = await api('/api/agents');
  state.agents = agents;
  const available = agents.filter((a) => a.available);

  const saved = store.get('ad.agents', null);
  let picked = Array.isArray(saved) ? saved.filter((id) => available.some((a) => a.id === id)) : [];
  if (!picked.length) picked = available.map((a) => a.id);
  state.selected = new Set(picked);

  const savedBroker = store.get('ad.broker', '');
  state.broker = available.some((a) => a.id === savedBroker) ? savedBroker : broker;
  renderAgents();
  renderFolder();
  if (state.meta) render();
}

function renderAgents() {
  const list = $('agents-list');
  list.replaceChildren();
  for (const a of state.agents) {
    const box = el('input', { type: 'checkbox', checked: state.selected.has(a.id), disabled: !a.available });
    box.addEventListener('change', () => {
      if (box.checked) state.selected.add(a.id); else state.selected.delete(a.id);
      store.set('ad.agents', [...state.selected]);
      renderAgents();
      renderFolder();
    });
    const sub = a.available ? a.model : a.kind === 'cli' ? 'Not installed' : 'No API key';
    list.append(el('label', { className: `agent-row${a.available ? '' : ' disabled'}`, title: a.available ? '' : a.hint },
      box, el('span', { className: 'name' }, a.label, el('small', {}, sub))));
  }

  const select = $('broker');
  select.replaceChildren(...state.agents.filter((a) => a.available).map((a) =>
    el('option', { value: a.id, selected: a.id === state.broker }, a.label)));
  select.onchange = () => { state.broker = select.value; store.set('ad.broker', state.broker); };
  const auto = $('auto-models');
  auto.checked = state.autoModels;
  auto.onchange = () => { state.autoModels = auto.checked; store.set('ad.autoModels', state.autoModels); };

  const names = state.agents.filter((a) => state.selected.has(a.id)).map((a) => labelOf(a.id));
  $('agents-summary').textContent = !names.length ? 'Select agents' : names.length <= 2 ? names.join(', ') : `${names.length} agents`;
}

function renderFolder() {
  const has = Boolean(state.folder);
  $('use-worktree').disabled = !(has && state.folderIsGit === true);
  if ($('use-worktree').disabled) { $('use-worktree').checked = false; state.worktree = false; }
  const btn = $('folder-btn');
  btn.classList.toggle('has-folder', has);
  btn.title = has ? state.folder : 'Choose the folder the agents will work in';
  $('folder-label').textContent = has ? baseName(state.folder) : 'Choose folder';
  $('folder-clear').hidden = !has;

  const note = $('folder-note');
  note.className = 'meta-note';
  if (!has) { note.textContent = ''; return; }
  const chatOnly = state.agents.filter((a) => state.selected.has(a.id) && a.kind === 'api');
  const bits = [];
  if (state.folderIsGit === false) bits.push('not a git repo, so changes are hard to undo');
  if (chatOnly.length) bits.push(`${chatOnly.map((a) => labelOf(a.id)).join(', ')} can't edit files`);
  note.textContent = bits.join(' · ');
}

async function checkSavedFolder() {
  if (!state.folder) return;
  try {
    const info = await api(`/api/fs/list?path=${encodeURIComponent(state.folder)}`);
    state.folderIsGit = info.isGit;
  } catch {
    state.folder = null; // folder was moved or deleted
    store.set('ad.folder', null);
  }
  renderFolder();
}

function closePopover() {
  $('agents-pop').hidden = true;
  $('team-btn').setAttribute('aria-expanded', 'false');
}
$('team-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const open = $('agents-pop').hidden;
  $('agents-pop').hidden = !open;
  $('team-btn').setAttribute('aria-expanded', String(open));
});
document.addEventListener('click', (e) => { if (!e.target.closest('#agents-pop')) closePopover(); });

function autoGrow(box) {
  box.style.height = 'auto';
  box.style.height = `${Math.min(box.scrollHeight, 220)}px`;
}
const task = $('task');
task.addEventListener('input', () => autoGrow(task));
task.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('start').click(); }
});

// What the agents may do, plan-first and worktree choices for a new task.
$('perm').value = state.permMode;
$('perm').addEventListener('change', () => { state.permMode = $('perm').value; store.set('ad.permMode', state.permMode); });
$('use-worktree').addEventListener('change', () => { state.worktree = $('use-worktree').checked; });
const composeText = (id) => (window.Composer ? window.Composer.text(id) : $(id).value.trim());
const composeDone = (id, text) => { $(id).value = ''; autoGrow($(id)); window.Composer?.sent(id); if (text) window.Composer?.remember(text); };

$('start').addEventListener('click', async () => {
  $('composer-error').textContent = '';
  closePopover();
  try {
    const text = composeText('task');
    const { id } = await post('/api/runs', { task: text, agents: [...state.selected], broker: state.broker, folder: state.folder, autoModels: state.autoModels, mode: state.permMode === 'full' ? 'full' : 'auto', planFirst: state.permMode === 'plan', worktree: state.worktree && state.folderIsGit === true });
    composeDone('task', text);
    $('use-worktree').checked = false;
    state.worktree = false;
    await loadRuns();
    state.forceScroll = true;
    await openRun(id);
  } catch (err) {
    $('composer-error').textContent = err.message;
  }
});

$('new-run').addEventListener('click', () => {
  closeSocket();
  state.folder = null; // a fresh task: pick the folder again
  state.folderIsGit = null;
  renderFolder();
  state.runId = null;
  state.meta = null;
  if (typeof resetPane === 'function') resetPane();
  if (typeof renderPane === 'function') renderPane();
  $('home').hidden = false;
  $('thread').hidden = true;
  markActive();
  task.focus();
});

$('logout').addEventListener('click', async () => {
  await post('/api/logout', {});
  location.href = '/login';
});

// ============================================================ folder picker

function openPicker() {
  $('folder-modal').hidden = false;
  renderRecent();
  loadPicker(state.folder || '');
}
function closePicker() {
  $('folder-modal').hidden = true;
}

function renderRecent() {
  const box = $('picker-recent');
  box.replaceChildren();
  box.hidden = !state.recent.length;
  for (const p of state.recent) box.append(el('button', { type: 'button', title: p, onclick: () => loadPicker(p) }, baseName(p)));
}

async function loadPicker(path) {
  $('picker-error').textContent = '';
  try {
    const data = await api(`/api/fs/list?path=${encodeURIComponent(path)}`);
    state.pickerPath = data.path;
    state.pickerIsGit = data.isGit;
    $('picker-path').value = data.path;
    $('picker-use').disabled = data.isHome;
    $('picker-git').textContent = data.isHome ? 'Open a project folder: the whole home folder is too broad.' : data.isGit ? 'Git repository ✓ (changes can be reviewed and undone)' : 'Not a git repository';

    const list = $('picker-list');
    list.replaceChildren();
    if (data.parent) list.append(pickerRow('..  (up one level)', data.parent));
    for (const d of data.dirs) list.append(pickerRow(d.name, d.path));
    if (!data.dirs.length) list.append(el('li', { className: 'empty' }, 'No sub-folders here'));
  } catch (err) {
    $('picker-error').textContent = err.message;
  }
}

function pickerRow(name, path) {
  const li = el('li', { tabIndex: 0 });
  li.insertAdjacentHTML('afterbegin', FOLDER_ICON); // static trusted icon markup
  li.append(el('span', {}, name));
  const go = () => loadPicker(path);
  li.addEventListener('click', go);
  li.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return li;
}

function chooseFolder() {
  if (!state.pickerPath) return;
  useFolder(state.pickerPath, state.pickerIsGit);
  closePicker();
}

// The computer's own folder window (Finder on macOS, Explorer's on Windows) when Delta is open on that computer; the in-page list on a phone or any other browser.
function useFolder(path, isGit) {
  state.folder = path;
  state.folderIsGit = isGit;
  state.recent = [path, ...state.recent.filter((p) => p !== path)].slice(0, 6);
  store.set('ad.recent', state.recent);
  renderFolder();
  task.focus();
}
async function chooseFolderNative() {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) { openPicker(); return; }
  try {
    const r = await pickNativeFolder();
    if (r.cancelled || r.busy) return;
    if (r.path) {
      let isGit = null;
      try { isGit = (await api(`/api/fs/list?path=${encodeURIComponent(r.path)}`)).isGit; } catch { /* shown as unknown */ }
      useFolder(r.path, isGit);
      return;
    }
  } catch (err) { $('composer-error').textContent = err.message; return; }
  openPicker(); // not available here, so use the in-page list
}
document.addEventListener('delta:agents', () => { loadAgents().catch(() => {}); }); // a scan found a new agent
$('folder-btn').addEventListener('click', () => { $('composer-error').textContent = ''; chooseFolderNative(); });
$('folder-clear').addEventListener('click', () => {
  state.folder = null;
  state.folderIsGit = null;
  renderFolder();
});
$('picker-close').addEventListener('click', closePicker);
$('picker-cancel').addEventListener('click', closePicker);
$('picker-use').addEventListener('click', chooseFolder);
$('picker-go').addEventListener('click', () => loadPicker($('picker-path').value.trim()));
$('picker-path').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('picker-go').click(); });
$('folder-modal').addEventListener('click', (e) => { if (e.target === $('folder-modal')) closePicker(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('folder-modal').hidden) closePicker(); else closePopover();
});

// ============================================================ thread list

// Short, readable label for a task: first sentence, filler verbs trimmed, capitalised, ~44 chars.
function summarize(task) {
  let t = String(task || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s|\n/)[0];
  t = t.replace(/^(please\s+)?(can|could|would) you\s+/i, '').replace(/^(please\s+)?(build|built|make|create|write|generate)\s+me\s+(an?\s+|the\s+)?/i, (m, p, v) => `${v[0].toUpperCase()}${v.slice(1).toLowerCase().replace(/^built$/, 'build')} `).replace(/^please\s+/i, '');
  t = t.replace(/[.!?]+$/, '');
  if (t.length > 44) t = `${t.slice(0, 43).replace(/\s+\S*$/, '')}…`;
  return t ? t[0].toUpperCase() + t.slice(1) : 'Untitled task';
}
const statusClass = (s) => (s === 'stopped' ? 'idle' : /(fail|error|cancel)/.test(s) ? 'bad' : /(wait|need|question)/.test(s) ? 'wait' : /(complete|done|finished)/.test(s) ? 'ok' : 'busy');
const collapsedGroups = new Set(store.get('ad.collapsed', []));
let allRuns = [];
const runTitle = (r) => r.title || summarize(r.task);

async function loadRuns() {
  allRuns = (await api('/api/runs')).runs;
  renderRuns();
}

function runRow(r) {
  const status = r.status.replace(/_/g, ' ');
  const more = el('button', { type: 'button', className: 'row-more', title: 'More', 'aria-label': 'More actions' }, '⋯');
  more.addEventListener('click', (e) => { e.stopPropagation(); showRunMenu(r, more); });
  const li = el('li', { onclick: () => openRun(r.id), title: `${r.task}\n${status}${r.status === 'waiting_for_human' || r.status === 'waiting_for_approval' ? ' - needs you' : ''}` },
    el('span', { className: `dot ${statusClass(r.status)}` }),
    el('span', { className: 't' }, runTitle(r)),
    r.status === 'waiting_for_human' || r.status === 'waiting_for_approval' ? el('span', { className: 'needs-you' }, 'needs you') : '',
    more);
  li.dataset.id = r.id;
  return li;
}

function renderRuns() {
  const box = $('runs');
  box.replaceChildren();
  const q = state.search.trim().toLowerCase();
  const archivedCount = allRuns.filter((r) => r.archived).length;
  $('archived-btn').hidden = !archivedCount;
  $('archived-btn').textContent = state.showArchived ? 'Hide archived' : `Show archived (${archivedCount})`;
  const visible = allRuns.filter((r) => (state.showArchived || !r.archived) && (!q || `${runTitle(r)} ${r.task} ${r.folder || ''}`.toLowerCase().includes(q)));
  if (!visible.length) { box.append(el('p', { className: 'muted small side-empty' }, allRuns.length ? 'No matching tasks' : 'No threads yet')); return; }

  const pinned = visible.filter((r) => r.pinned);
  if (pinned.length) {
    const list = el('ul', { className: 'run-list' });
    for (const r of pinned) list.append(runRow(r));
    box.append(el('section', { className: 'group' }, el('div', { className: 'group-label' }, '📌 Pinned'), list));
  }
  const groups = new Map(); // first-seen order, so the most recently active folder comes first
  for (const r of visible.filter((x) => !x.pinned)) {
    const key = r.origin || r.folder || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  for (const key of [...groups.keys()].sort((x, y) => (x === '') - (y === ''))) {
    const items = groups.get(key);
    const open = q ? true : !collapsedGroups.has(key);
    const head = el('button', { type: 'button', className: 'group-head', title: key || 'Tasks without a project folder', 'aria-expanded': String(open) });
    head.insertAdjacentHTML('afterbegin', `<span class="chev">${CHEVRON}</span>${FOLDER_ICON}`); // static trusted icon markup
    head.append(el('span', { className: 'group-name' }, key ? baseName(key) : 'No folder'), el('span', { className: 'group-count' }, String(items.length)));
    const list = el('ul', { className: 'run-list' });
    list.hidden = !open;
    head.addEventListener('click', () => {
      const nowOpen = list.hidden;
      list.hidden = !nowOpen;
      head.setAttribute('aria-expanded', String(nowOpen));
      if (nowOpen) collapsedGroups.delete(key); else collapsedGroups.add(key);
      store.set('ad.collapsed', [...collapsedGroups]);
    });
    for (const r of items) list.append(runRow(r));
    box.append(el('section', { className: 'group' }, head, list));
  }
  markActive();
}
const markActive = () => document.querySelectorAll('#runs li').forEach((li) => li.classList.toggle('active', li.dataset.id === state.runId));

// ---- per-task menu: rename, pin, archive, delete
let runMenu = null;
function closeRunMenu() { runMenu?.remove(); runMenu = null; }
document.addEventListener('click', closeRunMenu);
function showRunMenu(r, anchor) {
  closeRunMenu();
  const act = async (fn) => { closeRunMenu(); try { await fn(); await loadRuns(); } catch (err) { alert(err.message); } };
  const patch = (body) => api(`/api/runs/${encodeURIComponent(r.id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const items = [
    ['Rename', () => act(async () => {
      const t = prompt('Rename this task', runTitle(r));
      if (t == null || !t.trim()) return;
      await patch({ title: t.trim() });
      if (state.runId === r.id) { state.meta.title = t.trim(); render(); }
    })],
    [r.pinned ? 'Unpin' : 'Pin to top', () => act(() => patch({ pinned: !r.pinned }))],
    [r.archived ? 'Unarchive' : 'Archive', () => act(() => patch({ archived: !r.archived }))],
    ['Delete…', () => act(async () => {
      if (!confirm(`Delete "${runTitle(r)}"? This removes the conversation and its saved checkpoints. Files in your project folder are not touched.`)) return;
      await api(`/api/runs/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
      if (state.runId === r.id) $('new-run').click();
    }), 'danger'],
  ];
  runMenu = el('div', { className: 'run-menu', role: 'menu' }, ...items.map(([label, fn, cls]) => el('button', { type: 'button', role: 'menuitem', className: cls || '', onclick: (e) => { e.stopPropagation(); fn(); } }, label)));
  document.body.append(runMenu);
  const b = anchor.getBoundingClientRect();
  runMenu.style.top = `${Math.min(b.bottom + 4, window.innerHeight - runMenu.offsetHeight - 8)}px`;
  runMenu.style.left = `${Math.min(b.left, window.innerWidth - runMenu.offsetWidth - 8)}px`;
}
$('run-search').addEventListener('input', () => { state.search = $('run-search').value; renderRuns(); });
$('archived-btn').addEventListener('click', () => { state.showArchived = !state.showArchived; renderRuns(); });

// ---- collapsible sidebar
function setSidebar(open) {
  const layout = document.querySelector('.layout');
  layout.classList.toggle('side-collapsed', !open);
  layout.classList.remove('peek');
  store.set('ad.sidebar', open);
}
$('side-close').addEventListener('click', () => setSidebar(document.querySelector('.layout').classList.contains('side-collapsed')));
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); setSidebar(document.querySelector('.layout').classList.contains('side-collapsed')); }
});
setSidebar(store.get('ad.sidebar', true) !== false);

// ============================================================ thread view

function closeSocket() {
  if (state.ws) { state.ws.onclose = null; state.ws.close(); state.ws = null; }
}

function ensureSocket() {
  if (state.ws && state.ws.readyState <= 1) return;
  const id = state.runId;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws?run=${encodeURIComponent(id)}&from=${state.events.length}`);
  state.ws = ws;
  ws.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (state.runId !== id || ev.i < state.events.length) return;
    state.events.push(ev);
    if (ev.type === 'turn_start') { state.forceScroll = true; if (typeof maybeAutoOpenPane === 'function') maybeAutoOpenPane(); }
    scheduleRender();
    if (ev.type === 'title' && state.meta) { state.meta.title = ev.title; loadRuns(); }
    if (['needs_human', 'plan_approval', 'run_done'].includes(ev.type)) notifyUser(ev);
    if (ev.type === 'status' || ev.type === 'run_done' || ev.type === 'stopped') loadRuns();
  };
  ws.onclose = () => { if (state.ws === ws) state.ws = null; };
}

async function openRun(id) {
  closeSocket();
  const { meta, events } = await api(`/api/runs/${encodeURIComponent(id)}`);
  state.runId = id;
  state.meta = meta;
  state.events = events;
  state.fileView = null;
  showReplyAccess(meta);
  if (typeof resetPane === 'function') resetPane();
  $('home').hidden = true;
  $('thread').hidden = false;
  $('turns').replaceChildren();
  markActive();
  render();
  ensureSocket();
  $('reply-text').focus();
}

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

/** Group raw events into turns: [{ turn, message, events }] */
function groupTurns() {
  const byTurn = new Map();
  for (const ev of state.events) {
    const t = ev.turn || 1;
    if (!byTurn.has(t)) byTurn.set(t, { turn: t, message: t === 1 ? state.meta.task : '', events: [] });
    byTurn.get(t).events.push(ev);
    if (ev.type === 'turn_start') byTurn.get(t).message = ev.message;
  }
  if (!byTurn.size) byTurn.set(1, { turn: 1, message: state.meta.task, events: [] });
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn);
}

function turnCtx() {
  return { brokerId: state.meta.broker, workerIds: state.meta.workers, labelOf };
}

/** The user's message; "[Attached image: path]" / "[Attached file: path]" lines become small chips instead of raw paths. */
function buildBubble(message) {
  const bubble = el('div', { className: 'bubble' });
  const imgs = [];
  const text = message.replace(/\n*\[Attached (?:image|file): ([^\]]+)\]/g, (_, p) => { imgs.push(p); return ''; }).trim();
  if (text) bubble.append(text);
  for (const p of imgs) bubble.append(el('span', { className: 'attach-chip static', title: p }, `${/\.(png|jpe?g|gif|webp)$/i.test(p) ? '🖼' : '📎'} ${baseName(p)}`));
  return bubble;
}

function buildTurn(t) {
  const ctx = turnCtx();
  const d = TeamStage.deriveTurn(t.events, ctx);
  const running = d.status === 'running' || d.status === 'waiting';
  const article = el('article', { className: 'turn' });
  article.dataset.turn = String(t.turn);

  article.append(el('div', { className: 'user-msg' }, buildBubble(t.message)));

  const team = el('div', { className: 'team' });

  // One line that says what is happening (or what happened), plus a toggle for the picture.
  if (!d.direct || running) {
    const names = d.workerOrder.filter((id) => d.ran.includes(id)).map(labelOf).join(', ');
    const summary = running
      ? (d.status === 'waiting' ? 'Waiting for your answer' : `${d.broker.note}…`)
      : `Worked with ${names || 'the team'} · ${d.steps.length} ${d.steps.length === 1 ? 'step' : 'steps'} · ${fmtSeconds(d.seconds)}`;
    const open = running || state.openTeams.has(t.turn);
    const head = el('button', { className: 'team-head', type: 'button', disabled: running });
    head.setAttribute('aria-expanded', String(open));
    const text = el('span', { className: 'team-text' }, summary);
    if (running) text.setAttribute('role', 'status');
    head.append(text);
    if (!running) {
      const chev = el('span', { className: `chev${open ? ' open' : ''}` });
      chev.insertAdjacentHTML('afterbegin', CHEVRON); // static trusted icon markup
      head.append(chev);
      head.addEventListener('click', () => {
        if (state.openTeams.has(t.turn)) state.openTeams.delete(t.turn); else state.openTeams.add(t.turn);
        render();
      });
    }
    team.append(head);

    if (open) {
      const panel = el('div', { className: 'team-panel' });
      if (d.approach) panel.append(el('p', { className: 'approach' }, d.approach));
      if (d.steps.length) panel.append(TeamStage.buildSteps(d, ctx));
      panel.append(el('button', { type: 'button', className: 'link-btn', onclick: () => openPane('terminals', { output: true }) }, 'See what each agent is running'));
      team.append(panel);
    }
  }

  if (d.human) {
    const ask = el('div', { className: 'ask-card' }, el('strong', {}, 'The broker has a question'), el('p', {}, d.human));
    ask.append(el('p', { className: 'muted small' }, 'Type your answer below.'));
    team.append(ask);
  }

  if (d.approval) {
    const card = el('div', { className: 'ask-card approval' }, el('strong', {}, 'Approve this plan?'), el('p', { className: 'muted small' }, 'Nothing is changed until you approve.'));
    if (d.approach) card.append(el('p', {}, d.approach));
    if (d.steps.length) card.append(TeamStage.buildSteps(d, ctx));
    const row = el('div', { className: 'approval-actions' });
    const decide = async (approve) => {
      row.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try { await post(`/api/runs/${encodeURIComponent(state.runId)}/plan`, { approve }); } catch (err) { $('reply-error').textContent = err.message; }
    };
    row.append(el('button', { type: 'button', className: 'primary', onclick: () => decide(true) }, 'Approve and start'), el('button', { type: 'button', onclick: () => decide(false) }, 'Reject'));
    card.append(row);
    team.append(card);
  }

  if (d.stopped) team.append(el('div', { className: 'stopped-card' }, `■ ${d.stopped}`));

  if (d.error) {
    team.append(el('div', { className: 'error-card' }, el('strong', {}, 'This message could not be completed'), el('p', {}, d.error)));
  }

  if (d.answer) {
    const answer = el('div', { className: 'answer' });
    answer.append(renderMarkdown(d.answer));
    team.append(answer);
  }

  if (d.changes) {
    const groups = [['created', '+', 'New'], ['modified', '~', 'Changed'], ['deleted', '−', 'Deleted']];
    const any = groups.some(([k]) => d.changes[k].length);
    if (any) {
      const box = el('div', { className: 'file-changes' });
      box.append(el('div', { className: 'file-changes-title' }, 'Files in your folder'));
      const chips = el('div', { className: 'file-chips' });
      for (const [key, glyph] of groups) {
        for (const f of d.changes[key]) {
          chips.append(el('span', { className: `file-chip ${key}`, title: `${key}: ${f}` }, el('b', {}, glyph), f));
        }
      }
      box.append(chips);
      if (d.changes.truncated) box.append(el('p', { className: 'muted small' }, 'List shortened. Some changes are not shown.'));
      team.append(box);
    }
  }

  team.append(buildTech(t, d));
  article.append(team);
  return article;
}

function buildTech(t, d) {
  const details = el('details', { className: 'tech' });
  details.open = state.openTech.has(t.turn);
  details.addEventListener('toggle', () => {
    if (details.open) state.openTech.add(t.turn); else state.openTech.delete(t.turn);
  });
  details.append(el('summary', {}, 'Technical details'));

  const log = el('ol', { className: 'log' });
  for (const ev of t.events) {
    if (['agent_done', 'term', 'term_start', 'term_end', 'term_info'].includes(ev.type)) continue;
    log.append(el('li', { className: `t-${ev.type}` }, el('span', { className: 'time' }, new Date(ev.ts).toLocaleTimeString()), el('span', {}, ev.message)));
  }
  details.append(log);

  const fixed = [t.turn === 1 ? 'task.md' : `task-t${t.turn}.md`];
  const files = [...new Set([...fixed, ...d.files])];
  const row = el('div', { className: 'files' });
  for (const f of files) row.append(el('button', { type: 'button', onclick: () => showFile(t.turn, f) }, f));
  details.append(row);

  if (state.fileView && state.fileView.turn === t.turn) {
    details.append(el('pre', { className: 'doc' }, state.fileView.text));
  }
  return details;
}

async function showFile(turn, rel) {
  const res = await fetch(`/api/runs/${encodeURIComponent(state.runId)}/file?path=${encodeURIComponent(rel)}`);
  state.fileView = { turn, file: rel, text: res.ok ? await res.text() : 'Could not read that file.' };
  state.openTech.add(turn);
  render();
}

function render() {
  if (!state.meta) return;
  const main = $('main');
  const nearBottom = main.scrollTop + main.clientHeight >= main.scrollHeight - 180;

  $('thread-title').textContent = state.meta.title || state.meta.task;
  const badge = $('thread-badge');
  const bits = [state.meta.branch ? `worktree ${state.meta.branch}` : ''].filter(Boolean); // the permission mode now lives in the reply box's dropdown
  badge.hidden = !bits.length;
  badge.textContent = bits.join(' · ');
  const shownFolder = state.meta.origin || state.meta.folder;
  $('thread-folder').textContent = shownFolder ? `Folder: ${baseName(shownFolder)}` : '';
  $('thread-folder').title = shownFolder || '';

  const turns = groupTurns();
  const box = $('turns');
  turns.forEach((t, index) => {
    // Rebuild a turn only when something about it changed, so animations don't restart needlessly.
    const sig = [t.events.length, state.openTeams.has(t.turn), state.openTech.has(t.turn), state.fileView?.turn === t.turn ? state.fileView.file : '', state.agents.length].join('|');
    const existing = box.children[index];
    if (existing && existing.dataset.sig === sig) return;
    const fresh = buildTurn(t);
    fresh.dataset.sig = sig;
    if (existing) existing.replaceWith(fresh); else box.append(fresh);
  });

  renderDock(turns[turns.length - 1]);
  if (typeof renderPane === 'function') renderPane();

  if (state.forceScroll || nearBottom) {
    main.scrollTo({ top: main.scrollHeight });
    state.forceScroll = false;
  }
}

function renderDock(lastTurn) {
  const d = TeamStage.deriveTurn(lastTurn.events, turnCtx());
  const busy = d.status === 'running';
  const waiting = d.status === 'waiting' && !d.approval;
  const box = $('reply-text');

  $('reply-folder').replaceChildren();
  $('reply-folder').insertAdjacentHTML('afterbegin', FOLDER_ICON); // static trusted icon markup
  const dockFolder = state.meta.origin || state.meta.folder;
  $('reply-folder').append(el('span', {}, dockFolder ? baseName(dockFolder) : 'No folder'));
  $('reply-folder').title = dockFolder || 'No project folder: results stay in the run';
  $('reply-note').textContent = `Team: ${state.meta.workers.map(labelOf).join(', ')} · Broker: ${labelOf(state.meta.broker)}`;

  const mode = $('reply-mode');
  mode.textContent = d.approval ? 'Approve the plan above, or type what to change' : waiting ? 'The broker is waiting for your answer' : busy ? 'The team is working' : '';
  mode.className = `meta-note live${waiting ? ' ask' : ''}`;
  box.placeholder = waiting ? 'Answer the broker…' : busy ? 'The team is working. You can already write your next message.' : 'Ask a follow-up or give the team its next task…';
  $('reply-send').disabled = busy;
  $('reply-send').hidden = busy && !waiting;
  $('reply-stop').hidden = !(busy || waiting || d.approval);
  $('reply-send').title = waiting ? 'Send your answer (Enter)' : 'Send (Enter)';
}

// The reply box's permission choice (Plan / Auto / Bypass) as the server's two settings, and back again.
function replyAccess() {
  const v = $('reply-perm').value;
  return { mode: v === 'full' ? 'full' : v === 'readonly' ? 'readonly' : 'auto', planFirst: v === 'plan' };
}
function showReplyAccess(meta) {
  const sel = $('reply-perm');
  sel.querySelector('option[value="readonly"]')?.remove();
  if (meta.mode === 'readonly' && !meta.planFirst) sel.append(el('option', { value: 'readonly' }, 'Read-only')); // keep a read-only thread read-only
  sel.value = meta.planFirst ? 'plan' : meta.mode === 'full' ? 'full' : meta.mode === 'readonly' ? 'readonly' : 'auto';
}

async function sendReply() {
  const box = $('reply-text');
  $('reply-error').textContent = '';
  let text = '';
  try { text = composeText('reply-text'); } catch (err) { $('reply-error').textContent = err.message; return; }
  if (!text) return;
  const turns = groupTurns();
  const d = TeamStage.deriveTurn(turns[turns.length - 1].events, turnCtx());
  if (d.status === 'running') return;
  const base = `/api/runs/${encodeURIComponent(state.runId)}`;
  try {
    if (d.approval) {
      // Typing instead of clicking Approve means "change the plan": reject it, then send your text as the next message.
      await post(`${base}/plan`, { approve: false });
      for (let i = 0; i < 12; i++) {
        try { await post(`${base}/messages`, { message: text }); break; } catch (err) { if (i === 11) throw err; await new Promise((r) => setTimeout(r, 300)); }
      }
    }
    else if (d.status === 'waiting') await post(`${base}/reply`, { answer: text });
    else {
      const once = window.Composer?.takeOnce?.();
      await post(`${base}/messages`, { message: text, ...replyAccess(), ...(once ? { modeOnce: once } : {}) });
      Object.assign(state.meta, replyAccess());
    }
    composeDone('reply-text', text);
    state.forceScroll = true;
    ensureSocket();
  } catch (err) {
    $('reply-error').textContent = err.message;
  }
}

async function stopRun() {
  if (!state.runId) return;
  try { await post(`/api/runs/${encodeURIComponent(state.runId)}/stop`, {}); } catch (err) { $('reply-error').textContent = err.message; }
}
$('reply-stop').addEventListener('click', stopRun);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('reply-stop').hidden || !$('thread') || $('thread').hidden) return;
  if (!$('folder-modal').hidden || !$('sched-modal').hidden || document.querySelector('.compose-pop:not([hidden])')) return;
  stopRun();
});

// ---- browser notifications (only while the tab is in the background)
function notifyUser(ev) {
  if (!state.notify || !document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  const title = state.meta?.title || state.meta?.task || 'Delta';
  const body = ev.type === 'needs_human' ? 'The broker has a question for you.' : ev.type === 'plan_approval' ? 'A plan is waiting for your approval.' : ev.status === 'completed' ? 'The team finished.' : ev.status === 'stopped' ? 'The task was stopped.' : 'The task ended with a problem.';
  const n = new Notification(title, { body, tag: state.runId });
  n.onclick = () => { window.focus(); n.close(); };
}
function renderNotifyBtn() {
  const on = state.notify && 'Notification' in window && Notification.permission === 'granted';
  $('notify-btn').textContent = on ? '🔔 Notifications on' : '🔔 Notifications';
  $('notify-btn').hidden = !('Notification' in window);
}
$('notify-btn').addEventListener('click', async () => {
  if (state.notify) { state.notify = false; store.set('ad.notify', false); renderNotifyBtn(); return; }
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  state.notify = perm === 'granted';
  store.set('ad.notify', state.notify);
  renderNotifyBtn();
});
renderNotifyBtn();

$('reply-send').addEventListener('click', sendReply);
$('reply-text').addEventListener('input', () => autoGrow($('reply-text')));
$('reply-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendReply(); }
});

// ============================================================ boot
loadAgents().then(checkSavedFolder);
loadRuns();
task.focus();
