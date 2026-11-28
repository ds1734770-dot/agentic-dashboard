// One small coloured tile per coding agent / editor / open-model provider, drawn as inline SVG (24x24 glyph on a
// rounded tile). These are simplified marks in each product's brand colour, not the official artwork.
// Usage: DeltaAgentIcons.el('claude-code', 28) -> <span class="ag-ico"> with an <svg>. Unknown ids get a monogram.
// All markup below is static and written here; nothing from the network or the server is ever parsed as HTML.
(() => {
  const W = '#fff';
  const K = '#111';
  // glyph(): the inner SVG markup (viewBox 0 0 24 24). bg: tile background (colour or gradient stops).
  const D = {
    'claude-code': { bg: '#d97757', g: `<g stroke="${W}" stroke-width="2.2" stroke-linecap="round"><path d="M12 3.6v16.8M3.6 12h16.8M6.1 6.1l11.8 11.8M17.9 6.1 6.1 17.9"/></g>` },
    codex: { bg: '#10a37f', g: `<g fill="none" stroke="${W}" stroke-width="1.7"><rect x="9.4" y="3.4" width="5.2" height="17.2" rx="2.6"/><rect x="9.4" y="3.4" width="5.2" height="17.2" rx="2.6" transform="rotate(60 12 12)"/><rect x="9.4" y="3.4" width="5.2" height="17.2" rx="2.6" transform="rotate(120 12 12)"/></g>` },
    antigravity: { bg: ['#4285f4', '#a142f4'], g: `<path d="M12 3.6 19.4 20 12 15.8 4.6 20Z" fill="none" stroke="${W}" stroke-width="1.9" stroke-linejoin="round"/><path d="M12 15.8V10" stroke="${W}" stroke-width="1.7" stroke-linecap="round" opacity=".7"/>` },
    'gemini-cli': { bg: ['#4285f4', '#9b72cb'], g: `<path d="M12 3C12.7 8 16 11.3 21 12c-5 .7-8.3 4-9 9-.7-5-4-8.3-9-9 5-.7 8.3-4 9-9Z" fill="${W}"/>` },
    'cursor-agent': { bg: '#1c1c1f', g: `<path d="M12 3.2 19.6 7.6v8.8L12 20.8 4.4 16.4V7.6Z" fill="none" stroke="${W}" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 12 19.6 7.6M12 12v8.8M12 12 4.4 7.6" stroke="${W}" stroke-width="1.3" opacity=".55"/>` },
    opencode: { bg: '#0d0d0f', g: `<rect x="5.5" y="3.5" width="13" height="17" rx="1.5" fill="none" stroke="${W}" stroke-width="2.2"/><rect x="9.5" y="9" width="5" height="6" fill="#7c7c85"/>` },
    'qwen-code': { bg: '#615ced', g: `<circle cx="11.3" cy="11.3" r="5.8" fill="none" stroke="${W}" stroke-width="2.1"/><path d="m14.6 14.6 4 4" stroke="${W}" stroke-width="2.3" stroke-linecap="round"/>` },
    'kimi-cli': { bg: '#1783ff', g: `<path d="M7 5.5v13M7 12l6.2-6.5M8.8 10.4 14 18.5" fill="none" stroke="${W}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="17.7" cy="6.6" r="1.7" fill="${W}"/>` },
    'copilot-cli': { bg: '#6e40c9', g: `<path d="M12 5.2c-3.6 0-6 1.9-6.6 5.1-.6.4-1 1.1-1 1.9v1.4c0 1.9 3.5 4.4 7.6 4.4s7.6-2.5 7.6-4.4v-1.4c0-.8-.4-1.5-1-1.9C18 7.1 15.6 5.2 12 5.2Z" fill="none" stroke="${W}" stroke-width="1.6" stroke-linejoin="round"/><circle cx="9" cy="12.6" r="1.3" fill="${W}"/><circle cx="15" cy="12.6" r="1.3" fill="${W}"/>` },
    amp: { bg: '#f34e3f', g: `<path d="M13.4 3.4 6.2 13.2h5l-.9 7.4 7.5-10h-5.1Z" fill="${W}"/>` },
    droid: { bg: '#ee6018', g: `<path d="M7 4.8h5a7.2 7.2 0 0 1 0 14.4H7Z" fill="none" stroke="${W}" stroke-width="2.3" stroke-linejoin="round"/><circle cx="12.4" cy="12" r="1.7" fill="${W}"/>` },
    goose: { bg: '#2a2a2f', g: `<path d="M9 20.5c0-4.2 3.2-4.6 3.2-8.2V8.4A2.7 2.7 0 0 1 17 7" fill="none" stroke="${W}" stroke-width="2.2" stroke-linecap="round"/><path d="m17 7 3.2 1.1L17 9.2" fill="#f5a524"/><circle cx="15.2" cy="6.4" r=".75" fill="${W}"/>` },
    aider: { bg: '#16a34a', g: `<path d="m7 7 5 5-5 5" fill="none" stroke="${W}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.5 17.4h4" stroke="${W}" stroke-width="2.3" stroke-linecap="round"/>` },
    crush: { bg: '#ff5fa2', g: `<path d="M12 3.6 19.8 9 12 20.4 4.2 9Z" fill="none" stroke="${W}" stroke-width="1.8" stroke-linejoin="round"/><path d="M4.2 9h15.6M9 9l3 11.4L15 9M9 9l3-5.4L15 9" stroke="${W}" stroke-width="1.2" opacity=".6" fill="none"/>` },
    cline: { bg: '#27272a', g: `<rect x="5.2" y="8.6" width="13.6" height="10" rx="3.2" fill="none" stroke="${W}" stroke-width="1.8"/><path d="M12 8.6V5.4" stroke="${W}" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="4.6" r="1.2" fill="${W}"/><circle cx="9.4" cy="13.6" r="1.3" fill="${W}"/><circle cx="14.6" cy="13.6" r="1.3" fill="${W}"/>` },

    // Editors
    'cursor-ide': { bg: '#1c1c1f', g: `<path d="M12 3.2 19.6 7.6v8.8L12 20.8 4.4 16.4V7.6Z" fill="${W}"/><path d="M12 12 19.6 7.6M12 12v8.8" stroke="#1c1c1f" stroke-width="1.3"/>` },
    windsurf: { bg: '#0b9d8e', g: `<path d="M3.5 17.5c3 0 4-3 6-3s3 3 5 3 3-3 6-3" fill="none" stroke="${W}" stroke-width="2" stroke-linecap="round"/><path d="M4 11.5c3 0 4-3 6-3s3 3 5 3 3-3 5.5-3" fill="none" stroke="${W}" stroke-width="2" stroke-linecap="round" opacity=".6"/>` },
    'vscode-copilot': { bg: '#2489ca', g: `<path d="M16.6 3.6 8.2 11.2 4.6 8.4 3.4 9.2v5.6l1.2.8 3.6-2.8 8.4 7.6 3.8-1.8V5.4Zm0 4.6v7.6l-5.2-3.8Z" fill="${W}"/>` },
    zed: { bg: '#0b1220', g: `<path d="M6 6.4h12L6.2 17.6H18" fill="none" stroke="#3b82f6" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>` },

    // Open models and local servers
    glm: { bg: '#3859ff', g: `<path d="M6.5 6.6h11L6.5 17.4h11" fill="none" stroke="${W}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>` },
    'kimi-k2': { bg: '#1783ff', g: `<path d="M7 5.5v13M7 12l6.2-6.5M8.8 10.4 14 18.5" fill="none" stroke="${W}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="17.7" cy="6.6" r="1.7" fill="${W}"/>` },
    deepseek: { bg: '#4d6bfe', g: `<path d="M4 12.6c0-3.4 3-6.2 7-6.2 2.3 0 4 .8 5.4 2.2l3.1-1-1 3.1c.3 3.6-2.6 6.9-6.9 6.9-3.6 0-6.6-2.3-7.6-5Z" fill="${W}"/><circle cx="9.2" cy="11" r="1.1" fill="#4d6bfe"/>` },
    openrouter: { bg: '#6467f2', g: `<g fill="none" stroke="${W}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h4.5c2.5 0 3-5 6-5h3.5M4 12h4.5c2.5 0 3 5 6 5h3.5"/><path d="m16 4.5 3 2.5-3 2.5M16 14.5l3 2.5-3 2.5"/></g>` },
    ollama: { bg: '#f4f4f5', g: `<path d="M8 4.2c-1.5 0-2.3 1.7-2.3 4v2.6c-1 .9-1.5 2.1-1.5 3.4 0 3.1 3.4 5.6 7.8 5.6s7.8-2.5 7.8-5.6c0-1.3-.5-2.5-1.5-3.4V8.2c0-2.3-.8-4-2.3-4-1.3 0-2.4 1.6-2.7 3.3-.5-.1-1-.1-1.5 0-.3-1.7-1.4-3.3-2.700-3.300Z" fill="${K}"/><circle cx="9.6" cy="12.2" r=".9" fill="#f4f4f5"/><circle cx="14.4" cy="12.2" r=".9" fill="#f4f4f5"/><ellipse cx="12" cy="15.2" rx="1.6" ry="1.1" fill="#f4f4f5"/>` },
    'lm-studio': { bg: ['#7c5cff', '#4f46e5'], g: `<g fill="${W}"><rect x="5" y="5.2" width="9" height="3" rx="1.5"/><rect x="9" y="10.5" width="10" height="3" rx="1.5"/><rect x="5" y="15.8" width="9" height="3" rx="1.5"/></g>` },
  };
  // Terminal kind ids (server/terminals.js) -> catalog ids.
  const ALIAS = { claude: 'claude-code', gemini: 'gemini-cli', cursor: 'cursor-agent', qwen: 'qwen-code', kimi: 'kimi-cli', copilot: 'copilot-cli' };
  // Mark colour for the terminal views, where the tile is dark and only the glyph is tinted.
  const monogram = (label) => (String(label || '?').trim()[0] || '?').toUpperCase();

  let n = 0;
  function svg(id, label) {
    const key = ALIAS[id] || id;
    const d = D[key];
    const uid = `agi${++n}`;
    let bg, glyph;
    if (d) {
      glyph = d.g;
      bg = Array.isArray(d.bg)
        ? `<defs><linearGradient id="${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${d.bg[0]}"/><stop offset="1" stop-color="${d.bg[1]}"/></linearGradient></defs><rect width="24" height="24" rx="6" fill="url(#${uid})"/>`
        : `<rect width="24" height="24" rx="6" fill="${d.bg}"/>`;
    } else {
      bg = '<rect width="24" height="24" rx="6" fill="#2b2b31"/>';
      glyph = `<text x="12" y="16.6" text-anchor="middle" font-family="system-ui,sans-serif" font-size="12.5" font-weight="700" fill="#e8e8ea">${monogram(label).replace(/[<&]/g, '')}</text>`;
    }
    return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${bg}<g transform="translate(3.6 3.6) scale(.7)">${glyph}</g></svg>`;
  }

  // The returned element's markup is built only from this file's static strings (label is reduced to one letter).
  function el(id, size = 28, label = '') {
    const s = document.createElement('span');
    s.className = 'ag-ico';
    s.style.width = s.style.height = `${size}px`;
    s.innerHTML = svg(id, label);
    return s;
  }
  window.DeltaAgentIcons = { el, svg, has: (id) => Boolean(D[ALIAS[id] || id]), ids: Object.keys(D) };
})();
