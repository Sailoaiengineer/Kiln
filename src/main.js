import './style.css';
import '@vscode/codicons/dist/codicon.css';
import './icons.css';
import './theme.js';
import { icon } from './icons.js';
import { getCommand, keyLabel, listCommands, registerCommand, registerCommands, runCommand } from './shell/commands.js';
import { brandMark, brandWatermark } from './brand.js';
import { languageForPath } from './languages/registry.js';
import { api, get, post, patch, put, del, getToken, setToken } from './api.js';
import * as rt from './realtime.js';
import * as auth from './auth.js';
import { openDoc, setLocalUser } from './sync/provider.js';
import { filesMap, listTree, createFile, renameFile, deleteFile, observeFiles, checkPath } from './sync/files.js';
import { createChatStore } from './chat/store.js';
import { mountChatSidebar } from './chat/sidebar.js';
import { mountChannelView } from './chat/messages.js';
import { mountThread } from './chat/thread.js';
import { mountRunPanel } from './run/run-panel.js';
import { mountPreview } from './run/preview.js';
import { renderAiThread } from './ai/panel.js';
import { mountBgRuns } from './ai/runs.js';
import { createExtensionHost } from './extensions/host.js';
import { BUILTIN_EXTENSIONS } from './extensions/builtins.js';
import { mountExtensionsPanel } from './extensions/panel.js';
import './extensions/extensions.css';
import './shell/shell.css';
import { mountMenuBar } from './shell/menubar.js';
import { initKeybindings, IS_MAC } from './shell/keybindings.js';
import { statusBarHtml, initStatusBar, setProject, setOnline, setCursor } from './shell/statusbar.js';
import { initSideSash } from './shell/layout.js';
import { upsertJob, summarizeRuns } from './ai/runs-model.js';
import { PROVIDERS, providerChoices, keyNeeded, modelLines } from './ai/model-catalog.js';
import { renderScmPage } from './scm/scm-page.js';
import { searchFiles, previewOf, replaceInText, changeSpan } from './search-model.js';
import './search-view.css';
import { openImportDialog } from './scm/import-dialog.js';
import { mountHistory } from './history/panel.js';
import { desktopSignIn, startDesktopSignIn, cancelDesktopSignIn, showSignInSetup } from './account/oauth-desktop.js';
import { initEmail, emailActions, emailSubmit, emailStatusHtml, handleEmailLink, noteAccount, loadAccount, noticeHtml, clearNotice } from './account/email.js';
import { takeEmailLink } from './account/email-model.js';
import { initPalette, openPalette, registerPaletteCommands } from './shell/palette.js';
import { getTheme, setTheme, THEMES } from './theme.js';
import { PERSONAL_MSG, PERSONAL_CHAT_MSG, projectLabel, sortProjects, pickStartProject } from './solo.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = (n) => String(n || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const nowTime = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// ---------- Data from the server ----------
// D mirrors /api/bootstrap; U is the users map (id -> { name, role, color, online, ... }) for the open project.
const D = { me: null, users: {}, projects: [], activity: [], notifications: [] };
let U = D.users;
const ME = () => U[D.me] ?? { id: D.me, name: 'You', color: '#F97316', role: 'Viewer' };
const userOf = (id) => U[id] ?? { id, name: 'Former member', color: '#64748B', role: null, title: '', email: '' };
const first = (id) => userOf(id).name.split(' ')[0];
const av = (id, cls = '', pres = true) => { const u = userOf(id); return `<span class="av ${cls}" style="background:${esc(u.color)}" title="${esc(u.name)}">${esc(initials(u.name))}${pres && u.online ? '<i class="pres"></i>' : ''}</span>`; };
const canEdit = () => ['Owner', 'Admin', 'Editor'].includes(ME().role);
const isAdmin = () => ['Owner', 'Admin'].includes(ME().role);
const project = () => D.projects.find((p) => p.id === S.project);
const isPersonal = () => !!project()?.personal;
const projectName = () => (project() ? projectLabel(project()) : null);

// ---------- App state ----------
const S = {
  route: 'signin',
  project: null,
  openDirs: new Set(), openTabs: [], active: null,
  side: 'chat', sideOpen: true, leftPane: 'explorer', aiExtTab: 'chat', aiLiveFollow: true,
  model: 'off', pane: '3d', splitW: null, // model: off | split | full; pane: 3d | preview
  settingsTab: 'profile',
  keys: [], grants: { given: [], received: [] }, sources: [], source: null, models: [], ollama: false, aiModel: null,
  notifs: [], members: [], invites: [], linkRole: 'Editor', lastInvite: null,
  libAssets: [], online: [],
};
const STARTERS = [
  { id: 'lantern', name: 'Lantern', parts: [['cylinder', '#F97316'], ['torus', '#94A3B8']] },
  { id: 'crate', name: 'Crate', parts: [['cube', '#B45309']] },
  { id: 'rock', name: 'Rock', parts: [['sphere', '#64748B']] },
  { id: 'cone-tree', name: 'Pine', parts: [['cone', '#22C55E']] },
];

// Per-project live connections, torn down when switching projects.
let P = null; // { id, proj: handle of project doc, scene: handle|null, chat, offs: [] }

// ---------- Rail & routes ----------
const RAIL = [
  ['code', 'files', 'Explorer'], ['search', 'search', 'Search'], ['scm', 'git-branch', 'Source Control'], ['extensions', 'blocks', 'Extensions'],
  ['modeler', 'box', '3D Modeler'], ['ai', 'sparkles', 'Kiln AI'], ['messages', 'message-square', 'Chat'], ['hub', 'layout-grid', 'Projects'],
];
const ROUTES = new Set(['signin', 'hub', 'code', 'search', 'scm', 'modeler', 'ai', 'extensions', 'messages', 'prefs', 'members']);
const NEEDS_PROJECT = new Set(['code', 'search', 'scm', 'modeler', 'ai', 'extensions', 'messages', 'members']);

// VS Code-style shell. Slots (stable ids other modules rely on):
// #titlebar (.tb-left #tb-menu, .tb-center #tb-command, .tb-right #online)
// .rail#activitybar | aside#sidebar (#sidebar-title, views #explorer-pane #view-search #view-scm #ai-ext #ext-pane #view-chat)
// main#main (#verify-banner, #v-work editor area, #v-page page editor, #panel bottom panel) | aside#side secondary side bar
// footer#statusbar (#sb-left, #sb-right)
function shellHtml() {
  return `
  <div class="shell" id="shell">
    <header class="titlebar topbar" id="titlebar">
      <div class="tb-left">
        <button class="tb-logo brand" data-act="ws-menu" aria-haspopup="menu" title="Kiln" id="tb-logo">${brandMark(16)}</button>
        <nav class="tb-menu" id="tb-menu" aria-label="Application menu"></nav>
      </div>
      <div class="tb-center">
        <button class="tb-command ws-switch" data-act="command-center" aria-haspopup="menu" id="ws-name" title="Search and run commands">${icon('search', 14)}<span>Kiln</span></button>
      </div>
      <div class="tb-right right">
        <div class="center" id="online"></div>
        <button class="btn ghost tb-share" data-act="share" title="Share this project">${icon('user-plus', 14)} Share</button>
        <button class="icon-btn" data-cmd="workbench.action.toggleSidebarVisibility" aria-label="Toggle primary side bar" title="Toggle Primary Side Bar (Ctrl+B)">${icon('layout-sidebar-left')}</button>
        <button class="icon-btn" data-cmd="workbench.action.togglePanel" aria-label="Toggle panel" title="Toggle Panel">${icon('layout-panel')}</button>
        <button class="icon-btn" data-cmd="workbench.action.toggleAuxiliaryBar" aria-label="Toggle secondary side bar" title="Toggle Secondary Side Bar (Ctrl+Alt+B)">${icon('layout-sidebar-right')}</button>
        <button class="icon-btn" data-act="notifs" aria-label="Notifications" id="bell">${icon('bell')}<span class="notif-count" id="ncount" hidden></span></button>
      </div>
    </header>
    <nav class="rail activitybar" id="activitybar" aria-label="Main">
      ${RAIL.map(([r, ic, t]) => `<a href="#${r}" data-r="${r}" aria-label="${t}">${icon(ic, 24)}<span class="tip">${t}</span>${r === 'messages' ? '<span class="rail-badge" id="chat-badge" hidden></span>' : r === 'ai' ? '<span class="runs-dot rail-runs-dot" id="runs-dot-rail" hidden></span>' : ''}</a>`).join('')}
      <div id="rail-ext-panels"></div>
      <span class="sp"></span>
      <a href="#prefs" data-r="profile" data-tab="profile" aria-label="Accounts" id="rail-me">${av(D.me, 'sm', false)}<span class="tip">Accounts</span></a>
      <a href="#prefs" data-r="prefs" aria-label="Manage">${icon('settings', 24)}<span class="tip">Manage</span></a>
    </nav>
    <aside class="sidebar" id="sidebar" aria-label="Primary side bar">
      ${sidebarViewsHtml()}
    </aside>
    <div class="sash sash-side" id="sash-side" role="separator" aria-orientation="vertical" aria-label="Resize side bar" tabindex="0"></div>
    <main class="main" id="main">
      <div id="verify-banner"></div>
      <section id="v-work" hidden>${workspaceHtml()}</section>
      <section id="v-page" hidden></section>
      <div class="panel bottom-panel" id="panel" hidden></div>
    </main>
    <aside class="side auxbar" id="side" aria-label="Team chat">
      <div class="panel-head">
        <span class="side-title">${icon('message-square', 14)} TEAM CHAT</span>
        <span style="margin-left:auto;display:flex;gap:2px">
          <a class="icon-btn" href="#messages" aria-label="Open team chat in editor" title="Open Team Chat">${icon('maximize-2', 14)}</a>
          <button class="icon-btn" data-act="side-toggle" aria-label="Close team chat" title="Close">${icon('x', 14)}</button>
        </span>
      </div>
      <div class="side-body" id="side-body"></div>
    </aside>
    <footer class="statusbar" id="statusbar">${statusBarHtml()}</footer>
  </div>
  <div id="layer"></div><div class="toasts" id="toasts" role="status" aria-live="polite"></div>`;
}

// Primary side bar views. renderLeftPane() shows exactly one, by S.leftPane.
function sidebarViewsHtml() {
  return `
    <div class="explorer sb-view" id="explorer-pane">
      <div class="panel-head"><span>EXPLORER</span><span style="margin-left:auto;display:flex">
        <button class="icon-btn" data-act="explorer-more" aria-label="Explorer actions" title="More Actions...">${icon('ellipsis', 16)}</button></span></div>
      <div class="tree" id="tree" role="tree" aria-label="Explorer"></div>
    </div>
    <div class="sb-view" id="view-search" hidden></div>
    <div class="sb-view" id="view-scm" hidden data-own-events></div>
    <aside class="ai-ext sb-view" id="ai-ext" aria-label="Kiln AI" hidden>
      <div class="panel-head ai-view-head">
        <span class="ai-view-title">Kiln AI</span>
        <div class="ai-view-tabs" role="tablist" aria-label="Kiln AI views">
          <button data-act="ai-ext-tab" data-v="chat" role="tab" aria-selected="false">Agent</button>
          <button data-act="ai-ext-tab" data-v="runs" role="tab" aria-selected="false">Runs<span class="runs-dot" id="runs-dot" hidden></span></button>
        </div>
        <span class="ai-view-acts">
          <button class="icon-btn" data-act="ai-ext-new" aria-label="New chat" title="New chat">${icon('add', 16)}</button>
          <button class="icon-btn" data-act="ai-ext-history" aria-label="Version history" title="Version history">${icon('history', 16)}</button>
          <button class="icon-btn" data-act="ai-ext-more" aria-label="AI settings" title="AI settings">${icon('ellipsis', 16)}</button>
          <button class="icon-btn" data-act="ai-ext-close" aria-label="Back to Explorer" title="Back to Explorer">${icon('x', 14)}</button>
        </span>
      </div>
      <div class="ai-ext-body" id="ai-ext-body"></div>
    </aside>
    <aside class="ai-ext sb-view" id="ext-pane" aria-label="Extensions" hidden>
      <div class="panel-head"><span class="ai-ext-title" id="ext-pane-title">${icon('blocks', 14)} EXTENSIONS</span><button class="icon-btn" data-act="ai-ext-close" aria-label="Back to Explorer" title="Back to Explorer" style="margin-left:auto">${icon('x', 14)}</button></div>
      <div class="ai-ext-body" id="ext-pane-body" data-own-events></div>
    </aside>
    <div class="sb-view chat-col" id="view-chat" hidden></div>`;
}

function renderOnline() {
  const el = $('#online'); if (!el) return;
  const others = S.online.filter((id) => id !== D.me);
  el.innerHTML = project() ? `<span class="stack">${others.slice(0, 4).map((i) => av(i, 'sm', false)).join('')}</span>` : '';
  el.title = others.length ? `${others.length} collaborator${others.length > 1 ? 's' : ''} online` : 'Only you here';
  $('#ws-name').innerHTML = `${icon('search', 14)}<span>${esc(projectName() ?? 'Kiln')}</span>`;
  setProject(projectName()); setOnline(others.length);
}

// ---------- Workspace: explorer + editor + modeler/preview ----------
function workspaceHtml() {
  return `<div class="workspace nomodel" id="ws">
    <div class="editor-col" id="editor-col">
      <div class="tabs" id="tabs" role="tablist"></div>
      <div class="editor-stage">
        <div class="bg3d-stage" id="bg3d"></div>
        <div class="crumbs" id="crumbs"></div>
        <div class="ai-live-banner" id="ai-live-banner" hidden><span class="pulse"></span><span id="ai-live-text">Kiln AI is writing…</span><button class="ai-live-follow on" id="ai-live-follow" data-act="ai-live-follow" title="Auto-follow live cursor">Follow</button></div>
        <div class="monaco-host" id="monaco">${emptyHtml()}</div>
      </div>
    </div>
    <div class="divider" id="divider" role="separator" aria-orientation="vertical" aria-label="Resize side pane" tabindex="0"></div>
    <div class="modeler" id="modeler"><div class="m-pane" id="m-3d">${modelerHtml()}</div><div class="m-pane" id="m-prev" hidden></div></div>
  </div>`;
}

const fileIcon = (n) => {
  const l = languageForPath(n);
  return icon(l.icon, 16, `fi ${l.color}`);
};
const tree = () => (P ? listTree(P.proj.doc) : []);
// Collapsible explorer sections (Open Editors, project files).
const expOpen = { editors: true, tree: true };
// Other members' open files by path, from the project's awareness states.
function viewersByPath() {
  const m = new Map();
  if (!P) return m;
  const aw = P.proj.awareness;
  for (const [cid, st] of aw.getStates()) {
    if (cid === aw.clientID || !st.file || !st.user?.id || st.user.id === D.me) continue;
    const ids = m.get(st.file) ?? [];
    if (!ids.includes(st.user.id)) ids.push(st.user.id);
    m.set(st.file, ids);
  }
  return m;
}
const presenceDots = (ids) => ids?.length ? `<span class="pdots" aria-hidden="true">${ids.slice(0, 3).map((id) => `<i style="background:${esc(userOf(id).color)}"></i>`).join('')}</span>` : '';
function renderTree() {
  const host = $('#tree'); if (!host) return;
  const viewers = viewersByPath();
  const sec = (key, title, acts = '') => `<div class="sec-head" role="button" tabindex="0" data-act="exp-sec" data-v="${key}" aria-expanded="${expOpen[key]}"><span class="chev-s">${icon(expOpen[key] ? 'chevron-down' : 'chevron-right', 16)}</span><span class="sec-title">${esc(title)}</span><span class="sec-acts">${acts}</span></div>`;
  // One vertical guide per ancestor level, centred under that level's chevron.
  const guides = (depth) => Array.from({ length: depth }, (_, k) => `<i class="ig" style="left:${16 + k * 8}px"></i>`).join('');
  const editors = S.openTabs.map((p) => {
    const n = p.split('/').pop(), dir = p.slice(0, Math.max(0, p.length - n.length - 1));
    return `<div class="row-wrap ed-row"><button class="row ${p === S.active ? 'sel' : ''}" style="padding-left:24px" data-act="file" data-path="${esc(p)}" role="treeitem" title="${esc(p)}">${fileIcon(n)}<span class="nm">${esc(n)}</span>${dir ? `<span class="dir-hint">${esc(dir)}</span>` : ''}</button><button class="icon-btn row-close" data-act="close-tab" data-path="${esc(p)}" aria-label="Close ${esc(n)}" title="Close">${icon('x', 14)}</button></div>`;
  }).join('');
  const rows = [];
  const walk = (nodes, depth) => nodes.forEach((n) => {
    if (n.type === 'dir') {
      const open = S.openDirs.has(n.path);
      rows.push(`<button class="row ${open ? 'open' : ''}" style="padding-left:${8 + depth * 8}px" data-act="dir" data-path="${esc(n.path)}" role="treeitem" aria-expanded="${open}">${guides(depth)}${icon(open ? 'chevron-down' : 'chevron-right', 16, 'chev')}${icon(open ? 'folder-open' : 'folder', 16, 'fi dir')}<span class="nm">${esc(n.name)}</span></button>`);
      if (open) walk(n.children, depth + 1);
    } else {
      rows.push(`<div class="row-wrap"><button class="row ${S.active === n.path ? 'sel' : ''}" style="padding-left:${24 + depth * 8}px" data-act="file" data-path="${esc(n.path)}" role="treeitem">${guides(depth)}${fileIcon(n.name)}<span class="nm">${esc(n.name)}</span>${presenceDots(viewers.get(n.path))}</button>${canEdit() ? `<button class="icon-btn row-menu" data-act="file-menu" data-path="${esc(n.path)}" aria-label="Actions for ${esc(n.name)}" title="Rename or delete">${icon('ellipsis', 14)}</button>` : ''}</div>`);
    }
  });
  walk(tree(), 0);
  const body = rows.join('') || `<div class="empty" style="padding:24px 12px"><span class="caption">${P ? 'No files yet' : 'Open a project'}</span></div>`;
  const editorActs = S.openTabs.length ? `<button class="icon-btn" data-act="close-all" aria-label="Close All Editors" title="Close All Editors">${icon('x', 16)}</button>` : '';
  const treeActs = `<button class="icon-btn" data-act="new-file" aria-label="New File" title="New File">${icon('file-plus', 16)}</button><button class="icon-btn" data-act="collapse" aria-label="Collapse Folders in Explorer" title="Collapse Folders in Explorer">${icon('copy-minus', 16)}</button>`;
  host.innerHTML = sec('editors', 'Open Editors', editorActs) + (expOpen.editors ? editors : '') + sec('tree', projectName() ?? 'Project', treeActs) + (expOpen.tree ? body : '');
}

// Shown when no file is open: VS Code-style watermark, shortcut list, and two quiet actions.
const EMPTY_KEYS = [['Show All Commands', 'Ctrl+Shift+P'], ['Go to File', 'Ctrl+P'], ['Find in Files', 'Ctrl+Shift+F'], ['Toggle Terminal', 'Ctrl+`'], ['Open Chat', 'Ctrl+Shift+C'], ['Kiln AI', 'Ctrl+Shift+A']];
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
const keyCaps = (keys) => keys.split('+').map((k) => `<kbd>${({ Ctrl: MAC ? '⌘' : 'Ctrl', Shift: MAC ? '⇧' : 'Shift' })[k] ?? esc(k)}</kbd>`).join('');
const emptyHtml = () => `<div class="ed-empty" id="ed-empty">
  <div class="ed-logo">${brandWatermark(240)}</div>
  <dl class="ed-keys">${EMPTY_KEYS.map(([t, k]) => `<div><dt>${esc(t)}</dt><dd>${keyCaps(k)}</dd></div>`).join('')}</dl>
  <div class="ed-links"><button data-act="new-file">New file</button><button data-act="model-open">Open 3D Modeler</button></div>
</div>`;
function showEmpty() { const host = $('#monaco'); if (host && !$('#ed-empty')) host.insertAdjacentHTML('afterbegin', emptyHtml()); }

