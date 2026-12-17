import './style.css';
import { icon } from './icons.js';
import * as D from './data.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const U = D.users;
const ME = U[D.me];
const first = (id) => U[id].name.split(' ')[0];
const initials = (n) => n.split(' ').map((w) => w[0]).join('').slice(0, 2);
const av = (id, cls = '', pres = true) => { const u = U[id]; return `<span class="av ${cls}" style="background:${u.color}" title="${esc(u.name)}">${initials(u.name)}${pres && u.online ? '<i class="pres"></i>' : ''}</span>`; };
const now = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const canEdit = (id = D.me) => U[id].role !== 'Viewer';

// ---------- App state (in memory only) ----------
const S = {
  route: 'signin',
  openTabs: ['src/App.tsx', 'src/components/ChatPanel.tsx', 'src/hooks/useCollaborators.ts'],
  active: 'src/App.tsx',
  modified: new Set(['src/App.tsx']),
  added: new Set(),
  side: 'chat', sideOpen: true,
  dm: 'alex',
  model: 'off', // off | split | full
  splitW: null,
  settingsTab: 'profile',
  keys: [], // {provider, masked}
  grants: [], // {who, cap, used, model, status}
  sources: [{ id: 'alex-key', label: 'Alex’s key · Anthropic API', used: 6.4, cap: 25 }],
  source: 'alex-key',
  ai: D.aiThread.map((m) => ({ ...m })),
  notifs: D.notifications.map((n) => ({ ...n, unread: true })),
  members: ['riley', 'alex', 'jamie', 'taylor', 'morgan'],
  invites: D.invites.map((i) => ({ ...i })),
  linkRole: 'Editor',
  assets: D.assets.map((a) => ({ ...a })),
  scmSel: 'src/App.tsx',
  changes: D.changes.map((c) => ({ ...c })),
};

// ---------- Rail & routes ----------
const RAIL = [
  ['hub', 'layout-grid', 'Projects'], ['code', 'files', 'Code'], ['search', 'search', 'Search'],
  ['scm', 'git-branch', 'Source control'], ['modeler', 'box', '3D modeler'], ['ai', 'sparkles', 'Shared AI'], ['messages', 'message-square', 'Messages'],
];
const ROUTES = new Set(['signin', 'hub', 'code', 'search', 'scm', 'modeler', 'ai', 'messages', 'prefs', 'members']);

function shellHtml() {
  return `
  <div class="shell">
    <header class="topbar">
      <div class="brand"><span class="logo">${icon('flame', 14)}</span></div>
      <button class="ws-switch" data-act="ws-menu" aria-haspopup="menu">Kiln Workspace ${icon('chevron-down', 14)}</button>
      <div class="center"><span class="stack">${['alex', 'jamie', 'taylor'].map((i) => av(i, 'sm', false)).join('')}</span><span class="dot"></span><span>3 collaborators online</span></div>
      <div class="right">
        <button class="btn primary" data-act="share">${icon('user-plus', 14)} Share</button>
        <button class="btn ghost" disabled title="Calls are coming in v2">${icon('phone', 14)} Call</button>
        <button class="icon-btn" data-act="side-toggle" aria-label="Toggle chat and AI panel" title="Toggle chat and AI panel">${icon('panel-right')}</button>
        <button class="icon-btn" data-act="notifs" aria-label="Notifications" id="bell">${icon('bell')}<span class="notif-count" id="ncount"></span></button>
        <a class="icon-btn" href="#prefs" aria-label="Settings">${icon('settings')}</a>
      </div>
    </header>
    <nav class="rail" aria-label="Main">
      ${RAIL.map(([r, ic, t]) => `<a href="#${r}" data-r="${r}" aria-label="${t}">${icon(ic, 20)}<span class="tip">${t}</span></a>`).join('')}
      <span class="sp"></span>
      <a href="#prefs" data-r="profile" data-tab="profile" aria-label="Profile">${av(D.me, 'sm', false)}<span class="tip">Profile</span></a>
      <a href="#prefs" data-r="prefs" aria-label="Settings">${icon('settings', 20)}<span class="tip">Settings</span></a>
    </nav>
    <main class="main">
      <section id="v-work" hidden>${workspaceHtml()}</section>
      <section id="v-page" hidden></section>
    </main>
    <aside class="side" id="side" aria-label="Chat and AI">
      <div class="panel-head">
        <div class="seg" role="tablist">
          <button data-act="side-tab" data-v="chat" role="tab">${icon('message-square', 14)} Chat</button>
          <button data-act="side-tab" data-v="ai" role="tab">${icon('sparkles', 14)} AI</button>
        </div>
        <button class="icon-btn" data-act="side-toggle" aria-label="Close panel">${icon('x')}</button>
      </div>
      <div class="side-body" id="side-body"></div>
    </aside>
  </div>
  <div id="layer"></div><div class="toasts" id="toasts" role="status" aria-live="polite"></div>`;
}

// ---------- Workspace: explorer + editor + modeler ----------
function workspaceHtml() {
  return `<div class="workspace nomodel" id="ws">
    <div class="explorer">
      <div class="panel-head"><span>EXPLORER</span><span style="margin-left:auto;display:flex;gap:2px">
        <button class="icon-btn" data-act="new-file" aria-label="New file" title="New file">${icon('file-plus', 15)}</button>
        <button class="icon-btn" data-act="collapse" aria-label="Collapse folders" title="Collapse folders">${icon('copy-minus', 15)}</button></span></div>
      <div class="tree" id="tree" role="tree"></div>
    </div>
    <div class="editor-col">
      <div class="tabs" id="tabs" role="tablist"></div>
      <div class="ro-banner">Read-only on small screens. Widen the window to edit.</div>
      <div class="crumbs" id="crumbs"></div>
      <div class="monaco-host" id="monaco"></div>
      <div class="terminal" title="Terminal and run are coming in v2">${icon('square-terminal', 14)}<span class="on">Terminal</span><span>Problems</span><span>Output</span><span style="margin-left:auto" class="badge">Coming in v2</span></div>
    </div>
    <div class="divider" id="divider" role="separator" aria-orientation="vertical" aria-label="Resize 3D modeler" tabindex="0"></div>
    <div class="modeler" id="modeler">${modelerHtml()}</div>
  </div>`;
}

const fileIcon = (n) => {
  const ext = n.split('.').pop();
  const map = { tsx: ['file-code', 'ts'], ts: ['file-code', 'ts'], rs: ['file-code', 'rs'], py: ['file-code', 'py'], css: ['file-code', 'css'], json: ['braces', 'json'], md: ['file-text', 'md'], glb: ['box', 'glb'] };
  const [ic, c] = map[ext] || ['file', ''];
  return icon(ic, 15, `fi ${c}`);
};
function renderTree() {
  const rows = [];
  const walk = (nodes, depth) => nodes.forEach((n) => {
    const pad = 8 + depth * 14;
    if (n.type === 'dir') {
      rows.push(`<button class="row ${n.open ? 'open' : ''}" style="padding-left:${pad}px" data-act="dir" data-name="${esc(n.name)}" data-depth="${depth}" role="treeitem" aria-expanded="${!!n.open}">${icon('chevron-right', 14, 'chev')}${icon(n.open ? 'folder-open' : 'folder', 15, 'fi dir')}<span class="nm">${esc(n.name)}</span></button>`);
      if (n.open) walk(n.children, depth + 1);
    } else {
      const sel = S.active === n.path && S.model !== 'full';
      rows.push(`<button class="row ${sel ? 'sel' : ''}" style="padding-left:${pad + 14}px" data-act="file" data-path="${esc(n.path)}" role="treeitem">${fileIcon(n.name)}<span class="nm">${esc(n.name)}</span>${S.modified.has(n.path) ? '<span class="mod">M</span>' : ''}${S.added.has(n.path) ? '<span class="new">A</span>' : ''}</button>`);
    }
  });
  walk(D.tree, 0);
  $('#tree').innerHTML = rows.join('');
}
const findDir = (name, nodes = D.tree) => { for (const n of nodes) { if (n.type === 'dir') { if (n.name === name) return n; const f = findDir(name, n.children); if (f) return f; } } };

function renderTabs() {
  $('#tabs').innerHTML = S.openTabs.map((p) => {
    const n = p.split('/').pop();
    return `<div class="tab ${p === S.active ? 'on' : ''}" role="tab" aria-selected="${p === S.active}"><button data-act="file" data-path="${esc(p)}" style="display:flex;gap:6px;align-items:center">${fileIcon(n)}${esc(n)}</button>${S.modified.has(p) ? `<span class="mdot" title="Modified"></span>` : `<button class="x" data-act="close-tab" data-path="${esc(p)}" aria-label="Close ${esc(n)}">${icon('x', 13)}</button>`}</div>`;
  }).join('') + `<div class="tab-tools"><button class="btn ghost" data-act="model-open">${icon('box', 14)} Open 3D</button></div>`;
  const parts = S.active.split('/');
  $('#crumbs').innerHTML = parts.map((p, i) => `<span>${esc(p)}</span>${i < parts.length - 1 ? icon('chevron-right', 12) : ''}`).join('') +
    `<span class="viewers">${S.active === 'src/App.tsx' ? `<span class="stack">${av('alex', 'sm', false)}${av('jamie', 'sm', false)}</span><span>Alex and Jamie are here</span>` : ''}</span>`;
}

let ed = null, edP = null; // editor module, and its one-time load
function ensureEditor() { return (edP ??= loadEditor()); }
async function loadEditor() {
  ed = await import('./editor.js');
  ed.mountEditor($('#monaco'), S.active, (p) => { if (!S.modified.has(p)) { S.modified.add(p); renderTabs(); renderTree(); } });
  ed.setReadOnly(innerWidth < 1024 || !canEdit());
  addEventListener('resize', () => ed.setReadOnly(innerWidth < 1024 || !canEdit()));
  return ed;
}
async function openFile(path) {
  const node = findFile(path);
  if (node?.model) { location.hash = 'modeler'; loadAsset('lantern'); return; }
  if (!S.openTabs.includes(path)) S.openTabs.push(path);
  S.active = path;
  if (S.model === 'full') setModel('split');
  if (location.hash !== '#code' && location.hash !== '#modeler') location.hash = 'code';
  renderTabs(); renderTree();
  (await ensureEditor()).openInEditor(path);
}
const findFile = (path, nodes = D.tree) => { for (const n of nodes) { if (n.path === path) return n; if (n.children) { const f = findFile(path, n.children); if (f) return f; } } };

