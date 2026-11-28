// The right-hand panel: Terminals (what each agent is running), Changes (diffs), Files (browse the
// project folder) and Team (what the broker knows about its agents). Loaded after app.js and uses its
// helpers ($, el, api, post, state, store, labelOf, baseName). Agent output is inserted as text only.

Object.assign(state, {
  pane: { open: store.get('ad.pane.open', false), tab: ['terminals', 'changes', 'files', 'git', 'preview'].includes(store.get('ad.pane.tab', 'terminals')) ? store.get('ad.pane.tab', 'terminals') : 'terminals', autoOpened: false, userClosed: false, maximized: false, dock: 'right', sizes: store.get('ad.pane.sizes2', {}), terminalView: 'terminal' },
  term: { els: new Map(), key: '' },
  diffs: new Map(), // "<runId>:<diffFile>" -> data | 'loading' | 'error'
  openDiffs: new Set(),
  files: newFilesState(),
  knowledge: { data: null, loading: false, refreshing: false, report: [], error: '' },
});

const PANE_TITLES = { terminals: 'Terminals', changes: 'Changes', files: 'Files', git: 'Git', shell: 'Shell', preview: 'Preview', project: 'Project', team: 'Team knowledge' };

// ------------------------------------------------------------------ open / close

function openPane(tab, { output = false } = {}) {
  if (!(tab in PANE_TITLES)) return;
  if (tab === 'terminals') state.pane.terminalView = output ? 'output' : 'terminal';
  state.pane.open = true;
  state.pane.tab = tab;
  store.set('ad.pane.open', true);
  store.set('ad.pane.tab', tab);
  if (tab === 'files') loadFiles();
  if (tab === 'team') loadKnowledge();
  if (tab === 'git') loadGit();
  if (tab === 'project') loadProject();
  renderPane();
}
function closePane() {
  state.pane.open = false;
  state.pane.maximized = false;
  state.pane.userClosed = true;
  store.set('ad.pane.open', false);
  renderPane();
}
/** When a message starts, show the terminals once so the work is visible; never fight a manual close. */
function maybeAutoOpenPane() {
  if (state.pane.userClosed || state.pane.autoOpened) return;
  state.pane.autoOpened = true;
  if (!state.pane.open) openPane('terminals', { output: true });
}
function resetPane() {
  state.term.els.clear();
  state.term.key = '';
  $('panel-terminals').replaceChildren();
  state.pane.maximized = false;
  state.pane.autoOpened = false;
  state.pane.userClosed = false;
  state.files = newFilesState();
  delete $('panel-files').dataset.ready;
  state.openDiffs.clear();
}

document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => {
  if (state.pane.open && state.pane.tab === b.dataset.tab) closePane(); else { state.pane.userClosed = false; openPane(b.dataset.tab); }
}));
$('pane-close').addEventListener('click', closePane);
// Team knowledge lives in the sidebar (Chat only), not in the top tool bar.
$('team-link').addEventListener('click', () => {
  if (state.pane.open && state.pane.tab === 'team') closePane(); else { state.pane.userClosed = false; openPane('team'); }
});