function renderTabs() {
  const el = $('#tabs'); if (!el) return;
  el.innerHTML = S.openTabs.map((p) => {
    const n = p.split('/').pop(), on = p === S.active;
    return `<div class="tab ${on ? 'on' : ''}" role="tab" aria-selected="${on}" data-path="${esc(p)}" title="${esc(p)}"><button data-act="file" data-path="${esc(p)}">${fileIcon(n)}<span class="tab-name">${esc(n)}</span></button><button class="x" data-act="close-tab" data-path="${esc(p)}" aria-label="Close ${esc(n)}" title="Close">${icon('x', 16)}</button></div>`;
  }).join('') + `<div class="tab-tools">` +
    `<button class="icon-btn" data-act="history-open" title="File history" aria-label="File history">${icon('history', 16)}</button>` +
    `<button class="icon-btn" data-act="run-toggle" title="Run panel" aria-label="Run panel">${icon('play', 16)}</button>` +
    `<button class="icon-btn" data-act="preview-open" title="Open Preview" aria-label="Open Preview">${icon('monitor', 16)}</button>` +
    `<button class="icon-btn" data-act="model-open" title="Open 3D" aria-label="Open 3D">${icon('package', 16)}</button>` +
    `<button class="icon-btn" data-act="editor-more" title="More Actions..." aria-label="More Actions">${icon('ellipsis', 16)}</button></div>`;
  // Middle-click closes a tab, as in VS Code. mousedown stops the browser's auto-scroll on it.
  el.onmousedown = (e) => { if (e.button === 1 && e.target.closest('.tab')) e.preventDefault(); };
  el.onauxclick = (e) => { const t = e.target.closest('.tab'); if (e.button === 1 && t) closeTab(t.dataset.path); };
  renderCrumbs();
}
// Awareness fires on every cursor move: re-draw the tree only when who-has-what-open changed.
let viewerSig = '';
function syncViewers() {
  const sig = JSON.stringify([...viewersByPath()]);
  if (sig !== viewerSig) { viewerSig = sig; renderTree(); }
  renderCrumbs();
}
// Path segments under the tabs, plus who else has this file open (small avatars at the right).
function renderCrumbs() {
  const el = $('#crumbs'); if (!el) return;
  if (!S.active) { el.innerHTML = ''; return; }
  const here = viewersByPath().get(S.active) ?? [];
  const parts = S.active.split('/');
  el.innerHTML = parts.map((p, i) => `<span class="seg">${esc(p)}</span>${i < parts.length - 1 ? icon('chevron-right', 14, 'sep') : ''}`).join('') +
    `<span class="viewers">${here.length ? `<span class="stack">${here.slice(0, 3).map((id) => av(id, 'sm', false)).join('')}</span><span>${esc(here.map(first).join(' and '))} ${here.length > 1 ? 'are' : 'is'} here</span>` : ''}</span>`;
}

let ed = null, edP = null, edHost = null, bg3d = null, signinBg3d = null;
// Ambient 3D background is opt-in (command kiln.toggleAmbient3D). Off by default, like VS Code: no canvas is made.
const AMBIENT_KEY = 'kiln.ambient3d';
const ambientOn = () => localStorage.getItem(AMBIENT_KEY) === '1';
function ensureBg3d() {
  const col = $('#editor-col'); if (!col || bg3d || !ambientOn()) return;
  col.classList.add('bg3d-on');
  import('./bg3d.js').then((m) => { if (!col.isConnected || bg3d || !ambientOn()) return; bg3d = m.mountEditorBg3d(col); bg3d?.setHasFile(!!S.active); }).catch((err) => console.warn('[bg3d]', err));
}
function setAmbient3d(on) {
  try { localStorage.setItem(AMBIENT_KEY, on ? '1' : '0'); } catch {}
  if (on) return ensureBg3d();
  bg3d?.dispose(); bg3d = null;
  $('#editor-col')?.classList.remove('bg3d-on');
}
function updateStatusBar() {
  const l = $('#sb-lang'); if (l) l.textContent = S.active ? languageForPath(S.active).name : 'No file';
  const c = $('#sb-cursor'); if (c) c.hidden = !S.active;
  bg3d?.setHasFile(!!S.active);
  $('#editor-col')?.classList.toggle('has-file', !!S.active);
}
function ensureEditor() {
  // Sign-out and sign-in re-render the shell, so #monaco is a new element and the editor must be mounted again.
  if (edHost !== $('#monaco')) { edHost = $('#monaco'); edP = null; }
  return (edP ??= loadEditor());
}
async function loadEditor() {
  ed = await import('./editor.js');
  ed.mountEditor($('#monaco'));
  if (P) ed.attachProject(P.proj.doc, P.proj.awareness, P.id);
  ed.setReadOnly(!canEdit());
  ed.onCursorChange?.((p) => setCursor(p.lineNumber, p.column));
  return ed;
}
async function openFile(path) {
  if (!P || !filesMap(P.proj.doc).has(path)) { toast('That file no longer exists', 'info'); return; }
  if (!S.openTabs.includes(path)) S.openTabs.push(path);
  S.active = path;
  for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) S.openDirs.add(path.slice(0, i));
  if (S.model === 'full') setModel('split');
  if (location.hash !== '#code' && location.hash !== '#modeler') location.hash = 'code';
  renderTabs(); renderTree(); updateStatusBar();
  $('#ed-empty')?.remove();
  const owner = P, editor = await ensureEditor();
  if (P !== owner || S.active !== path) return;
  editor.openInEditor(path);
  runPanel?.refresh();
}
function closeTab(p) {
  const i = S.openTabs.indexOf(p);
  if (i < 0) return;
  S.openTabs.splice(i, 1);
  ed?.closeModel(p);
  if (S.active === p) { S.active = null; if (S.openTabs.length) return openFile(S.openTabs[Math.max(0, i - 1)]); }
  renderTabs(); renderTree(); updateStatusBar(); runPanel?.refresh();
  if (!S.active) showEmpty();
}
function closeAllTabs() {
  for (const p of S.openTabs) ed?.closeModel(p);
  S.openTabs = []; S.active = null;
  renderTabs(); renderTree(); updateStatusBar(); runPanel?.refresh(); showEmpty();
}
function cycleEditor(d) {
  const n = S.openTabs.length; if (!n) return;
  openFile(S.openTabs[(Math.max(0, S.openTabs.indexOf(S.active)) + d + n) % n]);
}

// ---------- Run panel + live preview (group 1) ----------
let runPanel = null;
// File history drawer (src/history/panel.js): versions, diffs, restore and the deleted-files list.
let historyPanel = null;
// Command palette and keybinding entries for the two views (src/shell/commands.js).
registerCommands([
  { id: 'kiln.modeler.open', title: 'Kiln: Open 3D Modeler', category: 'View', run: () => { location.hash = 'modeler'; } },
  { id: 'kiln.history.open', title: 'Kiln: Open Timeline / File History', category: 'View', when: () => !!P, run: () => { if (P) ensureHistory().open(S.active); } },
]);
function ensureHistory() {
  historyPanel ??= mountHistory($('#editor-col'), {
    projectId: () => S.project, role: () => ME().role, api: { get, post }, userOf,
    getCurrent: (path) => { const t = P && filesMap(P.proj.doc).get(path); return t ? t.toString() : null; },
    watch: (path, fn) => { const t = P && filesMap(P.proj.doc).get(path); if (!t) return () => {}; t.observe(fn); return () => t.unobserve(fn); },
    hasFile: (path) => !!P && filesMap(P.proj.doc).has(path),
    openFile, toast,
  });
  return historyPanel;
}
// Opens a file at a line and column (run problems, preview console links).
async function openLocation(file, line, column) { await openFile(file); ed?.reveal(line, column); }
function ensureRunPanel() {
  runPanel ??= mountRunPanel($('#panel'), {
    getProjectId: () => S.project,
    getActivePath: () => S.active,
    onOpenLocation: openLocation,
    onFixWithAi: fixWithAi,
    onDiagnostics: (diags) => ed?.setDiagnostics(diags),
    onPreview: () => openPreview(),
    me: () => ME(),
  });
  return runPanel;
}
let preview = null;
function openPreview() {
  if (!P) return;
  S.pane = 'preview';
  const run = ensureRunPanel();
  if (!preview) preview = mountPreview($('#m-prev'), { projectId: P.id, doc: P.proj.doc, onOpenLocation: openLocation, consoleHost: run.debugHost });
  run.show('debug'); // the preview's console lives in the Debug Console tab
  if (S.model === 'off') setModel('split'); else showPane();
  if (location.hash !== '#code') location.hash = 'code';
}
function showPane() {
  $('#m-3d').hidden = S.pane !== '3d';
  $('#m-prev').hidden = S.pane !== 'preview';
  if (S.pane === '3d') ensureModeler().then((m) => { m.pause(false); m.resize(); }); else M?.pause(true);
}
// Panel and preview commands (src/shell/commands.js): menu bar, keys and palette read them from there.
registerCommands([
  { id: 'workbench.action.togglePanel', title: 'View: Toggle Panel', category: 'View', keys: 'Ctrl+J', when: () => !!P, run: () => ensureRunPanel().toggle() },
  { id: 'workbench.action.terminal.toggleTerminal', title: 'Terminal: Toggle Terminal', category: 'Terminal', keys: 'Ctrl+`', when: () => !!P, run: () => ensureRunPanel().toggleTerminal() },
  { id: 'workbench.action.terminal.new', title: 'Terminal: Create New Terminal', category: 'Terminal', keys: 'Ctrl+Shift+`', when: () => !!P, run: () => ensureRunPanel().newTerminal() },
  { id: 'workbench.actions.view.problems', title: 'View: Show Problems', category: 'View', keys: 'Ctrl+Shift+M', when: () => !!P, run: () => ensureRunPanel().show('problems') },
  { id: 'kiln.run', title: 'Run: Start Running', category: 'Run', keys: 'F5', when: () => !!P, run: () => ensureRunPanel().run() },
  { id: 'kiln.preview.open', title: 'Kiln: Open Preview', category: 'Kiln', when: () => !!P, run: () => openPreview() },
]);

// ---------- 3D modeler (group 4) ----------
const PRIMS = [['cube', 'box'], ['sphere', 'circle'], ['cylinder', 'cylinder'], ['cone', 'cone'], ['plane', 'square'], ['torus', 'torus']];
const SWATCHES = ['#F97316', '#FBBF24', '#E2E8F0', '#64748B', '#22C55E', '#60A5FA', '#A78BFA', '#F472B6', '#EF4444'];
function modelerHtml() {
  return `
  <div class="m-head" role="tablist" aria-label="Modeler">
    <span class="tab on" role="tab" aria-selected="true">${icon('package', 14, 'faint')}<span>Scene</span></span>
    <span class="grow"></span>
    <div class="m-views">
      <button class="icon-btn" data-act="mview" data-v="split" title="Split with code" aria-label="Split with code">${icon('columns-2', 15)}</button>
      <button class="icon-btn" data-act="mview" data-v="full" title="Full screen" aria-label="Full screen">${icon('maximize-2', 15)}</button>
      <button class="icon-btn" data-act="model-close" aria-label="Close 3D modeler" title="Close">${icon('x', 15)}</button>
    </div>
  </div>
  <div class="mtool" role="toolbar" aria-label="3D tools">
    <button class="tb-btn" data-act="add-menu" aria-haspopup="menu" title="Add primitive" aria-label="Add primitive">${icon('plus', 15)}<span class="chev">${icon('chevron-down', 10)}</span></button>
    <span class="sep"></span>
    <div class="tb-group" id="tmode" role="group" aria-label="Tool">
      <button class="tb-btn" data-act="tmode" data-v="select" title="Select (Q)" aria-label="Select">${icon('mouse-pointer-2', 15)}</button>
      <button class="tb-btn on" data-act="tmode" data-v="translate" title="Move (W)" aria-label="Move">${icon('move', 15)}</button>
      <button class="tb-btn" data-act="tmode" data-v="rotate" title="Rotate (E)" aria-label="Rotate">${icon('rotate-3d', 15)}</button>
      <button class="tb-btn" data-act="tmode" data-v="scale" title="Scale (R)" aria-label="Scale">${icon('scaling', 15)}</button>
    </div>
    <button class="tb-btn" data-act="snap" title="Snap to grid (G)" aria-label="Snap to grid" aria-pressed="false">${icon('magnet', 15)}</button>
    <div class="tb-seg"><button class="on" data-act="space" data-v="world" title="World space">World</button><button data-act="space" data-v="local" title="Local space">Local</button></div>
    <button class="tb-btn" data-act="m-more" aria-haspopup="menu" title="More 3D tools" aria-label="More 3D tools">${icon('ellipsis', 15)}</button>
    <span class="sep"></span>
    <button class="tb-btn" data-act="m-undo" id="m-undo" title="Undo your last change (Ctrl+Z)" aria-label="Undo" disabled>${icon('undo-2', 15)}</button>
    <button class="tb-btn" data-act="m-redo" id="m-redo" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled>${icon('redo-2', 15)}</button>
    <span class="grow"></span>
    <button class="btn ghost" data-act="save-asset">${icon('bookmark-plus', 14)}<span class="lbl">Save to library</span></button>
    <button class="btn primary" data-act="export-menu" aria-haspopup="menu">${icon('download', 14)}<span class="lbl">Export</span></button>
  </div>
  <div class="mbody">
    <div class="outliner"><div class="sec-title">SCENE</div><div id="outl" role="tree" aria-label="Scene objects"></div></div>
    <div class="viewport" id="viewport" tabindex="0" aria-label="3D viewport">
      <div class="vp-empty" id="vp-empty">${icon('box', 26)}<div class="title">Empty scene</div><div class="faint">Add a primitive or drag an asset in. Everyone in the project sees changes live.</div></div>
      <div class="vp-hint"><span>Drag to orbit</span><span>Right drag to pan</span><span>Scroll to zoom</span></div>
    </div>
    <div class="props-col"><div class="sec-title">PROPERTIES</div><div class="props" id="props"></div></div>
  </div>
  <div class="drawer" id="drawer">
    <div class="drawer-head"><button class="icon-btn" data-act="drawer" aria-label="Toggle asset library" aria-expanded="true">${icon('chevron-down', 14)}</button><span class="sec-title">ASSETS</span>
      <span class="grow"></span>
      <input class="input" id="asset-q" placeholder="Search assets" aria-label="Search assets">
      <label class="btn ghost" title="Upload a .glb, .gltf, .obj or .stl model">${icon('upload', 14)} Upload<input type="file" accept=".glb,.gltf,.obj,.stl" id="glb-up" hidden></label></div>
    <div class="drawer-body" id="assets"></div>
  </div>`;
}

