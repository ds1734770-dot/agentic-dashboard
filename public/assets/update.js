// "A new version of Delta is ready" (see server/update.js). A button in the sidebar; the dialog also opens by itself
// once for each new version. Text is inserted with textContent.
(() => {
  const $ = (id) => document.getElementById(id);
  const btn = $('update-btn');
  if (!btn) return;
  const modal = $('update-modal');
  const body = $('update-body');
  const go = $('update-go');
  const later = $('update-later');
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  let info = null;
  let updating = false;

  const open = () => { modal.hidden = false; paint(); };
  const close = () => { if (!updating) modal.hidden = true; };

  function paint(message) {
    if (updating) return;
    body.replaceChildren(el('p', '', 'A newer version of Delta is ready.'));
    if (info.notes.length) {
      const list = el('ul', 'update-notes');
      for (const n of info.notes) list.append(el('li', '', n));
      body.append(el('p', 'muted small', 'What changed:'), list);
    }
    body.append(el('p', 'muted small', info.canApply
      ? 'Updating takes a minute or two and restarts Delta. Running agents and terminals will close; your chats, settings and sign-in stay.'
      : 'Open Delta on the computer it runs on to install this update.'));
    if (message) body.append(el('p', 'update-error', message));
    go.hidden = !info.canApply;
    later.hidden = false;
  }

  /** Wait for the new Delta (a different process id) to answer, then load it. */
  async function waitForRestart(oldPid) {
    const until = Date.now() + 8 * 60_000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2500));
      try {
        const h = await (await fetch('/healthz', { cache: 'no-store' })).json();
        if (h.pid !== oldPid) { location.reload(); return; }
        const u = await (await fetch('/api/update', { cache: 'no-store' })).json();
        if (u.result?.startsWith('error:')) return fail(u.result.slice(6).trim());
      } catch { /* restarting */ }
    }
    fail('The update is taking too long. Open Delta again from its icon. Details are in the update log in your .delta\\logs folder.');
  }
  function fail(message) { updating = false; go.textContent = 'Try again'; go.disabled = false; paint(message); }

  go.addEventListener('click', async () => {
    updating = true;
    go.disabled = true; go.textContent = 'Updating…'; later.hidden = true;
    const wait = el('div', 'update-wait'); wait.append(el('span', 'u-spin'), el('span', '', 'Downloading and installing. Keep this page open; it reloads by itself.'));
    body.replaceChildren(wait);
    try {
      const res = await fetch('/api/update', { method: 'POST' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'Could not start the update.');
      await waitForRestart(j.pid ?? info.pid);
    } catch (err) { fail(err.message); }
  });
  btn.addEventListener('click', open);
  later.addEventListener('click', close);
  $('update-close').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close(); });

  async function check() {
    if (updating) return;
    try {
      const res = await fetch('/api/update');
      if (!res.ok) return;
      info = await res.json();
    } catch { return; }
    btn.hidden = !info.available;
    if (!info.available) return;
    let seen = '';
    try { seen = localStorage.getItem('delta.update.seen'); localStorage.setItem('delta.update.seen', info.latest); } catch { /* private mode */ }
    if (seen !== info.latest && modal.hidden && !document.querySelector('.modal:not([hidden])')) open(); // don't cover another dialog
  }
  setTimeout(check, 2500);
  setInterval(check, 30 * 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
})();
