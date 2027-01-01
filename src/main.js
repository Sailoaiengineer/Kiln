import './style.css';
import '@vscode/codicons/dist/codicon.css';
import './icons.css';
import './theme.js';
import { icon } from './icons.js';
import { getCommand, keyLabel, listCommands, registerCommand, registerCommands, runCommand } from './shell/commands.js';
import { brandMark, brandWatermark } from './brand.js';
import { cssUrl } from './vscode/icon-url.js';
import { languageForPath } from './languages/registry.js';
import { api, get, post, patch, put, del, getToken, setToken } from './api.js';
import * as rt from './realtime.js';
import * as auth from './auth.js';
import { openDoc, setLocalUser } from './sync/provider.js';
import { filesMap, listTree, createFile, renameFile, deleteFile, observeFiles } from './sync/files.js';
import { mountRunPanel } from './run/run-panel.js';
import { createExtensionHost } from './extensions/host.js';
import { mountExtensionsView } from './extensions/panel.js';
import './extensions/extensions.css';
import { guessLanguage } from './run/guess-language.js';
import { createChatStore } from './chat/store.js';
import { mountChatView, attachChat, paintChatBadge } from './chat/chat-view.js';
import { chatMode } from './chat/notify.js';
import { isUntitled, unsavedRunPlan, effectiveLanguage, extensionFor, modelLanguageFor, languageForModel, languageChoices, suggestedName, nameToSave, websitePage, runnableLanguage, notRunnableText, pickOrder } from './run/unsaved.js';
import { mountPreview } from './run/preview.js';
import './shell/shell.css';
import './shell/dialogs.css';
import './shell/notifications.css';
import './shell/welcome.css';
import { welcomeHtml, bindWelcome, showOnStartup } from './shell/welcome.js';
import { shouldShowToast, isDnd, setDnd, setQuiet } from './shell/notify.js';
import { mountMenuBar } from './shell/menubar.js';
import { registerEditCommands } from './shell/edit-commands.js';
import { initKeybindings, IS_MAC } from './shell/keybindings.js';
import { keepOpen, dropOpen, takeOpen } from './shell/open-resume.js';
import { statusBarHtml, initStatusBar, setProject, setOnline, setCursor } from './shell/statusbar.js';
import { initSideSash } from './shell/layout.js';
import { renderScmPage } from './scm/scm-page.js';
import { searchFiles, previewOf, replaceInText, changeSpan } from './search-model.js';
import './search-view.css';
import { openImportDialog } from './scm/import-dialog.js';
import { canonText, folderSaveToast, folderStatusToasts, sha256Hex } from './folder/folder-messages.js';
import { hideFile, showFile } from './folder/file-viewer.js';
import { isSvg, showSvg, hideSvg } from './folder/svg-view.js';
import { mountHistory } from './history/panel.js';
import { mountReview } from './review/review-view.js';
import { mountGit } from './git/git-view.js';
import { mountApiTester } from './apitester/apitester-view.js';
import './apitester/apitester.css';
import './git/git.css';
import { createDebugger } from './debug/debug-view.js';
import { isNotebook, showNotebook, closeNotebook, closeAllNotebooks, setNotebookHost } from './notebook/notebook-view.js';
import { desktopSignIn, startDesktopSignIn, cancelDesktopSignIn, showSignInSetup } from './account/oauth-desktop.js';
import { initEmail, emailActions, emailSubmit, emailStatusHtml, handleEmailLink, noteAccount, loadAccount, noticeHtml, clearNotice } from './account/email.js';
import { takeEmailLink } from './account/email-model.js';
import { initPalette, closeQuick, openPalette, quickPick, registerPaletteCommands } from './shell/palette.js';
import { startEditor } from './vscode/start.js';
import { getTheme, setTheme, THEMES } from './theme.js';
import { PERSONAL_MSG, projectLabel, sortProjects, pickStartProject } from './solo.js';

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
  leftPane: 'explorer',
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
// Plain VS Code activity bar. Projects and the shared AI only appear once the person has a real project.
const RAIL_BASE = [['code', 'files', 'Explorer'], ['search', 'search', 'Search'], ['scm', 'git-branch', 'Source Control'], ['debug', 'debug-alt', 'Run and Debug'], ['extensions', 'blocks', 'Extensions'], ['modeler', 'box', '3D Modeler'], ['chat', 'message-square', 'Chat']];
const RAIL_PROJECT = [['hub', 'layout-grid', 'Projects']];
// Side views that installed VS Code extensions add (desktop app, This computer) follow the fixed items.
const railHtml = () => railItems().map(([r, ic, t]) => `<a href="#${r}" data-r="${r}" aria-label="${t}">${icon(ic, 24)}<span class="tip">${t}</span>${r === 'chat' ? '<span class="rail-badge" id="chat-badge" hidden></span>' : r === 'scm' ? `<span class="rail-badge" id="scm-badge" ${S.reviewCount ? '' : 'hidden'}>${S.reviewCount || ''}</span>` : ''}</a>`).join('') + vsViews.map((v) => `<a href="#extensions" data-r="extensions" data-view="${esc(v.id)}" data-where="${v.where}" aria-label="${esc(v.title)}">${v.icon.codicon ? `<i class="ic codicon codicon-${esc(v.icon.codicon)}" style="font-size:24px" aria-hidden="true"></i>` : `<span class="vs-ico" style="--ico:${esc(cssUrl(v.icon.url))}"></span>`}<span class="tip">${esc(v.title)}</span></a>`).join('');
let vsViews = [], vsView = null; // side views that installed VS Code extensions add, and the one on screen (null: the store)
const railItems = () => (D.projects.some((p) => !p.personal) ? [...RAIL_BASE, ...RAIL_PROJECT] : RAIL_BASE);
const ROUTES = new Set(['signin', 'hub', 'code', 'search', 'scm', 'debug', 'extensions', 'modeler', 'chat', 'prefs', 'members']);
const NEEDS_PROJECT = new Set(['code', 'search', 'scm', 'debug', 'extensions', 'modeler', 'chat', 'members']);

// VS Code-style shell. Slots (stable ids other modules rely on):
// #titlebar (.tb-left #tb-menu, .tb-center #tb-command, .tb-right #online)
// .rail#activitybar | aside#sidebar (views #explorer-pane #view-search #view-scm #ai-ext)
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
        <button class="icon-btn" data-act="notifs" aria-label="Notifications" id="bell">${icon('bell')}<span class="notif-count" id="ncount" hidden></span></button>
      </div>
    </header>
    <nav class="rail activitybar" id="activitybar" aria-label="Main">
      <span id="rail-items" style="display:contents">${railHtml()}</span>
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
    <div class="sb-view" id="view-debug" hidden data-own-events></div>
    <div class="sb-view" id="view-chat" hidden></div>
    <div class="sb-view" id="view-ext" hidden></div>
  `;
}

function renderOnline() {
  const el = $('#online'); if (!el) return;
  const others = S.online.filter((id) => id !== D.me);
  el.innerHTML = project() ? `<span class="stack">${others.slice(0, 4).map((i) => av(i, 'sm', false)).join('')}</span>` : '';
  el.title = others.length ? `${others.length} collaborator${others.length > 1 ? 's' : ''} online` : 'Only you here';
  const sh = $('.tb-share'); if (sh) sh.hidden = !project() || isPersonal();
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
        <div class="monaco-host" id="monaco">${emptyHtml()}</div>
        <div class="file-viewer" id="viewer" hidden></div>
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
const tree = () => (P ? listTree(P.proj.doc, isUntitled, [...P.others.keys()]) : []); // Untitled files show under Open Editors only; pictures and other files of a linked folder are listed too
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
      rows.push(`<div class="row-wrap"><button class="row ${S.active === n.path ? 'sel' : ''}" style="padding-left:${24 + depth * 8}px" data-act="file" data-path="${esc(n.path)}" role="treeitem">${guides(depth)}${fileIcon(n.name)}<span class="nm">${esc(n.name)}</span>${presenceDots(viewers.get(n.path))}</button>${canEdit() && !n.other ? `<button class="icon-btn row-menu" data-act="file-menu" data-path="${esc(n.path)}" aria-label="Actions for ${esc(n.name)}" title="Rename or delete">${icon('ellipsis', 14)}</button>` : ''}</div>`);
    }
  });
  walk(tree(), 0);
  const body = rows.join('') || `<div class="empty" style="padding:24px 12px"><span class="caption">${P ? 'No files yet' : 'Open a project'}</span></div>`;
  const editorActs = S.openTabs.length ? `<button class="icon-btn" data-act="close-all" aria-label="Close All Editors" title="Close All Editors">${icon('x', 16)}</button>` : '';
  const treeActs = `<button class="icon-btn" data-act="new-file" aria-label="New File" title="New File">${icon('file-plus', 16)}</button><button class="icon-btn" data-act="collapse" aria-label="Collapse Folders in Explorer" title="Collapse Folders in Explorer">${icon('copy-minus', 16)}</button>`;
  host.innerHTML = sec('editors', 'Open Editors', editorActs) + (expOpen.editors ? editors : '') + sec('tree', projectName() ?? 'Project', treeActs) + (expOpen.tree ? body : '');
}

// Shown when no file is open: VS Code-style watermark, shortcut list, and two quiet actions.
const EMPTY_KEYS = [['Show All Commands', 'Ctrl+Shift+P'], ['Go to File', 'Ctrl+P'], ['Find in Files', 'Ctrl+Shift+F'], ['Toggle Terminal', 'Ctrl+`']];
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
const keyCaps = (keys) => keys.split('+').map((k) => `<kbd>${({ Ctrl: MAC ? '⌘' : 'Ctrl', Shift: MAC ? '⇧' : 'Shift' })[k] ?? esc(k)}</kbd>`).join('');
const emptyHtml = () => `<div class="ed-empty" id="ed-empty">
  <div class="ed-logo">${brandWatermark(240)}</div>
  <dl class="ed-keys">${EMPTY_KEYS.map(([t, k]) => `<div><dt>${esc(t)}</dt><dd>${keyCaps(k)}</dd></div>`).join('')}</dl>
  <div class="ed-links"><button data-act="new-file">New file</button></div>
</div>`;
function showEmpty() { hideOther(); const host = $('#monaco'); if (host && !$('#ed-empty')) host.insertAdjacentHTML('afterbegin', emptyHtml()); }

