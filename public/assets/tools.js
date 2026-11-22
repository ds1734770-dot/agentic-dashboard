// Extra side panels (Git, Shell + tests, Preview, Project) and the Schedules dialog.
// Loaded after pane.js; uses its helpers ($, el, api, post, state, baseName, runApi). Text only, never innerHTML.

const runBase = () => `/api/runs/${encodeURIComponent(state.runId)}`;
const noFolder = (root, what) => {
  root.replaceChildren(el('p', { className: 'pane-empty' }, state.meta ? `This task has no project folder, so there is nothing to ${what}. Pick a folder when you start a task.` : `Open a task to ${what}.`));
};
const fmtNum = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n || 0));

// ------------------------------------------------------------------ git
const gitState = { data: null, error: '', busy: false, note: '', runId: null };

async function loadGit() {
  if (!state.meta?.folder) return renderGit();
  if (gitState.runId !== state.runId) gitState.data = null;
  gitState.runId = state.runId;
  try { gitState.data = await api(`${runBase()}/git`); gitState.error = ''; } catch (err) { gitState.error = err.message; }
  renderGit();
}
async function gitAction(path, body, okNote) {
  gitState.busy = true; gitState.error = ''; gitState.note = '';
  renderGit();
  try { const out = await post(`${runBase()}/git/${path}`, body); gitState.note = okNote(out); } catch (err) { gitState.error = err.message; }
  gitState.busy = false;
  await loadGit();
}

function renderGit() {
  const root = $('panel-git');
  if (!state.meta?.folder) return noFolder(root, 'use git with');
  if (gitState.runId !== state.runId || !gitState.data) {
    root.replaceChildren(el('p', { className: 'pane-empty' }, gitState.error || 'Loading…'));
    if (gitState.runId !== state.runId) loadGit();
    return;
  }
  const g = gitState.data;
  root.replaceChildren();
  if (!g.isRepo) {
    root.append(el('p', { className: 'pane-empty' }, 'This folder is not a git repository, so changes are hard to undo. Run `git init` in it to enable commits, branches and worktrees. (The Changes tab can still undo each message.)'));
    return;
  }
  const head = el('div', { className: 'git-head' }, el('strong', {}, `⎇ ${g.branch}`));
  if (g.hasUpstream) head.append(el('span', { className: 'muted small' }, `${g.ahead} ahead · ${g.behind} behind`));
  head.append(el('button', { type: 'button', className: 'mini spacer-left', onclick: loadGit }, 'Refresh'));
  root.append(head);
  if (g.worktreeOf) {
    root.append(el('p', { className: 'git-note' }, `This task works in an isolated worktree on branch ${g.runBranch}, so ${baseName(g.worktreeOf)} is untouched. To bring the work in, commit here, then run: `, el('code', {}, `git -C "${g.worktreeOf}" merge ${g.runBranch}`)));
  }
  if (gitState.error) root.append(el('p', { className: 'error' }, gitState.error));
  if (gitState.note) root.append(el('p', { className: 'ok-note' }, gitState.note));

  root.append(el('h4', { className: 'sec' }, `Changes (${g.files.length})`));
  if (!g.files.length) root.append(el('p', { className: 'muted small' }, 'Working tree is clean.'));
  const list = el('ul', { className: 'git-files' });
  for (const f of g.files) list.append(el('li', {}, el('b', { className: `gc gc-${f.code[0]}` }, f.code), el('span', {}, f.file)));
  root.append(list);

  const msg = el('input', { type: 'text', placeholder: 'Commit message (leave empty and the broker writes one)', 'aria-label': 'Commit message', maxLength: 500 });
  const commit = el('button', { type: 'button', className: 'primary', disabled: gitState.busy || !g.files.length }, gitState.busy ? 'Working…' : 'Commit all');
  commit.addEventListener('click', () => gitAction('commit', { message: msg.value }, (o) => `Committed: ${o.message.split('\n')[0]}`));
  msg.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit.click(); });
  root.append(el('h4', { className: 'sec' }, 'Commit'), el('div', { className: 'git-row' }, msg, commit));

  const br = el('input', { type: 'text', placeholder: 'new-branch-name', 'aria-label': 'New branch name' });
  const brBtn = el('button', { type: 'button', disabled: gitState.busy }, 'Create branch');
  brBtn.addEventListener('click', () => gitAction('branch', { name: br.value }, () => `Switched to a new branch ${br.value}`));
  root.append(el('h4', { className: 'sec' }, 'Branch'), el('div', { className: 'git-row' }, br, brBtn));

  const push = el('button', { type: 'button', disabled: gitState.busy || !g.hasRemote }, g.hasUpstream ? 'Push' : 'Push and set upstream');
  push.addEventListener('click', () => {
    if (!confirm(`Push branch ${g.branch} to ${g.remote}?\nThis sends your commits to the remote repository.`)) return;
    gitAction('push', {}, () => `Pushed ${g.branch}`);
  });
  root.append(el('h4', { className: 'sec' }, 'Remote'), el('div', { className: 'git-row' }, push, el('span', { className: 'muted small' }, g.hasRemote ? g.remote : 'No remote named origin')));

  if (g.log.length) {
    root.append(el('h4', { className: 'sec' }, 'Recent commits'));
    const log = el('ul', { className: 'git-log' });
    for (const c of g.log) log.append(el('li', {}, el('code', {}, c.hash), el('span', {}, c.subject), el('span', { className: 'muted small' }, c.when)));
    root.append(log);
  }
}

