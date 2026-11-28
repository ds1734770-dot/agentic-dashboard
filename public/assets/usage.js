// Usage panel: plan limits of every AI account that is signed in on this computer (Claude, ChatGPT), live.
// Numbers come from /api/usage (see server/usage.js). A provider that is not signed in is not listed; one whose login
// ran out gets a Sign in button that runs the CLI's login on the server and relays the code (server/signin.js).
// Everything is inserted with textContent.
(() => {
  const $ = (id) => document.getElementById(id);
  const btn = $('usage-btn');
  if (!btn) return;
  const modal = $('usage-modal');
  const body = $('usage-body');
  const pills = $('usage-pills');
  const foot = $('usage-foot');
  const dot = $('usage-dot');
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  let data = null;          // last good answer: { providers, fetchedAt }
  let lastOk = 0;           // when we last heard from the server
  let offline = false;
  let loading = false;
  let timer = 0;
  let seen = null;          // provider keys we have already shown (to animate new ones in)
  let fresh = new Set();
  const signin = {};        // provider key -> { phase, url, code, message }
  const signinTimers = {};
  const refs = new Map();   // "provider:limit" -> nodes, so live updates change numbers in place
  let signature = '';

  const level = (p) => (p >= 90 ? 'bad' : p >= 70 ? 'warn' : 'ok');
  const fmtPct = (p) => `${Number.isInteger(p) ? p : p.toFixed(1)}%`;
  const money = (cents) => (cents == null ? '' : `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

  function untilText(iso) {
    if (!iso) return '';
    const ms = new Date(iso).getTime() - Date.now();
    if (ms <= 0) return 'Resetting now';
    const mins = Math.round(ms / 60000);
    if (mins < 60) return `Resets in ${mins} min`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `Resets in ${hrs} hr ${mins % 60} min`;
    return `Resets ${new Date(iso).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
  }

  function limitRow(p, l) {
    const row = el('div', `u-row ${level(l.percent)}`);
    const top = el('div', 'u-top');
    const name = el('div', 'u-name');
    name.append(el('span', 'u-label', l.label));
    if (l.note) name.append(el('span', 'u-note', l.note));
    const pct = el('span', 'u-pct', `${fmtPct(l.percent)} used`);
    top.append(name, pct);
    const bar = el('div', 'u-bar');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', `${p.name} ${l.label}`);
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    const fill = el('div', 'u-fill');
    bar.append(fill);
    const reset = el('div', 'u-reset');
    row.append(top, bar, reset);
    const r = { row, pct, bar, fill, reset };
    refs.set(`${p.key}:${l.id}`, r);
    paintRow(r, l);
    return row;
  }
  function paintRow({ row, pct, bar, fill, reset }, l) {
    row.className = `u-row ${level(l.percent)}`;
    pct.textContent = `${fmtPct(l.percent)} used`;
    fill.style.width = `${Math.max(l.percent, l.percent > 0 ? 1.5 : 0)}%`;
    bar.setAttribute('aria-valuenow', String(Math.round(l.percent)));
    reset.textContent = untilText(l.resetsAt);
  }

  /* ---- sign-in box (expired logins only) ---- */
  const safeLink = (u) => { try { return new URL(u).protocol === 'https:' ? u : ''; } catch { return ''; } };

  function signInBox(p) {
    const s = signin[p.key] || { phase: 'idle' };
    const box = el('div', 'u-signin');
    const start = () => beginSignin(p.key);
    if (s.phase === 'idle' || s.phase === 'failed') {
      box.append(el('b', '', `${p.name} needs you to sign in again`),
        el('p', '', s.phase === 'failed' && s.message ? s.message : `Your ${p.name} session ended, so usage is paused. Sign in here and the numbers come straight back.`));
      const a = el('div', 'u-actions');
      const go = el('button', 'primary', s.phase === 'failed' ? 'Try again' : `Sign in with ${p.name}`);
      go.type = 'button'; go.addEventListener('click', start);
      a.append(go); box.append(a);
    } else if (s.phase === 'starting') {
      box.classList.add('calm');
      const w = el('div', 'u-wait'); w.append(el('span', 'u-spin'), el('span', '', `Starting ${p.name} sign-in…`));
      box.append(w);
    } else if (s.phase === 'code') {
      box.classList.add('calm');
      box.append(el('b', '', `Finish signing in to ${p.name}`));
      const link = safeLink(s.url);
      if (s.code) {
        box.append(el('p', '', '1. Open the sign-in page.  2. Enter this code.'));
        const code = el('div', 'u-code');
        const cp = el('button', '', 'Copy'); cp.type = 'button';
        cp.addEventListener('click', () => { navigator.clipboard?.writeText(s.code).catch(() => {}); cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = 'Copy'; }, 1400); });
        code.append(el('code', '', s.code), cp);
        box.append(code);
      } else {
        box.append(el('p', '', 'A sign-in page opened in your browser. If it did not, open it here.'));
      }
      const a = el('div', 'u-actions');
      if (link) { const o = el('button', 'primary', 'Open sign-in page'); o.type = 'button'; o.addEventListener('click', () => window.open(link, '_blank', 'noopener')); a.append(o); }
      const c = el('button', '', 'Cancel'); c.type = 'button'; c.addEventListener('click', () => cancelSignin(p.key));
      a.append(c); box.append(a);
      const w = el('div', 'u-wait'); w.append(el('span', 'u-spin'), el('span', '', 'Waiting for you to finish…'));
      box.append(w);
    } else { // done
      box.classList.add('calm');
      const d = el('div', 'u-done'); d.append(el('i', '', '✓'), el('span', '', `Signed in to ${p.name}`));
      box.append(d);
    }
    return box;
  }

  async function beginSignin(key) {
    signin[key] = { phase: 'starting' }; build();
    try {
      const res = await fetch(`/api/usage/signin/${key}`, { method: 'POST' });
      if (res.status === 401) { location.href = '/login'; return; }
      const j = await res.json().catch(() => ({}));
      signin[key] = res.ok ? j : { phase: 'failed', message: j.message || 'Could not start the sign-in.' };
    } catch { signin[key] = { phase: 'failed', message: 'Could not reach the dashboard server.' }; }
    build();
    if (signin[key].phase === 'starting' || signin[key].phase === 'code') pollSignin(key);
  }
  function pollSignin(key) {
    clearTimeout(signinTimers[key]);
    signinTimers[key] = setTimeout(async () => {
      try {
        const j = await (await fetch(`/api/usage/signin/${key}`)).json();
        const before = signin[key]?.phase;
        signin[key] = j;
        if (j.phase !== before || j.code || j.url) build();
        if (j.phase === 'done') {
          // show the tick for a moment, then the live numbers take its place
          setTimeout(async () => { delete signin[key]; fresh.add(key); await load(); }, 1100);
          return;
        }
      } catch { /* keep trying */ }
      if (signin[key] && (signin[key].phase === 'starting' || signin[key].phase === 'code')) pollSignin(key);
    }, 1500);
  }
  async function cancelSignin(key) {
    clearTimeout(signinTimers[key]);
    delete signin[key]; build();
    fetch(`/api/usage/signin/${key}`, { method: 'DELETE' }).catch(() => {});
  }

  /* ---- sections ---- */
  function section(p) {
    const s = el('section', `u-prov${fresh.has(p.key) ? ' fresh' : ''}`);
    s.setAttribute('aria-label', `${p.name} usage`);
    const head = el('div', 'u-prov-head');
    head.append(el('span', 'u-prov-name', p.name));
    if (p.plan) head.append(el('span', 'usage-plan', p.plan));
    s.append(head);
    if (p.state === 'expired') { s.append(signInBox(p)); return s; }
    if (p.state === 'error') {
      const box = el('div', 'u-msg warn');
      box.append(el('b', '', `Couldn’t load ${p.name} usage`), el('p', '', p.message || 'Try again in a moment.'));
      s.append(box); return s;
    }
    for (const l of p.limits) s.append(limitRow(p, l));
    if (p.extra) {
      const x = p.extra;
      const row = el('div', 'u-extra');
      row.append(el('span', 'u-label', 'Extra usage'));
      const parts = [];
      if (x.used != null) parts.push(`${money(x.used)} spent`);
      if (x.limit != null) parts.push(`of ${money(x.limit)} monthly limit`);
      if (x.percent != null && !parts.length) parts.push(`${fmtPct(x.percent)} used`);
      row.append(el('span', 'muted small', parts.join(' ')));
      s.append(row);
    }
    if (p.stale) s.append(el('p', 'u-stale', p.warning || 'Showing the last numbers we got; the live ones are not reachable right now.'));
    return s;
  }

  // The structure only changes when a provider appears, disappears or changes state; otherwise numbers are patched in place.
  const sigOf = () => (data?.providers || []).map((p) => `${p.key}:${p.state}:${p.plan || ''}:${p.stale ? 's' : ''}:${(p.limits || []).map((l) => l.id).join(',')}:${signin[p.key]?.phase || ''}:${signin[p.key]?.code || ''}`).join('|');

  function build() {
    refs.clear();
    body.replaceChildren();
    if (!data) { body.append(el('p', 'muted small', 'Loading…')); signature = ''; return; }
    if (!data.providers.length) {
      const e = el('div', 'u-empty');
      e.append(el('b', '', 'Nothing signed in on this computer'), el('span', '', 'Sign in to Claude Code or Codex and its usage shows up here by itself.'));
      body.append(e);
    }
    for (const p of data.providers) body.append(section(p));
    fresh = new Set();
    signature = sigOf();
  }
  function paint() {
    if (!data) return;
    if (sigOf() !== signature) { build(); return; }
    for (const p of data.providers) for (const l of p.limits || []) { const r = refs.get(`${p.key}:${l.id}`); if (r) paintRow(r, l); }
  }

  function renderPills() {
    pills.replaceChildren();
    for (const p of data?.providers || []) {
      const pill = el('span', 'usage-pill');
      pill.append(el('b', '', p.short));
      if (p.state === 'ok') {
        const s = p.limits[0];
        pill.append(fmtPct(Math.round(s.percent)));
        pill.classList.add(level(s.percent));
        pill.title = `${p.name} ${s.label}: ${fmtPct(s.percent)} used`;
      } else {
        pill.append('!'); pill.classList.add('warn');
        pill.title = p.state === 'expired' ? `${p.name}: sign in again` : `${p.name}: could not load`;
      }
      pills.append(pill);
    }
  }
  function renderFoot() {
    if (modal.hidden) return;
    const secs = Math.max(0, Math.round((Date.now() - lastOk) / 1000));
    dot.classList.toggle('off', offline);
    foot.textContent = offline ? 'Offline · retrying' : `Live · updated ${secs < 3 ? 'just now' : `${secs}s ago`}`;
  }

  async function load() {
    if (loading) return;
    loading = true;
    try {
      const res = await fetch('/api/usage');
      if (res.status === 401) { location.href = '/login'; return; }
      const json = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(json.providers)) {
        if (seen) for (const p of json.providers) if (!seen.has(p.key)) fresh.add(p.key); // a new account appeared by itself
        seen = new Set(json.providers.map((p) => p.key));
        data = json; lastOk = Date.now(); offline = false;
      } else {
        offline = true; // a 404 here means the server was started before Usage existed: restart it (npm start)
      }
    } catch {
      offline = true;
    } finally {
      loading = false;
      renderPills();
      if (!modal.hidden) { paint(); renderFoot(); }
    }
  }

  // Live: quick while the panel is open (the server caches per provider anyway), lazy for the little badges.
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(async () => { if (!document.hidden) await load(); schedule(); }, modal.hidden ? 60_000 : 8_000);
  }
  setInterval(renderFoot, 1000);

  function open() {
    modal.hidden = false;
    modal.querySelector('.modal-card').animate?.([{ opacity: 0, transform: 'translateY(6px) scale(.98)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
    build(); renderFoot();
    load().then(schedule);
    $('usage-close').focus();
  }
  function close() {
    if (modal.hidden) return;
    modal.hidden = true;
    schedule();
    btn.focus();
  }

  btn.addEventListener('click', open);
  $('usage-close').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) { e.stopImmediatePropagation(); close(); } }, true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });

  load().then(schedule); // fills the little badges next to the button
})();