// The same splitter interaction as Cowork, shared by every task tool. Dimensions are
// remembered per tool; viewport constraints never overwrite the user's preferred size.
const paneBody = $('pane').parentElement;
const paneSplit = $('pane-split');
const paneClamp = (n, min, max) => Math.max(min, Math.min(max, n));
function paneBounds() {
  const below = state.pane.dock === 'bottom';
  const rect = paneBody.getBoundingClientRect();
  const total = below ? rect.height : rect.width;
  const min = Math.min(below ? 180 : 280, total * .55);
  const max = Math.max(min, total - (below ? 150 : 300) - 10);
  return { below, rect, min, max };
}
function preferredPaneSize() {
  const { below, rect } = paneBounds();
  return state.pane.sizes[state.pane.tab]?.[below ? 'height' : 'width'] || (below ? rect.height * .46 : 380);
}
function applyPaneSize() {
  const { below, min, max } = paneBounds();
  const size = Math.round(paneClamp(preferredPaneSize(), min, max));
  paneBody.style.setProperty('--task-pane-size', `${size}px`);
  paneSplit.setAttribute('aria-orientation', below ? 'horizontal' : 'vertical');
  paneSplit.setAttribute('aria-valuemin', String(Math.round(min)));
  paneSplit.setAttribute('aria-valuemax', String(Math.round(max)));
  paneSplit.setAttribute('aria-valuenow', String(size));
  paneSplit.setAttribute('aria-valuetext', `${size} pixels ${below ? 'high' : 'wide'}`);
}
function sizePane(size) {
  const { below, min, max } = paneBounds();
  const prefs = state.pane.sizes[state.pane.tab] ||= {};
  prefs[below ? 'height' : 'width'] = paneClamp(size, min, max);
  store.set('ad.pane.sizes2', state.pane.sizes);
  applyPaneSize();
}
function resetPaneSize() {
  delete state.pane.sizes[state.pane.tab];
  store.set('ad.pane.sizes2', state.pane.sizes);
  applyPaneSize();
}
/** Pointer capture keeps dragging across terminal canvases and preview frames. */
function taskDivider(handle, { move, key, reset }) {
  let pointer = null;
  function finish(e) {
    if (pointer === null || (e?.pointerId != null && e.pointerId !== pointer)) return;
    const id = pointer; pointer = null;
    handle.classList.remove('active');
    paneBody.classList.remove('task-resizing');
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
  }
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || pointer !== null) return;
    e.preventDefault(); pointer = e.pointerId;
    handle.focus(); handle.setPointerCapture(pointer);
    handle.classList.add('active'); paneBody.classList.add('task-resizing');
  });
  handle.addEventListener('pointermove', (e) => { if (e.pointerId === pointer) move(e); });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(event, finish);
  addEventListener('blur', () => finish());
  handle.addEventListener('keydown', (e) => {
    if (e.key === 'Home') { e.preventDefault(); reset(); }
    else if (key(e.key, e.shiftKey ? 80 : 24)) e.preventDefault();
  });
  handle.addEventListener('dblclick', reset);
}
taskDivider(paneSplit, {
  move: (e) => { const { below, rect } = paneBounds(); sizePane(below ? rect.bottom - e.clientY : rect.right - e.clientX); },
  key: (k, step) => {
    const { below } = paneBounds();
    if (k !== (below ? 'ArrowUp' : 'ArrowLeft') && k !== (below ? 'ArrowDown' : 'ArrowRight')) return false;
    sizePane(Number(paneSplit.getAttribute('aria-valuenow')) + (k === (below ? 'ArrowUp' : 'ArrowLeft') ? step : -step)); return true;
  },
  reset: resetPaneSize,
});
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !state.pane.open || document.body.classList.contains('space-terms') || document.querySelector('.modal:not([hidden])')) return;
  if (state.pane.maximized) { state.pane.maximized = false; renderPane(); }
  else { closePane(); document.querySelector(`.tool[data-tab="${state.pane.tab}"]`)?.focus(); }
});
new ResizeObserver(applyPaneSize).observe(paneBody);