// ------------------------------------------------------------------ shell + tests
const shellState = { runId: null, scripts: null, out: null, input: null, quick: null, followBottom: true };

async function ensureScripts() {
  if (shellState.scripts || !state.meta?.folder) return;
  shellState.scripts = {};
  try { shellState.scripts = await api(`${runBase()}/scripts`); } catch { /* none */ }
  paintQuick();
}
async function runCommand(cmd) {
  if (!cmd.trim()) return;
  try { await post(`${runBase()}/exec`, { cmd }); } catch (err) { alert(err.message); }
}
function paintQuick() {
  const q = shellState.quick;
  if (!q) return;
  q.replaceChildren();
  const s = shellState.scripts || {};
  for (const [key, label, cmd] of [['test', 'Run tests', 'npm test'], ['build', 'Build', 'npm run build'], ['lint', 'Lint', 'npm run lint'], ['dev', 'Start dev server', `npm run ${s.dev}`]]) {
    if (s[key]) q.append(el('button', { type: 'button', className: 'mini', onclick: () => runCommand(cmd) }, label));
  }
  if (!q.children.length) q.append(el('span', { className: 'muted small' }, 'No package.json scripts found. Type any command below.'));
}

function shellRuns() {
  const runs = new Map();
  for (const e of state.events) {
    if (e.type === 'shell_start') runs.set(e.sid, { sid: e.sid, cmd: e.cmd, text: '', code: null });
    else if (e.type === 'shell_out' && runs.has(e.sid)) runs.get(e.sid).text += e.text;
    else if (e.type === 'shell_end' && runs.has(e.sid)) runs.get(e.sid).code = e.code;
  }
  return [...runs.values()];
}

