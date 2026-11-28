// "Enter Delta": the logo fly-through. One file used by BOTH pages.
//
// Sign-in page  -> DeltaEnter.play({ mark, layer, onDone })
//   The Delta mark in the top-left ignites, leaves its corner as a glowing triangle, spins and grows
//   until the triangle's inside fills the screen. That inside is your REAL dashboard: it is loaded in a
//   hidden frame the moment you sign in. Then onDone() navigates.
// Dashboard     -> runs by itself when the sign-in left a flag: a frozen copy of that same dashboard (with
//   your real sidebar) is already up before the first paint, then fades away and the logo pulses.
//   If the real dashboard could not be loaded, a plain stand-in layout is used instead.
//
// Motion (reviewed as demos/enter-delta.html): GSAP timeline, spin power3.out, travel power3.inOut,
// exponential zoom, layered neon strokes (React Bits Neon Logo idea), echo triangles and speed
// streaks (React Bits Hyperspeed / Light Tunnel idea). Reduced motion: no animation at all.
(function () {
  'use strict';
  var FLAG = 'delta:enter';
  var SNAP = 'delta:enter:snap'; // the real dashboard, frozen at the end of the fly-through (HTML + CSS)
  var reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var NS = 'http://www.w3.org/2000/svg';

  var MARK = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M11 7.3 6 15.7M13 7.3l5 8.4M7.5 18h9"/></svg>';
  var HERO = MARK.replace('width="20" height="20"', 'width="52" height="52"').replace('stroke-width="1.8"', 'stroke-width="1.2"');
  // Static, trusted markup (no user data).
  var SKELETON = '<div class="en-top"><span class="en-brand">' + MARK + '<span>Delta</span></span>' +
    '<div class="en-switch"><span class="on">Chat</span><span>Cowork</span></div><div class="en-tools"><i></i><i></i><i></i><i></i></div></div>' +
    '<div class="en-layout"><aside class="en-side"><div class="en-new">＋ New task</div><div class="en-search">Search tasks…</div>' +
    '<div class="en-foot"><span>⏱ Schedules</span><span>🔔 Notifications</span><span>⚙︎ Settings</span><span>Sign out</span></div></aside>' +
    '<main class="en-content"><div class="en-hero">' + HERO + '<h1>What should we build?</h1></div>' +
    '<div class="en-composer"><p>Describe the task. The broker will plan it and lead your agents.</p><div><b>Agents</b><b>Edit files</b><em></em></div></div></main></div>';

  function stage(cover) {
    var d = document.createElement('div');
    d.className = 'en-stage' + (cover ? ' en-cover' : '');
    d.setAttribute('aria-hidden', 'true');
    d.innerHTML = SKELETON;
    return d;
  }

  /* ============================================================== dashboard side: arrive */
  function arrive() {
    var flagged = false;
    try { flagged = sessionStorage.getItem(FLAG) === '1'; sessionStorage.removeItem(FLAG); } catch (e) { /* ignore */ }
    if (!flagged || reduced) return;
    var snap = '';
    try { snap = sessionStorage.getItem(SNAP) || ''; sessionStorage.removeItem(SNAP); } catch (e) { /* ignore */ }
    var cover;
    if (snap) {
      // A sandboxed (script-less) frame holding the frozen dashboard: its ids/CSS cannot touch the live page.
      cover = document.createElement('iframe');
      cover.setAttribute('sandbox', '');
      cover.setAttribute('aria-hidden', 'true');
      cover.tabIndex = -1;
      cover.className = 'en-cover';
      cover.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;background:#1b1b1f;transform-origin:50% 50%';
      cover.srcdoc = snap;
    } else cover = stage(true);
    document.documentElement.appendChild(cover); // before <body> exists, so there is no flash of the bare dashboard
    var gone = false;
    var reveal = function () {
      if (gone) return; gone = true;
      // Same picture as the live page: a plain fade (a scale here would show as a ghost). The stand-in layout gets a gentle zoom.
      var anim = cover.animate(
        snap ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.045)' }],
        { duration: snap ? 420 : 520, easing: 'cubic-bezier(.23,1,.32,1)', fill: 'forwards' });
      var done = function () { cover.remove(); };
      anim.onfinish = done; setTimeout(done, 900);
      document.documentElement.classList.add('entered');
      setTimeout(function () { document.documentElement.classList.remove('entered'); }, 1400);
    };
    var ready = new Promise(function (r) {
      if (document.readyState === 'complete') r(); else addEventListener('load', r, { once: true });
    });
    var listed = new Promise(function (r) { // the live sidebar has filled in (or 1.6s passed, e.g. no tasks yet)
      var t0 = Date.now();
      (function poll() {
        var runs = document.getElementById('runs');
        if ((runs && runs.children.length) || Date.now() - t0 > 1600) r(); else setTimeout(poll, 50);
      })();
    });
    Promise.all([ready, listed, new Promise(function (r) { setTimeout(r, 260); })]).then(function () {
      requestAnimationFrame(function () { requestAnimationFrame(reveal); });
    });
    setTimeout(reveal, 4500); // never trap the user behind the cover
  }

  /* ============================================================== sign-in side: play */
  var tri = function (cx, cy, R, rot) {
    return [0, 1, 2].map(function (k) {
      var a = rot + ((-90 + 120 * k) * Math.PI) / 180;
      return [cx + R * Math.cos(a), cy + R * Math.sin(a)];
    });
  };
  var pts = function (a) { return a.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' '); };
  var smooth = function (a, b, x) { var t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  var svgEl = function (tag, attrs) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; };

  var HALOS = [[1.22, 0.30, '#d4ff3a'], [1.5, 0.22, '#d4ff3a'], [1.85, 0.15, '#d4ff3a'], [2.3, 0.10, '#e6ff6a'], [2.9, 0.07, '#ff5bd8'], [3.7, 0.045, '#ff5bd8']];
  var GHOST_LAGS = [0.05, 0.1, 0.16, 0.23, 0.31];
  var GHOST_COLORS = ['#d4ff3a', '#e8ff7a', '#ff9be6', '#ff5bd8', '#7c4dff'];
  var STREAK_COLORS = ['212,255,58', '244,255,194', '255,91,216', '62,230,255', '212,255,58', '244,255,194'];

  /** The live dashboard in the hidden frame as one self-contained HTML string (CSS inlined, scripts removed). */
  function snapshot(frame) {
    try {
      var d = frame.contentDocument;
      if (!d || !d.body || d.location.pathname !== '/') return '';
      var css = Array.prototype.map.call(d.styleSheets, function (sheet) {
        try { return Array.prototype.map.call(sheet.cssRules, function (r) { return r.cssText; }).join('\n'); } catch (e) { return ''; }
      }).join('\n');
      var root = d.documentElement.cloneNode(true);
      root.querySelectorAll('script,link[rel~="stylesheet"],style,iframe,noscript,.en-cover').forEach(function (n) { n.remove(); });
      var st = d.createElement('style'); st.textContent = css;
      root.querySelector('head').appendChild(st);
      var html = '<!doctype html>' + root.outerHTML;
      return html.length < 3500000 ? html : '';
    } catch (e) { return ''; }
  }

  var playing = null;

  function play(opts) {
    var mark = opts.mark, layer = opts.layer, onDone = opts.onDone || function () {};
    if (playing) return playing;
    if (reduced || !window.gsap || !mark || !layer) { onDone(); return null; }

    // --- layers
    var win = stage(false); // stand-in layout: only shown if the real dashboard cannot load
    var real = document.createElement('iframe'); // the REAL dashboard, seen through the triangle
    real.setAttribute('aria-hidden', 'true');
    real.tabIndex = -1;
    real.title = 'Dashboard';
    real.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;background:#1b1b1f;opacity:0;pointer-events:none';
    real.addEventListener('load', function () {
      try { if (real.contentWindow.location.pathname === '/') real.style.opacity = 1; } catch (e) { /* stays hidden */ }
    });
    win.appendChild(real);
    document.body.appendChild(win);
    real.src = '/'; // the sign-in cookie is already set, so this is the signed-in dashboard
    var fxHost = document.createElement('div');
    fxHost.setAttribute('aria-hidden', 'true');
    fxHost.style.cssText = 'position:fixed;inset:0;z-index:95;pointer-events:none';
    var bloom = document.createElement('div');
    bloom.style.cssText = 'position:absolute;left:0;top:0;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;opacity:0;background:radial-gradient(closest-side,#d4ff3acc 0%,#d4ff3a55 35%,#ff5bd822 62%,#0000 100%);will-change:transform,opacity';
    var cv = document.createElement('canvas');
    cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    var ctx = cv.getContext('2d');
    var fx = svgEl('svg', {});
    fx.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    var gGhost = svgEl('g', {}), gHalo = svgEl('g', {}), gMain = svgEl('g', {});
    var ghostEls = GHOST_LAGS.map(function (_, i) { var p = svgEl('polygon', { fill: 'none', stroke: GHOST_COLORS[i], 'stroke-linejoin': 'round' }); gGhost.appendChild(p); return p; });
    var haloEls = HALOS.map(function (h) { var p = svgEl('polygon', { fill: 'none', stroke: h[2], 'stroke-linejoin': 'round' }); gHalo.appendChild(p); return p; });
    var body = svgEl('polygon', { fill: 'none', stroke: '#d4ff3a', 'stroke-linejoin': 'round' });
    var core = svgEl('polygon', { fill: 'none', stroke: '#f4ffc2', 'stroke-linejoin': 'round' });
    gMain.append(gHalo, body, core);
    fx.append(gGhost, gMain);
    fxHost.append(bloom, cv, fx);
    document.body.appendChild(fxHost);

    // --- geometry
    var W = innerWidth, H = innerHeight, DPR = Math.min(devicePixelRatio || 1, 2);
    cv.width = W * DPR; cv.height = H * DPR; ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    fx.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    var mr = mark.getBoundingClientRect();
    var x0 = mr.left + mr.width / 2, y0 = mr.top + mr.height / 2, R0 = Math.max(9, mr.width * 0.5);
    var xc = W / 2, yc = H / 2, d = Math.hypot(W, H) / 2;
    var R1 = (2.7 * d) / (1 - 0.08); // at the end the triangle's inner hole is larger than the whole screen

    var S = { ignite: 0, move: 0, zoom: 0, rot: 0, fade: 1, on: 0 };
    var history = [], tNow = 0;
    var streak = [];
    for (var i = 0; i < 120; i++) streak.push({ a: Math.random() * Math.PI * 2, b: 0.75 + Math.random() * 2.4, w: 0.8 + Math.random() * 1.8, c: STREAK_COLORS[(Math.random() * STREAK_COLORS.length) | 0], k: 0.5 + Math.random() * 0.6 });

    var at = function (lag) {
      var want = tNow - lag;
      for (var i = history.length - 1; i >= 0; i--) if (history[i].t <= want) return history[i];
      return null;
    };

    function render() {
      var R = R0 * Math.pow(R1 / R0, S.zoom);
      var ratio = 0.2 - 0.12 * Math.pow(S.zoom, 0.6);
      var s = { t: tNow, cx: x0 + (xc - x0) * S.move, cy: y0 + (yc - y0) * S.move, R: R, rot: (S.rot * Math.PI) / 180, sw: R * ratio, z: S.zoom };
      history.push(s);
      while (history.length > 2 && history[1].t < tNow - 0.6) history.shift();
      if (S.on <= 0.001) return;

      var outer = tri(s.cx, s.cy, s.R, s.rot);
      var glow = (1 - smooth(0.55, 0.92, s.z)) * S.ignite * S.fade;
      var op = S.on * S.fade;
      var set = function (el, w, o) { el.setAttribute('points', pts(outer)); el.setAttribute('stroke-width', w.toFixed(2)); el.setAttribute('stroke-opacity', o.toFixed(3)); };
      var extra = 9 * (1 - s.z) * S.ignite; // a small logo needs extra light to read as glowing
      HALOS.forEach(function (h, i) { set(haloEls[i], s.sw * h[0] + extra * h[0] * 0.9, h[1] * glow); });
      set(body, s.sw, op);
      set(core, s.sw * 0.34, 0.92 * op);

      ghostEls.forEach(function (g, i) {
        var h = at(GHOST_LAGS[i]);
        if (!h || h.z < 0.02) { g.setAttribute('stroke-opacity', 0); return; }
        g.setAttribute('points', pts(tri(h.cx, h.cy, h.R, h.rot)));
        g.setAttribute('stroke-width', Math.max(1, h.sw * 0.3).toFixed(2));
        g.setAttribute('stroke-opacity', (0.5 * (1 - i / 5.5) * (1 - smooth(0.8, 1, s.z)) * S.fade).toFixed(3));
      });

      // The window: a triangular hole in the sign-in layer (a hair larger than the stroke's inner edge, hidden under it).
      if (S.ignite >= 1) {
        var hole = tri(s.cx, s.cy, s.R - s.sw + 2.5, s.rot), m = 60;
        layer.style.clipPath = 'path(evenodd,"M' + (-m) + ' ' + (-m) + 'H' + (W + m) + 'V' + (H + m) + 'H' + (-m) + 'Z M' +
          hole[0][0].toFixed(1) + ' ' + hole[0][1].toFixed(1) + 'L' + hole[1][0].toFixed(1) + ' ' + hole[1][1].toFixed(1) + 'L' + hole[2][0].toFixed(1) + ' ' + hole[2][1].toFixed(1) + 'Z")';
      }
      // The dashboard wakes up as the window opens.
      var open = smooth(0, 1, Math.pow(s.z, 0.8));
      win.style.opacity = (0.28 + 0.72 * open).toFixed(3);
      win.style.transform = 'scale(' + (1 + 0.09 * (1 - open)).toFixed(4) + ')';

      var bs = s.R * 3.2 + 46;
      bloom.style.transform = 'translate(' + s.cx + 'px,' + s.cy + 'px) scale(' + (bs / 10) + ')';
      bloom.style.opacity = (S.ignite * (1 - smooth(0.35, 0.8, s.z)) * S.fade).toFixed(3);

      // Speed streaks flying outward from the logo.
      ctx.clearRect(0, 0, W, H);
      if (s.z < 0.04 || S.fade <= 0) return;
      var prev = at(0.07) || s;
      var alpha = Math.min(0.85, (s.R / Math.max(1, prev.R) - 1) * 6) * (1 - smooth(0.82, 1, s.z)) * S.fade;
      if (alpha < 0.02) return;
      var far = Math.hypot(W, H) * 1.1;
      ctx.lineCap = 'round';
      for (var j = 0; j < streak.length; j++) {
        var k = streak[j], r1 = k.b * s.R, r0 = k.b * prev.R;
        if (r0 > far) continue;
        var ca = Math.cos(k.a + s.rot * 0.15), sa = Math.sin(k.a + s.rot * 0.15), re = Math.min(r1, far * 1.3);
        ctx.strokeStyle = 'rgba(' + k.c + ',' + (alpha * k.k).toFixed(3) + ')';
        ctx.lineWidth = k.w;
        ctx.beginPath(); ctx.moveTo(s.cx + ca * r0, s.cy + sa * r0); ctx.lineTo(s.cx + ca * re, s.cy + sa * re); ctx.stroke();
      }
    }

    // --- the sequence
    var q = function (sel) { return layer.querySelectorAll(sel); };
    var brandText = layer.querySelector('.brand span');
    var tl = gsap.timeline();
    var tick = function () { tNow = tl.time(); render(); };
    gsap.ticker.add(tick);
    var finished = false;
    var finish = function () {
      if (finished) return; finished = true;
      gsap.ticker.remove(tick);
      layer.style.clipPath = 'path(evenodd,"M-60 -60H' + (W + 60) + 'V' + (H + 60) + 'H-60Z M0 0H' + W + 'V' + H + 'H0Z")'; // fully open
      try {
        sessionStorage.setItem(FLAG, '1');
        var html = snapshot(real);
        if (html) sessionStorage.setItem(SNAP, html); else sessionStorage.removeItem(SNAP);
      } catch (e) { try { sessionStorage.removeItem(SNAP); } catch (e2) { /* ignore */ } }
      onDone();
    };

    tl.to(q('.auth-card'), { opacity: 0, y: 14, scale: 0.97, duration: 0.42, ease: 'power2.in' }, 0)
      .to(q('.signin-story > *:not(.brand)'), { opacity: 0, y: -12, duration: 0.4, ease: 'power2.in', stagger: 0.05 }, 0.04)
      .to(S, { on: 1, ignite: 1, duration: 0.45, ease: 'power2.out' }, 0.08)
      .to(mark, { opacity: 0, duration: 0.16 }, 0.2);
    if (brandText) tl.to(brandText, { opacity: 0, x: -6, duration: 0.3, ease: 'power2.in' }, 0.3);
    tl.to(S, { rot: 1080, duration: 2.5, ease: 'power3.out' }, 0.5)
      .to(S, { move: 1, duration: 1.5, ease: 'power3.inOut' }, 0.6)
      .to(S, { zoom: 1, duration: 2.1, ease: function (p) { return Math.pow(p, 1.3); } }, 0.65)
      .to(S, { fade: 0, duration: 0.3, ease: 'power1.out' }, 2.55)
      .call(finish);

    var skip = function () { if (!finished) { tl.progress(1); finish(); } };
    var onKey = function (e) { if (e.key === 'Escape') skip(); };
    addEventListener('keydown', onKey);
    addEventListener('pointerdown', skip, { once: true });
    playing = { skip: skip };
    return playing;
  }

  window.DeltaEnter = { play: play };
  // On the dashboard page this file is loaded in <head>: arrive() puts the cover up straight away.
  if (location.pathname !== '/login' && window.top === window) arrive();
})();
