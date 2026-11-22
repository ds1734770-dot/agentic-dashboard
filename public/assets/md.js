// A small, safe Markdown renderer for agent answers. It builds DOM nodes with
// textContent only (never innerHTML), because agent output is untrusted text.
// Supports: paragraphs, #-headings, lists, fenced code, `code`, **bold**, *italic*, http(s) links.
(function () {
  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    return node;
  };

  function inline(text, parent) {
    const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*|(?<![\w])_[^_\n]+_(?![\w]))|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(text.slice(last, m.index));
      if (m[1]) parent.append(el('code', m[1].slice(1, -1)));
      else if (m[2]) parent.append(el('strong', m[2].slice(2, -2)));
      else if (m[3]) parent.append(el('em', m[3].slice(1, -1)));
      else {
        const a = el('a', m[4].slice(1, m[4].indexOf(']')));
        a.href = m[5];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        parent.append(a);
      }
      last = m.index + m[0].length;
    }
    if (last < text.length) parent.append(text.slice(last));
  }

  window.renderMarkdown = function renderMarkdown(source) {
    const root = el('div');
    root.className = 'md';
    const lines = String(source).replace(/\r\n/g, '\n').split('\n');
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (/^```/.test(line)) { // fenced code block
        const code = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
        i++;
        const pre = el('pre');
        pre.append(el('code', code.join('\n')));
        root.append(pre);
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        const h = el(heading[1].length <= 2 ? 'h3' : 'h4');
        inline(heading[2], h);
        root.append(h);
        i++;
        continue;
      }

      const item = line.match(/^\s*([-*]|\d+[.)])\s+(.*)$/);
      if (item) { // list: consecutive items of the same kind
        const ordered = /\d/.test(item[1]);
        const list = el(ordered ? 'ol' : 'ul');
        while (i < lines.length) {
          const m = lines[i].match(/^\s*([-*]|\d+[.)])\s+(.*)$/);
          if (!m || /\d/.test(m[1]) !== ordered) break;
          const li = el('li');
          inline(m[2], li);
          list.append(li);
          i++;
        }
        root.append(list);
        continue;
      }

      if (!line.trim()) { i++; continue; }

      const para = [];
      while (i < lines.length && lines[i].trim() && !/^```|^#{1,6}\s|^\s*([-*]|\d+[.)])\s/.test(lines[i])) para.push(lines[i++]);
      const p = el('p');
      inline(para.join(' '), p);
      root.append(p);
    }
    return root;
  };
})();
