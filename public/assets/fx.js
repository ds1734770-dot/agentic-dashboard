// Arrival / departure effects for agent terminals, drawn on one canvas overlay above the page.
// Ported to vanilla JS from React Bits (reactbits.dev, MIT + Commons Clause):
//   ClickSpark  -> sparks()   burst where you clicked
//   StarBorder  -> lap()      two stars race around a (rounded) frame, trailing light, then the frame glows out
// plus the comet flight, the CRT power-on / power-off lines and the impact ring designed for Delta.
// Motion tokens are React Bits': ease-out (.23,1,.32,1), ease-in-out (.77,0,.175,1), drawer (.32,.72,0,1).
// Every function takes a rect *getter*, so effects follow a terminal while the layout moves or re-renders.
window.FX = (() => {
  const PACE = 2; // 1 = the first demo's speed (too quick), 4 = its slow motion (too slow). 2 is the reviewed speed.
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function bezier(x1, y1, x2, y2) {
    const f = (u, a, b) => 3 * (1 - u) * (1 - u) * u * a + 3 * (1 - u) * u * u * b + u * u * u;
    return (t) => {
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      let lo = 0, hi = 1, u = t;
      for (let i = 0; i < 24; i++) { u = (lo + hi) / 2; if (f(u, x1, x2) < t) lo = u; else hi = u; }
      return f(u, y1, y2);
    };
  }
  const eOut = bezier(.23, 1, .32, 1), eIO = bezier(.77, 0, .175, 1), eDr = bezier(.32, .72, 0, 1);
  const EASE = { out: 'cubic-bezier(.23,1,.32,1)', inOut: 'cubic-bezier(.77,0,.175,1)', drawer: 'cubic-bezier(.32,.72,0,1)' };
  const starEase = (t) => (t < .5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2); // StarBorder's lap easing
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const rgb = (hex) => { const n = parseInt(String(hex).replace('#', '').slice(0, 6), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

  // ---------------------------------------------------------------- canvas engine
  let cv = null, ctx = null, DPR = 1, raf = 0;
  const effects = new Set();
  function resize() {
    if (!cv) return;
    DPR = Math.min(2, devicePixelRatio || 1);
    cv.width = Math.round(innerWidth * DPR); cv.height = Math.round(innerHeight * DPR);
    cv.style.width = `${innerWidth}px`; cv.style.height = `${innerHeight}px`;
  }
  function ensure() {
    if (cv) return;
    cv = document.createElement('canvas');
    cv.className = 'fx-layer';
    cv.setAttribute('aria-hidden', 'true');
    document.body.append(cv);
    ctx = cv.getContext('2d');
    resize();
    addEventListener('resize', resize);
  }
  /** Runs draw(progress 0..1) every frame for `dur` ms. Resolves when done. */
  function play(dur, draw) {
    if (reduced) return Promise.resolve();
    ensure();
    return new Promise((res) => {
      effects.add({ t0: performance.now(), dur: Math.max(1, dur), draw, res });
      if (!raf) raf = requestAnimationFrame(loop);
    });
  }
  function loop(now) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const f of effects) {
      const p = Math.min(1, (now - f.t0) / f.dur);
      ctx.save();
      try { f.draw(p); } catch { /* its terminal went away */ }
      ctx.restore();
      if (p >= 1) { effects.delete(f); f.res(); }
    }
    raf = effects.size ? requestAnimationFrame(loop) : 0;
    if (!raf) ctx.clearRect(0, 0, innerWidth, innerHeight);
  }

  // ---------------------------------------------------------------- drawing helpers
  const W = [255, 255, 255];
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp01(a).toFixed(3)})`;
  const seg = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
  function bloom(x, y, r, c, a) {
    if (a <= 0 || r <= 0) return;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(c, a)); g.addColorStop(.25, rgba(c, a * .4)); g.addColorStop(.6, rgba(c, a * .1)); g.addColorStop(1, rgba(c, 0));
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  function star(x, y, c, a, size = 1) { // StarBorder's head: bloom, white core, cross spikes
    bloom(x, y, 30 * size, c, .45 * a);
    bloom(x, y, 5 * size, mix(c, W, .85), a);
    const s = 9 * size;
    ctx.lineCap = 'round'; ctx.lineWidth = .9;
    ctx.strokeStyle = rgba(mix(c, W, .7), .9 * a);
    seg(x - s, y, x + s, y); seg(x, y - s, x, y + s);
  }
  function glowLine(x1, y1, x2, y2, c, a) {
    ctx.lineCap = 'round';
    ctx.strokeStyle = rgba(c, .18 * a); ctx.lineWidth = 14; seg(x1, y1, x2, y2);
    ctx.strokeStyle = rgba(c, .5 * a); ctx.lineWidth = 4; seg(x1, y1, x2, y2);
    ctx.strokeStyle = rgba(mix(c, W, .8), a); ctx.lineWidth = 1.4; seg(x1, y1, x2, y2);
  }
  function clipTo(r, rad) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(r.left, r.top, r.width, r.height, rad); else ctx.rect(r.left, r.top, r.width, r.height);
    ctx.clip();
  }
  const usable = (r) => r && r.width > 4 && r.height > 4;

  // StarBorder's rounded outline: distance along the frame -> point
  function outline(w, h, radius) {
    const r = Math.max(0, Math.min(radius, w / 2, h / 2));
    const arc = (Math.PI * r) / 2, across = Math.max(0, w - 2 * r), down = Math.max(0, h - 2 * r);
    const segs = [
      { len: across, x: r, y: 0, dx: 1, dy: 0, angle: null },
      { len: arc, x: w - r, y: r, angle: -Math.PI / 2 },
      { len: down, x: w, y: r, dx: 0, dy: 1, angle: null },
      { len: arc, x: w - r, y: h - r, angle: 0 },
      { len: across, x: w - r, y: h, dx: -1, dy: 0, angle: null },
      { len: arc, x: r, y: h - r, angle: Math.PI / 2 },
      { len: down, x: 0, y: h - r, dx: 0, dy: -1, angle: null },
      { len: arc, x: r, y: r, angle: Math.PI },
    ];
    const total = Math.max(1, segs.reduce((s, g) => s + g.len, 0));
    const at = (d) => {
      let s = ((d % total) + total) % total;
      for (const g of segs) {
        if (g.len > 0 && s <= g.len) {
          if (g.angle === null) return [g.x + g.dx * s, g.y + g.dy * s];
          const a = g.angle + s / r;
          return [g.x + Math.cos(a) * r, g.y + Math.sin(a) * r];
        }
        s -= g.len;
      }
      return [0, 0];
    };
    return { total, at };
  }

  // ---------------------------------------------------------------- effects
  /** ClickSpark: sparks fly out from (x, y) and shrink. */
  function sparks(x, y, c) {
    const n = 10, R = 36, L = 14, base = Math.random() * Math.PI;
    const angles = Array.from({ length: n }, (_, i) => base + (i * 2 * Math.PI) / n + (Math.random() - .5) * .4 * (2 * Math.PI / n));
    return play(520 * PACE * .8, (p) => {
      const e = eOut(p), d = 6 + e * R, len = L * (1 - e);
      ctx.lineCap = 'round'; ctx.lineWidth = 2;
      ctx.strokeStyle = rgba(mix(c, W, .35), 1 - p * .5);
      for (const a of angles) { const x1 = x + Math.cos(a) * d, y1 = y + Math.sin(a) * d; seg(x1, y1, x1 + Math.cos(a) * len, y1 + Math.sin(a) * len); }
      bloom(x, y, 26 * (1 - e) + 4, c, .35 * (1 - p));
    });
  }

  /** A comet on an arc from `o` to the centre of target() (re-read every frame, so it homes in on a moving slot). */
  function comet(o, target, c, dur) {
    let last = null;
    return play(dur, (p) => {
      const r = target();
      if (r) last = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      if (!last) return;
      const T = last, dx = T.x - o.x, dy = T.y - o.y, len = Math.hypot(dx, dy) || 1;
      let nx = -dy / len, ny = dx / len;
      if (ny > 0) { nx = -nx; ny = -ny; } // bow upward
      const lift = Math.max(150, Math.min(240, len * .42));
      const cx = (o.x + T.x) / 2 + nx * lift, cy = (o.y + T.y) / 2 + ny * lift;
      const at = (u) => ({ x: (1 - u) * (1 - u) * o.x + 2 * (1 - u) * u * cx + u * u * T.x, y: (1 - u) * (1 - u) * o.y + 2 * (1 - u) * u * cy + u * u * T.y });
      const e = eIO(p), N = 22;
      let prev = at(e);
      for (let k = 1; k <= N; k++) {
        const q = at(Math.max(0, e - k * .02)), f = 1 - k / N;
        ctx.lineCap = 'round';
        ctx.strokeStyle = rgba(c, f * f * .3); ctx.lineWidth = 12 * f; seg(prev.x, prev.y, q.x, q.y);
        ctx.strokeStyle = rgba(mix(c, W, f * .75), f * f); ctx.lineWidth = 2.6 * f + .3; seg(prev.x, prev.y, q.x, q.y);
        prev = q;
      }
      const H = at(e);
      star(H.x, H.y, c, 1, 1.1 + .3 * Math.sin(p * Math.PI));
    });
  }

  /** CRT power-on: a line stretches across the middle (lineMs), then splits and opens top and bottom (openMs). */
  function crtOn(rect, radius, c, lineMs, openMs) {
    return play(lineMs + openMs, (p) => {
      const r = rect();
      if (!usable(r)) return;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2, tm = p * (lineMs + openMs);
      clipTo(r, radius());
      if (tm < lineMs) {
        const q = eOut(tm / lineMs), half = Math.max(2, q * r.width / 2);
        glowLine(cx - half, cy, cx + half, cy, c, 1);
        bloom(cx, cy, 90 * (1 - q * .4), c, .7 * (1 - q * .3));
        bloom(cx, cy, 10, W, 1 - q);
      } else {
        const q = eDr((tm - lineMs) / openMs), dy = q * r.height / 2, a = 1 - q * .9;
        glowLine(r.left, cy - dy, r.right, cy - dy, c, a);
        glowLine(r.left, cy + dy, r.right, cy + dy, c, a);
        ctx.fillStyle = rgba(c, .06 * (1 - q));
        ctx.fillRect(r.left, cy - dy, r.width, dy * 2);
      }
    });
  }

  /** A soft ring spreading from the centre on impact. */
  function shock(rect, radius, c) {
    return play(680 * PACE, (p) => {
      const r = rect();
      if (!usable(r)) return;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2, e = eOut(p);
      clipTo(r, radius());
      ctx.strokeStyle = rgba(c, .26 * (1 - p) * (1 - p));
      ctx.lineWidth = 1 + 2.5 * (1 - e);
      ctx.beginPath(); ctx.ellipse(cx, cy, 4 + e * r.width * .62, 4 + e * r.height * .5, 0, 0, Math.PI * 2); ctx.stroke();
    });
  }

  /** StarBorder: two stars race around the frame from opposite points, the frame lights up behind them, then glows out. */
  function lap(rect, radius, c, lapMs, glowMs, size = 1) {
    return play(lapMs + glowMs, (p) => {
      const r = rect();
      if (!usable(r)) return;
      const ox = r.left + .5, oy = r.top + .5;
      const shape = outline(r.width - 1, r.height - 1, Math.max(0, radius() - .5));
      const pt = (d) => { const [x, y] = shape.at(d); return [ox + x, oy + y]; };
      const half = shape.total / 2;
      const path = (a, b, step = 5) => {
        ctx.beginPath();
        let [x, y] = pt(a); ctx.moveTo(x, y);
        for (let d = a + step; d < b; d += step) { [x, y] = pt(d); ctx.lineTo(x, y); }
        [x, y] = pt(b); ctx.lineTo(x, y);
        ctx.stroke();
      };
      const tm = p * (lapMs + glowMs), q = Math.min(1, tm / lapMs), head = starEase(q) * half;
      const after = tm > lapMs ? (tm - lapMs) / glowMs : 0;
      ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
      const lit = after ? .55 * (1 - after) : .4;
      for (const s0 of [0, half]) {
        ctx.strokeStyle = rgba(c, .12 * lit); ctx.lineWidth = 7; path(s0, s0 + head);
        ctx.strokeStyle = rgba(c, lit); ctx.lineWidth = 1.2; path(s0, s0 + head);
      }
      if (q < 1) {
        const trail = Math.min(half * .4, 60 + head * .55);
        for (const s0 of [0, half]) {
          const hd = s0 + head, steps = Math.max(2, Math.min(90, Math.ceil(trail / 3)));
          let [px, py] = pt(hd);
          for (let i = 1; i <= steps; i++) {
            const [nx, ny] = pt(hd - trail * (i / steps)), u = 1 - (i - .5) / steps, fade = u * u;
            const tone = mix(c, W, u ** 6 * .65);
            ctx.strokeStyle = rgba(tone, fade * .22); ctx.lineWidth = 6; seg(px, py, nx, ny);
            ctx.strokeStyle = rgba(tone, fade); ctx.lineWidth = 1.6; seg(px, py, nx, ny);
            px = nx; py = ny;
          }
          const [hx, hy] = pt(hd);
          star(hx, hy, c, 1, size);
        }
      }
      const meet = q > .88 ? Math.min(1, (q - .88) / .12) * (1 - after) : 0; // the stars reach each other's start
      if (meet) for (const d of [0, half]) { const [mx, my] = pt(d); bloom(mx, my, 46 * size, c, .5 * meet); bloom(mx, my, 6, W, .8 * meet); }
    });
  }

  /** CRT power-off: top and bottom close to a line, the line shrinks to a dot, the dot fades. */
  function crtOff(rect, radius, c, ms) {
    const tail = 130 * PACE;
    let last = null;
    return play(ms + tail, (p) => {
      const now = rect();
      if (usable(now)) last = { left: now.left, top: now.top, width: now.width, height: now.height, right: now.right };
      const r = last;
      if (!r) return;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2, tm = p * (ms + tail);
      clipTo(r, radius());
      if (tm < ms * .55) {
        const q = tm / (ms * .55), dy = (1 - q * q) * r.height / 2;
        glowLine(r.left, cy - dy, r.right, cy - dy, c, .4 + q * .6);
        glowLine(r.left, cy + dy, r.right, cy + dy, c, .4 + q * .6);
      } else if (tm < ms) {
        const q = (tm - ms * .55) / (ms * .45), half = (1 - q * q) * r.width / 2 + 2;
        glowLine(cx - half, cy, cx + half, cy, c, 1);
      } else {
        const q = (tm - ms) / tail;
        bloom(cx, cy, 40 * (1 - q) + 6, c, .8 * (1 - q));
        bloom(cx, cy, 6, W, 1 - q);
      }
    });
  }

  return { PACE, reduced, EASE, eOut, eIO, eDr, rgb, sparks, comet, crtOn, shock, lap, crtOff };
})();