// ---------- 3D modeler ----------
const PRIMS = [['cube', 'box'], ['sphere', 'circle'], ['cylinder', 'cylinder'], ['cone', 'cone'], ['plane', 'square'], ['torus', 'torus']];
const SWATCHES = ['#F97316', '#FBBF24', '#E2E8F0', '#64748B', '#22C55E', '#60A5FA', '#A78BFA', '#F472B6', '#EF4444'];
function modelerHtml() {
  return `
  <div class="mtool" role="toolbar" aria-label="3D tools">
    <button class="btn ghost" data-act="add-menu" aria-haspopup="menu">${icon('plus', 14)}<span class="lbl">Add</span></button>
    <span class="sep"></span>
    <div class="seg" id="tmode">
      <button data-act="tmode" data-v="select" title="Select (Q)" aria-label="Select">${icon('mouse-pointer-2', 14)}</button>
      <button data-act="tmode" data-v="translate" class="on" title="Move (W)" aria-label="Move">${icon('move', 14)}</button>
      <button data-act="tmode" data-v="rotate" title="Rotate (E)" aria-label="Rotate">${icon('rotate-3d', 14)}</button>
      <button data-act="tmode" data-v="scale" title="Scale (R)" aria-label="Scale">${icon('scaling', 14)}</button>
    </div>
    <button class="icon-btn" data-act="snap" title="Snap to grid" aria-label="Snap to grid" aria-pressed="false">${icon('magnet', 15)}</button>
    <div class="seg"><button data-act="space" data-v="world" class="on">World</button><button data-act="space" data-v="local">Local</button></div>
    <span class="sep"></span>
    <button class="icon-btn" data-act="m-undo" title="Undo (Ctrl+Z)" aria-label="Undo">${icon('undo-2', 15)}</button>
    <button class="icon-btn" data-act="m-redo" title="Redo (Ctrl+Shift+Z)" aria-label="Redo">${icon('redo-2', 15)}</button>
    <span class="grow"></span>
    <button class="btn ghost" data-act="save-asset">${icon('bookmark-plus', 14)}<span class="lbl">Save to library</span></button>
    <button class="btn primary" data-act="add-project">${icon('file-up', 14)}<span class="lbl">Add to project</span></button>
    <span class="sep"></span>
    <div class="seg"><button data-act="mview" data-v="split" title="Split with code">${icon('columns-2', 14)}</button><button data-act="mview" data-v="full" title="Full screen">${icon('maximize-2', 14)}</button></div>
    <button class="icon-btn" data-act="model-close" aria-label="Close 3D modeler" title="Close">${icon('x', 15)}</button>
  </div>
  <div class="mbody">
    <div class="outliner"><div class="sec-title">SCENE</div><div id="outl"></div></div>
    <div class="viewport" id="viewport" tabindex="0" aria-label="3D viewport">
      <div class="vp-empty" id="vp-empty">${icon('box', 28)}<div class="title">Empty scene</div><div class="muted">Add a primitive or drag an asset in.</div></div>
      <div class="vp-hint"><span>Drag to orbit</span><span>Right drag to pan</span><span>Scroll to zoom</span></div>
    </div>
    <div class="props" id="props"></div>
  </div>
  <div class="drawer" id="drawer">
    <div class="drawer-head"><button class="icon-btn" data-act="drawer" aria-label="Toggle asset library" aria-expanded="true">${icon('chevron-down', 15)}</button><span class="label">Asset library</span>
      <input class="input" id="asset-q" placeholder="Search assets" aria-label="Search assets"></div>
    <div class="drawer-body" id="assets"></div>
  </div>`;
}

let M = null, mP = null; // modeler instance, and its one-time load
const hist = { past: [], future: [], restoring: false };
function ensureModeler() { return (mP ??= loadModeler()); }
async function loadModeler() {
  const { createModeler } = await import('./modeler.js');
  M = createModeler($('#viewport'), {
    onChange: () => { if (!hist.restoring) { hist.past.push(M.serialize()); hist.future = []; if (hist.past.length > 50) hist.past.shift(); } renderOutliner(); },
    onSelect: () => { renderOutliner(); renderProps(); },
  });
  hist.past.push([]);
  ['cube', 'sphere', 'torus'].forEach((t, i) => M.add(t, ['#94A3B8', '#F97316', '#E2E8F0'][i]));
  M.select(null);
  renderAssets();
  return M;
}
function renderOutliner() {
  if (!M) return;
  $('#vp-empty').hidden = M.objects.length > 0;
  $('#outl').innerHTML = M.objects.length ? M.objects.map((o, i) => `<div class="orow ${o === M.selected ? 'sel' : ''}" data-act="osel" data-i="${i}" role="button" tabindex="0">
    ${icon((PRIMS.find((p) => p[0] === o.userData.type) || [, 'box'])[1], 14, 'faint')}<span class="nm">${esc(o.name)}</span>
    <button class="icon-btn ${o.visible ? '' : 'off'}" data-act="ovis" data-i="${i}" aria-label="${o.visible ? 'Hide' : 'Show'} ${esc(o.name)}">${icon(o.visible ? 'eye' : 'eye-off', 13)}</button>
    <button class="icon-btn ${o.userData.locked ? '' : 'off'}" data-act="olock" data-i="${i}" aria-label="${o.userData.locked ? 'Unlock' : 'Lock'} ${esc(o.name)}">${icon(o.userData.locked ? 'lock' : 'lock-open', 13)}</button></div>`).join('')
    : `<div class="empty" style="padding:24px 12px"><span class="caption">No objects yet</span></div>`;
}
const fx = (n) => (Math.round(n * 100) / 100).toString();
function renderProps() {
  const o = M?.selected;
  if (!o) { $('#props').innerHTML = `<div class="empty">${icon('mouse-pointer-2', 22)}<div>Select an object to edit its transform and material.</div></div>`; return; }
  const deg = (r) => fx((r * 180) / Math.PI);
  const row = (k, lbl, vals) => `<div class="xyz"><span>${lbl}</span>${['x', 'y', 'z'].map((a, i) => `<label><b>${a.toUpperCase()}</b><input class="input" data-prop="${k}" data-axis="${a}" value="${vals[i]}" inputmode="decimal" aria-label="${lbl} ${a}"></label>`).join('')}</div>`;
  const c = '#' + o.material.color.getHexString();
  $('#props').innerHTML = `
    <div><div class="sec-title">OBJECT</div><input class="input" data-prop="name" value="${esc(o.name)}" aria-label="Object name"></div>
    <div><div class="sec-title">TRANSFORM</div>
      ${row('position', 'Position', o.position.toArray().map(fx))}
      ${row('rotation', 'Rotation', [o.rotation.x, o.rotation.y, o.rotation.z].map(deg))}
      ${row('scale', 'Scale', o.scale.toArray().map(fx))}</div>
    <div><div class="sec-title">MATERIAL</div>
      <div class="presets">${Object.keys({ Standard: 1, Metal: 1, Glass: 1, Matte: 1 }).map((p) => `<button data-act="preset" data-v="${p}" class="${o.userData.preset === p ? 'on' : ''}">${p}</button>`).join('')}</div></div>
    <div><div class="sec-title">COLOR</div><div class="swatches">${SWATCHES.map((s) => `<button class="sw ${s.toLowerCase() === c.toLowerCase() ? 'on' : ''}" style="background:${s}" data-act="color" data-v="${s}" aria-label="Color ${s}"></button>`).join('')}
      <label class="sw-pick" title="Custom color"><input type="color" data-prop="color" value="${c}" aria-label="Custom color"></label><span class="mono caption muted">${c.toUpperCase()}</span></div></div>
    <div style="display:grid;gap:8px">
      <label class="slider">Roughness<input type="range" min="0" max="1" step="0.01" data-prop="roughness" value="${o.material.roughness}"><output>${fx(o.material.roughness)}</output></label>
      <label class="slider">Metalness<input type="range" min="0" max="1" step="0.01" data-prop="metalness" value="${o.material.metalness}"><output>${fx(o.material.metalness)}</output></label></div>
    <button class="btn danger" data-act="odel">${icon('trash-2', 14)} Delete object</button>`;
}
function renderAssets() {
  const q = ($('#asset-q')?.value || '').toLowerCase();
  const list = S.assets.filter((a) => a.name.toLowerCase().includes(q));
  $('#assets').innerHTML = list.length ? list.map((a) => `<button class="asset" draggable="true" data-act="asset" data-id="${a.id}" title="Click or drag into the scene">
    <div class="th">${a.thumb ? `<img src="${a.thumb}" alt="">` : icon(a.parts[0][0] === 'cube' ? 'box' : a.parts[0][0] === 'cone' ? 'tree-pine' : a.parts[0][0] === 'sphere' ? 'circle' : 'lamp', 28, 'faint')}</div>
    <div class="nm">${esc(a.name)}${icon('plus', 13, 'faint')}</div></button>`).join('')
    : `<div class="empty" style="padding:16px">No assets match “${esc(q)}”.</div>`;
}
async function loadAsset(id) {
  const m = await ensureModeler();
  const a = S.assets.find((x) => x.id === id);
  if (!a) return;
  if (a.scene) { hist.restoring = true; const keep = M.serialize(); M.restore([...keep, ...a.scene]); hist.restoring = false; M.select(M.objects.at(-1)); hist.past.push(M.serialize()); renderOutliner(); return; }
  a.parts.forEach(([t, c]) => m.add(t, c));
  if (id === 'lantern') { const t = m.objects.at(-1); t.position.y = 1.25; t.rotation.x = Math.PI / 2; }
  toast(`${a.name} added to the scene`);
}
function setModel(v) {
  S.model = v;
  const ws = $('#ws');
  ws.classList.toggle('nomodel', v === 'off');
  ws.classList.toggle('full', v === 'full');
  const mw = $('#modeler');
  if (v === 'split') {
    const total = ws.clientWidth - 245;
    mw.style.width = (S.splitW ?? Math.max(420, Math.round(total * 0.5))) + 'px';
  }
  $$('[data-act=mview]').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  if (v !== 'off') ensureModeler().then(() => { M.pause(false); M.resize(); });
  else M?.pause(true);
  renderTree();
}
function initDivider() {
  const d = $('#divider'), mw = $('#modeler'), ws = $('#ws');
  let x0, w0;
  const clamp = (w) => Math.max(360, Math.min(w, ws.clientWidth - 360 - ($('.explorer').offsetWidth || 0)));
  d.addEventListener('pointerdown', (e) => { x0 = e.clientX; w0 = mw.offsetWidth; d.setPointerCapture(e.pointerId); d.classList.add('drag'); });
  d.addEventListener('pointermove', (e) => { if (x0 == null) return; S.splitW = clamp(w0 - (e.clientX - x0)); mw.style.width = S.splitW + 'px'; });
  d.addEventListener('pointerup', () => { x0 = null; d.classList.remove('drag'); });
  d.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { S.splitW = clamp(mw.offsetWidth + (e.key === 'ArrowLeft' ? 40 : -40)); mw.style.width = S.splitW + 'px'; e.preventDefault(); } });
}

