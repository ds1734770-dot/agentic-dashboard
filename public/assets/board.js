// The Board: every agent you ever started in Delta, by project, with what it is doing right now, and a command bar
// to start the next one. Closing a terminal, refreshing the page or restarting Delta never loses an agent from here:
// a stopped row has a Resume button that picks the conversation back up.
//
//   write a task and press Enter      start the chosen agent in the chosen folder with that first task
//   /who                              choose the agent        /where   choose the project folder
//   click a project's name            makes it the "where" (the folder the next task goes to)
//   a link like  http://localhost:3000/#agent=<id>  jumps straight to one agent (`delta agents` prints these)
//
// Uses helpers from app.js ($, el, api, post, store, baseName) and window.DeltaCowork from terminals.js.
// Everything that came from an agent or a folder name goes in through textContent.
(() => {
  const root = document.getElementById('board');
  if (!root) return;
  const short = (p) => String(p || '').replace(/^(\/(Users|home)|[A-Za-z]:\\Users)[\\/][^\\/]+/, '~');
  const B = {
    data: null, fetchedAt: 0, who: store.get('ad.bwho', ''), where: store.get('ad.bwhere', ''),
    menu: null, // { kind: 'cmd' | 'who' | 'where', items: [{label, hint, glyph, run}], idx }
    sure: null, // 'forget:<id>' or 'remove:<folder>' waiting for a second click
    flash: '', key: '', timer: 0, busy: false, error: '',
  };
  const cowork = () => window.DeltaCowork;
  const fmt = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${Math.max(1, s)}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 172_800) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86_400)}d`;
  };
  const elapsed = () => Date.now() - B.fetchedAt; // the server's numbers are from the last fetch: keep their clocks running
  const ageOf = (ts) => (B.data ? B.data.now - ts : 0) + elapsed();

  // ---------------------------------------------------------------- the page
  root.innerHTML = '';
  const top = el('header', { className: 'b-top' });
  const list = el('div', { className: 'b-list' });
  const scroll = el('div', { className: 'b-scroll' }, top, list);
  const menu = el('div', { className: 'b-menu', hidden: true, role: 'listbox', id: 'b-menu' });
  menu.setAttribute('aria-label', 'Choices');
  const input = el('textarea', { id: 'b-input', rows: 1, placeholder: 'write a task', spellcheck: false, autocomplete: 'off' });
  input.setAttribute('aria-label', 'Write a task for the chosen agent');
  input.setAttribute('aria-controls', 'b-menu');
  const whoBtn = el('button', { type: 'button', className: 'b-chip', title: 'Which agent does the work (type /who)' });
  const whereBtn = el('button', { type: 'button', className: 'b-chip', title: 'Which project folder it works in (type /where)' });
  const note = el('span', { className: 'b-note', role: 'status' });
  const cmd = el('div', { className: 'b-cmd' },
    menu,
    el('div', { className: 'b-line' }, el('span', { className: 'b-caret', 'aria-hidden': 'true' }, '›'), input),
    el('div', { className: 'b-meta' }, whoBtn, whereBtn, note));
  root.append(scroll, cmd);

  // ---------------------------------------------------------------- data
  async function fetchBoard() {
    if (B.busy) return;
    B.busy = true;
    try {
      B.data = await api('/api/board');
      B.fetchedAt = Date.now();
      B.error = '';
    } catch (err) {
      // The page files are always fresh, but the server only changes when it is restarted: a 404 here means an older server.
      B.error = /\(404\)/.test(err.message) ? 'The Delta server is older than this page. Restart Delta (stop it, then run npm start) to turn the Board on.' : err.message;
    } finally { B.busy = false; }
    render();
  }
  const visible = () => !root.hidden && !document.hidden;
  function loop() {
    clearInterval(B.timer);
    if (!visible()) return;
    fetchBoard();
    B.timer = setInterval(() => { if (visible()) fetchBoard(); }, 2500);
  }
  document.addEventListener('tp:board', (e) => { if (e.detail.on) loop(); else clearInterval(B.timer); });
  document.addEventListener('visibilitychange', loop);
  setInterval(tickTimes, 1000);
  if (!root.hidden) loop();

  const rows = () => (B.data ? B.data.projects.flatMap((p) => p.sessions) : []);
  const kinds = () => (cowork() ? cowork().kinds() : []);

  /** "who" and "where" always have a sensible value: your last choice, else the first agent / most recent project. */
  function ensureDefaults() {
    const avail = kinds().filter((k) => k.available && k.id !== 'shell');
    if (!avail.some((k) => k.id === B.who)) B.who = (avail.find((k) => k.id === 'claude') || avail[0] || {}).id || '';
    const folders = B.data ? B.data.projects.map((p) => p.folder) : [];
    if (!folders.includes(B.where)) {
      const recent = rows().filter((r) => folders.includes(r.cwd)).sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
      B.where = (recent && recent.cwd) || folders[0] || '';
    }
  }
  function setWho(id) { B.who = id; store.set('ad.bwho', id); paintMeta(); }
  function setWhere(f) { B.where = f; store.set('ad.bwhere', f); paintMeta(); render(true); }

  // ---------------------------------------------------------------- drawing
  const STATE_WORD = { working: 'working', waiting: 'waiting' };
  const stopWord = (r) => (r.phase === 'closed' ? 'closed' : r.phase === 'ended' ? 'quit' : 'stopped');
  const stopWhy = (r) => (r.phase === 'closed' ? 'You closed it.' : r.phase === 'ended' ? 'The agent exited by itself.' : 'Delta was stopped while it was running.');
  // A short name for the task (like "fix-login-bug"), made from Claude's title or what you asked.
  const STOP = new Set('a an the and or to of in on for with my me i we you it is are be can could would please this that these those do does some any just also then so as at by from into about make add want need get let lets let\'s'.split(' '));
  const slug = (r) => {
    const words = String(r.task || r.summary || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));
    const out = []; let len = 0;
    for (const w of words) { if (out.length >= 3 || len + w.length > 26) break; out.push(w); len += w.length + 1; }
    return out.join('-') || 'new-session';
  };
  const runText = (r) => (r.state === 'working' ? fmt(r.runMs + elapsed()) : r.runMs ? fmt(r.runMs) : '–');
  const ageText = (r) => fmt(ageOf(r.lastActiveAt));
  const stateText = (r) => (r.state === 'stopped' ? `${stopWord(r)} ${fmt(r.stateMs + elapsed())} ago` : `${STATE_WORD[r.state]} ${fmt(r.stateMs + elapsed())}`);

  function paintMeta() {
    ensureDefaults();
    const k = kinds().find((x) => x.id === B.who);
    whoBtn.replaceChildren(el('span', { className: 'k' }, 'who'), ...(k && cowork() ? [cowork().glyph(k.id, 'sm')] : []), el('b', {}, k ? k.label : 'choose'));
    whereBtn.replaceChildren(el('span', { className: 'k' }, 'where'), el('b', {}, B.where ? short(B.where) : 'choose'));
    whereBtn.title = B.where || 'Which project folder it works in (type /where)';
    note.textContent = B.error || '';
    note.classList.toggle('bad', Boolean(B.error));
  }

  function tile(n, label, cls) {
    return el('div', { className: `b-tile ${cls}` }, el('b', {}, String(n)), el('span', {}, label));
  }

  function render(force) {
    const d = B.data;
    ensureDefaults();
    const key = JSON.stringify([B.where, B.sure, B.flash, B.error, d && [d.disabled, d.counts, d.projects.map((p) => [p.folder, p.sessions.map((r) => [r.id, r.state, r.phase, r.title, r.task, r.summary, r.continues, r.installed])])]]);
    paintMeta();
    if (key === B.key && !force) return;
    B.key = key;
    const hadFocus = list.contains(document.activeElement) ? document.activeElement.closest('[data-id]')?.dataset.id : null;
    top.replaceChildren();
    list.replaceChildren();
    if (!d) { list.append(el('p', { className: 'b-empty' }, B.error || 'Loading…')); return; }
    if (d.disabled) { list.append(el('p', { className: 'b-empty' }, d.disabled)); return; }
    top.append(
      el('div', { className: 'b-tiles' }, tile(d.counts.agents, 'agents', 'all'), tile(d.counts.working, 'working', 'work'), tile(d.counts.waiting, 'waiting for you', 'wait'), tile(d.counts.stopped, 'stopped, can resume', 'stop')),
      el('p', { className: 'b-hint' }, 'Everything you start here stays on this board, even after you close it or restart Delta.'));
    if (!d.projects.length) {
      list.append(el('p', { className: 'b-empty' }, 'No agents yet. Type a task below, pick who and where with /who and /where, and press Enter.'));
    }
    for (const p of d.projects) list.append(group(p));
    if (hadFocus) list.querySelector(`[data-id="${CSS.escape(hadFocus)}"] .b-main`)?.focus();
    if (B.flash) { const n = list.querySelector(`[data-id="${CSS.escape(B.flash)}"]`); if (n) { n.scrollIntoView({ block: 'nearest' }); setTimeout(() => { if (B.flash) { B.flash = ''; list.querySelector('.b-row.new')?.classList.remove('new'); } }, 2200); } }
  }

  /** Every project folder gets its own colour, by its place on the board, so you can tell them apart at a glance. */
  const PALETTE = ['#ff6b9d', '#ffd166', '#4dd9a0', '#5cc8ff', '#b58cff', '#ff9a52', '#9ae04a', '#ff6b6b', '#2fd5d0', '#e58cff'];
  const folderColor = (folder) => PALETTE[Math.max(0, (B.data ? B.data.projects.findIndex((x) => x.folder === folder) : 0)) % PALETTE.length];

  function group(p) {
    const removing = B.sure === `remove:${p.folder}`;
    const head = el('header', { className: 'b-ghead' },
      el('button', { type: 'button', className: 'b-gname', title: `${p.folder}\nClick to send the next task here`, onclick: () => { setWhere(p.folder); input.focus(); } },
        el('span', { className: 'ic', innerHTML: FOLDER_ICON }), el('b', {}, baseName(p.folder)), el('span', { className: 'path' }, short(p.folder)),
        p.sessions.length ? el('span', { className: 'n' }, `${p.sessions.length}`) : ''),
      el('span', { className: 'b-gacts' },
        el('button', { type: 'button', className: 'b-act', onclick: () => { setWhere(p.folder); input.focus(); }, title: 'Start an agent in this project' }, '+ agent'),
        el('button', { type: 'button', className: `b-act${removing ? ' sure' : ''}`, title: 'Stop listing this project and forget its stopped agents. Your files are not touched.', onclick: () => removeProject(p.folder) }, removing ? 'Remove? files stay' : 'Remove')));
    const g = el('section', { className: `b-group${p.folder === B.where ? ' target' : ''}`, style: `--fc:${folderColor(p.folder)}` }, head);
    if (!p.sessions.length) g.append(el('p', { className: 'b-none' }, 'No agents here yet.'));
    else {
      const ul = el('ul', { className: 'b-rows' });
      for (const r of p.sessions) ul.append(row(r));
      g.append(ul);
    }
    return g;
  }

  function row(r) {
    const stopped = r.state === 'stopped';
    const label = r.task || 'New session';
    const main = el('button', { type: 'button', className: 'b-main', onclick: () => (stopped ? resume(r) : open(r)), title: `${r.title}${r.task ? `\n${r.task}` : ''}\n${stopped ? stopWhy(r) : r.state === 'working' ? 'Working now' : 'Waiting for you'}${stopped && r.continues ? '\nResume picks the conversation back up.' : ''}\nStarted ${new Date(r.createdAt).toLocaleString()}` },
      el('span', { className: 'b-n' }, String(r.n)),
      el('span', { className: `b-dot ${r.state}`, 'aria-hidden': 'true' }),
      el('span', { className: `b-name ${r.state}` }, slug(r)),
      el('span', { className: 'b-run', 'data-t': 'run', title: 'How long the agent worked on its latest task' }, runText(r)),
      el('span', { className: 'b-age', 'data-t': 'age', title: 'Time since it last did anything' }, ageText(r)),
      el('span', { className: 'b-agent' }, ...(cowork() ? [cowork().glyph(r.kind, 'sm')] : []), el('span', {}, r.title)),
      el('span', { className: `b-task${r.summary || r.task ? '' : ' none'}`, title: r.task || '' }, r.summary || r.task || 'New session'));
    main.setAttribute('aria-label', `${r.title}, ${r.task || 'new session'}, ${r.state === 'stopped' ? stopWord(r) : r.state}. ${stopped ? 'Resume' : 'Open'}`);
    const acts = el('span', { className: 'b-acts' });
    if (stopped) {
      acts.append(el('button', { type: 'button', className: 'b-act go', disabled: !r.installed, onclick: () => resume(r), title: r.continues ? 'Reopen it and pick the conversation back up' : 'Start it again in the same folder (this agent cannot continue an old conversation)' }, r.continues ? 'Resume' : 'Start again'),
        el('button', { type: 'button', className: `b-act${B.sure === `forget:${r.id}` ? ' sure' : ''}`, onclick: () => forget(r), title: 'Remove it from the board for good' }, B.sure === `forget:${r.id}` ? 'Forget?' : 'Forget'));
    } else {
      acts.append(el('button', { type: 'button', className: 'b-act go', onclick: () => open(r), title: 'Show its terminal' }, 'Open'),
        el('button', { type: 'button', className: 'b-act', onclick: () => closeAgent(r), title: 'Stop it. It stays on the board and can be resumed.' }, 'Close'));
    }
    return el('li', { className: `b-row ${r.state}${B.flash === r.id ? ' new' : ''}`, 'data-id': r.id }, main, acts);
  }

  /** Seconds tick without rebuilding the list (a rebuild would steal focus and swallow a click). */
  function tickTimes() {
    if (!visible() || !B.data) return;
    const byId = new Map(rows().map((r) => [r.id, r]));
    for (const li of list.querySelectorAll('.b-row')) {
      const r = byId.get(li.dataset.id);
      if (!r) continue;
      const a = li.querySelector('[data-t="run"]'); if (a) a.textContent = runText(r);
      const w = li.querySelector('[data-t="age"]'); if (w) w.textContent = ageText(r);
    }
  }

  // ---------------------------------------------------------------- row actions
  const say = (text, bad) => { B.error = bad ? text : ''; note.textContent = text || ''; note.classList.toggle('bad', Boolean(bad)); if (!bad && text) setTimeout(() => { if (note.textContent === text) note.textContent = ''; }, 5000); };
  async function open(r) { try { await cowork().openSession(r.id); } catch (err) { say(err.message, true); } }
  async function resume(r) {
    say(r.continues ? `Reopening ${r.title}…` : `Starting ${r.title} again…`);
    try { await cowork().openSession(r.id); say(''); } catch (err) { say(err.message, true); fetchBoard(); }
  }
  async function closeAgent(r) {
    try { await api(`/api/terminals/${r.id}`, { method: 'DELETE' }); await cowork().refresh(); } catch (err) { say(err.message, true); }
    fetchBoard();
  }
  function twoStep(token, run) {
    if (B.sure === token) { B.sure = null; return run(); }
    B.sure = token; render();
    setTimeout(() => { if (B.sure === token) { B.sure = null; render(); } }, 3500);
  }
  const forget = (r) => twoStep(`forget:${r.id}`, async () => { try { await api(`/api/board/sessions/${r.id}`, { method: 'DELETE' }); } catch (err) { say(err.message, true); } fetchBoard(); });
  const removeProject = (folder) => twoStep(`remove:${folder}`, async () => {
    try { await api(`/api/board/projects?folder=${encodeURIComponent(folder)}`, { method: 'DELETE' }); cowork().projectRemoved(folder); } catch (err) { say(err.message, true); }
    fetchBoard();
  });

  // ---------------------------------------------------------------- the command bar
  const COMMANDS = [{ word: 'who', hint: 'choose the agent' }, { word: 'where', hint: 'choose the project folder' }];

  function showMenu(kind, items) {
    B.menu = { kind, items, idx: 0 };
    paintMenu();
  }
  function closeMenu() { B.menu = null; menu.hidden = true; menu.replaceChildren(); input.removeAttribute('aria-activedescendant'); }
  function paintMenu() {
    const m = B.menu;
    if (!m || !m.items.length) { if (m) { menu.hidden = false; menu.replaceChildren(el('p', { className: 'b-mnone' }, 'Nothing matches.')); } return; }
    menu.hidden = false;
    menu.replaceChildren(...m.items.map((it, i) => {
      const b = el('button', { type: 'button', id: `b-opt-${i}`, className: `b-opt${i === m.idx ? ' on' : ''}`, role: 'option', tabIndex: -1 },
        ...(it.glyph ? [it.glyph] : []), el('span', { className: 'l' }, it.label), it.hint ? el('span', { className: 'h' }, it.hint) : '');
      b.setAttribute('aria-selected', String(i === m.idx));
      b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the input
      b.addEventListener('mouseenter', () => { m.idx = i; menu.querySelectorAll('.b-opt').forEach((n, j) => { n.classList.toggle('on', j === i); n.setAttribute('aria-selected', String(j === i)); }); });
      b.addEventListener('click', () => choose(i));
      return b;
    }));
    input.setAttribute('aria-activedescendant', `b-opt-${m.idx}`);
    menu.querySelector('.b-opt.on')?.scrollIntoView({ block: 'nearest' });
  }
  function choose(i) { const it = B.menu && B.menu.items[i]; if (it) it.run(); }

  const whoItems = (filter) => kinds().filter((k) => k.id !== 'shell' && (!filter || `${k.label} ${k.id}`.toLowerCase().includes(filter))).map((k) => ({
    label: k.label, hint: k.available ? (k.id === B.who ? 'current' : k.desc) : 'not installed on this computer', glyph: cowork().glyph(k.id, 'sm'), disabled: !k.available,
    run: () => { if (!k.available) return; setWho(k.id); input.value = ''; closeMenu(); say(`Next task goes to ${k.label}.`); },
  }));
  const whereItems = (arg) => {
    const f = arg.trim().toLowerCase();
    const looksLikePath = /^[/~]/.test(arg.trim());
    const matches = (p) => !f || (looksLikePath ? `${p.folder} ${short(p.folder)}` : `${baseName(p.folder)} ${p.folder}`).toLowerCase().includes(f);
    const items = (B.data ? B.data.projects : []).filter(matches).map((p) => {
      const live = p.sessions.filter((s) => s.state !== 'stopped').length;
      return { label: baseName(p.folder), hint: `${short(p.folder)}${p.sessions.length ? ` · ${p.sessions.length} agent${p.sessions.length === 1 ? '' : 's'}${live ? `, ${live} running` : ''}` : ''}`, run: () => { setWhere(p.folder); input.value = ''; closeMenu(); say(`Next task goes to ${short(p.folder)}.`); } };
    });
    if (looksLikePath) items.push({ label: `Use ${arg.trim()}`, hint: 'add this folder', run: () => addFolder(arg.trim()) });
    items.push({ label: 'Browse folders…', hint: 'choose any folder in your home folder', run: browse });
    return items;
  };
  async function addFolder(path) {
    try { const r = await post('/api/board/projects', { folder: path }); setWhere(r.folder); input.value = ''; closeMenu(); say(`Next task goes to ${short(r.folder)}.`); await cowork().refresh(); fetchBoard(); } catch (err) { say(err.message, true); }
  }
  async function browse() {
    closeMenu(); input.value = '';
    const f = await cowork().pickFolder();
    if (f) addFolder(f); else input.focus();
  }

  /** What the text in the bar means: "/" lists commands, "/who" and "/where" open their choices, anything else is a task. */
  function onInput() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 150)}px`;
    const v = input.value;
    if (B.error) say('');
    if (!v.startsWith('/') || v.includes('\n')) return closeMenu();
    const m = /^\/(\w*)(?:\s+([\s\S]*))?$/.exec(v);
    if (!m) return closeMenu();
    const [, word] = m;
    const arg = m[2] === undefined && COMMANDS.some((c) => c.word === word.toLowerCase()) ? '' : m[2]; // a complete "/who" opens its choices right away
    if (arg === undefined) {
      const items = COMMANDS.filter((c) => c.word.startsWith(word.toLowerCase())).map((c) => ({ label: `/${c.word}`, hint: c.hint, run: () => { input.value = `/${c.word} `; onInput(); } }));
      return items.length ? showMenu('cmd', items) : closeMenu();
    }
    const w = word.toLowerCase();
    if (w === 'who') return showMenu('who', whoItems(arg.trim().toLowerCase()));
    if (w === 'where') return showMenu('where', whereItems(arg));
    closeMenu();
  }
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', (e) => {
    const m = B.menu;
    if (m && ['ArrowDown', 'ArrowUp'].includes(e.key) && m.items.length) {
      e.preventDefault();
      m.idx = (m.idx + (e.key === 'ArrowDown' ? 1 : -1) + m.items.length) % m.items.length;
      return paintMenu();
    }
    if (m && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && m.items.length) { e.preventDefault(); return choose(m.idx); }
    if (e.key === 'Escape') { if (m) { e.preventDefault(); closeMenu(); if (/^\/\w*\s*$/.test(input.value)) { input.value = ''; onInput(); } } return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); return submit(); }
    if (e.key === 'ArrowDown' && !input.value) { const first = list.querySelector('.b-main'); if (first) { e.preventDefault(); first.focus(); } }
  });
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input && !menu.contains(document.activeElement)) closeMenu(); }, 120));
  whoBtn.addEventListener('click', () => { input.value = '/who '; input.focus(); onInput(); });
  whereBtn.addEventListener('click', () => { input.value = '/where '; input.focus(); onInput(); });

  async function submit() {
    const text = input.value.trim();
    if (!text) return;
    if (text.startsWith('/') && /^\/\w+(\s|$)/.test(text)) return say('Unknown command. Try /who or /where.', true);
    ensureDefaults();
    if (!B.who) return say('No agent is installed here yet. Open “Agents on this computer” to see how to add one.', true);
    if (!B.where) return say('Choose a project folder first: type /where.', true);
    input.disabled = true;
    try {
      const t = await cowork().launch(B.who, B.where, text);
      input.value = ''; onInput();
      B.flash = t.id;
      say(`Started ${t.title} in ${short(B.where)}. It is on the board below.`);
      await fetchBoard();
    } catch (err) { say(err.message, true); } finally { input.disabled = false; input.focus(); }
  }

  // ---------------------------------------------------------------- keyboard around the list
  list.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp'].includes(e.key) || !e.target.classList.contains('b-main')) return;
    const all = [...list.querySelectorAll('.b-main')];
    const i = all.indexOf(e.target);
    e.preventDefault();
    if (e.key === 'ArrowUp' && i === 0) return input.focus();
    all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.target.closest('textarea, input') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); input.focus(); input.value = '/'; onInput(); }
  });

  // ---------------------------------------------------------------- links: #agent=<id>
  async function followLink() {
    const m = /^#agent=([\w-]{4,64})$/.exec(location.hash);
    if (!m) return;
    history.replaceState(null, '', location.pathname + location.search);
    try { await cowork().openSession(m[1]); } catch (err) { await cowork().show(); cowork().setBoard(true); say(err.message, true); }
  }
  addEventListener('hashchange', followLink);
  setTimeout(followLink, 300);
  paintMeta();
})();
