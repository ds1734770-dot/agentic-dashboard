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
    sel.value = value === 'readonly' ? 'plan' : value; // both boxes offer Plan / Auto / Bypass
    sel.dispatchEvent(new Event('change'));
  };
  const togglePlan = () => {
    const sel = state.runId ? $('reply-perm') : $('perm'); // Plan mode is the "show the plan first" choice
    sel.value = sel.value === 'plan' ? 'auto' : 'plan';
    sel.dispatchEvent(new Event('change'));
    return sel.value === 'plan';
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
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) { e.preventDefault(); files.forEach((f) => attach(id, f)); }
    });
  }

  // Drag files (photos, PDFs, anything) onto the new-task box or the reply box.
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  for (const [zoneId, boxId] of [['home', 'task'], ['thread', 'reply-text']]) {
    const zone = $(zoneId);
    let depth = 0;
    const dock = () => zone.querySelector('.composer');
    zone.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; dock()?.classList.add('drop-over'); } });
    zone.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    zone.addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; dock()?.classList.remove('drop-over'); } });
    zone.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      dock()?.classList.remove('drop-over');
      [...e.dataTransfer.files].forEach((f) => attach(boxId, f));
      $(boxId).focus();
    });
  }

  // ---------------------------------------------------------------- attachments
  function drawChips(id) {
    const box = $(BOXES[id].chips);
    box.replaceChildren();
    attachments[id].forEach((a, i) => {
      const chip = el('span', { className: `attach-chip${a.state === 'error' ? ' bad' : ''}`, title: a.error || a.name }, `${a.image ? '🖼' : '📎'} ${a.name.length > 16 ? `${a.name.slice(0, 15)}…` : a.name}${a.state === 'up' ? ' …' : ''}`);
      chip.append(el('button', { type: 'button', 'aria-label': 'Remove attachment', onclick: () => { attachments[id].splice(i, 1); drawChips(id); } }, '×'));
      box.append(chip);
    });
  }
  async function attach(id, file) {
    if (file.size > 20_000_000) { alert('That file is over 20 MB.'); return; }
    const item = { name: file.name || 'pasted-image', state: 'up', path: '', image: /^image\//.test(file.type) };
    attachments[id].push(item);
    drawChips(id);
    try {
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
      item.path = (await post('/api/uploads', { data, name: file.name || '' })).path;
      item.state = 'ok';
    } catch (err) { item.state = 'error'; item.error = err.message; }
    drawChips(id);
  }
  document.querySelectorAll('[data-attach]').forEach((btn) => {
    const id = btn.dataset.attach;
    const input = el('input', { type: 'file', hidden: true, multiple: true });
    input.addEventListener('change', () => { [...input.files].forEach((f) => attach(id, f)); input.value = ''; });
    btn.after(input);
    btn.addEventListener('click', () => input.click());
  });

  // ---------------------------------------------------------------- voice dictation
  // Browser speech recognition. It stops by itself after a pause, so it is restarted until you press the
  // mic again (or send). Problems (no permission, no network, unsupported browser) are shown, not swallowed.
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const ERRORS = {
    'not-allowed': 'Microphone access is blocked. Allow the microphone for this site (lock icon in the address bar, or System Settings > Privacy > Microphone for your browser), then try again.',
    'service-not-allowed': 'Speech recognition is blocked for this site or browser. Check the microphone permission and that dictation is enabled.',
    'audio-capture': 'No microphone was found. Plug one in or choose an input in your system sound settings.',
    network: 'Dictation needs an internet connection: the browser sends your voice to its speech service. Check your connection and try again.',
    'language-not-supported': 'Dictation does not support your browser language. Switch the browser language to one it supports (such as English).',
  };
  const errBox = (id) => $(BOXES[id].home ? 'composer-error' : 'reply-error');
  let active = null; // { id, stop() }

  function stopDictation() { active?.stop(); }
  function startDictation(id, btn) {
    const box = $(id);
    const note = errBox(id);
    note.textContent = '';
    if (!SR) { note.textContent = 'Dictation is not supported in this browser. Use Chrome, Edge or Safari.'; return; }
    let wanted = true; // stays true until you stop it
    let base = box.value;
    let finalText = '';
    let failed = false;
    let rec = null;
    let restarts = 0;

    const compose = (interim) => {
      const spoken = `${finalText}${interim}`.trim();
      const join = base && spoken && !/\s$/.test(base) ? ' ' : '';
      box.value = `${base}${join}${spoken}`;
      autoGrow(box);
      box.scrollTop = box.scrollHeight;
    };
    const finish = () => {
      wanted = false;
      try { rec?.stop(); } catch { /* already stopped */ }
      btn.classList.remove('rec');
      btn.title = 'Dictate';
      btn.setAttribute('aria-pressed', 'false');
      if (active?.id === id) active = null;
      box.focus();
    };
    const begin = () => {
      rec = new SR();
      rec.lang = navigator.language || 'en-US';
      rec.interimResults = true;
      rec.continuous = true;
      rec.maxAlternatives = 1;
      rec.onresult = (e) => {
        restarts = 0;
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const text = e.results[i][0].transcript;
          if (e.results[i].isFinal) finalText += `${text.trim()} `; else interim += text;
        }
        compose(interim);
      };
      rec.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return; // normal: silence, or we stopped it
        failed = true;
        note.textContent = ERRORS[e.error] || `Dictation stopped (${e.error}).`;
        finish();
      };
      rec.onend = () => {
        if (!wanted || failed) return;
        // The browser ended the session (pause or time limit). Keep what was said and listen again.
        base = box.value;
        finalText = '';
        if (++restarts > 8) { note.textContent = 'Dictation did not hear anything and stopped. Press the microphone to start again.'; return finish(); }
        try { begin(); } catch { finish(); }
      };
      rec.start();
    };

    const go = () => {
      btn.classList.add('rec');
      btn.title = 'Stop dictating';
      btn.setAttribute('aria-pressed', 'true');
      active = { id, stop: finish };
      box.focus();
      try { begin(); } catch (err) { note.textContent = `Could not start dictation: ${err.message}`; finish(); }
    };
    // Asking for the microphone first gives a clear permission prompt (and a clear error if it is blocked).
    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => { stream.getTracks().forEach((t) => t.stop()); go(); }, (err) => {
        note.textContent = err.name === 'NotFoundError' ? ERRORS['audio-capture'] : ERRORS['not-allowed'];
      });
    } else go();
  }

  document.querySelectorAll('[data-mic]').forEach((btn) => {
    btn.hidden = false; // always visible, so an unsupported browser explains itself when clicked
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the message box
    btn.addEventListener('click', () => {
      const id = btn.dataset.mic;
      if (active) { const was = active.id; stopDictation(); if (was === id) return; }
      startDictation(id, btn);
    });
  });

  // ---------------------------------------------------------------- API used by app.js
  window.Composer = {
    /** The message to send: typed text plus "[Attached image|file: path]" lines. Empty string when there is nothing. */
    text(id) {
      const typed = $(id).value.trim();
      const files = attachments[id].filter((a) => a.state === 'ok');
      if (attachments[id].some((a) => a.state === 'up')) throw new Error('Wait for the attachment to finish uploading.');
      if (!typed && !files.length) return '';
      return [typed || (files.every((a) => a.image) ? 'Please look at the attached image.' : 'Please look at the attached file.'), ...files.map((a) => `[Attached ${a.image ? 'image' : 'file'}: ${a.path}]`)].join('\n\n');
    },
    sent(id) {
      if (active?.id === id) stopDictation();
      attachments[id] = [];
      drawChips(id);
      hist[id] = -1;
      closePop();
    },
    remember(text) {
      const t = text.replace(/\n\n\[Attached (?:image|file): [^\]]+\]/g, '').trim();
      if (!t || t === history[0]) return;
      history = [t, ...history].slice(0, 50);
      store.set('ad.history', history);
    },
    takeOnce() { const m = onceMode; onceMode = null; return m; },
  };
})();
