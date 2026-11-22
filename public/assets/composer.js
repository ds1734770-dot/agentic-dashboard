// Message-box extras for both composers (home "task" box and the thread reply box):
// @file mentions, /slash commands, image attach + paste, prompt history (arrow up/down), voice dictation.
// Loaded last; uses helpers from app.js/pane.js ($, el, api, post, state, store, baseName).
(function () {
  const BOXES = { task: { home: true, chips: 'attach-chips-home' }, 'reply-text': { home: false, chips: 'attach-chips-reply' } };
  const attachments = { task: [], 'reply-text': [] };
  let onceMode = null;
  let history = store.get('ad.history', []);
  const hist = { task: -1, 'reply-text': -1 };

  const pop = el('div', { className: 'compose-pop', role: 'listbox' });
  pop.hidden = true;
  document.body.append(pop);
  let popState = null; // { id, items: [{label, hint, apply}], index }

  // ---------------------------------------------------------------- shared helpers
  const closePop = () => { pop.hidden = true; popState = null; };
  function showPop(id, items) {
    if (!items.length) return closePop();
    popState = { id, items, index: 0 };
    drawPop();
    const r = $(id).getBoundingClientRect();
    pop.hidden = false;
    pop.style.left = `${r.left}px`;
    pop.style.width = `${Math.min(r.width, 520)}px`;
    pop.style.bottom = `${window.innerHeight - r.top + 6}px`;
  }
  function drawPop() {
    pop.replaceChildren();
    popState.items.forEach((it, i) => {
      const row = el('button', { type: 'button', role: 'option', className: `pop-item${i === popState.index ? ' on' : ''}` }, el('span', { className: 'pi-label' }, it.label), it.hint ? el('span', { className: 'pi-hint' }, it.hint) : '');
      row.addEventListener('mousedown', (e) => { e.preventDefault(); choose(i); });
      pop.append(row);
    });
    pop.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }
  function choose(i) {
    const st = popState;
    if (!st) return;
    closePop();
    st.items[i].apply();
  }

  // ---------------------------------------------------------------- slash commands
  const lastChangeTurn = () => {
    for (let i = state.events.length - 1; i >= 0; i--) { const e = state.events[i]; if (e.type === 'project_changes' && e.total) return e.turn; }
    return null;
  };
  const setPerm = (value) => {
    const sel = state.runId ? $('reply-perm') : $('perm');
    sel.value = value;
    sel.dispatchEvent(new Event('change'));
  };
  const togglePlan = () => {
    const cb = state.runId ? $('reply-plan') : $('plan-first');
    cb.checked = !cb.checked;
    cb.dispatchEvent(new Event('change'));
    return cb.checked;
  };
  const COMMANDS = [
    { name: 'plan', hint: 'Toggle “show plan and wait for my OK”', both: true, run: () => togglePlan() },
    { name: 'readonly', hint: 'Agents may only read files', both: true, run: () => setPerm('readonly') },
    { name: 'edit', hint: 'Agents may edit files (default)', both: true, run: () => setPerm('auto') },
    { name: 'full', hint: 'Agents may edit files and run commands', both: true, run: () => setPerm('full') },
    { name: 'review', hint: 'Review your uncommitted changes (read-only)', run: (box) => {
      onceMode = 'readonly';
      box.value = 'Review the current uncommitted changes in the project (use git status and git diff). List real problems first, most serious at the top, each with the file and a concrete fix. Do not modify any files.';
      $('reply-send').click();
    } },
    { name: 'undo', hint: 'Undo the files changed by the last message', run: () => { const t = lastChangeTurn(); if (t) undoChanges(t, ''); else alert('No file changes to undo.'); } },
    { name: 'commit', hint: 'Commit all changes (the broker writes the message)', run: async () => { openPane('git'); try { await post(`/api/runs/${encodeURIComponent(state.runId)}/git/commit`, {}); } catch (err) { alert(err.message); } loadGit(); } },
    { name: 'test', hint: 'Run npm test in the Shell', run: () => { openPane('shell'); runCommand('npm test'); } },
    { name: 'stop', hint: 'Stop the team', run: () => stopRun() },
    { name: 'export', hint: 'Download this conversation', run: () => $('thread-export').click() },
    { name: 'new', hint: 'Start a new task', both: true, run: () => $('new-run').click() },
  ];

  // ---------------------------------------------------------------- @file mentions
  const fileCache = { key: '', at: 0, files: [], loading: false };
  async function ensureFiles(id) {
    const home = BOXES[id].home;
    const key = home ? `fs:${state.folder || ''}` : `run:${state.runId}`;
    if (fileCache.key === key && Date.now() - fileCache.at < 30_000) return;
    if (fileCache.loading) return;
    if (home && !state.folder) { Object.assign(fileCache, { key, at: Date.now(), files: [] }); return; }
    fileCache.loading = true;
    try {
      const url = home ? `/api/fs/files?path=${encodeURIComponent(state.folder)}` : `/api/runs/${encodeURIComponent(state.runId)}/project/tree`;
      Object.assign(fileCache, { key, at: Date.now(), files: (await api(url)).files });
    } catch { Object.assign(fileCache, { key, at: Date.now(), files: [] }); }
    fileCache.loading = false;
  }

  // ---------------------------------------------------------------- popup logic on input
  async function onInput(id) {
    const box = $(id);
    const caret = box.selectionStart;
    const before = box.value.slice(0, caret);
    const slash = before.match(/^\/(\w*)$/);
    if (slash) {
      const home = BOXES[id].home;
      const items = COMMANDS.filter((c) => (!home || c.both) && c.name.startsWith(slash[1].toLowerCase()))
        .map((c) => ({ label: `/${c.name}`, hint: c.hint, apply: () => { box.value = ''; autoGrow(box); c.run(box); } }));
      return showPop(id, items);
    }
    const at = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (at) {
      await ensureFiles(id);
      const q = at[1].toLowerCase();
      const files = fileCache.files.filter((p) => p.toLowerCase().includes(q))
        .sort((a, b) => (baseName(a).toLowerCase().startsWith(q) ? 0 : 1) - (baseName(b).toLowerCase().startsWith(q) ? 0 : 1) || a.length - b.length).slice(0, 8);
      const start = caret - at[1].length - 1;
      return showPop(id, files.map((p) => ({
        label: baseName(p), hint: p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '',
        apply: () => { box.value = `${box.value.slice(0, start)}@${p} ${box.value.slice(caret)}`; const pos = start + p.length + 2; box.setSelectionRange(pos, pos); box.focus(); autoGrow(box); },
      })));
    }
    closePop();
  }

  function onKey(e, id) {
    const box = $(id);
    if (popState && popState.id === id) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopImmediatePropagation();
        popState.index = (popState.index + (e.key === 'ArrowDown' ? 1 : -1) + popState.items.length) % popState.items.length;
        return drawPop();
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); return choose(popState.index); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); return closePop(); }
    }
    // Prompt history: arrow up on an empty box (or the first line), arrow down to come back.
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
      const atTop = box.selectionStart === 0 && box.selectionEnd === 0;
      const atEnd = box.selectionStart === box.value.length;
      if (e.key === 'ArrowUp' && (!box.value || (atTop && hist[id] >= 0)) && history.length) {
        e.preventDefault();
        hist[id] = Math.min(hist[id] + 1, history.length - 1);
        box.value = history[hist[id]]; autoGrow(box); box.setSelectionRange(0, 0);
      } else if (e.key === 'ArrowDown' && hist[id] >= 0 && atEnd) {
        e.preventDefault();
        hist[id] -= 1;
        box.value = hist[id] >= 0 ? history[hist[id]] : ''; autoGrow(box);
      }
    }
  }

  for (const id of Object.keys(BOXES)) {
    const box = $(id);
    box.addEventListener('input', () => { hist[id] = -1; onInput(id); });
    box.addEventListener('keydown', (e) => onKey(e, id), true); // capture: runs before the Enter-to-send handler
    box.addEventListener('blur', () => setTimeout(closePop, 120));
    box.addEventListener('paste', (e) => {
      const img = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
      if (img) { e.preventDefault(); attach(id, img); }
    });
  }

  // ---------------------------------------------------------------- attachments
  function drawChips(id) {
    const box = $(BOXES[id].chips);
    box.replaceChildren();
    attachments[id].forEach((a, i) => {
      const chip = el('span', { className: `attach-chip${a.state === 'error' ? ' bad' : ''}`, title: a.error || a.name }, `🖼 ${a.name.length > 16 ? `${a.name.slice(0, 15)}…` : a.name}${a.state === 'up' ? ' …' : ''}`);
      chip.append(el('button', { type: 'button', 'aria-label': 'Remove image', onclick: () => { attachments[id].splice(i, 1); drawChips(id); } }, '×'));
      box.append(chip);
    });
  }
  async function attach(id, file) {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) { alert('Attach a PNG, JPG, GIF or WebP image.'); return; }
    const item = { name: file.name || 'pasted-image', state: 'up', path: '' };
    attachments[id].push(item);
    drawChips(id);
    try {
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
      item.path = (await post('/api/uploads', { data })).path;
      item.state = 'ok';
    } catch (err) { item.state = 'error'; item.error = err.message; }
    drawChips(id);
  }
  document.querySelectorAll('[data-attach]').forEach((btn) => {
    const id = btn.dataset.attach;
    const input = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', hidden: true, multiple: true });
    input.addEventListener('change', () => { [...input.files].forEach((f) => attach(id, f)); input.value = ''; });
    btn.after(input);
    btn.addEventListener('click', () => input.click());
  });

  // ---------------------------------------------------------------- voice dictation
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  document.querySelectorAll('[data-mic]').forEach((btn) => {
    if (!SR) return;
    btn.hidden = false;
    const box = $(btn.dataset.mic);
    let rec = null;
    btn.addEventListener('click', () => {
      if (rec) { rec.stop(); return; }
      rec = new SR();
      rec.lang = navigator.language || 'en-US';
      rec.interimResults = true;
      rec.continuous = true;
      const base = box.value ? `${box.value.trimEnd()} ` : '';
      let finalText = '';
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) { if (e.results[i].isFinal) finalText += e.results[i][0].transcript; else interim += e.results[i][0].transcript; }
        box.value = `${base}${finalText}${interim}`.trimStart();
        autoGrow(box);
      };
      rec.onend = () => { rec = null; btn.classList.remove('rec'); btn.title = 'Dictate'; };
      rec.onerror = () => { rec = null; btn.classList.remove('rec'); };
      btn.classList.add('rec');
      btn.title = 'Stop dictating';
      rec.start();
    });
  });

  // ---------------------------------------------------------------- API used by app.js
  window.Composer = {
    /** The message to send: typed text plus "[Attached image: path]" lines. Empty string when there is nothing. */
    text(id) {
      const typed = $(id).value.trim();
      const files = attachments[id].filter((a) => a.state === 'ok');
      if (attachments[id].some((a) => a.state === 'up')) throw new Error('Wait for the image to finish uploading.');
      if (!typed && !files.length) return '';
      return [typed || 'Please look at the attached image.', ...files.map((a) => `[Attached image: ${a.path}]`)].join('\n\n');
    },
    sent(id) {
      attachments[id] = [];
      drawChips(id);
      hist[id] = -1;
      closePop();
    },
    remember(text) {
      const t = text.replace(/\n\n\[Attached image: [^\]]+\]/g, '').trim();
      if (!t || t === history[0]) return;
      history = [t, ...history].slice(0, 50);
      store.set('ad.history', history);
    },
    takeOnce() { const m = onceMode; onceMode = null; return m; },
  };
})();
