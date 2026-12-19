// Built-in real Kiln extensions that use the public Extension Host API.

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const TODO_RE = /\b(TODO|FIXME|HACK|NOTE)\b[:\s-]*(.*)/i;

function scanTodos(editor) {
  const hits = [];
  for (const path of editor.listFiles()) {
    const text = editor.getText(path) || '';
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = TODO_RE.exec(lines[i]);
      if (m) hits.push({ path, line: i + 1, tag: m[1].toUpperCase(), text: (m[2] || lines[i]).trim().slice(0, 120) });
    }
  }
  return hits;
}

export const BUILTIN_EXTENSIONS = [
  {
    id: 'kiln.todo-tree',
    name: 'TODO & FIXME Tree',
    version: '1.2.0',
    publisher: 'Kiln Studio',
    category: 'Productivity',
    icon: 'list-checks',
    description: 'Scans every project file for TODO, FIXME, HACK, and NOTE comments with 1-click jump to line.',
    activate(api) {
      const sb = api.registerStatusItem({ id: 'count', text: 'TODOs: 0', title: 'Open TODO Tree' });
      const refreshCount = () => {
        const n = scanTodos(api.editor).length;
        sb?.update({ text: `TODOs: ${n}` });
      };
      api.registerPanel({
        id: 'tree',
        title: 'TODO TREE',
        icon: 'list-checks',
        render(el) {
          const hits = scanTodos(api.editor);
          sb?.update({ text: `TODOs: ${hits.length}` });
          if (!hits.length) {
            el.innerHTML = `<div class="ext-empty">No TODO, FIXME, HACK, or NOTE comments found in this project.</div>`;
            return;
          }
          el.innerHTML = `<div class="ext-list">${hits.map((h) => `
            <button class="ext-row" data-jump-path="${esc(h.path)}" data-jump-line="${h.line}">
              <span class="ext-tag tag-${h.tag.toLowerCase()}">${esc(h.tag)}</span>
              <span class="ext-row-main">
                <span class="ext-row-title">${esc(h.text || '(empty)')}</span>
                <span class="ext-row-sub">${esc(h.path)}:${h.line}</span>
              </span>
            </button>`).join('')}</div>`;
          el.querySelectorAll('[data-jump-path]').forEach((b) => {
            b.addEventListener('click', () => api.editor.openFile(b.dataset.jumpPath, Number(b.dataset.jumpLine)));
          });
        },
      });
      api.registerCommand({
        id: 'scan',
        label: 'TODO Tree: Rescan project comments',
        run() {
          const n = scanTodos(api.editor).length;
          sb?.update({ text: `TODOs: ${n}` });
          api.toast(`Found ${n} TODO/FIXME comment${n === 1 ? '' : 's'}`);
        },
      });
      api.onChange(refreshCount);
      refreshCount();
    },
  },
  {
    id: 'kiln.code-stats',
    name: 'Code Metrics & Word Count',
    version: '1.0.4',
    publisher: 'Kiln Studio',
    category: 'Analytics',
    icon: 'bar-chart-2',
    description: 'Live line, word, and character counts in the status bar plus a project-wide LOC breakdown.',
    activate(api) {
      const sb = api.registerStatusItem({ id: 'metrics', text: '0 ln · 0 w', title: 'Active file metrics' });
      const update = () => {
        const p = api.editor.getActivePath();
        const t = p ? (api.editor.getText(p) || '') : '';
        const lines = t ? t.split('\n').length : 0;
        const words = t.trim() ? t.trim().split(/\s+/).length : 0;
        sb?.update({ text: p ? `${lines} ln · ${words} w` : 'No file' });
      };
      api.registerPanel({
        id: 'stats',
        title: 'CODE METRICS',
        icon: 'bar-chart-2',
        render(el) {
          const files = api.editor.listFiles();
          let totalLines = 0, totalChars = 0;
          const rows = files.map((f) => {
            const t = api.editor.getText(f) || '';
            const ln = t ? t.split('\n').length : 0;
            totalLines += ln;
            totalChars += t.length;
            return { f, ln, chars: t.length };
          }).sort((a, b) => b.ln - a.ln);
          el.innerHTML = `
            <div class="ext-summary">
              <div><strong>${files.length}</strong><span>Files</span></div>
              <div><strong>${totalLines}</strong><span>Lines</span></div>
              <div><strong>${(totalChars / 1024).toFixed(1)} KB</strong><span>Size</span></div>
            </div>
            <div class="ext-list">${rows.map((r) => `
              <button class="ext-row" data-open="${esc(r.f)}">
                <span class="ext-row-main"><span class="ext-row-title">${esc(r.f)}</span></span>
                <span class="ext-badge">${r.ln} ln</span>
              </button>`).join('') || '<div class="ext-empty">No files yet.</div>'}</div>`;
          el.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => api.editor.openFile(b.dataset.open)));
        },
      });
      api.onChange(update);
      update();
    },
  },
  {
    id: 'kiln.json-formatter',
    name: 'Formatter & Line Tools',
    version: '1.1.0',
    publisher: 'Kiln Studio',
    category: 'Formatting',
    icon: 'wand-sparkles',
    description: 'Adds Format JSON, Sort Lines A→Z, and Trim Trailing Whitespace commands right in Monaco.',
    activate(api) {
      const formatJson = () => {
        const p = api.editor.getActivePath();
        if (!p) return api.toast('Open a file first', 'info');
        const txt = api.editor.getText(p) || '';
        try {
          api.editor.setText(p, JSON.stringify(JSON.parse(txt), null, 2) + '\n');
          api.toast(`Formatted ${p}`);
        } catch (e) {
          api.toast(`Invalid JSON: ${e.message}`, 'triangle-alert');
        }
      };
      const trimWs = () => {
        const p = api.editor.getActivePath();
        if (!p) return api.toast('Open a file first', 'info');
        const txt = api.editor.getText(p) || '';
        const cleaned = txt.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
        api.editor.setText(p, cleaned);
        api.toast(`Trimmed trailing whitespace in ${p}`);
      };
      const sortLines = () => {
        const p = api.editor.getActivePath();
        if (!p) return api.toast('Open a file first', 'info');
        const txt = api.editor.getText(p) || '';
        api.editor.setText(p, txt.split('\n').sort((a, b) => a.localeCompare(b)).join('\n'));
        api.toast(`Sorted lines in ${p}`);
      };
      api.registerCommand({ id: 'format-json', label: 'Formatter: Format JSON', run: formatJson });
      api.registerCommand({ id: 'trim-ws', label: 'Formatter: Trim Trailing Whitespace', run: trimWs });
      api.registerCommand({ id: 'sort-lines', label: 'Formatter: Sort Lines A→Z', run: sortLines });
      api.registerStatusItem({ id: 'fmt', text: 'Format', title: 'Trim whitespace (or format JSON)', onClick: () => {
        const p = api.editor.getActivePath() || '';
        if (p.endsWith('.json')) formatJson(); else trimWs();
      }});
    },
  },
  {
    id: 'kiln.snippets',
    name: 'Game & 3D Snippets',
    version: '1.0.2',
    publisher: 'Kiln Studio',
    category: 'Snippets',
    icon: 'code-2',
    description: '1-click Three.js scene, GLSL fragment shader, and Python game-loop starter snippets.',
    activate(api) {
      const SNIPPETS = [
        { name: 'Three.js Orbit Scene', file: 'scene.js', code: `import * as THREE from 'three';\n\nconst scene = new THREE.Scene();\nconst camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100);\ncamera.position.set(0, 2, 5);\nconst mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: 0xe86a2a, flatShading: true }));\nscene.add(mesh);\n` },
        { name: 'GLSL Ember Shader', file: 'ember.glsl', code: `precision highp float;\nuniform float u_time;\nvarying vec2 v_uv;\nvoid main() {\n  float glow = 0.5 + 0.5 * sin(u_time * 2.0 + v_uv.y * 6.28);\n  gl_FragColor = vec4(0.91 * glow, 0.42 * glow, 0.16 * glow, 1.0);\n}\n` },
        { name: 'Python Fixed-Timestep Loop', file: 'game_loop.py', code: `import time\n\nDT = 1.0 / 60.0\nacc = 0.0\nlast = time.perf_counter()\nwhile True:\n    now = time.perf_counter()\n    acc += now - last\n    last = now\n    while acc >= DT:\n        acc -= DT\n` },
      ];
      api.registerPanel({
        id: 'snippets',
        title: '3D SNIPPETS',
        icon: 'code-2',
        render(el) {
          el.innerHTML = `<div class="ext-list">${SNIPPETS.map((s, i) => `
            <div class="ext-card">
              <div class="ext-card-title">${esc(s.name)}</div>
              <div class="ext-card-desc">${esc(s.file)}</div>
              <div class="ext-card-acts">
                <button class="btn ghost sm" data-ins="${i}">Insert / Create</button>
              </div>
            </div>`).join('')}</div>`;
          el.querySelectorAll('[data-ins]').forEach((b) => {
            b.addEventListener('click', () => {
              const s = SNIPPETS[Number(b.dataset.ins)];
              const active = api.editor.getActivePath();
              if (active) {
                const cur = api.editor.getText(active) || '';
                api.editor.setText(active, (cur ? cur + '\n' : '') + s.code);
                api.toast(`Inserted ${s.name} into ${active}`);
              } else {
                api.editor.createFile(s.file, s.code);
                api.editor.openFile(s.file);
                api.toast(`Created ${s.file}`);
              }
            });
          });
        },
      });
    },
  },
  {
    id: 'kiln.themes-pack',
    name: 'Studio Themes Pack',
    version: '1.0.0',
    publisher: 'Kiln Studio',
    category: 'Themes',
    icon: 'palette',
    description: 'Switch live between Foundry Obsidian, Midnight Blueprint, and Emerald Terminal.',
    activate(api) {
      const THEMES = [
        { id: 'obsidian', name: 'Foundry Obsidian (Default)', vars: { '--bg-0': null, '--bg-1': null, '--bg-2': null, '--accent': null } },
        { id: 'blueprint', name: 'Midnight Blueprint', vars: { '--bg-0': '#090D16', '--bg-1': '#0F1624', '--bg-2': '#172136', '--accent': '#38BDF8' } },
        { id: 'emerald', name: 'Emerald Terminal', vars: { '--bg-0': '#070E0B', '--bg-1': '#0D1712', '--bg-2': '#14241C', '--accent': '#34D399' } },
      ];
      for (const t of THEMES) {
        api.registerTheme(t);
        api.registerCommand({
          id: `theme-${t.id}`,
          label: `Theme: ${t.name}`,
          run() { api.applyTheme(t.vars); api.toast(`Applied ${t.name}`); },
        });
      }
      return () => api.applyTheme(THEMES[0].vars);
    },
  },
];
