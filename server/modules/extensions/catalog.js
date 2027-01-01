// Built-in first-party Kiln extensions.
// Each extension declares explicit capabilities and ships self-contained code
// that runs inside the sandboxed Kiln Extension Host (no DOM/cookie/key access).

export const ALLOWED_PERMISSIONS = new Set([
  'files:read',
  'files:write',
  'editor:decorate',
  'ui:panel',
  'status:item',
  'commands',
  'ui:theme',
]);

export const EXTENSION_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; img-src data:;";

export const BUILTIN_EXTENSIONS = [
  {
    id: 'kiln.ai',
    name: 'Kiln AI',
    version: '1.0.0',
    author: 'Kiln',
    icon: 'sparkles',
    category: 'AI',
    description: 'Interactive AI coding agent and unattended Background AI Runs with live Monaco streaming.',
    permissions: ['files:read', 'files:write', 'editor:decorate', 'ui:panel', 'status:item'],
    contributes: { sidebar: { title: 'Kiln AI', shortcut: 'Mod+Shift+A' } },
    defaultInstalled: true,
    defaultEnabled: true,
    builtin: true,
    native: true,
    code: '',
  },
  {
    id: 'kiln.todo-tree',
    name: 'TODO Tree',
    version: '1.0.0',
    author: 'Kiln',
    icon: 'list-checks',
    category: 'Productivity',
    description: 'Scans every project file for TODO, FIXME, HACK, and NOTE comments with one-click jump to line.',
    permissions: ['files:read', 'ui:panel', 'status:item'],
    contributes: { sidebar: { title: 'TODO Tree' }, statusBar: true },
    defaultInstalled: false,
    defaultEnabled: false,
    builtin: true,
    native: false,
    code: `
kiln.onActivate(async () => {
  async function scan() {
    const files = await kiln.files.list();
    const hits = [];
    const rx = /\\b(TODO|FIXME|HACK|NOTE)\\b[:\\s-]*(.*)$/i;
    for (const path of files) {
      const text = await kiln.files.read(path);
      if (typeof text !== 'string') continue;
      const lines = text.split('\\n');
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(rx);
        if (m) hits.push({ path, line: i + 1, tag: m[1].toUpperCase(), text: (m[2] || '').trim() || lines[i].trim() });
      }
    }
    kiln.statusBar.set(hits.length ? hits.length + ' TODOs' : '0 TODOs');
    if (!hits.length) {
      kiln.ui.render('<div class="ext-empty">No TODO / FIXME / NOTE comments found in this project.</div>');
      return;
    }
    const rows = hits.map((h) =>
      '<button class="ext-row" data-open="' + kiln.esc(h.path) + '" data-line="' + h.line + '">' +
        '<span class="ext-tag ext-tag-' + h.tag.toLowerCase() + '">' + h.tag + '</span>' +
        '<span class="ext-main">' + kiln.esc(h.text) + '</span>' +
        '<span class="ext-meta">' + kiln.esc(h.path) + ':' + h.line + '</span>' +
      '</button>'
    ).join('');
    kiln.ui.render('<div class="ext-list">' + rows + '</div>');
  }
  kiln.on('files:changed', scan);
  await scan();
});
`.trim(),
  },
  {
    id: 'kiln.code-stats',
    name: 'Code Stats',
    version: '1.0.0',
    author: 'Kiln',
    icon: 'bar-chart-2',
    category: 'Analytics',
    description: 'Live line counts, word totals, and language breakdown across your workspace.',
    permissions: ['files:read', 'ui:panel', 'status:item'],
    contributes: { sidebar: { title: 'Code Stats' }, statusBar: true },
    defaultInstalled: false,
    defaultEnabled: false,
    builtin: true,
    native: false,
    code: `
kiln.onActivate(async () => {
  async function refresh() {
    const files = await kiln.files.list();
    let totalLines = 0, totalWords = 0, totalChars = 0;
    const byExt = {};
    for (const path of files) {
      const text = await kiln.files.read(path);
      if (typeof text !== 'string') continue;
      const lines = text ? text.split('\\n').length : 0;
      const words = text.trim() ? text.trim().split(/\\s+/).length : 0;
      totalLines += lines; totalWords += words; totalChars += text.length;
      const ext = path.includes('.') ? path.split('.').pop().toLowerCase() : 'other';
      byExt[ext] = (byExt[ext] || 0) + lines;
    }
    kiln.statusBar.set(totalLines + ' LoC');
    const breakdown = Object.entries(byExt)
      .sort((a, b) => b[1] - a[1])
      .map(([ext, n]) => '<div class="ext-kv"><span>.' + kiln.esc(ext) + '</span><span>' + n + ' lines</span></div>')
      .join('');
    kiln.ui.render(
      '<div class="ext-section">' +
        '<div class="ext-kv"><span>Files</span><span>' + files.length + '</span></div>' +
        '<div class="ext-kv"><span>Lines</span><span>' + totalLines + '</span></div>' +
        '<div class="ext-kv"><span>Words</span><span>' + totalWords + '</span></div>' +
        '<div class="ext-kv"><span>Chars</span><span>' + totalChars + '</span></div>' +
      '</div>' +
      '<div class="ext-section"><div class="ext-head">By extension</div>' + (breakdown || '<div class="ext-empty">No files</div>') + '</div>'
    );
  }
  kiln.on('files:changed', refresh);
  await refresh();
});
`.trim(),
  },
  {
    id: 'kiln.markdown-preview',
    name: 'Markdown Preview',
    version: '1.0.0',
    author: 'Kiln',
    icon: 'eye',
    category: 'Preview',
    description: 'Live rendered Markdown preview for the active .md file right inside the sidebar.',
    permissions: ['files:read', 'ui:panel'],
    contributes: { sidebar: { title: 'Markdown' } },
    defaultInstalled: false,
    defaultEnabled: false,
    builtin: true,
    native: false,
    code: `
kiln.onActivate(async () => {
  async function renderActive() {
    const active = await kiln.editor.getActiveFile();
    if (!active || !active.path || !active.path.toLowerCase().endsWith('.md')) {
      kiln.ui.render('<div class="ext-empty">Open a .md file to preview it here.</div>');
      return;
    }
    const md = String(active.content || '');
    const html = kiln.esc(md)
      .replace(/^### (.+)$/gm, '<h3>$1</h3>')
      .replace(/^## (.+)$/gm, '<h2>$1</h2>')
      .replace(/^# (.+)$/gm, '<h1>$1</h1>')
      .replace(/\\*\\*(.+?)\\*\\*/g, '<strong>$1</strong>')
      .replace(/\`([^\`]+)\`/g, '<code>$1</code>')
      .replace(/^- (.+)$/gm, '<li>$1</li>')
      .replace(/\\n/g, '<br/>');
    kiln.ui.render('<div class="ext-md">' + html + '</div>');
  }
  kiln.on('editor:changed', renderActive);
  kiln.on('files:changed', renderActive);
  await renderActive();
});
`.trim(),
  },
  {
    id: 'kiln.json-tools',
    name: 'JSON Formatter',
    version: '1.0.0',
    author: 'Kiln',
    icon: 'braces',
    category: 'Formatters',
    description: 'Validate, pretty-print (2 spaces), or minify the active JSON file with Version History snapshots.',
    permissions: ['files:read', 'files:write', 'ui:panel', 'commands'],
    contributes: { sidebar: { title: 'JSON Tools' }, commands: [{ id: 'format', title: 'Format JSON' }, { id: 'minify', title: 'Minify JSON' }] },
    defaultInstalled: false,
    defaultEnabled: false,
    builtin: true,
    native: false,
    code: `
kiln.onActivate(async () => {
  async function draw(msg) {
    const active = await kiln.editor.getActiveFile();
    const isJson = active?.path?.toLowerCase().endsWith('.json');
    let status = isJson ? 'Valid JSON' : 'Open a .json file';
    if (isJson) {
      try { JSON.parse(active.content || ''); } catch (e) { status = 'Invalid: ' + e.message; }
    }
    kiln.ui.render(
      '<div class="ext-section">' +
        '<div class="ext-meta">' + kiln.esc(active?.path || 'No active file') + '</div>' +
        '<div class="ext-status">' + kiln.esc(msg || status) + '</div>' +
        '<div class="ext-actions">' +
          '<button class="ext-btn" data-cmd="format">Pretty Print</button>' +
          '<button class="ext-btn" data-cmd="minify">Minify</button>' +
        '</div>' +
      '</div>'
    );
  }
  kiln.onCommand('format', async () => {
    const active = await kiln.editor.getActiveFile();
    if (!active?.path) return;
    const pretty = JSON.stringify(JSON.parse(active.content), null, 2) + '\\n';
    await kiln.files.write(active.path, pretty);
    await draw('Formatted ' + active.path);
  });
  kiln.onCommand('minify', async () => {
    const active = await kiln.editor.getActiveFile();
    if (!active?.path) return;
    const mini = JSON.stringify(JSON.parse(active.content));
    await kiln.files.write(active.path, mini);
    await draw('Minified ' + active.path);
  });
  kiln.on('editor:changed', () => draw());
  await draw();
});
`.trim(),
  },
  {
    id: 'kiln.themes-pack',
    name: 'Themes Pack',
    version: '1.0.0',
    author: 'Kiln',
    icon: 'palette',
    category: 'Themes',
    description: 'Three colour themes for the editor: Default, Midnight Blueprint and Emerald Terminal. A theme lasts until the page is reloaded.',
    permissions: ['ui:theme', 'ui:panel'],
    contributes: { sidebar: { title: 'Themes' } },
    defaultInstalled: false,
    defaultEnabled: false,
    builtin: true,
    native: false,
    code: `
kiln.onActivate(() => {
  const THEMES = [
    { id: 'default', name: 'Kiln Dark Modern', vars: {} },
    { id: 'blueprint', name: 'Midnight Blueprint', vars: { '--bg-app': '#0B1220', '--bg-panel': '#0F1828', '--bg-elev': '#172238', '--bg-sel': '#1E2D4A', '--bg-input': '#172238', '--bg-widget': '#0F1828', '--accent': '#38BDF8', '--accent-h': '#0EA5E9', '--focus': '#38BDF8', '--list-active': '#1E3A5F', '--statusbar-bg': '#0F1828' } },
    { id: 'emerald', name: 'Emerald Terminal', vars: { '--bg-app': '#0A120E', '--bg-panel': '#0D1712', '--bg-elev': '#14241C', '--bg-sel': '#1B3327', '--bg-input': '#14241C', '--bg-widget': '#0D1712', '--accent': '#34D399', '--accent-h': '#10B981', '--focus': '#34D399', '--list-active': '#173A2A', '--statusbar-bg': '#0D1712' } },
  ];
  kiln.onCommand('apply', (id) => {
    const t = THEMES.find((x) => x.id === id);
    if (t) kiln.theme.apply(t.vars);
  });
  const rows = THEMES.map((t) =>
    '<button class="ext-row" data-cmd="apply" data-arg="' + t.id + '"><span class="ext-main">' + kiln.esc(t.name) + '</span><span class="ext-meta">Apply</span></button>'
  ).join('');
  kiln.ui.render('<div class="ext-list">' + rows + '</div>');
});
`.trim(),
  },
  {
    id: 'kiln.snippets',
    name: 'Snippet Vault',
    version: '1.0.0',
    author: 'Kiln',
    icon: 'code',
    category: 'Productivity',
    description: 'One-click starter snippets (Express route, React component, Fetch helper, Node test).',
    permissions: ['files:write', 'ui:panel', 'commands'],
    contributes: { sidebar: { title: 'Snippets' } },
    defaultInstalled: false,
    defaultEnabled: false,
    builtin: true,
    native: false,
    code: `
kiln.onActivate(async () => {
  const SNIPPETS = {
    'fetch-json': 'async function fetchJson(url, opts) {\\n  const r = await fetch(url, opts);\\n  if (!r.ok) throw new Error("HTTP " + r.status);\\n  return r.json();\\n}\\n',
    'node-test': 'import { test } from "node:test";\\nimport assert from "node:assert/strict";\\n\\ntest("works", () => {\\n  assert.equal(1 + 1, 2);\\n});\\n',
    'try-catch': 'try {\\n  // ...\\n} catch (err) {\\n  console.error(err);\\n}\\n',
  };
  kiln.onCommand('insert', async (id) => {
    if (SNIPPETS[id]) await kiln.editor.insert(SNIPPETS[id]);
  });
  const rows = Object.keys(SNIPPETS).map((k) =>
    '<button class="ext-row" data-cmd="insert" data-arg="' + k + '"><span class="ext-main">' + k + '</span><span class="ext-meta">Insert</span></button>'
  ).join('');
  kiln.ui.render('<div class="ext-list">' + rows + '</div>');
});
`.trim(),
  },
];

export const BUILTIN_BY_ID = new Map(BUILTIN_EXTENSIONS.map((e) => [e.id, e]));
