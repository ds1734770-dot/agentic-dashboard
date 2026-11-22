// Terminal workspace: real terminals (shell, Claude Code, Codex, Gemini) in a project folder.
// Rendering is xterm.js; each terminal is a server-side PTY reached over /ws/term. Terminals keep running
// when you leave this view or refresh the page, and re-attach with their recent output.
// Uses helpers from app.js ($, el, api, post, store, baseName, FOLDER_ICON). All text goes in via textContent.
(() => {
  const q = (s) => document.querySelector(s);
  const COLORS = { shell: '#4a4a4f', claude: '#d97757', codex: '#10a37f', gemini: '#4285f4' };
  const GLYPH = { shell: '$_', claude: 'CC', codex: 'CX', gemini: 'GM' };
  const short = (p) => p.replace(/^\/(Users|home)\/[^/]+/, '~');

  const T = {
    info: { enabled: true, kinds: [], max: 12 },
    terms: [], // [{id, kind, title, cwd, exited}] from the server
    live: new Map(), // id -> {term, fit, ws, host, status, lastOut, tries}
    folder: store.get('ad.tfolder', null),
    layout: store.get('ad.tlayout', 'auto'),
    focus: null,
    max: null,
    open: false,
    bcTarget: 'all',
  };
  const team = { shell: 1, claude: 1, codex: 0, gemini: 0 };
  const inFolder = () => T.terms.filter((t) => t.cwd === T.folder);
  const kindInfo = (id) => T.info.kinds.find((k) => k.id === id) || { label: id, available: true };

  // ---------------------------------------------------------------- view switching
  function show() {
    T.open = true;
    for (const id of ['home', 'thread']) $(id).hidden = true;
    q('#terms-view').hidden = false;
    $('open-terms').setAttribute('aria-current', 'page');
    document.querySelectorAll('#runs li').forEach((li) => li.classList.remove('active'));
    refresh();
  }
  function hide() {
    if (!T.open) return;
    T.open = false;
    q('#terms-view').hidden = true;
    $('open-terms').removeAttribute('aria-current');
  }
  $('open-terms').addEventListener('click', show);
  // Leaving for the home page or a thread: app.js shows its own view, we only have to get out of the way.
  document.addEventListener('click', (e) => { if (e.target.closest('#new-run, #runs')) hide(); }, true);

  // ---------------------------------------------------------------- server sync
  async function refresh() {
    let data;
    try { data = await api('/api/terminals'); } catch (err) { banner(err.message, true); return; }
    T.info = data;
    T.terms = data.terminals;
    banner(data.enabled ? data.warning : data.reason, !data.enabled);
    if (!T.folder) T.folder = (typeof state !== 'undefined' && state.folder) || (T.terms[0] && T.terms[0].cwd) || null;
    // drop browser-side widgets for terminals the server no longer has
    for (const id of [...T.live.keys()]) if (!T.terms.some((t) => t.id === id)) dispose(id);
    render();
  }
  function banner(text, off) {
    const b = q('#tp-banner');
    b.hidden = !text;
    b.textContent = text || '';
    b.classList.toggle('off', Boolean(off));
  }
  async function create(kind, cwd = T.folder, title) {
    if (!cwd) { openPicker(); throw new Error('Choose a folder first.'); }
    const t = await post('/api/terminals', { kind, cwd, title });
    T.terms.push(t);
    T.folder = t.cwd;
    T.focus = t.id;
    return t;
  }
  async function kill(id) {
    try { await api(`/api/terminals/${id}`, { method: 'DELETE' }); } catch { /* already gone */ }
    dispose(id);
    T.terms = T.terms.filter((t) => t.id !== id);
    if (T.max === id) T.max = null;
    render();
  }
  function dispose(id) {
    const r = T.live.get(id);
    if (!r) return;
    r.closed = true;
    try { r.ws.close(); } catch { /* ignore */ }
    r.term.dispose();
    r.host.remove();
    T.live.delete(id);
  }

  // ---------------------------------------------------------------- one terminal
  function attach(t, body) {
    let r = T.live.get(t.id);
    if (r) { body.append(r.host); return r; }
    const host = el('div');
    host.style.height = '100%';
    body.append(host);
    const term = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13, cursorBlink: true, scrollback: 5000,
      theme: { background: '#0f0f0f', foreground: '#d8d8d8', cursor: '#3b6cf0', selectionBackground: 'rgba(59,108,240,.35)' },
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(host);
    r = { term, fit, host, ws: null, status: 'idle', lastOut: 0, tries: 0, closed: false };
    T.live.set(t.id, r);
    term.onData((d) => send(r, { t: 'in', d }));
    term.onResize(({ cols, rows }) => send(r, { t: 'size', c: cols, r: rows }));
    // let Cmd/Ctrl+C copy when text is selected, otherwise it is the usual interrupt
    term.attachCustomKeyEventHandler((e) => !(e.type === 'keydown' && (e.metaKey || e.ctrlKey) && e.key === 'c' && term.hasSelection()));
    new ResizeObserver(() => { try { fit.fit(); } catch { /* hidden */ } }).observe(body);
    connect(t, r);
    return r;
  }
  const send = (r, msg) => { if (r.ws && r.ws.readyState === 1) r.ws.send(JSON.stringify(msg)); };

  function connect(t, r) {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/term?id=${encodeURIComponent(t.id)}`);
    r.ws = ws;
    ws.onopen = () => {
      r.tries = 0;
      r.term.reset(); // the server replays recent output, so start clean
      r.status = t.exited ? 'exited' : 'idle';
      try { r.fit.fit(); } catch { /* hidden */ }
      send(r, { t: 'size', c: r.term.cols, r: r.term.rows });
      paint(t.id);
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'out') { r.term.write(m.d); r.lastOut = Date.now(); if (r.status !== 'busy') { r.status = 'busy'; paint(t.id); } }
      else if (m.t === 'exit') { t.exited = true; r.status = 'exited'; paint(t.id); ended(t, r, m.code); }
    };
    ws.onclose = () => {
      if (r.closed || t.exited) return;
      r.status = 'lost';
      paint(t.id);
      if (r.tries++ < 5) setTimeout(() => { if (!r.closed && T.live.has(t.id)) connect(t, r); }, 1500 * r.tries);
    };
  }
  // busy -> idle when the output goes quiet
  setInterval(() => {
    for (const [id, r] of T.live) if (r.status === 'busy' && Date.now() - r.lastOut > 1500) { r.status = 'idle'; paint(id); }
  }, 600);

  function ended(t, r, code) {
    const tile = q(`[data-tid="${t.id}"] .tp-body`);
    if (!tile || tile.querySelector('.tp-ended')) return;
    const note = el('div', { className: 'tp-ended' }, el('span', {}, `Process ended${code ? ` (code ${code})` : ''}`));
    note.append(el('button', { type: 'button', onclick: () => restart(t) }, 'Restart'), el('button', { type: 'button', onclick: () => kill(t.id) }, 'Close'));
    tile.append(note);
  }
  async function restart(t) {
    try {
      const { kind, cwd, title, id } = t;
      await kill(id);
      await create(kind, cwd, title);
      render();
    } catch (err) { banner(err.message, true); }
  }

  function paint(id) {
    const dot = q(`[data-tid="${id}"] .tp-dot`);
    const r = T.live.get(id);
    if (dot && r) { dot.className = `tp-dot ${r.status}`; dot.title = r.status === 'lost' ? 'Reconnecting…' : r.status; }
    renderFolders();
  }

  // ---------------------------------------------------------------- render
  function render() {
    const stage = q('#tp-stage');
    const list = inFolder();
    stage.replaceChildren();
    stage.classList.toggle('has-max', Boolean(T.max) && list.some((t) => t.id === T.max));
    const n = list.length;
    stage.style.setProperty('--cols', T.layout === 'cols' ? n || 1 : T.layout === 'rows' ? 1 : n <= 1 ? 1 : n <= 4 ? 2 : 3);
    q('#tp-folder').replaceChildren();
    q('#tp-folder').insertAdjacentHTML('afterbegin', FOLDER_ICON);
    q('#tp-folder').append(el('span', {}, T.folder ? short(T.folder) : 'Choose folder'));
    document.querySelectorAll('#tp-layout button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.l === T.layout)));
    $('terms-badge').textContent = T.terms.length ? `${T.terms.length} open` : '';
    q('#tp-new').disabled = !T.info.enabled;
    q('#tp-team').disabled = !T.info.enabled;

    if (!T.info.enabled) {
      stage.append(el('div', { className: 'tp-empty' }, el('div', {}, el('h2', {}, 'Terminals are off'), el('p', {}, T.info.reason || ''))));
    } else if (!n) {
      const go = el('button', { className: 'primary', type: 'button', onclick: () => (T.folder ? openTeam() : openPicker()) }, T.folder ? 'Launch team…' : 'Choose folder');
      stage.append(el('div', { className: 'tp-empty' }, el('div', {}, el('h2', {}, T.folder ? 'No terminals in this folder yet' : 'Pick a project folder to begin'), el('p', {}, 'Open a shell or an agent such as Claude Code, as many as you need.'), go)));
    }
    for (const t of list) stage.append(tile(t));
    renderFolders();
    renderTargets();
    const f = list.find((t) => t.id === T.focus);
    if (f && T.live.get(f.id)) requestAnimationFrame(() => T.live.get(f.id).term.focus());
  }

  function tile(t) {
    const title = el('input', { className: 'tp-title', value: t.title, 'aria-label': 'Terminal name', maxLength: 40 });
    title.addEventListener('change', async () => {
      const v = title.value.trim();
      if (!v) { title.value = t.title; return; }
      try { await api(`/api/terminals/${t.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: v }) }); t.title = v; } catch { title.value = t.title; }
    });
    const glyph = el('span', { className: 'tp-glyph' }, GLYPH[t.kind] || '$_');
    glyph.style.background = COLORS[t.kind] || '#4a4a4f';
    const maxed = T.max === t.id;
    const head = el('div', { className: 'tp-head' },
      glyph, title, el('span', { className: 'tp-dot idle' }), el('span', { className: 'tp-cwd', title: t.cwd }, short(t.cwd)),
      el('button', { type: 'button', title: 'Restart', 'aria-label': 'Restart terminal', onclick: () => restart(t) }, '⟳'),
      el('button', { type: 'button', title: maxed ? 'Restore' : 'Maximize', 'aria-label': maxed ? 'Restore' : 'Maximize', onclick: () => { T.max = maxed ? null : t.id; render(); } }, maxed ? '⤡' : '⤢'),
      el('button', { type: 'button', title: 'Close terminal (stops it)', 'aria-label': 'Close terminal', onclick: () => { if (t.exited || confirm(`Close “${t.title}”? Anything running in it will stop.`)) kill(t.id); } }, '✕'));
    const body = el('div', { className: 'tp-body' });
    const node = el('section', { className: `tp-tile${T.focus === t.id ? ' focus' : ''}${maxed ? ' max' : ''}` }, head, body);
    node.dataset.tid = t.id;
    node.addEventListener('mousedown', () => { T.focus = t.id; document.querySelectorAll('.tp-tile').forEach((x) => x.classList.toggle('focus', x === node)); });
    const r = attach(t, body);
    requestAnimationFrame(() => { try { r.fit.fit(); } catch { /* hidden */ } paint(t.id); if (t.exited) ended(t, r, t.exitCode); });
    return node;
  }

  function renderFolders() {
    const box = q('#tp-folders');
    box.replaceChildren();
    for (const f of [...new Set(T.terms.map((t) => t.cwd))]) {
      const ts = T.terms.filter((t) => t.cwd === f);
      const busy = ts.some((t) => T.live.get(t.id)?.status === 'busy');
      const b = el('button', { type: 'button', title: f, onclick: () => { T.folder = f; T.max = null; store.set('ad.tfolder', f); render(); } }, el('span', { className: `tp-dot ${busy ? 'busy' : 'idle'}` }), `${baseName(f)} · ${ts.length}`);
      b.setAttribute('aria-current', String(f === T.folder));
      box.append(b);
    }
  }

  // ---------------------------------------------------------------- menus
  const newMenu = q('#tp-new-menu');
  const closeNew = () => { newMenu.hidden = true; q('#tp-new').setAttribute('aria-expanded', 'false'); };
  q('#tp-new').addEventListener('click', (e) => {
    e.stopPropagation();
    if (!newMenu.hidden) return closeNew();
    newMenu.replaceChildren(...T.info.kinds.map((k) => {
      const b = el('button', { type: 'button', disabled: !k.available }, k.label, el('span', { className: 'd' }, k.available ? k.desc : 'Not installed on this computer'));
      b.addEventListener('click', async () => { closeNew(); try { await create(k.id); render(); } catch (err) { banner(err.message, true); } });
      return b;
    }));
    newMenu.hidden = false;
    q('#tp-new').setAttribute('aria-expanded', 'true');
  });
  document.addEventListener('click', (e) => { if (!newMenu.contains(e.target)) closeNew(); });

  document.querySelectorAll('#tp-layout button').forEach((b) => b.addEventListener('click', () => { T.layout = b.dataset.l; T.max = null; store.set('ad.tlayout', T.layout); render(); }));

  // ---------------------------------------------------------------- broadcast
  function renderTargets() {
    const sel = q('#tp-bc-target');
    const opts = [['all', 'all in this folder'], ['focus', 'focused terminal'], ...T.info.kinds.map((k) => [`k:${k.id}`, `all ${k.label}`])];
    sel.replaceChildren(...opts.map(([v, l]) => el('option', { value: v }, l)));
    sel.value = opts.some(([v]) => v === T.bcTarget) ? T.bcTarget : 'all';
  }
  q('#tp-bc-target').addEventListener('change', (e) => { T.bcTarget = e.target.value; });
  function broadcast() {
    const input = q('#tp-bc');
    const text = input.value;
    if (!text) return;
    let list = inFolder().filter((t) => !t.exited);
    if (T.bcTarget === 'focus') list = list.filter((t) => t.id === T.focus);
    else if (T.bcTarget.startsWith('k:')) list = list.filter((t) => t.kind === T.bcTarget.slice(2));
    for (const t of list) { const r = T.live.get(t.id); if (r) send(r, { t: 'in', d: `${text}\r` }); }
    input.value = '';
  }
  q('#tp-bc').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) broadcast(); });
  q('#tp-bc-send').addEventListener('click', broadcast);

  // ---------------------------------------------------------------- folder picker
  let pick = null;
  const modal = q('#tp-folder-modal');
  async function loadPicker(path) {
    q('#tp-picker-error').textContent = '';
    try {
      const data = await api(`/api/fs/list?path=${encodeURIComponent(path || '')}`);
      pick = data;
      q('#tp-picker-path').value = data.path;
      q('#tp-picker-use').disabled = data.isHome;
      const list = q('#tp-picker-list');
      list.replaceChildren();
      const row = (name, p) => {
        const li = el('li', { tabIndex: 0 });
        li.insertAdjacentHTML('afterbegin', FOLDER_ICON);
        li.append(el('span', {}, name));
        li.addEventListener('click', () => loadPicker(p));
        li.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadPicker(p); });
        return li;
      };
      if (data.parent) list.append(row('..  (up one level)', data.parent));
      for (const d of data.dirs) list.append(row(d.name, d.path));
      if (!data.dirs.length) list.append(el('li', { className: 'empty' }, 'No sub-folders here'));
    } catch (err) { q('#tp-picker-error').textContent = err.message; }
  }
  function openPicker() { modal.hidden = false; loadPicker(T.folder || ''); }
  const closePicker = () => { modal.hidden = true; };
  q('#tp-folder').addEventListener('click', openPicker);
  q('#tp-picker-close').addEventListener('click', closePicker);
  q('#tp-picker-cancel').addEventListener('click', closePicker);
  q('#tp-picker-go').addEventListener('click', () => loadPicker(q('#tp-picker-path').value.trim()));
  q('#tp-picker-path').addEventListener('keydown', (e) => { if (e.key === 'Enter') q('#tp-picker-go').click(); });
  q('#tp-picker-use').addEventListener('click', () => { if (!pick || pick.isHome) return; T.folder = pick.path; T.max = null; store.set('ad.tfolder', T.folder); closePicker(); render(); });
  modal.addEventListener('click', (e) => { if (e.target === modal) closePicker(); });

  // ---------------------------------------------------------------- team launcher
  const teamModal = q('#tp-team-modal');
  function openTeam() {
    const rows = q('#tp-team-rows');
    rows.replaceChildren();
    for (const k of T.info.kinds) {
      const input = el('input', { type: 'number', min: 0, max: 6, value: k.available ? team[k.id] || 0 : 0, disabled: !k.available });
      input.setAttribute('aria-label', `${k.label} count`);
      input.addEventListener('input', () => { team[k.id] = Math.max(0, Math.min(6, Number(input.value) || 0)); });
      const g = el('span', { className: 'tp-glyph' }, GLYPH[k.id] || '$_');
      g.style.background = COLORS[k.id] || '#4a4a4f';
      rows.append(el('div', { className: 'tp-team-row' }, g, el('span', {}, k.available ? k.label : `${k.label} (not installed)`), input));
    }
    q('#tp-team-error').textContent = '';
    teamModal.hidden = false;
  }
  const closeTeam = () => { teamModal.hidden = true; };
  q('#tp-team').addEventListener('click', openTeam);
  q('#tp-team-close').addEventListener('click', closeTeam);
  q('#tp-team-cancel').addEventListener('click', closeTeam);
  teamModal.addEventListener('click', (e) => { if (e.target === teamModal) closeTeam(); });
  q('#tp-team-go').addEventListener('click', async () => {
    const go = q('#tp-team-go');
    go.disabled = true;
    try {
      for (const k of T.info.kinds) {
        if (!k.available) continue;
        for (let i = 0; i < (team[k.id] || 0); i++) await create(k.id);
      }
      closeTeam();
      render();
    } catch (err) { q('#tp-team-error').textContent = err.message; render(); } finally { go.disabled = false; }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !T.open) return;
    if (!modal.hidden) closePicker(); else if (!teamModal.hidden) closeTeam(); else if (T.max) { T.max = null; render(); }
  });
  // Pull the list now so the sidebar badge shows terminals that are still running after a refresh.
  api('/api/terminals').then((d) => { T.info = d; T.terms = d.terminals; $('terms-badge').textContent = T.terms.length ? `${T.terms.length} open` : ''; }).catch(() => {});
})();