function renderTabs() {
  const el = $('#tabs'); if (!el) return;
  el.innerHTML = S.openTabs.map((p) => {
    const n = p.split('/').pop(), on = p === S.active;
    return `<div class="tab ${on ? 'on' : ''}" role="tab" aria-selected="${on}" data-path="${esc(p)}" title="${esc(p)}"><button data-act="file" data-path="${esc(p)}">${fileIcon(n)}<span class="tab-name">${esc(n)}</span></button><button class="x" data-act="close-tab" data-path="${esc(p)}" aria-label="Close ${esc(n)}" title="Close">${icon('x', 16)}</button></div>`;
  }).join('') + `<div class="tab-tools">` +
    `<button class="icon-btn" data-act="history-open" title="File history" aria-label="File history">${icon('history', 16)}</button>` +
    `<button class="icon-btn" data-act="run-file" title="Run Without Debugging (Ctrl+F5)" aria-label="Run File">${icon('play', 16)}</button>` +
    `<button class="icon-btn" data-act="preview-open" title="Open Preview" aria-label="Open Preview">${icon('monitor', 16)}</button>` +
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

let vsOn = false; // VS Code's own editor and tabs are in use (src/vscode/workbench.js)
// With VS Code's editor: the file Kiln draws itself over it (a picture, an SVG or a notebook in #viewer), and VS Code's own active file.
let kilnView = null, vsActive = null, vsTabs = [];
let vsProject = null; // the project VS Code's editor was started for; another project reloads the page (workbench.js attachProject)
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
  const l = $('#sb-lang');
  if (l) {
    const untitled = isUntitled(S.active);
    l.textContent = !S.active ? 'No file' : untitled ? languageName(untitledLanguage(S.active)) : languageForPath(S.active).name;
    l.title = untitled ? 'Change the language of this file' : 'Language';
    l.disabled = !untitled; // only an Untitled file can be given a language
  }
  const c = $('#sb-cursor'); if (c) c.hidden = !S.active;
  if (S.leftPane === 'debug') debuggerUi.renderSide(); // its Run and Debug button names the open file
  bg3d?.setHasFile(!!S.active);
  $('#editor-col')?.classList.toggle('has-file', !!S.active);
}
function ensureEditor() {
  // Sign-out and sign-in re-render the shell, so #monaco is a new element and the editor must be mounted again.
  if (edHost !== $('#monaco')) { edHost = $('#monaco'); edP = null; }
  return (edP ??= loadEditor());
}
async function loadEditor() {
  vsProject ??= P.id; // startEditor starts once per page, for this project
  ed = await startEditor(P.id, {
    onTabs(paths, active, any) {
      // An empty Untitled file whose tab VS Code closed goes, as Kiln's own tabs do (closeTab); the Explorer does not list Untitled files.
      if (P && canEdit()) for (const p of vsTabs) if (!paths.includes(p) && isUntitled(p) && filesMap(P.proj.doc).get(p)?.length === 0) deleteFile(P.proj.doc, p);
      vsTabs = paths;
      const moved = active !== vsActive; vsActive = active;
      if (kilnView && moved) hideOther(); // another file opened in VS Code: it comes to the front
      else if (moved) reviewView?.closeDiff(); // a Review Changes diff covers #monaco too; VS Code's new file must not stay hidden behind it
      S.openTabs = paths; S.active = kilnView ?? active;
      if (any || kilnView) $('#ed-empty')?.remove(); else showEmpty();
      renderTabs(); renderTree(); updateStatusBar(); runPanel?.refresh();
      $('#editor-col')?.classList.toggle('has-file', any || !!kilnView); // an extension's page is no project file, but it must take clicks
    },
    onViews(views) { vsViews = views; markRail(); },
    onViewOpened(id) { vsView = vsViews.some((v) => v.id === id) ? id : null; if (S.leftPane !== 'extensions') showView('extensions'); else markRail(); },
    onError: (msg) => toast(msg, 'triangle-alert'),
    onNewFile: () => newTextFile(),
    onPickLanguage: (path) => pickUntitledLanguage(path, 'Pick a language, or type to search', true),
    onModelLanguage: (path, id) => untitledLanguagePicked(path, id),
  });
  vsOn = !!ed.commands;
  $('#shell').classList.toggle('vs-on', vsOn);
  if (vsOn) {
    // VS Code's extensions replace Kiln's own: their view, frames and status items would draw into VS Code's side bar and status bar.
    initPalette({ ext: ed.commands });
    extHost.teardown(); extView = null; extViewEl = null;
    $('#view-ext')?.replaceChildren();
    $('#sb-kiln-ext')?.replaceChildren();
  }
  ed.mountEditor($('#monaco'));
  if (P) ed.attachProject(P.proj.doc, P.proj.awareness, P.id);
  ed.setReadOnly(!canEdit());
  ed.onCursorChange?.((p) => setCursor(p.lineNumber, p.column));
  ed.onContentChange?.(untitledTyped);
  ed.onContentChange?.(() => extHost.notify('editor:changed'));
  ed.onFormatError?.((msg) => toast(msg, 'triangle-alert'));
  debuggerUi.editorReady();
  return ed;
}
// Notebooks (.ipynb) open as cells (src/notebook) unless Open as Text was chosen for the tab.
let nbView = null;
const rawNotebooks = new Set();
async function showNotebookTab(path) {
  const owner = P, viewer = $('#viewer'), monaco = $('#monaco');
  if (!viewer || !monaco) return;
  monaco.hidden = true;
  const view = await showNotebook(viewer, path);
  if (P !== owner || S.active !== path || rawNotebooks.has(path)) { view.dispose(); return; }
  nbView?.dispose();
  nbView = view;
  view.onAsText = () => { rawNotebooks.add(path); openFile(path); toast('The notebook is open as text. Close the tab and open it again to see its cells.', 'info'); };
}
// SVG files open as a picture (src/folder/svg-view.js) unless View Source was chosen for the tab; View Picture turns it back.
const sourceSvgs = new Set();
function showSvgTab(path) {
  const viewer = $('#viewer'), monaco = $('#monaco');
  if (!viewer || !monaco) return;
  monaco.hidden = true;
  viewer.replaceChildren();
  showSvg(viewer, path, P ? (filesMap(P.proj.doc).get(path)?.toString() ?? null) : null, () => { sourceSvgs.add(path); openFile(path); });
}
// Pictures and other non-text files of a linked folder (src/folder). They are listed by the server, never in the document.
const isOther = (path) => !!P?.others.has(path) && !filesMap(P.proj.doc).has(path);
function showOther(path) {
  const owner = P;
  const viewer = $('#viewer'), monaco = $('#monaco');
  if (!viewer || !monaco) return;
  monaco.hidden = true;
  showFile(viewer, owner.id, owner.others.get(path), () => P === owner && S.active === path);
}
function hideOther() {
  kilnView = null;
  reviewView?.closeDiff(); // a review diff in the editor area closes when a file opens
  nbView?.dispose(); nbView = null; // the notebook's session (kernel, outputs) stays until its tab closes
  const viewer = $('#viewer'), monaco = $('#monaco');
  hideSvg();
  if (viewer) hideFile(viewer);
  if (monaco) monaco.hidden = false;
}
// The folder's pictures and other files, pushed when they change and read when a folder project opens.
function setFolderFiles(list) {
  if (!P) return;
  const prev = P.others.get(S.active), before = P.others;
  P.others = new Map(list.map((f) => [f.path, f]));
  const files = filesMap(P.proj.doc); // only a picture that is gone closes; a text tab waits for the document
  for (const path of new Set([...S.openTabs, kilnView ?? []].flat())) if (before.has(path) && !P.others.has(path) && !files.has(path)) closeTab(path);
  const now = P.others.get(S.active);
  if (now && (now.size !== prev?.size || now.mtime !== prev?.mtime)) showOther(S.active); // the picture changed on disk
  renderTree(); renderTabs();
}
async function loadFolderFiles(projectId) {
  const r = await get(`/api/folder/${projectId}`).catch(() => null);
  if (r && P?.id === projectId) setFolderFiles(r.files);
  loadReviewCount(projectId);
}
// Review Changes (src/review): the number of files to review, as a badge on Source Control like VS Code's.
function setReviewCount(n) {
  S.reviewCount = n;
  const el = $('#scm-badge'); if (!el) return;
  el.textContent = n > 99 ? '99+' : String(n);
  el.hidden = !n;
}
async function loadReviewCount(projectId) {
  const r = await get(`/api/folder/${projectId}/review`).catch(() => null);
  if (r && P?.id === projectId) setReviewCount(r.files.length);
}
async function openFile(path) {
  if (!P || !(filesMap(P.proj.doc).has(path) || isOther(path))) { toast('That file no longer exists', 'info'); return; }
  // Kiln draws pictures, SVGs and notebooks itself. With VS Code's editor they get no tab, but they are the active file until VS Code opens another.
  const own = isOther(path) || (isNotebook(path) && !rawNotebooks.has(path)) || (isSvg(path) && !sourceSvgs.has(path));
  if (!vsOn) { if (!S.openTabs.includes(path)) S.openTabs.push(path); S.active = path; } else S.active = own ? path : vsActive; // onTabs follows once VS Code opens it
  for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) S.openDirs.add(path.slice(0, i));
  if (S.model === 'full') setModel('split');
  if (!['#code', '#modeler', '#debug'].includes(location.hash)) location.hash = 'code'; // Run and Debug stays open while it shows the paused line
  renderTabs(); renderTree(); updateStatusBar();
  $('#ed-empty')?.remove();
  if (isOther(path)) { kilnView = vsOn ? path : null; showOther(path); runPanel?.refresh(); return; }
  hideOther();
  if (vsOn && own) kilnView = path;
  if (isNotebook(path) && !rawNotebooks.has(path)) { showNotebookTab(path); runPanel?.refresh(); return; }
  if (isSvg(path) && !sourceSvgs.has(path)) { showSvgTab(path); runPanel?.refresh(); return; }
  const owner = P, editor = await ensureEditor();
  if (P !== owner || (!vsOn && S.active !== path)) return;
  if (!await editor.openInEditor(path)) toast(`${path} could not be opened`, 'triangle-alert');
  runPanel?.refresh();
  extHost.notify('editor:changed');
  if (isUntitled(path)) { applyUntitledLanguage(path); serverLanguages().then(() => applyUntitledLanguage(path), () => {}); }
}
// Closes a tab, then calls after(). An Untitled file with text asks first, like VS Code: Save, Don't Save or Cancel.
// Cancel (or Esc) does not call after, so Close All stops there. An empty Untitled file closes with no question.
function closeTab(p, after) {
  if (vsOn && p && p === kilnView) { // a picture, SVG or notebook Kiln draws over VS Code's editor (Ctrl+W): VS Code's file comes back
    closeNotebook(p); hideOther(); S.active = vsActive;
    if (!vsTabs.length) showEmpty();
    renderTabs(); renderTree(); updateStatusBar(); runPanel?.refresh();
    return after?.();
  }
  if (!S.openTabs.includes(p)) return after?.();
  const text = P && isUntitled(p) ? filesMap(P.proj.doc).get(p) : null;
  if (!text) { dropTab(p); return after?.(); }
  if (!canEdit()) { dropTab(p); return after?.(); } // a viewer cannot save or delete it; the text stays in the project
  if (!text.length) { dropTab(p); deleteFile(P.proj.doc, p); return after?.(); }
  dialog(`Do you want to save the changes you made to ${p}?`, '<p>Your changes will be lost if you don’t save them.</p>',
    '<button class="btn primary" id="dlg-save">Save</button><button class="btn" id="dlg-dont">Don’t Save</button><button class="btn ghost" data-act="close">Cancel</button>', false, 'warning');
  $('#dlg-save').onclick = () => { closeLayer(); saveAs(p, undefined, (to) => closeTab(to, after)); };
  $('#dlg-dont').onclick = () => { closeLayer(); dropTab(p); deleteFile(P.proj.doc, p); after?.(); };
}
function dropTab(p) {
  const i = S.openTabs.indexOf(p);
  if (i < 0) return;
  closeNotebook(p); rawNotebooks.delete(p); sourceSvgs.delete(p);
  if (vsOn) return ed.closeModel(p); // onTabs updates the rest
  S.openTabs.splice(i, 1);
  ed?.closeModel(p);
  if (S.active === p) { S.active = null; if (S.openTabs.length) return openFile(S.openTabs[Math.max(0, i - 1)]); }
  renderTabs(); renderTree(); updateStatusBar(); runPanel?.refresh();
  if (!S.active) showEmpty();
}
// Close All asks about each Untitled file with text in turn; Cancel on one keeps it and the rest open.
function closeAllTabs(list = [...S.openTabs]) {
  const p = list.shift();
  if (p) return closeTab(p, () => closeAllTabs(list));
  if (vsOn) return; // VS Code's onTabs redraws the tabs
  renderTabs(); renderTree(); updateStatusBar(); runPanel?.refresh();
  if (!S.active) showEmpty();
}
function cycleEditor(d) {
  const n = S.openTabs.length; if (!n) return;
  openFile(S.openTabs[(Math.max(0, S.openTabs.indexOf(S.active)) + d + n) % n]);
}