let M = null, mP = null, sceneBind = null, scenePres = null, assetClient = null;
function refreshHistory() {
  if (!sceneBind) return;
  $('#m-undo').disabled = !canEdit() || !sceneBind.canUndo();
  $('#m-redo').disabled = !canEdit() || !sceneBind.canRedo();
}
function ensureModeler() { return (mP ??= loadModeler()); }
async function loadModeler() {
  const [{ createModeler }, { bindScene }, { bindScenePresence }, { createAssetClient }] = await Promise.all([
    import('./modeler.js'), import('./scene/scene-sync.js'), import('./scene/scene-presence.js'), import('./scene/assets.js')]);
  const h = {}; // late-bound: bindScene needs the modeler, the modeler needs bindScene's handlers
  M = createModeler($('#viewport'), {
    onChange: () => renderOutliner(),
    onSelect: (o, meta) => { renderOutliner(); renderProps(meta); h.pres?.onSelect(meta?.id ?? null); },
    onLocalChange: (...a) => h.onLocalChange?.(...a),
    onLocalAdd: (o) => { h.onLocalAdd?.(o); renderOutliner(); },
    onLocalRemove: (id) => { h.onLocalRemove?.(id); renderOutliner(); },
    onSelectionChange: (ids) => h.pres?.onSelection?.(ids),
    onBlocked: (ids) => toast(`${ids.length === 1 ? 'An object is' : `${ids.length} objects are`} being edited by someone else and stayed put`, 'lock'),
    onSnapChange: (c) => { const on = Object.values(c).some((v) => v != null); const b = $('[data-act=snap]'); b?.setAttribute('aria-pressed', on); b?.classList.toggle('on', on); },
    canEdit,
    onDragStart: (id) => h.pres?.onDragStart(id),
    onDragEnd: () => h.pres?.onDragEnd(),
  });
  M.pause(S.model === 'off' || S.pane !== '3d');
  const attach = async () => {
    if (!P) return;
    sceneBind?.destroy(); scenePres?.dispose();
    for (const o of M.getObjects()) M.removeObject(o.id);
    if (!P.scene) {
      P.scene = openDoc('scene:' + P.id);
      P.offs.push(P.scene.onStatus(status => {
        if (status === 'rejected') toast('Scene sync stopped. Check document and connection limits.', 'triangle-alert');
      }));
    }
    const owner = P;
    if (await owner.scene.whenSynced === false) return;
    if (P !== owner) return;
    assetClient = createAssetClient({ api, projectId: P.id, tokenFn: getToken });
    M.setAssetLoader(assetClient.loader);
    sceneBind = bindScene(P.scene.doc, M);
    Object.assign(h, sceneBind);
    sceneBind.onStackChange?.(refreshHistory);
    scenePres = bindScenePresence({ awareness: P.scene.awareness, modeler: M, host: $('#viewport'), me: { id: D.me, name: ME().name, color: ME().color }, nameOf: (id) => M.getObject(id)?.name ?? 'an object' });
    h.pres = scenePres;
    M.select(null);
    renderOutliner(); loadLibrary();
  };
  M.reattach = attach;
  await attach();
  return M;
}
const ordered = () => (M ? [...M.objects].sort((a, b) => (a.userData.order ?? 0) - (b.userData.order ?? 0)) : []);
const byId = (id) => M?.objects.find((o) => o.userData.id === id);
function renderOutliner() {
  if (!M || !$('#outl')) return;
  const objs = ordered();
  $('#vp-empty').hidden = objs.length > 0;
  $('#outl').innerHTML = objs.length ? objs.map((o) => { const id = esc(o.userData.id); return `<div class="orow ${o === M.selected ? 'sel' : ''}" data-act="osel" data-id="${id}" role="treeitem" aria-selected="${o === M.selected}" tabindex="0">
    ${icon((PRIMS.find((p) => p[0] === o.userData.type) || [, 'package'])[1], 14, 'faint')}<span class="nm">${esc(o.name)}</span>${o.userData.lockedBy ? `<span class="presence" style="background:${esc(o.userData.lockedBy.color)}" title="${esc(o.userData.lockedBy.name)} is moving this"></span>` : ''}
    <button class="icon-btn oact ovis ${o.visible ? '' : 'off'}" data-act="ovis" data-id="${id}" aria-label="${o.visible ? 'Hide' : 'Show'} ${esc(o.name)} for me" title="${o.visible ? 'Hide' : 'Show'}">${icon(o.visible ? 'eye' : 'eye-off', 13)}</button>
    <button class="icon-btn oact olock ${o.userData.locked ? 'off' : ''}" data-act="olock" data-id="${id}" aria-label="${o.userData.locked ? 'Unlock' : 'Lock'} ${esc(o.name)} for me" title="${o.userData.locked ? 'Unlock' : 'Lock'}">${icon(o.userData.locked ? 'lock' : 'lock-open', 13)}</button></div>`; }).join('')
    : `<div class="empty" style="padding:24px 12px"><span class="caption">No objects yet</span></div>`;
}
const fx = (n) => (Math.round(n * 100) / 100).toString();
function renderProps(meta) {
  if (!$('#props')) return;
  const o = M?.selected;
  if (!o) { $('#props').innerHTML = `<div class="empty">${icon('mouse-pointer-2', 22)}<div>Select an object to edit its transform and material.</div></div>`; return; }
  const lockedBy = meta?.lockedBy ?? o.userData.lockedBy;
  const ro = !canEdit() || lockedBy ? 'disabled' : '';
  const deg = (r) => fx((r * 180) / Math.PI);
  const row = (k, lbl, vals) => `<div class="prow"><span class="plbl">${lbl}</span><div class="xyz">${['x', 'y', 'z'].map((a, i) => `<label><b>${a.toUpperCase()}</b><input class="input" data-prop="${k}" data-axis="${a}" value="${vals[i]}" inputmode="decimal" aria-label="${lbl} ${a}" ${ro}></label>`).join('')}</div></div>`;
  const mat = Array.isArray(o.material) ? o.material[0] : o.material;
  const c = mat?.color ? '#' + mat.color.getHexString() : (o.userData.color ?? '#CBD5E1');
  $('#props').innerHTML = `
    ${lockedBy ? `<div class="caption" role="status" style="color:${esc(lockedBy.color)}">${icon('lock', 12)} ${esc(lockedBy.name)} is moving this</div>` : ''}
    <div class="prow"><span class="plbl">Name</span><input class="input" data-prop="name" value="${esc(o.name)}" aria-label="Object name" ${ro}></div>
    <div class="psec">Transform</div>
    ${row('position', 'Position', o.position.toArray().map(fx))}
    ${row('rotation', 'Rotation', [o.rotation.x, o.rotation.y, o.rotation.z].map(deg))}
    ${row('scale', 'Scale', o.scale.toArray().map(fx))}
    ${mat?.color ? `<div class="psec">Material</div>
    <div class="prow"><span class="plbl">Preset</span><select class="input" data-prop="preset" aria-label="Material preset" ${ro}>${['Standard', 'Metal', 'Glass', 'Matte'].map((p) => `<option ${o.userData.preset === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
    <div class="prow"><span class="plbl">Color</span><div class="swatches">${SWATCHES.map((s) => `<button class="sw ${s.toLowerCase() === c.toLowerCase() ? 'on' : ''}" style="background:${s}" data-act="color" data-v="${s}" aria-label="Color ${s}" title="${s}" ${ro}></button>`).join('')}
      <label class="sw-pick" title="Custom color"><input type="color" data-prop="color" value="${c}" aria-label="Custom color" ${ro}></label><span class="mono caption faint">${c.toUpperCase()}</span></div></div>
    <label class="prow slider"><span class="plbl">Roughness</span><input type="range" min="0" max="1" step="0.01" data-prop="roughness" value="${mat.roughness}" ${ro}><output>${fx(mat.roughness)}</output></label>
    <label class="prow slider"><span class="plbl">Metalness</span><input type="range" min="0" max="1" step="0.01" data-prop="metalness" value="${mat.metalness}" ${ro}><output>${fx(mat.metalness)}</output></label>` : ''}
    <div class="prow prow-act"><button class="btn danger" data-act="odel" ${ro}>${icon('trash-2', 14)} Delete object</button></div>`;
}
async function loadLibrary() {
  if (!assetClient) return;
  try { S.libAssets = await assetClient.list(); } catch { S.libAssets = []; }
  renderAssets();
}
function renderAssets() {
  if (!$('#assets')) return;
  const q = ($('#asset-q')?.value || '').toLowerCase();
  const starters = STARTERS.filter((a) => a.name.toLowerCase().includes(q));
  const lib = S.libAssets.filter((a) => a.name.toLowerCase().includes(q));
  const tile = (id, kind, name, ic) => `<button class="asset" draggable="true" data-act="asset" data-kind="${kind}" data-id="${esc(id)}" title="${esc(name)}: click or drag into the scene"><span class="th">${icon(ic, 22, 'faint')}</span><span class="nm">${esc(name)}</span></button>`;
  $('#assets').innerHTML = [...lib.map((a) => tile(a.id, 'glb', a.name, 'package')), ...starters.map((a) => tile(a.id, 'starter', a.name, a.parts[0][0] === 'cube' ? 'box' : a.parts[0][0] === 'cone' ? 'tree-pine' : a.parts[0][0] === 'sphere' ? 'circle' : 'lamp'))].join('')
    || `<div class="empty" style="padding:16px">No assets match “${esc(q)}”.</div>`;
}
async function addAsset(kind, id) {
  if (!canEdit()) return toast('Viewers can’t edit the scene', 'info');
  const m = await ensureModeler();
  if (kind === 'glb') { const a = S.libAssets.find((x) => x.id === id); m.add('glb', '#CBD5E1', undefined, id); toast(`${a?.name ?? 'Model'} added to the scene`); return; }
  const a = STARTERS.find((x) => x.id === id); if (!a) return;
  a.parts.forEach(([t, c]) => m.add(t, c));
  if (id === 'lantern') { const t = m.selected ?? ordered().at(-1); if (t) { t.position.y = 1.25; t.rotation.x = Math.PI / 2; m.commit(t); } }
  toast(`${a.name} added to the scene`);
}
function setModel(v) {
  S.model = v;
  const ws = $('#ws');
  ws.classList.toggle('nomodel', v === 'off');
  ws.classList.toggle('full', v === 'full');
  const mw = $('#modeler');
  if (v === 'split') mw.style.width = (S.splitW ?? Math.max(420, Math.round(ws.clientWidth * 0.5))) + 'px';
  $$('[data-act=mview]').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  if (v === 'off') M?.pause(true); else showPane();
}
function initDivider() {
  const d = $('#divider'), mw = $('#modeler'), ws = $('#ws');
  let x0, w0;
  const clamp = (w) => Math.max(360, Math.min(w, ws.clientWidth - 360));
  d.addEventListener('pointerdown', (e) => { x0 = e.clientX; w0 = mw.offsetWidth; d.setPointerCapture(e.pointerId); d.classList.add('drag'); });
  d.addEventListener('pointermove', (e) => { if (x0 == null) return; S.splitW = clamp(w0 - (e.clientX - x0)); mw.style.width = S.splitW + 'px'; });
  d.addEventListener('pointerup', () => { x0 = null; d.classList.remove('drag'); });
  d.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { S.splitW = clamp(mw.offsetWidth + (e.key === 'ArrowLeft' ? 40 : -40)); mw.style.width = S.splitW + 'px'; e.preventDefault(); } });
}

// ---------- Chat (group 3) ----------
let chatViews = []; // disposers for mounted chat UI
const disposeChat = (scope) => { chatViews = chatViews.filter((v) => { if (v.scope !== scope) return true; v.dispose(); return false; }); };
// Chat needs a project; the personal workspace says so instead of showing an empty channel list.
const soloChatEmpty = () => `<div class="empty card" style="padding:40px;margin:40px auto;max-width:520px">${icon('message-square', 28)}<div class="title">Chat is for projects</div><div class="muted">${esc(PERSONAL_CHAT_MSG)}</div><button class="btn primary" data-act="new-project" style="margin-top:12px">${icon('plus', 14)} New Project...</button></div>`;
function renderMessages() {
  disposeChat('page');
  if (isPersonal()) { $('#view-chat').innerHTML = ''; $('#v-page').innerHTML = `<div class="page"><div class="page-in">${soloChatEmpty()}</div></div>`; return; }
  if (!P) return;
  $('#view-chat').innerHTML = `<div class="panel-head"><span>CHAT</span></div><div class="chat-side-body" id="chat-side"></div>`;
  $('#v-page').innerHTML = `<div class="chat-page"><section class="chat-main" id="chat-main"></section><section class="chat-thread" id="chat-thread" hidden></section></div>`;
  const opts = { users: U, meId: D.me, getRole: () => ME().role };
  chatViews.push({ scope: 'page', ...mountChatSidebar($('#chat-side'), P.chat, { users: U, onSelect: (c) => c && c.id !== P.chat.state.activeId && P.chat.select(c.id).catch((e) => toast(e.message, 'triangle-alert')) }) });
  chatViews.push({ scope: 'page', ...mountChannelView($('#chat-main'), P.chat, opts) });
  chatViews.push({ scope: 'page', ...mountThread($('#chat-thread'), P.chat, opts) });
  const syncThread = () => { const t = $('#chat-thread'); if (t) t.hidden = !P.chat.state.openThreadId; };
  chatViews.push({ scope: 'page', dispose: P.chat.subscribe(syncThread) });
  syncThread();
}
// Secondary side bar: one conversation at a time. The dropdown button opens a quick pick of every channel and DM with unread badges.
let sidePickOpen = false;
const sideChatAll = () => [...P.chat.state.channels, ...P.chat.state.dms];
const sidePeer = (c) => c.memberIds?.find((i) => i !== D.me) ?? D.me;
function sideChatRow(c) {
  const dm = c.kind === 'dm';
  const n = P.chat.state.unread.get(c.id) || 0;
  return `${dm ? av(sidePeer(c), 'sm') : '<span class="chat-hash" aria-hidden="true">#</span>'}<span class="chat-name">${esc(dm ? userOf(sidePeer(c)).name : c.name)}</span>${c.isPrivate ? icon('lock', 12, 'chat-lock') : ''}${n ? `<span class="chat-badge" aria-hidden="true">${n > 99 ? '99+' : n}</span>` : ''}`;
}
function renderSideChat() {
  disposeChat('side');
  sidePickOpen = false;
  const b = $('#side-body');
  if (!P) { b.innerHTML = ''; return; }
  if (isPersonal()) { b.innerHTML = soloChatEmpty(); return; }
  const cur = sideChatAll().find((c) => c.id === P.chat.state.activeId);
  b.innerHTML = `<div class="side-chat"><div class="side-chat-dd">
      <button type="button" class="side-chat-cur" data-act="side-channel" aria-haspopup="listbox" aria-expanded="false" aria-label="Conversation">${cur ? `<span class="side-chat-row">${sideChatRow(cur)}</span>` : '<span class="chat-name">Choose a conversation</span>'}${icon('chevron-down', 14)}</button>
      <div class="side-chat-pick" id="side-chat-pick" hidden></div></div>
    <div class="side-chat-view" id="side-chat-view"></div></div>`;
  chatViews.push({ scope: 'side', ...mountChannelView($('#side-chat-view'), P.chat, { users: U, meId: D.me, compact: true }) });
  const dd = $('.side-chat-dd');
  dd.addEventListener('keydown', (e) => {
    const pick = $('#side-chat-pick');
    if (!sidePickOpen) return;
    if (e.key === 'Escape') { e.stopPropagation(); sidePick(false); $('[data-act=side-channel]').focus(); return; }
    const opts = [...pick.querySelectorAll('[role=option]')];
    const i = opts.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); opts[(i + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length]?.focus(); }
  });
  // A click anywhere outside the dropdown closes its quick pick.
  const outside = (e) => { if (sidePickOpen && !e.target.closest('.side-chat-dd')) sidePick(false); };
  document.addEventListener('click', outside);
  chatViews.push({ scope: 'side', dispose: () => document.removeEventListener('click', outside) });
}
function renderSidePick() {
  const pick = $('#side-chat-pick');
  const all = sideChatAll();
  const active = P.chat.state.activeId;
  pick.innerHTML = all.length
    ? `<div class="chat-list" role="listbox" aria-label="Conversations">${all.map((c) => `<button type="button" class="chat-item${c.id === active ? ' on' : ''}" role="option" aria-selected="${c.id === active}" data-act="side-pick" data-id="${esc(c.id)}">${sideChatRow(c)}</button>`).join('')}</div>`
    : '<p class="chat-empty">No conversations yet.</p>';
}
function sidePick(open) {
  const pick = $('#side-chat-pick'), btn = $('[data-act=side-channel]');
  if (!pick || !btn) return;
  sidePickOpen = open;
  pick.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) { renderSidePick(); (pick.querySelector('[aria-selected=true]') ?? pick.querySelector('[role=option]'))?.focus(); }
}
function renderChatBadge() {
  const n = P?.chat.totalUnread() ?? 0;
  const el = $('#chat-badge'); if (el) { el.textContent = n > 99 ? '99+' : n; el.hidden = !n; }
}

// Commands (palette, menus and keys read them from src/shell/commands.js).
registerCommands([
  { id: 'kiln.chat.open', title: 'Chat: Open Team Chat', category: 'Chat', keys: 'Ctrl+Shift+C', run: () => { location.hash = 'messages'; } },
  { id: 'kiln.chat.toggleTeamChat', title: 'View: Toggle Team Chat', category: 'View', run: () => A['side-toggle']() },
]);

// ---------- Shared AI ----------
// The team thread lives in the project's Y.Doc (array 'ai'), so every member sees it live and it persists.
const src = () => S.sources.find((s) => s.id === S.source);
// The thread UI lives in src/ai/panel.js; main.js only supplies context and mounts it in the page or the side panel.
let aiView = null, aiHost = null;
function aiCtx(compact) {
  return {
    doc: P.proj.doc, me: { id: D.me, name: ME().name }, userOf, canEdit: canEdit(),
    sources: S.sources, models: S.models, sourceId: S.source, model: S.aiModel,
    onSourceChange: (id) => { S.source = id; S.aiModel = null; loadAi().then(refreshAi); },
    onModelChange: (id) => { S.aiModel = id; refreshAi(); },
    activeFile: S.active,
    listFiles: () => [...filesMap(P.proj.doc).keys()],
    getFile: (path) => filesMap(P.proj.doc).get(path)?.toString() ?? null,
    openFile: (path) => { if (!isWork()) location.hash = 'code'; openFile(path); },
    insertText: (text) => insertIntoEditor(text),
    onLiveEdit: (live) => handleAiLiveEdit(live),
    onDecided: (kind, path) => onAiDecided(kind, path),
    projectName: project()?.name ?? '', toast, refreshSources: () => loadAi().then(refreshAi), compact,
  };
}
function mountAi(host, compact) {
  disposeAi();
  if (!P) return;
  host.setAttribute('data-own-events', '');
  aiHost = host; aiView = renderAiThread(host, aiCtx(compact));
}
let runsView = null, runsHost = null, bgJobs = [];
const runsSeenKey = () => S.project ? `kiln.runs.seen.${S.project}` : null;
const getRunsSeenAt = () => { const k = runsSeenKey(); return k ? Number(localStorage.getItem(k) || 0) : 0; };
function markRunsSeen() { const k = runsSeenKey(); if (k) localStorage.setItem(k, String(Date.now())); renderRunsIndicators(); }

// ---------- Real Kiln Extensions Runtime ----------
const wsChangeListeners = new Set();
function notifyExtensionsWorkspaceChanged() {
  for (const fn of wsChangeListeners) { try { fn(); } catch {} }
}
let extPanelView = null;
const extHost = createExtensionHost(() => ({
  getActivePath: () => S.active,
  listFiles: () => (P ? [...filesMap(P.proj.doc).keys()] : []),
  getText: (path) => (P ? (filesMap(P.proj.doc).get(path)?.toString() ?? null) : null),
  setText: async (path, text, callerExtId) => {
    if (!P || !canEdit()) return toast("Viewers can’t edit files", "info");
    const isCustomExt = callerExtId && !String(callerExtId).startsWith('kiln.');
    if (isCustomExt) {
      await post(`/api/projects/${P.id}/extensions/${encodeURIComponent(callerExtId)}/write`, { path, content: String(text) });
      notifyExtensionsWorkspaceChanged();
      return;
    }
    const yt = filesMap(P.proj.doc).get(path);
    if (!yt) return;
    P.proj.doc.transact(() => { yt.delete(0, yt.length); yt.insert(0, String(text)); });
    notifyExtensionsWorkspaceChanged();
  },
  openFile: async (path, line) => {
    if (!isWork()) location.hash = "code";
    await openFile(path);
    if (line) ed?.reveal(line);
  },
  createFile: (path, text) => {
    if (!P || !canEdit()) return toast("Viewers can’t create files", "info");
    createFile(P.proj.doc, path, text || "");
    notifyExtensionsWorkspaceChanged();
  },
  canWrite: () => canEdit(),
  toast,
  onWorkspaceChange: (fn) => { wsChangeListeners.add(fn); return () => wsChangeListeners.delete(fn); },
}));
for (const b of BUILTIN_EXTENSIONS) extHost.registerBuiltin(b);
extHost.boot();
initPalette({
  files: () => (P ? [...filesMap(P.proj.doc).keys()] : []),
  openFile: (path) => openFile(path),
  fileIcon,
  ext: { list: () => extHost.listCommands(), run: (id) => extHost.runCommand(id) },
});

function renderExtRail() {
  const slot = $("#rail-ext-panels");
  if (!slot) return;
  const list = extHost.listPanels();
  if (!list.length) { slot.innerHTML = ""; return; }
  slot.innerHTML = `<div class="ext-rail-sep"></div>` + list.map((p) =>
    `<button class="rail-ext-btn ${S.leftPane === "ext:" + p.id ? "on" : ""}" data-act="ext-panel" data-panel="${esc(p.id)}" aria-label="${esc(p.title)}" title="${esc(p.title)}">${icon(p.icon || "puzzle", 18)}<span class="tip">${esc(p.title)}</span></button>`
  ).join("");
}

function renderExtStatus() {
  const slot = $("#sb-ext-items");
  if (!slot) return;
  const items = extHost.listStatusItems();
  slot.innerHTML = items.map((it, idx) =>
    `<button class="sb-btn" data-act="ext-sb" data-idx="${idx}" title="${esc(it.title || it.text)}">${esc(it.text)}</button>`
  ).join("");
}

// Kept for callers (Ctrl+Shift+P used to call it); the palette itself lives in shell/palette.js.
function openCommandPalette() { openPalette('>'); }

function openExtModal(html, wire) {
  const layer = $("#layer");
  if (!layer) return;
  layer.innerHTML = `<div class="modal-bg" id="ext-modal-bg">${html}</div>`;
  $("#ext-modal-bg")?.addEventListener("click", (ev) => { if (ev.target.id === "ext-modal-bg") closeLayer(); });
  wire?.(layer);
}

extHost.subscribe(() => {
  renderExtRail();
  renderExtStatus();
  if (S.leftPane && S.leftPane.startsWith("ext:")) {
    if (!extHost.getPanel(S.leftPane.slice(4))) {
      S.leftPane = "extensions";
      renderLeftPane();
    } else {
      renderLeftPane();
    }
  }
});

let lastLivePath = null;
// After Keep or Undo on an AI edit: drop the preview; Keep opens the real file so the new code stays in view.
function onAiDecided(kind, path) {
  const shown = lastLivePath; lastLivePath = null;
  $('#ai-live-banner')?.setAttribute('hidden', '');
  ed?.clearAiLiveWrite();
  const open = path ?? shown;
  if (kind === 'apply' && open && P && filesMap(P.proj.doc).has(open)) openFile(open);
}
function handleAiLiveEdit(live) {
  const banner = $('#ai-live-banner');
  const label = $('#ai-live-text');
  const hideBanner = () => { if (banner) banner.hidden = true; };
  if (!live) {
    // The stream is over: the editor finishes typing, then keeps the code on screen until Keep or Undo.
    const path = lastLivePath;
    if (!ed || !path) { hideBanner(); return; }
    ed.clearAiLiveWrite(() => { if (label) label.textContent = `Kiln AI wrote ${path}. Keep or Undo it in the Kiln AI panel.`; }, true);
    return;
  }
  lastLivePath = live.path;
  if (banner && label) {
    banner.querySelector('.pulse')?.replaceWith(Object.assign(document.createElement('span'), { className: 'ai-live-ico', innerHTML: icon('sparkle', 13) }));
    label.textContent = live.phase === 'writing'
      ? `Kiln AI is writing ${languageForPath(live.path).name} in ${live.path}`
      : `Kiln AI is reading ${live.path}`;
    banner.hidden = false;
  }
  ensureEditor().then(() => ed?.setAiLiveWrite?.({ ...live, follow: S.aiLiveFollow }));
}
// Chat and AI answers: Insert types the code at the caret of the open file, as one undoable edit.
function insertIntoEditor(text) {
  if (!isWork()) location.hash = 'code';
  if (!S.active) return toast('Open a file first, then insert the code', 'info');
  ensureEditor().then(() => { if (!ed.insertAtCursor(text)) toast('Could not insert here. Copy the code instead.', 'info'); });
}
// Problems: sends the error and its file to the AI panel's normal send path.
function fixWithAi(d) {
  if (S.leftPane !== 'ai') { S.leftPane = 'ai'; renderLeftPane(); }
  if (!aiView) return toast('Open Kiln AI to fix this', 'info');
  aiView.ask(`Fix this problem in ${d.file} (line ${d.line}): ${d.message}`);
}
function renderLeftPane() {
  const exp = $('#explorer-pane'), aiEl = $('#ai-ext'), extEl = $('#ext-pane');
  if (!exp || !aiEl || !extEl) return;
  extPanelView?.dispose?.(); extPanelView = null;
  const showAi = S.leftPane === 'ai';
  const showExt = S.leftPane === 'extensions' || (S.leftPane && S.leftPane.startsWith('ext:'));
  const showSearch = S.leftPane === 'search', showScm = S.leftPane === 'scm', showChat = S.leftPane === 'chat';
  exp.hidden = showAi || showExt || showSearch || showScm || showChat;
  aiEl.hidden = !showAi;
  extEl.hidden = !showExt;
  $('#view-search').hidden = !showSearch;
  $('#view-scm').hidden = !showScm;
  $('#view-chat').hidden = !showChat;
  if (showSearch) renderSearch();
  if (showScm) renderScm(); else disposeScm();
  if (showExt) {
    disposeAi();
    const titleEl = $('#ext-pane-title');
    const bodyEl = $('#ext-pane-body');
    if (S.leftPane === 'extensions') {
      titleEl.innerHTML = `${icon('blocks', 14)} EXTENSIONS`;
      extPanelView = mountExtensionsPanel(bodyEl, {
        extHost,
        isAdmin: isAdmin(),
        openExtPanel: (pid) => { S.leftPane = 'ext:' + pid; renderLeftPane(); },
        openCommandPalette,
        openModal: openExtModal,
        closeModal: closeLayer,
        toast,
      });
    } else {
      const p = extHost.getPanel(S.leftPane.slice(4));
      if (p) {
        titleEl.innerHTML = `${icon(p.icon || 'puzzle', 14)} ${esc(p.title)}`;
        bodyEl.innerHTML = '';
        p.render(bodyEl);
      }
    }
  }
  renderExtRail();
  renderExtStatus();
  $$('[data-act=ai-ext-tab]').forEach((b) => { b.classList.toggle('on', b.dataset.v === S.aiExtTab); b.setAttribute('aria-selected', b.dataset.v === S.aiExtTab); });
  if (showAi) {
    const body = $('#ai-ext-body');
    if (S.aiExtTab === 'runs') {
      disposeAi();
      if (P) {
        const h = document.createElement('div');
        h.className = 'ai-host';
        h.setAttribute('data-own-events', '');
        body.replaceChildren(h);
        runsHost = h;
        runsView = mountBgRuns(h, runsCtx());
        markRunsSeen();
      }
    } else {
      disposeRuns();
      const h = document.createElement('div');
      h.className = 'ai-host';
      body.replaceChildren(h);
      mountAi(h, true);
    }
  } else {
    disposeAi();
  }
  markRail();
}
function renderRunsIndicators() {
  const { hasDot, pill } = summarizeRuns(bgJobs, getRunsSeenAt());
  const dot = $('#runs-dot'); if (dot) dot.hidden = !hasDot;
  const rdot = $('#runs-dot-rail'); if (rdot) rdot.hidden = !hasDot;
  const sb = $('#sb-runs');
  if (sb) {
    sb.hidden = !pill;
    if (pill) sb.innerHTML = (pill.kind === 'running' ? icon('loading', 12, 'spin') : icon('pass', 12)) + esc(pill.text);
  }
}
async function loadBgJobs() {
  if (!S.project) { bgJobs = []; renderRunsIndicators(); return; }
  try {
    const list = await get(`/api/projects/${encodeURIComponent(S.project)}/ai/jobs`);
    bgJobs = Array.isArray(list) ? list : [];
  } catch { bgJobs = []; }
  renderRunsIndicators();
  runsView?.update({ jobs: bgJobs });
}
function runsCtx() {
  return {
    projectId: S.project,
    role: String(ME().role || 'viewer').toLowerCase(),
    api: { get, post, patch },
    sources: S.sources, models: S.models, sourceId: S.source, model: S.aiModel,
    jobs: bgJobs,
    onSourceChange: (id) => { S.source = id; const ok = S.models.filter((x) => x.provider === src()?.provider); if (!ok.some((x) => x.id === S.aiModel)) S.aiModel = ok[0]?.id ?? null; refreshAi(); },
    onModelChange: (id) => { S.aiModel = id; refreshAi(); },
    onJobsSync: (list) => { bgJobs = list; renderRunsIndicators(); },
    openFile: (path) => { if (!isWork()) location.hash = 'code'; openFile(path); },
    toast,
  };
}
function disposeRuns() { runsView?.dispose(); runsView = runsHost = null; }
function renderSideRuns() {
  disposeRuns();
  if (!P) return;
  const h = document.createElement('div');
  h.className = 'ai-host';
  h.setAttribute('data-own-events', '');
  $('#side-body').replaceChildren(h);
  runsHost = h;
  runsView = mountBgRuns(h, runsCtx());
  markRunsSeen();
}
function disposeAi() { aiView?.dispose(); aiView = aiHost = null; disposeRuns(); }
function renderSideAi() { const h = document.createElement('div'); h.className = 'ai-host'; $('#side-body').replaceChildren(h); mountAi(h, true); }
function renderAiPage() {
  $('#v-page').innerHTML = `<div class="ai-page"><div class="ai-host" id="ai-main"></div>
    <aside class="ai-aside">
      <div><div class="sec-title" style="padding:0 0 8px">HOW SHARED AI WORKS</div><p class="muted" style="margin:0">Members connect their own provider API key and grant teammates access with a monthly cap. Keys are encrypted on the server and never shown again. Personal Pro or Plus plans can’t be shared: they’re licensed to one person.</p></div>
      <div><div class="sec-title" style="padding:0 0 8px">FILE EDITS</div><p class="muted" style="margin:0">When Kiln AI suggests a change, it shows up as a card with a diff. Any Editor can apply or reject it, and everyone sees the result.</p></div>
      <div><div class="sec-title" style="padding:0 0 8px">IN THIS PROJECT</div><div style="display:grid;gap:10px">${Object.values(U).filter((u) => u.role).map((u) => `<div style="display:flex;gap:10px;align-items:center">${av(u.id, '')}<span>${esc(u.name)}</span><span class="badge" style="margin-left:auto">${esc(u.role)}</span></div>`).join('')}</div></div>
      <a class="btn ghost" href="#prefs" data-tab="ai">${icon('key-round', 14)} Manage keys and grants</a>
    </aside></div>`;
  mountAi($('#ai-main'), false);
}
function refreshAi() {
  if (aiHost && !aiHost.isConnected) disposeAi();
  aiView?.update(aiCtx(aiHost?.id !== 'ai-main'));
  if (runsHost && !runsHost.isConnected) disposeRuns();
  runsView?.update(runsCtx());
}
async function loadAi() {
  try {
    const [sources, catalog] = await Promise.all([get('/api/ai/sources'), get('/api/ai/models')]);
    S.sources = sources;
    S.models = catalog.models;
    S.ollama = catalog.ollama.enabled;
  } catch { S.sources = []; }
  if (!src()) S.source = S.sources[0]?.id ?? null;
  const ok = S.models.filter((m) => m.provider === src()?.provider);
  if (!ok.some((m) => m.id === S.aiModel)) S.aiModel = ok[0]?.id ?? null;
}

// ---------- Hub: the Welcome editor (route #hub) ----------
function renderHub() {
  const mates = Object.values(U).filter((u) => u.id !== D.me && u.role);
  const cur = project();
  $('#v-page').innerHTML = `<div class="page-editor">
    <div class="tab-head">${icon('house', 14)}<span>Welcome</span></div>
    <div class="page welcome"><div class="page-in">
      <header class="wel-hero">${brandMark(48)}<div><h1 class="wel-title">Kiln</h1><p class="wel-sub">Code, chat, and build 3D together</p></div></header>
      <div class="wel-cols">
        <section class="wel-col" aria-labelledby="wel-start">
          <h2 class="wel-h" id="wel-start">Start</h2>
          <ul class="wel-list">
            <li><button class="wel-link" data-act="new-project">${icon('plus', 14)} New Project...</button></li>
            <li><button class="wel-link" data-act="gh-import">${icon('github', 14)} Import from GitHub...</button></li>
            <li><button class="wel-link" data-act="open-invite">${icon('link', 14)} Open invite link...</button></li>
          </ul>
          <h2 class="wel-h">Recent</h2>
          ${D.projects.length ? `<ul class="wel-list">${sortProjects(D.projects).map((p) => `<li><button class="wel-link ${p.id === S.project ? 'cur' : ''}" data-act="open-project" data-id="${esc(p.id)}" aria-label="Open ${esc(projectLabel(p))}"${p.id === S.project ? ' aria-current="true"' : ''}>${icon(p.personal ? 'user' : p.icon || 'code-xml', 14)} <span class="wel-name">${esc(projectLabel(p))}</span><span class="faint">${esc(p.role ?? '')} · ${p.online ?? 0} online${p.id === S.project ? ' · current' : ''}</span></button></li>`).join('')}</ul>`
            : '<p class="muted wel-empty">No projects yet. Create one, or open an invite link from a teammate.</p>'}
        </section>
        <section class="wel-col" aria-labelledby="wel-walk">
          <h2 class="wel-h" id="wel-walk">Walkthroughs</h2>
          <div class="wel-cards">
            <button class="wel-card" data-act="share"><span class="wel-card-t">Invite your team</span><span class="muted">Make a link for a role and send it yourself.</span></button>
            <a class="wel-card" href="#prefs" data-tab="ai"><span class="wel-card-t">Share AI keys (BYOK)</span><span class="muted">Connect your own provider key and share it with teammates under caps you set.</span></a>
            <button class="wel-card" data-act="model-open" ${cur ? '' : 'disabled'}><span class="wel-card-t">Open the 3D modeler</span><span class="muted">Build and edit a shared 3D scene with your team.</span></button>
          </div>
        </section>
      </div>
      ${cur ? `<div class="wel-cols wel-lower">
        <section class="wel-col" aria-labelledby="wel-act"><h2 class="wel-h" id="wel-act">Recent activity · ${esc(projectLabel(cur))}</h2>
          ${D.activity.length ? `<div class="wel-rows">${D.activity.map((a) => `<div class="wel-row">${av(a.who, 'sm', false)}<div class="grow"><div><b class="wel-b">${esc(userOf(a.who).name)}</b> ${esc(a.text)}</div><div class="faint">${esc(a.time)}${a.sub ? ` · ${esc(a.sub)}` : ''}</div></div></div>`).join('')}</div>` : '<p class="muted">Nothing yet.</p>'}
        </section>
        <section class="wel-col" aria-labelledby="wel-mates"><h2 class="wel-h" id="wel-mates">Teammates · ${mates.filter((u) => u.online).length} online</h2>
          ${mates.length ? `<div class="wel-rows">${mates.map((u) => `<div class="wel-row">${av(u.id, 'sm')}<div class="grow"><div>${esc(u.name)}</div><div class="faint">${esc(u.title || u.role)}</div></div><button class="icon-btn" data-act="dm-go" data-id="${esc(u.id)}" aria-label="Message ${esc(u.name)}" title="Message">${icon('message-square', 14)}</button></div>`).join('')}</div>` : '<p class="muted">Invite teammates with Share.</p>'}
        </section>
      </div>` : ''}
    </div></div></div>`;
}

// ---------- Search: across the open project's files ----------
function renderSearch() {
  const host = $('#view-search'); if (!host || !P) return;
  if ($('.sv', host)) return;
  const st = { q: '', rep: '', cs: false, ww: false, re: false, inc: '', exc: '', files: [], error: '', collapsed: new Set() };
  const ROWS_MAX = 2000; // shortcut: rows past this are not drawn (counts stay exact), upgrade: virtual list
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  host.innerHTML = `<div class="panel-head sv-head"><span class="sv-title">Search</span><span class="grow"></span>
    <button class="icon-btn" data-sv="refresh" title="Refresh" aria-label="Refresh search results">${icon('refresh', 14)}</button>
    <button class="icon-btn" data-sv="clear" title="Clear Search Results" aria-label="Clear search results">${icon('clear-all', 14)}</button>
    <button class="icon-btn" data-sv="collapse" title="Collapse All" aria-label="Collapse all results">${icon('collapse-all', 14)}</button>
  </div>
  <div class="sv">
    <div class="sv-row">
      <button class="icon-btn" data-sv="rep-toggle" aria-expanded="false" aria-controls="srep-row" title="Toggle Replace" aria-label="Toggle Replace">${icon('chevron-right', 14)}</button>
      <div class="sv-box">
        <input class="sv-in" id="sq" placeholder="Search" aria-label="Search" spellcheck="false" autocomplete="off">
        <span class="sv-opts">
          <button class="sv-tg" data-sv="cs" aria-pressed="false" title="Match Case (Alt+C)" aria-label="Match Case">${icon('case-sensitive', 14)}</button>
          <button class="sv-tg" data-sv="ww" aria-pressed="false" title="Match Whole Word (Alt+W)" aria-label="Match Whole Word">${icon('whole-word', 14)}</button>
          <button class="sv-tg" data-sv="re" aria-pressed="false" title="Use Regular Expression (Alt+R)" aria-label="Use Regular Expression">${icon('regex', 14)}</button>
        </span>
      </div>
      <button class="icon-btn" data-sv="det-toggle" aria-expanded="false" aria-controls="sdet" title="Toggle Search Details" aria-label="Toggle Search Details">${icon('ellipsis', 14)}</button>
    </div>
    <div class="sv-row sv-rep" id="srep-row" hidden>
      <span class="sv-chev-sp" aria-hidden="true"></span>
      <div class="sv-box"><input class="sv-in" id="srep" placeholder="Replace" aria-label="Replace" spellcheck="false" autocomplete="off"><button class="icon-btn" data-sv="repall" title="Replace All" aria-label="Replace All">${icon('replace-all', 14)}</button></div>
    </div>
    <div class="sv-det" id="sdet" hidden>
      <label class="sv-lbl" for="sinc">files to include</label><input class="input" id="sinc" placeholder="e.g. src, *.js" spellcheck="false" autocomplete="off">
      <label class="sv-lbl" for="sexc">files to exclude</label><input class="input" id="sexc" placeholder="e.g. node_modules, *.min.js" spellcheck="false" autocomplete="off">
    </div>
    <div class="sv-sum" id="ssum" role="status"></div>
  </div>
  <div class="sv-res" id="sres"></div>`;
  const $s = (s) => host.querySelector(s);
  const opts = () => ({ matchCase: st.cs, wholeWord: st.ww, regex: st.re, include: st.inc, exclude: st.exc });
  const entries = () => [...filesMap(P.proj.doc).entries()].map(([p, yt]) => [p, yt.toString()]);

  function run() {
    if (!P || !$s('#sres')) return;
    const r = st.q ? searchFiles(entries(), st.q, opts()) : { files: [], error: '' };
    st.files = r.files; st.error = r.error;
    paint();
  }

  function paint() {
    const sum = $s('#ssum'), res = $s('#sres');
    if (!st.q) { sum.className = 'sv-sum'; sum.textContent = ''; res.innerHTML = `<div class="empty">${icon('search', 24)}<div>Type to search all files.</div></div>`; return; }
    if (st.error) { sum.className = 'sv-sum sv-err'; sum.textContent = st.error; res.innerHTML = ''; return; }
    sum.className = 'sv-sum';
    if (!st.files.length) { sum.textContent = 'No results'; res.innerHTML = `<div class="empty">${icon('search-x', 24)}<div>No results for “${esc(st.q)}”.</div></div>`; return; }
    const hits = st.files.reduce((n, f) => n + f.matches.length, 0);
    sum.textContent = `${plural(hits, 'result')} in ${plural(st.files.length, 'file')}`;
    let budget = ROWS_MAX;
    res.innerHTML = st.files.map(({ path, matches }) => {
      const open = !st.collapsed.has(path);
      const slash = path.lastIndexOf('/');
      let rows = '';
      if (open) for (const m of matches) {
        if (budget-- <= 0) break;
        const p = previewOf(m.lineText, m.col, m.len);
        rows += `<button class="sv-m" data-act="goto" data-path="${esc(path)}" data-line="${m.line}" data-col="${m.col}" title="Line ${m.line}"><span class="sv-ln">${m.line}</span><span class="sv-txt">${esc(p.pre)}<mark class="sv-hit">${esc(p.hit)}</mark>${esc(p.post)}</span></button>`;
      }
      return `<div class="sv-file"><button class="sv-frow" data-sv="file" data-path="${esc(path)}" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right', 14, 'sv-caret')}${fileIcon(path)}<span class="sv-name">${esc(path.slice(slash + 1))}</span><span class="sv-dir">${slash > 0 ? esc(path.slice(0, slash)) : ''}</span><span class="badge sv-count">${matches.length}</span></button><div class="sv-matches">${rows}</div></div>`;
    }).join('');
  }

  function replaceAll() {
    if (!canEdit()) return toast('Viewers can’t replace text', 'info');
    if (!st.q) return;
    const o = opts();
    const r = searchFiles(entries(), st.q, o);
    if (r.error || !r.files.length) return run();
    const ms = filesMap(P.proj.doc);
    P.proj.doc.transact(() => {
      for (const { path } of r.files) {
        const yt = ms.get(path);
        if (!yt) continue;
        const a = yt.toString(), b = replaceInText(a, st.q, o, st.rep);
        if (a === b) continue;
        const c = changeSpan(a, b);
        yt.delete(c.start, c.del);
        if (c.ins) yt.insert(c.start, c.ins);
      }
    });
    const hits = r.files.reduce((n, f) => n + f.matches.length, 0);
    toast(`Replaced ${plural(hits, 'match')} in ${plural(r.files.length, 'file')}`);
    run();
  }

  let timer = 0;
  const later = () => { clearTimeout(timer); timer = setTimeout(run, 150); };
  const KEYS = { c: 'cs', w: 'ww', r: 're' };
  $s('#sq').addEventListener('input', (e) => { st.q = e.target.value; later(); });
  $s('#sq').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { clearTimeout(timer); run(); }
    else if (e.altKey && KEYS[e.key.toLowerCase()]) { e.preventDefault(); $s(`[data-sv=${KEYS[e.key.toLowerCase()]}]`).click(); }
  });
  $s('#srep').addEventListener('input', (e) => { st.rep = e.target.value; });
  $s('#sinc').addEventListener('input', (e) => { st.inc = e.target.value; later(); });
  $s('#sexc').addEventListener('input', (e) => { st.exc = e.target.value; later(); });
  host.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sv]');
    if (!b || !host.contains(b)) return;
    const a = b.dataset.sv;
    if (a === 'file') { const p = b.dataset.path; st.collapsed.has(p) ? st.collapsed.delete(p) : st.collapsed.add(p); paint(); }
    else if (a === 'collapse') { st.collapsed = new Set(st.files.map((f) => f.path)); paint(); }
    else if (a === 'refresh') run();
    else if (a === 'clear') { st.q = ''; $s('#sq').value = ''; st.files = []; st.error = ''; paint(); }
    else if (a === 'rep-toggle') { const row = $s('#srep-row'); row.hidden = !row.hidden; b.setAttribute('aria-expanded', String(!row.hidden)); b.innerHTML = icon(row.hidden ? 'chevron-right' : 'chevron-down', 14); if (!row.hidden) $s('#srep').focus(); }
    else if (a === 'det-toggle') { const d = $s('#sdet'); d.hidden = !d.hidden; b.setAttribute('aria-expanded', String(!d.hidden)); }
    else if (a === 'cs' || a === 'ww' || a === 're') { st[a] = !st[a]; b.setAttribute('aria-pressed', String(st[a])); run(); }
    else if (a === 'repall') replaceAll();
  });
  $s('#sq').focus();
}

