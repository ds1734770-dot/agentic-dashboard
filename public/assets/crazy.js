// Crazy session panel: one switch that builds your Crazy Ideas queue (see server/crazy.js).
// The sidebar button shows a live dot while a session runs. The dialog shows the conditions BEFORE you start
// (queue, which agent plans and which builds, the models, the folders) so nothing spends your limits by surprise.
// Everything is inserted with textContent.
(() => {
  const $ = (id) => document.getElementById(id);
  const btn = $('crazy-btn');
  if (!btn) return;
  const modal = $('crazy-modal');
  const body = $('crazy-body');
  const dot = $('crazy-dot');
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const NAME = { 'claude-code': 'Claude', codex: 'Codex' };

  let data = null;
  let timer = 0;
  let busy = false;
  let error = '';
  let loadFailed = '';

  const call = async (path, options) => {
    const res = await fetch(path, options);
    if (res.status === 401) { location.href = '/login'; throw new Error('Not logged in'); }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
    return json;
  };
  const post = (path, payload = {}) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });

  const setDot = (on) => { dot.hidden = !on; btn.classList.toggle('crazy-on', Boolean(on)); };
  const modelText = (id, pin) => (pin?.model ? `${NAME[id]} · ${pin.model} · ${pin.effort || 'default effort'}` : `${NAME[id]} · default model`);
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

  function section(title) { const s = el('section', 'cz-sec'); s.append(el('h3', 'cz-h', title)); return s; }

  function agentCard(id, h, role) {
    const c = el('div', `cz-agent${role ? ' on' : ''}`);
    c.append(el('span', 'cz-role', role || '—'), el('b', '', NAME[id]));
    if (!h) c.append(el('span', 'muted small', 'Not signed in on this computer'));
    else if (h.state !== 'ok') c.append(el('span', 'muted small', h.state === 'expired' ? 'Login expired (open Usage)' : 'Limits unreadable'));
    else {
      const left = Math.round(h.free);
      c.append(el('span', `cz-left ${left < 15 ? 'bad' : left < 40 ? 'warn' : 'ok'}`, `${left}% left`));
      const bar = el('div', 'cz-bar'); const fill = el('div', 'cz-fill'); fill.style.width = `${Math.max(2, left)}%`; bar.append(fill); c.append(bar);
    }
    return c;
  }

  function render() {
    body.replaceChildren();
    if (!data) { body.append(loadFailed ? el('p', 'error', loadFailed) : el('p', 'muted', 'Loading…')); return; }
    const d = data;

    // ---- status + the switch
    const top = el('div', 'cz-top');
    const state = el('div', 'cz-state');
    state.append(el('span', `cz-pip${d.on ? ' live' : ''}`), el('b', '', d.on ? (d.stopping ? 'Finishing this idea, then stopping' : 'Session is running') : 'Session is off'));
    top.append(state);
    const queue = d.queue;
    const canStart = !d.on && d.next && !d.roles?.stop;
    if (!d.on) {
      const go = el('button', 'primary cz-go', 'Start crazy session');
      go.type = 'button'; go.disabled = busy || !canStart;
      go.addEventListener('click', () => act(() => post('/api/crazy/start')));
      top.append(go);
    } else {
      const soft = el('button', 'mini', 'Stop after this idea'); soft.type = 'button'; soft.disabled = busy || d.stopping;
      soft.addEventListener('click', () => act(() => post('/api/crazy/stop', { now: false })));
      const hard = el('button', 'mini danger', 'Stop now'); hard.type = 'button'; hard.disabled = busy;
      hard.addEventListener('click', () => { if (confirm('Stop the idea in progress right now? It stays in the queue and will be retried next session.')) act(() => post('/api/crazy/stop', { now: true })); });
      top.append(soft, hard);
    }
    body.append(top);
    if (error || d.error) body.append(el('p', 'error', error || d.error));
    if (!d.on && d.endedReason) body.append(el('p', 'cz-ended', d.endedReason));

    // ---- running now
    if (d.on && d.current) {
      const s = section('Building now');
      const row = el('div', 'cz-now');
      row.append(el('b', '', d.current.name), el('span', 'muted small', `${NAME[d.current.planner]} plans · ${NAME[d.current.executor]} builds`), el('span', 'muted small', d.current.projectDir));
      const open = el('button', 'mini', 'Watch the run'); open.type = 'button';
      open.addEventListener('click', () => { modal.hidden = true; if (typeof openRun === 'function') openRun(d.current.runId); });
      row.append(open);
      s.append(row, el('p', 'muted small', d.current.why));
      body.append(s);
    } else if (d.on) {
      body.append(el('p', 'muted small', 'Choosing the next idea…'));
    }

    // ---- conditions (these decide everything; shown before you press Start)
    const c = section('Conditions');
    const list = el('ul', 'cz-conds');
    const add = (k, v) => { const li = el('li'); li.append(el('span', 'cz-k', k), el('span', 'cz-v', v)); list.append(li); };
    add('Queue', queue ? `${queue.built} built of ${queue.total}${d.next ? ` · next: ${d.next.name}` : queue.total ? ' · nothing left to build' : ' · no ideas yet'}` : '—');
    add('Roles', d.roles?.planner ? d.roles.why : d.roles?.stop || 'Decided from your live limits when each idea starts.');
    add('Models', ['claude-code', 'codex'].map((id) => modelText(id, d.pins?.[id])).join('   |   '));
    add('Access', 'Full access, inside the idea’s own project folder');
    add('Stops when', `queue is empty, the best agent has under ${d.settings.minHeadroom}% left, or you stop it`);
    c.append(list);
    if (d.headroom) {
      const cards = el('div', 'cz-agents');
      for (const id of ['claude-code', 'codex']) {
        const role = d.on && d.current ? (d.current.executor === id ? 'builder' : d.current.planner === id ? 'planner' : '')
          : d.roles?.executor === id ? 'builder' : d.roles?.planner === id ? 'planner' : '';
        cards.append(agentCard(id, d.headroom[id], role));
      }
      c.append(cards);
    }
    body.append(c);

    // ---- results
    const results = d.on ? d.done : d.history;
    if (results?.length) {
      const r = section(d.on ? 'This session' : 'Recent');
      const ul = el('ul', 'cz-results');
      for (const e of [...results].reverse()) {
        const li = el('li', e.result);
        li.append(el('span', 'cz-badge', e.result === 'built' ? '✓ built' : e.result), el('b', '', e.idea), el('span', 'muted small', e.path || e.why || ''), el('span', 'muted small', ago(e.at)));
        ul.append(li);
      }
      r.append(ul);
      body.append(r);
    }

    // ---- where things live
    const f = el('details', 'cz-where');
    f.append(el('summary', 'muted small', 'Folders'));
    f.append(el('p', 'small muted', `Ideas and the checker: ${d.settings.ideasDir}`), el('p', 'small muted', `Finished projects: ${d.settings.projectsDir}/<Idea Title>/`));
    body.append(f);
  }

  async function act(fn) {
    busy = true; error = ''; render();
    try { await fn(); } catch (err) { error = err.message; }
    busy = false;
    await refresh(true);
  }

  async function refresh(full) {
    try {
      data = await call(full ? '/api/crazy' : '/api/crazy?light=1');
      loadFailed = '';
    } catch (err) {
      if (!full) return;
      // A 404 means the page is newer than the server that is running: say so instead of staying on "Loading…".
      loadFailed = /404/.test(err.message) ? 'Delta’s server does not know about the Crazy session yet. Restart Delta (stop `node server/index.js` and start it again), then reopen this.' : err.message;
    }
    if (data) setDot(data.on);
    if (!modal.hidden) render();
  }

  // The dialog polls the full view (checker + live limits) every few seconds while it is open.
  const poll = () => { clearTimeout(timer); if (modal.hidden) return; timer = setTimeout(async () => { await refresh(true); poll(); }, 5000); };

  btn.addEventListener('click', async () => { modal.hidden = false; error = ''; render(); await refresh(true); poll(); });
  $('crazy-close').addEventListener('click', () => { modal.hidden = true; });
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) modal.hidden = true; });

  // Keep the sidebar dot honest with a cheap check that never runs the checker or the limits lookup.
  refresh(false);
  setInterval(() => { if (modal.hidden) refresh(false); }, 15000);
})();
