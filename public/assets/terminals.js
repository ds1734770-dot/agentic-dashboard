// Terminal workspace: real terminals (shell, Claude Code, Codex, Antigravity) in a project folder.
// Rendering is xterm.js; each terminal is a server-side PTY reached over /ws/term. Terminals keep running
// when you leave this view or refresh the page, and re-attach with their recent output.
// Uses helpers from app.js ($, el, api, post, store, baseName, FOLDER_ICON). All text goes in via textContent.
(() => {
  const q = (s) => document.querySelector(s);
  const COLORS = { shell: '#4a4a4f', claude: '#d97757', codex: '#10a37f', antigravity: '#4285f4' };
  const GLYPH = { shell: '$_', claude: 'CC', codex: 'CX', antigravity: 'AG' };
  const short = (p) => p.replace(/^\/(Users|home)\/[^/]+/, '~');

  const T = {
    info: { enabled: true, kinds: [], max: 12 },
    tasks: store.get('ad.tasks', {}), // terminal id -> {text, at}: the last prompt typed into it
    terms: [], // [{id, kind, title, cwd, exited}] from the server
    live: new Map(), // id -> {term, fit, ws, host, status, lastOut, tries}
    folder: store.get('ad.tfolder', null),
    layout: store.get('ad.tlayout', 'auto'),
    focus: null,
    max: null,
    open: false,
  };
  const team = { shell: 1, claude: 1, codex: 0, antigravity: 0 };
  const gone = new Set(); // tiles that finished sliding out and are about to be stopped: keep them hidden if a re-render happens
  const entering = new Map(); // id -> order, for tiles that were just launched and should animate in
  const inFolder = () => T.terms.filter((t) => t.cwd === T.folder);
  const kindInfo = (id) => T.info.kinds.find((k) => k.id === id) || { label: id, available: true };

  // ---------------------------------------------------------------- view switching
  function show() {
    T.open = true;
    for (const id of ['home', 'thread']) $(id).hidden = true;
    q('#terms-view').hidden = false;
    setSpace('terminals');
    document.querySelectorAll('#runs li').forEach((li) => li.classList.remove('active'));
    refresh();
  }
  function hide() {
    if (!T.open) return;
    T.open = false;
    q('#terms-view').hidden = true;
    $(typeof state !== 'undefined' && state.runId ? 'thread' : 'home').hidden = false; // back to where you were in Tasks
    setSpace('tasks');
  }
  /** Two separate spaces, like Chat and Cowork: the sidebar and the whole screen change with it. */
  function setSpace(space) {
    const terms = space === 'terminals';
    document.querySelector('.layout').classList.toggle('space-terms', terms);
    $('side-tasks').hidden = terms;
    $('side-terms').hidden = !terms;
    $('open-terms').setAttribute('aria-current', terms ? 'page' : 'false');
    $('space-tasks').setAttribute('aria-current', terms ? 'false' : 'page');
    store.set('ad.space', space);
  }
  $('open-terms').addEventListener('click', show);
  $('space-tasks').addEventListener('click', hide);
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
    if (!cwd) { chooseFolderNative(); throw new Error('Choose a folder first.'); }
    const t = await post('/api/terminals', { kind, cwd, title: title || autoTitle(kind, cwd) });
    T.terms.push(t);
    T.folder = t.cwd;
    T.focus = t.id;
    entering.set(t.id, entering.size); // its tile slides up from the bottom, one after another
    return t;
  }
  /** Auto names are "<Agent> <n>". The first free number in this folder, so names never collide. */
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const isAutoTitle = (t) => new RegExp(`^${esc(kindInfo(t.kind).label)} \\d+$`).test(t.title);
  function autoTitle(kind, cwd) {
    const label = kindInfo(kind).label;
    const used = new Set(T.terms.filter((t) => t.kind === kind && t.cwd === cwd).map((t) => t.title));
    let n = 1;
    while (used.has(`${label} ${n}`)) n++;
    return `${label} ${n}`;
  }
  /** After a close, close the gaps: three Codex minus the second leaves "Codex 1" and "Codex 2", not "Codex 1" and "Codex 3".
   *  Only auto-named terminals are touched (a name you typed yourself stays). Saves the names so a refresh keeps them. */
  function renumber() {
    const groups = new Map();
    for (const t of T.terms) {
      if (!isAutoTitle(t)) continue;
      const key = `${t.cwd}\0${t.kind}`;
      groups.set(key, [...(groups.get(key) || []), t]);
    }
    const saves = [];
    for (const list of groups.values()) {
      list.forEach((t, i) => {
        const want = `${kindInfo(t.kind).label} ${i + 1}`;
        if (t.title === want) return;
        t.title = want;
        saves.push(api(`/api/terminals/${t.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: want }) }).catch(() => {}));
      });
    }
    return Promise.all(saves);
  }
  async function kill(id, { renumber: tidy = true } = {}) {
    try { await api(`/api/terminals/${id}`, { method: 'DELETE' }); } catch { /* already gone */ }
    dispose(id);
    T.terms = T.terms.filter((t) => t.id !== id);
    if (T.max === id) T.max = null;
    const saved = tidy ? renumber() : null; // new names are set right away; saving to the server follows
    render();
    await saved;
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

  // Browser zoom (or moving to another screen) changes the character size without necessarily resizing the tile:
  // re-measure and refit every terminal, then once more after layout has settled.
  function refitAll() {
    for (const r of T.live.values()) {
      try { r.term.clearTextureAtlas && r.term.clearTextureAtlas(); r.fit.fit(); r.term.refresh(0, Math.max(0, r.term.rows - 1)); } catch { /* hidden */ }
    }
  }
  let refitTimer = null;
  const scheduleRefit = () => { requestAnimationFrame(refitAll); clearTimeout(refitTimer); refitTimer = setTimeout(refitAll, 200); };
  addEventListener('resize', scheduleRefit);
  (function watchZoom() {
    const mq = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    const on = () => { scheduleRefit(); watchZoom(); };
    if (mq.addEventListener) mq.addEventListener('change', on, { once: true });
  })();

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
    r = { typed: '', term, fit, host, ws: null, status: 'idle', lastOut: 0, tries: 0, closed: false };
    T.live.set(t.id, r);
    term.onData((d) => { send(r, { t: 'in', d }); trackInput(t, r, d); });
    term.onResize(({ cols, rows }) => send(r, { t: 'size', c: cols, r: rows }));
    // let Cmd/Ctrl+C copy when text is selected, otherwise it is the usual interrupt
    term.attachCustomKeyEventHandler((e) => !(e.type === 'keydown' && (e.metaKey || e.ctrlKey) && e.key === 'c' && term.hasSelection()));
    // paste a screenshot / drop an image file straight onto this terminal
    host.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      uploadInto(files, [t.id]);
    }, true);
    host.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
    host.addEventListener('drop', (e) => {
      const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      uploadInto(files, [t.id]);
    }, true);
    new ResizeObserver(() => { try { fit.fit(); } catch { /* hidden */ } }).observe(body);
    connect(t, r);
    return r;
  }
  /** Remember the last prompt typed into an agent terminal; the sidebar shows a short summary of it. */
  function trackInput(t, r, d) {
    if (t.kind === 'shell' || d.startsWith('\x1b')) return;
    for (const ch of d) {
      if (ch === '\r' || ch === '\n') {
        const line = r.typed.trim();
        r.typed = '';
        if (line.length > 3 && !line.startsWith('/')) { T.tasks[t.id] = { text: line, at: Date.now() }; store.set('ad.tasks', T.tasks); renderFolders(); }
      } else if (ch === '\x7f') r.typed = r.typed.slice(0, -1);
      else if (ch >= ' ') r.typed += ch;
    }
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
      await kill(id, { renumber: false });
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
    document.querySelectorAll('#tp-layout button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.l === T.layout)));
    q('#tp-new').disabled = !T.info.enabled;
    q('#tp-team').disabled = !T.info.enabled;

    if (!T.info.enabled) {
      stage.append(el('div', { className: 'tp-empty' }, el('div', {}, el('h2', {}, 'Terminals are off'), el('p', {}, T.info.reason || ''))));
    } else if (!n) {
      const go = el('button', { className: 'primary', type: 'button', onclick: () => (T.folder ? openTeam() : chooseFolderNative()) }, T.folder ? 'Launch team…' : 'Choose folder');
      stage.append(el('div', { className: 'tp-empty' }, el('div', {}, el('h2', {}, T.folder ? 'No terminals in this folder yet' : 'Pick a project folder to begin'), el('p', {}, 'Open a shell or an agent such as Claude Code, as many as you need.'), go)));
    }
    for (const t of list) stage.append(tile(t));
    renderFolders();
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
      el('button', { type: 'button', title: 'Close terminal', 'aria-label': 'Close terminal', onclick: () => kill(t.id) }, '✕'));
    const body = el('div', { className: 'tp-body' });
    const node = el('section', { className: `tp-tile${T.focus === t.id ? ' focus' : ''}${maxed ? ' max' : ''}` }, head, body);
    node.dataset.tid = t.id;
    if (gone.has(t.id)) node.classList.add('gone');
    if (entering.has(t.id)) {
      node.classList.add('enter');
      node.style.setProperty('--enter-delay', `${entering.get(t.id) * 120}ms`);
      node.style.setProperty('--agent-color', COLORS[t.kind] || '#4a4a4f');
      node.addEventListener('animationend', (e) => { if (e.target === node) node.classList.remove('enter'); });
      entering.delete(t.id); // later re-renders must not replay it
    }
    node.addEventListener('mousedown', () => { T.focus = t.id; document.querySelectorAll('.tp-tile').forEach((x) => x.classList.toggle('focus', x === node)); });
    const r = attach(t, body);
    requestAnimationFrame(() => { try { r.fit.fit(); } catch { /* hidden */ } paint(t.id); if (t.exited) ended(t, r, t.exitCode); });
    return node;
  }

  function renderFolders() {
    const box = q('#tp-folders');
    box.replaceChildren();
    const folders = [...new Set([...(T.folder ? [T.folder] : []), ...T.terms.map((t) => t.cwd)])];
    for (const f of folders) {
      // what is going on here: a short summary of the latest prompt given to a still-running agent in this folder
      const latest = T.terms.filter((t) => t.cwd === f && !t.exited && T.tasks[t.id]).map((t) => T.tasks[t.id]).sort((a, b) => b.at - a.at)[0];
      const row = el('button', { type: 'button', className: 'tp-folder-row', title: f, onclick: () => { T.folder = f; T.max = null; store.set('ad.tfolder', f); render(); } },
        el('span', { className: 'tp-folder-name' }, baseName(f)),
        ...(latest ? [el('span', { className: 'tp-folder-task' }, summarize(latest.text))] : []));
      row.setAttribute('aria-current', String(f === T.folder));
      box.append(row);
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

  // ---------------------------------------------------------------- image upload
  // Saves the image on this computer (/api/uploads) and types its path into the terminal(s); agent CLIs
  // (Claude Code, Codex, Antigravity) read an image when you give them its file path. Nothing is submitted: press Enter yourself.
  const fileToDataUrl = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
  async function uploadInto(files, ids) {
    const note = q('#tp-banner');
    try {
      const paths = [];
      for (const f of files) {
        if (!/^image\/(png|jpeg|gif|webp)$/.test(f.type)) throw new Error('Attach a PNG, JPG, GIF or WebP image.');
        paths.push((await post('/api/uploads', { data: await fileToDataUrl(f) })).path);
      }
      const text = `${paths.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ')} `;
      for (const id of ids) { const r = T.live.get(id); if (r) { send(r, { t: 'in', d: text }); r.term.focus(); } }
    } catch (err) {
      note.textContent = `Image upload failed: ${err.message}`;
      note.hidden = false;
      setTimeout(() => { if (note.textContent.startsWith('Image upload failed')) { note.hidden = true; note.textContent = ''; } }, 6000);
    }
  }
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
  const closePicker = () => { modal.hidden = true; T.afterPick = false; };
  // Native Finder window on macOS; falls back to the in-page folder list if that is not available.
  async function chooseFolderNative() {
    try {
      const r = await post('/api/fs/pick', {});
      if (r.cancelled) return;
      if (r.path) { T.folder = r.path; T.max = null; store.set('ad.tfolder', r.path); render(); return; }
    } catch (err) { banner(err.message, true); setTimeout(() => banner(''), 5000); return; }
    T.afterPick = true; openPicker();
  }
  q('#tp-newchat').addEventListener('click', chooseFolderNative);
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

  // ---------------------------------------------------------------- voice pet
  // Click the pet, say e.g. "open three Claude agents, two Codex and two Antigravity", and it opens them.
  // Uses the browser's built-in speech recognition (Chrome/Edge/Safari). In Chrome the audio is sent to the
  // browser vendor's speech service for transcription; nothing else leaves this computer.
  const NUMBERS = { zero: 0, a: 1, an: 1, one: 1, won: 1, single: 1, two: 2, to: 2, too: 2, three: 3, tree: 3, four: 4, for: 4, five: 5, six: 6, seven: 7, eight: 8, ate: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
  // What the recogniser tends to hear for each agent name. Anything not listed here is ignored.
  const ALIASES = {
    claude: ['claude', 'claud', 'clawed', 'clode', 'clod', 'cloud', 'cloudy', 'clawd'],
    codex: ['codex', 'code', 'coded', 'kodak', 'kotak', 'kodex', 'kodeks', 'codeks', 'codec', 'codecs', 'cortex', 'codecks'],
    antigravity: ['antigravity', 'gravity', 'agy', 'gemini', 'google'],
    shell: ['shell', 'bash', 'zsh', 'terminal', 'console'],
  };
  const KIND_OF = new Map(Object.entries(ALIASES).flatMap(([kind, words]) => words.map((w) => [w, kind])));
  const WORD_FOR = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', shell: 'shell' };

  const normText = (text) => String(text).toLowerCase().replace(/anti[\s-]+gravity/g, 'antigravity').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  // "Claude Code" is one product name: without this, the word "code" would also count as Codex.
  const kindWords = (norm) => norm.replace(/claude code/g, 'claude').split(' ').filter(Boolean);
  const unplural = (w) => (KIND_OF.has(w) ? w : w.replace(/s$/, ''));
  const isNum = (w) => w !== undefined && (/^\d+$/.test(w) || (w in NUMBERS && w !== 'a' && w !== 'an'));
  const numVal = (w) => (/^\d+$/.test(w) ? Number(w) : NUMBERS[w]);

  /** "open three Claude agents, 2 kodak and anti gravity" -> {claude: 3, codex: 2, antigravity: 1} */
  function parseVoice(text) {
    const words = kindWords(normText(text));
    const counts = {};
    words.forEach((raw, i) => {
      const kind = KIND_OF.get(unplural(raw));
      if (!kind) return;
      const prev = words[i - 1];
      // "terminals" right after an agent name ("three Claude terminals") is just a noun, not a shell
      if (kind === 'shell' && prev && KIND_OF.has(unplural(prev))) return;
      // "terminal"/"console" are everyday words ("in the terminal workspace"): only count them with a real number
      const hasNumber = prev !== undefined && (/^\d+$/.test(prev) || (prev in NUMBERS && prev !== 'a' && prev !== 'an'));
      if (kind === 'shell' && /^(terminal|console)/.test(raw) && !hasNumber) return;
      const n = prev === undefined ? 1 : /^\d+$/.test(prev) ? Number(prev) : prev in NUMBERS ? NUMBERS[prev] : 1;
      counts[kind] = (counts[kind] || 0) + Math.min(n, 12);
    });
    return counts;
  }

  // ---- closing agents by voice
  // The recogniser often hears "close" as "clothes" or "clause", so those count too.
  const CLOSE_VERBS = new Set(['close', 'closed', 'closes', 'closing', 'clothes', 'clause', 'kill', 'stop', 'shut', 'shutdown', 'remove', 'quit', 'exit', 'end', 'delete', 'terminate', 'dismiss']);
  const OPEN_VERBS = new Set(['open', 'launch', 'start', 'add', 'spawn', 'create', 'new', 'make']);
  const ALL_WORDS = new Set(['all', 'every', 'everything', 'everyone', 'each']);
  const LAST_WORDS = new Set(['last', 'latest', 'newest', 'recent', 'recently']);
  const GENERIC = /^(terminal|console|agent|session|window|tab)s?$/;

  /** The first verb decides: "close ..." -> 'close', "open/launch ..." (or no verb at all) -> 'open'. */
  function intentOf(text) {
    for (const w of normText(text).split(' ')) {
      if (CLOSE_VERBS.has(w)) return 'close';
      if (OPEN_VERBS.has(w)) return 'open';
    }
    return 'open';
  }
  const titleNorm = (t) => normText(t.title);

  /**
   * Which of the open terminals (`list`, the ones in this folder) does "close ..." mean?
   *   "close Codex" / "close all Codex agents" -> every Codex     "close 2 Claude" -> the 2 newest Claude
   *   "close Claude 2"                          -> the one named Claude 2   "close the last Codex" -> the newest
   *   "close Claude Code 1" or a name you gave  -> that terminal    "close all" / "close everything" -> everything here
   * Returns { targets, notes, understood }.
   */
  function planClose(text, list) {
    const out = new Map();
    const notes = [];
    let spoken = ` ${normText(text)} `;
    let understood = false;

    // 1. a terminal's own name, e.g. "Claude Code 1" or whatever you renamed it to
    for (const t of list) {
      const title = titleNorm(t);
      if (title.length >= 3 && spoken.includes(` ${title} `)) { out.set(t.id, t); spoken = spoken.replace(` ${title} `, ' | '); understood = true; }
    }

    // 2. agent kinds, with an optional count, number or "last"
    const words = kindWords(spoken.trim());
    let kindSeen = false;
    words.forEach((raw, i) => {
      if (GENERIC.test(raw)) return; // "close all terminals" is not "close all shells"
      const kind = KIND_OF.get(unplural(raw));
      if (!kind) return;
      kindSeen = true; understood = true;
      const prev = words[i - 1];
      const next = words[i + 1];
      const label = kindInfo(kind).label || kind;
      const pool = list.filter((t) => t.kind === kind).sort((a, b) => b.createdAt - a.createdAt); // newest first
      if (!pool.length) { notes.push(`No ${label} is open in this folder.`); return; }
      let picked;
      if (isNum(prev)) picked = pool.slice(0, numVal(prev));
      else if (LAST_WORDS.has(prev)) picked = pool.slice(0, 1);
      else if (isNum(next)) {
        const n = numVal(next);
        picked = pool.filter((t) => new RegExp(`(^|\\s)${n}$`).test(t.title.trim()));
        if (!picked.length) notes.push(`There is no ${label} ${n}.`);
      } else picked = pool;
      for (const t of picked) out.set(t.id, t);
    });

    // 3. no names at all: "close all", "close everything", "close all terminals"
    if (!out.size && !kindSeen && words.some((w) => ALL_WORDS.has(w) || GENERIC.test(w))) {
      understood = true;
      for (const t of list) out.set(t.id, t);
      if (!list.length) notes.push('There are no terminals open in this folder.');
    }
    return { targets: [...out.values()], notes, understood };
  }
  window.TerminalVoice = { parse: parseVoice, intent: intentOf, planClose }; // handy for testing in the console

  // ---- the pet: a floating companion.
  //   click          -> microphone: say "open 2 Claude" or "close all Codex"
  //   double-click   -> it is picked up and follows your pointer; click again to put it down
  //   press and drag -> also moves it
  // It never reports what it did (the terminals themselves show that); it only speaks up when something went wrong.
  const pet = { el: q('#pet'), btn: q('#pet-btn'), bubble: q('#pet-bubble'), rec: null, final: '', x: 0, y: 0, down: null, single: null, carry: null, follow: { x: 0, y: 0 }, mouse: { x: -999, y: -999 }, noteTimer: null, settleTimer: null, sleepTimer: null, raf: 0 };
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const SIZE = 88;

  // ---- state + expressions
  const petState = (s) => { pet.el.dataset.state = s; pet.btn.setAttribute('aria-pressed', String(s === 'listening')); wake(); };
  /** After a short celebration or a problem, go back to idle. */
  const settle = (ms) => { clearTimeout(pet.settleTimer); pet.settleTimer = setTimeout(() => { if (['success', 'error'].includes(pet.el.dataset.state)) petState('idle'); }, ms); };
  /** One short line, only for problems. Never used to report success. */
  function note(text, keep = 5000) {
    clearTimeout(pet.noteTimer);
    pet.bubble.textContent = text;
    pet.bubble.hidden = false;
    pet.noteTimer = setTimeout(() => { pet.bubble.hidden = true; }, keep);
  }
  const problem = (text, keep) => { petState('error'); note(text, keep); settle(Math.min(keep || 5000, 2500)); };
  const done = () => { petState('success'); settle(1500); };

  // falls asleep when left alone; any touch wakes it
  function wake() {
    delete pet.el.dataset.sleep;
    clearTimeout(pet.sleepTimer);
    pet.sleepTimer = setTimeout(() => { if (pet.el.dataset.state === 'idle' && !pet.carry) pet.el.dataset.sleep = '1'; else wake(); }, 45_000);
  }

  // ---- position: fixed on the window, remembered between visits
  const clamp = (v, max) => Math.max(6, Math.min(max - SIZE - 6, v));
  function place(x, y) {
    pet.x = clamp(x, innerWidth); pet.y = clamp(y, innerHeight);
    pet.el.style.left = `${pet.x}px`; pet.el.style.top = `${pet.y}px`;
    pet.el.classList.toggle('below', pet.y < 90); // keep a note on screen
    pet.el.classList.toggle('near-left', pet.x < 90);
    pet.el.classList.toggle('near-right', pet.x > innerWidth - SIZE - 90);
  }
  const saved = store.get('ad.petpos', null);
  place(saved && Number.isFinite(saved.x) ? saved.x : innerWidth - SIZE - 28, saved && Number.isFinite(saved.y) ? saved.y : innerHeight - SIZE - 28);
  addEventListener('resize', () => place(pet.x, pet.y));
  function carry(how) {
    pet.carry = how; // null | 'drag' | 'follow'
    pet.el.classList.toggle('carried', Boolean(how));
    wake();
    if (!how) store.set('ad.petpos', { x: pet.x, y: pet.y });
  }

  // ---- eyes follow the pointer
  function look() {
    pet.raf = 0;
    const cx = pet.x + SIZE / 2; const cy = pet.y + SIZE * 0.58;
    const dx = pet.mouse.x - cx; const dy = pet.mouse.y - cy;
    const d = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, d / 160) * 2.6; // full range once the pointer is ~160px away
    pet.el.style.setProperty('--lx', ((dx / d) * k).toFixed(2));
    pet.el.style.setProperty('--ly', ((dy / d) * k * 0.8).toFixed(2));
  }
  document.addEventListener('pointermove', (e) => {
    pet.mouse.x = e.clientX; pet.mouse.y = e.clientY;
    if (pet.carry === 'follow') place(e.clientX - pet.follow.x, e.clientY - pet.follow.y);
    else if (pet.el.dataset.sleep && Math.hypot(e.clientX - (pet.x + SIZE / 2), e.clientY - (pet.y + SIZE / 2)) < 70) wake();
    if (!pet.raf) pet.raf = requestAnimationFrame(look);
  }, { passive: true });

  // ---- click / double-click / drag
  const toggleMic = () => { if (pet.el.dataset.state === 'listening') stopListening(); else if (pet.el.dataset.state !== 'thinking') startListening(); };
  function pickUp() {
    pet.follow = { x: pet.mouse.x - pet.x, y: pet.mouse.y - pet.y };
    carry('follow');
  }
  function drop() { carry(null); }
  pet.btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    wake();
    pet.down = { x: e.clientX, y: e.clientY, ox: e.clientX - pet.x, oy: e.clientY - pet.y, moved: false };
    try { pet.btn.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
  });
  pet.btn.addEventListener('pointermove', (e) => {
    const d = pet.down;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) { d.moved = true; clearTimeout(pet.single); pet.single = null; carry('drag'); }
    if (d.moved) place(e.clientX - d.ox, e.clientY - d.oy);
  });
  const release = (e, cancelled) => {
    const d = pet.down;
    pet.down = null;
    try { pet.btn.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (!d) return;
    if (d.moved) { drop(); return; }
    if (cancelled) return;
    if (pet.single) { clearTimeout(pet.single); pet.single = null; pickUp(); return; } // second tap = double-click
    pet.single = setTimeout(() => { pet.single = null; toggleMic(); }, 280); // wait to see whether a second tap follows
  };
  pet.btn.addEventListener('pointerup', (e) => release(e, false));
  pet.btn.addEventListener('pointercancel', (e) => release(e, true));
  // while it is following you, the next click puts it down (and does nothing else)
  document.addEventListener('pointerdown', (e) => {
    if (pet.carry !== 'follow') return;
    e.preventDefault(); e.stopPropagation();
    pet.justDropped = true; setTimeout(() => { pet.justDropped = false; }, 600); // swallow the click that follows
    drop();
  }, true);
  document.addEventListener('click', (e) => { if (pet.justDropped) { e.stopPropagation(); e.preventDefault(); pet.justDropped = false; } }, true);
  pet.btn.addEventListener('contextmenu', (e) => e.preventDefault());
  // keyboard: Enter/Space talks, arrow keys move it (Shift = bigger steps)
  pet.btn.addEventListener('click', (e) => { if (e.detail === 0) toggleMic(); });
  pet.btn.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 80 : 20;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!move) return;
    e.preventDefault(); place(pet.x + move[0], pet.y + move[1]); store.set('ad.petpos', { x: pet.x, y: pet.y });
  });
  pet.btn.addEventListener('pointerenter', wake);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (pet.carry === 'follow') drop();
    else if (pet.el.dataset.state === 'listening') { pet.final = ''; petState('idle'); try { pet.rec && pet.rec.abort(); } catch { /* ignore */ } }
  });

  // ---- listening
  function startListening() {
    if (!SR) return problem('Voice input needs Chrome, Edge or Safari.', 6000);
    if (!T.info.enabled) return problem('Terminals are off, so there is nothing to open.', 5000);
    if (!T.folder) { problem('Choose a folder first.', 4000); chooseFolderNative(); return; }
    const rec = new SR();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    pet.rec = rec; pet.final = '';
    pet.bubble.hidden = true;
    rec.onstart = () => petState('listening');
    rec.onresult = (e) => { pet.final = ''; for (const r of e.results) if (r.isFinal) pet.final += `${r[0].transcript} `; };
    rec.onerror = (e) => {
      pet.final = '';
      pet.errored = true; // reported here, so onend stays quiet
      const msg = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'The microphone is blocked. Allow it in the address bar.'
        : e.error === 'no-speech' ? 'I did not hear anything.'
        : e.error === 'audio-capture' ? 'I cannot find a microphone.'
        : e.error === 'aborted' ? '' : `Voice input failed (${e.error}).`;
      if (msg) problem(msg, 5000); else petState('idle');
    };
    rec.onend = () => {
      pet.rec = null;
      if (pet.errored) { pet.errored = false; return; }
      if (pet.el.dataset.state !== 'listening') return; // cancelled with Escape
      if (!pet.final.trim()) return problem('I did not catch that.', 4000);
      run(pet.final.trim());
    };
    pet.errored = false;
    try { rec.start(); } catch { petState('idle'); }
  }
  function stopListening() { try { pet.rec && pet.rec.stop(); } catch { /* not running */ } }

  /** "close Codex", "close all Claude agents", "close everything". */
  async function closeByVoice(text) {
    const list = inFolder();
    const { targets, notes, understood } = planClose(text, list);
    if (!targets.length) {
      problem(understood ? (notes[0] || 'Nothing like that is open here.') : 'Say which to close, like “close Codex” or “close all”.', 5000);
      return;
    }
    // slide them off the bottom, then actually stop them
    for (const t of targets) q(`[data-tid="${t.id}"]`)?.classList.add('leave');
    if (T.open && !matchMedia('(prefers-reduced-motion: reduce)').matches) await new Promise((r) => setTimeout(r, 380));
    for (const t of targets) gone.add(t.id);
    for (const t of targets) { await kill(t.id, { renumber: false }); gone.delete(t.id); }
    const renamed = renumber();
    render();
    await renamed;
    done();
  }

  async function run(text) {
    petState('thinking');
    if (intentOf(text) === 'close') { await closeByVoice(text); return; }
    const want = parseVoice(text);
    const kinds = Object.keys(want);
    if (!kinds.length) return problem('Say an agent name, like “open 2 Claude”.', 5000);
    const missing = []; let capped = false; let failure = ''; let total = 0;
    for (const kind of kinds) {
      const info = kindInfo(kind);
      if (!info.available) { missing.push(info.label || kind); continue; }
      for (let i = 0; i < want[kind]; i++) {
        if (T.terms.length >= (T.info.max || 12)) { capped = true; break; }
        try { await create(kind, T.folder); total++; render(); }
        catch (err) { failure = err.message; break; }
      }
      if (capped || failure) break;
    }
    const trouble = failure || (capped ? `That is the limit of ${T.info.max || 12} terminals.` : '') || (missing.length ? `${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not installed here.` : '');
    if (trouble) problem(trouble, 6000);
    else if (total) done();
    else petState('idle');
  }

  wake();

  // Pull the list now so the sidebar badge shows terminals that are still running after a refresh.
  if (store.get('ad.space', 'tasks') === 'terminals') show();
  api('/api/terminals').then((d) => { T.info = d; T.terms = d.terminals; }).catch(() => {});
})();