// ---------- Source control (GitHub sync) ----------
let scmDispose = null;
function disposeScm() { scmDispose?.(); scmDispose = null; }
function renderScm() {
  const host = $('#view-scm'); if (!host) return;
  if (scmDispose) return;
  if (!P) {
    host.innerHTML = `<div class="page"><div class="page-in" style="max-width:640px"><div class="empty card" style="padding:40px;margin-top:40px">${icon('github', 28)}<div class="title">Open a project to sync it with GitHub</div><div class="muted">Or bring a repository in as a new project.</div><button class="btn primary" data-act="gh-import" style="margin-top:12px">${icon('download', 14)} Import from GitHub</button></div></div></div>`;
    return;
  }
  host.innerHTML = '<div class="scm-host" data-own-events style="height:100%"></div>';
  scmDispose = renderScmPage(host.firstChild, {
    projectId: P.id, role: ME().role, api: { get, post, put, del }, toast, openFile: (path) => { location.hash = 'code'; openFile(path); },
    onRealtime: (fn) => rt.on('project.github', fn),
  });
}

const TABS = [['profile', 'user', 'Profile'], ['ai', 'key-round', 'Kiln AI'], ['members', 'users', 'Members'], ['privacy', 'shield', 'Account'], ['appearance', 'palette', 'Appearance']];
// Settings editor: a search box, a table of contents on the left and one row per setting.
function renderSettings() {
  $('#v-page').innerHTML = `<div class="page-editor">
    <div class="tab-head">${icon('settings', 14)}<span>Settings</span></div>
    <div class="set-search">${icon('search', 14)}<input class="input" id="set-q" placeholder="Search settings" aria-label="Search settings"></div>
    <div class="settings"><nav class="set-nav" aria-label="Settings sections">${TABS.map(([k, , t]) => `<button class="${S.settingsTab === k ? 'on' : ''}" data-act="set-tab" data-v="${k}"${S.settingsTab === k ? ' aria-current="true"' : ''}>${t}</button>`).join('')}</nav>
    <div class="set-main"><div class="set-in" id="set-in">${settingsBody()}</div></div></div></div>`;
  $('#set-q').addEventListener('input', applySettingsFilter);
}
// One setting: 'Category: Title' over a muted description, the control below. Simple controls are labels; complex ones use div.
const setRow = (cat, title, desc, control, tag = 'label') => `<${tag} class="set-row" data-set-row><span class="set-meta"><span class="set-name">${cat ? `<b>${esc(cat)}:</b> ` : ''}${esc(title)}</span>${desc ? `<span class="set-desc">${esc(desc)}</span>` : ''}</span><span class="set-ctl">${control}</span></${tag}>`;
function applySettingsFilter() {
  const q = ($('#set-q')?.value || '').trim().toLowerCase();
  const host = $('#set-in'); if (!host) return;
  host.querySelectorAll('[data-set-row]').forEach((r) => { r.hidden = !!q && !r.textContent.toLowerCase().includes(q); });
  host.querySelectorAll('.set-sec').forEach((s) => { s.hidden = !!q && !s.textContent.toLowerCase().includes(q); });
}
function settingsBody() {
  const t = S.settingsTab, me = ME();
  if (t === 'profile') return `<div class="set-sec"><h2 class="title">Profile</h2><div class="profile">${av(D.me, 'xl', false)}<div><div class="title">${esc(me.name)}</div><div class="muted">${esc(me.email)}</div><div class="faint">${esc(me.title || '')}${me.role ? ` · ${esc(me.role)} in ${esc(project()?.name ?? '')}` : ''}</div></div></div></div>
    <form class="set-sec" data-form="profile"><h2 class="title">Account details</h2>
      ${setRow('Profile', 'Display Name', 'Shown to teammates in chat, on cursors and in the member list.', `<input class="input" name="name" value="${esc(me.name)}" maxlength="80" required>`)}
      <div class="set-row" data-set-row><span class="set-meta"><span class="set-name" id="em-label"><b>Profile:</b> Email Address</span><span class="set-desc">Used to sign in and for account messages.</span></span><span class="set-ctl"><input class="input" value="${esc(me.email)}" readonly aria-readonly="true" aria-labelledby="em-label"><span class="email-status" id="email-status">${emailStatusHtml()}</span></span></div>
      ${setRow('Profile', 'Title', 'Your role or job, shown under your name.', `<input class="input" name="title" value="${esc(me.title || '')}" maxlength="80">`)}
      ${setRow('Profile', 'Colour', 'Your colour for cursors and avatars.', `<input type="color" name="color" value="${esc(me.color)}" aria-label="Your colour for cursors and avatars">`)}
      <div class="save-bar"><button class="btn primary lg" type="submit">Save changes</button></div></form>`;
  if (t === 'ai') return aiSettings();
  if (t === 'members') return membersBody();
  if (t === 'appearance') return `<div class="set-sec"><h2 class="title">Appearance</h2>
    ${setRow('Appearance', 'Color Theme', 'Colours for the editor, side bars, menus and dialogs.', `<select class="input" data-act="theme" aria-label="Color Theme">${THEMES.map((th) => `<option value="${esc(th.id)}" ${th.id === getTheme() ? 'selected' : ''}>${esc(th.label)}</option>`).join('')}</select>`)}</div>`;
  return `<div class="set-sec"><h2 class="title">Sign Out</h2>
    ${setRow('Account', 'Sign Out', 'Signs you out on this device. Your other devices stay signed in.', `<button class="btn ghost lg" data-act="sign-out">${icon('log-out', 15)} Sign out</button>`, 'div')}</div>
    <form class="set-sec" data-form="password"><h2 class="title">${S.hasPassword === false ? 'Set a Password' : 'Change Password'}</h2>
      ${S.hasPassword === false ? '' : setRow('Account', 'Current Password', '', '<input class="input" type="password" name="current" autocomplete="current-password" required>')}
      ${setRow('Account', 'New Password', `${S.hasPassword === false ? 'Also lets you sign in with your email. ' : ''}At least 10 characters. Signs you out everywhere else.`, '<input class="input" type="password" name="next" minlength="10" autocomplete="new-password" required>')}
      <div class="save-bar"><button class="btn primary lg" type="submit">${S.hasPassword === false ? 'Set password' : 'Change password'}</button></div></form>`;
}
// AI settings in the VS Code Settings-editor look: each setting is a title, a description and a control.
// Personal ChatGPT or Claude plans are never shared; only provider API keys are, with per-member caps.
function aiSettings() {
  const mates = S.members.filter((m) => m.id !== D.me);
  const pending = S.grants.received.filter((g) => g.status === 'pending');
  const providerName = (v) => PROVIDERS.find(([x]) => x === v)?.[1] ?? v;
  return `<div class="ai-set">
    <p class="ai-set-note">${icon('info', 14)}<span>Share API keys, not subscriptions. Personal ChatGPT or Claude plans are for your own use under their terms; share a provider API key with per-member caps instead.</span></p>
    ${pending.length ? `<div class="ai-set-row"><div class="ai-set-title">Kiln AI: Grants for You</div><div class="ai-set-desc">Teammates who offer you access to their key. Accepting lets you use it, up to the cap they set.</div>
      <div class="ai-set-ctl"><table class="ai-set-table"><thead><tr><th>Owner</th><th>Key</th><th class="num">Cap</th><th></th></tr></thead><tbody>${pending.map((g) => `<tr><td>${esc(g.ownerName)}</td><td>${esc(g.keyLabel)}</td><td class="num">$${g.monthlyCapUsd}/mo</td><td class="num"><button class="btn primary" data-act="grant-accept" data-id="${esc(g.id)}">Accept</button></td></tr>`).join('')}</tbody></table></div></div>` : ''}
    <div class="ai-set-row">
      <div class="ai-set-title">Kiln AI: Provider Keys</div>
      <div class="ai-set-desc">Connect a provider API key to use AI yourself and share it with teammates under caps you set. Keys are encrypted on the server and never shown again. Personal Pro or Plus plans can’t be shared.</div>
      <div class="ai-set-ctl">
        ${S.keys.length ? `<table class="ai-set-table"><thead><tr><th>Provider</th><th>Label</th><th>Key</th><th>Owner</th><th class="num">Grants</th><th></th></tr></thead><tbody>${S.keys.map((k) => `<tr><td>${esc(providerName(k.provider))}</td><td>${esc(k.label)}</td><td class="mono">${esc(k.hint)}</td><td>You</td><td class="num">${S.grants.given.filter((g) => g.keyId === k.id).length}</td><td class="num"><button class="btn danger" data-act="key-remove" data-id="${esc(k.id)}">Remove</button></td></tr>`).join('')}</tbody></table>` : '<div class="ai-set-empty">No provider keys connected yet.</div>'}
        <form class="ai-set-form" data-form="key">
          <div class="grid2"><label class="field"><span>Provider</span><select class="input" name="provider">${providerChoices(S.ollama).map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}</select></label>
          <label class="field" data-key-field><span>API key</span><input class="input mono" name="key" type="password" placeholder="sk-ant-..." autocomplete="off" required></label></div>
          <div class="caption" data-models>${modelLines(S.models, 'anthropic').map(esc).join('<br>')}</div>
          <div class="ai-set-warn">${icon('triangle-alert', 14)}<p style="margin:0">AI usage on your API key is billed to you by the provider. Shared access can use up credits quickly, especially with large files or many teammates. Set caps you are comfortable with. Kiln does not control provider pricing or limits.</p></div>
          <label class="check"><input type="checkbox" name="c1" required> I understand usage is billed to me.</label>
          <label class="check"><input type="checkbox" name="c2" required> I have accepted this provider’s terms, which allow use in team apps.</label>
          <div class="ai-set-actions"><button class="btn primary lg" type="submit">${icon('plug', 15)} Connect key</button><span class="caption">Encrypted and never shown again.</span></div>
        </form>
      </div>
    </div>
    <div class="ai-set-row">
      <div class="ai-set-title">Kiln AI: Grant Access</div>
      <div class="ai-set-desc">Each teammate gets a monthly cap. They never see your key. Revoke a grant to stop their access at once.</div>
      <div class="ai-set-ctl">
        ${S.grants.given.length ? `<table class="ai-set-table"><thead><tr><th>Member</th><th>Key</th><th>Status</th><th class="num">Used</th><th></th></tr></thead><tbody>${S.grants.given.map((g) => { const p = g.monthlyCapUsd ? Math.round((g.usedUsd / g.monthlyCapUsd) * 100) : 0; return `<tr><td>${esc(g.granteeName)}</td><td>${esc(g.keyLabel)}</td><td><span class="badge ${g.status === 'accepted' ? 'ok' : ''}">${g.status === 'accepted' ? 'Accepted' : 'Invited'}</span></td><td class="num"><span class="mono">$${g.usedUsd.toFixed(2)} of $${g.monthlyCapUsd}</span><div class="meter" style="margin-top:4px"><div class="bar"><i style="width:${Math.min(p, 100)}%"></i></div></div></td><td class="num"><button class="btn danger" data-act="grant-revoke" data-id="${esc(g.id)}" data-name="${esc(g.granteeName)}">Revoke</button></td></tr>`; }).join('')}</tbody></table>` : '<div class="ai-set-empty">No grants yet.</div>'}
        <form class="ai-set-form" data-form="grant">
          <div class="grid2"><label class="field"><span>Member</span><select class="input" name="who">${mates.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></label>
          <label class="field"><span>Monthly cap (USD)</span><input class="input mono" name="cap" type="number" min="0.5" max="1000" step="0.5" value="20" required></label></div>
          <label class="field"><span>Key</span><select class="input" name="key">${S.keys.map((k) => `<option value="${esc(k.id)}">${esc(k.label)}</option>`).join('')}</select></label>
          <label class="check"><input type="checkbox" name="c" required> Enable this access. I understand the member’s usage is billed to my key, up to the cap.</label>
          <div class="ai-set-actions"><button class="btn primary lg" type="submit" ${S.keys.length && mates.length ? '' : 'disabled'}>${icon('send', 15)} Send grant</button>${S.keys.length ? '' : '<span class="caption">Connect a key first</span>'}</div>
        </form>
      </div>
    </div>
  </div>`;
}
const ROLE_RANK = { Viewer: 0, Editor: 1, Admin: 2, Owner: 3 };
function membersBody() {
  if (!project()) return `<div class="set-sec"><p>Open a project first.</p></div>`;
  if (isPersonal()) return `<div class="set-sec"><h2 class="title">Members</h2><p class="muted">${PERSONAL_MSG}</p><button class="btn primary" data-act="new-project">${icon('plus', 14)} New Project...</button></div>`;
  const myRole = ME().role;
  const canManage = (m) => m.id !== D.me && m.role !== 'Owner' && (myRole === 'Owner' || (myRole === 'Admin' && m.role !== 'Admin'));
  const roleSel = (m) => canManage(m)
    ? `<select class="input mem-role" data-act="role" data-id="${esc(m.id)}" aria-label="Role for ${esc(m.name)}">${['Admin', 'Editor', 'Viewer'].filter((r) => myRole === 'Owner' || r !== 'Admin').map((r) => `<option ${m.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select>`
    : `<span class="badge ${m.role === 'Owner' ? 'accent' : ''}">${esc(m.role)}</span>`;
  return `${isAdmin() ? `<div class="set-sec"><h2 class="title">Invite Teammates</h2><p>Make a link for a role, then send it yourself. Links work up to 10 times and expire in 7 days.</p>
      <div class="invite-box"><input class="input mono" readonly value="${esc(S.lastInvite?.url ?? '')}" placeholder="Create a link to share" aria-label="Invite link" id="inv-link"><select class="input" data-act="link-role" aria-label="Link role">${['Editor', 'Viewer', ...(myRole === 'Owner' ? ['Admin'] : [])].map((r) => `<option ${S.linkRole === r ? 'selected' : ''}>${r}</option>`).join('')}</select><button class="btn primary lg" data-act="make-link">${icon('link', 15)} ${S.lastInvite ? 'New link' : 'Create link'}</button>${S.lastInvite ? `<button class="btn ghost lg" data-act="copy-link">${icon('copy', 15)} Copy</button>` : ''}</div></div>` : ''}
    <div class="set-sec"><h2 class="title">Members · ${S.members.length}</h2>
      <table class="mem-table"><thead><tr><th scope="col">Member</th><th scope="col">Role</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>
      ${S.members.map((m) => `<tr>
        <td><div class="mem-who">${av(m.id, 'sm', false)}<div class="grow"><div>${esc(m.name)}${m.id === D.me ? ' <span class="faint">(you)</span>' : ''}</div><div class="faint mem-mail">${esc(m.email)}</div></div></div></td>
        <td>${roleSel(m)}</td>
        <td class="mem-acts">${myRole === 'Owner' && m.id !== D.me ? `<button class="btn ghost" data-act="transfer-owner" data-id="${esc(m.id)}" data-name="${esc(m.name)}">Make owner</button>` : ''}${canManage(m) ? `<button class="icon-btn" data-act="remove-member" data-id="${esc(m.id)}" data-name="${esc(m.name)}" aria-label="Remove ${esc(m.name)}" title="Remove">${icon('user-minus', 16)}</button>` : m.id === D.me && m.role !== 'Owner' ? `<button class="btn ghost" data-act="leave-project">Leave</button>` : ''}</td>
      </tr>`).join('')}</tbody></table></div>
    ${isAdmin() ? `<div class="set-sec"><h2 class="title">Invite Links</h2>${S.invites.filter((i) => i.status === 'active').length ? `<div class="list">${S.invites.filter((i) => i.status === 'active').map((v) => `<div class="li"><span class="ai-av" style="background:var(--bg-elev);color:var(--text-2)">${icon('link', 13)}</span><div class="grow"><div>${esc(v.role)} link${v.email ? ` for ${esc(v.email)}` : ''}</div><div class="sub">${v.uses} of ${v.maxUses} used · expires ${new Date(v.expiresAt).toLocaleDateString()}</div></div><button class="btn danger" data-act="revoke-invite" data-id="${esc(v.id)}">Revoke</button></div>`).join('')}</div>` : `<div class="empty card" style="padding:20px">${icon('inbox', 20)}<div>No active invite links.</div></div>`}</div>` : ''}
    <div class="set-sec"><h2 class="title">Roles</h2><div class="list">${[['Owner', 'Everything, including transfer and delete'], ['Admin', 'Invite, change roles below Admin'], ['Editor', 'Edit files and 3D, run code, prompt AI'], ['Viewer', 'Read code, watch runs, chat and read the AI thread']].map(([r, d]) => `<div class="li" style="min-height:30px"><b style="font-weight:600;width:72px">${r}</b><span class="muted">${d}</span></div>`).join('')}</div></div>
    ${myRole === 'Owner' ? `<div class="set-sec"><h2 class="title">Danger Zone</h2><div><button class="btn danger" data-act="delete-project">${icon('trash-2', 14)} Delete ${esc(project().name)}</button></div></div>` : ''}`;
}

async function loadSettingsData() {
  const t = S.settingsTab, gen = connectGen;
  try {
    const me = await auth.me(); S.hasPassword = me.hasPassword; noteAccount(me);
    if (t === 'ai') { [S.keys, S.grants] = await Promise.all([get('/api/ai/keys'), get('/api/ai/grants')]); if (S.project && gen === connectGen) { const members = await get(`/api/projects/${S.project}/members`); if (gen === connectGen) S.members = members; } }
    if (t === 'members' && S.project && gen === connectGen) { const members = await get(`/api/projects/${S.project}/members`); if (gen !== connectGen) return; const invites = isAdmin() ? await get(`/api/projects/${S.project}/invites`) : []; if (gen !== connectGen) return; S.members = members; S.invites = invites; }
  } catch (e) { toast(e.message, 'triangle-alert'); }
  if (S.route === 'prefs' && S.settingsTab === t && $('#set-in')) { $('#set-in').innerHTML = settingsBody(); applySettingsFilter(); }
}

// ---------- Layer: popovers, dialogs, toasts, notifications ----------
let lastFocus;
// Toasts sit bottom-right above the status bar. ic is the icon; triangle-alert and circle-alert are errors (red), the rest info (blue).
const TOAST_TONE = { 'triangle-alert': 'err', 'circle-alert': 'err' };
// action: optional { label, run } for a blue button in the toast, such as Undo; it stays a little longer.
function toast(msg, ic = 'circle-check', action) {
  const host = $('#toasts'); if (!host) return;
  const t = document.createElement('div');
  t.className = `toast ${TOAST_TONE[ic] ?? 'info'}`; t.setAttribute('role', 'status');
  t.innerHTML = `<span class="toast-ic">${icon(ic, 16)}</span><span class="toast-msg">${esc(msg)}</span>`;
  if (action) {
    const b = Object.assign(document.createElement('button'), { className: 'btn primary', type: 'button', textContent: action.label });
    b.onclick = () => { t.remove(); action.run(); };
    t.appendChild(b);
  }
  const x = Object.assign(document.createElement('button'), { className: 'icon-btn toast-x', type: 'button' });
  x.innerHTML = icon('x', 14); x.setAttribute('aria-label', 'Dismiss notification');
  x.onclick = () => t.remove();
  t.appendChild(x);
  host.appendChild(t);
  setTimeout(() => t.remove(), action ? 8000 : 3600);
}
function closeLayer() { if ($('#layer')) $('#layer').innerHTML = ''; lastFocus?.focus?.(); }
function popover(anchor, html, align = 'left') {
  lastFocus = anchor;
  const r = anchor.getBoundingClientRect();
  // Anchors in the status bar sit at the bottom edge: open the menu upward so its items stay on screen.
  const vert = r.bottom + 240 < innerHeight ? `top:${r.bottom + 6}px` : `bottom:${innerHeight - r.top + 6}px`;
  $('#layer').innerHTML = `<div class="pop" style="${vert};${align === 'right' ? `right:${innerWidth - r.right}px` : `left:${r.left}px`}">${html}</div>`;
  $('#layer .pop button, #layer .pop a')?.focus();
}
// Modal dialog, centred over a scrim: title row, body, right-aligned buttons in foot.
function dialog(title, body, foot = '', wide = false) {
  lastFocus = document.activeElement;
  $('#layer').innerHTML = `<div class="scrim" data-act="scrim"><div class="dialog ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="dlg-h"><h2 class="dlg-title">${esc(title)}</h2><button class="icon-btn" data-act="close" aria-label="Close">${icon('x', 14)}</button></div><div class="dlg-b">${body}</div>${foot ? `<div class="dlg-f">${foot}</div>` : ''}</div></div>`;
  ($('#layer .dialog input:not([readonly]), #layer .dialog textarea') || $('#layer .dialog button'))?.focus();
}
function confirmDialog(title, text, okLabel, onOk) {
  dialog(title, `<p style="margin:0" class="muted">${esc(text)}</p>`, `<button class="btn ghost lg" data-act="close">Cancel</button><button class="btn danger lg" id="dlg-ok">${esc(okLabel)}</button>`);
  $('#dlg-ok').onclick = () => { closeLayer(); onOk(); };
}
// One-field dialog; onOk(value) may throw to show an inline error.
function promptDialog(title, label, value, okLabel, onOk) {
  dialog(title, `<label class="field"><span>${esc(label)}</span><input class="input mono" id="pd" value="${esc(value)}" aria-label="${esc(label)}"></label><div class="caption" id="pd-err" role="alert" style="color:#F85149"></div>`, `<button class="btn ghost lg" data-act="close">Cancel</button><button class="btn primary lg" id="pd-ok">${esc(okLabel)}</button>`);
  const go = async () => { try { await onOk($('#pd').value.trim()); closeLayer(); } catch (e) { $('#pd-err').textContent = e.message; } };
  $('#pd-ok').onclick = go;
  $('#pd').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
}
function renderNotifs() {
  const n = S.notifs.filter((x) => !x.read).length;
  const el = $('#ncount'); if (el) { el.textContent = n; el.hidden = !n; }
}
// Notification center: a VS Code panel anchored bottom-right. The bell and Notifications: Toggle Notifications open and close it.
function notifsHtml() {
  return `<section class="notif-center" role="region" aria-label="Notifications"><div class="nc-head"><span>NOTIFICATIONS</span><span class="nc-acts">
    <button class="icon-btn" data-act="notif-read" aria-label="Mark all as read" title="Mark all as read">${icon('check', 14)}</button>
    <button class="icon-btn" data-act="notif-clear" aria-label="Clear all notifications" title="Clear all">${icon('trash-2', 14)}</button>
    <button class="icon-btn" data-act="close" aria-label="Close notifications" title="Close">${icon('x', 14)}</button></span></div>
    <div class="nc-list">${S.notifs.length ? S.notifs.slice(0, 30).map((n) => `<div class="notif ${esc(n.type)}"><span class="ni">${icon(n.icon || 'bell', 14)}</span><div style="flex:1"><div>${esc(n.text)}</div><time>${esc(n.time)}</time>${n.type === 'ai' && !n.read ? `<div class="acts"><a class="btn ghost" href="#prefs" data-tab="ai">Review in AI settings</a></div>` : ''}</div></div>`).join('')
    : `<div class="empty">${icon('bell-off', 22)}<div>You’re all caught up.</div></div>`}</div></section>`;
}
function toggleNotifs() {
  if ($('#layer .notif-center')) return closeLayer();
  lastFocus = document.activeElement;
  $('#layer').innerHTML = notifsHtml();
}
function refreshNotifs() { if ($('#layer .notif-center')) $('#layer').innerHTML = notifsHtml(); }
// Share dialog: create an invite link for this project and copy it. Only Owners and Admins can create links.
function shareDialog() {
  if (!project()) return toast('Open a project first', 'info');
  if (isPersonal()) return toast(PERSONAL_MSG, 'info', { label: 'New Project...', run: () => A['new-project']() });
  dialog(`Share ${project().name}`, `<p style="margin:0" class="muted">Teammates join with an invite link. Links work up to 10 times and expire in 7 days.</p>
    ${isAdmin() ? `<div class="invite-box"><input class="input mono" id="sh-link" readonly placeholder="Create a link to share" aria-label="Invite link"><button class="btn primary" id="sh-make">${icon('link', 14)} Create link</button><button class="btn ghost" id="sh-copy" hidden>${icon('copy', 14)} Copy</button></div>` : '<p style="margin:0" class="muted">Only the Owner and Admins can create invite links.</p>'}`,
    '<button class="btn ghost lg" data-act="go" data-v="members">Manage members</button>');
  $('#sh-make')?.addEventListener('click', async () => {
    try { const inv = await post(`/api/projects/${S.project}/invites`, { role: S.linkRole }); $('#sh-link').value = inv.url; $('#sh-copy').hidden = false; }
    catch (e) { toast(e.message, 'triangle-alert'); }
  });
  $('#sh-copy')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#sh-link').value); toast('Invite link copied'); }
    catch { $('#sh-link').select(); toast('Copy is blocked here, the link is selected', 'info'); }
  });
}

