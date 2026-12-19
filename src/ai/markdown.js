// Safe markdown for AI answers. The whole source is HTML-escaped first; then only a fixed set of tags is built
// from it, so the result can go straight into innerHTML. Edit fences become slots that the panel fills with proposals.

const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
// Control characters never reach the parser, so they can hold placeholders (\u0001 n \u0002) without being forged.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const HOLD = /\u0001(\d+)\u0002/g;

const FENCE_OPEN = /^\s*(`{3,}|~{3,})(.*)$/;
// A fence closes only with the same character, and at least as many of them as opened it (as in edits.js).
const closesFence = (line, mark) => { const m = /^\s*(`{3,}|~{3,})\s*$/.exec(line); return !!m && m[1][0] === mark[0] && m[1].length >= mark.length; };
const HEADING = /^\s*(#{1,3})\s+(.*)$/;
const QUOTE = /^\s*&gt;\s?(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,9})[.)]\s+(.*)$/;
const STARTS = [FENCE_OPEN, HEADING, QUOTE, BULLET, NUMBERED];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ENT[c]);
}

// Markdown subset: paragraphs, line breaks, bold lines for headings, bold, italic, inline code, fenced code with a
// Copy button, bullet and numbered lists, block quotes, http(s) links. Unclosed fences run to the end (streaming).
export function renderMarkdown(text) {
  const src = esc(String(text ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, ''));
  return blocks(src.split('\n'));
}

function blocks(lines) {
  let out = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) {
      i++;
    } else if ((m = FENCE_OPEN.exec(line))) {
      const body = [];
      for (i++; i < lines.length && !closesFence(lines[i], m[1]); i++) body.push(lines[i]);
      i++; // the closing fence, or past the end while the fence is still open
      out += fence(m[2].trim(), body);
    } else if ((m = HEADING.exec(line))) {
      out += `<p class="ai-h"><strong>${inline(m[2].trim())}</strong></p>`;
      i++;
    } else if (QUOTE.test(line)) {
      const inner = [];
      for (; i < lines.length && (m = QUOTE.exec(lines[i])); i++) inner.push(m[1]);
      out += `<blockquote>${blocks(inner)}</blockquote>`;
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const numbered = NUMBERED.test(line);
      const re = numbered ? NUMBERED : BULLET;
      const start = numbered ? Number(NUMBERED.exec(line)[1]) : 1;
      const items = [];
      for (; i < lines.length && (m = re.exec(lines[i])); i++) items.push(`<li>${inline((numbered ? m[2] : m[1]).trim())}</li>`);
      out += numbered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`;
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && !STARTS.some((re) => re.test(lines[i])); i++) para.push(inline(lines[i].trim()));
      out += `<p>${para.join('<br>')}</p>`;
    }
  }
  return out;
}

// `info` and `body` are already escaped.
function fence(info, body) {
  const word = info.split(/\s+/)[0];
  if (/^edit\b/.test(info)) { // same test and path rules as edits.js, so every proposal has a slot
    const v = (/(?:^|\s)path\s*=\s*(.*)$/.exec(info)?.[1] ?? '').trim();
    const q = /^(&quot;|&#39;)(.*)\1$/.exec(v);
    return `<div class="ai-edit-slot" data-path="${(q ? q[2] : v).trim()}"></div>`;
  }
  const lang = /^[\w.+#-]{1,24}$/.test(word) ? word : '';
  return `<div class="ai-code"><div class="ai-code-h"><span>${lang || 'text'}</span>`
    + `<span class="ai-code-acts"><button type="button" class="ai-copy" data-act="copy-code" aria-label="Copy code">Copy</button>`
    + `<button type="button" class="ai-copy" data-act="insert-code" aria-label="Insert code into the editor">Insert</button></span></div>`
    + `<pre><code${lang ? ` class="language-${lang}"` : ''}>${body.join('\n')}</code></pre></div>`;
}

const anchor = (url, label) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;

// Inline pass over escaped text. Code spans and links are finished first and held aside, so emphasis never
// touches code or a URL. Emphasis content may not contain '<', so generated tags never cross each other.
function inline(s) {
  const held = [];
  const hold = (html) => `\u0001${held.push(html) - 1}\u0002`;
  const restore = (t) => t.replace(HOLD, (_, n) => restore(held[n]));
  let t = s.replace(/`([^`\n]+)`/g, (_, code) => hold(`<code>${code}</code>`));
  t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s()\u0001]+)\)/gi, (_, label, url) => hold(anchor(url, label)));
  t = t.replace(/https?:\/\/[^\s\u0001]+/gi, (raw) => {
    const tail = /(?:[.,!?;:)\]]|&quot;|&#39;|&gt;|&lt;)+$/.exec(raw)?.[0] ?? '';
    const url = raw.slice(0, raw.length - tail.length);
    return /^https?:\/\/./i.test(url) ? hold(anchor(url, url)) + tail : raw;
  });
  t = t.replace(/\*\*(?!\s)([^\n]+?)(?<!\s)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*\w])\*(?!\s)([^*\n<]+?)(?<!\s)\*(?!\*)/g, '$1<em>$2</em>');
  t = t.replace(/(^|[^\w])_(?!\s)([^_\n<]+?)(?<!\s)_(?!\w)/g, '$1<em>$2</em>');
  return restore(t);
}