// ---------- Untitled files, Save As, Open File / Folder (VS Code behaviour) ----------
// New File makes "Untitled-N" at once, with no name prompt; Save (Ctrl+S) asks for the name, like VS Code.
function newUntitled() {
  closeQuick(); // a list still open belongs to the tab before
  if (!P) return false;
  if (!canEdit()) { toast('Viewers can’t create files', 'info'); return false; }
  const files = filesMap(P.proj.doc);
  let n = 1; while (files.has(`Untitled-${n}`)) n++;
  createFile(P.proj.doc, `Untitled-${n}`, '');
  openFile(`Untitled-${n}`);
  return `Untitled-${n}`; // its path; S.active follows later when VS Code's editor is in use
}
// File > New Text File: the file opens at once, with the list of languages over it. Esc or Plain Text leaves it as plain text.
async function newTextFile() {
  const path = newUntitled();
  if (!path) return;
  await pickUntitledLanguage(path, 'Pick a language, or type to search', true);
  if (vsOn && S.active === path) ed.reveal(1, 1); // VS Code opened it behind the list without the keyboard (workbench.js openInEditor)
}
// Asks for a name. An Untitled file is suggested main.<ext> for its language, or index.html for a website, with the
// name part selected. done(newName) runs after the file is renamed.
async function saveAs(path = S.active, label = 'File name (include the extension, e.g. main.py)', done) {
  if (!P || !path) return;
  if (isOther(path)) return toast('Pictures and other files are not edited in Kiln.', 'info');
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  let hint = path, ext = '';
  if (isUntitled(path)) {
    await serverLanguages().catch(() => {});
    if (!P) return;
    ext = extensionFor(untitledLanguage(path), langData);
    const suggested = suggestedName(untitledLanguage(path), (n) => filesMap(P.proj.doc).has(dir + n), langData);
    hint = suggested ? dir + suggested : '';
  }
  const selEnd = hint.lastIndexOf('.') > hint.lastIndexOf('/') ? hint.lastIndexOf('.') : hint.length;
  promptDialog('Save As', label, hint, 'Save', (typed) => {
    const to = nameToSave(typed, ext);
    if (to === path) return done?.(path);
    if (filesMap(P.proj.doc).has(to)) throw new Error('A file or folder with that name already exists');
    try { renameFile(P.proj.doc, path, to); } catch (e) { throw new Error(/File exists/.test(e.message) ? 'A file or folder with that name already exists' : e.message); }
    done?.(to);
  }, selEnd);
}
function saveFile() {
  if (!S.active) return;
  if (isOther(S.active)) return toast('Pictures and other files are not edited in Kiln.', 'info');
  if (isUntitled(S.active)) return saveAs();
  if (P && localStorage.getItem('kiln.folder.' + P.id)) return saveToFolder(P.id);
  toast('Saved. Kiln saves as you type.', 'info');
}
// ---------- Untitled tabs: the language a run uses, picked per tab (src/run/unsaved.js) ----------
// A pick is forgotten when its file is renamed or deleted (see the files observer in connectProject).
const unsavedLang = new Map();
let langData = null; // GET /api/run/languages, once loaded
const serverLanguages = () => (langData ? Promise.resolve(langData) : get('/api/run/languages').then((l) => (langData = l)));
const guessOf = (path) => guessLanguage((P && filesMap(P.proj.doc).get(path)?.toString()) ?? '');
const untitledLanguage = (path) => effectiveLanguage(unsavedLang.get(path), guessOf(path));
const languageName = (id) => (!id ? 'Plain Text' : id === 'html' ? 'HTML' : langData?.find((l) => l.id === id)?.name ?? languageChoices([]).find((l) => l.id === id)?.name ?? id);
// The status bar and the colours show the language the tab runs as: its pick, else a sure guess.
// path: the file the language is for. With VS Code's editor a new file becomes S.active only once VS Code has opened it.
function applyUntitledLanguage(path = S.active) {
  updateStatusBar();
  if (!P || !isUntitled(path)) return;
  ed?.setModelLanguage(path, modelLanguageFor(untitledLanguage(path), langData));
}
// A language picked for an Untitled file in VS Code's own list (status bar) is kept as if picked in Kiln's.
function untitledLanguagePicked(path, modelId) {
  if (!P || !isUntitled(path)) return;
  const id = languageForModel(modelId, langData);
  if (id === (unsavedLang.get(path) ?? null)) return;
  if (id) unsavedLang.set(path, id); else unsavedLang.delete(path);
  updateStatusBar();
}
let untitledTimer = 0;
// Typing can change the guessed language, so the status bar and colours follow after a short pause.
function untitledTyped() {
  if (!isUntitled(S.active)) return;
  clearTimeout(untitledTimer);
  untitledTimer = setTimeout(applyUntitledLanguage, 300);
}
// "Which language is this?" list: every language Kiln knows; the ones Run cannot run say so. Resolves to the id picked for the tab, or null.
async function pickUntitledLanguage(path, placeholder = 'Which language is this?', plain = false) {
  try { await serverLanguages(); } catch (e) { toast(`Languages unavailable: ${e.message}`, 'triangle-alert'); return null; }
  const id = await new Promise((resolve) => quickPick({
    placeholder,
    items: [...(plain ? [{ label: 'Plain Text', desc: '', run: () => resolve(null) }] : []), ...pickOrder(languageChoices(langData), guessOf(path)?.id).map((l) => ({ label: l.name, desc: !l.runs ? 'colours only, no Run' : l.available === false ? 'not installed' : '', run: () => resolve(l.id) }))],
    onClose: () => resolve(null),
  }));
  if (id) { unsavedLang.set(path, id); applyUntitledLanguage(path); }
  return id;
}
// The project's pages (.html) as [{ path, text }].
const projectPages = () => [...filesMap(P.proj.doc).keys()].filter((p) => /\.html?$/i.test(p)).map((path) => ({ path, text: filesMap(P.proj.doc).get(path).toString() }));
// The page Run shows for a website file (an .html, or the page that uses a .css or .js file), else null.
const websitePageFor = (path) => (P && path ? websitePage(path, /\.(css|js)$/i.test(path) ? projectPages() : []) : null);
// Every run goes through here (run panel). A website opens its preview. Named files run as they are; an Untitled tab gets its language, or stops.
async function resolveRun(path) {
  if (isOther(path)) { toast('Kiln does not run pictures or other files.', 'info'); return null; }
  const page = websitePageFor(path);
  if (page) { openPreview(page); return null; }
  if (!isUntitled(path)) return {};
  await serverLanguages().catch(() => {});
  let plan = unsavedRunPlan(unsavedLang.get(path), guessOf(path), langData);
  if (plan.action === 'ask') {
    const id = await pickUntitledLanguage(path);
    if (!id) return null;
    plan = unsavedRunPlan(id, null, langData);
  }
  if (plan.action === 'cant') { toast(`Kiln can’t run ${languageName(unsavedLang.get(path))}. Pick another language from the status bar to run it.`, 'info'); return null; }
  if (plan.action === 'save') { saveAs(path, 'Name this website so the preview can open it. Use index.html or any free name.', (to) => { if (/\.html?$/i.test(to)) openPreview(to); }); return null; }
  return { language: plan.language };
}
// A project linked to a folder on This computer: write it to the real files now, and say so only when they are written.
async function saveToFolder(projectId, path = S.active) {
  if (P?.id !== projectId || !path) return;
  // The server waits for its copy of this text, so the last keystrokes are on disk before it says ok.
  const sha = await sha256Hex(canonText(filesMap(P.proj.doc).get(path)?.toString() ?? ''));
  const r = await post(`/api/folder/${projectId}/save`, { path, sha }).catch((err) => (err.status === 404
    ? { errors: [{ message: 'This project is no longer linked to a folder.' }] }
    : { errors: [{ message: err.message }] }));
  if (r.errors?.length && r.errors[0].message.startsWith('This project is no longer')) localStorage.removeItem('kiln.folder.' + projectId);
  const m = folderSaveToast(r);
  toast(m.text, m.icon);
}
// Open Folder on This computer (the desktop app in local mode) opens the real folder. Elsewhere it copies files, as before.
async function openFolder() {
  if (!window.kilnDesktop?.chooseFolder) return pickFromPc(true);
  let choice;
  try { choice = await window.kilnDesktop.chooseFolder(); } catch (err) { return toast(err.message, 'triangle-alert'); }
  if (choice === null) return pickFromPc(true); // the desktop app on a team server: copy the files, as before
  if (!choice.path) return; // cancelled
  const r = await post('/api/folder/open', { path: choice.path }).catch((err) => { toast(err.message, 'triangle-alert'); return null; });
  if (!r) return;
  localStorage.setItem('kiln.folder.' + r.projectId, r.path);
  toast(`Opened ${r.path}`, 'folder-open');
  openFolderProject(r.projectId);
}
// Opens a folder project by id (the same route as #open=<id>, which connects it and loads its files).
function openFolderProject(projectId) { location.hash = '#open=' + projectId; }
// ---------- Nothing to run yet: the files to pick from, or a new unnamed file (run panel onNoFile / onNotRunnable) ----------
// Shows the code view first: a list opened on the start page would be closed when the route draws it.
const showCode = () => new Promise((done) => {
  if (isWork()) return done();
  addEventListener('hashchange', () => done(), { once: true });
  location.hash = 'code';
});
// The files to pick from: New file first, then (Run a File... only) a pick from this computer, then the runnable files.
// Picking a file opens it and runs it. newIfNone: with no runnable file, make a new unnamed file instead of an empty list.
async function chooseFileToRun(placeholder, { computer = false, newIfNone = false } = {}) {
  if (!P || document.querySelector('#qi-input')) return; // the list is already open
  try { await serverLanguages(); } catch (e) { return toast(`Languages unavailable: ${e.message}`, 'triangle-alert'); }
  if (!P) return;
  const files = [...filesMap(P.proj.doc).keys()].filter((p) => runnableLanguage(p, langData) || /\.html?$/i.test(p)).sort();
  if (newIfNone && !files.length) return newFileReady();
  const items = [
    ...(canEdit() ? [{ label: 'New file', desc: 'Untitled file', run: newFileReady }] : []),
    ...(computer && canEdit() ? [{ label: 'From this computer...', desc: 'Copy a file into this project', run: () => pickFromPc(false, () => ensureRunPanel().run()) }] : []),
    ...files.map((p) => ({ label: p, desc: /\.html?$/i.test(p) ? 'website' : runnableLanguage(p, langData).available === false ? 'not installed' : '', run: async () => { await openFile(p); ensureRunPanel().run(); } })), // with VS Code's editor S.active follows only once the file is open
  ];
  quickPick({ placeholder, items });
}
// An unnamed tab, ready for typing. Nothing runs yet: there is no code.
function newFileReady() {
  if (newUntitled()) toast('New file ready. Type your code, then press Run.', 'info');
}
// Run a File...: the runnable files, or a pick from this computer.
async function runAFile() {
  if (!P) return;
  await showCode();
  if (!canEdit()) return ensureRunPanel().run(); // the run panel says that viewers cannot run code
  chooseFileToRun('Which file to run?', { computer: true });
}
// Desktop: `kiln <folder|file[:line]>` (see desktop/open-path.js). Requests run one after another, so two paths at once both open.
let openPathQueue = Promise.resolve();
window.kilnDesktop?.onOpenPath((req) => { openPathQueue = openPathQueue.then(() => openFromCommandLine(req)).catch((err) => toast(err.message, 'triangle-alert')); });
// Opens the folder as a project, then the file at its line once the project's files have arrived.
async function openFromCommandLine({ folder, file, line }) {
  if (!await waitUntil(() => getToken() && $('.shell'), 30000)) return toast('Kiln is not ready yet. Run the command again.', 'triangle-alert');
  const r = await post('/api/folder/open', { path: folder, ...(file ? { file } : {}) }).catch((err) => { toast(err.message, 'triangle-alert'); return null; });
  if (!r) return;
  localStorage.setItem('kiln.folder.' + r.projectId, r.path);
  if (file) keepOpen(sessionStorage, { projectId: r.projectId, file, line }); // VS Code's editor reloads the page for another project
  openFolderProject(r.projectId);
  if (!file) return toast(`Opened ${r.path}`, 'folder-open');
  if (!await waitUntil(() => P?.id === r.projectId, 30000)) { dropOpen(sessionStorage); return toast(`Opened ${r.path}`, 'folder-open'); }
  await edP?.catch(() => null); // VS Code's editor may still be starting for the project open before
  if (vsOn && vsProject !== r.projectId) return; // the page reloads for this project, and boot() opens the file (takeOpen)
  dropOpen(sessionStorage);
  await openInProject(file, line);
}
// The file part of a command-line open, once its folder project is the open one (also after a reload, see boot).
async function openInProject(file, line) {
  if (!P) return;
  const proj = P.proj, projectId = P.id;
  await proj.whenSynced;
  if (P?.proj !== proj) return; // another project was opened meanwhile
  await loadFolderFiles(projectId);
  if (P?.proj !== proj) return;
  if (!filesMap(proj.doc).has(file) && !isOther(file)) return toast(`${file} is not in this project (over 1 MB, past the file limit, or in node_modules). The folder is open.`, 'info');
  if (line) await openLocation(file, line, 1);
  else await openFile(file);
}
// Polls test() every 100 ms until it is true or ms have passed. Resolves to the last result.
async function waitUntil(test, ms) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !!test();
}
// Imports a copy of picked files or a whole folder from this PC into the open project (text files only, no .git or node_modules).
function pickFromPc(folder, then) {
  if (!P) return;
  if (!canEdit()) return toast('Viewers can’t add files', 'info');
  const inp = document.createElement('input');
  inp.type = 'file'; inp.multiple = true;
  if (folder) inp.webkitdirectory = true;
  inp.onchange = async () => {
    let added = 0, skipped = 0, firstPath = null;
    for (const f of inp.files) {
      let rel = f.webkitRelativePath ? f.webkitRelativePath.split('/').slice(1).join('/') : f.name;
      if (!rel || /(^|\/)(\.git|node_modules)\//.test(rel) || f.size > 1_000_000) { skipped++; continue; }
      try {
        const text = await f.text();
        if (text.includes('\0')) { skipped++; continue; }
        if (filesMap(P.proj.doc).has(rel)) { skipped++; continue; }
        createFile(P.proj.doc, rel, text); added++; firstPath ??= rel;
      } catch { skipped++; }
    }
    renderTree();
    toast(`Added ${added} file${added === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} (binary, too big or already there)` : ''}`, added ? 'circle-check' : 'info');
    if (firstPath) { await openFile(firstPath); then?.(); } // then() may run the active file, which VS Code's editor sets only once it is open
  };
  inp.click();
}

// ---------- Run panel + live preview (group 1) ----------
let runPanel = null;
// File history drawer (src/history/panel.js): versions, diffs, restore and the deleted-files list.
let historyPanel = null;
// Command palette and keybinding entries for the two views (src/shell/commands.js).
registerCommands([
  { id: 'kiln.history.open', title: 'Kiln: Open Timeline / File History', category: 'View', when: () => !!P, run: () => { if (P) ensureHistory().open(S.active); } },
  { id: 'kiln.modeler.open', title: '3D Modeler: Open', category: 'View', when: () => !!P, run: () => A['model-open']() },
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
    onDiagnostics: (diags) => ed?.setDiagnostics(diags),
    onPreview: () => openPreview(),
    me: () => ME(),
    resolveRun: async (path) => {
      const plan = await resolveRun(path);
      const text = P && filesMap(P.proj.doc).get(path)?.toString();
      // The server waits for this exact text, so F5 right after typing never runs an older copy. crypto.subtle is missing on plain http.
      return plan && text !== undefined && globalThis.crypto?.subtle ? { ...plan, sha: await sha256Hex(canonText(text)) } : plan;
    },
    pageFor: websitePageFor,
    canRun: () => canEdit(),
    onNoFile: () => chooseFileToRun('Which file to run?', { newIfNone: true }),
    onNotRunnable: (path) => chooseFileToRun(notRunnableText(path)),
    onApi: () => { apiTester ??= mountApiTester(runPanel.apiHost, { api: { get, post }, project: () => (P ? { id: P.id, linked: !!localStorage.getItem('kiln.folder.' + P.id), canEdit: canEdit() } : null) }); apiTester.render(); },
  });
  return runPanel;
}
let apiTester = null; // the API tab of the panel (src/apitester), made the first time it is shown
let preview = null;
// The Debug Console tab holds two consoles: the live preview's and the debugger's (src/debug), each in its own part.
function debugPart(name) {
  const host = ensureRunPanel().debugHost;
  if (!host.querySelector('.dbg-part')) host.innerHTML = '<div class="dbg-part" data-part="preview"></div><div class="dbg-part" data-part="debug"></div>';
  return host.querySelector(`.dbg-part[data-part="${name}"]`);
}
// Run and Debug (src/debug): F5 debugs a Python or JavaScript file of a folder on This computer; anything else runs as before.
const debuggerUi = createDebugger({
  rt, toast,
  project: () => (P ? { id: P.id, canRun: !!localStorage.getItem('kiln.folder.' + P.id) && canEdit() } : null),
  activePath: () => S.active,
  openLocation: (path, line) => openLocation(path, line, 1),
  showConsole: () => { ensureRunPanel().show('debug'); debuggerUi.renderConsole(); },
  consoleHost: () => (runPanel ? debugPart('debug') : null),
  stageHost: () => $('.editor-stage'),
  sideHost: () => $('#view-debug'),
  editor: () => ed,
  saveAll: () => Promise.resolve(), // the server writes the folder's pending text to disk before the program starts
});
function startDebugging() {
  const p = P && localStorage.getItem('kiln.folder.' + P.id);
  if (p && canEdit() && debuggerUi.canDebug(S.active)) return debuggerUi.start(S.active);
  return A['run-file'](); // another language, or not on This computer: Run, as F5 did before
}
function toggleFullScreen() {
  if (document.fullscreenElement) document.exitFullscreen?.(); else document.documentElement.requestFullscreen?.().catch(() => {});
}
// page: a project path to show (a website file, see websitePageFor); reloads it even when it is already shown.
function openPreview(page = '') {
  if (!P) return;
  S.pane = 'preview';
  const run = ensureRunPanel();
  if (!preview) preview = mountPreview($('#m-prev'), { projectId: P.id, doc: P.proj.doc, onOpenLocation: openLocation, consoleHost: debugPart('preview') });
  run.show('debug'); // the preview's console lives in the Debug Console tab
  if (S.model === 'off') setModel('split'); else showPane();
  if (location.hash !== '#code') location.hash = 'code';
  if (page) preview.setPath(page);
}
function showPane() {
  $('#m-3d').hidden = S.pane !== '3d';
  $('#m-prev').hidden = S.pane !== 'preview';
  if (S.pane === '3d') ensureModeler().then((m) => { m.pause(false); m.resize(); }, () => {}); else M?.pause(true);
}
// ---------- Extensions (src/extensions): the Extensions side bar view, and the status bar items the extensions show ----------
let extView = null, extViewEl = null;
const extHost = createExtensionHost({
  api: { get, post, patch, del },
  frameHost: () => (vsOn ? null : $('#ext-frames')),
  onChange: () => { extView?.render(); renderExtStatus(); },
  env: {
    listFiles: () => (P ? [...filesMap(P.proj.doc).keys()].sort() : []),
    readFile: (path) => (P ? (filesMap(P.proj.doc).get(path)?.toString() ?? null) : null),
    activePath: () => S.active ?? null,
    openFile: (path, line) => openLocation(path, line || 1, 1),
    toast,
    isAdmin: () => isAdmin(),
    userName: () => ME().name,
    // A folder project writes the file to disk, as Ctrl+S does for the active file.
    afterWrite: (path) => { if (P && localStorage.getItem('kiln.folder.' + P.id)) saveToFolder(P.id, path); },
  },
});
initPalette({ ext: { list: () => extHost.commands(), run: (id) => extHost.runCommand(id) } });
// Mounts the Extensions view once per shell; starts the extensions that were waiting for it.
function ensureExtView() {
  const el = $('#view-ext');
  if (!el || vsOn) return null; // VS Code's store is in #view-ext then (renderExt)
  if (extViewEl !== el) {
    extViewEl = el;
    extView = mountExtensionsView(el, {
      extHost,
      ui: { dialog, closeLayer, toast },
      canEdit: () => canEdit(),
      isAdmin: () => isAdmin(),
    });
    extHost.reactivate();
  }
  return extView;
}
// Status bar items from running extensions. A click opens the extension's panel when it has one.
function renderExtStatus() {
  const slot = $('#sb-kiln-ext'); if (!slot || vsOn) return; // with VS Code's editor, Kiln's extensions are off and #sb-ext holds VS Code's own status bar
  const infos = extHost.list();
  slot.innerHTML = extHost.statusItems().map((it) => {
    const info = infos.find((x) => x.id === it.id);
    return `<button class="sb-item sb-ext-item" data-act="ext-status" data-id="${esc(it.id)}" title="${esc(it.name)}"${info?.hasPanel ? '' : ' disabled'}>${esc(it.text)}</button>`;
  }).join('');
}
// Panel and preview commands (src/shell/commands.js): menu bar, keys and palette read them from there.
registerCommands([
  { id: 'workbench.action.togglePanel', title: 'View: Toggle Panel', category: 'View', keys: 'Ctrl+J', when: () => !!P, run: () => ensureRunPanel().toggle() },
  { id: 'workbench.action.terminal.toggleTerminal', title: 'Terminal: Toggle Terminal', category: 'Terminal', keys: 'Ctrl+`', when: () => !!P, run: () => ensureRunPanel().toggleTerminal() },
  { id: 'workbench.action.terminal.new', title: 'Terminal: Create New Terminal', category: 'Terminal', keys: 'Ctrl+Shift+`', when: () => !!P, run: () => ensureRunPanel().newTerminal() },
  { id: 'workbench.actions.view.problems', title: 'View: Show Problems', category: 'View', keys: 'Ctrl+Shift+M', when: () => !!P, run: () => ensureRunPanel().show('problems') },
  { id: 'kiln.run', title: 'Run Without Debugging', category: 'Run', keys: 'Ctrl+F5', when: () => !!P, run: () => A['run-file']() },
  { id: 'workbench.action.debug.start', title: 'Start Debugging', category: 'Run', keys: 'F5', when: () => !!P && !debuggerUi.active(), run: startDebugging },
  { id: 'workbench.action.debug.continue', title: 'Continue', category: 'Run', keys: 'F5', when: () => debuggerUi.paused(), run: () => debuggerUi.step('continue') },
  { id: 'workbench.action.debug.pause', title: 'Pause', category: 'Run', keys: 'F6', when: () => debuggerUi.active() && !debuggerUi.paused(), run: () => debuggerUi.step('pause') },
  { id: 'workbench.action.debug.stepOver', title: 'Step Over', category: 'Run', keys: 'F10', when: () => debuggerUi.paused(), run: () => debuggerUi.step('next') },
  { id: 'workbench.action.debug.stepInto', title: 'Step Into', category: 'Run', keys: 'F11', when: () => debuggerUi.paused(), run: () => debuggerUi.step('stepIn') },
  { id: 'workbench.action.debug.stepOut', title: 'Step Out', category: 'Run', keys: 'Shift+F11', when: () => debuggerUi.paused(), run: () => debuggerUi.step('stepOut') },
  { id: 'workbench.action.debug.stop', title: 'Stop Debugging', category: 'Run', keys: 'Shift+F5', when: () => debuggerUi.active(), run: () => debuggerUi.stop() },
  { id: 'workbench.action.debug.restart', title: 'Restart Debugging', category: 'Run', keys: 'Ctrl+Shift+F5', when: () => debuggerUi.active(), run: () => debuggerUi.restart() },
  { id: 'editor.debug.action.toggleBreakpoint', title: 'Toggle Breakpoint', category: 'Run', keys: 'F9', when: () => !!P && !!S.active && !isNotebook(S.active), run: () => debuggerUi.toggleBreakpoint() },
  { id: 'workbench.view.debug', title: 'Show Run and Debug', category: 'View', keys: 'Ctrl+Shift+D', when: () => !!P, run: () => showView('debug') },
  { id: 'workbench.action.toggleFullScreen', title: 'Toggle Full Screen', category: 'View', keys: 'F11', when: () => !debuggerUi.paused(), run: toggleFullScreen },
  { id: 'kiln.run.pick', title: 'Run a File...', category: 'Run', when: () => !!P, run: runAFile },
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
      <div class="vp-empty" id="vp-empty">${icon('box', 26)}<div class="title">Empty scene</div><div class="faint">Click + above to add a shape, or drop a .glb file here.</div><div class="faint">The scene is kept in Kiln, not in your folder. Export saves a file.</div></div>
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
// A failed start (no WebGL, a chunk that did not load) is shown and may be retried; it is not kept as a rejected promise forever.
function ensureModeler() {
  return (mP ??= loadModeler().catch((err) => {
    mP = null; M?.dispose?.(); M = null;
    toast(`The 3D modeler could not start: ${err?.message ?? err}`, 'triangle-alert');
    throw err;
  }));
}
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
  $('[data-act=add-menu]').disabled = !canEdit(); // viewers read only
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
    sceneBind = bindScene(P.scene.doc, M, { onRemote: () => { renderOutliner(); if (!$('#props').contains(document.activeElement)) renderProps(); } });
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
  if (kind === 'glb') { const a = S.libAssets.find((x) => x.id === id); const o = m.add('glb', '#CBD5E1', undefined, id); if (a) { o.name = a.name.replace(/\.[^.]+$/, ''); m.commit(o); } toast(`${a?.name ?? 'Model'} added to the scene`); return; }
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

function renderLeftPane() {
  const exp = $('#explorer-pane');
  if (!exp) return;
  const showSearch = S.leftPane === 'search', showScm = S.leftPane === 'scm', showChat = S.leftPane === 'chat', showExt = S.leftPane === 'extensions', showDebug = S.leftPane === 'debug';
  exp.hidden = showSearch || showScm || showChat || showExt || showDebug;
  $('#view-debug').hidden = !showDebug;
  if (showDebug) debuggerUi.renderSide();
  $('#view-search').hidden = !showSearch;
  $('#view-scm').hidden = !showScm;
  $('#view-chat').hidden = !showChat;
  $('#view-ext').hidden = !showExt;
  if (showSearch) renderSearch();
  if (showScm) renderScm(); else disposeScm();
  if (showChat) renderChat(); else disposeChatView();
  if (showExt) renderExt();
  markRail();
}

// The Extensions view. In the desktop app with This computer it is VS Code's store, or the side view of an installed
// VS Code extension (VS Code draws both). Everywhere else it is Kiln's own extensions (src/extensions/panel.js).
async function renderExt() {
  const host = $('#view-ext');
  if (!vsOn && !host.firstChild) host.innerHTML = '<div class="ext-off">Loading extensions...</div>';
  let editor = null;
  try { editor = await ensureEditor(); } catch { /* the editor shows its own error */ }
  if (S.leftPane !== 'extensions') return; // another view was picked meanwhile
  if (!vsOn) {
    host.removeAttribute('data-own-events');
    if (host.querySelector('.ext-off')) host.innerHTML = '';
    ensureExtView(); extView?.render();
    return;
  }
  host.setAttribute('data-own-events', ''); // VS Code handles its own clicks
  if (!host.querySelector('.part')) { host.innerHTML = ''; editor.mountSide(host); }
  editor.openView(vsView ?? undefined);
}

// ---------- Hub: the Welcome editor (route #hub) ----------
// The markup lives in shell/welcome.js; this passes the app state in and wires the checkbox.
function renderHub() {
  const mates = Object.values(U).filter((u) => u.id !== D.me && u.role);
  const cur = project();
  const files = P ? filesMap(P.proj.doc).size : 0;
  $('#v-page').innerHTML = welcomeHtml({
    mark: brandMark(48), projects: sortProjects(D.projects), activity: D.activity, mates, cur, currentId: S.project,
    done: { project: D.projects.some((p) => !p.personal), file: files > 0, team: mates.length > 0 },
    esc, av, userOf, label: projectLabel,
  });
  bindWelcome($('#v-page'));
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
let scmDispose = null, reviewView = null, gitView = null;
function disposeScm() { scmDispose?.(); scmDispose = null; reviewView?.dispose(); reviewView = null; gitView?.dispose(); gitView = null; }
function renderScm() {
  const host = $('#view-scm'); if (!host) return;
  if (scmDispose) return;
  if (!P) {
    host.innerHTML = `<div class="page"><div class="page-in" style="max-width:640px"><div class="empty card" style="padding:40px;margin-top:40px">${icon('github', 28)}<div class="title">Open a project to sync it with GitHub</div><div class="muted">Or bring a repository in as a new project.</div><button class="btn primary" data-act="gh-import" style="margin-top:12px">${icon('download', 14)} Import from GitHub</button></div></div></div>`;
    return;
  }
  const linked = !!localStorage.getItem('kiln.folder.' + P.id);
  host.innerHTML = `${linked ? '<div class="rv-host" data-own-events></div><div class="gv-host" data-own-events></div>' : ''}<div class="scm-host" data-own-events style="${linked ? 'flex:1;min-height:0' : 'height:100%'}"></div>`;
  if (linked) {
    host.style.display = 'flex'; host.style.flexDirection = 'column';
    reviewView = mountReview(host.querySelector('.rv-host'), {
      projectId: P.id, api: { get, post }, doc: P.proj.doc, canEdit, toast, onCount: setReviewCount,
      stage: () => { nbView?.dispose(); nbView = null; return { viewer: $('#viewer'), monaco: $('#monaco') }; }, // the diff takes the editor area
      openFile: (path) => openFile(path),
      confirm: (text) => new Promise((done) => {
        confirmDialog('Reject this file?', text, 'Delete', () => done(true), 'warning');
        // Cancel, Esc or a click outside empties the layer: that is a No (Delete answers first, before the layer change is seen).
        const mo = new MutationObserver(() => { if (!$('#layer #dlg-ok')) { mo.disconnect(); done(false); } });
        mo.observe($('#layer'), { childList: true, subtree: true });
      }),
    });
    gitView = mountGit(host.querySelector('.gv-host'), { projectId: P.id, api: { get, post }, canEdit, toast, icon, confirm: askYes });
  }
  scmDispose = renderScmPage(host.querySelector('.scm-host'), {
    projectId: P.id, role: ME().role, api: { get, post, put, del }, toast, openFile: (path) => { location.hash = 'code'; openFile(path); },
    onRealtime: (fn) => rt.on('project.github', fn),
  });
}

const TABS = [['profile', 'user', 'Profile'], ['members', 'users', 'Members'], ['privacy', 'shield', 'Account'], ['appearance', 'palette', 'Appearance']];
// Settings editor: a search box, a table of contents on the left and one row per setting.
function renderSettings() {
  if (isPersonal() && S.settingsTab === 'members') S.settingsTab = 'profile';
  if (auth.isLocalOnly() && S.settingsTab === 'privacy') S.settingsTab = 'profile';
  $('#v-page').innerHTML = `<div class="page-editor">
    <div class="tab-head">${icon('settings', 14)}<span>Settings</span></div>
    <div class="set-search">${icon('search', 14)}<input class="input" id="set-q" placeholder="Search settings" aria-label="Search settings"></div>
    <div class="settings"><nav class="set-nav" aria-label="Settings sections">${TABS.filter(([k]) => (!isPersonal() || k !== 'members') && (!auth.isLocalOnly() || k !== 'privacy')).map(([k, , t]) => `<button class="${S.settingsTab === k ? 'on' : ''}" data-act="set-tab" data-v="${k}"${S.settingsTab === k ? ' aria-current="true"' : ''}>${t}</button>`).join('')}</nav>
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
  // The search only covers this page, so say so instead of showing a blank page.
  const none = host.querySelector('.set-none') ?? host.appendChild(Object.assign(document.createElement('p'), { className: 'muted set-none' }));
  none.hidden = !q || [...host.querySelectorAll('[data-set-row]')].some((r) => !r.hidden);
  none.textContent = `No settings match “${q}” on this page.`;
}
function settingsBody() {
  const t = S.settingsTab, me = ME();
  if (t === 'profile') return `<div class="set-sec"><h2 class="title">Profile</h2><div class="profile">${av(D.me, 'xl', false)}<div><div class="title">${esc(me.name)}</div>${auth.isLocalOnly() ? '' : `<div class="muted">${esc(me.email)}</div>`}<div class="faint">${esc(me.title || '')}${me.role ? ` · ${esc(me.role)} in ${esc(project()?.name ?? '')}` : ''}</div></div></div></div>
    <form class="set-sec" data-form="profile"><h2 class="title">Account details</h2>
      ${setRow('Profile', 'Display Name', 'Shown to teammates in chat, on cursors and in the member list.', `<input class="input" name="name" value="${esc(me.name)}" maxlength="80" required>`)}
      ${auth.isLocalOnly() ? '' : `<div class="set-row" data-set-row><span class="set-meta"><span class="set-name" id="em-label"><b>Profile:</b> Email Address</span><span class="set-desc">Used to sign in and for account messages.</span></span><span class="set-ctl"><input class="input" value="${esc(me.email)}" readonly aria-readonly="true" aria-labelledby="em-label"><span class="email-status" id="email-status">${emailStatusHtml()}</span></span></div>`}
      ${setRow('Profile', 'Title', 'Your role or job, shown under your name.', `<input class="input" name="title" value="${esc(me.title || '')}" maxlength="80">`)}
      ${setRow('Profile', 'Colour', 'Your colour for cursors and avatars.', `<input type="color" name="color" value="${esc(me.color)}" aria-label="Your colour for cursors and avatars">`)}
      <div class="save-bar"><button class="btn primary lg" type="submit">Save changes</button></div></form>`;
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
    if (t === 'members' && S.project && gen === connectGen) { const members = await get(`/api/projects/${S.project}/members`); if (gen !== connectGen) return; const invites = isAdmin() ? await get(`/api/projects/${S.project}/invites`) : []; if (gen !== connectGen) return; S.members = members; S.invites = invites; }
  } catch (e) { toast(e.message, 'triangle-alert'); }
  if (S.route === 'prefs' && S.settingsTab === t && $('#set-in')) { $('#set-in').innerHTML = settingsBody(); applySettingsFilter(); }
}

// ---------- Layer: popovers, dialogs, toasts, notifications ----------
let lastFocus;
// Toasts sit bottom-right above the status bar. ic is the icon; triangle-alert and circle-alert are errors (red), the rest info (blue).
const TOAST_TONE = { 'triangle-alert': 'err', 'circle-alert': 'err' };
// action: optional { label, run } for a blue button, such as Undo; it stays a little longer.
// opts: { progress: true (endless bar) or 0-100 (set with t.querySelector('.toast-bar').style.width), key: a "Do Not Show Again" id }.
// A long task keeps its toast until the caller removes it. Returns the element (null when hidden by Do Not Disturb).
function toast(msg, ic = 'circle-check', action, opts = {}) {
  const host = $('#toasts'); if (!host) return null;
  if (!shouldShowToast(ic, opts.key)) return null;
  const t = document.createElement('div');
  t.className = `toast ${TOAST_TONE[ic] ?? 'info'}`; t.setAttribute('role', 'status');
  t.innerHTML = `<span class="toast-ic">${icon(ic, 16)}</span><div class="toast-body"><span class="toast-msg">${esc(msg)}</span><span class="toast-acts"></span></div>`;
  const acts = $('.toast-acts', t);
  if (action) {
    const b = Object.assign(document.createElement('button'), { className: 'btn primary', type: 'button', textContent: action.label });
    b.onclick = () => { t.remove(); action.run(); };
    acts.appendChild(b);
  }
  if (opts.key) {
    const q = Object.assign(document.createElement('button'), { className: 'btn ghost', type: 'button', textContent: 'Do Not Show Again' });
    q.onclick = () => { setQuiet(opts.key); t.remove(); };
    acts.appendChild(q);
  }
  const x = Object.assign(document.createElement('button'), { className: 'icon-btn toast-x', type: 'button' });
  x.innerHTML = icon('x', 14); x.setAttribute('aria-label', 'Dismiss notification');
  x.onclick = () => t.remove();
  t.appendChild(x);
  const long = opts.progress != null && opts.progress !== false;
  if (long) {
    const endless = opts.progress === true;
    t.insertAdjacentHTML('beforeend', `<div class="toast-prog"><div class="toast-bar${endless ? ' endless' : ''}"${endless ? '' : ` style="width:${Math.max(0, Math.min(100, +opts.progress || 0))}%"`}></div></div>`);
  }
  host.appendChild(t);
  if (!long) setTimeout(() => t.remove(), action || opts.key ? 8000 : 3600);
  return t;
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
// Modal dialog in VS Code's form (styles in shell/dialogs.css): an icon, the bold title as the message, body as the
// detail, and foot buttons right-aligned, primary first. Esc closes; Enter runs the primary button (see the key handler).
// A dialog with no foot gets an OK button. ic is the codicon: info (default), warning, error.
function dialog(title, body, foot = '', wide = false, ic = 'info') {
  lastFocus = document.activeElement;
  const buttons = foot || '<button class="btn primary" data-act="close">OK</button>';
  $('#layer').innerHTML = `<div class="scrim" data-act="scrim"><div class="dialog ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="dlg-title"><div class="dlg-row">${wide ? '' : `<span class="dlg-ic">${icon(ic, 42)}</span>`}<div class="dlg-main"><h2 class="dlg-title" id="dlg-title">${esc(title)}</h2><div class="dlg-b">${body}</div></div></div><div class="dlg-f">${buttons}</div></div></div>`;
  ($('#layer .dialog input:not([readonly]), #layer .dialog textarea') || $('#layer .dialog .dlg-f .btn.primary') || $('#layer .dialog button'))?.focus();
}
// Confirm dialog: "Delete" / "Cancel" style. The OK button is primary, so Enter runs it.
// confirmDialog as a promise: true for the OK button, false for Cancel, Esc or a click outside (the layer empties).
function askYes(title, text, okLabel) {
  return new Promise((done) => {
    confirmDialog(title, text, okLabel, () => done(true), 'warning');
    const mo = new MutationObserver(() => { if (!$('#layer #dlg-ok')) { mo.disconnect(); done(false); } });
    mo.observe($('#layer'), { childList: true, subtree: true });
  });
}
function confirmDialog(title, text, okLabel, onOk, ic = 'info') {
  dialog(title, `<p>${esc(text)}</p>`, `<button class="btn primary" id="dlg-ok">${esc(okLabel)}</button><button class="btn ghost" data-act="close">Cancel</button>`, false, ic);
  $('#dlg-ok').onclick = () => { closeLayer(); onOk(); };
}
// One-field dialog; onOk(value) may throw to show an inline error.
// selectEnd: the text up to this index is selected, so the user can type over the name and keep the extension.
function promptDialog(title, label, value, okLabel, onOk, selectEnd) {
  dialog(title, `<label class="field"><span>${esc(label)}</span><input class="input mono" id="pd" value="${esc(value)}" aria-label="${esc(label)}"></label><div class="caption" id="pd-err" role="alert" style="color:#F85149"></div>`, `<button class="btn primary" id="pd-ok">${esc(okLabel)}</button><button class="btn ghost" data-act="close">Cancel</button>`);
  if (selectEnd != null) $('#pd').setSelectionRange(0, selectEnd);
  const go = async () => { try { await onOk($('#pd').value.trim()); closeLayer(); } catch (e) { $('#pd-err').textContent = e.message; } };
  $('#pd-ok').onclick = go;
  $('#pd').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
}
function renderNotifs() {
  const n = S.notifs.filter((x) => !x.read).length;
  const el = $('#ncount'); if (el) { el.textContent = n; el.hidden = !n; }
}
// Notification center: a VS Code panel anchored bottom-right. The bell and Notifications: Toggle Notifications open and close it.
// Header: title, then Do Not Disturb, Clear All Notifications and Close, as in VS Code.
function notifsHtml() {
  const dnd = isDnd();
  return `<section class="notif-center" role="region" aria-label="Notifications"><div class="nc-head"><span>Notifications</span>${dnd ? '<span class="nc-dnd">Do Not Disturb is on</span>' : ''}<span class="nc-acts">
    <button class="icon-btn" data-act="notif-dnd" aria-pressed="${dnd}" aria-label="Toggle Do Not Disturb Mode" title="Toggle Do Not Disturb Mode">${icon('bell-off', 14)}</button>
    <button class="icon-btn" data-act="notif-clear" aria-label="Clear All Notifications" title="Clear All Notifications">${icon('clear-all', 14)}</button>
    <button class="icon-btn" data-act="close" aria-label="Close notifications" title="Close">${icon('chevron-down', 14)}</button></span></div>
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

// ---------- Chat in the side bar (src/chat/chat-view.js) ----------
let chatView = null, chatHost = null, chatKey = '';
function renderChat() {
  const host = $('#view-chat'); if (!host || !P) return;
  const mode = chatMode({ localOnly: auth.isLocalOnly(), personal: isPersonal() });
  const alone = Object.values(U).filter((u) => u.role).length < 2; // bootstrap sets a role only for this project's members
  const key = [P.id, mode, canEdit(), alone].join('|');
  if (chatView && chatHost === host && chatKey === key) return;
  chatView?.dispose();
  chatHost = host; chatKey = key;
  chatView = mountChatView(host, P.chat, { mode, users: U, meId: D.me, canEdit: canEdit(), alone });
}
function disposeChatView() { chatView?.dispose(); chatView = null; chatHost = null; chatKey = ''; }
// A new direct message while the Chat view is not open: one entry in the notification centre and one toast. No sound.
function notifyChat(message) {
  const text = `New message from ${userOf(message.userId).name}`;
  S.notifs.unshift({ type: 'chat', icon: 'message-square', text, time: nowTime(), read: false });
  renderNotifs(); toast(text, 'message-square');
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
  disposeScm(); disposeChatView(); historyPanel?.close(); for (const id of ['view-search', 'view-scm']) { const v = $('#' + id); if (v) v.innerHTML = ''; }
  if (!P) return;
  for (const off of P.offs) off();
  P.chat?.dispose();
  rt.send({ t: 'presence.leave', projectId: P.id });
  sceneBind?.destroy(); scenePres?.dispose(); sceneBind = scenePres = null;
  preview?.dispose(); preview = null;
  if (S.pane === 'preview' && S.model !== 'off' && $('#ws')) setModel('off'); // the preview belonged to that project: no blank pane in the next one
  P.proj.release(); P.scene?.release();
  closeAllNotebooks(); rawNotebooks.clear(); sourceSvgs.clear(); debuggerUi.setProject(null);
  P = null; unsavedLang.clear(); extHost.teardown();
}
async function connectProject(id) {
  if (P?.id === id) return;
  disconnectProject();
  const gen = connectGen;
  S.project = id; localStorage.setItem('kiln.project', id);
  S.openTabs = []; S.active = null; S.openDirs = new Set(['src']);
  setReviewCount(0);
  S.members = []; S.invites = []; S.lastInvite = null; // per-project settings; the old project's invite link must not show here
  if (!await loadBootstrap(id)) return; // a newer switch started while this one was loading
  const proj = openDoc('project:' + id);
  P = { id, proj, scene: null, chat: createChatStore({ api: { get, post, patch, del }, rt, meId: D.me }), offs: [], others: new Map() };
  setNotebookHost({ rt, toast, projectId: id, doc: proj.doc, canEdit, canRun: () => !!localStorage.getItem('kiln.folder.' + id) });
  debuggerUi.setProject(id);
  P.offs.push(attachChat(P.chat, { meId: D.me, sideShowingChat: () => S.leftPane === 'chat' && isWork() && !S.sideHidden, onNotice: notifyChat }));
  if (chatMode({ localOnly: auth.isLocalOnly(), personal: isPersonal() }) === 'team') P.chat.loadProject(id).catch((e) => toast(e.message, 'triangle-alert'));
  P.offs.push(observeFiles(proj.doc, moves => {
    if (P?.proj !== proj) return;
    const next = moves.get(S.active);
    if (vsOn) for (const old of moves.keys()) ed.closeModel(old); // its tab would write the old name back
    S.openTabs = S.openTabs.map(path => moves.get(path) ?? path);
    for (const [from, to] of moves) if (isUntitled(from)) ed?.moveModel(from, to); // saved under a name: keep its model
    for (const [from, to] of moves) debuggerUi.moveFile(from, to); // breakpoints go with a renamed file
    if (next) openFile(next);
    const files = filesMap(proj.doc);
    for (const path of [...unsavedLang.keys()]) if (!files.has(path)) unsavedLang.delete(path); // renamed or deleted
    for (const path of [...S.openTabs]) if (!files.has(path) && !P.others.has(path)) closeTab(path);
    renderTree(); renderTabs();
    extHost.notify('files:changed');
  }));
  const onAware = () => syncViewers();
  proj.awareness.on('change', onAware); P.offs.push(() => proj.awareness.off('change', onAware));
  P.offs.push(proj.onStatus((st) => { if (st === 'rejected') toast('Sync stopped. Copy unsaved edits before reloading.', 'triangle-alert'); if (st === 'denied') toast('You no longer have access to this project', 'triangle-alert'); }));
  rt.send({ t: 'presence.join', projectId: id });
  ed?.attachProject(proj.doc, proj.awareness, id);
  ed?.setReadOnly(!canEdit());
  if (M) M.reattach();
  if (await proj.whenSynced === false) return;
  if (gen !== connectGen) return;
  if (localStorage.getItem('kiln.folder.' + id)) loadFolderFiles(id);
  // Unnamed files stay in the project, so they reopen as tabs: their text is never out of sight.
  for (const path of filesMap(proj.doc).keys()) if (isUntitled(path) && !S.openTabs.includes(path)) S.openTabs.push(path);
  renderTree(); renderTabs();
  extHost.load(id);
  openFirstFile();
}
function openFirstFile() {
  if (!P || S.active || !isWork()) return;
  const files = filesMap(P.proj.doc);
  const first = ['main.py', 'README.md', 'index.html'].find((p) => files.has(p)) ?? [...files.keys()][0];
  if (first) openFile(first);
}
// ---------- Router ----------
const isWork = () => ['code', 'search', 'scm', 'debug', 'extensions', 'modeler', 'chat'].includes(S.route);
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
  if (r === 'signin') { disconnectProject(); bg3d?.dispose(); bg3d = null; runPanel?.dispose(); runPanel = null; apiTester = null; historyPanel?.dispose(); historyPanel = null; M?.dispose(); M = mP = assetClient = null; app.innerHTML = signinHtml(); initSigninArt(); loadProviders(); return; }
  if (!$('.shell')) { signinBg3d?.dispose(); signinBg3d = null; app.innerHTML = shellHtml(); ensureBg3d(); initDivider(); initShell(); renderNotifs(); renderOnline(); }
  closeLayer();
  const work = isWork();
  $('#v-work').hidden = !work; $('#v-page').hidden = work;
  // Side bar: work routes and Chat show it; Projects and Settings are full-width "editors".
  applySideVisibility();
  markRail();
  if (work) {
    if (['search', 'scm', 'debug', 'extensions', 'chat'].includes(r)) S.leftPane = r;
    else if (r === 'code') S.leftPane = 'explorer';
    ensureBg3d();
    ensureEditor().then(() => { if (S.active) ed.openInEditor(S.active); }).catch((e) => toast(`The editor could not start: ${e.message}`, 'triangle-alert'));
    ensureRunPanel();
    ensureExtView();
    renderTree(); renderTabs(); renderLeftPane();
  } else M?.pause(true);
  if (r === 'modeler') { S.pane = '3d'; setModel('full'); } else if (S.model === 'full') setModel('off'); // the modeler opens full, and leaving it gives the editor back
  if (r === 'code' && S.model !== 'off' && S.pane === '3d') M?.pause(false);
  if (r === 'prefs') loadSettingsData();
  ({ hub: renderHub, prefs: renderSettings }[r])?.();
}
function markRail() {
  const items = $('#rail-items'); if (items) { const h = railHtml(); if (items.dataset.h !== h) { items.innerHTML = h; items.dataset.h = h; } }
  let k = S.route === 'prefs' ? (S.settingsTab === 'profile' ? 'profile' : 'prefs') : S.route;
  if (isWork()) k = S.route === 'modeler' ? 'modeler' : ['search', 'scm', 'debug', 'extensions', 'chat'].includes(S.leftPane) ? S.leftPane : 'code';
  $$('.rail a').forEach((a) => { const on = a.dataset.r === k && (k !== 'extensions' || (a.dataset.view ?? null) === vsView); a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  paintChatBadge(P?.chat);
}
// Side bar (primary) visibility: hidden by Ctrl+B or by clicking the active activity bar icon; always hidden where there is no side bar.
function applySideVisibility() {
  const show = isWork() && S.route !== 'modeler' && !S.sideHidden; // the 3D modeler takes the whole width
  $('#sidebar').hidden = !show; $('#sash-side').hidden = !show;
  markRail();
}
// The side bar belongs to the project views; the Welcome and Settings pages have none, so say so instead of doing nothing.
function toggleSideBar() {
  if (!isWork()) return toast('The side bar opens in Explorer, Search, Source Control and Chat.', 'info');
  S.sideHidden = !S.sideHidden; applySideVisibility();
}
// Shows one activity view: code | search | scm.
function showView(view) {
  if (!P) return;
  S.sideHidden = false;
  S.leftPane = view === 'code' ? 'explorer' : view;
  if (location.hash.slice(1) === view) route(); else location.hash = view;
}
function initShell() {
  if (!$('#shell')) return;
  mountMenuBar($('#tb-menu'));
  initSideSash($('#sash-side'), $('#shell'), $('#sidebar'));
  initStatusBar();
}
// ---------- Sign in ----------
let signMode = 'in';
function signinHtml() {
  const up = signMode === 'up';
  return `<div class="signin">
    <div class="form">
      <div class="si-brand">${brandMark(56)}<h1>Welcome to Kiln</h1><p>A code editor that works like VS Code. Create a project to work with others and share AI.</p></div>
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
  'sync-status': () => toast(rt.connected() ? 'Live. Edits reach everyone in the project as you type.' : 'Offline. Edits stay here and sync when you reconnect.', rt.connected() ? 'circle-check' : 'triangle-alert'),
  'ai-ext-history': () => runCommand('kiln.history.open'),
  'sign-mode': () => { signMode = signMode === 'in' ? 'up' : 'in'; $('#app').innerHTML = signinHtml(); initSigninArt(); loadProviders(); },
  oauth: (b) => {
    const p = b.dataset.v;
    if (!deskSignIn) { location.href = auth.oauthUrl(p); return; }
    const back = (msg) => { cancelDesktopSignIn(); $('#app').innerHTML = signinHtml(); initSigninArt(); loadProviders(); if (msg) { $('#si-err').style.color = ''; $('#si-err').textContent = msg; } };
    if (!deskSignIn[p].configured) return showSignInSetup(p, deskSignIn[p], { back });
    startDesktopSignIn(p, { say: (m) => { const el = $('#si-err'); if (el) { el.style.color = ''; el.textContent = m; } }, onToken: () => boot() });
  },
  'sign-out': async () => { await auth.signOut().catch(() => {}); signOutLocal(); },
  'command-center': (b) => { if (!runCommand('workbench.action.showCommands')) A['ws-menu'](b); },
  dir: (b) => { const p = b.dataset.path; S.openDirs.has(p) ? S.openDirs.delete(p) : S.openDirs.add(p); renderTree(); },
  collapse: () => { closeLayer(); S.openDirs.clear(); renderTree(); },
  'exp-sec': (b) => { expOpen[b.dataset.v] = !expOpen[b.dataset.v]; renderTree(); },
  'explorer-more': (b) => popover(b, `<div class="menu" role="menu"><button role="menuitem" data-act="new-file">${icon('file-plus', 15)} New File</button><button role="menuitem" data-act="collapse">${icon('copy-minus', 15)} Collapse Folders in Explorer</button></div>`, 'right'),
  'editor-more': (b) => popover(b, `<div class="menu" role="menu">${isSvg(S.active) && sourceSvgs.has(S.active) ? `<button role="menuitem" data-act="svg-picture">${icon('eye', 15)} View Picture</button>` : ''}<button role="menuitem" data-act="close-all">${icon('x', 15)} Close All Editors</button></div>`, 'right'),
  'svg-picture': () => { closeLayer(); if (S.active) { sourceSvgs.delete(S.active); openFile(S.active); } },
  'close-all': () => { closeLayer(); closeAllTabs(); },
  'new-file': () => newTextFile(),
  'file-menu': (b) => popover(b, `<div class="menu" role="menu"><button role="menuitem" data-act="file-history" data-path="${esc(b.dataset.path)}">${icon('history', 15)} File history</button><button role="menuitem" data-act="file-rename" data-path="${esc(b.dataset.path)}">${icon('pencil', 15)} Rename</button><button role="menuitem" data-act="file-delete" data-path="${esc(b.dataset.path)}">${icon('trash-2', 15)} Delete</button></div>`),
  'file-rename': (b) => { const from = b.dataset.path; closeLayer(); promptDialog('Rename file', 'New path', from, 'Rename', (to) => { to = nameToSave(to, ''); if (to === from) return; if (filesMap(P.proj.doc).has(to)) throw new Error('That file already exists'); renameFile(P.proj.doc, from, to); }); },
  'history-open': () => { if (P) ensureHistory().open(S.active); },
  'file-history': (b) => { closeLayer(); if (P) ensureHistory().open(b.dataset.path); },
  'file-delete': (b) => { const p = b.dataset.path; closeLayer(); confirmDialog(`Are you sure you want to delete '${p.split('/').pop()}'?`, 'This action is irreversible!', 'Delete', () => { deleteFile(P.proj.doc, p); toast(`${p} deleted`); }, 'warning'); },
  file: (b) => openFile(b.dataset.path),
  goto: async (b) => { await openFile(b.dataset.path); ed?.reveal(+b.dataset.line, +b.dataset.col || 1); },
  'close-tab': (b) => closeTab(b.dataset.path),
  'run-file': async () => { if (!P) return; await showCode(); ensureRunPanel().run(); },
  'ext-status': (b) => { S.sideHidden = false; S.leftPane = 'extensions'; if (location.hash.slice(1) !== 'extensions') location.hash = 'extensions'; else route(); ensureExtView()?.openPanel(b.dataset.id); },
  'set-language': () => { if (P && isUntitled(S.active)) pickUntitledLanguage(S.active); },
  'preview-open': () => openPreview(),
  'add-menu': (b) => popover(b, `<div class="menu" role="menu">${PRIMS.map(([p, ic]) => `<button data-act="prim" data-v="${p}" role="menuitem">${icon(ic, 15)} ${p[0].toUpperCase() + p.slice(1)}</button>`).join('')}</div>`),
  prim: async (b) => { closeLayer(); if (!canEdit()) return toast('Viewers can’t edit the scene', 'info'); (await ensureModeler()).add(b.dataset.v); },
  tmode: (b) => { $$('#tmode button').forEach((x) => x.classList.toggle('on', x === b)); M?.setMode(b.dataset.v === 'select' ? 'translate' : b.dataset.v); },
  snap: (b) => { const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); b.classList.toggle('on', on); M?.setSnap(on); },
  space: (b) => { b.parentNode.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); M?.setSpace(b.dataset.v); },
  'model-open': () => { location.hash = 'modeler'; },
  'model-close': () => { setModel('off'); if (S.route === 'modeler') location.hash = 'code'; },
  mview: (b) => setModel(b.dataset.v),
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
      const busy = toast('Saving to the asset library...', 'loading', null, { progress: true }); // endless bar for a long upload
      try {
        const { exportSceneGlb } = await import('./scene/assets.js');
        await assetClient.upload(await exportSceneGlb(m), (name || 'Untitled') + '.glb');
        await loadLibrary(); toast(`${name || 'Untitled'} saved to the library`);
      } finally { busy?.remove(); }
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
  copy: async (b) => { if (b.dataset.code == null) return; /* chat's Copy code button (src/chat/messages.js) copies itself; without this the clipboard got "undefined" */ try { await navigator.clipboard.writeText(b.dataset.code); toast('Copied'); } catch { toast('Copy is blocked here, select the text instead', 'info'); } },
  'open-project': async (b) => { closeLayer(); try { await connectProject(b.dataset.id); location.hash = 'code'; route(); } catch (e) { toast(e.message, 'triangle-alert'); } },
  'gh-import': () => openImportDialog({ api: { get, post, put, del }, toast, onCreated: async (id) => { await connectProject(id); location.hash = 'code'; route(); } }),
  'new-project': () => promptDialog('New project', 'Name', '', 'Create', async (name) => {
    const p = await post('/api/projects', { name });
    await connectProject(p.id); location.hash = 'code'; route();
    toast(`${p.name} created with starter files`);
  }),
  'set-tab': (b) => { S.settingsTab = b.dataset.v; renderSettings(); markRail(); loadSettingsData(); },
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
  'notif-dnd': () => { setDnd(!isDnd()); refreshNotifs(); },
  'open-invite': () => promptDialog('Open invite link', 'Invite link', '', 'Join', (url) => {
    const token = /invite=([A-Za-z0-9_-]+)/.exec(url)?.[1];
    if (!token) throw new Error('That isn’t a Kiln invite link');
    location.hash = 'invite=' + token;
  }),
  'ws-menu': (b) => popover(b, `<div class="menu" role="menu">${sortProjects(D.projects).map((p) => `<button role="menuitem" data-act="open-project" data-id="${esc(p.id)}">${icon(p.personal ? 'user' : p.icon || 'code-xml', 15)} ${esc(projectLabel(p))}${p.id === S.project ? `<span style="margin-left:auto">${icon('check', 14)}</span>` : ''}</button>`).join('')}<hr><button role="menuitem" data-act="new-project">${icon('plus', 15)} New Project...</button><button role="menuitem" data-act="go" data-v="hub">${icon('layout-grid', 15)} All projects</button>${auth.isLocalOnly() ? '' : `<button role="menuitem" data-act="sign-out">${icon('log-out', 15)} Sign out</button>`}</div>`),
  go: (b) => { closeLayer(); location.hash = b.dataset.v; },
  toast: (b) => toast(b.dataset.msg, 'info'),
  close: () => closeLayer(),
  // Welcome > Teammates > Message: opens (or starts) the direct message with that person in the Chat view.
  'dm-go': async (b) => {
    if (!P) return;
    const owner = P;
    showView('chat');
    try {
      const ch = await owner.chat.openDm(b.dataset.id);
      if (P !== owner) return;
      renderChat(); chatView?.show?.(ch.id);
    } catch (e) { toast(e.message, 'triangle-alert'); }
  },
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
  location.hash = 'signin';
  if (vsOn) return location.reload(); // VS Code holds this person's access until the page goes
  $('#app').innerHTML = ''; route();
}

// Explorer and editor commands for the shared registry (menus, keys, palette). VS Code ids and default keys.
registerCommands([
  { id: 'workbench.action.files.newFile', title: 'New Text File', category: 'File', keys: 'Ctrl+Alt+N', when: () => !!P, run: newTextFile },
  { id: 'kiln.writeAndRun', title: 'Write and Run Code', category: 'File', when: () => !!P, run: newUntitled },
  { id: 'workbench.action.files.openFile', title: 'Open File...', category: 'File', when: () => !!P, run: () => pickFromPc(false) },
  { id: 'workbench.action.files.openFolder', title: 'Open Folder...', category: 'File', when: () => !!P || !!window.kilnDesktop, run: openFolder },
  { id: 'workbench.action.files.save', title: 'Save', category: 'File', keys: 'Ctrl+S', when: () => !!P, run: saveFile },
  { id: 'workbench.action.files.saveAs', title: 'Save As...', category: 'File', keys: 'Ctrl+Shift+S', when: () => !!P && !!S.active, run: () => saveAs() },
  { id: 'workbench.action.closeActiveEditor', title: 'Close Editor', category: 'View', keys: 'Ctrl+W', when: () => !!S.active, run: () => closeTab(S.active) },
  { id: 'workbench.action.nextEditor', title: 'Open Next Editor', category: 'View', keys: 'Ctrl+PageDown', when: () => S.openTabs.length > 1, run: () => cycleEditor(1) },
  { id: 'workbench.action.previousEditor', title: 'Open Previous Editor', category: 'View', keys: 'Ctrl+PageUp', when: () => S.openTabs.length > 1, run: () => cycleEditor(-1) },
  { id: 'workbench.files.action.collapseExplorerFolders', title: 'Collapse Folders in Explorer', category: 'File', run: () => A.collapse() },
]);

document.addEventListener('click', (e) => {
  const railLink = e.target.closest('.rail a[data-r]');
  // The icon of the view you are in toggles the side bar, as in VS Code.
  if (railLink && isWork() && railLink.classList.contains('on')) { e.preventDefault(); toggleSideBar(); return; }
  if (railLink) S.sideHidden = false;
  if (railLink?.dataset.r === 'extensions' && vsOn) {
    if (railLink.dataset.where === 'aux') { e.preventDefault(); ed.openView(railLink.dataset.view, 'aux'); return; }
    vsView = railLink.dataset.view ?? null;
  }
  if (railLink && isWork()) {
    const r = railLink.dataset.r;
    if (r === 'extensions' && S.leftPane === 'extensions' && vsOn) { e.preventDefault(); applySideVisibility(); renderExt(); return; }
    if (r === 'code' && S.leftPane !== 'explorer') { e.preventDefault(); S.leftPane = 'explorer'; S.route = 'code'; history.replaceState(null, '', '#code'); renderLeftPane(); return; }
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
  // Chat (.ch-cmp) and AI (.composer) composers send on Enter, and a notebook (.nb) runs its cell, so Ctrl+Enter stays theirs; so do the
  // API tester (.ap: Send) and Source Control (.scm-host: Commit), whose own handlers this capture listener would otherwise pre-empt.
  // Off the code view it runs only when no field has focus, so typing elsewhere is not hijacked.
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && P && !e.target.closest?.('.composer, .ch-cmp, .nb, .ap, .scm-host, .quick-input') && (isWork() || !e.target.closest?.('input, textarea, select, [contenteditable]'))) { e.preventDefault(); e.stopPropagation(); A['run-file'](); }
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#layer')?.innerHTML) { closeLayer(); return; }
  // Enter confirms an open dialog when focus is not on a field or button (those already handle Enter themselves).
  const okBtn = $('#layer .dialog .dlg-f .btn.primary');
  if (e.key === 'Enter' && okBtn && !e.target.closest?.('input, textarea, button, select')) { e.preventDefault(); okBtn.click(); return; }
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
});
// drag assets into the viewport
document.addEventListener('dragstart', (e) => { const a = e.target.closest?.('.asset'); if (a) e.dataTransfer.setData('text/kiln-asset', `${a.dataset.kind}:${a.dataset.id}`); });
document.addEventListener('dragover', (e) => { if (e.target.closest?.('#viewport')) e.preventDefault(); });
document.addEventListener('drop', (e) => { const v = e.dataTransfer.getData('text/kiln-asset'); if (v && e.target.closest('#viewport')) { e.preventDefault(); const i = v.indexOf(':'); addAsset(v.slice(0, i), v.slice(i + 1)); } });

// ---------- Realtime pushes ----------
rt.on('presence.update', (m) => { if (m.projectId !== S.project) return; S.online = m.online; for (const u of Object.values(U)) u.online = m.online.includes(u.id); renderOnline(); });
rt.on('notification', (n) => { S.notifs.unshift(n); renderNotifs(); toast(n.text, n.icon || 'bell'); });
rt.on('folder.review', (m) => {
  if (m.projectId !== P?.id) return;
  if (m.added) toast(`${m.added === 1 ? 'A file' : `${m.added} files`} changed outside Kiln. Review in Source Control to accept or reject.`, 'git-compare');
  if (reviewView) reviewView.refresh(); else loadReviewCount(m.projectId);
});
rt.on('folder.status', (m) => { if (m.projectId !== P?.id) return; if (m.files) setFolderFiles(m.files); for (const t of folderStatusToasts(m)) toast(t.text, t.icon); });
rt.on('project.member', async (m) => {
  if (m.projectId !== S.project) return;
  if (m.userId === D.me && !m.role) { if (S.leaving !== m.projectId) toast('You were removed from this project', 'triangle-alert'); return afterProjectGone(); }
  await loadBootstrap(S.project); ed?.setReadOnly(!canEdit()); M?.refreshEditable?.(); refreshHistory(); renderOnline();
  if (S.route === 'prefs') loadSettingsData();
});
rt.onReconnect(() => { if (S.project) rt.send({ t: 'presence.join', projectId: S.project }); });
addEventListener('kiln:signed-out', () => { if (S.route !== 'signin') signOutLocal(); });

// Commands that need this file's internals. Palette commands register in shell/palette.js.
const goTo = (r) => (location.hash === '#' + r ? route() : (location.hash = r));
initPalette({ files: () => (P ? [...filesMap(P.proj.doc).keys()] : []), openFile });
registerPaletteCommands();
registerCommands([
  { id: 'workbench.action.openSettings', title: 'Open Settings', category: 'Preferences', keys: 'Ctrl+,', run: () => { if (S.route !== 'prefs') S.settingsTab = 'profile'; goTo('prefs'); } },
  { id: 'kiln.share', title: 'Share Project...', category: 'Kiln', when: () => !!P && !isPersonal(), run: () => shareDialog() },
  { id: 'kiln.projects', title: 'Show Welcome / Projects', category: 'Kiln', run: () => goTo('hub') },
  { id: 'notifications.toggleList', title: 'Toggle Notifications', category: 'Notifications', run: () => toggleNotifs() },
  { id: 'notifications.toggleDoNotDisturbMode', title: 'Toggle Do Not Disturb Mode', category: 'Notifications', run: () => A['notif-dnd']() },
  { id: 'notifications.clearAll', title: 'Clear All Notifications', category: 'Notifications', run: () => A['notif-clear']() },
  { id: 'kiln.signOut', title: 'Sign Out', category: 'Kiln', when: () => !auth.isLocalOnly(), run: () => A['sign-out']() },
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
  await auth.ensureLocalSession(); // desktop app on This computer: opens as its one local account, no sign-in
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
    await auth.me(); // sets local mode before the shell is built
    await loadBootstrap(null);
    const personal = await ensurePersonal(); // every user has one, so the switcher always lists it
    target = pickStartProject(D.projects, target) ?? personal;
    if (!$('.shell')) { $('#app').innerHTML = shellHtml(); initDivider(); initShell(); }
    if (target) await connectProject(target);
    renderNotifs(); renderOnline();
    // Welcome opens at start while "Show welcome page on startup" is on (the default, as in VS Code); otherwise straight to the editor.
    if (location.hash === '#signin' || !location.hash) location.hash = target && (auth.isLocalOnly() || !showOnStartup()) ? 'code' : 'hub';
    route();
    openFirstFile(); // connectProject skipped it while the start page was still showing
    const kept = P && takeOpen(sessionStorage, P.id); // "Open with Kiln" whose file was still waiting when the page reloaded
    if (kept) openPathQueue = openPathQueue.then(() => (isWork() ? null : showCode())).then(() => openInProject(kept.file, kept.line)).catch((err) => toast(err.message, 'triangle-alert'));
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

// ---------- Shell commands (menu bar, keys and palette run these by id) ----------
function showShortcuts() {
  const rows = listCommands().filter((c) => c.keys).map((c) => `<tr><td>${esc(c.title)}</td><td>${esc(keyLabel(c.keys, IS_MAC))}</td></tr>`).join('');
  dialog('Keyboard Shortcuts', `<table class="kbd-table">${rows}</table>`, '', true);
}
function showAbout() {
  dialog('About Kiln', `<div style="display:flex;gap:12px;align-items:center">${brandMark(40)}<div><div class="title">Kiln</div><div class="muted">A code editor like VS Code, with shared projects.</div></div></div>`);
}
function registerShellCommands() {
  registerCommands([
    { id: 'workbench.action.toggleSidebarVisibility', title: 'Toggle Primary Side Bar Visibility', category: 'View', keys: 'Ctrl+B', when: () => !!P, run: toggleSideBar },
    { id: 'workbench.view.explorer', title: 'Show Explorer', category: 'View', keys: 'Ctrl+Shift+E', when: () => !!P, run: () => showView('code') },
    { id: 'workbench.view.search', title: 'Show Search', category: 'View', keys: 'Ctrl+Shift+F', when: () => !!P, run: () => showView('search') },
    { id: 'workbench.view.scm', title: 'Show Source Control', category: 'View', keys: 'Ctrl+Shift+G', when: () => !!P, run: () => showView('scm') },
    { id: 'kiln.apiTester.open', title: 'Open API Tester', category: 'View', when: () => !!P, run: () => ensureRunPanel().show('api') },
    { id: 'workbench.view.chat', title: 'Chat: Open Chat', category: 'View', keys: 'Ctrl+Alt+I', when: () => !!P, run: () => showView('chat') },
    { id: 'workbench.view.extensions', title: 'Show Extensions', category: 'View', keys: 'Ctrl+Shift+X', when: () => !!P, run: () => { vsView = null; showView('extensions'); } },
    { id: 'kiln.signOut', title: 'Sign Out', category: 'File', when: () => !auth.isLocalOnly(), run: () => A['sign-out']() },
    { id: 'kiln.help.shortcuts', title: 'Keyboard Shortcuts', category: 'Help', run: showShortcuts },
    { id: 'kiln.help.about', title: 'About Kiln', category: 'Help', run: showAbout },
  ]);
  // Fallbacks for the old Ctrl+Shift+A / Ctrl+Shift+P handlers; the owning feature registers its own command and replaces these.
  if (!getCommand('workbench.action.showCommands')) registerCommand({ id: 'workbench.action.showCommands', title: 'Show All Commands', category: 'View', keys: 'Ctrl+Shift+P', when: () => !!P, run: openCommandPalette });
}
initKeybindings();
registerShellCommands();
registerEditCommands(() => ed?.getEditor());