function renderPane() {
  const { open, tab } = state.pane;
  if (!(tab in PANE_TITLES)) { state.pane.tab = 'terminals'; return renderPane(); }
  $('pane').hidden = !open;
  document.querySelector('.layout').classList.toggle('pane-open', open);
  $('pane').classList.toggle('wide', open && tab === 'files');
  $('pane').classList.toggle('mid', open && (tab === 'shell' || tab === 'preview'));
  paneBody.classList.toggle('task-pane-bottom', state.pane.dock === 'bottom');
  paneBody.classList.toggle('task-pane-max', open && state.pane.maximized);
  paneSplit.hidden = !open || state.pane.maximized;
  const folder = state.meta?.folder || '';
  $('pane-folder').textContent = folder ? baseName(folder) : '';
  $('pane-folder').title = folder;
  applyPaneSize();
  $('team-link').setAttribute('aria-pressed', String(open && tab === 'team'));
  document.querySelectorAll('.tool').forEach((b) => {
    const on = open && b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  if (!open) return;
  $('pane-title').textContent = PANE_TITLES[tab];
  for (const t of Object.keys(PANE_TITLES)) $(`panel-${t}`).hidden = t !== tab;
  if (tab === 'terminals') renderTerminals();
  else if (tab === 'changes') renderChanges();
  else if (tab === 'git') renderGit();
  else if (tab === 'shell') renderShell();
  else if (tab === 'preview') renderPreview();
  else if (tab === 'project') renderProject();
  else if (tab === 'team') renderTeam();
  else if (tab === 'files') {
    // Agents change files while they work: reload the listing when new changes were reported.
    const stamp = state.events.filter((e) => e.type === 'project_changes' || e.type === 'run_done').length;
    if (stamp !== state.files.stamp && state.meta) loadFiles();
    else renderFilesPanel();
  }
}

// ------------------------------------------------------------------ terminals

const LINE_CAP = 700;
const lineKind = (t) => (
  /^\$ /.test(t) ? 'cmd' : /^(⏺|⏵)/.test(t) ? 'tool' : /^\s+⎿/.test(t) ? 'result'
    : /^✓/.test(t) ? 'ok' : /^(✗|⚠)/.test(t) ? 'bad' : /^↻/.test(t) ? 'warn' : /^#/.test(t) ? 'meta' : /^— message/.test(t) ? 'sep' : 'out'
);

/** Turn the raw term events into one lane per terminal: the broker's own, then one per worker agent. */
function buildLanes() {
  const lanes = new Map();
  const ensure = (key) => {
    if (!lanes.has(key)) lanes.set(key, { key, lines: [], dropped: 0, running: false, last: null });
    return lanes.get(key);
  };
  const push = (lane, kind, text) => {
    lane.lines.push({ k: kind, t: text });
    if (lane.lines.length > LINE_CAP) { lane.lines.shift(); lane.dropped++; }
  };
  ensure('broker');
  for (const w of state.meta?.workers || []) ensure(w);

  for (const ev of state.events) {
    if (ev.type === 'turn_start' && (ev.turn || 1) > 1) {
      for (const l of lanes.values()) if (l.lines.length) push(l, 'sep', `— message ${ev.turn} —`);
      continue;
    }
    if (ev.type === 'term_start') {
      const l = ensure(ev.lane);
      l.running = true;
      l.last = { role: ev.role, title: ev.title, model: ev.model, effort: ev.effort, mode: ev.mode, agent: ev.agent };
      push(l, 'cmd', `$ ${ev.cmd || ev.message}`);
      push(l, 'meta', `# ${ev.role}${ev.title ? ` · ${ev.title}` : ''}`);
    } else if (ev.type === 'term_info') {
      const l = ensure(ev.lane);
      if (l.last && ev.model) l.last.model = ev.model;
    } else if (ev.type === 'term') {
      const l = ensure(ev.lane);
      const parts = String(ev.text).split('\n');
      if (parts[parts.length - 1] === '') parts.pop();
      for (const line of parts) push(l, lineKind(line), line);
    } else if (ev.type === 'term_end') {
      const l = ensure(ev.lane);
      l.running = false;
      push(l, 'out', '');
    }
  }
  return [...lanes.values()];
}

function laneElement(lane) {
  const section = el('section', { className: 'term' });
  const head = el('header', { className: 'term-head' });
  head.append(el('span', { className: 'term-dot' }), el('div', { className: 'term-id' }, el('strong', { className: 'term-name' }), el('span', { className: 'term-sub' })), el('div', { className: 'term-badges' }));
  const body = el('pre', { className: 'term-body', tabIndex: 0 });
  body.setAttribute('role', 'log');
  section.append(head, body);
  section._n = 0;
  section._dropped = 0;
  return section;
}

function updateLane(section, lane) {
  const isBroker = lane.key === 'broker';
  const name = isBroker ? `Broker · ${labelOf(state.meta?.broker || '')}` : labelOf(lane.key);
  section.querySelector('.term-name').textContent = name;
  section.querySelector('.term-dot').className = `term-dot ${lane.running ? 'run' : lane.last ? 'done' : ''}`;
  const last = lane.last;
  section.querySelector('.term-sub').textContent = !last ? (isBroker ? 'Plans, reviews and writes the answer' : 'Waiting for a task') : `${last.role}${last.title ? ` · ${last.title}` : ''}`;
  const badges = section.querySelector('.term-badges');
  badges.replaceChildren();
  if (last) {
    for (const [label, value] of [['model', last.model], ['effort', last.effort], ['mode', last.mode]]) {
      if (!value) continue;
      const text = label === 'effort' ? `${value === 'default' ? 'default' : value} effort` : label === 'model' && value === 'default' ? 'default model' : value;
      badges.append(el('span', { className: `badge-chip ${label}`, title: label }, text));
    }
  }
  const body = section.querySelector('.term-body');
  body.dataset.empty = isBroker ? 'Waiting for your first message…' : 'Not used yet';
  body.setAttribute('aria-label', `${name} output`);

  if (lane.dropped !== section._dropped || lane.lines.length < section._n) { body.replaceChildren(); section._n = 0; section._dropped = lane.dropped; }
  const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 24;
  for (let i = section._n; i < lane.lines.length; i++) {
    body.append(el('span', { className: `ln k-${lane.lines[i].k}` }, `${lane.lines[i].t}\n`));
  }
  section._n = lane.lines.length;
  if (atBottom) body.scrollTop = body.scrollHeight;
}

function renderTerminals() {
  const root = $('panel-terminals');
  if (!root.querySelector('.task-terminal-tabs')) {
    const tabs = el('div', { className: 'task-terminal-tabs' });
    tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', 'Terminal view');
    for (const [view, title] of [['terminal', 'Terminal'], ['output', 'Agent output']]) {
      const button = el('button', { type: 'button', className: 'ws-text', onclick: () => { state.pane.terminalView = view; renderTerminals(); } }, title);
      button.dataset.view = view; tabs.append(button);
    }
    root.replaceChildren(tabs, el('div', { className: 'task-terminal-body' }), el('div', { className: 'task-agent-output' }));
    state.term.key = '';
  }
  const live = state.pane.terminalView === 'terminal';
  root.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.pane.terminalView)));
  root.querySelector('.task-terminal-body').hidden = !live;
  root.querySelector('.task-agent-output').hidden = live;
  if (live) window.TaskTerminal.mount(root.querySelector('.task-terminal-body'));
  else renderAgentOutput(root.querySelector('.task-agent-output'));
}

