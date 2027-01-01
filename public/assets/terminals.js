// Terminal workspace: real terminals (shell, Claude, Codex, Antigravity) in a project folder.
// Rendering is xterm.js; each terminal is a server-side PTY reached over /ws/term. Terminals keep running
// when you leave this view or refresh the page, and re-attach with their recent output.
// Uses helpers from app.js ($, el, api, post, store, baseName, FOLDER_ICON). All text goes in via textContent.
(() => {
  const q = (s) => document.querySelector(s);
  // One drawn mark per agent (24x24, strokes use currentColor).
  const INK = { shell: '#e8e8ea', claude: '#d97757', codex: '#10a37f', antigravity: '#4285f4', gemini: '#8ab4f8', cursor: '#f2f2f2', opencode: '#9aa0a6', qwen: '#a78bfa', kimi: '#60a5fa', copilot: '#c9a7ff', amp: '#ff6b6b', droid: '#fb923c', goose: '#94a3b8', aider: '#4ade80', crush: '#f472b6', cline: '#e5e5e5', glm: '#38bdf8', 'kimi-k2': '#60a5fa', deepseek: '#4d8dff', _agent: '#b8b8c0' }; // icon colour on the dark menus (new agents found on the computer get the generic spark)
  const ICONS = {
    shell: '<rect x="3" y="4.5" width="18" height="15" rx="3.5"/><path d="m7.5 10 3 2.4-3 2.4M13 15h3.5"/>',
    claude: '<path d="M12 2.8v18.4M2.8 12h18.4M5.5 5.5l13 13M18.5 5.5l-13 13" stroke-width="2.3"/>',
    codex: '<rect x="9" y="2.6" width="6" height="18.8" rx="3"/><rect x="9" y="2.6" width="6" height="18.8" rx="3" transform="rotate(60 12 12)"/><rect x="9" y="2.6" width="6" height="18.8" rx="3" transform="rotate(120 12 12)"/>',
    antigravity: '<path d="M12 3.2 19.6 20 12 15.6 4.4 20Z"/><path d="M12 15.6V9.5" opacity=".55"/>',
    _agent: '<path d="M12 3.5 14 10l6.5 2-6.5 2-2 6.5-2-6.5-6.5-2 6.5-2Z"/>',
  };
  const iconSvg = (kind, size = 16) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[kind] || (kind ? ICONS._agent : ICONS.shell)}</svg>`;
  /** A coloured tile holding the agent's mark. */
  const glyphEl = (kind, cls = '') => {
    const g = el('span', { className: ('tp-glyph ' + cls).trim() });
    if (kind && !ICONS[kind] && window.DeltaAgentIcons?.has(kind)) { // agents without a drawn mark here get their brand tile
      g.innerHTML = window.DeltaAgentIcons.svg(kind);
      g.style.background = 'transparent';
      return g;
    }
    g.innerHTML = iconSvg(kind, cls === 'sm' ? 11 : 14);
    g.style.background = '#111'; g.style.color = INK[kind] || INK._agent;
    return g;
  };
  const short = (p) => p.replace(/^(\/(Users|home)|[A-Za-z]:\\Users)[\\/][^\\/]+/, '~');

  /** Two projects side by side: {folders: [a, b], dir: 'row' | 'col', ratio: share of the first}. null = one project. */
  function loadSplit() {
    const sp = store.get('ad.tsplit', null);
    if (!sp || !Array.isArray(sp.folders) || sp.folders.length !== 2 || !sp.folders[0] || !sp.folders[1] || sp.folders[0] === sp.folders[1]) return null;
    return { folders: [...sp.folders], dir: sp.dir === 'col' ? 'col' : 'row', ratio: Math.max(.22, Math.min(.78, Number(sp.ratio) || .5)) };
  }
  const T = {
    info: { enabled: true, kinds: [], max: 12 },
    tasks: store.get('ad.tasks', {}), // terminal id -> {text, at}: the last prompt typed into it
    terms: [], // [{id, kind, title, cwd, exited}] from the server
    live: new Map(), // id -> {term, fit, ws, host, status, lastOut, tries}
    folder: store.get('ad.tfolder', null),
    layout: store.get('ad.tlayout', 'tabs'), // 'tabs' = one terminal at a time; 'auto' | 'cols' | 'rows' = several side by side
    focus: null,
    max: null,
    open: false,
    split: loadSplit(), // T.folder is always the project you are working in: the focused side when two are open
    fmap: {}, // folder -> the terminal shown (tabs layout) or last used in it
    seen: [], // folders in the order first seen, so the sidebar never reshuffles when focus moves
    projects: [], // folders Delta remembers (ledger): they stay in the sidebar after their last agent is closed
    board: true, // the Board (every agent, running or stopped) instead of the terminals; a fresh page load lands here
  };
  const gone = new Set(); // tiles that finished closing and are about to be stopped: keep them hidden if a re-render happens
  const listOf = (f) => T.terms.filter((t) => t.cwd === f);
  const inFolder = () => listOf(T.folder);
  const shownFolders = () => (T.split ? T.split.folders : T.folder ? [T.folder] : []);
  const saveSplit = () => store.set('ad.tsplit', T.split);
  const kindInfo = (id) => T.info.kinds.find((k) => k.id === id) || { label: id, available: true };
  /** The agent is shown as plain "Claude": fix the label from a server that still says "Claude Code", and old "Claude Code 2" titles. */
  function useInfo(d) {
    for (const k of d.kinds || []) if (k.id === 'claude') k.label = 'Claude';
    for (const t of d.terminals || []) {
      const m = t.kind === 'claude' && /^Claude Code (\d+)$/.exec(t.title);
      if (!m) continue;
      t.title = `Claude ${m[1]}`;
      api(`/api/terminals/${t.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: t.title }) }).catch(() => {});
    }
    return d;
  }

  // ---------------------------------------------------------------- view switching
  function show() {
    T.open = true;
    for (const id of ['home', 'thread']) $(id).hidden = true;
    q('#terms-view').hidden = false;
    setSpace('terminals');
    document.querySelectorAll('#runs li').forEach((li) => li.classList.remove('active'));
    applyBoard();
    return refresh();
  }
  function hide() {
    if (!T.open) return;
    T.open = false;
    q('#terms-view').hidden = true;
    applyBoard();
    $(typeof state !== 'undefined' && state.runId ? 'thread' : 'home').hidden = false; // back to where you were in Tasks
    setSpace('tasks');
  }
  /** Two separate spaces, like Chat and Cowork: the sidebar and the whole screen change with it. */
  function setSpace(space) {
    const terms = space === 'terminals';
    document.querySelector('.layout').classList.toggle('space-terms', terms);
    document.body.classList.toggle('space-terms', terms); // the top bar shows Chat or Cowork controls
    $('side-tasks').hidden = terms;
    $('side-terms').hidden = !terms;
    $('open-terms').setAttribute('aria-current', terms ? 'page' : 'false');
    $('space-tasks').setAttribute('aria-current', terms ? 'false' : 'page');
    store.set('ad.space', space);
  }
  /** Board = the overview of every agent; otherwise the terminals. Only one of the two is on screen. */
  function applyBoard() {
    const on = T.open && T.board;
    q('#ws').hidden = on;
    q('#board').hidden = !on;
    q('#terms-view').classList.toggle('board-mode', on);
    document.body.classList.toggle('board-on', on);
    q('#tp-board').setAttribute('aria-current', String(on));
    document.dispatchEvent(new CustomEvent('tp:board', { detail: { on } }));
  }
  function setBoard(on) {
    if (T.board === on) return;
    T.board = on;
    applyBoard();
    if (!on) { render(); scheduleRefit(); }
  }
  q('#tp-board').addEventListener('click', () => { if (!T.open) return show(); setBoard(true); });
  $('open-terms').addEventListener('click', show);
  $('space-tasks').addEventListener('click', hide);
  // Leaving for the home page or a thread: app.js shows its own view, we only have to get out of the way.
  document.addEventListener('click', (e) => { if (e.target.closest('#new-run, #runs')) hide(); }, true);

  // ---------------------------------------------------------------- server sync
  async function refresh() {
    let data;
    try { data = useInfo(await api('/api/terminals')); } catch (err) { banner(err.message, true); return; }
    T.info = data;
    T.terms = stamp(data.terminals);
    T.projects = data.projects || [];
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
  /** Start a terminal. `focus: false` keeps the current one active (the rest of a team lands in its tabs). */
  async function create(kind, cwd = T.folder, title, { focus = true } = {}) {
    if (!cwd) { chooseFolderNative(); throw new Error('Choose a folder first.'); }
    const t = await post('/api/terminals', { kind, cwd, title: title || autoTitle(kind, cwd) });
    T.terms.push(t);
    T.folder = t.cwd;
    if (focus || !T.focus) T.focus = t.id;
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

  // ---------------------------------------------------------------- arrival & closing choreography (effects: fx.js)
  // Launch: sparks where you clicked, a comet flies to the terminal's place (its column opens smoothly in the side by
  // side / stacked layouts), lands as a CRT power-on, two stars race around the frame, the header spins and decrypts in.
  // Close: CRT power-off, then its column closes. All DOM animations are keyed to the launch time, so a re-render
  // (which rebuilds the tiles) resumes them where they were instead of cutting them off.
  const P = FX.PACE;
  const A = { FLIGHT: 470 * P, LINE: 210 * P, OPEN: 430 * P, LAP: 1050 * P, GLOW: 650 * P, SLOT: 560 * P, CLOSE: 360 * P, STAGGER: 240 * P };
  const ARRIVAL_MS = A.FLIGHT + A.LINE + A.OPEN + A.LAP + A.GLOW;
  const arriving = new Map(); // id -> launch time (performance.now())
  const closing = new Map(); // id -> close time
  const motion = () => !FX.reduced && T.open;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shown = (n) => (n && n.getClientRects().length ? n : null);
  const tileNode = (id) => shown(q(`#tp-groups .tp-tile[data-tid="${id}"]`));
  const tabNode = (id) => shown(q(`#tp-groups .ws-tabs .ws-tab[data-tid="${id}"]`));
  const rectOf = (n) => (n ? n.getBoundingClientRect() : null);
  const radiusOf = (n) => (n ? parseFloat(getComputedStyle(n).borderTopLeftRadius) || 0 : 0);
  const centerOf = (n) => { const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const clickPoint = (e, n) => (e && e.clientX ? { x: e.clientX, y: e.clientY } : centerOf(n));
  const stageOrigin = () => { const r = (SLOTS.find((x) => x.folder === T.folder) || SLOTS[0]).stage.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - 40 }; };
  const inkOf = (kind) => FX.rgb(INK[kind] || '#e8e8ea');
  const spark = (o, kind) => { if (motion()) FX.sparks(o.x, o.y, inkOf(kind)); };

  /** The new terminal `t` flies in from `origin` (where you clicked). Call it before the render that shows `t`. */
  function arrive(t, origin) {
    if (!motion()) return;
    arriving.set(t.id, performance.now());
    setTimeout(() => arriving.delete(t.id), ARRIVAL_MS + 100);
    scrambleTitles();
    const c = inkOf(t.kind);
    FX.comet(origin || stageOrigin(), () => rectOf(tileNode(t.id) || tabNode(t.id)), c, A.FLIGHT).then(() => {
      if (tileNode(t.id)) {
        const rect = () => rectOf(tileNode(t.id)), rad = () => radiusOf(tileNode(t.id));
        FX.crtOn(rect, rad, c, A.LINE, A.OPEN);
        FX.shock(rect, rad, c);
        FX.lap(rect, rad, c, A.LAP, A.GLOW);
      } else if (tabNode(t.id)) { // tabs layout and not the one on screen: it lands in its tab
        const m = centerOf(tabNode(t.id));
        FX.sparks(m.x, m.y, c);
        FX.lap(() => rectOf(tabNode(t.id)), () => radiusOf(tabNode(t.id)), c, A.LAP * .6, A.GLOW * .6, .6);
      }
    });
  }

  /** Plays (or resumes, after a re-render) the arrival on a freshly built tile. */
  function dressArrival(node, t, parts) {
    const t0 = arriving.get(t.id);
    if (t0 == null) return;
    const now = performance.now() - t0;
    const { FLIGHT: F, LINE: L, OPEN: O } = A, D = F + L + O;
    const rr = T.layout === 'tabs' ? 0 : 12, clip = (v) => `inset(${v} round ${rr}px)`;
    const run = (target, frames, opts) => { if (!target) return; const a = target.animate(frames, { fill: 'backwards', ...opts }); a.currentTime = now; };
    run(node, [ // hidden while the comet flies, then the CRT power-on: a line across the middle that opens up and down
      { clipPath: clip('50% 50% 50% 50%'), filter: 'brightness(3) blur(4px)' },
      { offset: F / D, clipPath: clip('50% 50% 50% 50%'), filter: 'brightness(3) blur(4px)', easing: FX.EASE.out },
      { offset: (F + L) / D, clipPath: clip('calc(50% - 1px) 0% calc(50% - 1px) 0%'), filter: 'brightness(2.4) blur(3px)', easing: FX.EASE.drawer },
      { clipPath: clip('0% 0% 0% 0%'), filter: 'brightness(1) blur(0px)' },
    ], { duration: D });
    const flash = el('div', { className: 'tp-flash' });
    flash.style.setProperty('--ink', INK[t.kind] || '#e8e8ea');
    node.append(flash);
    run(flash, [{ opacity: 0 }, { opacity: 1, offset: .25 }, { opacity: 0 }], { delay: F, duration: 1100 * P, easing: 'ease-out', fill: 'both' });
    run(parts.glyph, [{ transform: 'scale(0) rotate(-140deg)', opacity: 0 }, { transform: 'scale(1.25) rotate(10deg)', opacity: 1, offset: .62 }, { transform: 'none', opacity: 1 }], { delay: F + L + 60 * P, duration: 640 * P, easing: FX.EASE.out });
    run(parts.dot, [{ opacity: 0, transform: 'scale(0)' }, { opacity: 1, transform: 'none' }], { delay: F + L + 300 * P, duration: 300 * P, easing: FX.EASE.out });
    run(parts.cwd, [{ opacity: 0, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { delay: F + L + 360 * P, duration: 420 * P, easing: FX.EASE.out });
    for (const b of parts.buttons) run(b, [{ opacity: 0 }, { opacity: 1 }], { delay: F + L + 500 * P, duration: 300 * P });
    run(parts.body, [{ opacity: 0, filter: 'blur(6px)' }, { opacity: 1, filter: 'blur(0px)' }], { delay: F + L + O * .3, duration: 520 * P, easing: FX.EASE.out });
  }
  /** A tab of a terminal that is arriving pops in when its comet lands. */
  function dressArrivalTab(tab, id) {
    const t0 = arriving.get(id);
    if (t0 == null) return;
    const a = tab.animate([{ opacity: 0, transform: 'translateY(6px) scale(.9)' }, { opacity: 1, transform: 'none' }], { delay: A.FLIGHT * .85, duration: 420 * P, easing: FX.EASE.out, fill: 'backwards' });
    a.currentTime = performance.now() - t0;
  }

  // DecryptedText-style title: scrambled letters resolve one by one, left to right (tile title and tab name).
  const POOL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#$%&*<>/';
  let scrambleTimer = 0;
  function scrambleTitles() {
    if (scrambleTimer) return;
    const tick = () => {
      const now = performance.now();
      let busy = false;
      for (const [id, t0] of arriving) {
        const t = T.terms.find((x) => x.id === id);
        if (!t) continue;
        const i = Math.floor((now - (t0 + A.FLIGHT + A.LINE + 100 * P)) / (38 * P)) - 6;
        const done = i > t.title.length;
        if (!done) busy = true;
        const text = done ? t.title : [...t.title].map((ch, k) => (ch === ' ' || k < i ? ch : POOL[(Math.random() * POOL.length) | 0])).join('');
        const input = q(`#tp-groups .tp-tile[data-tid="${id}"] .tp-title`);
        if (input && document.activeElement !== input && input.value !== text) input.value = text;
        const name = q(`#tp-groups .ws-tabs .ws-tab[data-tid="${id}"] .ws-tab-name`);
        if (name && name.textContent !== text) name.textContent = text;
      }
      scrambleTimer = busy ? setTimeout(tick, 38) : 0;
    };
    tick();
  }

  /** Close with the power-off animation (instantly when motion is reduced or it is not on screen). */
  async function closeTerm(id, opts) {
    const t = T.terms.find((x) => x.id === id);
    if (!t || closing.has(id)) return;
    const node = tileNode(id), tab = tabNode(id);
    if (!motion() || !node) {
      if (tab && motion()) await tab.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(.92)' }], { duration: 200 * P, easing: FX.EASE.out, fill: 'forwards' }).finished;
      return kill(id, opts);
    }
    closing.set(id, performance.now());
    arriving.delete(id);
    dressClosing(node, id);
    if (tab) tab.animate([{ opacity: 1 }, { opacity: 0 }], { duration: A.CLOSE, fill: 'forwards' });
    FX.crtOff(() => rectOf(tileNode(id)), () => radiusOf(tileNode(id)), inkOf(t.kind), A.CLOSE);
    const slots = animateSlots();
    await wait(A.CLOSE + (slots ? A.SLOT : 0));
    gone.add(id);
    try { await kill(id, opts); } finally { gone.delete(id); closing.delete(id); }
  }
  function dressClosing(node, id) {
    const t0 = closing.get(id);
    if (t0 == null) return;
    const rr = T.layout === 'tabs' ? 0 : 12, clip = (v) => `inset(${v} round ${rr}px)`;
    const a = node.animate([
      { clipPath: clip('0% 0% 0% 0%'), filter: 'brightness(1)' },
      { offset: .55, clipPath: clip('calc(50% - 1px) 0% calc(50% - 1px) 0%'), filter: 'brightness(2.6)' },
      { clipPath: clip('calc(50% - 1px) 50% calc(50% - 1px) 50%'), filter: 'brightness(3)' },
    ], { duration: A.CLOSE, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' });
    a.currentTime = performance.now() - t0;
    node.style.pointerEvents = 'none';
  }

  // Side by side / stacked: a new terminal's column (row) grows from nothing and a closing one shrinks away, while the
  // others glide to make room. Terminals are not refitted mid-glide (that would resize the agents' screens every frame).
  const slotAnims = new Map(); // stage -> its running glide
  let dockBusy = 0; // a side is opening, closing or moving: do not refit terminals mid-glide
  const gliding = () => slotAnims.size > 0 || dockBusy > 0;
  function animateSlots() {
    let any = false;
    for (const sl of SLOTS) if (sl.folder && !sl.group.hidden && animateSlot(sl)) any = true;
    return any;
  }
  function animateSlot(sl) {
    const stage = sl.stage;
    const prev = slotAnims.get(stage);
    if (prev) { prev.cancel(); slotAnims.delete(stage); }
    const list = listOf(sl.folder);
    const prop = T.layout === 'cols' ? 'gridTemplateColumns' : T.layout === 'rows' ? 'gridTemplateRows' : null;
    if (!prop || !motion() || list.length < 2 || stage.classList.contains('has-max') || stage.classList.contains('wrapped')) return false;
    const now = performance.now();
    const clamp = (x) => Math.max(0, Math.min(1, x));
    const share = (id, tm) => {
      if (closing.has(id)) return 1 - FX.eIO(clamp((tm - closing.get(id) - A.CLOSE) / A.SLOT));
      return arriving.has(id) ? FX.eIO(clamp((tm - arriving.get(id)) / A.SLOT)) : 1;
    };
    const end = Math.max(...list.map((t) => (closing.has(t.id) ? closing.get(t.id) + A.CLOSE + A.SLOT : arriving.has(t.id) ? arriving.get(t.id) + A.SLOT : 0)));
    if (end <= now) return false;
    const dur = end - now, N = 18, frames = [];
    for (let i = 0; i <= N; i++) {
      const tm = now + (dur * i) / N;
      frames.push({ [prop]: list.map((t) => `minmax(0px, ${Math.max(.001, share(t.id, tm)).toFixed(4)}fr)`).join(' ') });
    }
    const anim = stage.animate(frames, { duration: dur });
    slotAnims.set(stage, anim);
    anim.onfinish = () => { if (slotAnims.get(stage) === anim) slotAnims.delete(stage); scheduleRefit(); };
    return true;
  }
  // Tell the agent's PTY the size this pane really is. xterm only reports a CHANGE, so a message lost while the socket
  // was closed, or another screen (the phone) resizing the same terminal, would leave the agent drawing at the wrong
  // width: wrapped mid-word, overlapping. So the size is re-sent on every refit, on focus and every few seconds
  // (the server ignores a size it already has).
  const syncSize = (r) => {
    if (!r.term.element || !r.host.offsetWidth || r.term.cols < 2) return; // hidden: it has no real size
    send(r, { t: 'size', c: r.term.cols, r: r.term.rows });
  };
  const fitNow = (r) => { if (gliding()) return; try { r.fit.fit(); syncSize(r); } catch { /* hidden */ } };

  // Browser zoom (or moving to another screen) changes the character size without necessarily resizing the tile:
  // re-measure and refit every terminal, then once more after layout has settled.
  function refitAll() {
    if (gliding()) return; // refitted when the glide ends
    for (const r of T.live.values()) {
      try { r.term.clearTextureAtlas && r.term.clearTextureAtlas(); r.fit.fit(); syncSize(r); r.term.refresh(0, Math.max(0, r.term.rows - 1)); } catch { /* hidden */ }
    }
  }
  let refitTimer = null;
  const scheduleRefit = () => { requestAnimationFrame(refitAll); clearTimeout(refitTimer); refitTimer = setTimeout(refitAll, 200); };
  addEventListener('resize', scheduleRefit);
  addEventListener('focus', scheduleRefit);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleRefit(); });
  setInterval(() => { if (!document.hidden && !gliding()) for (const r of T.live.values()) syncSize(r); }, 4000);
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
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13, cursorBlink: true, cursorStyle: 'block', cursorInactiveStyle: 'outline', scrollback: 5000,
      theme: { background: '#000000', foreground: '#d4d4d6', cursor: '#e6e6e8', cursorAccent: '#000000', selectionBackground: 'rgba(255,255,255,.18)' },
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(host);
    r = { typed: '', term, fit, host, ws: null, status: 'idle', lastOut: 0, lastIn: 0, tries: 0, closed: false };
    T.live.set(t.id, r);
    term.onData((d) => { r.lastIn = Date.now(); send(r, { t: 'in', d }); trackInput(t, r, d); });
    term.onResize(({ cols, rows }) => { r.lastIn = Date.now(); send(r, { t: 'size', c: cols, r: rows }); });
    // let Cmd/Ctrl+C copy when text is selected, otherwise it is the usual interrupt
    term.attachCustomKeyEventHandler((e) => !(e.type === 'keydown' && (e.metaKey || e.ctrlKey) && e.key === 'c' && term.hasSelection()));
    // paste a screenshot / drop an image file straight onto this terminal
    host.addEventListener('paste', (e) => {
      const cd = e.clipboardData;
      const files = [...(cd?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); e.stopPropagation(); uploadInto(files, [t.id]); return; }
      if (cd?.getData('text/plain')) return; // the normal case: xterm pastes it
      // Nothing usable yet. Universal Clipboard (copied on an iPhone/iPad) only promises its data to the Mac and
      // fetches it on demand, so the instant synchronous read above comes back empty. Ask the async Clipboard API,
      // which waits for the device to hand the data over, and paste whatever arrives.
      e.preventDefault(); e.stopPropagation();
      const alt = cd?.getData('text/uri-list') || htmlText(cd?.getData('text/html'));
      if (alt) { term.paste(alt); return; }
      pasteFromClipboardApi(t, term);
    }, true);
    host.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
    host.addEventListener('drop', (e) => {
      const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      uploadInto(files, [t.id]);
    }, true);
    new ResizeObserver(() => fitNow(r)).observe(body);
    host.addEventListener('focusin', () => fitNow(r));
    connect(t, r);
    return r;
  }
  const htmlText = (html) => (html ? (new DOMParser().parseFromString(html, 'text/html').body.textContent || '') : '');
  /** Slow-path paste (e.g. Universal Clipboard from an iPhone): wait for the clipboard, then paste text or upload an image. */
  async function pasteFromClipboardApi(t, term) {
    try {
      if (navigator.clipboard?.read) {
        for (const item of await navigator.clipboard.read()) {
          const img = item.types.find((ty) => ty.startsWith('image/'));
          if (img) {
            const blob = await item.getType(img);
            uploadInto([new File([blob], `pasted.${img.split('/')[1] || 'png'}`, { type: img })], [t.id]);
            return;
          }
          for (const ty of ['text/plain', 'text/uri-list', 'text/html']) {
            if (!item.types.includes(ty)) continue;
            const raw = await (await item.getType(ty)).text();
            const text = ty === 'text/html' ? htmlText(raw) : raw;
            if (text) { term.paste(text); return; }
          }
        }
      }
      const text = await navigator.clipboard?.readText?.();
      if (text) term.paste(text);
    } catch (err) {
      console.warn('[terminal] paste failed:', err);
    }
  }
  /** Remember the last prompt typed into an agent terminal; the sidebar shows a short summary of it. */
  function trackInput(t, r, d) {
    if (t.kind === 'shell') return;
    if (d.includes('\x1b[200~')) { // a paste arrives in one piece, wrapped in bracketed-paste markers
      r.typed += d.replace(/\x1b\[20[01]~/g, '').replace(/[\r\n]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '');
      return;
    }
    if (d.startsWith('\x1b')) return; // arrow keys, focus and mouse reports
    for (const ch of d) {
      if (ch === '\r' || ch === '\n') {
        const line = r.typed.trim();
        r.typed = '';
        if (line.length > 3 && !line.startsWith('/')) {
          T.tasks[t.id] = { text: line, at: Date.now() };
          store.set('ad.tasks', T.tasks);
          t.task = line;
          api(`/api/terminals/${t.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: line }) }).catch(() => {});
          renderFolders();
        }
      } else if (ch === '\x7f') r.typed = r.typed.slice(0, -1);
      else if (ch >= ' ') r.typed += ch;
    }
  }
  const ECHO_MS = 1000;
  const send = (r, msg) => { if (r.ws && r.ws.readyState === 1) r.ws.send(JSON.stringify(msg)); };
  /** For the phone key bar (mobile.js): type raw keys (Esc, Tab, arrows, Ctrl+C) into the terminal on screen. */
  window.deltaTerm = { type(d) { const r = T.live.get(T.focus); if (!r) return false; r.lastIn = Date.now(); send(r, { t: 'in', d }); return true; } };

  function connect(t, r) {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/term?id=${encodeURIComponent(t.id)}`);
    r.ws = ws;
    ws.onopen = () => {
      r.tries = 0;
      r.lastIn = Date.now(); // the replay below is old output, not new work
      r.term.reset(); // the server replays recent output, so start clean
      r.status = t.exited ? 'exited' : 'idle';
      fitNow(r);
      send(r, { t: 'size', c: r.term.cols, r: r.term.rows });
      paint(t.id);
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'out') {
        r.term.write(m.d);
        // Mouse moves, focus changes, typing and resizes make the agent redraw. That is not work, so output that
        // follows your own input within ECHO_MS never starts "Working" (it can continue a stretch already running).
        const now = Date.now();
        if (r.status === 'busy' || now - r.lastIn >= ECHO_MS) { r.lastOut = now; if (r.status !== 'busy') { r.status = 'busy'; paint(t.id); } }
      }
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
    note.append(el('button', { type: 'button', onclick: () => restart(t) }, 'Restart'), el('button', { type: 'button', onclick: () => closeTerm(t.id) }, 'Close'));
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
    const r = T.live.get(id);
    if (r) document.querySelectorAll(`[data-tid="${id}"] .tp-dot`).forEach((dot) => { dot.className = `tp-dot ${r.status}`; dot.title = r.status === 'lost' ? 'Reconnecting…' : r.status; });
    renderFolders();
    syncLogo();
  }

  // ---------------------------------------------------------------- render
  // ---------------------------------------------------------------- groups: one per project on screen
  // Normally one project fills the terminal pane. Drag a project from the sidebar (or a project header) onto the left,
  // right, top or bottom edge to open a second one beside it; each side keeps its own terminals and tabs.
  const SLOTS = [];
  const groupsEl = q('#tp-groups');
  const wsEl = q('#ws');
  const GRIP = '<svg viewBox="0 0 12 16" width="12" height="16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="3" r="1.3"/><circle cx="8.5" cy="3" r="1.3"/><circle cx="3.5" cy="8" r="1.3"/><circle cx="8.5" cy="8" r="1.3"/><circle cx="3.5" cy="13" r="1.3"/><circle cx="8.5" cy="13" r="1.3"/></svg>';
  const TINTS = ['#b9bcc6', '#6fbf98', '#d9ad4a', '#7aa2f7', '#e5786d', '#c58af9'];
  const tints = store.get('ad.tints', {});
  const tintOf = (f) => {
    if (!tints[f]) { tints[f] = TINTS[Object.keys(tints).length % TINTS.length]; store.set('ad.tints', tints); }
    return tints[f];
  };
  /** How many terminals sit side by side: as many as the layout asks for, but never narrower than MIN_TILE.
   *  Too many for the width -> a balanced grid (4 in a narrow side = 2x2, 3 = two and one wide), never slivers. */
  const MIN_TILE = 300;
  function fitCols(sl) {
    const stage = sl.stage;
    if (!sl.folder || stage.classList.contains('tabs-mode')) return;
    const tiles = [...stage.querySelectorAll(':scope > .tp-tile')], n = tiles.length;
    if (!n) return;
    const want = T.layout === 'rows' ? 1 : T.layout === 'cols' ? n : n <= 1 ? 1 : n <= 4 ? 2 : 3;
    const room = stage.clientWidth - 16; // the stage has 8px padding each side
    let cols = want;
    if (room > 0) {
      cols = Math.max(1, Math.min(want, Math.floor((room + 8) / (MIN_TILE + 8))));
      if (cols < n && cols > 1) cols = Math.ceil(n / Math.ceil(n / cols)); // balance the rows
    }
    stage.style.setProperty('--cols', String(cols));
    stage.classList.toggle('wrapped', T.layout === 'cols' && cols < n);
    for (const t of tiles) t.style.gridColumn = '';
    if (cols > 1 && n % cols && !stage.classList.contains('has-max')) tiles[n - 1].style.gridColumn = `span ${cols - (n % cols) + 1}`; // the last one fills the row
  }
  // Whenever a side changes size (the sidebar opens or closes, the divider moves, the window resizes) re-pick the columns
  // and refit every terminal once the movement settles, so the text always matches the box it is in.
  let settleTimer = 0;
  const settle = () => { clearTimeout(settleTimer); settleTimer = setTimeout(() => { refitAll(); }, 140); };
  const watcher = new ResizeObserver((entries) => {
    for (const e of entries) { const sl = SLOTS.find((x) => x.stage === e.target); if (sl) fitCols(sl); }
    settle();
  });
  function buildSlot(i) {
    const group = el('section', { className: 'tp-group' });
    group.dataset.slot = String(i);
    const ghead = el('header', { className: 'tp-ghead', title: 'Drag to move this project to another side' });
    const head = el('header', { className: 'ws-head' });
    const tabs = el('div', { className: 'ws-tabs' });
    tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Terminals');
    const newBtn = el('button', { className: 'ws-icon', type: 'button', title: 'New terminal' });
    newBtn.setAttribute('aria-haspopup', 'true'); newBtn.setAttribute('aria-expanded', 'false'); newBtn.setAttribute('aria-label', 'New terminal');
    newBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
    const tabbar = el('div', { className: 'tp-tabbar' }, tabs, el('div', { className: 'tp-menu' }, newBtn));
    head.append(tabbar, el('span', { className: 'spacer' }));
    const stage = el('div', { className: 'tp-stage' });
    group.append(ghead, head, stage);
    const sl = { i, group, ghead, head, tabbar, tabs, newBtn, stage, folder: null };
    group.addEventListener('pointerdown', () => { if (sl.folder) focusFolder(sl.folder); }, true); // clicking anywhere on a side makes it the active project
    newBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleNew(e.currentTarget); });
    bindDrag(ghead, () => sl.folder, 'group');
    SLOTS.push(sl);
    watcher.observe(stage);
    return sl;
  }
  const divider = el('div', { className: 'tp-divider', tabIndex: 0, hidden: true });
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-label', 'Resize the two projects. Arrow keys move it, Home resets.');
  divider.title = 'Drag to resize · double-click to reset';

  /** The project you are working in: focusing a side only changes T.folder (Files, Browser and the Agents button follow it). */
  function focusFolder(f) {
    if (!f || f === T.folder) return;
    T.folder = f;
    store.set('ad.tfolder', f);
    syncGroupFocus();
    renderFolders();
    document.dispatchEvent(new CustomEvent('tp:render', { detail: { folder: f } }));
  }
  function syncGroupFocus() {
    for (const sl of SLOTS) sl.group.classList.toggle('focus', Boolean(T.split) && sl.folder === T.folder);
  }
  /** Shows a project: a sidebar click. With two open, a project that is not on screen takes over the active side. */
  function openFolder(f, focusId) {
    setBoard(false); // a click on a project or terminal in the sidebar means: take me to the terminals
    if (T.split && !T.split.folders.includes(f)) {
      T.split.folders[Math.max(0, T.split.folders.indexOf(T.folder))] = f;
      saveSplit();
    }
    T.folder = f; T.max = null;
    if (focusId) { T.focus = focusId; T.fmap[f] = focusId; }
    store.set('ad.tfolder', f);
    render();
  }
  function normSplit() {
    if (T.split && (T.split.folders.length !== 2 || T.split.folders[0] === T.split.folders[1])) T.split = null;
    if (T.split && !T.split.folders.includes(T.folder)) T.folder = T.split.folders[0];
  }
  function applyRatio() {
    const sp = T.split;
    SLOTS[0].group.style.flex = sp ? `${sp.ratio} 1 0` : '1 1 0';
    SLOTS[1].group.style.flex = sp ? `${1 - sp.ratio} 1 0` : '1 1 0';
    divider.setAttribute('aria-valuenow', String(Math.round((sp ? sp.ratio : .5) * 100)));
  }

  function render() {
    normSplit();
    const folders = shownFolders();
    const tabs = T.layout === 'tabs';
    groupsEl.classList.toggle('split', Boolean(T.split));
    groupsEl.dataset.dir = T.split ? T.split.dir : 'row';
    SLOTS.forEach((sl, i) => { sl.folder = folders[i] ?? null; sl.group.hidden = i > 0 && !sl.folder; });
    divider.hidden = !T.split;
    applyRatio();
    document.querySelectorAll('#tp-layout button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.l === T.layout)));
    q('#tp-team').disabled = !T.info.enabled;
    for (const sl of SLOTS) if (!sl.group.hidden) renderGroup(sl, tabs);
    animateSlots();
    syncGroupFocus();
    renderFolders();
    const f = inFolder().find((t) => t.id === T.focus);
    if (f && T.live.get(f.id)) requestAnimationFrame(() => T.live.get(f.id).term.focus());
    document.dispatchEvent(new CustomEvent('tp:render', { detail: { folder: T.folder } })); // the Files and Browser panes follow the folder
  }

  function renderGroup(sl, tabs) {
    const { stage } = sl, f = sl.folder, list = f ? listOf(f) : [];
    stage.replaceChildren();
    let fid = f === T.folder ? T.focus : T.fmap[f];
    if (list.length && !list.some((t) => t.id === fid)) fid = list[0].id; // one terminal is always the active one
    if (f) { T.fmap[f] = fid; if (f === T.folder) T.focus = fid; }
    stage.classList.toggle('tabs-mode', tabs);
    stage.classList.toggle('has-max', !tabs && Boolean(T.max) && list.some((t) => t.id === T.max));
    const n = list.length;
    stage.style.setProperty('--cols', tabs || T.layout === 'rows' ? 1 : T.layout === 'cols' ? n || 1 : n <= 1 ? 1 : n <= 4 ? 2 : 3);
    sl.newBtn.disabled = !T.info.enabled;
    sl.tabbar.hidden = !tabs; // the tab strip is only needed when one terminal is shown at a time
    sl.head.hidden = !tabs;
    sl.group.dataset.folder = f || '';
    fillGroupHead(sl, list);

    if (!T.info.enabled) {
      stage.append(el('div', { className: 'tp-empty' }, el('div', {}, el('h2', {}, 'Terminals are off'), el('p', {}, T.info.reason || ''))));
    } else if (!n) {
      const go = el('button', { className: 'tp-add', type: 'button', onclick: () => { if (f) { focusFolder(f); openTeam(); } else chooseFolderNative(); } });
      go.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
      go.setAttribute('aria-label', f ? 'Open an agent' : 'Choose a project folder');
      go.title = f ? 'Open an agent' : 'Choose a project folder';
      const empty = el('div', { className: 'tp-empty' }, go);
      if (f) empty.append(teamDock(f)); // a new project: your whole team is one click away
      stage.append(empty);
    }
    for (const t of list) stage.append(tile(t, fid));
    fitCols(sl);
    renderTabs(list, sl, fid);
  }

  /** The project header above a side (only while two projects are open): grip, name, folder, count, close. */
  function fillGroupHead(sl, list) {
    const g = sl.ghead, f = sl.folder;
    g.hidden = !T.split || !f;
    if (g.hidden) return;
    const live = list.filter((t) => !t.exited).length;
    const close = el('button', { type: 'button', className: 'ws-icon', title: 'Close this side (its terminals keep running)', onclick: (e) => { e.stopPropagation(); closeSide(f); } });
    close.setAttribute('aria-label', `Close ${baseName(f)} side`);
    close.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    const grip = el('span', { className: 'gh-grip' });
    grip.innerHTML = GRIP;
    const dot = el('i', { className: 'gh-dot' });
    dot.style.background = tintOf(f);
    g.replaceChildren(grip, dot, el('span', { className: 'gh-name' }, baseName(f)), el('span', { className: 'gh-path', title: f }, short(f)),
      el('span', { className: 'gh-count' }, String(live)), el('span', { className: 'spacer' }), close);
  }

  /** One tab per terminal in this folder (tabs layout). Double-click a name to rename it. */
  function renderTabs(list, sl, fid) {
    const box = sl.tabs;
    box.replaceChildren();
    for (const t of list) {
      const glyph = glyphEl(t.kind, 'sm');
      const name = el('span', { className: 'ws-tab-name' }, t.title);
      const close = el('button', { type: 'button', className: 'ws-tab-x', title: 'Close terminal' }, '×');
      close.setAttribute('aria-label', `Close ${t.title}`);
      close.addEventListener('click', (e) => { e.stopPropagation(); closeTerm(t.id); });
      const tab = el('div', { className: `ws-tab${T.layout === 'tabs' && fid === t.id ? ' on' : ''}`, tabIndex: 0, title: `${t.title}: ${short(t.cwd)}` },
        glyph, name, el('span', { className: `tp-dot ${T.live.get(t.id)?.status || 'idle'}` }), close);
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(T.layout === 'tabs' && fid === t.id));
      tab.dataset.tid = t.id;
      dressArrivalTab(tab, t.id);
      const select = () => { T.layout = 'tabs'; T.folder = t.cwd; T.focus = t.id; T.fmap[t.cwd] = t.id; T.max = null; store.set('ad.tlayout', 'tabs'); store.set('ad.tfolder', t.cwd); render(); };
      tab.addEventListener('click', select);
      tab.addEventListener('keydown', (e) => { if (e.target === tab && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(); } });
      name.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        const input = el('input', { className: 'ws-tab-edit', value: t.title, maxLength: 40 });
        input.setAttribute('aria-label', 'Terminal name');
        let finished = false;
        const finish = async (save) => {
          if (finished) return;
          finished = true;
          const v = input.value.trim();
          if (save && v && v !== t.title) {
            try { await api(`/api/terminals/${t.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: v }) }); t.title = v; } catch { /* keep the old name */ }
          }
          render();
        };
        input.addEventListener('keydown', (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') finish(false); });
        input.addEventListener('blur', () => finish(true));
        input.addEventListener('click', (ev) => ev.stopPropagation());
        name.replaceWith(input);
        input.focus(); input.select();
      });
      box.append(tab);
    }
    box.querySelector('.ws-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function tile(t, fid) {
    const title = el('input', { className: 'tp-title', value: t.title, 'aria-label': 'Terminal name', maxLength: 40 });
    title.addEventListener('change', async () => {
      const v = title.value.trim();
      if (!v) { title.value = t.title; return; }
      try { await api(`/api/terminals/${t.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: v }) }); t.title = v; } catch { title.value = t.title; }
    });
    const glyph = glyphEl(t.kind);
    const maxed = T.layout !== 'tabs' && T.max === t.id;
    const head = el('div', { className: 'tp-head' },
      glyph, title, el('span', { className: 'tp-dot idle' }), el('span', { className: 'tp-cwd', title: t.cwd }, short(t.cwd)),
      el('button', { type: 'button', title: 'Restart', 'aria-label': 'Restart terminal', onclick: () => restart(t) }, '⟳'),
      el('button', { type: 'button', title: maxed ? 'Restore' : 'Maximize', 'aria-label': maxed ? 'Restore' : 'Maximize', onclick: () => { T.max = maxed ? null : t.id; render(); } }, maxed ? '⤡' : '⤢'),
      el('button', { type: 'button', title: 'Open another agent', 'aria-label': 'Open another agent', onclick: (e) => { e.stopPropagation(); toggleNew(e.currentTarget); } }, '+'),
      el('button', { type: 'button', title: 'Close terminal', 'aria-label': 'Close terminal', onclick: () => closeTerm(t.id) }, '✕'));
    const body = el('div', { className: 'tp-body' });
    const node = el('section', { className: `tp-tile${T.focus === t.id ? ' focus' : ''}${maxed ? ' max' : ''}${T.layout === 'tabs' && fid !== t.id ? ' tab-off' : ''}` }, head, body);
    node.dataset.tid = t.id;
    if (gone.has(t.id)) node.classList.add('gone');
    dressArrival(node, t, { glyph, body, dot: head.querySelector('.tp-dot'), cwd: head.querySelector('.tp-cwd'), buttons: head.querySelectorAll('button') });
    dressClosing(node, t.id);
    // the active terminal follows the mouse and the keyboard (xterm's hidden textarea takes focus)
    const activate = () => { if (t.cwd !== T.folder) focusFolder(t.cwd); T.focus = t.id; T.fmap[t.cwd] = t.id; document.querySelectorAll('.tp-tile').forEach((x) => x.classList.toggle('focus', x === node)); };
    node.addEventListener('mousedown', activate);
    node.addEventListener('focusin', activate);
    const r = attach(t, body);
    requestAnimationFrame(() => { fitNow(r); paint(t.id); if (t.exited) ended(t, r, t.exitCode); });
    return node;
  }

  // ---------------------------------------------------------------- sidebar: folders and what is running in each
  /** Server snapshots carry how long a terminal has been working; `seenAt` lets the clock keep running between polls. */
  function stamp(list) { const now = Date.now(); for (const t of list) t.seenAt = now; return list; }
  const ago = (ms) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m`);
  /** Working / idle / ended for one terminal. A terminal this page is attached to knows right away; the others come from the server. */
  function activity(t) {
    if (t.exited) return { cls: 'exited', label: 'Ended' };
    const r = T.live.get(t.id);
    if (r?.status === 'lost') return { cls: 'lost', label: 'Reconnecting…' };
    const working = r && r.ws && r.ws.readyState === 1 ? r.status === 'busy' : Boolean(t.working);
    if (!working) return { cls: 'idle', label: t.kind === 'shell' ? 'Idle' : 'Waiting for you' };
    const since = t.working && t.seenAt ? t.workingMs + (Date.now() - t.seenAt) : 0;
    return { cls: 'busy', label: since ? `Working · ${ago(since)}` : 'Working' };
  }
  const taskOf = (t) => t.task || T.tasks[t.id]?.text || '';
  /** The Delta logo in the top bar glows while any terminal is working, so you can see it from any other view. */
  function syncLogo() {
    const on = T.terms.some((t) => activity(t).cls === 'busy');
    document.querySelector('.tb-brand')?.classList.toggle('working', on);
  }

  let foldersKey = '';
  const glyphSvg = (pos) => {
    const r = { all: [1, 1, 16, 12], left: [1, 1, 8, 12], right: [9, 1, 8, 12], top: [1, 1, 16, 6], bottom: [1, 7, 16, 6] }[pos];
    return `<svg viewBox="0 0 18 14" width="20" height="16" fill="none" aria-hidden="true"><rect x=".5" y=".5" width="17" height="13" rx="3" stroke="currentColor" opacity=".5"/>${r ? `<rect x="${r[0] + 1}" y="${r[1] + 1}" width="${r[2] - 2}" height="${r[3] - 2}" rx="2" fill="currentColor" opacity=".85"/>` : ''}</svg>`;
  };
  const MORE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
  /** The Board button in the sidebar says at a glance whether anything is working or waiting for you. */
  function paintBoardBadge() {
    const live = T.terms.filter((t) => t.kind !== 'shell');
    const working = live.filter((t) => activity(t).cls === 'busy').length;
    const waiting = live.filter((t) => activity(t).cls === 'idle').length;
    const b = q('#tp-board-badge');
    b.hidden = !(working || waiting);
    b.textContent = working ? `${working} working` : `${waiting} waiting`;
    b.classList.toggle('busy', working > 0);
  }
  function renderFolders() {
    paintBoardBadge();
    const box = q('#tp-folders');
    for (const f of [...T.projects, ...shownFolders(), ...(T.folder ? [T.folder] : []), ...T.terms.map((t) => t.cwd)]) if (!T.seen.includes(f)) T.seen.push(f);
    const known = new Set([...T.projects, ...shownFolders(), ...(T.folder ? [T.folder] : []), ...T.terms.map((t) => t.cwd)]);
    const folders = T.seen.filter((f) => known.has(f)); // stable order: a row never jumps when focus moves
    const shown = shownFolders();
    const hint = !T.split && folders.length > 1 && store.get('ad.splithint', 'on') !== 'off';
    const view = folders.map((f) => ({
      f,
      terms: T.terms.filter((t) => t.cwd === f).map((t) => ({ t, a: activity(t), task: taskOf(t) })),
    }));
    // Status changes arrive many times a second: only rebuild when something visible changed, so a click is never lost.
    const key = JSON.stringify([T.folder, T.focus, T.split, hint, view.map((v) => [v.f, v.terms.map((x) => [x.t.id, x.t.title, x.a.label, x.task])])]);
    if (key === foldersKey) return;
    foldersKey = key;
    box.replaceChildren();
    for (const { f, terms } of view) {
      const open = (focusId) => openFolder(f, focusId);
      const idx = shown.indexOf(f);
      const pos = !T.split || idx < 0 ? '' : T.split.dir === 'row' ? (idx === 0 ? 'left' : 'right') : (idx === 0 ? 'top' : 'bottom');
      const row = el('button', { type: 'button', className: 'tp-folder-row', title: `${f}\nDrag onto the terminals to work on two projects side by side`, onclick: () => { if (performance.now() - lastDrop < 350) return; open(); } },
        T.split && idx >= 0 ? el('i', { className: 'tp-fdot', style: `background:${tintOf(f)}` }) : '',
        el('span', { className: 'tp-folder-name' }, baseName(f)));
      row.setAttribute('aria-current', String(f === T.folder));
      const more = el('button', { type: 'button', className: 'tp-fmore', title: 'Open beside another project…' });
      more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', 'false');
      more.setAttribute('aria-label', `Open ${baseName(f)} beside the current project`);
      more.innerHTML = MORE;
      more.addEventListener('click', (e) => { e.stopPropagation(); openDockMenu(f, e.currentTarget); });
      const line = el('div', { className: 'tp-folder-line' }, row);
      if (pos) { const gl = el('span', { className: 'tp-fglyph', title: 'Where it is on screen' }); gl.innerHTML = glyphSvg(pos); line.append(gl); }
      if (folders.length > 1) line.append(more);
      bindDrag(row, () => f, 'project');
      const group = el('div', { className: 'tp-folder' }, line);
      if (terms.length) {
        const list = el('ul', { className: 'tp-folder-tasks' });
        for (const { t, a, task } of terms) {
          // one line: the task you gave it (like a chat title), or "New session" until you give it one
          const btn = el('button', { type: 'button', className: `tp-task-row ${a.cls}${task ? '' : ' untitled'}`, title: `${t.title} · ${a.label}${task ? `\n${task}` : ''}`, onclick: () => open(t.id) },
            el('span', { className: `tp-dot ${a.cls}` }),
            el('span', { className: 'tp-task-name' }, task ? summarize(task) : 'New session'),
            el('span', { className: 'tp-task-agent' }, t.title));
          btn.setAttribute('aria-label', `${task ? summarize(task) : 'New session'}, ${t.title}, ${a.label}`);
          if (f === T.folder && t.id === T.focus) btn.classList.add('on');
          list.append(el('li', {}, btn));
        }
        group.append(list);
      }
      box.append(group);
    }
    if (hint) {
      const x = el('button', { type: 'button', className: 'tp-hint-x', title: 'Hide this tip', onclick: () => { store.set('ad.splithint', 'off'); renderFolders(); } }, '×');
      x.setAttribute('aria-label', 'Hide this tip');
      box.append(el('p', { className: 'tp-split-hint' }, el('b', {}, 'Work on two at once. '), 'Drag a project onto the terminals and drop it on a side.', x));
    }
  }

  // ---------------------------------------------------------------- drag a project onto a side
  // A pointer drag (not the browser's drag and drop, so there is a proper preview and it works over the terminals).
  // While dragging, four edge handles and a centre handle appear over the terminal pane:
  //   edge  -> the project opens beside the current one (or moves to that side)
  //   centre-> it replaces the current project (what a sidebar click does), or swaps the two sides
  const DK = {
    left: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M3.5 7.5a3 3 0 0 1 3-3H12v15H6.5a3 3 0 0 1-3-3z" fill="currentColor" stroke="none"/></svg>',
    right: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M12 4.5h5.5a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H12z" fill="currentColor" stroke="none"/></svg>',
    top: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M3.5 12V7.5a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3V12z" fill="currentColor" stroke="none"/></svg>',
    bottom: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M3.5 12v4.5a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3V12z" fill="currentColor" stroke="none"/></svg>',
    center: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7h11l-3-3M17 17H6l3 3"/></svg>',
  };
  const dnd = el('div', { className: 'tp-dnd' });
  dnd.setAttribute('aria-hidden', 'true');
  dnd.innerHTML = '<div class="tp-zone"><span></span></div>' + Object.keys(DK).map((k) => `<div class="tp-dk" data-side="${k}">${DK[k]}</div>`).join('');
  const zoneEl = dnd.querySelector('.tp-zone');
  const chip = el('div', { className: 'tp-chip' });
  chip.innerHTML = '<i></i><span></span>';
  chip.hidden = true;
  document.body.append(chip);
  const SIDE_WORD = { left: 'on the left', right: 'on the right', top: 'above', bottom: 'below' };
  const RECT = { left: [0, 0, 50, 100], right: [50, 0, 50, 100], top: [0, 0, 100, 50], bottom: [0, 50, 100, 50], center: [0, 0, 100, 100] };
  const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const groupAt = (x, y) => SLOTS.find((sl) => sl.folder && !sl.group.hidden && inside(sl.group.getBoundingClientRect(), x, y))?.folder;

  /** What dropping `f` on zone `z` would do (null = nothing). x/y are the pointer, or null when chosen from the ⋯ menu. */
  function planDock(f, z, x, y) {
    const open = shownFolders(), isOpen = open.includes(f);
    if (z === 'center') {
      if (open.length < 2) return isOpen ? null : { label: `Switch to ${baseName(f)}`, rect: RECT.center, run: () => { T.split = null; T.folder = f; } };
      const target = x == null ? (isOpen ? open.find((g) => g !== f) : T.folder) : groupAt(x, y);
      if (!target || target === f) return null;
      const r = SLOTS.find((sl) => sl.folder === target).group.getBoundingClientRect(), b = groupsEl.getBoundingClientRect();
      const rect = [(r.left - b.left) / b.width * 100, (r.top - b.top) / b.height * 100, r.width / b.width * 100, r.height / b.height * 100];
      if (isOpen) return { label: 'Swap sides', rect, run: () => { T.split = { ...T.split, folders: [T.split.folders[1], T.split.folders[0]], ratio: 1 - T.split.ratio }; } };
      return { label: `Replace ${baseName(target)} with ${baseName(f)}`, rect, run: () => { T.split.folders = T.split.folders.map((g) => (g === target ? f : g)); T.folder = f; } };
    }
    if (open.length < 2 && isOpen) return null; // already the only one on screen
    if (open.length === 2 && !isOpen) return null; // two is the most: replace one instead (centre)
    const other = isOpen ? open.find((g) => g !== f) : open[0];
    if (!other) return null;
    const first = z === 'left' || z === 'top', dir = z === 'left' || z === 'right' ? 'row' : 'col';
    const order = first ? [f, other] : [other, f];
    return { label: `${isOpen ? 'Move' : 'Open'} ${baseName(f)} ${SIDE_WORD[z]}`, rect: RECT[z], run: () => {
      if (isOpen) { // every side keeps its size when it only moves
        const w = T.split.folders[0] === f ? T.split.ratio : 1 - T.split.ratio;
        T.split = { folders: order, dir, ratio: dir === T.split.dir ? (first ? w : 1 - w) : .5 };
      } else T.split = { folders: order, dir, ratio: .5 };
      T.folder = f;
    } };
  }
  function zoneAt(x, y) {
    const r = groupsEl.getBoundingClientRect();
    if (!inside(r, x, y)) return null;
    const rx = (x - r.left) / r.width, ry = (y - r.top) / r.height;
    const m = Math.min(rx, 1 - rx, ry, 1 - ry);
    if (m > .27) return 'center';
    return m === rx ? 'left' : m === 1 - rx ? 'right' : m === ry ? 'top' : 'bottom';
  }

  // ---- undo toast
  const toast = el('div', { className: 'tp-toast' });
  toast.setAttribute('role', 'status'); toast.setAttribute('aria-live', 'polite');
  const toastMsg = el('span', {});
  let undoTo = null, toastTimer = 0;
  const toastBtn = el('button', { type: 'button', onclick: () => {
    if (!undoTo) return;
    const prev = dockSnapshot(), u = undoTo; undoTo = null;
    T.split = u.split; T.folder = u.folder; T.max = null; store.set('ad.tfolder', T.folder); saveSplit();
    toast.classList.remove('on'); render(); animateDock(prev);
  } }, 'Undo');
  toast.append(toastMsg, toastBtn);
  function showToast(msg, undo) {
    undoTo = undo || null;
    toastMsg.textContent = msg;
    toastBtn.hidden = !undo;
    toast.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('on'), 5200);
  }

  // ---- commit a drop, animated: a side opens by sliding the other aside, a move glides to its new place
  const dockSnapshot = () => {
    const shown = shownFolders(), weights = new Map(), rects = new Map();
    shown.forEach((f, i) => {
      weights.set(f, shown.length === 1 ? 1 : i === 0 ? T.split.ratio : 1 - T.split.ratio);
      const sl = SLOTS.find((x) => x.folder === f);
      if (sl) rects.set(f, sl.group.getBoundingClientRect());
    });
    return { dir: T.split ? T.split.dir : null, weights, rects };
  };
  function commitDock(pl) {
    const undo = { folder: T.folder, split: T.split ? JSON.parse(JSON.stringify(T.split)) : null };
    const prev = dockSnapshot();
    pl.run();
    T.max = null; store.set('ad.tfolder', T.folder); saveSplit();
    render();
    animateDock(prev);
    showToast(pl.label, undo);
  }
  function animateDock(prev) {
    if (FX.reduced) { scheduleRefit(); return; }
    const sp = T.split, shown = shownFolders(), D = 420, easing = FX.EASE.out;
    const weight = (f) => (shown.length === 1 ? 1 : shown.indexOf(f) === 0 ? sp.ratio : 1 - sp.ratio);
    const anims = [];
    for (const sl of SLOTS) {
      if (!sl.folder || sl.group.hidden) continue;
      const f = sl.folder, old = prev.rects.get(f), w1 = weight(f), g = sl.group;
      if (!old) { anims.push(g.animate([{ flexGrow: .0001, opacity: 0 }, { flexGrow: w1, opacity: 1 }], { duration: D, easing })); continue; }
      const same = prev.dir === (sp ? sp.dir : null) || prev.dir == null || !sp;
      if (!same) { anims.push(g.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing })); continue; }
      const w0 = prev.weights.get(f);
      if (Math.abs(w0 - w1) > .001) { anims.push(g.animate([{ flexGrow: w0 }, { flexGrow: w1 }], { duration: D, easing })); continue; }
      const r = g.getBoundingClientRect(), dx = old.left - r.left, dy = old.top - r.top; // same size, other place: a move or a swap
      if (Math.abs(dx) + Math.abs(dy) > 2) anims.push(g.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: D, easing }));
    }
    if (!anims.length) { scheduleRefit(); return; }
    dockBusy++;
    Promise.allSettled(anims.map((a) => a.finished)).then(() => { dockBusy--; scheduleRefit(); });
  }
  function closeSide(f) {
    if (!T.split || !T.split.folders.includes(f)) return;
    const sl = SLOTS.find((x) => x.folder === f);
    const undo = { folder: T.folder, split: JSON.parse(JSON.stringify(T.split)) };
    const finish = () => {
      T.split = null; T.folder = undo.split.folders.find((g) => g !== f); T.max = null;
      store.set('ad.tfolder', T.folder); saveSplit();
      render(); scheduleRefit();
      showToast(`Closed ${baseName(f)}. Its terminals keep running.`, undo);
    };
    if (FX.reduced || !sl) return finish();
    dockBusy++;
    const a = sl.group.animate([{ opacity: 1 }, { flexGrow: .0001, opacity: 0 }], { duration: 260, easing: FX.EASE.out, fill: 'forwards' });
    a.finished.then(() => { a.cancel(); dockBusy--; finish(); }, () => { dockBusy--; finish(); });
  }

  // ---- the pointer drag
  let dock = null, lastDrop = 0;
  function startDock(f, kind, x, y) {
    dock = { f, kind, z: null, plan: null };
    toast.classList.remove('on');
    document.body.classList.add('tp-dragging');
    wsEl.classList.add('dragging', 'dock-on'); // terminals and the browser must not swallow the pointer
    chip.hidden = false;
    chip.querySelector('i').style.background = tintOf(f);
    chip.querySelector('span').textContent = baseName(f);
    if (kind === 'group') SLOTS.find((sl) => sl.folder === f)?.group.classList.add('src');
    dnd.querySelectorAll('.tp-dk').forEach((d) => d.classList.toggle('off', !planDock(f, d.dataset.side, null, null)));
    moveDock(x, y);
  }
  function moveDock(x, y) {
    if (!dock) return;
    chip.style.transform = `translate(${x + 14}px,${y + 12}px)`;
    const z = zoneAt(x, y), pl = z ? planDock(dock.f, z, x, y) : null;
    dock.z = pl ? z : null; dock.plan = pl;
    dnd.querySelectorAll('.tp-dk').forEach((d) => d.classList.toggle('on', Boolean(pl) && d.dataset.side === z));
    if (!pl) { zoneEl.classList.remove('on'); return; }
    const [l, t, w, h] = pl.rect;
    Object.assign(zoneEl.style, { left: `${l}%`, top: `${t}%`, width: `${w}%`, height: `${h}%` });
    zoneEl.querySelector('span').textContent = pl.label;
    const b = groupsEl.getBoundingClientRect();
    const cx = b.left + (l + w / 2) / 100 * b.width, cy = b.top + (t + h / 2) / 100 * b.height;
    zoneEl.style.setProperty('--a', `${Math.atan2(y - cy, x - cx) * 180 / Math.PI + 90}deg`); // the lit edge points at the pointer
    zoneEl.classList.add('on');
  }
  function endDock(commit) {
    if (!dock) return;
    const d = dock; dock = null;
    document.body.classList.remove('tp-dragging');
    wsEl.classList.remove('dragging', 'dock-on');
    chip.hidden = true; zoneEl.classList.remove('on');
    groupsEl.querySelectorAll('.src').forEach((n) => n.classList.remove('src'));
    lastDrop = performance.now(); // the click that follows a drag must not also switch projects
    if (commit && d.plan) commitDock(d.plan);
  }
  function bindDrag(node, getFolder, kind) {
    node.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.pointerType === 'touch' || innerWidth <= 900) return; // touch and small windows use the ⋯ menu
      if (e.target.closest('button:not(.tp-folder-row), input, a')) return;
      const f = getFolder();
      if (!f || !T.info.enabled) return;
      const sx = e.clientX, sy = e.clientY;
      let live = false;
      const mv = (ev) => {
        if (!live && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 5) { live = true; startDock(f, kind, ev.clientX, ev.clientY); }
        if (live) { ev.preventDefault(); moveDock(ev.clientX, ev.clientY); }
      };
      const done = (commit) => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', cancel); if (live) endDock(commit); };
      const up = () => done(true);
      const cancel = () => done(false);
      addEventListener('pointermove', mv, { passive: false });
      addEventListener('pointerup', up);
      addEventListener('pointercancel', cancel);
    });
  }
  addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (dock) endDock(false); closeDockMenu(); } });

  // ---- the ⋯ menu: the same moves without a mouse
  let dockMenu = null, dockMenuBtn = null;
  function closeDockMenu(refocus = true) {
    if (!dockMenu) return;
    dockMenu.remove(); dockMenu = null;
    if (dockMenuBtn) { dockMenuBtn.setAttribute('aria-expanded', 'false'); if (refocus && dockMenuBtn.isConnected) dockMenuBtn.focus(); }
    dockMenuBtn = null;
  }
  function openDockMenu(f, btn) {
    closeDockMenu(false);
    dockMenuBtn = btn; btn.setAttribute('aria-expanded', 'true');
    const m = el('div', { className: 'tp-dockmenu' });
    m.setAttribute('role', 'menu');
    const isOpen = shownFolders().includes(f);
    m.append(el('div', { className: 'mh' }, `${isOpen ? 'Move' : 'Open'} ${baseName(f)}`));
    for (const [z, w] of [['right', 'on the right'], ['left', 'on the left'], ['top', 'above'], ['bottom', 'below']]) {
      const pl = planDock(f, z, null, null);
      const b = el('button', { type: 'button', disabled: !pl }, `${isOpen ? 'Move' : 'Open'} ${w}`);
      b.setAttribute('role', 'menuitem');
      if (pl) b.addEventListener('click', () => { closeDockMenu(false); commitDock(planDock(f, z, null, null)); });
      m.append(b);
    }
    const sw = isOpen && T.split ? planDock(f, 'center', null, null) : null;
    if (sw) { const b = el('button', { type: 'button' }, 'Swap sides'); b.setAttribute('role', 'menuitem'); b.addEventListener('click', () => { closeDockMenu(false); commitDock(sw); }); m.append(b); }
    if (T.split && !isOpen) { const pl = planDock(f, 'center', null, null); if (pl) { const b = el('button', { type: 'button' }, pl.label); b.setAttribute('role', 'menuitem'); b.addEventListener('click', () => { closeDockMenu(false); commitDock(pl); }); m.append(b); } }
    document.body.append(m);
    const r = btn.getBoundingClientRect();
    m.style.left = `${Math.min(r.right + 6, innerWidth - m.offsetWidth - 8)}px`;
    m.style.top = `${Math.min(r.top - 4, innerHeight - m.offsetHeight - 8)}px`;
    (m.querySelector('button:not([disabled])') || m).focus();
    m.addEventListener('keydown', (e) => {
      const items = [...m.querySelectorAll('button:not([disabled])')], i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      if (e.key === 'Tab') closeDockMenu(false);
    });
    dockMenu = m;
  }
  document.addEventListener('pointerdown', (e) => { if (dockMenu && !dockMenu.contains(e.target) && !e.target.closest('.tp-fmore')) closeDockMenu(false); });

  // ---- the divider between the two projects
  function setRatio(v) {
    if (!T.split) return;
    T.split.ratio = Math.max(.22, Math.min(.78, v));
    applyRatio();
  }
  divider.addEventListener('pointerdown', (e) => {
    if (!T.split) return;
    e.preventDefault();
    divider.setPointerCapture(e.pointerId); divider.classList.add('active'); wsEl.classList.add('dragging');
    let last = 0;
    const mv = (ev) => {
      const a = SLOTS[0].group.getBoundingClientRect(), b = SLOTS[1].group.getBoundingClientRect();
      setRatio(T.split.dir === 'row' ? (ev.clientX - a.left) / (b.right - a.left) : (ev.clientY - a.top) / (b.bottom - a.top));
      const now = performance.now();
      if (now - last > 120) { last = now; refitAll(); } // the agents' screens follow while you drag
    };
    const up = () => {
      divider.classList.remove('active'); wsEl.classList.remove('dragging');
      divider.removeEventListener('pointermove', mv); divider.removeEventListener('pointerup', up); divider.removeEventListener('pointercancel', up);
      saveSplit(); scheduleRefit();
    };
    divider.addEventListener('pointermove', mv); divider.addEventListener('pointerup', up); divider.addEventListener('pointercancel', up);
  });
  divider.addEventListener('dblclick', () => { setRatio(.5); saveSplit(); scheduleRefit(); });
  divider.addEventListener('keydown', (e) => {
    const k = { ArrowLeft: -.02, ArrowUp: -.02, ArrowRight: .02, ArrowDown: .02 }[e.key];
    if (k) { e.preventDefault(); setRatio(T.split.ratio + k); saveSplit(); scheduleRefit(); }
    if (e.key === 'Home') { e.preventDefault(); setRatio(.5); saveSplit(); scheduleRefit(); }
  });

  // ---- build the two sides once
  groupsEl.append(buildSlot(0).group, divider, buildSlot(1).group, dnd);
  q('#terms-view').append(toast);

  // A scan or an install found something: offer it in the agent menus without a reload.
  document.addEventListener('delta:agents', async () => {
    try { const d = useInfo(await api('/api/terminals')); T.info = d; } catch { /* the next refresh gets it */ }
  });

  // Keep every folder's progress fresh while Cowork is on screen, including folders you are not looking at.
  setInterval(async () => {
    if (document.hidden || !T.info.enabled) return;
    let data;
    try { data = await api('/api/terminals'); } catch { return; }
    const byId = new Map(stamp(data.terminals).map((x) => [x.id, x]));
    T.projects = data.projects || T.projects;
    for (const t of T.terms) {
      const s = byId.get(t.id);
      if (!s) continue;
      Object.assign(t, { working: s.working, workingMs: s.workingMs, seenAt: s.seenAt, exited: t.exited || s.exited });
      if (s.task) t.task = s.task;
    }
    if (T.open) renderFolders();
    syncLogo();
  }, 3000);

  // ---------------------------------------------------------------- menus
  const newMenu = q('#tp-new-menu');
  const closeNew = () => { newMenu.hidden = true; delete newMenu.dataset.anchor; document.querySelectorAll('[aria-expanded][data-nid]').forEach((b) => b.setAttribute('aria-expanded', 'false')); };
  /** The agent chooser: opens under whichever "+" was pressed (an agent's header, or the tab strip). */
  function toggleNew(anchor) {
    if (!newMenu.hidden && newMenu.dataset.anchor === anchor.dataset.nid) return closeNew();
    anchor.dataset.nid = anchor.dataset.nid || String(Math.random());
    newMenu.dataset.anchor = anchor.dataset.nid;
    newMenu.replaceChildren(...T.info.kinds.map((k) => {
      const ic = el('span', { className: 'mi' });
      ic.innerHTML = iconSvg(k.id, 15);
      ic.style.color = INK[k.id] || '';
      const b = el('button', { type: 'button', disabled: !k.available }, ic, k.label, el('span', { className: 'd' }, k.available ? k.desc : 'Not installed on this computer'));
      b.addEventListener('click', async (e) => {
        const o = clickPoint(e, b);
        spark(o, k.id);
        closeNew();
        try { const t = await create(k.id); arrive(t, o); render(); } catch (err) { banner(err.message, true); }
      });
      return b;
    }));
    newMenu.hidden = false;
    const r = anchor.getBoundingClientRect();
    const w = newMenu.offsetWidth || 280;
    newMenu.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.right - w))}px`;
    newMenu.style.top = `${r.bottom + 6}px`;
    anchor.setAttribute('aria-expanded', 'true');
  }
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
  let pick = null, pickHome = null;
  const sepOf = (p) => (p.includes('\\') ? '\\' : '/'); // Windows or not
  const modal = q('#tp-folder-modal');
  const CHEV = '<svg class="pk-chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
  /** Finder-style sidebar: Home, Desktop, Documents, Downloads and the projects you used recently. */
  function paintFavorites(current) {
    const box = q('#tp-picker-fav');
    box.replaceChildren();
    if (!pickHome) return;
    const sep = sepOf(pickHome);
    const favs = [['Home', pickHome], ...['Desktop', 'Documents', 'Downloads'].map((n) => [n, `${pickHome}${sep}${n}`])];
    const recents = T.seen.filter((f) => f.startsWith(`${pickHome}${sep}`) && !favs.some(([, p]) => p === f)).slice(0, 5).map((f) => [baseName(f), f, true]);
    for (const [name, p, recent] of [...favs, ...recents]) {
      const b = el('button', { type: 'button', className: `pk-chip${recent ? ' recent' : ''}${p === current ? ' on' : ''}` });
      b.insertAdjacentHTML('afterbegin', FOLDER_ICON);
      b.append(el('span', {}, name));
      b.addEventListener('click', () => loadPicker(p));
      box.append(b);
    }
  }
  /** The path bar: Home > Documents > app, each part opens that folder. */
  function paintCrumbs(path) {
    const box = q('#tp-picker-crumbs');
    box.replaceChildren();
    const parts = [];
    if (pickHome && path.startsWith(pickHome)) {
      parts.push([baseName(pickHome), pickHome]);
      let acc = pickHome;
      const sep = sepOf(pickHome);
      for (const seg of path.slice(pickHome.length).split(sep).filter(Boolean)) { acc += `${sep}${seg}`; parts.push([seg, acc]); }
    } else parts.push([path, path]);
    parts.forEach(([name, p], i) => {
      if (i) box.insertAdjacentHTML('beforeend', CHEV);
      const b = el('button', { type: 'button', className: `pk-crumb${i === parts.length - 1 ? ' last' : ''}` }, name);
      b.addEventListener('click', () => loadPicker(p));
      box.append(b);
    });
    box.scrollLeft = box.scrollWidth;
  }
  async function loadPicker(path) {
    q('#tp-picker-error').textContent = '';
    try {
      const data = await api(`/api/fs/list?path=${encodeURIComponent(path || '')}`);
      pick = data;
      if (data.isHome) pickHome = data.path;
      q('#tp-picker-path').value = data.path;
      q('#tp-picker-use').disabled = data.isHome;
      q('#tp-picker-use').textContent = data.isHome ? 'Choose' : `Choose “${baseName(data.path)}”`;
      paintFavorites(data.path);
      paintCrumbs(data.path);
      const list = q('#tp-picker-list');
      list.replaceChildren();
      const row = (name, p, up) => {
        const li = el('li', { tabIndex: 0, className: up ? 'up' : '' });
        li.insertAdjacentHTML('afterbegin', FOLDER_ICON);
        li.append(el('span', {}, name));
        li.insertAdjacentHTML('beforeend', CHEV);
        li.addEventListener('click', () => loadPicker(p));
        li.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadPicker(p); });
        return li;
      };
      if (data.parent) list.append(row('Back (parent folder)', data.parent, true));
      for (const d of data.dirs) list.append(row(d.name, d.path));
      if (!data.dirs.length) list.append(el('li', { className: 'empty' }, 'No sub-folders here. Choose this folder, or go back.'));
      list.scrollTop = 0;
    } catch (err) { q('#tp-picker-error').textContent = err.message; }
  }
  async function openPicker() {
    modal.hidden = false;
    if (!pickHome) { try { pickHome = (await api('/api/fs/list?path=')).path; } catch { /* the list below reports it */ } }
    loadPicker(T.folder || '');
  }
  const closePicker = () => { modal.hidden = true; T.afterPick = false; const cb = T.pickCb; T.pickCb = null; if (cb) cb(null); };
  // Native Finder window on macOS; falls back to the in-page folder list if that is not available.
  async function chooseFolderNative() {
    // The Finder window opens on the computer running Delta, so a phone (or any browser not on that computer) uses the in-page list.
    if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) { T.afterPick = true; openPicker(); return; }
    try {
      const r = await pickNativeFolder();
      if (r.cancelled || r.busy) return;
      if (r.path) { openFolder(r.path); return; }
    } catch (err) { banner(err.message, true); setTimeout(() => banner(''), 5000); return; }
    T.afterPick = true; openPicker();
  }
  q('#tp-newchat').addEventListener('click', chooseFolderNative);
  q('#tp-picker-close').addEventListener('click', closePicker);
  q('#tp-picker-cancel').addEventListener('click', closePicker);
  q('#tp-picker-go').addEventListener('click', () => loadPicker(q('#tp-picker-path').value.trim()));
  q('#tp-picker-path').addEventListener('keydown', (e) => { if (e.key === 'Enter') q('#tp-picker-go').click(); });
  q('#tp-picker-use').addEventListener('click', () => { if (!pick || pick.isHome) return; const path = pick.path; const cb = T.pickCb; T.pickCb = null; closePicker(); if (cb) cb(path); else openFolder(path); });
  modal.addEventListener('click', (e) => { if (e.target === modal) closePicker(); });

  // ---------------------------------------------------------------- team launcher
  const teamModal = q('#tp-team-modal');
  function openTeam() {
    const rows = q('#tp-team-rows');
    rows.replaceChildren();
    for (const k of T.info.kinds) {
      const ic = el('span', { className: 'tp-pick-ic' });
      if (!ICONS[k.id] && window.DeltaAgentIcons?.has(k.id)) {
        ic.append(window.DeltaAgentIcons.el(k.id, 22, k.label));
        if (!k.available) ic.style.opacity = '.45';
      } else {
        ic.innerHTML = iconSvg(k.id, 19);
        ic.style.color = k.available ? INK[k.id] || '' : '';
      }
      const b = el('button', { type: 'button', className: 'tp-pick', disabled: !k.available, title: k.available ? k.desc : `${k.label} is not installed on this computer` }, ic, k.label);
      b.addEventListener('click', async (e) => {
        const o = clickPoint(e, b);
        spark(o, k.id);
        b.disabled = true;
        try { const t = await create(k.id); closeTeam(); arrive(t, o); render(); } catch (err) { q('#tp-team-error').textContent = err.message; b.disabled = false; }
      });
      rows.append(b);
    }
    q('#tp-team-error').textContent = '';
    teamModal.hidden = false;
    rows.querySelector('button:not(:disabled)')?.focus();
  }
  const closeTeam = () => { teamModal.hidden = true; };
  q('#tp-team').addEventListener('click', openTeam);
  q('#tp-team-close').addEventListener('click', closeTeam);
  teamModal.addEventListener('click', (e) => { if (e.target === teamModal) closeTeam(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !T.open) return;
    if (!modal.hidden) closePicker(); else if (!teamModal.hidden) closeTeam(); else if (T.max) { T.max = null; render(); }
  });

  // ---------------------------------------------------------------- your team (Settings) and Launch team
  // Settings › Cowork team: how many of each agent. An empty project shows a "Launch team" dock that opens them all.
  const TEAM_ORDER = ['claude', 'codex', 'antigravity', 'shell'];
  const TEAM_MAX_EACH = 6;
  const TEAM_LABEL = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', shell: 'Shell' };
  const GEAR = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
  const teamDefault = () => Object.fromEntries(TEAM_ORDER.map((k) => [k, 1]));
  const teamGet = () => ({ ...teamDefault(), ...(store.get('ad.team', null) || {}) });
  const teamKinds = () => {
    const known = T.info.kinds.length ? T.info.kinds : TEAM_ORDER.map((id) => ({ id, label: TEAM_LABEL[id], available: true }));
    const rank = (id) => (TEAM_ORDER.includes(id) ? TEAM_ORDER.indexOf(id) : 99);
    return [...known].sort((a, b) => rank(a.id) - rank(b.id));
  };
  /** The terminals Launch team opens, in order; agents not installed here are left out. */
  const teamQueue = () => {
    const team = teamGet();
    return teamKinds().flatMap((k) => (k.available === false ? [] : Array(Math.max(0, Math.min(TEAM_MAX_EACH, team[k.id] | 0))).fill(k.id)));
  };
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  let teamBusy = false;
  async function launchTeam(origin, folder = T.folder) {
    if (teamBusy) return;
    if (!folder) { chooseFolderNative(); return; }
    const queue = teamQueue();
    if (!queue.length) { openSettings(); return; }
    teamBusy = true;
    if (motion()) FX.sparks(origin.x, origin.y, [232, 232, 234]);
    try {
      for (let i = 0; i < queue.length; i++) {
        if (T.terms.length >= (T.info.max || 12)) { banner(`That is the limit of ${T.info.max || 12} terminals.`, true); break; }
        const t = await create(queue[i], folder, undefined, { focus: i === 0 }); // the first stays on screen, the rest land in their tabs
        arrive(t, origin);
        render();
        if (i < queue.length - 1) await wait(A.STAGGER);
      }
    } catch (err) { banner(err.message, true); }
    finally { teamBusy = false; }
  }

  /** The glass dock at the bottom of an empty project: your team's faces + Launch team, and a gear to edit it. */
  function teamDock(folder = T.folder) {
    const queue = teamQueue();
    const dock = el('div', { className: 'tp-teamdock' });
    dock.setAttribute('role', 'group');
    dock.setAttribute('aria-label', 'Your team');
    const go = el('button', { type: 'button', className: 'tp-team-go' });
    const faces = el('span', { className: 'tp-team-faces' });
    const counts = new Map();
    for (const k of queue) counts.set(k, (counts.get(k) || 0) + 1);
    for (const [k, n] of counts) {
      const f = el('span', { className: 'tp-team-face' });
      f.innerHTML = iconSvg(k, 14);
      f.style.color = INK[k] || '';
      if (n > 1) f.append(el('b', {}, String(n)));
      faces.append(f);
    }
    go.append(faces, el('span', { className: 'tp-team-label' }, queue.length ? 'Launch team' : 'Set up your team'));
    go.title = queue.length ? `Open ${[...counts].map(([k, n]) => `${n} ${kindInfo(k).label || TEAM_LABEL[k] || k}`).join(', ')}` : 'Choose your team in Settings';
    go.addEventListener('click', (e) => { if (queue.length) { focusFolder(folder); launchTeam(clickPoint(e, go), folder); } else openSettings(); });
    const edit = el('button', { type: 'button', className: 'tp-team-edit', title: 'Edit your team' });
    edit.setAttribute('aria-label', 'Edit your team');
    edit.innerHTML = GEAR;
    edit.addEventListener('click', openSettings);
    dock.append(go, el('span', { className: 'tp-team-sep' }), edit);
    return dock;
  }

  // ---- Settings
  const settings = q('#settings-modal');
  let savedTimer = 0;
  function saved() {
    const s = q('#settings-saved');
    s.textContent = 'Saved';
    s.classList.add('on');
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => s.classList.remove('on'), 1400);
  }
  function teamSummary() {
    const n = teamQueue().length, max = T.info.max || 12;
    q('#team-sum').textContent = !n ? 'Add at least one agent to use Launch team.'
      : n > max ? `Launch team opens ${plural(n, 'terminal')}, but only ${max} can run at once.`
      : `Launch team opens ${plural(n, 'terminal')} at once.`;
  }
  function renderTeamRows() {
    const box = q('#team-rows');
    box.replaceChildren();
    for (const k of teamKinds()) {
      const off = k.available === false;
      const ic = el('span', { className: 'set-ic' });
      ic.innerHTML = iconSvg(k.id, 18);
      ic.style.color = INK[k.id] || '';
      const count = el('output', { className: 'set-count' });
      const minus = el('button', { type: 'button', className: 'set-step' }, '−');
      const plus = el('button', { type: 'button', className: 'set-step' }, '+');
      minus.setAttribute('aria-label', `One less ${k.label}`);
      plus.setAttribute('aria-label', `One more ${k.label}`);
      const row = el('div', { className: `set-row${off ? ' off' : ''}` }, ic,
        el('div', { className: 'set-txt' }, el('span', { className: 'set-name' }, k.label || TEAM_LABEL[k.id] || k.id),
          el('span', { className: 'set-desc' }, off ? 'Not installed on this computer' : k.desc || '')),
        el('div', { className: 'set-stepper' }, minus, count, plus));
      const show = () => {
        const n = Math.max(0, Math.min(TEAM_MAX_EACH, teamGet()[k.id] | 0));
        count.textContent = String(n);
        minus.disabled = n <= 0;
        plus.disabled = n >= TEAM_MAX_EACH;
        row.classList.toggle('on', n > 0 && !off);
      };
      const change = (d) => {
        const team = teamGet();
        team[k.id] = Math.max(0, Math.min(TEAM_MAX_EACH, (team[k.id] | 0) + d));
        store.set('ad.team', team);
        show(); teamSummary(); saved();
        count.animate([{ transform: `translateY(${d > 0 ? 5 : -5}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: FX.EASE.out });
      };
      minus.addEventListener('click', () => change(-1));
      plus.addEventListener('click', () => change(1));
      show();
      box.append(row);
    }
    teamSummary();
  }
  async function openSettings() {
    if (!T.info.kinds.length) { try { const d = useInfo(await api('/api/terminals')); T.info = d; T.terms = d.terminals; } catch { /* show the defaults */ } }
    renderTeamRows();
    settings.hidden = false;
    if (!FX.reduced) {
      settings.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: FX.EASE.out });
      settings.querySelector('.modal-card').animate([{ opacity: 0, transform: 'translateY(6px) scale(.98)' }, { opacity: 1, transform: 'none' }], { duration: 280, easing: FX.EASE.out });
    }
    settings.querySelector('.set-step:not(:disabled)')?.focus();
  }
  function closeSettings() {
    if (settings.hidden) return;
    settings.hidden = true;
    if (T.open && !inFolder().length) render(); // the empty project's dock shows the new team
  }
  q('#settings-btn').addEventListener('click', openSettings);
  q('#settings-close').addEventListener('click', closeSettings);
  q('#settings-done').addEventListener('click', closeSettings);
  q('#team-reset').addEventListener('click', () => { store.set('ad.team', teamDefault()); renderTeamRows(); saved(); });
  settings.addEventListener('click', (e) => { if (e.target === settings) closeSettings(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !settings.hidden) { e.stopImmediatePropagation(); closeSettings(); } }, true);

  // ---------------------------------------------------------------- voice control
  // Press Ctrl + Win, say e.g. "open three Claude agents, two Codex and two Antigravity", and it opens them.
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
   *   "close Claude 1" or a name you gave  -> that terminal    "close all" / "close everything" -> everything here
   * Returns { targets, notes, understood }.
   */
  function planClose(text, list) {
    const out = new Map();
    const notes = [];
    let spoken = ` ${normText(text)} `;
    let understood = false;

    // 1. a terminal's own name, e.g. "Claude 1" or whatever you renamed it to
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

  // ---- voice control: press Ctrl + Win (Ctrl + ⌘ on a Mac), then speak.
  //   Ctrl + Win   -> start listening: say "open 2 Claude" or "close all Codex"
  //   Ctrl + Win again (or Esc) -> stop / cancel
  // A small pill at the bottom shows that it is listening. It stays quiet on success (the terminals themselves show
  // what happened) and only speaks up when something went wrong.
  const voice = { el: q('#voice-hud'), text: q('#voice-hud-text'), rec: null, final: '', errored: false, hideTimer: null };
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  // ---- state: 'idle' (hidden) | 'listening' | 'thinking' | 'error'
  const voiceState = (s, msg = '', keep = 0) => {
    clearTimeout(voice.hideTimer);
    voice.el.dataset.state = s;
    voice.text.textContent = msg || (s === 'listening' ? 'Listening… say “open 2 Claude” or “close all Codex”' : s === 'thinking' ? 'On it…' : '');
    voice.el.hidden = s === 'idle';
    if (keep) voice.hideTimer = setTimeout(() => voiceState('idle'), keep);
  };
  const problem = (text, keep = 5000) => voiceState('error', text, keep);
  const done = () => voiceState('idle');
  const voiceBusy = () => voice.el.dataset.state === 'listening';

  // ---- listening
  function startListening() {
    if (!SR) return problem('Voice input needs Chrome, Edge or Safari.', 6000);
    if (!T.info.enabled) return problem('Terminals are off, so there is nothing to open.', 5000);
    if (!T.folder) { problem('Choose a folder first.', 4000); chooseFolderNative(); return; }
    const rec = new SR();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    voice.rec = rec; voice.final = '';
    rec.onstart = () => voiceState('listening');
    rec.onresult = (e) => { voice.final = ''; for (const r of e.results) if (r.isFinal) voice.final += `${r[0].transcript} `; };
    rec.onerror = (e) => {
      voice.final = '';
      voice.errored = true; // reported here, so onend stays quiet
      const msg = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'The microphone is blocked. Allow it in the address bar.'
        : e.error === 'no-speech' ? 'I did not hear anything.'
        : e.error === 'audio-capture' ? 'I cannot find a microphone.'
        : e.error === 'aborted' ? '' : `Voice input failed (${e.error}).`;
      if (msg) problem(msg, 5000); else voiceState('idle');
    };
    rec.onend = () => {
      voice.rec = null;
      if (voice.errored) { voice.errored = false; return; }
      if (!voiceBusy()) return; // cancelled with Escape
      if (!voice.final.trim()) return problem('I did not catch that.', 4000);
      run(voice.final.trim());
    };
    voice.errored = false;
    try { rec.start(); } catch { voiceState('idle'); }
  }
  function stopListening() { try { voice.rec && voice.rec.stop(); } catch { /* not running */ } }
  const toggleMic = () => { if (voiceBusy()) stopListening(); else if (voice.el.dataset.state !== 'thinking') startListening(); };

  // ---- the shortcut: Ctrl + Win (Ctrl + ⌘). Pressed on its own, with no other key in between, in the terminal workspace.
  let chordOther = false; // another key was pressed while the modifiers were down, so this is some other shortcut
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (voiceBusy()) { voice.final = ''; voiceState('idle'); try { voice.rec && voice.rec.abort(); } catch { /* ignore */ } }
      return;
    }
    const isMod = e.key === 'Control' || e.key === 'Meta';
    if (!isMod) { chordOther = true; return; }
    if (e.repeat || !e.ctrlKey || !e.metaKey || chordOther || !T.open) return;
    e.preventDefault();
    toggleMic();
  });
  document.addEventListener('keyup', (e) => { if (!e.ctrlKey && !e.metaKey) chordOther = false; });
  addEventListener('blur', () => { chordOther = false; });

  /** "close Codex", "close all Claude agents", "close everything". */
  async function closeByVoice(text) {
    const list = inFolder();
    const { targets, notes, understood } = planClose(text, list);
    if (!targets.length) {
      problem(understood ? (notes[0] || 'Nothing like that is open here.') : 'Say which to close, like “close Codex” or “close all”.', 5000);
      return;
    }
    // power them off together, then stop them
    await Promise.all(targets.map((t) => closeTerm(t.id, { renumber: false })));
    const renamed = renumber();
    render();
    await renamed;
    done();
  }

  async function run(text) {
    voiceState('thinking');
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
        try {
          const t = await create(kind, T.folder, undefined, { focus: total === 0 });
          arrive(t, voice.el.hidden ? stageOrigin() : centerOf(voice.el));
          total++; render();
          await wait(A.STAGGER);
        } catch (err) { failure = err.message; break; }
      }
      if (capped || failure) break;
    }
    const trouble = failure || (capped ? `That is the limit of ${T.info.max || 12} terminals.` : '') || (missing.length ? `${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not installed here.` : '');
    if (trouble) problem(trouble, 6000);
    else if (total) done();
    else voiceState('idle');
  }

  // ---------------------------------------------------------------- what the Board needs from here
  /** Start an agent in a folder without leaving the Board (it keeps running; open it from its row when you want to). */
  async function launch(kind, cwd, prompt) {
    const t = await post('/api/terminals', { kind, cwd, prompt, title: autoTitle(kind, cwd) });
    T.terms = T.terms.filter((x) => x.id !== t.id);
    T.terms.push(stamp([t])[0]);
    if (!T.projects.includes(t.cwd)) T.projects.push(t.cwd);
    renderFolders();
    return t;
  }
  /** Take me to this agent: running ones are shown; closed, quit or lost ones are reopened first (the conversation picks up where it was). */
  async function openSession(id) {
    if (!T.open) await show(); else await refresh();
    let t = T.terms.find((x) => x.id === id);
    let fresh = false;
    if (!t || t.exited) {
      dispose(id);
      t = await post('/api/terminals', { resume: id });
      T.terms = T.terms.filter((x) => x.id !== t.id);
      T.terms.push(stamp([t])[0]);
      fresh = true;
    }
    openFolder(t.cwd, t.id);
    if (fresh) requestAnimationFrame(() => { try { arrive(t, stageOrigin()); render(); } catch { /* cosmetic */ } });
    return t;
  }
  /** A folder chosen in the Finder window (or the in-page list on a phone). Resolves with its path, or null if you cancelled. */
  function pickFolder() {
    return new Promise((resolve) => {
      const finish = (p) => resolve(p || null);
      const here = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
      const inPage = () => { T.pickCb = finish; T.afterPick = true; openPicker(); };
      if (!here) return inPage();
      pickNativeFolder().then((r) => { if (r.cancelled || r.busy) finish(null); else if (r.path) finish(r.path); else inPage(); }).catch((err) => { banner(err.message, true); setTimeout(() => banner(''), 5000); finish(null); });
    });
  }
  /** The Board removed a project: stop showing it in the sidebar. */
  function projectRemoved(f) {
    T.projects = T.projects.filter((x) => x !== f);
    T.seen = T.seen.filter((x) => x !== f);
    delete T.fmap[f];
    if (T.folder === f) { T.folder = T.projects[0] || T.terms[0]?.cwd || null; store.set('ad.tfolder', T.folder); }
    if (T.split && T.split.folders.includes(f)) { T.split = null; saveSplit(); }
    foldersKey = ''; renderFolders();
  }
  window.DeltaCowork = {
    isOpen: () => T.open,
    show: () => (T.open ? Promise.resolve() : show()),
    kinds: () => T.info.kinds,
    folder: () => T.folder,
    glyph: glyphEl,
    setBoard, launch, openSession, pickFolder, projectRemoved,
    refresh: () => refresh(),
  };

  // Pull the list now so the sidebar badge shows terminals that are still running after a refresh.
  if (store.get('ad.space', 'tasks') === 'terminals') show();
  api('/api/terminals').then((d) => { useInfo(d); T.info = d; T.terms = stamp(d.terminals); T.projects = d.projects || []; renderFolders(); }).catch(() => {});
})();