// ---------- Chat ----------
const lastMsg = (c) => c.messages.at(-1);
function msgHtml(m) {
  return `<div class="msg">${av(m.from, '', false)}<div style="flex:1;min-width:0"><div class="who"><b>${esc(U[m.from].name)}</b><time>${esc(m.time)}</time></div>
    ${m.text ? `<p>${esc(m.text)}</p>` : ''}${m.code ? `<div class="code"><div class="code-h"><span>tsx</span><button class="icon-btn" data-act="copy" aria-label="Copy code" data-code="${esc(m.code)}">${icon('copy', 13)}</button></div><pre>${esc(m.code)}</pre></div>` : ''}</div></div>`;
}
function threadHtml(conv, compact) {
  const u = U[conv.id];
  return `<div class="thread">
    ${compact ? '' : `<div class="thread-head">${av(conv.id, '')}<div><div style="font-weight:600">${esc(u.name)}</div><div class="caption muted">${u.online ? 'Online' : 'Offline'} · ${esc(u.title)}</div></div></div>`}
    <div class="msgs" id="msgs-${compact ? 's' : 'p'}">${conv.messages.length ? conv.messages.map(msgHtml).join('') : `<div class="empty">${icon('message-square', 24)}<div class="title">No messages yet</div><div>Say hi to ${esc(first(conv.id))}.</div></div>`}</div>
    <div class="typing" data-typing="${conv.id}"></div>
    <form class="composer" data-form="dm" data-to="${conv.id}">
      <button type="button" class="icon-btn" data-act="snip" aria-label="Insert code snippet" title="Code snippet">${icon('code-xml', 16)}</button>
      <textarea rows="1" name="t" placeholder="Message ${esc(first(conv.id))}" aria-label="Message ${esc(u.name)}"></textarea>
      <button class="icon-btn" type="submit" aria-label="Send" style="color:var(--accent)">${icon('send-horizontal', 16)}</button>
    </form></div>`;
}
const conv = (id) => D.conversations.find((c) => c.id === id);
function renderSideChat() {
  const b = $('#side-body');
  b.innerHTML = `<div class="dm-pick" role="tablist" aria-label="Conversations">${D.conversations.map((c) => `<button class="${c.id === S.dm ? 'on' : ''}" data-act="dm" data-id="${c.id}" aria-label="${esc(U[c.id].name)}" title="${esc(U[c.id].name)}">${av(c.id, '')}</button>`).join('')}</div>` + threadHtml(conv(S.dm), true);
  scrollMsgs();
}
function renderMessages() {
  $('#v-page').innerHTML = `<div class="dm">
    <div class="dm-list"><div class="panel-head"><span class="title" style="margin-right:auto">Messages</span><button class="icon-btn" aria-label="New message" data-act="dm-new">${icon('square-pen', 15)}</button></div>
      <div class="items">${D.conversations.map((c) => { const l = lastMsg(c); return `<button class="conv ${c.id === S.dm ? 'on' : ''}" data-act="dm" data-id="${c.id}">${av(c.id, 'lg')}<div class="meta"><div style="display:flex;justify-content:space-between"><b style="font-weight:600">${esc(U[c.id].name)}</b><span class="caption faint">${l ? esc(l.time) : ''}</span></div><div class="last">${l ? esc((l.from === D.me ? 'You: ' : '') + (l.text || 'Code snippet')) : 'No messages yet'}</div></div>${c.unread ? `<span class="unread">${c.unread}</span>` : ''}</button>`; }).join('')}</div></div>
    ${threadHtml(conv(S.dm), false)}</div>`;
  scrollMsgs();
}
const scrollMsgs = () => $$('.msgs').forEach((m) => (m.scrollTop = m.scrollHeight));
function sendDm(to, text, isCode) {
  const c = conv(to);
  c.messages.push(isCode ? { from: D.me, time: now(), text: '', code: text } : { from: D.me, time: now(), text });
  refreshChat();
  // scripted reply with typing indicator
  setTimeout(() => { $$(`[data-typing=${to}]`).forEach((t) => (t.innerHTML = `<i></i><i></i><i></i> ${esc(first(to))} is typing`)); }, 600);
  setTimeout(() => {
    c.messages.push({ from: to, time: now(), text: isCode ? 'Looks good, I’ll drop that into ChatPanel.tsx.' : 'Got it, thanks!' });
    refreshChat();
  }, 2400);
}
function refreshChat() {
  if (S.route === 'messages') renderMessages();
  if (S.sideOpen && S.side === 'chat') renderSideChat();
}