function renderAgentOutput(root) {
  if (!state.meta) {
    root.replaceChildren(el('p', { className: 'pane-empty' }, 'Start or open a task to see what each agent is running. The broker is on top, the agents below.'));
    state.term.key = '';
    return;
  }
  const lanes = buildLanes();
  const key = `${state.runId}|${lanes.map((l) => l.key).join(',')}`;
  let wrap = root.querySelector('.terms');
  if (!wrap || state.term.key !== key) {
    wrap = el('div', { className: 'terms' });
    for (const lane of lanes) {
      let section = state.term.els.get(`${state.runId}|${lane.key}`);
      if (!section) { section = laneElement(lane); state.term.els.set(`${state.runId}|${lane.key}`, section); }
      section.classList.toggle('is-broker', lane.key === 'broker');
      wrap.append(section);
    }
    root.replaceChildren(wrap);
    state.term.key = key;
  }
  for (const lane of lanes) updateLane(state.term.els.get(`${state.runId}|${lane.key}`), lane);
}

// ------------------------------------------------------------------ changes (diffs)

function diffEvents() {
  return state.events.filter((e) => e.type === 'project_changes' && e.diffFile).reverse();
}

async function ensureDiff(ev) {
  const key = `${state.runId}:${ev.diffFile}`;
  if (state.diffs.has(key)) return;
  state.diffs.set(key, 'loading');
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(state.runId)}/file?path=${encodeURIComponent(ev.diffFile)}`);
    state.diffs.set(key, res.ok ? JSON.parse(await res.text()) : 'error');
  } catch {
    state.diffs.set(key, 'error');
  }
  if (state.pane.open && state.pane.tab === 'changes') renderChanges();
}

function diffBlock(diff) {
  const box = el('div', { className: 'diff' });
  if (diff.note) box.append(el('p', { className: 'muted small diff-note' }, diff.note));
  if (diff.tooLarge) box.append(el('p', { className: 'muted small diff-note' }, 'The change is too large to show line by line.'));
  for (const h of diff.hunks || []) {
    box.append(el('div', { className: 'hunk-head' }, `@@ −${h.oldStart} +${h.newStart} @@`));
    for (const [t, text] of h.lines) {
      box.append(el('div', { className: `dl ${t === '+' ? 'add' : t === '-' ? 'del' : 'ctx'}` }, el('b', {}, t === ' ' ? '' : t === '-' ? '−' : '+'), text || ' '));
    }
  }
  if (diff.truncated) box.append(el('p', { className: 'muted small diff-note' }, 'Long diff shortened.'));
  if (!diff.hunks?.length && !diff.note && !diff.tooLarge) box.append(el('p', { className: 'muted small diff-note' }, 'No visible line changes.'));
  return box;
}

function renderChanges() {
  const root = $('panel-changes');
  root.replaceChildren();
  if (!state.meta) { root.append(el('p', { className: 'pane-empty' }, 'Open a task to see what the agents changed.')); return; }
  if (!state.meta.folder) {
    root.append(el('p', { className: 'pane-empty' }, 'This task has no project folder, so there are no file changes to show. Pick a folder when you start a task and the agents’ edits appear here as diffs.'));
    return;
  }
  const evs = diffEvents();
  if (!evs.length) { root.append(el('p', { className: 'pane-empty' }, 'No file changes yet. When the agents change files in your folder, you will see them here.')); return; }

  for (const ev of evs) {
    ensureDiff(ev);
    const data = state.diffs.get(`${state.runId}:${ev.diffFile}`);
    const section = el('section', { className: 'changes-turn' });
    const turnNo = ev.turn || 1;
    const reverted = revertedFiles(turnNo);
    const head = el('div', { className: 'changes-head' }, el('h4', {}, `Message ${turnNo}`));
    section.append(head);
    if (!data || data === 'loading') { section.append(el('p', { className: 'muted small' }, 'Loading…')); root.append(section); continue; }
    if (data === 'error') { section.append(el('p', { className: 'muted small' }, 'Could not load the changes for this message.')); root.append(section); continue; }
    if (!data.diffs.length) section.append(el('p', { className: 'muted small' }, 'The agents did not change any files.'));
    else if (reverted.size < data.diffs.length) {
      head.append(el('button', { type: 'button', className: 'mini danger-btn', title: 'Put every file from this message back as it was before', onclick: () => undoChanges(turnNo, '') }, 'Undo this message'));
    }
    for (const d of data.diffs) {
      const key = `${state.runId}:${ev.diffFile}:${d.file}`;
      const details = el('details', { className: `file-diff ${d.status}` });
      details.open = state.openDiffs.has(key);
      details.addEventListener('toggle', () => { if (details.open) state.openDiffs.add(key); else state.openDiffs.delete(key); });
      const glyph = d.status === 'created' ? '+' : d.status === 'deleted' ? '−' : '~';
      details.append(el('summary', {},
        el('b', { className: 'glyph' }, glyph), el('span', { className: 'fname' }, d.file),
        el('span', { className: 'counts' }, el('i', { className: 'plus' }, `+${d.additions}`), ' ', el('i', { className: 'minus' }, `−${d.deletions}`))));
      if (reverted.has(d.file)) { details.classList.add('is-reverted'); details.querySelector('.fname').append(el('em', { className: 'reverted-tag' }, 'undone')); }
      details.append(diffBlock(d));
      if (!reverted.has(d.file)) details.append(el('div', { className: 'diff-actions' }, el('button', { type: 'button', className: 'mini', onclick: () => undoChanges(turnNo, d.file) }, d.status === 'created' ? 'Discard new file' : 'Discard this change')));
      section.append(details);
    }
    root.append(section);
  }
}

/** Files already undone for a message (recorded as 'reverted' events). */
function revertedFiles(turn) {
  const set = new Set();
  for (const e of state.events) if (e.type === 'reverted' && e.revertedTurn === turn) for (const f of e.files) set.add(f);
  return set;
}
async function undoChanges(turn, file) {
  const what = file ? `Discard your agents' change to ${file}?` : 'Put every file from this message back as it was?';
  if (!confirm(`${what}\nThis edits the files in your project folder.`)) return;
  try {
    const out = await post(`/api/runs/${encodeURIComponent(state.runId)}/revert`, { turn, file });
    if (out.failed?.length) alert(`Some files could not be restored:\n${out.failed.join('\n')}`);
  } catch (err) { alert(err.message); }
}