// ---------- Projects: connect, switch, bootstrap ----------
// Bumped by every connectProject. A bootstrap that returns after a newer switch started is dropped, so it cannot set the old project's roles.
let connectGen = 0;
async function loadBootstrap(projectId) {
  const gen = connectGen;
  const b = await get('/api/bootstrap' + (projectId ? `?project=${encodeURIComponent(projectId)}` : ''));
  if (gen !== connectGen) return false;
  D.me = b.me; D.users = U = b.users; D.projects = b.projects; D.activity = b.activity; D.notifications = b.notifications;
  S.notifs = b.notifications ?? [];
  setLocalUser({ id: D.me, name: ME().name, color: ME().color });
  return true;
}
function disconnectProject() {
  ++connectGen;
  disposeAi(); disposeScm(); historyPanel?.close(); for (const id of ['view-search', 'view-scm', 'view-chat']) { const v = $('#' + id); if (v) v.innerHTML = ''; } bgJobs = []; renderRunsIndicators();
  if (!P) return;
  for (const off of P.offs) off();
  disposeChat('page'); disposeChat('side');
  P.chat.dispose();
  rt.send({ t: 'presence.leave', projectId: P.id });
  sceneBind?.destroy(); scenePres?.dispose(); sceneBind = scenePres = null;
  preview?.dispose(); preview = null;
  P.proj.release(); P.scene?.release();
  P = null;
  extHost.disconnectProject();
}
async function connectProject(id) {
  if (P?.id === id) return;
  disconnectProject();
  const gen = connectGen;
  S.project = id; localStorage.setItem('kiln.project', id);
  S.openTabs = []; S.active = null; S.openDirs = new Set(['src']);
  S.members = []; S.invites = []; S.lastInvite = null; // per-project settings; the old project's invite link must not show here
  if (!await loadBootstrap(id)) return; // a newer switch started while this one was loading
  const proj = openDoc('project:' + id);
  const chat = createChatStore({ api: { get, post, patch, del }, rt, meId: D.me });
  P = { id, proj, scene: null, chat, offs: [] };
  P.offs.push(observeFiles(proj.doc, moves => {
    if (P?.proj !== proj) return;
    const next = moves.get(S.active);
    S.openTabs = S.openTabs.map(path => moves.get(path) ?? path);
    if (next) openFile(next);
    const files = filesMap(proj.doc);
    for (const path of [...S.openTabs]) if (!files.has(path)) closeTab(path);
    renderTree(); renderTabs(); notifyExtensionsWorkspaceChanged();
  }));
  const onAware = () => syncViewers();
  proj.awareness.on('change', onAware); P.offs.push(() => proj.awareness.off('change', onAware));
  P.offs.push(proj.onStatus((st) => { if (st === 'rejected') toast('Sync stopped. Copy unsaved edits before reloading.', 'triangle-alert'); if (st === 'denied') toast('You no longer have access to this project', 'triangle-alert'); }));
  P.offs.push(chat.subscribe(() => { renderChatBadge(); if (S.sideOpen && S.side === 'chat' && isWork()) syncSideChatPicker(); }));
  rt.send({ t: 'presence.join', projectId: id });
  ed?.attachProject(proj.doc, proj.awareness, id);
  ed?.setReadOnly(!canEdit());
  if (M) M.reattach();
  chat.loadProject(id).then(() => { if (gen !== connectGen) return; const c = chat.state.channels.find((x) => x.name === 'general') ?? chat.state.channels[0]; if (c && !chat.state.activeId) chat.select(c.id); if (S.route === 'messages') renderMessages(); if (isWork()) renderSide(); }).catch((e) => toast(e.message, 'triangle-alert'));
  // Background jobs only update the banner. They never take over the editor: the stream goes to every
  // member, and swapping their editor to a read-only preview would block everyone's typing.
  const jobLive = new Map(); // jobId -> { path }
  const paintJobBanner = () => {
    const banner = $('#ai-live-banner'), label = $('#ai-live-text');
    if (!banner || !label) return;
    const last = [...jobLive.values()].pop();
    if (!last) { banner.hidden = true; return; }
    label.textContent = `Background AI run is writing ${last.path}${jobLive.size > 1 ? ` (+${jobLive.size - 1} more)` : ''}`;
    banner.hidden = false;
  };
  P.offs.push(rt.on('ai.job.chunk', (msg) => {
    if (!msg || !msg.jobId) return;
    if (msg.done) jobLive.delete(msg.jobId);
    else if (msg.path) jobLive.set(msg.jobId, { path: msg.path });
    else return;
    paintJobBanner();
  }));
  P.offs.push(rt.on('ai.job', (msg) => { const j = msg?.job; if (!j || j.projectId !== id) return; if (j.status !== 'running' && jobLive.delete(j.id)) paintJobBanner(); bgJobs = upsertJob(bgJobs, j); if (isWork() && S.leftPane === 'ai' && S.aiExtTab === 'runs') markRunsSeen(); else renderRunsIndicators(); runsView?.onJobEvent(j); }));
  loadAi().then(() => { refreshAi(); loadBgJobs(); });
  extHost.syncFromServer(id, { get, post, patch, del });
  P.offs.push(rt.on('extensions.changed', () => { if (P?.id === id) extHost.syncFromServer(id, { get, post, patch, del }); }));
  if (await proj.whenSynced === false) return;
  if (gen !== connectGen) return;
  renderTree();
  openFirstFile();
}
function openFirstFile() {
  if (!P || S.active || !isWork()) return;
  const files = filesMap(P.proj.doc);
  const first = ['main.py', 'README.md', 'index.html'].find((p) => files.has(p)) ?? [...files.keys()][0];
  if (first) openFile(first);
}
// Keep the side panel's conversation button and its open quick pick in step, without remounting the message view.
function syncSideChatPicker() {
  const btn = $('[data-act=side-channel]'); if (!btn || !P) return;
  const cur = sideChatAll().find((c) => c.id === P.chat.state.activeId);
  const row = btn.querySelector('.side-chat-row');
  if (cur && row) row.innerHTML = sideChatRow(cur);
  if (sidePickOpen) renderSidePick();
}