// ---------- Shared AI ----------
const src = () => S.sources.find((s) => s.id === S.source);
function aiMsgHtml(m, i) {
  if (m.kind === 'user') return `<div class="msg">${av(m.who, '', false)}<div style="flex:1;min-width:0"><div class="who"><b>${esc(U[m.who].name)}</b><time>${esc(m.time)}</time></div><p>${esc(m.text)}</p></div></div>`;
  if (m.kind === 'thinking') return `<div class="ai-msg"><span class="ai-av">${icon('sparkles', 13)}</span><div class="thinking"><i></i><i></i><i></i></div></div>`;
  return `<div class="ai-msg"><span class="ai-av">${icon('sparkles', 13)}</span><div style="flex:1;min-width:0"><div class="who"><b>Kiln AI</b><time>${esc(m.time)}</time></div>
    <div class="via">Answered for ${esc(first(m.via))} · ${esc(m.src || 'Alex’s key · Anthropic API')}</div><p>${esc(m.text)}</p>
    ${m.edit ? `<div class="edit-card ${m.undone ? 'undone' : ''}"><div class="l1">${icon('file-pen', 14, 'faint')}<span>${m.undone ? 'Undid edit to' : 'AI edited'} <b class="mono" style="font-weight:500">${esc(m.edit.file.split('/').pop())}</b></span><span class="add">+${m.edit.add}</span><span class="del">−${m.edit.del}</span></div>
      ${m.undone ? '' : `<div class="acts"><button class="btn ghost" data-act="ai-open" data-i="${i}">${icon('file-code', 13)} Open</button><button class="btn ghost" data-act="ai-diff" data-i="${i}">${icon('git-compare', 13)} View diff</button><button class="btn ghost" data-act="ai-undo" data-i="${i}" ${m.res ? '' : 'disabled title="Edits made before you joined can be undone in Source control"'}>${icon('undo-2', 13)} Undo</button></div>`}</div>` : ''}</div></div>`;
}
function aiThreadHtml(compact) {
  const s = src();
  const pct = s ? Math.round((s.used / s.cap) * 100) : 0;
  const blocked = !canEdit() ? 'Viewers can read the thread but cannot prompt.' : !s ? 'Connect a key or accept a grant to prompt.' : s.used >= s.cap ? 'This grant hit its monthly cap.' : '';
  return `<div class="thread">
    <div class="ai-head">
      <div class="ai-src">${icon('key-round', 14, 'faint')}<select class="input" data-act="ai-src" aria-label="AI source">${S.sources.map((x) => `<option value="${x.id}" ${x.id === S.source ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></div>
      ${s ? `<div class="meter ${pct >= 80 ? 'warn' : ''}"><div style="display:flex;justify-content:space-between"><span>${s.own ? 'Your usage this month' : 'Your share this month'}</span><span class="mono">$${s.used.toFixed(2)} / $${s.cap}</span></div><div class="bar"><i style="width:${Math.min(pct, 100)}%"></i></div></div>` : ''}
    </div>
    <div class="msgs" id="ai-msgs-${compact ? 's' : 'p'}">${S.ai.map(aiMsgHtml).join('')}</div>
    <div class="chips">${['Add a typing indicator to ChatPanel', 'Explain useWebSocket'].map((c) => `<button class="chip" data-act="ai-chip" ${blocked ? 'disabled' : ''}>${c}</button>`).join('')}</div>
    <form class="composer" data-form="ai">
      <textarea rows="1" name="t" placeholder="${blocked ? esc(blocked) : 'Ask the team AI… everyone can see this thread'}" aria-label="Prompt the shared AI" ${blocked ? 'disabled' : ''}></textarea>
      <button class="icon-btn" type="submit" aria-label="Send prompt" style="color:var(--accent)" ${blocked ? 'disabled' : ''}>${icon('send-horizontal', 16)}</button>
    </form>
    <div class="ai-note">Visible to all 5 workspace members. Edits show here with Undo.</div></div>`;
}
function renderSideAi() { $('#side-body').innerHTML = aiThreadHtml(true); scrollMsgs(); }
function renderAiPage() {
  $('#v-page').innerHTML = `<div class="ai-page">${aiThreadHtml(false)}
    <aside class="ai-aside">
      <div><div class="sec-title" style="padding:0 0 8px">HOW SHARED AI WORKS</div><p class="muted" style="margin:0">Members connect their own API key and grant teammates access with a monthly cap. Keys stay with their owner and are never shown. Personal Pro or Plus plans only answer for their owner.</p></div>
      <div><div class="sec-title" style="padding:0 0 8px">IN THIS THREAD</div><div style="display:grid;gap:10px">${['alex', 'jamie', D.me].map((i) => `<div style="display:flex;gap:10px;align-items:center">${av(i, '')}<span>${esc(U[i].name)}</span><span class="badge" style="margin-left:auto">${esc(U[i].role)}</span></div>`).join('')}</div></div>
      <a class="btn ghost" href="#prefs" data-tab="ai">${icon('key-round', 14)} Manage keys and grants</a>
    </aside></div>`;
  scrollMsgs();
}
function refreshAi() {
  if (S.route === 'ai') renderAiPage();
  if (S.sideOpen && S.side === 'ai') renderSideAi();
}
const TYPING_BLOCK = `  const [typingUser, setTypingUser] = useState<string | null>(null);
  socket.on('typing', (who: string) => setTypingUser(who));
  socket.on('stop-typing', () => setTypingUser(null));
`;
function askAi(text) {
  const s = src();
  S.ai.push({ kind: 'user', who: D.me, time: now(), text });
  S.ai.push({ kind: 'thinking' });
  refreshAi();
  setTimeout(async () => {
    S.ai.pop();
    const cost = 0.18 + Math.random() * 0.2;
    s.used = Math.min(s.cap, s.used + cost);
    if (/typing/i.test(text)) {
      const e = await ensureEditor();
      const res = e.aiEdit('src/components/ChatPanel.tsx', 8, TYPING_BLOCK);
      S.modified.add('src/components/ChatPanel.tsx');
      S.ai.push({ kind: 'ai', via: D.me, src: s.label, time: now(), text: 'I added typing state to ChatPanel and wired it to the socket’s typing events. The indicator shows the name of whoever is typing.', edit: { file: 'src/components/ChatPanel.tsx', add: 3, del: 0 }, res });
      if (!S.changes.find((c) => c.path === 'src/components/ChatPanel.tsx')) S.changes.push({ path: 'src/components/ChatPanel.tsx', status: 'M', add: 3, del: 0 });
      if (S.route === 'code' || S.route === 'modeler') { renderTabs(); renderTree(); }
    } else {
      S.ai.push({ kind: 'ai', via: D.me, src: s.label, time: now(), text: /websocket/i.test(text) ? 'useWebSocket keeps one socket per path, routes incoming messages to handlers by type, and returns on, off and emit helpers plus a connected flag.' : 'This is a scripted reply in the v1 prototype. In v2 your prompt goes through the AI gateway using the selected key, within your cap.' });
    }
    if (s.used / s.cap >= 0.8) toast(`You have used ${Math.round((s.used / s.cap) * 100)}% of this month’s cap`, 'triangle-alert');
    refreshAi();
  }, 1400);
}

// ---------- Hub ----------
function renderHub() {
  const online = Object.values(U).filter((u) => u.id !== D.me);
  $('#v-page').innerHTML = `<div class="page"><div class="page-in">
    <div class="page-head"><div><h1 class="display">Projects</h1><p>Your collaborative workspaces</p></div><button class="btn primary lg" data-act="import">${icon('plus', 16)} Open workspace</button></div>
    <div class="hub-grid">${D.projects.map((p, i) => `<div class="card pcard ${i === 0 ? 'cur' : ''}" data-act="open-project" data-id="${p.id}" role="button" tabindex="0" aria-label="Open ${esc(p.name)}">
      <div class="top"><span class="pi">${icon(p.icon, 18)}</span><span class="title">${esc(p.name)}</span></div><p>${esc(p.desc)}</p>
      <div class="foot"><span class="stack">${p.members.map((m) => av(m, 'sm', false)).join('')}</span><span class="dot" style="width:6px;height:6px"></span>${p.online} online<button class="icon-btn" data-act="proj-settings" aria-label="${esc(p.name)} settings">${icon('settings-2', 15)}</button></div></div>`).join('')}</div>
    <div class="hub-lower">
      <div><div class="sub-h"><h2 class="title">Recent activity</h2></div><div class="feed">${D.activity.map((a) => `<div class="feed-item">${av(a.who, '', false)}<div><div><b style="font-weight:600">${esc(U[a.who].name)}</b><span class="t">${esc(a.time)}</span></div><div>${esc(a.text)}</div><div class="s">${esc(a.sub)}</div></div></div>`).join('')}</div>
        <a href="#scm" style="display:inline-flex;gap:6px;align-items:center;margin-top:8px">View all activity ${icon('arrow-right', 14)}</a></div>
      <div style="display:grid;gap:24px;align-content:start">
        <div><div class="sub-h"><h2 class="title">Online teammates</h2><span class="caption" style="color:#86EFAC;display:flex;gap:6px;align-items:center"><span class="dot" style="width:6px;height:6px"></span>${online.filter((u) => u.online).length} online</span></div>
          <div class="mates">${online.map((u) => `<div class="mate">${av(u.id, 'lg')}<div><div style="font-weight:500">${esc(u.name)}</div><div class="caption muted">${esc(u.title)}</div></div><button class="icon-btn r" data-act="dm-go" data-id="${u.id}" aria-label="Message ${esc(u.name)}">${icon('message-square', 15)}</button></div>`).join('')}</div></div>
        <div><div class="sub-h"><h2 class="title">Shared workspaces</h2></div>${D.teams.map((t) => `<button class="team" data-act="toast" data-msg="${esc(t.name)} opens in v2"><span class="ti">${icon(t.icon, 16)}</span><div><div style="font-weight:500">${esc(t.name)}</div><div class="caption muted">${t.count} members</div></div>${icon('chevron-right', 16)}</button>`).join('')}</div>
      </div></div></div></div>`;
}

// ---------- Search ----------
function renderSearch() {
  $('#v-page').innerHTML = `<div class="page"><div class="page-in" style="max-width:900px">
    <div class="page-head"><div><h1 class="display">Search</h1><p>Find text across kiln-app</p></div></div>
    <input class="input" id="sq" placeholder="Search files, e.g. useState" aria-label="Search files" style="height:40px;font-size:14px" autofocus>
    <div id="sres" style="margin-top:16px;display:grid;gap:16px"></div></div></div>`;
  const run = () => {
    const q = $('#sq').value.trim();
    if (!q) { $('#sres').innerHTML = `<div class="empty">${icon('search', 24)}<div>Type to search all files.</div></div>`; return; }
    const groups = Object.entries(D.files).map(([p, txt]) => [p, txt.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => l.toLowerCase().includes(q.toLowerCase()))]).filter(([, h]) => h.length);
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    $('#sres').innerHTML = groups.length ? groups.map(([p, hits]) => `<div class="card" style="padding:8px"><div style="padding:4px 12px 6px;display:flex;gap:8px;align-items:center">${fileIcon(p)}<b style="font-weight:500">${esc(p)}</b><span class="badge">${hits.length}</span></div>${hits.slice(0, 6).map(([n, l]) => `<button class="result" data-act="file" data-path="${esc(p)}"><span class="faint">${String(n).padStart(3)}  </span>${esc(l.trim()).replace(re, (m) => `<mark>${m}</mark>`)}</button>`).join('')}</div>`).join('')
      : `<div class="empty">${icon('search-x', 24)}<div>No results for “${esc(q)}”.</div></div>`;
  };
  $('#sq').addEventListener('input', run); run();
}

// ---------- Source control ----------
function renderScm() {
  $('#v-page').innerHTML = `<div class="scm">
    <div class="scm-side"><div class="panel-head"><span class="title" style="margin-right:auto">Source control</span><button class="btn ghost" data-act="import">${icon('github', 14)} Import</button></div>
      <div class="body">
        <button class="btn ghost" style="justify-content:flex-start" data-act="toast" data-msg="Branch switching arrives with GitHub sync in v2">${icon('git-branch', 14)} feature/chat-typing ${icon('chevron-down', 13)}</button>
        <div class="sec-title" style="padding:4px 0 0">CHANGES · ${S.changes.length}</div>
        <div>${S.changes.length ? S.changes.map((c) => `<button class="change ${c.path === S.scmSel ? 'on' : ''}" data-act="scm-sel" data-path="${esc(c.path)}">${fileIcon(c.path)}<span class="nm">${esc(c.path.split('/').pop())} <span class="faint caption">${esc(c.path.split('/').slice(0, -1).join('/'))}</span></span><span class="st ${c.status}">${c.status}</span></button>`).join('')
          : `<div class="empty" style="padding:16px">${icon('circle-check', 22)}<div>No changes. You’re up to date.</div></div>`}</div>
        <label class="field"><span>Commit message</span><textarea class="input" id="cmsg" rows="3" placeholder="feat: add typing indicator"></textarea></label>
        <button class="btn primary lg" data-act="commit" ${S.changes.length && canEdit() ? '' : 'disabled'}>${icon('git-commit-horizontal', 16)} Commit and push</button>
      </div></div>
    <div class="diff-host"><div class="panel-head"><span class="mono" style="font-size:12px">${esc(S.scmSel || 'No file selected')}</span></div><div class="mh" id="diff"></div></div></div>`;
  showDiff();
}
async function showDiff() {
  const host = $('#diff');
  const c = S.changes.find((x) => x.path === S.scmSel);
  if (!c) { host.innerHTML = `<div class="empty" style="height:100%">${icon('git-compare', 24)}<div>Select a changed file to see its diff.</div></div>`; return; }
  if (c.path.endsWith('.glb')) { host.innerHTML = `<div class="empty" style="height:100%">${icon('box', 28)}<div class="title">Binary 3D model</div><div>Open it in the 3D modeler to preview.</div></div>`; return; }
  const e = await ensureEditor();
  const cur = e.modelFor(c.path).getValue();
  let orig = D.files[c.path];
  if (orig === cur) orig = cur.replace("useState('Kiln Workspace')", "useState('My Workspace')");
  e.diffEditor(host, orig, cur, D.langOf(c.path));
}

// ---------- Settings ----------
const TABS = [['profile', 'user', 'Profile'], ['appearance', 'palette', 'Appearance'], ['editor', 'code-xml', 'Editor'], ['notifications', 'bell', 'Notifications'], ['ai', 'key-round', 'AI and keys'], ['integrations', 'plug', 'Integrations'], ['members', 'users', 'Members'], ['privacy', 'shield', 'Privacy']];
const tog = (id, on, lbl, sub = '') => `<div class="set-row sw"><div><div>${lbl}</div>${sub ? `<div class="caption faint">${sub}</div>` : ''}</div><span class="toggle"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} aria-label="${esc(lbl)}"><i></i></span></div>`;
function renderSettings() {
  $('#v-page').innerHTML = `<div class="settings">
    <nav class="set-nav" aria-label="Settings sections"><h2 class="display">Settings</h2>${TABS.map(([k, ic, t]) => `<button class="${S.settingsTab === k ? 'on' : ''}" data-act="set-tab" data-v="${k}">${icon(ic)}<span>${t}</span></button>`).join('')}</nav>
    <div class="set-main"><div class="set-in" id="set-in">${settingsBody()}</div></div></div>`;
}
function settingsBody() {
  const t = S.settingsTab;
  const save = `<div class="save-bar"><button class="btn primary lg" data-act="toast" data-msg="Settings saved">Save changes</button></div>`;
  if (t === 'profile') return `<div class="set-sec"><h2 class="title">Profile</h2><div class="profile">${av(D.me, 'xl', false)}<div><div class="title">${esc(ME.name)}</div><div class="muted">${esc(ME.email)}</div><div class="faint">${esc(ME.title)} · ${ME.role}</div></div><button class="btn ghost" style="margin-left:auto" data-act="toast" data-msg="Avatar upload arrives in v2">Change avatar</button></div></div>
    <div class="set-sec"><h2 class="title">Account details</h2>
      <label class="set-row"><span>Display name</span><input class="input" id="p-name" value="${esc(ME.name)}"></label>
      <label class="set-row"><span>Email address</span><input class="input" id="p-email" type="email" value="${esc(ME.email)}"></label>
      <label class="set-row"><span>Title</span><input class="input" id="p-title" value="${esc(ME.title)}"></label></div>${save}`;
  if (t === 'appearance') return `<div class="set-sec"><h2 class="title">Theme</h2><p>Dark is polished for v1. Light and System arrive later.</p><div class="themes">${[['sun', 'Light'], ['moon', 'Dark'], ['monitor', 'System']].map(([i, n]) => `<button class="theme ${n === 'Dark' ? 'on' : ''}" ${n === 'Dark' ? '' : 'disabled title="Coming soon"'}>${icon(i, 20)}<span>${n}</span></button>`).join('')}</div></div>
    <div class="set-sec"><h2 class="title">Accent</h2><div class="swatches"><span class="sw on" style="background:var(--accent)"></span><span class="muted">Kiln ember #F97316</span></div></div>${save}`;
  if (t === 'editor') return `<div class="set-sec"><h2 class="title">Editor preferences</h2>
      <label class="set-row"><span>Font size</span><select class="input" id="e-fs"><option>12px</option><option selected>13px</option><option>14px</option><option>16px</option></select></label>
      <label class="set-row"><span>Tab size</span><select class="input" id="e-tab"><option selected>2 spaces</option><option>4 spaces</option><option>Tabs</option></select></label>
      ${tog('e-auto', true, 'Auto save')}${tog('e-fmt', true, 'Format on save')}${tog('e-mini', false, 'Minimap')}${tog('e-cur', true, 'Show teammates’ cursors', 'Name tags follow each collaborator')}</div>${save}`;
  if (t === 'notifications') return `<div class="set-sec"><h2 class="title">Notifications</h2>${tog('n-email', true, 'Email notifications')}${tog('n-push', true, 'Push notifications')}${tog('n-ment', true, 'Mention alerts')}${tog('n-ai', true, 'AI access invites and cap warnings')}${tog('n-act', false, 'Activity updates')}</div>${save}`;
  if (t === 'ai') return aiSettings();
  if (t === 'integrations') return `<div class="set-sec"><h2 class="title">Integrations</h2><div class="list">
      <div class="li integr"><span class="lg">${icon('github', 18)}</span><div class="grow"><div>GitHub</div><div class="sub">Connected as riley-moore · import repos and commit</div></div><span class="badge ok">Connected</span><button class="btn ghost" data-act="import">Import repo</button></div>
      <div class="li integr"><span class="lg">${icon('box', 18)}</span><div class="grow"><div>Blender bridge</div><div class="sub">Send models between Kiln and Blender</div></div><span class="badge">v2</span></div>
      <div class="li integr"><span class="lg">${icon('figma', 18)}</span><div class="grow"><div>Figma</div><div class="sub">Pull design tokens into the project</div></div><span class="badge">v3</span></div></div></div>`;
  if (t === 'members') return membersBody();
  return `<div class="set-sec"><h2 class="title">Privacy</h2>${tog('pv-pres', true, 'Show my presence to teammates')}${tog('pv-cur', true, 'Share my cursor in files')}${tog('pv-ai', true, 'Show my AI prompts in the team thread', 'Prompts are always visible to workspace members in v1')}</div>
    <div class="set-sec"><h2 class="title">Data</h2><p>This prototype stores nothing. Reload to reset everything.</p><div><button class="btn danger" data-act="toast" data-msg="Account deletion arrives with real accounts in v2">Delete account</button></div></div>`;
}
function aiSettings() {
  const prov = D.aiProviders;
  return `<div class="set-sec"><h2 class="title">Your API keys</h2><p>Connect a provider API key to use AI yourself and share it with teammates under caps you set. Personal Pro or Plus plans can’t be shared.</p>
      ${S.keys.length ? `<div class="list">${S.keys.map((k, i) => `<div class="li"><span class="ai-av">${icon('key-round', 13)}</span><div class="grow"><div>${esc(k.provider)}</div><div class="sub mono">${esc(k.masked)}</div></div><span class="badge ok">Active</span><button class="btn danger" data-act="key-remove" data-i="${i}">Remove</button></div>`).join('')}</div>` : ''}
      <form class="card" style="padding:16px;display:grid;gap:12px" data-form="key">
        <div class="grid2"><label class="field"><span>Provider</span><select class="input" name="provider">${prov.map((p) => `<option>${p.name}</option>`).join('')}</select></label>
        <label class="field"><span>API key</span><input class="input mono" name="key" type="password" placeholder="sk-..." autocomplete="off" required></label></div>
        <div class="disclaimer">${icon('triangle-alert', 16)}<p>AI usage on your API key is billed to you by the provider. Shared access can use up credits quickly, especially with large files or many teammates. Set caps you are comfortable with. Kiln does not control provider pricing or limits.</p></div>
        <label class="check"><input type="checkbox" name="c1" required> I understand usage is billed to me.</label>
        <label class="check"><input type="checkbox" name="c2" required> I have accepted this provider’s terms, which allow use in team apps.</label>
        <div><button class="btn primary lg" type="submit">${icon('plug', 15)} Connect key</button></div>
        <div class="caption faint">Prototype: the key never leaves this page and is cleared on reload.</div></form></div>
    <div class="set-sec"><h2 class="title">Grant teammates access</h2><p>Each person gets a monthly cap. They never see your key.</p>
      ${S.grants.length ? `<div class="list">${S.grants.map((g, i) => { const p = Math.round((g.used / g.cap) * 100); return `<div class="li">${av(g.who, '')}<div class="grow"><div>${esc(U[g.who].name)} <span class="badge ${g.status === 'Accepted' ? 'ok' : ''}">${g.status}</span></div><div class="meter" style="margin-top:6px;max-width:260px"><div class="bar"><i style="width:${p}%"></i></div><span class="mono">$${g.used.toFixed(2)} of $${g.cap} · ${esc(g.model)}</span></div></div><button class="btn danger" data-act="grant-revoke" data-i="${i}">Revoke</button></div>`; }).join('')}</div>` : ''}
      <form class="card" style="padding:16px;display:grid;gap:12px" data-form="grant">
        <div class="grid2"><label class="field"><span>Teammate</span><select class="input" name="who">${S.members.filter((m) => m !== D.me && canEdit(m)).map((m) => `<option value="${m}" ${m === 'jamie' ? 'selected' : ''}>${esc(U[m].name)}</option>`).join('')}</select></label>
        <label class="field"><span>Monthly cap (USD)</span><input class="input mono" name="cap" type="number" min="1" max="500" value="20" required></label></div>
        <label class="field"><span>Model limit</span><select class="input" name="model"><option>Fast models only</option><option selected>Standard models</option><option>All models</option></select></label>
        <label class="check"><input type="checkbox" name="c" required> I understand this teammate’s usage is billed to my key, up to the cap.</label>
        <div><button class="btn primary lg" type="submit" ${S.keys.length ? '' : 'disabled title="Connect a key first"'}>${icon('send', 15)} Send grant</button>${S.keys.length ? '' : '<span class="caption faint" style="margin-left:10px">Connect a key first</span>'}</div></form></div>`;
}
function membersBody() {
  const roleSel = (m) => {
    const u = U[m];
    if (u.role === 'Owner') return `<span class="badge accent">Owner</span>`;
    return `<select class="input" data-act="role" data-id="${m}" aria-label="Role for ${esc(u.name)}">${['Admin', 'Editor', 'Viewer'].map((r) => `<option ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select>`;
  };
  return `<div class="set-sec"><h2 class="title">Invite teammates</h2><p>Links expire in 7 days. The role is set when the link is made.</p>
      <div class="invite-box"><input class="input mono" readonly value="https://kiln.dev/join/k7f2-${S.linkRole.toLowerCase()}" aria-label="Invite link" id="inv-link"><select class="input" data-act="link-role" aria-label="Link role">${['Admin', 'Editor', 'Viewer'].map((r) => `<option ${S.linkRole === r ? 'selected' : ''}>${r}</option>`).join('')}</select><button class="btn primary lg" data-act="copy-link">${icon('link', 15)} Copy link</button></div>
      <form class="invite-box" data-form="invite"><input class="input" name="email" type="email" placeholder="name@company.com" required aria-label="Email to invite"><select class="input" name="role" aria-label="Invite role"><option>Editor</option><option>Viewer</option><option>Admin</option></select><button class="btn ghost lg" type="submit">${icon('mail', 15)} Send invite</button></form></div>
    <div class="set-sec"><h2 class="title">Members · ${S.members.length}</h2><div class="list">${S.members.map((m) => `<div class="li">${av(m, 'lg')}<div class="grow"><div>${esc(U[m].name)}${m === D.me ? ' <span class="faint">(you)</span>' : ''}</div><div class="sub">${esc(U[m].email)}</div></div>${roleSel(m)}${U[m].role === 'Owner' ? '' : `<button class="icon-btn" data-act="remove-member" data-id="${m}" aria-label="Remove ${esc(U[m].name)}" title="Remove">${icon('user-minus', 16)}</button>`}</div>`).join('')}</div></div>
    <div class="set-sec"><h2 class="title">Pending invites</h2>${S.invites.length ? `<div class="list">${S.invites.map((v, i) => `<div class="li"><span class="ai-av" style="background:var(--bg-elev);color:var(--text-2)">${icon('mail', 13)}</span><div class="grow"><div>${esc(v.email)}</div><div class="sub">${esc(v.role)} · sent ${esc(v.sent)}</div></div><button class="btn danger" data-act="revoke-invite" data-i="${i}">Revoke</button></div>`).join('')}</div>` : `<div class="empty card" style="padding:20px">${icon('inbox', 20)}<div>No pending invites.</div></div>`}</div>
    <div class="set-sec"><h2 class="title">Roles</h2><div class="list">${[['Owner', 'Everything, including transfer and delete'], ['Admin', 'Invite, change roles below Admin, import repos'], ['Editor', 'Edit files and 3D, prompt AI, commit'], ['Viewer', 'Read code, chat and the AI thread']].map(([r, d]) => `<div class="li" style="min-height:44px"><b style="font-weight:600;width:72px">${r}</b><span class="muted">${d}</span></div>`).join('')}</div></div>`;
}

// ---------- Layer: popovers, dialogs, toasts ----------
function toast(msg, ic = 'circle-check') {
  const t = document.createElement('div');
  t.className = 'toast'; t.innerHTML = `${icon(ic, 15)}<span>${esc(msg)}</span>`;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), 3200);
}
let lastFocus;
function closeLayer() { $('#layer').innerHTML = ''; lastFocus?.focus?.(); }
function popover(anchor, html, align = 'left') {
  lastFocus = anchor;
  const r = anchor.getBoundingClientRect();
  $('#layer').innerHTML = `<div class="pop" style="top:${r.bottom + 6}px;${align === 'right' ? `right:${innerWidth - r.right}px` : `left:${r.left}px`}">${html}</div>`;
  $('#layer .pop button, #layer .pop a')?.focus();
}
function dialog(title, body, foot = '', wide = false) {
  lastFocus = document.activeElement;
  $('#layer').innerHTML = `<div class="scrim" data-act="scrim"><div class="dialog ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="dlg-h"><h2 class="title">${esc(title)}</h2><button class="icon-btn" data-act="close" aria-label="Close">${icon('x')}</button></div><div class="dlg-b">${body}</div>${foot ? `<div class="dlg-f">${foot}</div>` : ''}</div></div>`;
  ($('#layer .dialog input:not([readonly]), #layer .dialog textarea') || $('#layer .dialog button'))?.focus();
}
function confirmDialog(title, text, okLabel, onOk) {
  dialog(title, `<p style="margin:0" class="muted">${text}</p>`, `<button class="btn ghost lg" data-act="close">Cancel</button><button class="btn danger lg" id="dlg-ok">${okLabel}</button>`);
  $('#dlg-ok').onclick = () => { closeLayer(); onOk(); };
}
function renderNotifs() {
  const n = S.notifs.filter((x) => x.unread).length;
  const el = $('#ncount'); if (el) { el.textContent = n; el.hidden = !n; }
}
function notifsHtml() {
  return `<div class="notifs"><div class="h"><span class="title">Notifications</span><button class="btn ghost" data-act="notif-read">Mark all read</button></div>
    ${S.notifs.length ? S.notifs.map((n) => `<div class="notif ${n.type}"><span class="ni">${icon(n.icon, 14)}</span><div style="flex:1"><div>${esc(n.text)}</div><time>${esc(n.time)} ago</time>${n.actions ? `<div class="acts"><button class="btn primary" data-act="n-accept" data-id="${n.id}">Accept</button><button class="btn ghost" data-act="n-decline" data-id="${n.id}">Decline</button></div>` : ''}</div></div>`).join('')
    : `<div class="empty">${icon('bell-off', 22)}<div>You’re all caught up.</div></div>`}</div>`;
}
function importDialog() {
  const repos = [['riley-moore/kiln-app', 'Updated 2h ago'], ['riley-moore/ember-engine', 'Updated yesterday'], ['studio-north/lantern-game', 'Updated 3 days ago'], ['riley-moore/dotfiles', 'Updated last month']];
  dialog('Import from GitHub', `<div class="integr">${icon('github', 18)}<span class="muted">Signed in as riley-moore</span></div>
    <input class="input" id="repo-q" placeholder="Search repositories" aria-label="Search repositories">
    <div class="list" id="repo-list">${repos.map(([r, t]) => `<label class="li" style="cursor:pointer;min-height:48px"><input type="radio" name="repo" value="${r}" style="accent-color:var(--accent)" ${r.endsWith('kiln-app') ? 'checked' : ''}><div class="grow"><div class="mono" style="font-size:12px">${r}</div><div class="sub">${t}</div></div></label>`).join('')}</div>`,
  `<button class="btn ghost lg" data-act="close">Cancel</button><button class="btn primary lg" data-act="do-import">${icon('download', 15)} Import</button>`);
  $('#repo-q').oninput = (e) => $$('#repo-list .li').forEach((l) => (l.hidden = !l.textContent.toLowerCase().includes(e.target.value.toLowerCase())));
}
function shareDialog() {
  dialog('Share Kiln Workspace', `<div class="invite-box"><input class="input mono" readonly value="https://kiln.dev/join/k7f2-${S.linkRole.toLowerCase()}" aria-label="Invite link"><select class="input" data-act="link-role" aria-label="Link role">${['Admin', 'Editor', 'Viewer'].map((r) => `<option ${S.linkRole === r ? 'selected' : ''}>${r}</option>`).join('')}</select><button class="btn primary lg" data-act="copy-link">${icon('link', 15)} Copy</button></div>
    <div class="caption faint" style="margin-top:-8px">Link expires in 7 days.</div>
    <form class="invite-box" data-form="invite"><input class="input" name="email" type="email" placeholder="Invite by email" required aria-label="Email to invite"><select class="input" name="role" aria-label="Invite role"><option>Editor</option><option>Viewer</option><option>Admin</option></select><button class="btn ghost lg" type="submit">Send</button></form>
    <div class="list">${S.members.slice(0, 5).map((m) => `<div class="li" style="min-height:48px">${av(m, '')}<div class="grow">${esc(U[m].name)}</div><span class="badge">${U[m].role}</span></div>`).join('')}</div>`,
  `<a class="btn ghost lg" href="#members">Manage members</a>`);
}

// ---------- Router ----------
function route() {
  let r = location.hash.slice(1) || 'signin';
  if (!ROUTES.has(r)) r = 'hub';
  if (r === 'members') { S.settingsTab = 'members'; r = 'prefs'; }
  S.route = r;
  const app = $('#app');
  if (r === 'signin') { app.innerHTML = signinHtml(); initSigninArt(); return; }
  if (!$('.shell')) { app.innerHTML = shellHtml(); initDivider(); renderTree(); renderTabs(); renderNotifs(); }
  closeLayer();
  const work = r === 'code' || r === 'modeler';
  $('#v-work').hidden = !work; $('#v-page').hidden = work;
  markRail();
  const side = $('#side');
  side.hidden = !work;
  if (work) {
    ensureEditor();
    if (r === 'modeler' && S.model === 'off') setModel('split');
    renderSide();
  } else M?.pause(true);
  if (r === 'code' && S.model !== 'off') M?.pause(false);
  ({ hub: renderHub, search: renderSearch, scm: renderScm, messages: renderMessages, ai: renderAiPage, prefs: renderSettings }[r])?.();
}
function markRail() {
  const k = S.route === 'prefs' ? (S.settingsTab === 'profile' ? 'profile' : 'prefs') : S.route;
  $$('.rail a').forEach((a) => a.classList.toggle('on', a.dataset.r === k));
}
function renderSide() {
  const side = $('#side');
  side.classList.toggle('closed', !S.sideOpen);
  $$('[data-act=side-tab]').forEach((b) => { b.classList.toggle('on', b.dataset.v === S.side); b.setAttribute('aria-selected', b.dataset.v === S.side); });
  if (S.sideOpen) S.side === 'chat' ? renderSideChat() : renderSideAi();
}

// ---------- Sign in ----------
function signinHtml() {
  return `<div class="signin">
    <div class="art"><canvas id="embers"></canvas><div class="copy"><div class="brand" style="margin-bottom:20px"><span class="logo" style="width:32px;height:32px;border-radius:8px">${icon('flame', 18)}</span><span class="title">Kiln</span></div>
      <h1>Code, chat and model together.</h1><p>One workspace for small game and 3D teams: live multi-cursor editing, direct messages, a shared AI everyone can see, and a lightweight 3D modeler.</p></div></div>
    <div class="form"><form class="box" data-form="signin">
      <h2>Sign in to Kiln</h2><p class="muted" style="margin:0 0 8px">Prototype: every option goes straight in.</p>
      <button type="button" class="btn ghost lg block" data-act="signin">${icon('github', 16)} Continue with GitHub</button>
      <button type="button" class="btn ghost lg block" data-act="signin"><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.9-5.5 3.9-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.3 14.6 2.3 12 2.3 6.7 2.3 2.4 6.6 2.4 12s4.3 9.7 9.6 9.7c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z"/></svg> Continue with Google</button>
      <div class="or">or</div>
      <label class="field"><span>Work email</span><input class="input" type="email" id="si-email" placeholder="you@studio.com" style="height:36px"></label>
      <button class="btn primary lg block" type="submit">Continue with email</button>
      <div class="legal">Open source under the <a href="https://opensource.org/license/mit" target="_blank" rel="noopener">MIT license</a> · <a href="#signin" data-act="toast" data-msg="Privacy policy ships with v2">Privacy</a></div>
    </form></div></div>`;
}
function initSigninArt() {
  const c = $('#embers'); if (!c) return;
  const g = c.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const P = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 2 + 0.6, v: Math.random() * 0.0015 + 0.0005, a: Math.random() }));
  const draw = () => {
    if (!c.isConnected) return;
    const w = (c.width = c.clientWidth * devicePixelRatio), h = (c.height = c.clientHeight * devicePixelRatio);
    for (const p of P) {
      if (!reduce) { p.y -= p.v; p.x += Math.sin(p.y * 20 + p.a * 6) * 0.0004; if (p.y < -0.02) { p.y = 1.02; p.x = Math.random(); } }
      g.beginPath(); g.arc(p.x * w, p.y * h, p.r * devicePixelRatio, 0, 7);
      g.fillStyle = `rgba(251,${140 + p.a * 60 | 0},60,${0.25 + p.a * 0.6 * (1 - Math.abs(p.y - 0.5))})`; g.fill();
    }
    if (!reduce) requestAnimationFrame(draw);
  };
  draw();
}