// ------------------------------------------------------------------ files
// An editor-style browser: the open file (with line numbers) on the left, a collapsible folder tree
// with a filter box on the right. Folders load lazily; the filter searches a flat list of every file.

const runApi = (suffix) => `/api/runs/${encodeURIComponent(state.runId)}/${suffix}`;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg)$/i;
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);
const FILE_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5"/></svg>';
const CHEV = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

function newFilesState() {
  return { dirs: new Map(), expanded: new Set(['']), file: null, preview: false, error: '', filter: '', flat: null, flatLoading: false, stamp: -1 };
}
const changeStamp = () => state.events.filter((e) => e.type === 'project_changes' || e.type === 'run_done').length;

async function loadDir(rel) {
  const files = state.files;
  try {
    const data = await api(`${runApi('project')}?path=${encodeURIComponent(rel)}`);
    files.dirs.set(rel, data.entries);
    files.error = '';
  } catch (err) {
    files.error = err.message;
  }
}
/** (Re)load the root and every expanded folder, e.g. when the agents changed files. */
async function loadFiles() {
  const f = state.files;
  if (!state.meta) { renderFilesPanel(); return; }
  f.stamp = changeStamp();
  f.flat = null;
  await Promise.all([...f.expanded].map(loadDir));
  renderFilesPanel();
  if (f.filter) loadFlat();
}
async function toggleDir(rel) {
  const f = state.files;
  if (f.expanded.has(rel)) f.expanded.delete(rel);
  else { f.expanded.add(rel); if (!f.dirs.has(rel)) { renderTree(); await loadDir(rel); } }
  renderTree();
}
async function loadFlat() {
  const f = state.files;
  if (f.flat || f.flatLoading || !state.meta) return;
  f.flatLoading = true;
  try { f.flat = (await api(runApi('project/tree'))).files; } catch (err) { f.error = err.message; }
  f.flatLoading = false;
  renderTree();
}

async function openFile(rel) {
  const f = state.files;
  f.preview = false;
  f.error = '';
  const name = rel.split('/').pop();
  f.file = { name, path: rel, loading: true };
  renderViewer(); renderTree();
  if (IMAGE_EXT.test(name)) f.file = { name, path: rel, image: true };
  else {
    try { f.file = await api(`${runApi('project/file')}?path=${encodeURIComponent(rel)}`); } catch (err) { f.file = { name, path: rel, error: err.message }; }
  }
  renderViewer();
}