function renderShell() {
  const root = $('panel-shell');
  if (!state.meta?.folder) return noFolder(root, 'run commands in');
  if (shellState.runId !== state.runId || !root.dataset.ready) {
    root.replaceChildren();
    shellState.runId = state.runId;
    shellState.scripts = null;
    const quick = el('div', { className: 'shell-quick' });
    const out = el('div', { className: 'shell-out' });
    out.addEventListener('scroll', () => { shellState.followBottom = out.scrollTop + out.clientHeight >= out.scrollHeight - 30; });
    const input = el('input', { type: 'text', className: 'shell-input', placeholder: `Run a command in ${baseName(state.meta.folder)}…`, 'aria-label': 'Shell command', spellcheck: false, autocomplete: 'off' });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      runCommand(input.value);
      input.value = '';
    });
    root.append(quick, out, el('div', { className: 'shell-line' }, el('span', { className: 'prompt' }, '$'), input));
    Object.assign(shellState, { out, input, quick });
    root.dataset.ready = '1';
    ensureScripts();
    paintQuick();
  }
  const { out } = shellState;
  const runs = shellRuns();
  const sig = runs.map((r) => `${r.sid}:${r.text.length}:${r.code}`).join('|');
  if (out.dataset.sig === sig) return;
  out.dataset.sig = sig;
  out.replaceChildren();
  if (!runs.length) out.append(el('p', { className: 'pane-empty' }, 'Run your tests, a build or any command here. Output is saved with this task. The agents work separately, so this is your own terminal in the project folder.'));
  for (const r of runs) {
    const running = r.code == null;
    const block = el('section', { className: `shell-block${running ? ' running' : r.code === 0 ? ' ok' : ' bad'}` });
    const head = el('div', { className: 'shell-cmd' }, el('code', {}, `$ ${r.cmd}`), el('span', { className: 'spacer' }),
      el('span', { className: 'shell-state' }, running ? 'running…' : r.code === 0 ? '✓ passed' : `✗ exit ${r.code}`));
    if (running) head.append(el('button', { type: 'button', className: 'mini', onclick: () => post(`${runBase()}/exec/${r.sid}/stop`, {}).catch(() => {}) }, 'Stop'));
    block.append(head, el('pre', { className: 'shell-text' }, r.text.trimEnd() || (running ? '' : '(no output)')));
    const url = (r.text.match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+\S*/) || [])[0];
    const actions = el('div', { className: 'shell-actions' });
    if (url && running) actions.append(el('button', { type: 'button', className: 'mini', onclick: () => { previewState.url = url.replace(/[)\].,]+$/, ''); openPane('preview'); } }, `Preview ${url.replace(/[)\].,]+$/, '')}`));
    if (!running && r.code !== 0 && r.code !== -1) {
      actions.append(el('button', { type: 'button', className: 'mini primary', onclick: () => fixWithTeam(r) }, 'Ask the team to fix this'));
    }
    if (actions.children.length) block.append(actions);
    out.append(block);
  }
  if (shellState.followBottom) out.scrollTop = out.scrollHeight;
}

async function fixWithTeam(r) {
  const tail = r.text.trim().split('\n').slice(-60).join('\n');
  const message = `The command \`${r.cmd}\` failed with exit code ${r.code}. Find the cause and fix it in the project, then say what you changed.\n\nOutput (last lines):\n\`\`\`\n${tail}\n\`\`\``;
  try {
    await post(`${runBase()}/messages`, { message, mode: $('reply-perm').value === 'readonly' ? 'auto' : $('reply-perm').value });
    state.forceScroll = true;
    ensureSocket();
    openPane('terminals');
  } catch (err) { alert(err.message); }
}