// ---------- Events ----------
const A = {
  signin: () => { location.hash = 'hub'; },
  'side-toggle': () => { S.sideOpen = !S.sideOpen; if (S.route !== 'code' && S.route !== 'modeler') location.hash = 'code'; else renderSide(); },
  'side-tab': (b) => { S.side = b.dataset.v; S.sideOpen = true; renderSide(); },
  dir: (b) => { const d = findDir(b.dataset.name); d.open = !d.open; renderTree(); },
  collapse: () => { const walk = (n) => n.forEach((x) => { if (x.type === 'dir') { x.open = false; walk(x.children); } }); walk(D.tree); renderTree(); },
  'new-file': () => { dialog('New file', `<label class="field"><span>Path</span><input class="input mono" id="nf" value="src/components/" aria-label="New file path"></label>`, `<button class="btn ghost lg" data-act="close">Cancel</button><button class="btn primary lg" id="nf-ok">Create</button>`); $('#nf-ok').onclick = () => { const p = $('#nf').value.trim(); if (!p || p.endsWith('/')) return; D.files[p] = ''; addToTree(p); closeLayer(); openFile(p); }; },
  file: (b) => openFile(b.dataset.path),
  'close-tab': (b) => { const p = b.dataset.path; const i = S.openTabs.indexOf(p); S.openTabs.splice(i, 1); if (S.active === p && S.openTabs.length) openFile(S.openTabs[Math.max(0, i - 1)]); else renderTabs(); },
  'model-open': () => { location.hash = 'modeler'; },
  'model-close': () => { setModel('off'); if (S.route === 'modeler') location.hash = 'code'; },
  mview: (b) => setModel(b.dataset.v),
  'add-menu': (b) => popover(b, `<div class="menu" role="menu">${PRIMS.map(([p, ic]) => `<button data-act="prim" data-v="${p}" role="menuitem">${icon(ic, 15)} ${p[0].toUpperCase() + p.slice(1)}</button>`).join('')}</div>`),
  prim: async (b) => { closeLayer(); (await ensureModeler()).add(b.dataset.v); },
  tmode: (b) => { $$('#tmode button').forEach((x) => x.classList.toggle('on', x === b)); M?.setMode(b.dataset.v === 'select' ? 'translate' : b.dataset.v); },
  snap: (b) => { const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); b.classList.toggle('on', on); M?.setSnap(on); },
  space: (b) => { b.parentNode.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); M?.setSpace(b.dataset.v); },
  'm-undo': () => { if (hist.past.length < 2) return; hist.future.push(hist.past.pop()); hist.restoring = true; M.restore(hist.past.at(-1)); hist.restoring = false; renderOutliner(); renderProps(); },
  'm-redo': () => { const n = hist.future.pop(); if (!n) return; hist.past.push(n); hist.restoring = true; M.restore(n); hist.restoring = false; renderOutliner(); renderProps(); },
  osel: (b) => M.select(M.objects[b.dataset.i]),
  ovis: (b, e) => { e.stopPropagation(); const o = M.objects[b.dataset.i]; M.setVisible(o, !o.visible); renderOutliner(); },
  olock: (b, e) => { e.stopPropagation(); const o = M.objects[b.dataset.i]; M.setLocked(o, !o.userData.locked); renderOutliner(); },
  odel: () => M.remove(),
  preset: (b) => M.setPreset(M.selected, b.dataset.v),
  color: (b) => { M.setColor(M.selected, b.dataset.v); renderProps(); },
  drawer: (b) => { const d = $('#drawer'); d.classList.toggle('closed'); b.setAttribute('aria-expanded', !d.classList.contains('closed')); b.innerHTML = icon(d.classList.contains('closed') ? 'chevron-up' : 'chevron-down', 15); },
  asset: (b) => loadAsset(b.dataset.id),
  'save-asset': async () => {
    const m = await ensureModeler();
    if (!m.objects.length) return toast('Add something to the scene first', 'info');
    dialog('Save to asset library', `<label class="field"><span>Name</span><input class="input" id="an" value="My model" aria-label="Asset name"></label><div class="caption faint">Saves every object in the scene as one asset.</div>`, `<button class="btn ghost lg" data-act="close">Cancel</button><button class="btn primary lg" id="an-ok">Save</button>`);
    $('#an-ok').onclick = () => { const name = $('#an').value.trim() || 'Untitled'; S.assets.unshift({ id: 'a' + Date.now(), name, parts: [['cube', '#fff']], scene: m.serialize(), thumb: m.thumbnail() }); closeLayer(); renderAssets(); toast(`${name} saved to the library`); };
  },
  'add-project': async () => {
    const m = await ensureModeler();
    if (!m.objects.length) return toast('Add something to the scene first', 'info');
    const buf = await m.exportGlb();
    let n = 1; while (findFile(`src/scene/model-${n}.glb`)) n++;
    const p = `src/scene/model-${n}.glb`;
    addToTree(p, true); S.added.add(p);
    S.changes.push({ path: p, status: 'A', add: 1, del: 0 });
    findDir('scene').open = findDir('src').open = true;
    renderTree();
    toast(`Exported ${p} (${(buf.byteLength / 1024).toFixed(1)} KB) into the project`);
  },
  dm: (b) => { S.dm = b.dataset.id; conv(S.dm).unread = 0; refreshChat(); },
  'dm-go': (b) => { S.dm = b.dataset.id; location.hash = 'messages'; },
  'dm-new': () => toast('Group chats and channels arrive in v2', 'info'),
  snip: (b) => { const f = b.closest('form'); f.classList.toggle('snip'); b.classList.toggle('on'); f.t.placeholder = f.classList.contains('snip') ? 'Paste a code snippet' : `Message ${first(f.dataset.to)}`; f.t.focus(); },
  copy: async (b) => { try { await navigator.clipboard.writeText(b.dataset.code); toast('Copied'); } catch { toast('Copy is blocked here, select the text instead', 'info'); } },
  'ai-src': () => {},
  'ai-chip': (b) => askAi(b.textContent),
  'ai-open': (b) => { const m = S.ai[b.dataset.i]; openFile(m.edit.file).then(() => m.res?.highlight()); },
  'ai-diff': async (b) => {
    const m = S.ai[b.dataset.i];
    const e = await ensureEditor();
    const after = m.res ? m.res.after : e.modelFor(m.edit.file).getValue();
    const before = m.res ? m.res.before : after.replace("const [open, setOpen] = useState<string[]>(JSON.parse(localStorage.getItem('open') ?? '[]'));\n", '');
    dialog(`AI edit · ${m.edit.file.split('/').pop()}`, `<div style="height:360px;border:1px solid var(--border);border-radius:6px;overflow:hidden" id="ai-diff"></div>`, `<button class="btn ghost lg" data-act="close">Close</button>`, true);
    e.diffEditor($('#ai-diff'), before, after, 'typescript');
  },
  'ai-undo': (b) => { const m = S.ai[b.dataset.i]; m.res.undo(); m.undone = true; S.modified.delete(m.edit.file); S.changes = S.changes.filter((c) => !(c.path === m.edit.file && c.add === 3)); refreshAi(); if (S.route === 'code' || S.route === 'modeler') { renderTabs(); renderTree(); } toast('AI edit undone'); },
  'open-project': () => openFile('src/App.tsx'),
  'proj-settings': (b, e) => { e.stopPropagation(); location.hash = 'members'; },
  import: () => importDialog(),
  'do-import': () => { const r = $('input[name=repo]:checked')?.value; closeLayer(); toast(`Imported ${r} (simulated)`); },
  'scm-sel': (b) => { S.scmSel = b.dataset.path; renderScm(); },
  commit: () => { const msg = $('#cmsg').value.trim() || 'Update from Kiln'; const n = S.changes.length; S.changes = []; S.modified.clear(); S.added.clear(); S.scmSel = null; renderScm(); renderTree(); renderTabs(); toast(`Committed ${n} files and pushed: “${msg}”`); },
  'set-tab': (b) => { S.settingsTab = b.dataset.v; renderSettings(); markRail(); },
  'key-remove': (b) => confirmDialog('Remove API key?', 'Everyone you granted access through this key will lose it immediately.', 'Remove key', () => { S.keys.splice(b.dataset.i, 1); S.grants = []; S.sources = S.sources.filter((s) => !s.own); if (!src()) S.source = S.sources[0]?.id; renderSettings(); toast('Key removed and grants revoked'); }),
  'grant-revoke': (b) => confirmDialog('Revoke access?', `${esc(U[S.grants[b.dataset.i].who].name)} will no longer be able to use your key.`, 'Revoke', () => { S.grants.splice(b.dataset.i, 1); renderSettings(); toast('Access revoked'); }),
  role: () => {},
  'link-role': () => {},
  'copy-link': async () => {
    const v = $('[aria-label="Invite link"]').value;
    try { await navigator.clipboard.writeText(v); } catch { /* clipboard may be blocked in a frame; the simulated join still runs */ }
    toast(`Invite link copied · joins as ${S.linkRole}`);
    if (!U.casey) setTimeout(() => {
      U.casey = { id: 'casey', name: 'Casey Ortiz', role: S.linkRole, title: 'Gameplay Engineer', email: 'casey@studio.io', color: '#22D3EE', online: true };
      S.members.push('casey'); S.invites = S.invites.filter((i) => i.email !== 'casey@studio.io');
      S.notifs.unshift({ id: 'n' + Date.now(), type: 'role', icon: 'user-plus', text: `Casey Ortiz joined with your invite link as ${S.linkRole}`, time: 'just now', unread: true });
      renderNotifs(); toast(`Casey Ortiz joined as ${S.linkRole}`, 'user-plus');
      if (S.route === 'prefs' && S.settingsTab === 'members') renderSettings();
    }, 2500);
  },
  'remove-member': (b) => { const id = b.dataset.id; confirmDialog(`Remove ${U[id].name}?`, 'They lose access to this workspace right away. Their commits and messages stay.', 'Remove', () => { S.members = S.members.filter((m) => m !== id); renderSettings(); toast(`${U[id].name} removed`); }); },
  'revoke-invite': (b) => { const v = S.invites.splice(b.dataset.i, 1)[0]; renderSettings(); toast(`Invite to ${v.email} revoked`); },
  share: () => shareDialog(),
  notifs: (b) => { popover(b, notifsHtml(), 'right'); },
  'notif-read': () => { S.notifs.forEach((n) => (n.unread = false)); renderNotifs(); $('#layer .pop').innerHTML = notifsHtml(); },
  'n-accept': (b) => { const n = S.notifs.find((x) => x.id === b.dataset.id); n.actions = false; n.unread = false; n.text = 'You accepted Alex’s Claude access (Anthropic API), up to $15 a month.'; S.sources.push({ id: 'alex-15', label: 'Alex’s key · Claude, $15 cap', used: 0, cap: 15 }); renderNotifs(); $('#layer .pop').innerHTML = notifsHtml(); refreshAi(); toast('Access accepted. Pick it in the AI panel.'); },
  'n-decline': (b) => { S.notifs = S.notifs.filter((x) => x.id !== b.dataset.id); renderNotifs(); $('#layer .pop').innerHTML = notifsHtml(); },
  'ws-menu': (b) => popover(b, `<div class="menu" role="menu">${D.projects.map((p, i) => `<button role="menuitem" data-act="open-project">${icon(p.icon, 15)} ${esc(p.name)}${i === 0 ? `<span style="margin-left:auto">${icon('check', 14)}</span>` : ''}</button>`).join('')}<hr><button role="menuitem" data-act="go" data-v="hub">${icon('layout-grid', 15)} All projects</button><button role="menuitem" data-act="go" data-v="signin">${icon('log-out', 15)} Sign out</button></div>`),
  go: (b) => { closeLayer(); location.hash = b.dataset.v; },
  toast: (b) => toast(b.dataset.msg, 'info'),
  close: () => closeLayer(),
  scrim: (b, e) => { if (e.target === b) closeLayer(); },
};
function addToTree(path, model = false) {
  const parts = path.split('/');
  let nodes = D.tree;
  for (const dir of parts.slice(0, -1)) {
    let d = nodes.find((n) => n.type === 'dir' && n.name === dir);
    if (!d) { d = { name: dir, type: 'dir', open: true, children: [] }; nodes.push(d); }
    d.open = true; nodes = d.children;
  }
  if (!nodes.find((n) => n.path === path)) nodes.push({ name: parts.at(-1), type: 'file', path, model });
  renderTree();
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (b && b.tagName !== 'SELECT' && A[b.dataset.act]) { if (b.tagName === 'A' && !b.getAttribute('href')) e.preventDefault(); A[b.dataset.act](b, e); }
  else if (!e.target.closest('.pop') && $('#layer .pop')) closeLayer();
  const tabLink = e.target.closest('a[data-tab]');
  if (tabLink) S.settingsTab = tabLink.dataset.tab;
  else if (e.target.closest('a[href="#prefs"]') && S.route !== 'prefs') S.settingsTab = 'profile';
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#layer').innerHTML) { closeLayer(); return; }
  if (e.key === 'Enter' && e.target.matches('[role=button]')) { e.target.click(); return; }
  if (e.key === 'Enter' && !e.shiftKey && e.target.matches('.composer textarea')) { e.preventDefault(); e.target.form.requestSubmit(); return; }
  // modeler shortcuts when the viewport (or modeler chrome) has focus
  if (M && e.target.closest?.('#modeler') && !e.target.matches('input, textarea, select')) {
    const k = e.key.toLowerCase();
    const map = { q: 'select', w: 'translate', e: 'rotate', r: 'scale' };
    if (map[k] && !e.ctrlKey && !e.metaKey) { $(`#tmode [data-v=${map[k]}]`).click(); }
    if ((k === 'delete' || k === 'backspace') && M.selected) M.remove();
    if (k === 'z' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); A[e.shiftKey ? 'm-redo' : 'm-undo'](); }
  }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.act === 'role') {
    const id = t.dataset.id; U[id].role = t.value;
    S.notifs.unshift({ id: 'n' + Date.now(), type: 'role', icon: 'shield', text: `${U[id].name}’s role changed to ${t.value}`, time: 'just now', unread: false });
    toast(`${U[id].name} is now ${t.value === 'Admin' ? 'an' : 'a'} ${t.value}`);
  }
  if (t.dataset.act === 'link-role') { S.linkRole = t.value; $$('[aria-label="Invite link"]').forEach((i) => (i.value = `https://kiln.dev/join/k7f2-${t.value.toLowerCase()}`)); $$('[data-act=link-role]').forEach((s) => (s.value = t.value)); }
  if (t.dataset.act === 'ai-src') { S.source = t.value; refreshAi(); }
  if (t.id === 'asset-q') renderAssets();
  if (t.dataset.prop && M?.selected) applyProp(t, true);
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'asset-q') renderAssets();
  if (t.dataset.prop && M?.selected && (t.type === 'range' || t.type === 'color')) applyProp(t, false);
  if (t.matches('.composer textarea')) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 140) + 'px'; }
});
function applyProp(t, commit) {
  const o = M.selected, k = t.dataset.prop;
  if (k === 'name') { o.name = t.value || o.name; renderOutliner(); return; }
  if (k === 'color') { o.material.color.set(t.value); if (commit) { M.setColor(o, t.value); renderProps(); } return; }
  if (k === 'roughness' || k === 'metalness') { M.setMat(o, k, +t.value); t.nextElementSibling.textContent = fx(+t.value); return; }
  const v = parseFloat(t.value); if (Number.isNaN(v)) { renderProps(); return; }
  o[k][t.dataset.axis] = k === 'rotation' ? (v * Math.PI) / 180 : v;
  if (commit) hist.past.push(M.serialize());
}
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target, kind = f.dataset.form;
  if (kind === 'signin') { location.hash = 'hub'; return; }
  if (kind === 'dm') { const v = f.t.value.trim(); if (!v) return; sendDm(f.dataset.to, v, f.classList.contains('snip')); return; }
  if (kind === 'ai') { const v = f.t.value.trim(); if (!v) return; askAi(v); return; }
  if (kind === 'invite') {
    const email = f.email.value.trim();
    S.invites.push({ email, role: f.role.value, sent: 'just now' });
    f.reset(); toast(`Invite sent to ${email} as ${S.invites.at(-1).role}`, 'mail');
    if (S.route === 'prefs') renderSettings();
    return;
  }
  if (kind === 'key') {
    const k = f.key.value.trim();
    if (k.length < 8) { toast('That key looks too short', 'triangle-alert'); return; }
    const provider = f.provider.value;
    S.keys.push({ provider, masked: k.slice(0, 6) + '••••••••' + k.slice(-4) });
    S.sources.unshift({ id: 'own-' + S.keys.length, label: `Your key · ${provider}`, used: 0, cap: 100, own: true });
    renderSettings(); toast(`${provider} key connected. It stays masked.`);
    return;
  }
  if (kind === 'grant') {
    const who = f.who.value, cap = +f.cap.value;
    S.grants.push({ who, cap, used: 0, model: f.model.value, status: 'Invited' });
    renderSettings(); toast(`${U[who].name} was notified: access up to $${cap} a month`, 'send');
    setTimeout(() => { const g = S.grants.find((x) => x.who === who); if (g) { g.status = 'Accepted'; g.used = cap * 0.12; if (S.route === 'prefs' && S.settingsTab === 'ai') renderSettings(); toast(`${U[who].name} accepted your AI grant`, 'circle-check'); } }, 3000);
  }
});
// drag assets into the viewport
document.addEventListener('dragstart', (e) => { const a = e.target.closest?.('.asset'); if (a) e.dataTransfer.setData('text/kiln-asset', a.dataset.id); });
document.addEventListener('dragover', (e) => { if (e.target.closest?.('#viewport')) e.preventDefault(); });
document.addEventListener('drop', (e) => { const id = e.dataTransfer.getData('text/kiln-asset'); if (id && e.target.closest('#viewport')) { e.preventDefault(); loadAsset(id); } });

addEventListener('hashchange', route);
route();