// ---- tiny syntax highlighter (text only; never innerHTML)
const KW = {
  js: 'const let var function return if else for while do switch case break continue new class extends import export from default async await try catch finally throw typeof instanceof in of this null undefined true false static super yield void delete interface type enum implements public private readonly',
  py: 'def class return if elif else for while import from as with try except finally raise lambda None True False and or not in is pass break continue yield async await global self',
  sh: 'if then else fi for do done while case esac function in echo export cd ls cat rm mkdir git npm node',
  css: '', json: 'true false null', html: 'var let const function return if else for while new this true false null undefined',
};
const LANG = { js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js', json: 'json', css: 'css', scss: 'css', html: 'html', htm: 'html', vue: 'html', svg: 'html', xml: 'html', py: 'py', sh: 'sh', zsh: 'sh', bash: 'sh', yml: 'sh', yaml: 'sh', env: 'sh', toml: 'sh' };
const regexCache = new Map();
function highlightRegex(lang) {
  if (regexCache.has(lang)) return regexCache.get(lang);
  const kw = (KW[lang] || '').split(' ').filter(Boolean);
  const parts = [];
  if (lang === 'py' || lang === 'sh') parts.push(['c', '#[^\\n]*']);
  else if (lang === 'css') parts.push(['c', '\\/\\*[\\s\\S]*?\\*\\/']);
  else parts.push(['c', '\\/\\*[\\s\\S]*?\\*\\/|<!--[\\s\\S]*?-->|(?<![:"\'\\w])\\/\\/[^\\n]*']);
  parts.push(['s', '"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\.|[^`\\\\])*`']);
  if (lang === 'html') parts.push(['t', '<\\/?[A-Za-z][\\w-]*|\\/?>']);
  if (kw.length) parts.push(['k', `\\b(?:${kw.join('|')})\\b`]);
  parts.push(['n', '\\b\\d+(?:\\.\\d+)?\\b'], ['f', '\\b[A-Za-z_$][\\w$]*(?=\\()']);
  const re = new RegExp(parts.map(([, r]) => `(${r})`).join('|'), 'g');
  const out = { re, classes: parts.map(([c]) => c) };
  regexCache.set(lang, out);
  return out;
}
/** Returns one array of nodes per line. */
function highlightLines(text, name) {
  const lang = LANG[(name.split('.').pop() || '').toLowerCase()];
  const lines = [[]];
  const push = (str, cls) => {
    str.split('\n').forEach((piece, i) => {
      if (i) lines.push([]);
      if (piece) lines[lines.length - 1].push(cls ? el('span', { className: `tk-${cls}` }, piece) : document.createTextNode(piece));
    });
  };
  if (!lang || text.length > 200_000) { push(text, ''); return lines; }
  const { re, classes } = highlightRegex(lang);
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) push(text.slice(last, m.index), '');
    push(m[0], classes[m.findIndex((v, i) => i > 0 && v !== undefined) - 1]);
    last = m.index + m[0].length;
  }
  push(text.slice(last), '');
  return lines;
}

// ---- rendering
function renderFilesPanel() {
  const root = $('panel-files');
  if (!state.meta) { root.replaceChildren(el('p', { className: 'pane-empty' }, 'Open a task to browse its project folder.')); delete root.dataset.ready; return; }
  if (!root.dataset.ready) {
    root.replaceChildren();
    const viewer = el('div', { className: 'ide-viewer', id: 'ide-viewer' });
    const filter = el('input', { type: 'search', className: 'ide-filter', placeholder: 'Filter files…', 'aria-label': 'Filter files', spellcheck: false, autocomplete: 'off' });
    filter.addEventListener('input', () => { state.files.filter = filter.value.trim(); if (state.files.filter) loadFlat(); renderTree(); });
    const refresh = el('button', { type: 'button', className: 'icon-btn ide-refresh', title: 'Reload files', 'aria-label': 'Reload files', onclick: loadFiles }, '↻');
    const tree = el('nav', { className: 'ide-tree', id: 'ide-tree', 'aria-label': 'Project files' });
    const split = el('div', { className: 'task-split task-file-split', tabIndex: 0, title: 'Drag to resize file list · arrow keys to adjust · double-click to reset' });
    split.setAttribute('role', 'separator'); split.setAttribute('aria-label', 'Resize file list');
    let sizes = store.get('ad.task-tree', { width: 220, height: 180 });
    const bounds = () => {
      const mobile = matchMedia('(max-width: 760px)').matches;
      const rect = root.getBoundingClientRect();
      const min = mobile ? 100 : 140;
      return { mobile, rect, min, max: Math.max(min, (mobile ? rect.height : rect.width) * .6), dim: mobile ? 'height' : 'width' };
    };
    const apply = () => {
      const { mobile, min, max, dim } = bounds();
      const value = paneClamp(sizes[dim], min, max);
      root.style.setProperty(`--task-tree-${mobile ? 'height' : 'size'}`, `${value}px`);
      split.setAttribute('aria-orientation', mobile ? 'horizontal' : 'vertical');
      split.setAttribute('aria-valuemin', String(Math.round(min))); split.setAttribute('aria-valuemax', String(Math.round(max))); split.setAttribute('aria-valuenow', String(Math.round(value)));
    };
    const setSize = (n) => { const { dim, min, max } = bounds(); sizes[dim] = paneClamp(n, min, max); store.set('ad.task-tree', sizes); apply(); };
    taskDivider(split, {
      move: (e) => { const { mobile, rect } = bounds(); setSize(mobile ? e.clientY - rect.top : rect.right - e.clientX); },
      key: (k, step) => {
        const { mobile, dim } = bounds();
        const grow = mobile ? 'ArrowDown' : 'ArrowLeft'; const shrink = mobile ? 'ArrowUp' : 'ArrowRight';
        if (k !== grow && k !== shrink) return false;
        setSize(sizes[dim] + (k === grow ? step : -step)); return true;
      },
      reset: () => { sizes = { width: 220, height: 180 }; store.set('ad.task-tree', sizes); apply(); },
    });
    root.append(viewer, split, el('div', { className: 'ide-side' }, el('div', { className: 'ide-side-head' }, filter, refresh), tree));
    // The panel is rebuilt when changing task, so disconnect its observer first.
    root._treeObserver?.disconnect();
    root._treeObserver = new ResizeObserver(apply); root._treeObserver.observe(root); apply();
    root.dataset.ready = '1';
  }
  renderViewer();
  renderTree();
}