// ---------- Router ----------
const isWork = () => ['code', 'modeler', 'ai', 'extensions', 'search', 'scm'].includes(S.route);
function route() {
  const link = takeEmailLink(location, history); // strips the token from the URL at once
  if (link && handleEmailLink(link)) return;
  let r = location.hash.slice(1) || 'hub';
  if (r.startsWith('open=')) { const id = r.slice(5); history.replaceState(null, '', '#code'); if (getToken() && /^p_[A-Za-z0-9_-]{12}$/.test(id)) { connectProject(id).then(route).catch((e) => { toast(e.message, 'triangle-alert'); location.hash = 'hub'; }); return; } r = 'hub'; }
  if (r.startsWith('invite=')) { localStorage.setItem('kiln.invite', r.slice(7)); history.replaceState(null, '', location.pathname + location.search); return boot(); }
  if (!ROUTES.has(r)) r = 'hub';
  if (!getToken()) r = 'signin';
  else if (r === 'signin') r = 'hub';
  if (r === 'members') { S.settingsTab = 'members'; r = 'prefs'; }
  if (NEEDS_PROJECT.has(r) && !P) r = 'hub';
  if (location.hash.slice(1) !== r && !(r === 'prefs' && location.hash === '#members')) history.replaceState(null, '', '#' + r);
  S.route = r;
  const app = $('#app');
  if (r === 'signin') { disconnectProject(); bg3d?.dispose(); bg3d = null; runPanel?.dispose(); runPanel = null; historyPanel?.dispose(); historyPanel = null; M?.dispose(); M = mP = assetClient = null; app.innerHTML = signinHtml(); initSigninArt(); loadProviders(); return; }
  if (!$('.shell')) { signinBg3d?.dispose(); signinBg3d = null; app.innerHTML = shellHtml(); ensureBg3d(); initDivider(); initShell(); renderNotifs(); renderOnline(); }
  closeLayer();
  disposeChat('page');
  const work = isWork();
  $('#v-work').hidden = !work; $('#v-page').hidden = work;
  // Side bar: work routes and Chat show it; Projects and Settings are full-width "editors".
  applySideVisibility();
  if (r === 'messages') { S.leftPane = 'chat'; renderLeftPane(); }
  markRail();
  $('#side').hidden = !work;
  if (work) {
    if (r === 'ai') S.leftPane = 'ai';
    else if (r === 'extensions') S.leftPane = 'extensions';
    else if (r === 'search' || r === 'scm') S.leftPane = r;
    else if (r === 'code' && S.leftPane !== 'ai' && S.leftPane !== 'extensions' && !String(S.leftPane).startsWith('ext:')) S.leftPane = 'explorer';
    ensureBg3d();
    ensureEditor().then(() => { if (S.active) ed.openInEditor(S.active); });
    ensureRunPanel();
    renderTree(); renderTabs(); renderLeftPane();
    if (r === 'modeler') { S.pane = '3d'; if (S.model === 'off') setModel('split'); else showPane(); }
    renderSide();
  } else M?.pause(true);
  if (r === 'code' && S.model !== 'off' && S.pane === '3d') M?.pause(false);
  if (r === 'prefs') loadSettingsData();
  ({ hub: renderHub, messages: renderMessages, prefs: renderSettings }[r])?.();
  if (aiHost && !aiHost.isConnected) disposeAi();
}
function markRail() {
  let k = S.route === 'prefs' ? (S.settingsTab === 'profile' ? 'profile' : 'prefs') : S.route;
  if (isWork() && S.route !== 'modeler') k = ['ai', 'extensions', 'search', 'scm'].includes(S.leftPane) ? S.leftPane : String(S.leftPane).startsWith('ext:') ? '' : 'code';
  $$('.rail a').forEach((a) => { const on = a.dataset.r === k; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
}
// Side bar (primary) visibility: hidden by Ctrl+B or by clicking the active activity bar icon; always hidden where there is no side bar.
function applySideVisibility() {
  const show = (isWork() || S.route === 'messages') && !S.sideHidden;
  $('#sidebar').hidden = !show; $('#sash-side').hidden = !show;
  markRail();
}
// The side bar belongs to the project views; the Welcome and Settings pages have none, so say so instead of doing nothing.
function toggleSideBar() {
  if (!isWork() && S.route !== 'messages') return toast('The side bar opens in Code, Search, Source Control, Extensions, 3D Modeler and Kiln AI.', 'info');
  S.sideHidden = !S.sideHidden; applySideVisibility();
}
// Secondary side bar (team chat).
function toggleAuxBar() { S.sideOpen = !S.sideOpen; if (!isWork()) location.hash = 'code'; else renderSide(); }
// Shows one activity view: code | search | scm | extensions.
function showView(view) {
  if (!P) return;
  S.sideHidden = false;
  S.leftPane = view === 'code' ? 'explorer' : view;
  if (location.hash.slice(1) === view) route(); else location.hash = view;
}
function toggleAiPane() {
  if (!P) return;
  if (!isWork()) { S.leftPane = 'ai'; location.hash = 'ai'; return; }
  S.leftPane = S.leftPane === 'ai' ? 'explorer' : 'ai';
  S.route = S.leftPane === 'ai' ? 'ai' : 'code';
  history.replaceState(null, '', '#' + S.route);
  renderLeftPane();
}
function initShell() {
  if (!$('#shell')) return;
  mountMenuBar($('#tb-menu'));
  initSideSash($('#sash-side'), $('#shell'), $('#sidebar'));
  initStatusBar();
}
function renderSide() {
  const side = $('#side');
  side.classList.toggle('closed', !S.sideOpen);
  disposeChat('side');
  if (S.sideOpen) renderSideChat();
}

// ---------- Sign in ----------
let signMode = 'in';
function signinHtml() {
  const up = signMode === 'up';
  return `<div class="signin">
    <div class="form">
      <div class="si-brand">${brandMark(56)}<h1>Welcome to Kiln</h1><p>One workspace for small game and 3D teams: live multi-cursor editing, run code in 34 languages, team chat with channels and threads, a shared AI everyone can see, and a 3D modeler you edit together.</p></div>
      <form class="box" data-form="${up ? 'signup' : 'signin'}">
      <h2>${up ? 'Create your Kiln account' : 'Sign in to Kiln'}</h2>
      ${noticeHtml()}
      ${localStorage.getItem('kiln.invite') ? `<p class="muted" style="margin:0">You’ll join the invited project after you ${up ? 'sign up' : 'sign in'}.</p>` : ''}
      <button type="button" class="btn ghost lg block" data-act="oauth" data-v="github" id="oa-github" disabled>${icon('github', 16)} Continue with GitHub</button>
      <button type="button" class="btn ghost lg block" data-act="oauth" data-v="google" id="oa-google" disabled><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.9-5.5 3.9-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.3 14.6 2.3 12 2.3 6.7 2.3 2.4 6.6 2.4 12s4.3 9.7 9.6 9.7c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z"/></svg> Continue with Google</button>
      <div class="or">or</div>
      ${up ? `<label class="field"><span>Name</span><input class="input" name="name" autocomplete="name" required maxlength="80"></label>` : ''}
      <label class="field"><span>Email</span><input class="input" type="email" name="email" autocomplete="email" placeholder="you@studio.com" required></label>
      <label class="field"><span>Password</span><input class="input" type="password" name="password" autocomplete="${up ? 'new-password' : 'current-password'}" ${up ? 'minlength="10"' : ''} required></label>
      ${up ? '' : '<button type="button" class="link-btn fp-link" data-act="forgot">Forgot password?</button>'}
      <div class="caption" id="si-err" role="alert" style="color:#F85149;min-height:16px"></div>
      <button class="btn primary lg block" type="submit">${up ? 'Create account' : 'Sign in'}</button>
      <button type="button" class="btn ghost block" data-act="sign-mode">${up ? 'Have an account? Sign in' : 'New to Kiln? Create an account'}</button>
      <div class="legal">Open source under the <a href="https://opensource.org/license/mit" target="_blank" rel="noopener">MIT license</a></div>
      </form>
    </div><div class="toasts" id="toasts" role="status" aria-live="polite"></div></div>`;
}

// Desktop app on its own server: both buttons work; one not set up yet opens its setup form.
let deskSignIn = null;
async function loadProviders() {
  deskSignIn = await desktopSignIn();
  if (deskSignIn) {
    for (const k of ['github', 'google']) { const b = $('#oa-' + k); if (b) { b.disabled = false; b.title = deskSignIn[k].configured ? '' : 'Set up on this computer first'; } }
    return;
  }
  try {
    const p = await auth.providers();
    for (const k of ['github', 'google']) { const b = $('#oa-' + k); if (b) { b.disabled = !p[k]; b.title = p[k] ? '' : 'Not set up on this server'; } }
  } catch { /* buttons stay disabled */ }
}
// The sign-in page no longer has the 3D background (it is a plain card like VS Code's welcome). Kept so callers stay the same.
function initSigninArt() {}

// ---------- Events ----------
const A = {
  ...emailActions,
  'bg3d-reset': () => bg3d?.reset(),
  'ambient-toggle': () => { closeLayer(); setAmbient3d(!ambientOn()); },
  'open-runs': () => { S.leftPane = 'ai'; S.aiExtTab = 'runs'; if (!isWork()) location.hash = 'ai'; else renderLeftPane(); },
  'ai-ext-tab': (b) => { S.aiExtTab = b.dataset.v; S.leftPane = 'ai'; renderLeftPane(); },
  // The thread is shared, so "new chat" just moves the cursor to the prompt box.
  'ai-ext-new': () => { S.aiExtTab = 'chat'; S.leftPane = 'ai'; renderLeftPane(); $('#ai-ext-body textarea')?.focus(); toast('Kiln AI keeps one shared thread for the project. Ask your next request below.', 'info'); },
  'sync-status': () => toast(rt.connected() ? 'Live. Edits reach everyone in the project as you type.' : 'Offline. Edits stay here and sync when you reconnect.', rt.connected() ? 'circle-check' : 'triangle-alert'),
  'ai-ext-history': () => runCommand('kiln.history.open'),
  'ai-ext-more': () => { S.settingsTab = 'ai'; location.hash = 'prefs'; if (S.route === 'prefs') renderSettings(); },
  'ai-live-follow': (b) => { S.aiLiveFollow = !S.aiLiveFollow; b.classList.toggle('on', S.aiLiveFollow); },
  'ext-panel': (b) => { const pid = b.dataset.panel; S.leftPane = S.leftPane === 'ext:' + pid ? 'explorer' : 'ext:' + pid; if (!isWork()) location.hash = 'code'; else renderLeftPane(); },
  'ext-sb': (b) => { const it = extHost.listStatusItems()[Number(b.dataset.idx)]; if (it?.onClick) it.onClick(); else { const p = extHost.listPanels().find((x) => x.extId === it?.extId); if (p) { S.leftPane = 'ext:' + p.id; renderLeftPane(); } } },
  'ai-ext-close': () => { S.leftPane = 'explorer'; if (S.route === 'ai') history.replaceState(null, '', '#code'); S.route = 'code'; renderLeftPane(); },
  'sign-mode': () => { signMode = signMode === 'in' ? 'up' : 'in'; $('#app').innerHTML = signinHtml(); initSigninArt(); loadProviders(); },
  oauth: (b) => {
    const p = b.dataset.v;
    if (!deskSignIn) { location.href = auth.oauthUrl(p); return; }
    const back = (msg) => { cancelDesktopSignIn(); $('#app').innerHTML = signinHtml(); initSigninArt(); loadProviders(); if (msg) { $('#si-err').style.color = ''; $('#si-err').textContent = msg; } };
    if (!deskSignIn[p].configured) return showSignInSetup(p, deskSignIn[p], { back });
    startDesktopSignIn(p, { say: (m) => { const el = $('#si-err'); if (el) { el.style.color = ''; el.textContent = m; } }, onToken: () => boot() });
  },
  'sign-out': async () => { await auth.signOut().catch(() => {}); signOutLocal(); },
  'side-toggle': () => toggleAuxBar(),
  'command-center': (b) => { if (!runCommand('workbench.action.showCommands')) A['ws-menu'](b); },
  'side-tab': (b) => { S.side = b.dataset.v; S.sideOpen = true; renderSide(); },
  'side-channel': () => sidePick(!sidePickOpen),
  'side-pick': (b) => { sidePick(false); P?.chat.select(b.dataset.id).catch((e) => toast(e.message, 'triangle-alert')); $('[data-act=side-channel]')?.focus(); },
  dir: (b) => { const p = b.dataset.path; S.openDirs.has(p) ? S.openDirs.delete(p) : S.openDirs.add(p); renderTree(); },
  collapse: () => { closeLayer(); S.openDirs.clear(); renderTree(); },
  'exp-sec': (b) => { expOpen[b.dataset.v] = !expOpen[b.dataset.v]; renderTree(); },
  'explorer-more': (b) => popover(b, `<div class="menu" role="menu"><button role="menuitem" data-act="new-file">${icon('file-plus', 15)} New File</button><button role="menuitem" data-act="collapse">${icon('copy-minus', 15)} Collapse Folders in Explorer</button></div>`, 'right'),
  'editor-more': (b) => popover(b, `<div class="menu" role="menu"><button role="menuitem" data-act="close-all">${icon('x', 15)} Close All Editors</button><button role="menuitem" data-act="ambient-toggle">${icon('box', 15)} Toggle Ambient 3D Background</button></div>`, 'right'),
  'close-all': () => { closeLayer(); closeAllTabs(); },
  'new-file': () => {
    if (!canEdit()) return toast('Viewers can’t create files', 'info');
    const dir = S.active?.includes('/') ? S.active.slice(0, S.active.lastIndexOf('/') + 1) : '';
    promptDialog('New file', 'Path', dir, 'Create', (p) => { checkPath(p); if (filesMap(P.proj.doc).has(p)) throw new Error('That file already exists'); createFile(P.proj.doc, p, ''); openFile(p); });
  },
  'file-menu': (b) => popover(b, `<div class="menu" role="menu"><button role="menuitem" data-act="file-history" data-path="${esc(b.dataset.path)}">${icon('history', 15)} File history</button><button role="menuitem" data-act="file-rename" data-path="${esc(b.dataset.path)}">${icon('pencil', 15)} Rename</button><button role="menuitem" data-act="file-delete" data-path="${esc(b.dataset.path)}">${icon('trash-2', 15)} Delete</button></div>`),
  'file-rename': (b) => { const from = b.dataset.path; closeLayer(); promptDialog('Rename file', 'New path', from, 'Rename', (to) => { if (to === from) return; checkPath(to); if (filesMap(P.proj.doc).has(to)) throw new Error('That file already exists'); renameFile(P.proj.doc, from, to); }); },
  'history-open': () => { if (P) ensureHistory().open(S.active); },
  'file-history': (b) => { closeLayer(); if (P) ensureHistory().open(b.dataset.path); },
  'file-delete': (b) => { const p = b.dataset.path; closeLayer(); confirmDialog(`Delete ${p.split('/').pop()}?`, 'It is removed for everyone in the project.', 'Delete', () => { deleteFile(P.proj.doc, p); toast(`${p} deleted`); }); },
  file: (b) => openFile(b.dataset.path),
  goto: async (b) => { await openFile(b.dataset.path); ed?.reveal(+b.dataset.line, +b.dataset.col || 1); },
  'close-tab': (b) => closeTab(b.dataset.path),
  'run-toggle': () => ensureRunPanel().toggle(),
  'preview-open': () => openPreview(),
  'model-open': () => { location.hash = 'modeler'; },
  'model-close': () => { setModel('off'); if (S.route === 'modeler') location.hash = 'code'; },
  mview: (b) => setModel(b.dataset.v),
  'add-menu': (b) => popover(b, `<div class="menu" role="menu">${PRIMS.map(([p, ic]) => `<button data-act="prim" data-v="${p}" role="menuitem">${icon(ic, 15)} ${p[0].toUpperCase() + p.slice(1)}</button>`).join('')}</div>`),
  prim: async (b) => { closeLayer(); if (!canEdit()) return toast('Viewers can’t edit the scene', 'info'); (await ensureModeler()).add(b.dataset.v); },
  tmode: (b) => { $$('#tmode button').forEach((x) => x.classList.toggle('on', x === b)); M?.setMode(b.dataset.v === 'select' ? 'translate' : b.dataset.v); },
  snap: (b) => { const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); b.classList.toggle('on', on); M?.setSnap(on); },
  space: (b) => { b.parentNode.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); M?.setSpace(b.dataset.v); },
  'm-undo': () => { if (!canEdit()) return; sceneBind?.undo(); renderProps(); },
  'm-redo': () => { if (!canEdit()) return; sceneBind?.redo(); renderProps(); },
  osel: (b) => M.select(byId(b.dataset.id)),
  ovis: (b, e) => { e.stopPropagation(); const o = byId(b.dataset.id); M.setVisible(o, !o.visible); renderOutliner(); },
  olock: (b, e) => { e.stopPropagation(); const o = byId(b.dataset.id); M.setLocked(o, !o.userData.locked); renderOutliner(); },
  odel: () => M.remove(),
  preset: (b) => M.setPreset(M.selected, b.dataset.v),
  color: (b) => { M.setColor(M.selected, b.dataset.v); renderProps(); },
  drawer: (b) => { const d = $('#drawer'); d.classList.toggle('closed'); b.setAttribute('aria-expanded', !d.classList.contains('closed')); b.innerHTML = icon(d.classList.contains('closed') ? 'chevron-up' : 'chevron-down', 15); },
  asset: (b) => addAsset(b.dataset.kind, b.dataset.id),
  'save-asset': async () => {
    const m = await ensureModeler();
    if (!m.objects.length) return toast('Add something to the scene first', 'info');
    if (!canEdit()) return toast('Viewers can’t add to the library', 'info');
    promptDialog('Save to asset library', 'Name', 'My model', 'Save', async (name) => {
      const { exportSceneGlb } = await import('./scene/assets.js');
      await assetClient.upload(await exportSceneGlb(m), (name || 'Untitled') + '.glb');
      await loadLibrary(); toast(`${name || 'Untitled'} saved to the library`);
    });
  },
  'export-menu': (b) => popover(b, `<div class="menu" role="menu">${[['glb', 'GLB (glTF binary)'], ['obj', 'OBJ'], ['stl', 'STL']].map(([v, l]) => `<button data-act="export" data-v="${v}" role="menuitem">${icon('download', 15)} ${l}</button>`).join('')}${M?.getSelection?.().length ? `<button data-act="export" data-v="glb" data-sel="1" role="menuitem">${icon('mouse-pointer-2', 15)} Selection as GLB</button>` : ''}</div>`, 'right'),
  export: async (b) => {
    closeLayer();
    const m = await ensureModeler();
    if (!m.objects.length) return toast('Add something to the scene first', 'info');
    try {
      const { exportScene } = await import('./scene/io.js');
      const { blob, filename } = await exportScene(m.objects, b.dataset.v, { projectName: project()?.name, ids: b.dataset.sel ? m.getSelection() : undefined });
      const url = URL.createObjectURL(blob);
      Object.assign(document.createElement('a'), { href: url, download: filename }).click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) { toast(err.message, 'info'); }
  },
  'm-dup': async () => { closeLayer(); if (!canEdit()) return toast('Viewers can’t edit the scene', 'info'); const m = await ensureModeler(); if (!m.getSelection().length) return toast('Select something to duplicate', 'info'); m.duplicate(); },
  'm-ground': async () => { closeLayer(); if (!canEdit()) return toast('Viewers can’t edit the scene', 'info'); const m = await ensureModeler(); if (!m.getSelection().length) return toast('Select something first', 'info'); m.dropToGround(); },
  'm-more': (b) => popover(b, `<div class="menu" role="menu"><button data-act="m-dup" role="menuitem">${icon('copy-plus', 15)} Duplicate<kbd style="margin-left:auto">Ctrl D</kbd></button><button data-act="m-ground" role="menuitem">${icon('arrow-down-to-line', 15)} Drop to ground</button>${[['front', 'Front view', '1'], ['right', 'Right view', '3'], ['top', 'Top view', '7'], ['persp', 'Perspective view', '']].map(([v, l, k]) => `<button data-act="m-view" data-v="${v}" role="menuitem">${icon('video', 15)} ${l}${k ? `<kbd style="margin-left:auto">${k}</kbd>` : ''}</button>`).join('')}<button data-act="m-view" data-v="ortho" role="menuitem">${icon('box', 15)} Toggle orthographic<kbd style="margin-left:auto">5</kbd></button><button data-act="m-view" data-v="frame" role="menuitem">${icon('maximize-2', 15)} Frame selection<kbd style="margin-left:auto">F</kbd></button><button data-act="m-keys" role="menuitem">${icon('keyboard', 15)} Keyboard shortcuts</button></div>`),
  'm-view': async (b) => { closeLayer(); const m = await ensureModeler(); const v = b.dataset.v; if (v === 'ortho') m.toggleOrtho(); else if (v === 'frame') m.frameSelection(); else if (v === 'reset') m.resetCamera(); else m.setView(v); },
  'm-keys': (b) => popover($('[data-act=m-more]') ?? b, `<div class="menu" role="dialog" aria-label="Keyboard shortcuts" style="min-width:260px;padding:8px 4px">${(M?.keymap ?? []).map((k) => `<div style="display:flex;gap:12px;padding:4px 10px;font-size:12px"><span class="muted">${esc(k.label)}</span><kbd style="margin-left:auto">${esc(k.key)}</kbd></div>`).join('')}<button data-act="close" style="margin-top:4px">Close</button></div>`, 'right'),
  'dm-go': async (b) => { try { const c = await P.chat.openDm(b.dataset.id); await P.chat.select(c.id); location.hash = 'messages'; } catch (e) { toast(e.message, 'triangle-alert'); } },
  copy: async (b) => { try { await navigator.clipboard.writeText(b.dataset.code); toast('Copied'); } catch { toast('Copy is blocked here, select the text instead', 'info'); } },
  'open-project': async (b) => { closeLayer(); try { await connectProject(b.dataset.id); location.hash = 'code'; route(); } catch (e) { toast(e.message, 'triangle-alert'); } },
  'gh-import': () => openImportDialog({ api: { get, post, put, del }, toast, onCreated: async (id) => { await connectProject(id); location.hash = 'code'; route(); } }),
  'new-project': () => promptDialog('New project', 'Name', '', 'Create', async (name) => {
    const p = await post('/api/projects', { name });
    await connectProject(p.id); location.hash = 'code'; route();
    toast(`${p.name} created with starter files`);
  }),
  'set-tab': (b) => { S.settingsTab = b.dataset.v; renderSettings(); markRail(); loadSettingsData(); },
  'key-remove': (b) => confirmDialog('Remove API key?', 'Everyone you granted access through this key loses it immediately.', 'Remove key', async () => { try { await del(`/api/ai/keys/${b.dataset.id}`); toast('Key removed and grants revoked'); await loadAi(); loadSettingsData(); } catch (e) { toast(e.message, 'triangle-alert'); } }),
  'grant-revoke': (b) => confirmDialog('Revoke access?', `${b.dataset.name} will no longer be able to use your key.`, 'Revoke', async () => { try { await del(`/api/ai/grants/${b.dataset.id}`); toast('Access revoked'); loadSettingsData(); } catch (e) { toast(e.message, 'triangle-alert'); } }),
  'grant-accept': async (b) => { try { await post(`/api/ai/grants/${b.dataset.id}/accept`); await loadAi(); toast('Access accepted. Pick it in the AI panel.'); loadSettingsData(); } catch (e) { toast(e.message, 'triangle-alert'); } },
  'make-link': async () => { try { const gen = connectGen; const invite = await post(`/api/projects/${S.project}/invites`, { role: S.linkRole }); if (gen !== connectGen) return; S.lastInvite = invite; loadSettingsData(); } catch (e) { toast(e.message, 'triangle-alert'); } },
  'copy-link': async () => { try { await navigator.clipboard.writeText(S.lastInvite.url); toast(`Invite link copied · joins as ${S.lastInvite.role}`); } catch { $('#inv-link')?.select(); toast('Copy is blocked here, the link is selected', 'info'); } },
  'transfer-owner': (b) => confirmDialog(`Make ${b.dataset.name} the Owner?`, 'You become an Admin. Only the Owner can delete the project or transfer it again.', 'Transfer', async () => { try { await post(`/api/projects/${S.project}/transfer`, { userId: b.dataset.id }); toast(`${b.dataset.name} is now the Owner`); loadSettingsData(); } catch (e) { toast(e.message, 'triangle-alert'); } }),
  'remove-member': (b) => confirmDialog(`Remove ${b.dataset.name}?`, 'They lose access to this project right away. Their messages stay.', 'Remove', async () => { try { await del(`/api/projects/${S.project}/members/${b.dataset.id}`); toast(`${b.dataset.name} removed`); loadSettingsData(); } catch (e) { toast(e.message, 'triangle-alert'); } }),
  'leave-project': () => confirmDialog('Leave this project?', 'You lose access until someone invites you again.', 'Leave', async () => { S.leaving = S.project; try { await del(`/api/projects/${S.project}/members/${D.me}`); await afterProjectGone(); } catch (e) { toast(e.message, 'triangle-alert'); } finally { S.leaving = null; } }),
  'delete-project': () => confirmDialog(`Delete ${project().name}?`, 'All files, chat, the 3D scene and assets are deleted for everyone. This cannot be undone.', 'Delete project', async () => { try { await del(`/api/projects/${S.project}`); await afterProjectGone(); } catch (e) { toast(e.message, 'triangle-alert'); } }),
  'revoke-invite': async (b) => { try { await del(`/api/projects/${S.project}/invites/${b.dataset.id}`); toast('Invite link revoked'); loadSettingsData(); } catch (e) { toast(e.message, 'triangle-alert'); } },
  share: () => shareDialog(),
  notifs: () => toggleNotifs(),
  'notif-read': async () => { try { await post('/api/notifications/read', {}); } catch { /* keep local state anyway */ } S.notifs.forEach((n) => (n.read = true)); renderNotifs(); refreshNotifs(); },
  'notif-clear': async () => { try { await post('/api/notifications/read', {}); } catch { /* the list still clears here */ } S.notifs = []; renderNotifs(); refreshNotifs(); },
  'open-invite': () => promptDialog('Open invite link', 'Invite link', '', 'Join', (url) => {
    const token = /invite=([A-Za-z0-9_-]+)/.exec(url)?.[1];
    if (!token) throw new Error('That isn’t a Kiln invite link');
    location.hash = 'invite=' + token;
  }),
  'ws-menu': (b) => popover(b, `<div class="menu" role="menu">${sortProjects(D.projects).map((p) => `<button role="menuitem" data-act="open-project" data-id="${esc(p.id)}">${icon(p.personal ? 'user' : p.icon || 'code-xml', 15)} ${esc(projectLabel(p))}${p.id === S.project ? `<span style="margin-left:auto">${icon('check', 14)}</span>` : ''}</button>`).join('')}<hr><button role="menuitem" data-act="new-project">${icon('plus', 15)} New Project...</button><button role="menuitem" data-act="go" data-v="hub">${icon('layout-grid', 15)} All projects</button><button role="menuitem" data-act="sign-out">${icon('log-out', 15)} Sign out</button></div>`),
  go: (b) => { closeLayer(); location.hash = b.dataset.v; },
  toast: (b) => toast(b.dataset.msg, 'info'),
  close: () => closeLayer(),
  scrim: (b, e) => { if (e.target === b) closeLayer(); },
};
// Deleting or leaving the open project falls back to the personal workspace, never to a dead state.
async function afterProjectGone() {
  disconnectProject(); S.project = null; localStorage.removeItem('kiln.project');
  await loadBootstrap(null);
  await connectProject(await ensurePersonal());
  location.hash = 'code'; route();
}
function signOutLocal() {
  disconnectProject(); rt.disconnect(); setToken(null);
  S.project = null; D.projects = [];
  $('#app').innerHTML = ''; location.hash = 'signin'; route();
}

