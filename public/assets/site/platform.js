import {
  Prism, Grainient, Noise, ClickSpark, StarBorder, SpecularButton, SplitText, RotatingText, DecryptedText,
  ScrollVelocity, LogoLoop, CountUp, CardSwap, ScrollStack, HoldButton, TextPressure, MagicBento, PillNav,
  TextType, revealAll, onView, reduced, finePointer, sleep,
} from './fx.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* ---------------- global flair */
Noise({ opacity: 0.06 });
ClickSpark();
PillNav($('.pill-nav'));
$$('[data-star]').forEach((el) => StarBorder(el));
$$('.specular').forEach((el) => SpecularButton(el));
revealAll();

// glass header gets denser once you scroll
const shell = $('.nav-shell');
addEventListener('scroll', () => shell.classList.toggle('scrolled', scrollY > 24), { passive: true });

/* ---------------- hero: Prism is a pyramid, i.e. a Delta */
if (!reduced) {
  Prism($('#prism'), {
    animationType: 'rotate', height: 3.6, baseWidth: 5.6, scale: 3.3, glow: 1.25, noise: 0, saturation: 2,
    colorFrequency: 1.1, timeScale: 0.35, colors: ['#6d28ff', '#ff3fd0', '#d4ff3a'], offset: { x: 0, y: 40 },
  });
} else $('#prism').classList.add('fx-fallback');

$$('[data-split]').forEach((el) => SplitText(el, { start: Number(el.dataset.splitStart || 0) }));
RotatingText($('#rot'), ['ships it.', 'tests it.', 'reviews it.', 'debugs it.', 'merges it.']);

/* ---------------- demo frame: ScrollExpand (grows from tilted card to full bleed) */
const expand = $('#expand');
const fitExpand = () => {
  const r = expand.parentElement.getBoundingClientRect();
  const p = Math.min(1, Math.max(0, (innerHeight - r.top) / (innerHeight * 0.95)));
  const e = 1 - Math.pow(1 - p, 3);
  expand.style.setProperty('--p', e.toFixed(4));
};
if (!reduced) { addEventListener('scroll', () => requestAnimationFrame(fitExpand), { passive: true }); fitExpand(); }
else expand.style.setProperty('--p', 1);

/* ---------------- demo: live broker view */
const statuses = {
  broker: ['planning 4 steps…', 'routing a question', 'reviewing codex', 'merging results', 'picking effort: high'],
  claude: ['editing auth.ts', 'reading server.ts', '+42 −3 lines', 'asks: session name?', 'done ✓'],
  codex: ['writing tests', 'npm test', '12 passing', 'fixing 1 failure', 'done ✓'],
  gemini: ['researching OAuth', 'reading 3 sources', 'summarising', 'handing notes up', 'idle'],
  kimi: ['reviewing', 'diff looks clean', 'sent 1 note', 'approved ✓', 'reviewing'],
};
let tick = 0;
setInterval(() => {
  if (document.hidden || reduced) return;
  tick++;
  $$('[data-status]').forEach((el, i) => {
    if ((tick + i) % 2) return;
    const list = statuses[el.dataset.status];
    const next = list[(Math.floor(tick / 2) + i) % list.length];
    el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 160, fill: 'forwards' })
      .finished.then(() => { el.textContent = next; el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.23,1,.32,1)', fill: 'forwards' }); });
  });
}, 1300);