function renderViewer() {
  const box = $('ide-viewer');
  if (!box) return;
  const f = state.files;
  box.replaceChildren();
  const file = f.file;
  if (!file) {
    const rootName = state.meta.folder ? baseName(state.meta.folder) : 'Run files';
    box.append(el('div', { className: 'ide-empty' }, el('strong', {}, rootName), el('span', { className: 'muted small' }, state.meta.folder ? 'Pick a file from the tree to read it here.' : 'No project folder for this task: showing the run’s own files.')));
    return;
  }
  const tab = el('div', { className: 'ide-tab' }, el('span', {}, file.name));
  tab.append(el('button', { type: 'button', className: 'ide-tab-x', title: 'Close file', 'aria-label': 'Close file', onclick: () => { f.file = null; renderViewer(); renderTree(); } }, '×'));
  const bar = el('div', { className: 'ide-bar' }, tab, el('span', { className: 'spacer' }));
  if (/\.html?$/i.test(file.name) && file.text != null) bar.append(el('button', { type: 'button', className: 'mini', onclick: () => { f.preview = !f.preview; renderViewer(); } }, f.preview ? 'Show code' : 'Preview'));
  box.append(bar);
  box.append(el('div', { className: 'ide-path', title: file.path }, `${file.path.split('/').join(' / ')}${file.size != null ? `  ·  ${fmtSize(file.size)}` : ''}`));
  if (file.loading) { box.append(el('p', { className: 'pane-empty' }, 'Loading…')); return; }
  if (file.error) { box.append(el('p', { className: 'muted pane-note' }, file.error)); return; }
  if (file.image) { box.append(el('div', { className: 'ide-scroll' }, el('img', { className: 'file-image', alt: file.name, src: `${runApi('project/raw')}?path=${encodeURIComponent(file.path)}` }))); return; }
  if (f.preview) {
    const frame = el('iframe', { className: 'file-preview ide-frame', title: `Preview of ${file.name}` });
    frame.setAttribute('sandbox', 'allow-scripts'); // isolated: no access to the dashboard or your session
    frame.srcdoc = file.text;
    box.append(frame);
    return;
  }
  const lines = highlightLines(file.text, file.name);
  if (lines.length > 1 && !lines[lines.length - 1].length) lines.pop(); // trailing newline
  const code = el('div', { className: 'code' });
  const gutter = el('div', { className: 'code-gutter', 'aria-hidden': 'true' }, lines.map((_, i) => i + 1).join('\n'));
  const body = el('pre', { className: 'code-body' });
  lines.forEach((nodes, i) => { const row = el('div', { className: 'code-line' }, ...nodes); if (!nodes.length) row.append('​'); body.append(row); if (!i) row.id = 'code-first'; });
  code.append(gutter, body);
  box.append(el('div', { className: 'ide-scroll' }, code));
}

function renderTree() {
  const box = $('ide-tree');
  if (!box) return;
  const f = state.files;
  box.replaceChildren();
  if (f.error) box.append(el('p', { className: 'error small' }, f.error));
  const open = f.file?.path;

  if (f.filter) {
    if (!f.flat) { box.append(el('p', { className: 'ide-note' }, 'Searching…')); return; }
    const terms = f.filter.toLowerCase().split(/\s+/);
    const hits = f.flat.filter((p) => terms.every((t) => p.toLowerCase().includes(t)));
    if (!hits.length) box.append(el('p', { className: 'ide-note' }, 'No files match.'));
    for (const p of hits.slice(0, 200)) {
      const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
      const row = el('button', { type: 'button', className: `tn file${p === open ? ' active' : ''}`, title: p, onclick: () => openFile(p) }, el('span', { className: 'tn-name' }, baseName(p)), dir ? el('span', { className: 'tn-dir' }, dir) : '');
      row.insertAdjacentHTML('afterbegin', FILE_ICON); // static trusted icon markup
      box.append(row);
    }
    if (hits.length > 200) box.append(el('p', { className: 'ide-note' }, `Showing 200 of ${hits.length}. Keep typing to narrow it down.`));
    return;
  }

  const entries = f.dirs.get('');
  if (!entries) { box.append(el('p', { className: 'ide-note' }, 'Loading…')); return; }
  const walk = (rel, depth) => {
    for (const e of f.dirs.get(rel) || []) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      const isDir = e.type === 'dir';
      const isOpen = isDir && f.expanded.has(p);
      const row = el('button', { type: 'button', className: `tn ${e.type}${isOpen ? ' open' : ''}${p === open ? ' active' : ''}`, title: p, onclick: () => (isDir ? toggleDir(p) : openFile(p)) });
      row.style.paddingLeft = `${8 + depth * 14}px`;
      row.insertAdjacentHTML('afterbegin', isDir ? `<span class="tn-chev">${CHEV}</span>` : `<span class="tn-chev"></span>${FILE_ICON}`); // static trusted icon markup
      row.append(el('span', { className: 'tn-name' }, e.name));
      box.append(row);
      if (isOpen) {
        if (!f.dirs.has(p)) box.append(el('p', { className: 'ide-note', style: `padding-left:${22 + (depth + 1) * 14}px` }, 'Loading…'));
        else if (!f.dirs.get(p).length) box.append(el('p', { className: 'ide-note', style: `padding-left:${22 + (depth + 1) * 14}px` }, 'Empty'));
        else walk(p, depth + 1);
      }
    }
  };
  if (!entries.length) box.append(el('p', { className: 'ide-note' }, 'This folder is empty.'));
  walk('', 0);
}

