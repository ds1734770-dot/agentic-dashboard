// Delta on a phone: behaviour that CSS alone cannot do. Everything here is inert on a wide screen.
//  - keeps the app as tall as the visible area, so the on-screen keyboard never covers the terminal
//  - sidebar drawer: closed on load, a scrim to tap, closes itself after you pick something
//  - Cowork: one terminal at a time, a project bar, a key bar (Esc, Tab, arrows, Ctrl+C) and a Terminal / Files switch
// Uses globals from app.js (setSidebar, store) and window.deltaTerm from terminals.js.
(() => {
  const phone = matchMedia('(max-width: 760px)');
  const $ = (s) => document.querySelector(s);
  const html = document.documentElement;
  const layout = $('.layout');
  const view = $('#terms-view');
  const ICON = {
    folder: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    term: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7 10 3 2-3 2M12.5 15H17"/></svg>',
    files: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
    chev: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  };
  const mk = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(Boolean)); return n; };

  // ---------------------------------------------------------------- the visible height (keyboard aware)
  const vv = window.visualViewport;
  function fitHeight() {
    if (!phone.matches) { html.style.removeProperty('--app-h'); return; }
    html.style.setProperty('--app-h', `${Math.round(vv ? vv.height : innerHeight)}px`);
    if (scrollY || (vv && vv.offsetTop)) scrollTo(0, 0); // iOS scrolls the page up when the keyboard opens; keep the top bar in view
  }
  vv?.addEventListener('resize', fitHeight);
  vv?.addEventListener('scroll', fitHeight);
  addEventListener('resize', fitHeight);
  phone.addEventListener('change', () => { fitHeight(); if (phone.matches) startCollapsed(); });
  fitHeight();

  // ---------------------------------------------------------------- sidebar drawer
  const scrim = mk('div', { id: 'm-scrim' });
  scrim.setAttribute('aria-hidden', 'true');
  layout.prepend(scrim);
  const drawerOpen = () => !layout.classList.contains('side-collapsed');
  const closeDrawer = () => { if (phone.matches && drawerOpen() && typeof setSidebar === 'function') setSidebar(false); };
  function startCollapsed() { if (typeof setSidebar === 'function') setSidebar(false); }
  scrim.addEventListener('click', closeDrawer);
  // picking a project, a terminal, a task or a footer action closes the drawer so the work is what you see
  $('.sidebar').addEventListener('click', (e) => {
    if (!phone.matches || e.target.closest('.row-more, .tp-fmore, .tp-hint-x, #run-search')) return;
    if (e.target.closest('.tp-task-row, .tp-folder-row, #tp-newchat, #new-run, .side-foot button, .run-list li')) setTimeout(closeDrawer, 0);
  });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  if (phone.matches) startCollapsed();

  // ---------------------------------------------------------------- Cowork: one terminal at a time
  // A phone has room for one terminal, so always use the tabs layout (the layout buttons are hidden here).
  function forceTabs() {
    if (!phone.matches || (typeof store !== 'undefined' && store.get('ad.tlayout', 'tabs') === 'tabs' && $('#tp-layout [data-l="tabs"][aria-pressed="true"]'))) return;
    try { $('#tp-layout [data-l="tabs"]')?.click(); } catch { /* the terminal workspace is not ready; the next render applies it */ }
  }
  forceTabs();
  phone.addEventListener('change', forceTabs);

  // project bar: which folder you are in; tap to open the drawer (switch project / new chat), or to pick one
  const proj = mk('button', { id: 'm-proj', type: 'button' });
  const short = (p) => (p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  function paintProject(folder) {
    proj.replaceChildren();
    proj.classList.toggle('none', !folder);
    if (!folder) {
      proj.insertAdjacentHTML('afterbegin', ICON.folder);
      proj.append(mk('span', { className: 'm-name', textContent: 'Choose a project folder' }));
      proj.insertAdjacentHTML('beforeend', ICON.chev);
      proj.setAttribute('aria-label', 'Choose a project folder');
      return;
    }
    proj.insertAdjacentHTML('afterbegin', ICON.folder);
    proj.append(mk('span', { className: 'm-name', textContent: folder.split('/').filter(Boolean).pop() || folder }), mk('span', { className: 'm-path', textContent: short(folder) }));
    proj.insertAdjacentHTML('beforeend', ICON.chev);
    proj.setAttribute('aria-label', `Project ${folder}. Open the project list`);
  }
  paintProject(typeof store !== 'undefined' ? store.get('ad.tfolder', null) : null);
  proj.addEventListener('click', () => { if (proj.classList.contains('none')) $('#tp-newchat').click(); else if (typeof setSidebar === 'function') setSidebar(true); });
  document.addEventListener('tp:render', (e) => paintProject(e.detail && e.detail.folder));

  // keys a phone keyboard lacks. pointerdown + preventDefault keeps the keyboard up and the terminal focused.
  const KEYS = [
    ['Esc', '\x1b'], ['Tab', '\t'], ['⇧Tab', '\x1b[Z'], ['^C', '\x03'],
    ['←', '\x1b[D', 1], ['↑', '\x1b[A', 1], ['↓', '\x1b[B', 1], ['→', '\x1b[C', 1],
    ['⏎', '\r'], ['/', '/'], ['|', '|'], ['~', '~'], ['-', '-'],
  ];
  const keys = mk('div', { id: 'm-keys' });
  keys.setAttribute('role', 'toolbar');
  keys.setAttribute('aria-label', 'Terminal keys');
  for (const [label, data, repeat] of KEYS) {
    const b = mk('button', { type: 'button', textContent: label });
    b.setAttribute('aria-label', { Esc: 'Escape', Tab: 'Tab', '⇧Tab': 'Shift Tab', '^C': 'Control C', '←': 'Left', '↑': 'Up', '↓': 'Down', '→': 'Right', '⏎': 'Enter' }[label] || label);
    let t1 = 0, t2 = 0;
    const stop = () => { clearTimeout(t1); clearInterval(t2); };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      window.deltaTerm?.type(data);
      if (navigator.vibrate) navigator.vibrate(6);
      if (repeat) t1 = setTimeout(() => { t2 = setInterval(() => window.deltaTerm?.type(data), 70); }, 380); // hold an arrow to repeat
    });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, stop);
    if (label === '←') b.classList.add('gap');
    keys.append(b);
  }

  // bottom nav: Terminal | Files (the browser pane points at the Mac's localhost, which a phone cannot reach)
  const nav = mk('nav', { id: 'm-nav' });
  nav.setAttribute('aria-label', 'Cowork views');
  const tabs = { term: ['Terminal', ICON.term], files: ['Files', ICON.files] };
  function show(which) {
    view.dataset.mpane = which;
    for (const b of nav.children) b.setAttribute('aria-current', b.dataset.k === which ? 'page' : 'false');
    if (which === 'files' && $('.ws-toggles [data-pane="files"]')?.getAttribute('aria-pressed') !== 'true') $('.ws-toggles [data-pane="files"]').click(); // loads the tree
    requestAnimationFrame(() => dispatchEvent(new Event('resize'))); // refit the terminal to the space it now has
  }
  for (const [k, [label, icon]] of Object.entries(tabs)) {
    const b = mk('button', { type: 'button' });
    b.dataset.k = k;
    b.insertAdjacentHTML('afterbegin', icon);
    b.append(mk('span', { textContent: label }));
    b.addEventListener('click', () => show(k));
    nav.append(b);
  }
  view.prepend(proj);
  view.append(keys, nav);
  show('term');
})();
