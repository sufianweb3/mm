// Minimal, safe Markdown renderer for the static testnet stress report.
// Supports headings, paragraphs, lists, tables, fenced code and inline code/bold/links.
// Everything is escaped; only safe link schemes (https, http, #, /) become anchors.

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function safeHref(raw) {
  const url = String(raw || '').trim();
  if (/^https?:\/\//i.test(url)) return { href: url, external: true };
  if (/^\/(?!\/)/.test(url) || /^#/.test(url)) return { href: url, external: false };
  return null;
}

function inline(text) {
  const src = String(text ?? '');
  let out = '';
  let buf = '';
  let i = 0;
  const flush = () => { if (buf) { out += esc(buf); buf = ''; } };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out += `<code>${esc(src.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(src.slice(i));
      if (m) {
        const link = safeHref(m[2]);
        if (link) {
          flush();
          const attrs = link.external ? ' target="_blank" rel="noopener"' : '';
          out += `<a href="${esc(link.href)}"${attrs}>${inline(m[1])}</a>`;
          i += m[0].length;
          continue;
        }
      }
    }
    if (ch === '*' && src[i + 1] === '*') {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out += `<strong>${inline(src.slice(i + 2, end))}</strong>`;
        i = end + 2;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

function slugify(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

function splitTableRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

function renderTable(lines) {
  let header = null;
  let aligns = [];
  const body = [];
  for (const line of lines) {
    const cells = splitTableRow(line);
    if (cells.every((c) => /^:?-{3,}:?$/.test(c))) {
      aligns = cells.map((c) => (c.endsWith(':') && c.startsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      continue;
    }
    if (!header) header = cells;
    else body.push(cells);
  }
  if (!header) return '';
  const cls = (idx) => (aligns[idx] ? ` class="ta-${aligns[idx]}"` : '');
  const head = `<thead><tr>${header.map((c, idx) => `<th${cls(idx)}>${inline(c)}</th>`).join('')}</tr></thead>`;
  const rows = body.map((row) => {
    const cells = header.map((_, idx) => row[idx] ?? '');
    return `<tr>${cells.map((c, idx) => `<td${cls(idx)}>${inline(c)}</td>`).join('')}</tr>`;
  }).join('');
  return `<div class="table-wrap tn-report-table-wrap"><table class="tn-report-table">${head}<tbody>${rows}</tbody></table></div>`;
}

export function renderMarkdown(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    if (/^```/.test(line)) {
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      if (i < lines.length) i++;
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const raw = heading[2].trim();
      out.push(`<h${level} id="${esc(slugify(raw))}">${inline(raw)}</h${level}>`);
      i++;
      continue;
    }

    if (line.trim().startsWith('|')) {
      const table = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) table.push(lines[i++]);
      out.push(renderTable(table));
      continue;
    }

    const listMatch = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(line);
    if (listMatch) {
      const ordered = /\d+\./.test(listMatch[2]);
      const items = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        items.push({ indent: m[1].length, text: m[3] });
        i++;
      }
      const tag = ordered ? 'ol' : 'ul';
      const html = items.map((it) => `<li${it.indent >= 2 ? ' class="tn-li-sub"' : ''}>${inline(it.text)}</li>`).join('');
      out.push(`<${tag}>${html}</${tag}>`);
      continue;
    }

    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim()
      && !/^```/.test(lines[i]) && !/^#{1,4}\s/.test(lines[i])
      && !/^\s*([-*]|\d+\.)\s+/.test(lines[i]) && !lines[i].trim().startsWith('|')) {
      para.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}
