// Task shells use the same PTY/WebSocket transport and xterm widget as Cowork.
// A shell belongs to a task + its actual folder (including an isolated worktree).
(() => {
  const sessions = new Map();
  const send = (r, msg) => { if (r.socket?.readyState === WebSocket.OPEN) r.socket.send(JSON.stringify(msg)); };
  function fit(r) {
    if (!r.host.isConnected || !r.host.offsetWidth || !r.host.offsetHeight) return;
    try { r.fit.fit(); send(r, { t: 'size', c: Math.min(500, r.term.cols), r: Math.min(200, r.term.rows) }); } catch { /* not laid out yet */ }
  }
  function status(r, text, retry = false) {
    r.note.replaceChildren(document.createTextNode(text));
    r.note.hidden = !text;
    if (retry) {
      const button = el('button', { type: 'button', className: 'mini', onclick: () => {
        if (r.pending) return;
        if (r.exited) { store.set(r.key, null); r.id = null; r.term?.clear(); }
        connect(r);
      } }, r.exited ? 'New terminal' : 'Reconnect');
      r.note.append(button);
    }
  }
  async function connect(r) {
    if (r.pending) return;
    r.pending = true;
    status(r, 'Opening terminal…');
    if (r.socket) { r.socket.onclose = null; r.socket.close(); }
    try {
      const info = await api('/api/terminals');
      if (!info.enabled) throw new Error(info.reason || 'Terminals are disabled.');
      let session = info.terminals.find((t) => t.id === r.id && t.kind === 'shell' && t.cwd === r.folder);
      if (!session) {
        session = await post('/api/terminals', { kind: 'shell', cwd: r.folder, title: 'Task terminal' });
        r.id = session.id; store.set(r.key, r.id);
      }
      r.exited = session.exited;
      if (!r.term) {
        r.term = new Terminal({
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13,
          cursorBlink: true, scrollback: 5000,
          theme: { background: '#000000', foreground: '#d4d4d6', cursor: '#e6e6e8', selectionBackground: 'rgba(255,255,255,.18)' },
        });
        r.fit = new FitAddon.FitAddon(); r.term.loadAddon(r.fit); r.term.open(r.host);
        r.term.onData((d) => send(r, { t: 'in', d }));
        r.term.onResize(() => send(r, { t: 'size', c: Math.min(500, r.term.cols), r: Math.min(200, r.term.rows) }));
        r.term.attachCustomKeyEventHandler((e) => !(e.type === 'keydown' && (e.metaKey || e.ctrlKey) && e.key === 'c' && r.term.hasSelection()));
        r.observer = new ResizeObserver(() => requestAnimationFrame(() => fit(r)));
        r.observer.observe(r.host);
        r.host.addEventListener('pointerdown', () => r.term.focus());
      }
      // Each connection replays server history; clear the old screen first.
      r.term.reset();
      const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/term?id=${encodeURIComponent(r.id)}`);
      r.socket = socket;
      socket.onopen = () => {
        status(r, ''); fit(r);
        // The pane may have been hidden while the connection opened. The transport
        // still needs a size before it replays the buffer.
        send(r, { t: 'size', c: Math.min(500, r.term.cols), r: Math.min(200, r.term.rows) });
        if (r.host.offsetWidth && state.pane?.tab === 'terminals' && state.pane.open) r.term.focus();
      };
      socket.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.t === 'out') r.term.write(msg.d);
        else if (msg.t === 'exit') { r.exited = true; status(r, `Terminal exited (${msg.code}).`, true); }
      };
      socket.onclose = () => { if (!r.exited) status(r, 'Terminal disconnected. Reconnect to continue.', true); };
      socket.onerror = () => status(r, 'Could not connect to the terminal.', true);
    } catch (err) { status(r, err.message, true); }
    finally { r.pending = false; }
  }
  function mount(root) {
    const folder = state.meta?.folder;
    if (!state.runId || !folder) {
      root.replaceChildren(el('p', { className: 'pane-empty' }, state.meta ? 'This task has no project folder. Choose a folder when starting a task to open its terminal here.' : 'Open a task with a project folder to use its terminal.'));
      return;
    }
    const key = `ad.task-terminal:${state.runId}:${folder}`;
    let r = sessions.get(key);
    if (!r) {
      const wrap = el('div', { className: 'task-terminal-session' });
      const path = el('div', { className: 'task-terminal-path', title: folder }, folder);
      const host = el('div', { className: 'task-terminal-host' });
      const note = el('div', { className: 'task-terminal-status' });
      note.setAttribute('role', 'status');
      wrap.append(path, host, note);
      r = { key, folder, wrap, host, note, id: store.get(key, null), term: null, socket: null, pending: false, exited: false };
      sessions.set(key, r); root.replaceChildren(wrap); connect(r);
    } else if (root.firstChild !== r.wrap) root.replaceChildren(r.wrap);
    requestAnimationFrame(() => fit(r));
  }
  addEventListener('resize', () => { for (const r of sessions.values()) if (r.term) fit(r); });
  window.TaskTerminal = { mount };
})();