// Explorer and editor commands for the shared registry (menus, keys, palette). VS Code ids and default keys.
registerCommands([
  { id: 'workbench.action.files.newFile', title: 'New File...', category: 'File', keys: 'Ctrl+Alt+N', run: () => A['new-file']() },
  { id: 'workbench.action.closeActiveEditor', title: 'Close Editor', category: 'View', keys: 'Ctrl+W', when: () => !!S.active, run: () => closeTab(S.active) },
  { id: 'workbench.action.nextEditor', title: 'Open Next Editor', category: 'View', keys: 'Ctrl+PageDown', when: () => S.openTabs.length > 1, run: () => cycleEditor(1) },
  { id: 'workbench.action.previousEditor', title: 'Open Previous Editor', category: 'View', keys: 'Ctrl+PageUp', when: () => S.openTabs.length > 1, run: () => cycleEditor(-1) },
  { id: 'workbench.files.action.collapseExplorerFolders', title: 'Collapse Folders in Explorer', category: 'File', run: () => A.collapse() },
  { id: 'kiln.toggleAmbient3D', title: 'Kiln: Toggle Ambient 3D Background', category: 'View', run: () => setAmbient3d(!ambientOn()) },
]);

document.addEventListener('click', (e) => {
  const railLink = e.target.closest('.rail a[data-r]');
  // The icon of the view you are in toggles the side bar, as in VS Code.
  if (railLink && isWork() && railLink.classList.contains('on')) { e.preventDefault(); toggleSideBar(); return; }
  if (railLink) S.sideHidden = false;
  if (railLink && isWork()) {
    const r = railLink.dataset.r;
    if (r === 'extensions' && S.leftPane === 'extensions') { e.preventDefault(); S.leftPane = 'explorer'; S.route = 'code'; history.replaceState(null, '', '#code'); renderLeftPane(); return; }
    if (r === 'code' && S.leftPane !== 'explorer') { e.preventDefault(); S.leftPane = 'explorer'; S.route = 'code'; history.replaceState(null, '', '#code'); renderLeftPane(); return; }
    if (r === 'ai' && S.leftPane === 'ai') { e.preventDefault(); S.leftPane = 'explorer'; S.route = 'code'; history.replaceState(null, '', '#code'); renderLeftPane(); return; }
  }
  const b = e.target.closest('[data-own-events]') ? null : e.target.closest('[data-act]');
  if (b && b.tagName !== 'SELECT' && A[b.dataset.act] && !b.disabled) { if (b.tagName === 'A' && !b.getAttribute('href')) e.preventDefault(); A[b.dataset.act](b, e); }
  else if (!e.target.closest('.pop') && $('#layer .pop')) closeLayer();
  const tabLink = e.target.closest('a[data-tab]');
  if (tabLink) S.settingsTab = tabLink.dataset.tab;
  else if (e.target.closest('a[href="#prefs"]') && S.route !== 'prefs') S.settingsTab = 'profile';
});
// Capture phase: Monaco handles Ctrl+Enter itself (insert line below) and stops propagation.
document.addEventListener('keydown', (e) => {
  // Chat (.ch-cmp) and AI (.composer) composers send on Enter, so Ctrl+Enter stays theirs.
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && isWork() && P && !e.target.closest?.('.composer, .ch-cmp')) { e.preventDefault(); e.stopPropagation(); ensureRunPanel().run(); }
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#layer')?.innerHTML) { closeLayer(); return; }
  if (e.key === 'Enter' && e.target.matches('[role=button]')) { e.target.click(); return; }
  if (e.target.closest?.('[data-own-events]')) return;
  if (e.key === 'Enter' && !e.shiftKey && e.target.matches('.composer textarea')) { e.preventDefault(); e.target.form.requestSubmit(); return; }
  if (M && e.target.closest?.('#modeler') && !e.target.matches('input, textarea, select')) {
    const k = e.key.toLowerCase();
    const map = { q: 'select', w: 'translate', e: 'rotate', r: 'scale' };
    if (map[k] && !e.ctrlKey && !e.metaKey) { $(`#tmode [data-v=${map[k]}]`).click(); }
    if (k === 'z' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); A[e.shiftKey ? 'm-redo' : 'm-undo'](); }
  }
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.dataset.act === 'role') {
    try { await patch(`/api/projects/${S.project}/members/${t.dataset.id}`, { role: t.value }); toast(`Role changed to ${t.value}`); loadSettingsData(); }
    catch (err) { toast(err.message, 'triangle-alert'); loadSettingsData(); }
  }
  if (t.dataset.act === 'link-role') { S.linkRole = t.value; S.lastInvite = null; loadSettingsData(); }
  if (t.dataset.act === 'theme') setTheme(t.value);
  if (t.id === 'glb-up' && t.files[0]) {
    try {
      await ensureModeler();
      const f = t.files[0];
      if (/\.glb$/i.test(f.name)) await assetClient.upload(f, f.name); // GLB as-is: keeps compression and extensions
      else {
        const { importModelFile } = await import('./scene/io.js');
        const { glb, stats } = await importModelFile({ name: f.name, data: await f.arrayBuffer() });
        await assetClient.upload(new Blob([glb], { type: 'model/gltf-binary' }), f.name.replace(/\.[^.]+$/, '') + '.glb');
        toast(`${stats.triangles.toLocaleString()} triangles converted to GLB`);
      }
      await loadLibrary(); toast(`${f.name} uploaded`);
    }
    catch (err) { toast(err.message, 'triangle-alert'); }
    t.value = '';
  }
  if (t.dataset.prop && M?.selected) applyProp(t, true);
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'asset-q') renderAssets();
  if (t.dataset.prop && M?.selected && (t.type === 'range' || t.type === 'color')) applyProp(t, false);
  if (t.matches('.composer textarea')) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 140) + 'px'; }
});
// commit=false is a live preview on this client only; commit=true writes to the shared scene.
function applyProp(t, commit) {
  const o = M.selected, k = t.dataset.prop;
  const mat = Array.isArray(o.material) ? o.material[0] : o.material;
  if (k === 'name') { o.name = t.value.trim() || o.name; M.commit(o); renderOutliner(); return; }
  if (k === 'color') { if (commit) { M.setColor(o, t.value); renderProps(); } else mat?.color.set(t.value); return; }
  if (k === 'preset') { if (commit) M.setPreset(o, t.value); return; }
  if (k === 'roughness' || k === 'metalness') { t.nextElementSibling.textContent = fx(+t.value); if (commit) M.setMat(o, k, +t.value); else if (mat) mat[k] = +t.value; return; }
  const v = parseFloat(t.value); if (Number.isNaN(v)) { renderProps(); return; }
  o[k][t.dataset.axis] = k === 'rotation' ? (v * Math.PI) / 180 : v;
  if (commit) M.commit(o);
}
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, kind = f.dataset.form;
  const fail = (err) => toast(err.message, 'triangle-alert');
  if (kind === 'forgot' || kind === 'reset') return emailSubmit(f);
  if (kind === 'signin' || kind === 'signup') {
    const btn = f.querySelector('[type=submit]'); btn.disabled = true; clearNotice();
    try {
      if (kind === 'signup') await auth.signUp({ name: f.name.value.trim(), email: f.email.value.trim(), password: f.password.value });
      else await auth.signIn({ email: f.email.value.trim(), password: f.password.value });
      await boot();
    } catch (err) { $('#si-err').textContent = err.message; btn.disabled = false; }
    return;
  }
  if (kind === 'profile') {
    try { await patch('/api/auth/me', { name: f.name.value.trim(), title: f.title.value.trim(), color: f.color.value }); await loadBootstrap(S.project); $('#rail-me').innerHTML = `${av(D.me, 'sm', false)}<span class="tip">Profile</span>`; renderSettings(); toast('Profile saved'); } catch (err) { fail(err); }
    return;
  }
  if (kind === 'password') {
    try { await post('/api/auth/password', { current: f.current?.value, next: f.next.value }); f.reset(); toast('Password saved. Other sessions were signed out.'); loadSettingsData(); } catch (err) { fail(err); }
    return;
  }
  if (kind === 'key') {
    const provider = f.provider.value;
    try { await post('/api/ai/keys', { provider, label: PROVIDERS.find(([v]) => v === provider)[1], key: keyNeeded(provider) ? f.key.value.trim() : '' }); f.reset(); toast('Key connected. It is encrypted and stays hidden.'); await loadAi(); loadSettingsData(); } catch (err) { fail(err); }
    return;
  }
  if (kind === 'grant') {
    try { await post('/api/ai/grants', { keyId: f.key.value, userId: f.who.value, monthlyCapUsd: +f.cap.value }); toast('Grant sent. They accept it in their AI settings.', 'send'); loadSettingsData(); } catch (err) { fail(err); }
  }
});
// The key form follows the provider: Ollama takes no key, and its form lists the local models instead.
document.addEventListener('change', (e) => {
  const f = e.target.form;
  if (e.target.name !== 'provider' || f?.dataset.form !== 'key') return;
  const need = keyNeeded(e.target.value);
  f.key.required = need;
  f.key.placeholder = { anthropic: 'sk-ant-...', openai: 'sk-...', google: 'AIza...', mistral: 'Mistral API key' }[e.target.value] ?? '';
  f.key.closest('[data-key-field]').hidden = !need;
  f.querySelector('[data-models]').innerHTML = modelLines(S.models, e.target.value).map(esc).join('<br>');
});
// drag assets into the viewport
document.addEventListener('dragstart', (e) => { const a = e.target.closest?.('.asset'); if (a) e.dataTransfer.setData('text/kiln-asset', `${a.dataset.kind}:${a.dataset.id}`); });
document.addEventListener('dragover', (e) => { if (e.target.closest?.('#viewport')) e.preventDefault(); });
document.addEventListener('drop', (e) => { const v = e.dataTransfer.getData('text/kiln-asset'); if (v && e.target.closest('#viewport')) { e.preventDefault(); const i = v.indexOf(':'); addAsset(v.slice(0, i), v.slice(i + 1)); } });