// ------------------------------------------------------------------ team knowledge

async function loadKnowledge() {
  const k = state.knowledge;
  if (k.loading) return;
  k.loading = true;
  k.error = '';
  try { k.data = await api('/api/knowledge'); } catch (err) { k.error = err.message; }
  k.loading = false;
  renderTeam();
}

async function refreshKnowledgeNow() {
  const k = state.knowledge;
  k.refreshing = true;
  k.report = [];
  k.error = '';
  renderTeam();
  try {
    const out = await post('/api/knowledge/refresh', {});
    k.data = out;
    k.report = out.report || [];
  } catch (err) {
    k.error = err.message;
  }
  k.refreshing = false;
  renderTeam();
}

function renderTeam() {
  const root = $('panel-team');
  root.replaceChildren();
  const k = state.knowledge;
  const intro = el('div', { className: 'team-intro' });
  intro.append(el('p', { className: 'muted small' }, 'This is what the broker knows about its agents and reads before it plans: which models exist, what each is good at, and which effort levels they accept. It is saved on your computer and used for every task.'));
  const row = el('div', { className: 'team-actions' });
  const btn = el('button', { type: 'button', className: 'primary', disabled: k.refreshing }, k.refreshing ? 'Reading official sources…' : 'Refresh from official sources');
  btn.addEventListener('click', refreshKnowledgeNow);
  row.append(btn, el('span', { className: 'muted small' }, k.data?.updatedAt ? `Last refreshed ${new Date(k.data.updatedAt).toLocaleString()}` : 'Not refreshed yet'));
  intro.append(row);
  if (state.meta) intro.append(el('p', { className: 'small' }, state.meta.autoModels === false ? 'In this task the broker uses each agent’s default model.' : 'In this task the broker chooses each agent’s model and effort.'));
  if (k.report.length) intro.append(el('ul', { className: 'report' }, ...k.report.map((r) => el('li', {}, r))));
  if (k.error) intro.append(el('p', { className: 'error' }, k.error));
  root.append(intro);

  if (!k.data) { root.append(el('p', { className: 'pane-empty' }, k.loading ? 'Loading…' : 'Nothing loaded yet.')); return; }
  for (const [id, a] of Object.entries(k.data.agents)) {
    const card = el('section', { className: 'agent-card' });
    card.append(el('h4', {}, a.label, el('span', { className: `kind ${a.kind}` }, a.kind === 'cli' ? 'subscription' : 'API')));
    card.append(el('p', { className: `source small ${a.verified ? 'ok' : 'warn'}` }, `${a.verified ? '✓ ' : '! '}${a.source}`));
    if (a.canSetEffort) card.append(el('p', { className: 'small muted' }, `Effort levels: ${a.efforts.join(', ')}`));
    for (const m of a.models) {
      const line = el('div', { className: 'model' });
      line.append(el('div', { className: 'model-top' }, el('strong', {}, m.label || m.id), el('code', {}, m.id), m.id === a.defaultModel ? el('span', { className: 'badge-chip' }, 'default') : '', m.speed ? el('span', { className: 'muted small' }, m.speed) : ''));
      if (m.description) line.append(el('p', { className: 'small muted' }, m.description));
      if (m.best_for?.length) line.append(el('div', { className: 'chips-row' }, ...m.best_for.map((b) => el('span', { className: 'badge-chip' }, b))));
      if (m.efforts?.length && a.kind === 'cli' && id === 'codex') line.append(el('p', { className: 'small muted' }, `Efforts: ${m.efforts.join(', ')}`));
      card.append(line);
    }
    root.append(card);
  }
  if (k.data.notes?.length) root.append(el('p', { className: 'small muted pane-note' }, ...k.data.notes));
}

// Keep the Team tab reasonably fresh when it is opened from the toolbar without a thread.
// tools.js defines the other renderers; restore panels after all scripts have loaded.
document.addEventListener('DOMContentLoaded', renderPane, { once: true });