// ------------------------------------------------------------------ preview
const previewState = { url: '', runId: null };
function renderPreview() {
  const root = $('panel-preview');
  if (!state.meta) { root.replaceChildren(el('p', { className: 'pane-empty' }, 'Open a task to preview its app.')); return; }
  if (root.dataset.url === previewState.url && root.dataset.run === state.runId) return;
  root.dataset.url = previewState.url;
  root.dataset.run = state.runId;
  root.replaceChildren();
  const input = el('input', { type: 'text', value: previewState.url, placeholder: 'http://localhost:5173', 'aria-label': 'Address of your running app', spellcheck: false });
  const go = () => {
    let u = input.value.trim();
    if (u && !/^https?:\/\//i.test(u)) u = `http://${u}`;
    let parsed;
    try { parsed = new URL(u); } catch { return alert('That is not a valid address.'); }
    if (!['localhost', '127.0.0.1'].includes(parsed.hostname)) return alert('Only localhost addresses can be previewed here.');
    if (parsed.port === location.port || (!parsed.port && !location.port)) return alert('That is this dashboard itself. Enter the address of your own app.');
    previewState.url = parsed.href;
    renderPreview();
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  const bar = el('div', { className: 'preview-bar' }, input, el('button', { type: 'button', className: 'mini', onclick: go }, 'Open'));
  if (previewState.url) bar.append(el('a', { className: 'mini link-btn', href: previewState.url, target: '_blank', rel: 'noopener noreferrer' }, '↗'));
  root.append(bar);
  if (!previewState.url) {
    root.append(el('p', { className: 'pane-empty' }, 'Start your app (for example from the Shell tab with “Start dev server”), then enter its address here. A “Preview” button also appears in the Shell when a command prints a localhost address. For a single HTML file, use Files → Preview.'));
    return;
  }
  const frame = el('iframe', { className: 'preview-frame', title: 'Preview of your running app', src: previewState.url });
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
  root.append(frame);
}

// ------------------------------------------------------------------ project: instructions + usage
const projState = { files: null, runId: null, current: 'AGENTS.md', note: '' };
async function loadProject() {
  if (!state.meta?.folder) return renderProject();
  projState.runId = state.runId;
  try { projState.files = (await api(`${runBase()}/instructions`)).files; } catch { projState.files = null; }
  renderProject();
  paintInstructions($('panel-project').querySelector('.instr'));
}

function usageRows() {
  const by = new Map();
  const lane = new Map(); // lane -> agent id (a term belongs to one agent)
  for (const e of state.events) {
    if (!e.agent) continue;
    const key = e.agent;
    if (!by.has(key)) by.set(key, { calls: 0, ms: 0, tin: 0, tout: 0, cost: 0, known: false });
    const u = by.get(key);
    if (e.type === 'term_start') u.calls += 1;
    else if (e.type === 'term_end') u.ms += e.ms || 0;
    else if (e.type === 'term_info') {
      if (e.tokensIn || e.tokensOut) { u.tin += e.tokensIn || 0; u.tout += e.tokensOut || 0; u.known = true; }
      if (e.cost) u.cost += e.cost;
    }
    lane.set(e.lane, key);
  }
  return by;
}

function renderProject() {
  const root = $('panel-project');
  if (!state.meta) { root.replaceChildren(el('p', { className: 'pane-empty' }, 'Open a task to see its project settings and usage.')); return; }
  // Keep the text box (and what you typed) while events stream in: only rebuild the usage part.
  let usage = root.querySelector('.usage-box');
  const fresh = root.dataset.run !== state.runId;
  if (fresh) {
    root.dataset.run = state.runId;
    if (projState.runId !== state.runId) projState.files = null;
    root.replaceChildren();
    if (state.meta.folder) {
      const wrap = el('section', { className: 'instr' });
      root.append(wrap);
      paintInstructions(wrap);
    } else root.append(el('p', { className: 'muted small pane-note' }, 'No project folder: there are no project instructions to edit.'));
    usage = el('section', { className: 'usage-box' });
    root.append(usage);
  }
  paintUsage(usage);
  if (fresh && state.meta.folder && !projState.files) loadProject();
}

function paintInstructions(wrap) {
  if (!wrap) return;
  wrap.replaceChildren(el('h4', { className: 'sec' }, 'Project instructions'),
    el('p', { className: 'muted small' }, 'Claude Code reads CLAUDE.md and Codex reads AGENTS.md from the project folder on every run, and the broker reads both. Write the rules for this project once: how to run tests, code style, things to avoid.'));
  if (!projState.files) { wrap.append(el('p', { className: 'muted small' }, 'Loading…')); return; }
  const tabs = el('div', { className: 'instr-tabs' });
  const area = el('textarea', { className: 'instr-text', rows: 10, spellcheck: false, 'aria-label': 'Instructions', placeholder: 'e.g. Use npm test before finishing. Keep functions small. Never edit files in /legacy.' });
  const status = el('span', { className: 'muted small' });
  const cur = () => projState.files.find((f) => f.name === projState.current);
  for (const f of projState.files) {
    tabs.append(el('button', { type: 'button', className: `mini${f.name === projState.current ? ' on' : ''}`, onclick: () => { projState.current = f.name; paintInstructions(wrap); } }, f.name + (f.exists ? '' : ' (new)')));
  }
  area.value = cur().text;
  area.addEventListener('input', () => { cur().text = area.value; status.textContent = 'Unsaved changes'; });
  const save = el('button', { type: 'button', className: 'primary mini' }, 'Save');
  save.addEventListener('click', async () => {
    try { await api(`${runBase()}/instructions`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: projState.current, text: area.value }) }); cur().exists = true; status.textContent = 'Saved'; }
    catch (err) { status.textContent = err.message; }
  });
  wrap.append(tabs, area, el('div', { className: 'git-row' }, save, status));
}