// ---------- Realtime pushes ----------
rt.on('presence.update', (m) => { if (m.projectId !== S.project) return; S.online = m.online; for (const u of Object.values(U)) u.online = m.online.includes(u.id); renderOnline(); });
rt.on('notification', (n) => { S.notifs.unshift(n); renderNotifs(); toast(n.text, n.icon || 'bell'); if (n.type === 'ai') loadAi().then(refreshAi); });
rt.on('project.member', async (m) => {
  if (m.projectId !== S.project) return;
  if (m.userId === D.me && !m.role) { if (S.leaving !== m.projectId) toast('You were removed from this project', 'triangle-alert'); return afterProjectGone(); }
  await loadBootstrap(S.project); ed?.setReadOnly(!canEdit()); M?.refreshEditable?.(); refreshHistory(); refreshAi(); renderOnline();
  if (S.route === 'prefs') loadSettingsData();
});
rt.onReconnect(() => { if (S.project) rt.send({ t: 'presence.join', projectId: S.project }); });
addEventListener('kiln:signed-out', () => { if (S.route !== 'signin') signOutLocal(); });

// Commands that need this file's internals. Palette commands register in shell/palette.js.
const goTo = (r) => (location.hash === '#' + r ? route() : (location.hash = r));
registerPaletteCommands();
registerCommands([
  { id: 'workbench.action.openSettings', title: 'Open Settings', category: 'Preferences', keys: 'Ctrl+,', run: () => { if (S.route !== 'prefs') S.settingsTab = 'profile'; goTo('prefs'); } },
  { id: 'kiln.share', title: 'Share Project...', category: 'Kiln', run: () => shareDialog() },
  { id: 'kiln.projects', title: 'Show Welcome / Projects', category: 'Kiln', run: () => goTo('hub') },
  { id: 'notifications.toggleList', title: 'Toggle Notifications', category: 'Notifications', run: () => toggleNotifs() },
  { id: 'kiln.signOut', title: 'Sign Out', category: 'Kiln', run: () => A['sign-out']() },
  { id: 'kiln.github.import', title: 'Import from GitHub...', category: 'Kiln', run: () => A['gh-import']() },
]);
setTheme(getTheme());

// The personal workspace: created on first use (idempotent on the server), then listed in the switcher.
async function ensurePersonal() {
  const existing = D.projects.find((p) => p.personal);
  if (existing) return existing.id;
  const p = await post('/api/projects/personal');
  await loadBootstrap(null);
  return p.id;
}

// ---------- Boot ----------
async function boot() {
  const frag = auth.consumeAuthFragment?.();
  if (frag?.error) toast(frag.error === 'email_in_use' ? 'An account with this email already exists. Sign in with your password.' : `Sign-in failed (${frag.error})`, 'triangle-alert');
  if (!getToken()) return route();
  try {
    rt.connect();
    const invite = localStorage.getItem('kiln.invite');
    let target = localStorage.getItem('kiln.project');
    if (invite) {
      localStorage.removeItem('kiln.invite');
      try { const r = await post(`/api/invites/${encodeURIComponent(invite)}/accept`); target = r.projectId ?? target; toast('You joined the project'); }
      catch (e) { toast(`Invite: ${e.message}`, 'triangle-alert'); }
    }
    await loadBootstrap(null);
    const personal = await ensurePersonal(); // every user has one, so the switcher always lists it
    target = pickStartProject(D.projects, target) ?? personal;
    if (target === personal) S.sideOpen = false; // team chat has nothing to show in the personal workspace
    if (!$('.shell')) { $('#app').innerHTML = shellHtml(); initDivider(); initShell(); }
    if (target) await connectProject(target);
    renderNotifs(); renderOnline();
    if (location.hash === '#signin' || !location.hash) location.hash = target ? 'code' : 'hub';
    route();
    openFirstFile(); // connectProject skipped it while the start page was still showing
    loadAccount(); // fills the verification banner once the shell exists
  } catch (e) {
    if (e.status === 401) return signOutLocal();
    $('#app').innerHTML = `<div class="empty" style="height:100vh">${icon('cloud-off', 28)}<div class="title">Can’t reach the Kiln server</div><div class="muted">${esc(e.message)}</div><button class="btn primary lg" onclick="location.reload()">Try again</button></div>`;
  }
}
addEventListener('hashchange', route);
// Desktop: a kiln:// link while the app is open arrives as '#invite=…' or '#open=…', the same as typing it in the address bar.
window.kilnDesktop?.onDeepLink((r) => { location.hash = r; });
initEmail({ toast, showSignIn: () => { $('#app').innerHTML = signinHtml(); initSigninArt(); loadProviders(); }, signOut: () => signOutLocal() });
boot();

// Kiln AI commands. kiln.ai.open toggles the AI view (Ctrl+Shift+A), the same as the old key handler did.
registerCommand({
  id: 'kiln.ai.open', title: 'Kiln AI: Open Chat', category: 'Kiln AI', keys: 'Ctrl+Shift+A',
  when: () => !!P,
  run: () => {
    if (!isWork()) { S.leftPane = 'ai'; location.hash = 'ai'; return; }
    S.leftPane = S.leftPane === 'ai' ? 'explorer' : 'ai';
    S.route = S.leftPane === 'ai' ? 'ai' : 'code';
    history.replaceState(null, '', '#' + S.route);
    renderLeftPane();
  },
});
registerCommand({
  id: 'kiln.ai.runs', title: 'Kiln AI: Show Background Runs', category: 'Kiln AI',
  when: () => !!P,
  run: () => A['open-runs'](),
});

// ---------- Shell commands (menu bar, keys and palette run these by id) ----------
function showShortcuts() {
  const rows = listCommands().filter((c) => c.keys).map((c) => `<tr><td>${esc(c.title)}</td><td>${esc(keyLabel(c.keys, IS_MAC))}</td></tr>`).join('');
  dialog('Keyboard Shortcuts', `<table class="kbd-table">${rows}</table>`, '', true);
}
function showAbout() {
  dialog('About Kiln', `<div style="display:flex;gap:12px;align-items:center">${brandMark(40)}<div><div class="title">Kiln</div><div class="muted">Code, chat, shared AI and 3D modeling for small teams.</div></div></div>`);
}
function registerShellCommands() {
  registerCommands([
    { id: 'workbench.action.toggleSidebarVisibility', title: 'Toggle Primary Side Bar Visibility', category: 'View', keys: 'Ctrl+B', when: () => !!P, run: toggleSideBar },
    { id: 'workbench.action.toggleAuxiliaryBar', title: 'Toggle Secondary Side Bar Visibility', category: 'View', keys: 'Ctrl+Alt+B', run: toggleAuxBar },
    { id: 'workbench.view.explorer', title: 'Show Explorer', category: 'View', keys: 'Ctrl+Shift+E', when: () => !!P, run: () => showView('code') },
    { id: 'workbench.view.search', title: 'Show Search', category: 'View', keys: 'Ctrl+Shift+F', when: () => !!P, run: () => showView('search') },
    { id: 'workbench.view.scm', title: 'Show Source Control', category: 'View', keys: 'Ctrl+Shift+G', when: () => !!P, run: () => showView('scm') },
    { id: 'workbench.view.extensions', title: 'Show Extensions', category: 'View', keys: 'Ctrl+Shift+X', when: () => !!P, run: () => showView('extensions') },
    { id: 'kiln.signOut', title: 'Sign Out', category: 'File', run: () => A['sign-out']() },
    { id: 'kiln.help.shortcuts', title: 'Keyboard Shortcuts', category: 'Help', run: showShortcuts },
    { id: 'kiln.help.about', title: 'About Kiln', category: 'Help', run: showAbout },
  ]);
  // Fallbacks for the old Ctrl+Shift+A / Ctrl+Shift+P handlers; the owning feature registers its own command and replaces these.
  if (!getCommand('kiln.ai.open')) registerCommand({ id: 'kiln.ai.open', title: 'Open Kiln AI', category: 'View', keys: 'Ctrl+Shift+A', when: () => !!P, run: toggleAiPane });
  if (!getCommand('workbench.action.showCommands')) registerCommand({ id: 'workbench.action.showCommands', title: 'Show All Commands', category: 'View', keys: 'Ctrl+Shift+P', when: () => !!P, run: openCommandPalette });
}
initKeybindings();
registerShellCommands();
