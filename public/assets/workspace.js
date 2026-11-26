// Terminal workspace: three panes (Terminal, Browser, Files) with draggable dividers.
//  - Layout: every pane can be resized independently by dragging its divider (or with the arrow keys), hidden, or maximized.
//  - Browser: tabs, back/forward/reload, address bar, "detect my dev server". It is an <iframe>, so a site that forbids
//    being embedded cannot load here; there is always a button to open the page in a normal tab.
//  - Files: a lazy file tree plus a small text editor (Cmd/Ctrl+S saves). If an agent changes the open file on disk,
//    it is reloaded (or you are asked, when you have unsaved edits).
// Uses helpers from app.js (api, store). The terminals themselves live in terminals.js, which fires "tp:render" with the folder.
(() => {
  const q = (s) => document.querySelector(s);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const short = (p) => (p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  const baseOf = (p) => p.split('/').filter(Boolean).pop() || p;
  /** Small DOM builder that sets real attributes (el() in app.js assigns properties, which skips aria-* and data-*). */
  const mk = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids) if (kid != null) n.append(kid);
    return n;
  };

  // ================================================================ layout
  const DEFAULTS = { filesW: 440, bh: 320, bw: 460, treeW: 210, arrange: 'col', vis: { term: true, browser: false, files: false } };
  const saved = store.get('ad.ws', {});
  const L = { ...DEFAULTS, ...saved, arrange: 'col', vis: { ...DEFAULTS.vis, ...(saved.vis || {}), term: true }, max: null };
  const ws = q('#ws');
  const mid = q('#ws-mid');
  const persist = () => store.set('ad.ws', { filesW: L.filesW, bh: L.bh, bw: L.bw, treeW: L.treeW, arrange: L.arrange, vis: L.vis });

  function applyLayout() {
    const v = L.vis;
    ws.style.setProperty('--files-w', `${L.filesW}px`);
    ws.style.setProperty('--bh', `${L.bh}px`);
    ws.style.setProperty('--bw', `${L.bw}px`);
    ws.style.setProperty('--tree-w', `${L.treeW}px`);
    mid.classList.toggle('row', L.arrange === 'row');
    ws.classList.toggle('no-term', !v.term);
    ws.classList.toggle('no-browser', !v.browser);
    ws.classList.toggle('no-files', !v.files);
    ws.classList.toggle('no-mid', !v.term && !v.browser);
    for (const p of ['term', 'browser', 'files']) ws.classList.toggle(`max-${p}`, L.max === p);
    document.querySelectorAll('.ws-toggles [data-pane]').forEach((b) => b.setAttribute('aria-pressed', String(v[b.dataset.pane])));
    document.querySelectorAll('[data-max]').forEach((b) => b.setAttribute('aria-pressed', String(L.max === b.dataset.max)));
  }
  function setVis(pane, on) {
    if (!on && Object.entries(L.vis).filter(([k, x]) => x && k !== pane).length === 0) return; // keep at least one pane
    L.vis[pane] = on;
    if (L.max === pane && !on) L.max = null;
    applyLayout(); persist();
    if (on && pane === 'files') Files.activate();
  }
  document.querySelectorAll('.ws-toggles [data-pane]').forEach((b) => b.addEventListener('click', () => setVis(b.dataset.pane, !L.vis[b.dataset.pane])));
  document.querySelectorAll('[data-hide]').forEach((b) => b.addEventListener('click', () => setVis(b.dataset.hide, false)));
  document.querySelectorAll('[data-max]').forEach((b) => b.addEventListener('click', () => { L.max = L.max === b.dataset.max ? null : b.dataset.max; applyLayout(); }));
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && L.max && !q('#terms-view').hidden && !document.querySelector('.modal:not([hidden])')) { L.max = null; applyLayout(); } });

  /** A divider: drag it with the mouse, nudge it with the arrow keys (Shift = bigger steps), double-click to reset. */
  function divider(handle, { onDrag, onKey, reset }) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      ws.classList.add('dragging');
      handle.classList.add('active');
      const move = (ev) => { onDrag(ev); applyLayout(); };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        ws.classList.remove('dragging');
        handle.classList.remove('active');
        persist();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
    handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 96 : 24;
      const delta = onKey(e.key, step);
      if (delta == null) return;
      e.preventDefault();
      applyLayout(); persist();
    });
    handle.addEventListener('dblclick', () => { reset(); applyLayout(); persist(); });
  }
  // Files pane width: dragging left makes it wider.
  divider(q('#split-files'), {
    onDrag: (e) => { const r = ws.getBoundingClientRect(); L.filesW = clamp(Math.round(r.right - e.clientX), 240, Math.max(240, r.width - 300)); },
    onKey: (k, s) => (k === 'ArrowLeft' ? (L.filesW += s) : k === 'ArrowRight' ? (L.filesW = Math.max(240, L.filesW - s)) : null),
    reset: () => { L.filesW = DEFAULTS.filesW; },
  });
  // Browser vs terminal: height of the browser when stacked, width when side by side.
  divider(q('#split-tb'), {
    onDrag: (e) => {
      const r = mid.getBoundingClientRect();
      if (L.arrange === 'row') L.bw = clamp(Math.round(r.right - e.clientX), 220, Math.max(220, r.width - 260));
      else L.bh = clamp(Math.round(r.bottom - e.clientY), 120, Math.max(120, r.height - 150));
    },
    onKey: (k, s) => {
      const row = L.arrange === 'row';
      const grow = row ? 'ArrowLeft' : 'ArrowUp';
      const shrink = row ? 'ArrowRight' : 'ArrowDown';
      const key = row ? 'bw' : 'bh';
      return k === grow ? (L[key] += s) : k === shrink ? (L[key] = Math.max(120, L[key] - s)) : null;
    },
    reset: () => { L.bh = DEFAULTS.bh; L.bw = DEFAULTS.bw; },
  });
  // File list width inside the Files pane.
  divider(q('#split-tree'), {
    onDrag: (e) => { const r = q('#fl-body').getBoundingClientRect(); L.treeW = clamp(Math.round(r.right - e.clientX), 140, Math.max(140, r.width - 220)); },
    onKey: (k, s) => (k === 'ArrowLeft' ? (L.treeW += s) : k === 'ArrowRight' ? (L.treeW = Math.max(140, L.treeW - s)) : null),
    reset: () => { L.treeW = DEFAULTS.treeW; },
  });
  applyLayout();

  // ================================================================ browser
  const Browser = (() => {
    const B = store.get('ad.br', null) || { tabs: [], active: null };
    let nextId = Math.max(0, ...B.tabs.map((t) => t.id || 0)) + 1;
    const frames = new Map(); // tab id -> iframe
    const url = q('#br-url');
    const body = q('#br-body');
    const note = q('#br-note');
    let noteHidden = false;
    const save = () => store.set('ad.br', { tabs: B.tabs.map((t) => ({ id: t.id, url: t.url, hist: t.hist.slice(-30), i: Math.min(t.i, 29) })), active: B.active });
    const cur = () => B.tabs.find((t) => t.id === B.active) || null;

    const isDashboard = (u) => ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
      && (u.port || (u.protocol === 'https:' ? '443' : '80')) === (location.port || (location.protocol === 'https:' ? '443' : '80'));
    const isLocal = (u) => ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    /** "5173", "localhost:5173" and "example.com" all work. */
    function normalize(input) {
      let u = String(input || '').trim();
      if (!u) return { error: 'Type a web address first.' };
      if (/^\d{2,5}$/.test(u)) u = `localhost:${u}`;
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) {
        const looksLikeHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(u) || (/^[^\s/]+\.[^\s/]+/.test(u) && !/\s/.test(u));
        if (!looksLikeHost) return { error: 'Enter a web address, for example localhost:5173 or example.com.' };
        u = `${/^(localhost|127\.0\.0\.1|\[::1\])/i.test(u) ? 'http' : 'https'}://${u}`;
      }
      let parsed;
      try { parsed = new URL(u); } catch { return { error: 'That is not a valid address.' }; }
      if (!/^https?:$/.test(parsed.protocol)) return { error: 'Only http and https addresses can be opened.' };
      if (isDashboard(parsed)) return { error: 'That is this dashboard itself. Enter the address of your own app.' };
      return { url: parsed.href, local: isLocal(parsed) };
    }

    function addTab(target) {
      const t = { id: nextId++, url: '', hist: [], i: -1 };
      B.tabs.push(t);
      B.active = t.id;
      if (target) navigate(t, target, { quiet: true });
      render(); save();
      return t;
    }
    function closeTab(id) {
      const i = B.tabs.findIndex((t) => t.id === id);
      if (i < 0) return;
      frames.get(id)?.remove();
      frames.delete(id);
      B.tabs.splice(i, 1);
      if (B.active === id) B.active = (B.tabs[i] || B.tabs[i - 1] || {}).id ?? null;
      if (!B.tabs.length) addTab(); else { render(); save(); }
    }
    function navigate(tab, target, { push = true, quiet = false } = {}) {
      if (push) { tab.hist = tab.hist.slice(0, tab.i + 1); tab.hist.push(target); tab.i = tab.hist.length - 1; }
      tab.url = target;
      let f = frames.get(tab.id);
      if (f) f.src = target;
      if (!quiet) { render(); save(); }
    }
    const titleOf = (t) => { if (!t.url) return 'New tab'; try { const u = new URL(t.url); return u.host || t.url; } catch { return t.url; } };

    function render() {
      const tabs = q('#br-tabs');
      tabs.replaceChildren();
      for (const t of B.tabs) {
        const x = mk('button', { type: 'button', class: 'ws-tab-x', title: 'Close tab', 'aria-label': `Close ${titleOf(t)}`, onclick: (e) => { e.stopPropagation(); closeTab(t.id); } }, '×');
        const tab = mk('div', { class: `ws-tab${t.id === B.active ? ' on' : ''}`, role: 'tab', tabindex: 0, 'aria-selected': t.id === B.active, title: t.url || 'New tab' },
          mk('span', { class: 'ws-tab-name', text: titleOf(t) }), x);
        const select = () => { B.active = t.id; render(); save(); };
        tab.addEventListener('click', select);
        tab.addEventListener('keydown', (e) => { if (e.target === tab && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(); } });
        tabs.append(tab);
      }
      const t = cur();
      url.value = t?.url || '';
      q('#br-back').disabled = !t || t.i <= 0;
      q('#br-fwd').disabled = !t || t.i >= t.hist.length - 1;
      q('#br-reload').disabled = !t?.url;
      const ext = q('#br-ext');
      ext.hidden = !t?.url;
      if (t?.url) ext.href = t.url;
      // an external site may refuse to be embedded: say so once, with a way out
      let external = false;
      try { external = Boolean(t?.url) && !isLocal(new URL(t.url)); } catch { /* ignore */ }
      note.hidden = !external || noteHidden;
      if (external && !noteHidden) {
        note.replaceChildren('Many websites refuse to open inside another page. If this stays blank, use ', mk('a', { href: t.url, target: '_blank', rel: 'noopener noreferrer', text: 'Open in your browser ↗' }), '. ',
          mk('button', { type: 'button', class: 'br-note-x', 'aria-label': 'Hide this tip', onclick: () => { noteHidden = true; note.hidden = true; } }, '×'));
      }
      // one iframe per tab, kept alive while hidden so a tab keeps its page
      for (const [id, f] of frames) f.hidden = id !== B.active;
      body.querySelector('.br-empty')?.remove();
      if (t && t.url) {
        if (!frames.has(t.id)) {
          const f = mk('iframe', { class: 'br-frame', title: `Browser tab: ${titleOf(t)}`, sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads', referrerpolicy: 'no-referrer' });
          f.src = t.url;
          frames.set(t.id, f);
          body.append(f);
        }
        frames.get(t.id).hidden = false;
      } else if (t) body.append(emptyState());
    }

    function emptyState() {
      const results = mk('div', { class: 'br-found' });
      const detect = mk('button', { type: 'button', class: 'ws-text', text: 'Detect dev server' });
      detect.addEventListener('click', async () => {
        detect.disabled = true;
        results.replaceChildren(mk('span', { class: 'muted small', text: 'Looking…' }));
        try {
          const { servers } = await api('/api/ws/detect');
          results.replaceChildren();
          if (!servers.length) results.append(mk('span', { class: 'muted small', text: 'No dev server found on the usual ports. Start one in the terminal (for example npm run dev), then try again.' }));
          for (const s of servers) results.append(mk('button', { type: 'button', class: 'ws-text', onclick: () => go(s.url), text: `localhost:${s.port}` }));
        } catch (err) { results.replaceChildren(mk('span', { class: 'muted small', text: err.message })); }
        detect.disabled = false;
      });
      const ns = 'http://www.w3.org/2000/svg';
      const globe = document.createElementNS(ns, 'svg');
      for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '30', height: '30', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) globe.setAttribute(k, v);
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18');
      globe.append(path);
      return mk('div', { class: 'br-empty' }, globe,
        mk('strong', { text: 'Browser' }),
        mk('p', { class: 'muted small', text: 'Type a URL above to open a page next to your terminal. To preview your own app, start it in the terminal and detect it here.' }),
        detect, results);
    }

    function go(input) {
      const r = normalize(input);
      if (r.error) { url.setCustomValidity(r.error); url.reportValidity(); setTimeout(() => url.setCustomValidity(''), 2500); return; }
      const t = cur() || addTab();
      navigate(t, r.url);
    }
    q('#br-bar').addEventListener('submit', (e) => { e.preventDefault(); go(url.value); });
    url.addEventListener('focus', () => url.select());
    url.addEventListener('input', () => url.setCustomValidity(''));
    q('#br-new').addEventListener('click', () => { addTab(); url.focus(); });
    q('#br-back').addEventListener('click', () => { const t = cur(); if (t && t.i > 0) { t.i--; navigate(t, t.hist[t.i], { push: false }); } });
    q('#br-fwd').addEventListener('click', () => { const t = cur(); if (t && t.i < t.hist.length - 1) { t.i++; navigate(t, t.hist[t.i], { push: false }); } });
    q('#br-reload').addEventListener('click', () => { const t = cur(); const f = t && frames.get(t.id); if (f) { const u = t.url; f.src = 'about:blank'; requestAnimationFrame(() => { f.src = u; }); } });

    // restore the last session's tabs (their pages load only when you open them)
    B.tabs = (B.tabs || []).map((t) => ({ id: t.id, url: t.url || '', hist: t.hist || (t.url ? [t.url] : []), i: Number.isInteger(t.i) ? t.i : (t.url ? 0 : -1) }));
    if (!B.tabs.length) addTab(); else { if (!B.tabs.some((t) => t.id === B.active)) B.active = B.tabs[0].id; render(); }
    return { render };
  })();

  // ================================================================ files
  const Files = (() => {
    const states = new Map(); // folder -> { tabs, active, dirs: Map(path -> items), open: Set(path), flat }
    let root = null;
    let err = '';
    const S = () => states.get(root);
    const tabsEl = q('#fl-tabs');
    const editorEl = q('#fl-editor');
    const treeEl = q('#fl-tree');
    const filter = q('#fl-filter');
    const ENC = encodeURIComponent;
    const curTab = () => { const s = S(); return s ? s.tabs.find((t) => t.path === s.active) || null : null; };

    function setFolder(folder) {
      if (folder === root) return;
      root = folder || null;
      err = '';
      filter.value = '';
      if (root && !states.has(root)) states.set(root, { tabs: [], active: null, dirs: new Map(), open: new Set(['']), flat: null });
      renderAll();
      if (root) loadDir('');
    }
    async function loadDir(dir) {
      const s = S();
      if (!s) return;
      try {
        const data = await api(`/api/ws/tree?root=${ENC(root)}&path=${ENC(dir)}`);
        s.dirs.set(dir, data.items);
        err = '';
      } catch (e) { if (!dir) err = e.message; }
      renderTree();
    }

    // ---------------------------------------------------------- tree
    function renderTree() {
      treeEl.replaceChildren();
      const s = S();
      if (!root) { treeEl.append(mk('p', { class: 'fl-hint', text: 'Choose a project folder to see its files.' })); return; }
      if (err) { treeEl.append(mk('p', { class: 'fl-hint', text: err })); return; }
      const f = filter.value.trim().toLowerCase();
      if (f) { renderMatches(f); return; }
      if (!s.dirs.has('')) { treeEl.append(mk('p', { class: 'fl-hint', text: 'Loading…' })); return; }
      const walk = (dir, depth) => {
        for (const it of s.dirs.get(dir) || []) {
          const p = dir ? `${dir}/${it.name}` : it.name;
          const row = mk('button', { type: 'button', class: `fl-row${it.type === 'file' && s.active === p ? ' on' : ''}`, role: 'treeitem', style: `padding-left:${8 + depth * 14}px`, title: p });
          if (it.type === 'dir') {
            const open = s.open.has(p);
            row.setAttribute('aria-expanded', String(open));
            row.append(mk('span', { class: 'fl-caret', text: open ? '▾' : '▸' }), mk('span', { class: 'fl-name dir', text: it.name }));
            row.addEventListener('click', async () => {
              if (s.open.has(p)) s.open.delete(p); else { s.open.add(p); if (!s.dirs.has(p)) await loadDir(p); }
              renderTree();
            });
            treeEl.append(row);
            if (open) walk(p, depth + 1);
          } else {
            row.append(mk('span', { class: 'fl-caret', text: '' }), mk('span', { class: 'fl-name', text: it.name }));
            row.addEventListener('click', () => openFile(p));
            treeEl.append(row);
          }
        }
      };
      walk('', 0);
      if (!(s.dirs.get('') || []).length) treeEl.append(mk('p', { class: 'fl-hint', text: 'This folder is empty.' }));
    }
    async function renderMatches(f) {
      const s = S();
      if (!s.flat) {
        treeEl.append(mk('p', { class: 'fl-hint', text: 'Searching…' }));
        try { s.flat = (await api(`/api/fs/files?path=${ENC(root)}`)).files; } catch { s.flat = []; }
        if (filter.value.trim().toLowerCase() !== f) return;
        treeEl.replaceChildren();
      }
      const hits = s.flat.filter((p) => p.toLowerCase().includes(f)).slice(0, 200);
      if (!hits.length) treeEl.append(mk('p', { class: 'fl-hint', text: 'No files match.' }));
      for (const p of hits) {
        const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
        const row = mk('button', { type: 'button', class: `fl-row${s.active === p ? ' on' : ''}`, role: 'treeitem', title: p }, mk('span', { class: 'fl-name', text: baseOf(p) }), mk('span', { class: 'fl-dir', text: dir }));
        row.addEventListener('click', () => openFile(p));
        treeEl.append(row);
      }
    }
    let filterTimer;
    filter.addEventListener('input', () => { clearTimeout(filterTimer); filterTimer = setTimeout(renderTree, 120); });

    // ---------------------------------------------------------- tabs + editor
    function renderTabs() {
      tabsEl.replaceChildren();
      const s = S();
      for (const t of s ? s.tabs : []) {
        const x = mk('button', { type: 'button', class: 'ws-tab-x', title: 'Close file', 'aria-label': `Close ${baseOf(t.path)}`, onclick: (e) => { e.stopPropagation(); closeFile(t.path); } }, t.dirty ? '●' : '×');
        if (t.dirty) x.classList.add('dirty');
        const tab = mk('div', { class: `ws-tab${s.active === t.path ? ' on' : ''}`, role: 'tab', tabindex: 0, 'aria-selected': s.active === t.path, title: t.path },
          mk('span', { class: 'ws-tab-name', text: baseOf(t.path) }), x);
        const select = () => { s.active = t.path; renderAll(); };
        tab.addEventListener('click', select);
        tab.addEventListener('keydown', (e) => { if (e.target === tab && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(); } });
        tabsEl.append(tab);
      }
      tabsEl.querySelector('.ws-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    async function openFile(p) {
      const s = S();
      if (!s) return;
      let t = s.tabs.find((x) => x.path === p);
      if (!t) {
        try {
          const d = await api(`/api/ws/file?root=${ENC(root)}&path=${ENC(p)}`);
          t = { path: p, text: d.text, orig: d.text, mtime: d.mtime, dirty: false, conflict: false, scroll: 0 };
          s.tabs.push(t);
          err = '';
        } catch (e) {
          err = e.message;
          editorEl.replaceChildren(mk('p', { class: 'fl-hint pad', text: `${p}: ${e.message}` }));
          return;
        }
      }
      s.active = p;
      renderAll();
      editorEl.querySelector('textarea')?.focus({ preventScroll: true });
    }
    function closeFile(p) {
      const s = S();
      const t = s.tabs.find((x) => x.path === p);
      if (t?.dirty && !confirm(`Discard your unsaved changes to ${baseOf(p)}?`)) return;
      const i = s.tabs.findIndex((x) => x.path === p);
      s.tabs.splice(i, 1);
      if (s.active === p) s.active = (s.tabs[i] || s.tabs[i - 1] || {}).path ?? null;
      renderAll();
    }
    const lineNumbers = (text) => { const n = text.split('\n').length; let out = ''; for (let i = 1; i <= n; i++) out += `${i}\n`; return out; };

    function renderEditor() {
      const t = curTab();
      editorEl.replaceChildren();
      if (!root) { editorEl.append(mk('p', { class: 'fl-hint pad', text: 'Choose a project folder to open its files here.' })); return; }
      if (!t) {
        editorEl.append(mk('div', { class: 'fl-empty' }, mk('strong', { text: 'No file open' }), mk('p', { class: 'muted small', text: err || 'Pick a file from the list on the right. Changes are saved to your project with Cmd/Ctrl+S.' })));
        return;
      }
      const gutter = mk('pre', { class: 'fl-gutter', 'aria-hidden': 'true', text: lineNumbers(t.text) });
      const area = mk('textarea', { class: 'fl-text', spellcheck: 'false', wrap: 'off', 'aria-label': `Editing ${t.path}`, autocapitalize: 'off', autocomplete: 'off' });
      area.value = t.text;
      const status = mk('span', { class: 'fl-status-text' });
      const saveBtn = mk('button', { type: 'button', class: 'ws-text', text: 'Save' });
      const paintStatus = () => {
        status.textContent = `${t.path}  ·  ${t.text.split('\n').length} lines  ·  ${t.dirty ? 'Unsaved changes' : 'Saved'}`;
        saveBtn.disabled = !t.dirty;
      };
      const bar = mk('div', { class: 'fl-status' }, status, mk('span', { class: 'spacer' }), saveBtn);
      const conflict = mk('div', { class: 'fl-conflict', role: 'alert', hidden: !t.conflict });
      const paintConflict = () => {
        conflict.hidden = !t.conflict;
        conflict.replaceChildren('This file was changed on disk (probably by an agent). ',
          mk('button', { type: 'button', class: 'ws-text', onclick: () => reloadFromDisk(t, true), text: 'Load the new version' }),
          mk('button', { type: 'button', class: 'ws-text', onclick: () => save(t, true), text: 'Keep mine and overwrite' }));
      };
      paintConflict();
      area.addEventListener('input', () => {
        t.text = area.value;
        t.dirty = t.text !== t.orig;
        gutter.textContent = lineNumbers(t.text);
        gutter.scrollTop = area.scrollTop;
        paintStatus(); renderTabs();
      });
      area.addEventListener('scroll', () => { gutter.scrollTop = area.scrollTop; t.scroll = area.scrollTop; });
      area.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(t); }
        else if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          const { selectionStart: a, selectionEnd: b } = area;
          area.setRangeText('  ', a, b, 'end');
          area.dispatchEvent(new Event('input'));
        }
      });
      saveBtn.addEventListener('click', () => save(t));
      editorEl.append(conflict, mk('div', { class: 'fl-ed' }, gutter, area), bar);
      paintStatus();
      requestAnimationFrame(() => { area.scrollTop = t.scroll || 0; gutter.scrollTop = area.scrollTop; });
      t.ui = { area, gutter, paintStatus, paintConflict };
    }
    async function save(t, force = false) {
      try {
        const r = await api('/api/ws/file', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ root, path: t.path, text: t.text, mtime: t.mtime, force }) });
        t.orig = t.text; t.dirty = false; t.conflict = false; t.mtime = r.mtime;
        renderTabs(); t.ui?.paintStatus(); t.ui?.paintConflict();
      } catch (e) {
        if (/changed on disk/i.test(e.message)) { t.conflict = true; t.ui?.paintConflict(); }
        else { const st = editorEl.querySelector('.fl-status-text'); if (st) st.textContent = `Could not save: ${e.message}`; }
      }
    }
    async function reloadFromDisk(t, announce = false) {
      try {
        const d = await api(`/api/ws/file?root=${ENC(root)}&path=${ENC(t.path)}`);
        t.text = d.text; t.orig = d.text; t.mtime = d.mtime; t.dirty = false; t.conflict = false;
        if (curTab() === t) { const keep = t.ui?.area?.scrollTop; renderEditor(); if (keep != null && t.ui?.area) { t.ui.area.scrollTop = keep; t.ui.gutter.scrollTop = keep; } }
        renderTabs();
      } catch (e) { if (announce) err = e.message; }
    }
    // an agent may edit the file you have open: keep the editor in step
    setInterval(async () => {
      const t = curTab();
      if (!t || !root || document.hidden || q('#terms-view').hidden || !L.vis.files) return;
      try {
        const st = await api(`/api/ws/stat?root=${ENC(root)}&path=${ENC(t.path)}`);
        if (!st.exists || Math.abs(st.mtime - t.mtime) <= 1) return;
        if (!t.dirty) reloadFromDisk(t);
        else if (!t.conflict) { t.conflict = true; t.ui?.paintConflict(); }
      } catch { /* offline */ }
    }, 3000);

    function renderAll() { renderTabs(); renderEditor(); renderTree(); }
    function activate() { if (root) loadDir(''); }
    return { setFolder, activate };
  })();

  // the Terminal pane tells us which folder it is showing
  document.addEventListener('tp:render', (e) => Files.setFolder(e.detail.folder));
})();