function paintUsage(box) {
  box.replaceChildren(el('h4', { className: 'sec' }, 'Usage in this task'));
  const rows = usageRows();
  if (!rows.size) { box.append(el('p', { className: 'muted small' }, 'Nothing has run yet.')); return; }
  const table = el('table', { className: 'usage' });
  table.append(el('thead', {}, el('tr', {}, ...['Agent', 'Calls', 'Time', 'Tokens', 'Cost*'].map((h) => el('th', {}, h)))));
  const tb = el('tbody');
  const total = { calls: 0, ms: 0, tin: 0, tout: 0, cost: 0 };
  for (const [id, u] of rows) {
    for (const k of Object.keys(total)) total[k] += u[k];
    tb.append(el('tr', {}, el('td', {}, labelOf(id)), el('td', {}, String(u.calls)), el('td', {}, fmtSeconds(Math.round(u.ms / 1000))),
      el('td', {}, u.known ? `${fmtNum(u.tin)} in · ${fmtNum(u.tout)} out` : '–'), el('td', {}, u.cost ? `$${u.cost.toFixed(3)}` : '–')));
  }
  tb.append(el('tr', { className: 'total' }, el('td', {}, 'Total'), el('td', {}, String(total.calls)), el('td', {}, fmtSeconds(Math.round(total.ms / 1000))), el('td', {}, `${fmtNum(total.tin)} in · ${fmtNum(total.tout)} out`), el('td', {}, total.cost ? `$${total.cost.toFixed(3)}` : '–')));
  table.append(tb);
  box.append(table, el('p', { className: 'muted small' }, '*Claude Code reports an API-equivalent cost; on a subscription you are not billed per call, but it shows how much of your plan a run uses. Codex reports tokens only. Multi-agent runs make one call per plan, step, review and merge, so big tasks use your plan limits quickly. Older results are shortened automatically so long threads keep working.'));
}

// ------------------------------------------------------------------ schedules dialog
const schedState = { list: [] };
async function loadSchedules() {
  try { schedState.list = (await api('/api/schedules')).schedules; } catch { schedState.list = []; }
  renderSchedules();
}
function describeSchedule(s) {
  return `${s.kind === 'daily' ? `every day at ${s.at}` : `every ${s.every >= 60 && s.every % 60 === 0 ? `${s.every / 60} h` : `${s.every} min`}`} · ${s.mode === 'readonly' ? 'read-only' : s.mode === 'full' ? 'full access' : 'edits files'}${s.folder ? ` · ${baseName(s.folder)}` : ''}`;
}
function renderSchedules() {
  const list = $('sched-list');
  list.replaceChildren();
  if (!schedState.list.length) list.append(el('li', { className: 'muted small' }, 'No recurring tasks yet.'));
  for (const s of schedState.list) {
    const li = el('li', { className: s.enabled ? '' : 'off' }, el('div', { className: 'sched-main' }, el('strong', {}, s.task.length > 70 ? `${s.task.slice(0, 69)}…` : s.task), el('span', { className: 'muted small' }, describeSchedule(s) + (s.lastRun ? ` · last ran ${new Date(s.lastRun).toLocaleString()}` : ''))));
    const act = (label, fn) => el('button', { type: 'button', className: 'mini', onclick: async () => { try { await fn(); } catch (err) { $('sched-error').textContent = err.message; } loadSchedules(); loadRuns(); } }, label);
    li.append(act('Run now', () => post(`/api/schedules/${s.id}/run`, {})), act(s.enabled ? 'Pause' : 'Resume', () => post(`/api/schedules/${s.id}/toggle`, {})), act('Delete', () => api(`/api/schedules/${s.id}`, { method: 'DELETE' })));
    list.append(li);
  }
  const folder = state.folder ? baseName(state.folder) : 'no folder';
  $('sched-note').textContent = `Uses the agents currently selected on the home page (${[...state.selected].map(labelOf).join(', ') || 'none'}) and the folder: ${folder}.`;
}
$('schedules-btn').addEventListener('click', () => { $('sched-modal').hidden = false; $('sched-error').textContent = ''; loadSchedules(); });
$('sched-close').addEventListener('click', () => { $('sched-modal').hidden = true; });
$('sched-modal').addEventListener('click', (e) => { if (e.target === $('sched-modal')) $('sched-modal').hidden = true; });
$('sched-kind').addEventListener('change', () => {
  const daily = $('sched-kind').value === 'daily';
  $('sched-every').hidden = daily; $('sched-unit').hidden = daily; $('sched-at').hidden = !daily;
});
$('sched-add').addEventListener('click', async () => {
  $('sched-error').textContent = '';
  try {
    await post('/api/schedules', { task: $('sched-task').value, agents: [...state.selected], broker: state.broker, folder: state.folder, kind: $('sched-kind').value, every: Number($('sched-every').value), at: $('sched-at').value, mode: $('sched-mode').value });
    $('sched-task').value = '';
    loadSchedules();
  } catch (err) { $('sched-error').textContent = err.message; }
});
