// Agents panel: every AI agent and open-model setup the server found on this computer (see server/discovery.js).
// The server scans on every start; this panel shows the result, lets the user scan again, and opens by itself once
// right after the very first sign-in so a new user immediately sees what Delta found. Inserted with textContent only.
(() => {
  const $ = (id) => document.getElementById(id);
  const btn = $('agents-btn');
  if (!btn) return;
  const modal = $('agents-modal');
  const body = $('agents-body');
  const foot = $('agents-foot');
  const rescanBtn = $('agents-rescan');
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const tag = (text, ok) => el('span', `ag-tag${ok ? ' ok' : ''}`, text);
  const SEEN = 'delta.agents.seen';

  function row(state, name, version, sub, tags, id) {
    const r = el('div', `ag-row ${state}`);
    r.append(window.DeltaAgentIcons.el(id, 34, name), el('span', 'ag-dot'));
    const mid = el('div');
    const n = el('div', 'ag-name', name);
    if (version) n.append(el('span', 'ag-ver', `v${version}`));
    mid.append(n);
    if (sub) mid.append(sub);
    const t = el('div', 'ag-tags');
    for (const x of tags) t.append(x);
    r.append(mid, t);
    return r;
  }
  const subText = (text) => el('div', 'ag-sub', text);
  const subInstall = (cmd) => { const s = el('div', 'ag-sub', 'Install: '); s.append(el('code', '', cmd)); return s; };

  function group(title, rows) {
    const g = el('section', 'ag-group');
    g.append(el('h3', '', title), ...rows);
    return g;
  }

  function render(d) {
    body.replaceChildren();
    const found = d.agents.filter((a) => a.installed && a.group === 'cli');
    const sum = el('p', 'ag-sum');
    sum.append('Delta found ', el('b', '', String(found.length)), ` coding agent${found.length === 1 ? '' : 's'} on this computer`);
    if (d.summary.openModelsReady) sum.append(', and ', el('b', '', String(d.summary.openModelsReady)), ' open-model setup' + (d.summary.openModelsReady === 1 ? '' : 's'));
    sum.append('. Found agents can be opened from the terminal list; ones that run a task and return an answer join the broker\'s team automatically.');
    body.append(sum);

    const cli = d.agents.filter((a) => a.group === 'cli');
    const cliRows = [
      ...cli.filter((a) => a.installed).map((a) => row('on', a.label, a.version, subText(`${a.vendor} · ${a.path}`),
        [tag(a.terminal ? 'Terminal' : 'Found', a.terminal), ...(a.headless ? [tag('Broker team', true)] : [])], a.id)),
      ...cli.filter((a) => !a.installed).map((a) => row('', a.label, '', subInstall(a.install), [tag('Not installed')], a.id)),
    ];
    body.append(group('Agents', cliRows));

    const ides = d.agents.filter((a) => a.group === 'ide' && a.installed);
    if (ides.length) body.append(group('Editors with agents', ides.map((a) => row('partial', a.label, a.version, subText(`${a.vendor} · ${a.path}`), [tag('Detected')], a.id))));

    const open = d.openModels.map((m) => row(m.ready ? 'on' : m.hasKey ? 'partial' : '', m.label, '',
      subText(m.ready ? `Runs through ${m.viaLabel} using ${m.keyName}` : m.hasKey ? `${m.keyName} is set, but ${m.viaLabel} is not installed` : m.install),
      [tag(m.ready ? 'Ready' : m.hasKey ? 'Key found' : 'No key', m.ready)], m.id));
    const local = d.localServers.map((s) => {
      const sub = el('div');
      sub.append(subText(s.running ? `Running here · ${s.models.length} model${s.models.length === 1 ? '' : 's'}` : s.installed ? 'Installed, not running' : `Install: ${s.install}`));
      if (s.models.length) sub.append(el('div', 'ag-models', s.models.slice(0, 8).join(', ') + (s.models.length > 8 ? ` +${s.models.length - 8} more` : '')));
      return row(s.running ? 'on' : s.installed ? 'partial' : '', s.label, '', sub, [tag(s.running ? 'Running' : s.installed ? 'Stopped' : 'Not installed', s.running)], s.id);
    });
    body.append(group('Open models', [...open, ...local]));
    const when = new Date(d.scannedAt);
    foot.textContent = `Scanned ${when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} in ${d.tookMs} ms. Delta only looks for programs, folders and key names; it never reads your keys or logs in for you.`;
  }

  async function load(force) {
    rescanBtn.disabled = true;
    rescanBtn.textContent = 'Scanning…';
    try {
      const res = await fetch(force ? '/api/discovery/rescan' : '/api/discovery', { method: force ? 'POST' : 'GET', credentials: 'same-origin' });
      if (!res.ok) throw new Error('Scan failed');
      const d = await res.json();
      render(d);
      return d;
    } catch {
      body.replaceChildren(el('p', 'ag-sum', "Couldn't scan this computer. Is the Delta server running?"));
      return null;
    } finally {
      rescanBtn.disabled = false;
      rescanBtn.textContent = 'Scan again';
    }
  }

  const open = () => { modal.hidden = false; load(false); };
  const close = () => { modal.hidden = true; };
  btn.addEventListener('click', open);
  $('agents-close').addEventListener('click', close);
  $('agents-done').addEventListener('click', close);
  rescanBtn.addEventListener('click', () => load(true));
  modal.addEventListener('mousedown', (e) => { if (e.target === modal) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close(); });

  // New user: show what was found, once.
  let seen = false;
  try { seen = localStorage.getItem(SEEN) === '1'; } catch { /* private mode */ }
  if (!seen) {
    try { localStorage.setItem(SEEN, '1'); } catch { /* ignore */ }
    setTimeout(open, 1200);
  }
})();