const logLines = [
  ['broker', 'split into 4 steps · research first'],
  ['gemini', 'OAuth notes ready → broker'],
  ['kimi', 'asks broker: which callback URL?'],
  ['broker', 'got it from claude → relayed /auth/google/cb'],
  ['codex', '✓ tests/auth.spec.ts · 12 passing'],
  ['kimi', 'reviewing codex (read-only)'],
  ['broker', '✓ approved 3/4 · sent 1 back with notes'],
  ['claude', 'fixed: await token exchange'],
  ['broker', '✓ merged → final/result.md'],
];
const mlog = $('#mlog');
let li = 0;
const pushLog = () => {
  const [who, text] = logLines[li++ % logLines.length];
  const row = document.createElement('li');
  row.innerHTML = `<b class="who-${who}">${who}</b><span></span>`;
  row.lastChild.textContent = text;
  mlog.append(row);
  if (!reduced) row.animate([{ opacity: 0, transform: 'translateY(10px)', filter: 'blur(4px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], { duration: 420, easing: 'cubic-bezier(.23,1,.32,1)' });
  while (mlog.children.length > 3) mlog.firstChild.remove();
};
pushLog(); pushLog();
setInterval(() => { if (!document.hidden && !reduced) pushLog(); }, 1900);

// composer placeholder typing
const prompts = ['make the broker use high effort for auth', '/plan refactor the session store', '@server.ts why is login slow?', 'ask codex to add e2e tests'];
(async () => {
  const el = $('#mtype');
  if (reduced) { el.textContent = prompts[0]; return; }
  for (let i = 0; ; i++) {
    const p = prompts[i % prompts.length];
    for (const ch of p) { el.textContent += ch; await sleep(45 + Math.random() * 40); }
    await sleep(1600);
    while (el.textContent.length) { el.textContent = el.textContent.slice(0, -2); await sleep(18); }
    await sleep(400);
  }
})();

// streaming terminal panes
const streams = [
  ['$ claude', '✓ Read src/server.ts', '✎ Edit src/auth/google.ts', '  +42 −3', '✓ Read tests/', '✎ Edit src/server.ts', '  +2 −1', '› waiting for review…'],
  ['$ codex exec', '› npm test', ' PASS auth.spec.ts', ' PASS session.spec.ts', ' FAIL cb.spec.ts', '› fixing…', ' PASS cb.spec.ts', '✓ 12 passing'],
  ['$ gemini', 'search: oauth pkce', '  3 sources', 'read: rfc7636', 'summary → broker', '✓ done', '…idle'],
];
const streamPanes = (selector, data, keep, every) => {
  $$(selector).forEach((pre, i) => {
    const lines = data[i % data.length];
    let k = 0;
    const add = () => {
      const s = document.createElement('span');
      const text = lines[k++ % lines.length];
      s.textContent = text;
      if (/✓|PASS/.test(text)) s.className = 'ok';
      else if (/FAIL|−/.test(text)) s.className = 'bad';
      else if (/^\$|›/.test(text)) s.className = 'cmd';
      pre.append(s);
      while (pre.children.length > keep) pre.firstChild.remove();
    };
    for (let n = 0; n < keep - 1; n++) add();
    if (!reduced) setTimeout(() => setInterval(() => { if (!document.hidden) add(); }, every + i * 230), i * 400);
  });
};
streamPanes('[data-term]', streams, 6, 1100);
streamPanes('[data-mini]', [
  ['$ npm run dev', 'ready on :5173', '$ git diff --stat', ' 4 files changed', '$ npm test', ' ✓ 12 passing'],
  ...streams,
], 5, 1300);

/* ---------------- tools + velocity */
LogoLoop($('#logoloop'));
ScrollVelocity($('#velocity'), { velocity: 70 });

/* ---------------- how it works */
ScrollStack($('#stack'));
const planPre = $('[data-plan]');
const planJson = `{
  "research": true,
  "steps": [
    { "agent": "gemini", "task": "OAuth flow",
      "effort": "low" },
    { "agent": "claude", "task": "provider + routes",
      "effort": "high", "after": [0] },
    { "agent": "codex",  "task": "tests",
      "effort": "medium", "review": "kimi" }
  ]
}`;
onView(planPre, async () => {
  if (reduced) { planPre.textContent = planJson; return; }
  for (let i = 0; i <= planJson.length; i += 2) { planPre.textContent = planJson.slice(0, i); await sleep(12); }
});

/* ---------------- squad: TiltedCard + glare */
$$('.tcard').forEach((card) => {
  if (!finePointer || reduced) return;
  const inner = card.querySelector('.tcard-inner');
  let raf = 0, tx = 0, ty = 0, x = 0, y = 0, gx = 50, gy = 50;
  const step = () => {
    x += (tx - x) * 0.12; y += (ty - y) * 0.12;
    inner.style.transform = `rotateX(${y.toFixed(2)}deg) rotateY(${x.toFixed(2)}deg) scale(${1 + (Math.abs(tx) + Math.abs(ty) ? 0.04 : 0)})`;
    inner.style.setProperty('--gx', gx + '%');
    inner.style.setProperty('--gy', gy + '%');
    raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.02 ? requestAnimationFrame(step) : 0;
  };
  card.addEventListener('pointermove', (e) => {
    const r = card.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
    tx = (px - 0.5) * 22; ty = (0.5 - py) * 22; gx = px * 100; gy = py * 100;
    card.classList.add('hot');
    if (!raf) raf = requestAnimationFrame(step);
  });
  card.addEventListener('pointerleave', () => { tx = ty = 0; card.classList.remove('hot'); if (!raf) raf = requestAnimationFrame(step); });
});

/* ---------------- features */
MagicBento($('#bento'));
$$('.countup').forEach((el) => CountUp(el));

/* ---------------- screens */
const screenItems = $$('#screen-list li');
CardSwap($('#swap'), {
  cardDistance: innerWidth < 700 ? 22 : 46, verticalDistance: innerWidth < 700 ? 26 : 52, depth: 80, delay: 3800,
  onChange: (i) => screenItems.forEach((li) => li.classList.toggle('on', Number(li.dataset.i) === i)),
});

/* ---------------- quickstart */
TextType($('#quick'), [
  { prompt: '~ ', text: 'git clone <your-delta-repo> && cd delta' },
  { prompt: '~/delta ', text: 'npm install', wait: 300 },
  { text: 'added 112 packages in 4s', instant: true, cls: 'dim' },
  { prompt: '~/delta ', text: 'npm start', wait: 400 },
  { text: 'Δ Delta is live → http://localhost:3000', instant: true, cls: 'ok' },
  { text: '  broker ready · 2 demo agents online · 0 keys needed', instant: true, cls: 'dim', wait: 1200 },
]);

/* ---------------- final CTA */
if (!reduced) {
  onView($('#grain'), () => Grainient($('#grain'), {
    colors: ['#07060a', '#2b0f4d', '#8b5cf6', '#ff5bd8', '#d4ff3a'], angle: 35, flow: 1, silk: 0.45, grainAmount: 0.1, speed: 1.2,
  }), { threshold: 0 });
} else $('#grain').classList.add('fx-fallback');
DecryptedText($('.decrypt'), { speed: 38 });
HoldButton($('#hold'), {
  holdTime: 1600,
  onDone: () => {
    const wipe = $('#wipe');
    wipe.classList.add('go');
    setTimeout(() => { location.href = '/login?from=launch'; }, reduced ? 0 : 650);
  },
});

/* ---------------- footer */
TextPressure($('#pressure'), { minWeight: 420, minWidth: 96 });
