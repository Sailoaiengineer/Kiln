// VS Code's editor, side views and extension system inside Kiln's shell. Same exports as ../editor.js, so main.js drives either one.
// Files are the project's real folder on disk; the server keeps that folder and the project the same (server/modules/exthost/mirror.js).
import './workbench.css';
import '@codingame/monaco-vscode-theme-defaults-default-extension';
import * as monaco from '@codingame/monaco-vscode-editor-api';
import {
  initialize, getService, ICodeEditorService, ICommandService, IEditorGroupsService, IEditorService, IExtensionService, IFileService,
  IPaneCompositePartService, IThemeService, IURLService, IViewDescriptorService, IWorkbenchLayoutService,
} from '@codingame/monaco-vscode-api';
import viewsService, { attachPart, onPartVisibilityChange, isPartVisibile, Parts, ViewContainerLocation } from '@codingame/monaco-vscode-views-service-override';
import { createIndexedDBProviders } from '@codingame/monaco-vscode-files-service-override';
import baseService from '@codingame/monaco-vscode-base-service-override';
import hostService from '@codingame/monaco-vscode-host-service-override';
import filesService from '@codingame/monaco-vscode-files-service-override';
import layoutService from '@codingame/monaco-vscode-layout-service-override';
import environmentService from '@codingame/monaco-vscode-environment-service-override';
import extensionsService from '@codingame/monaco-vscode-extensions-service-override';
import explorerService from '@codingame/monaco-vscode-explorer-service-override';
import quickaccessService from '@codingame/monaco-vscode-quickaccess-service-override';
import extensionGalleryService from '@codingame/monaco-vscode-extension-gallery-service-override';
import remoteAgentService from '@codingame/monaco-vscode-remote-agent-service-override';
import configurationService from '@codingame/monaco-vscode-configuration-service-override';
import keybindingsService from '@codingame/monaco-vscode-keybindings-service-override';
import modelService from '@codingame/monaco-vscode-model-service-override';
import notificationsService from '@codingame/monaco-vscode-notifications-service-override';
import dialogsService from '@codingame/monaco-vscode-dialogs-service-override';
import textmateService from '@codingame/monaco-vscode-textmate-service-override';
import themeService from '@codingame/monaco-vscode-theme-service-override';
import languagesService from '@codingame/monaco-vscode-languages-service-override';
import logService from '@codingame/monaco-vscode-log-service-override';
import storageService from '@codingame/monaco-vscode-storage-service-override';
import lifecycleService from '@codingame/monaco-vscode-lifecycle-service-override';
import workspaceTrustService from '@codingame/monaco-vscode-workspace-trust-service-override';
import workingCopyService from '@codingame/monaco-vscode-working-copy-service-override';
import viewStatusBarService from '@codingame/monaco-vscode-view-status-bar-service-override';
import secretStorageService from '@codingame/monaco-vscode-secret-storage-service-override';
import authenticationService from '@codingame/monaco-vscode-authentication-service-override';
import userDataProfileService from '@codingame/monaco-vscode-user-data-profile-service-override';
import preferencesService from '@codingame/monaco-vscode-preferences-service-override';
import outputService from '@codingame/monaco-vscode-output-service-override';
import terminalService from '@codingame/monaco-vscode-terminal-service-override';
import scmService from '@codingame/monaco-vscode-scm-service-override';
import markersService from '@codingame/monaco-vscode-markers-service-override';
import snippetsService from '@codingame/monaco-vscode-snippets-service-override';
import { CommandsRegistry } from '@codingame/monaco-vscode-api/vscode/vs/platform/commands/common/commands';
import EditorWorker from '@codingame/monaco-vscode-editor-api/esm/vs/editor/editor.worker?worker';
import TextMateWorker from '@codingame/monaco-vscode-textmate-service-override/worker?worker';
import { toMonacoMarkers } from '../run/diagnostics.js';
import { languageForPath } from '../languages/registry.js';
import { watchSideViews } from './side-views.js';
import { isUntitled, wantsUntitledHint } from '../run/unsaved.js';
import { lendLanguages, lendTokenTheme } from './monarch.js';
import monarchLoaders from 'virtual:kiln-monarch';

export { monaco };
export const langOf = (p) => languageForPath(p).id;
const STORE_ID = 'workbench.view.extensions';
let host, hooks, svc, root, cursorSub = null, cursorFn = null, contentSub = null;
const contentFns = [];

const uriOf = (path) => root.with({ path: root.path + '/' + path });
const pathOf = (uri) => (uri?.scheme === root.scheme && uri.path.toLowerCase().startsWith(root.path.toLowerCase() + '/') ? uri.path.slice(root.path.length + 1) : null);

const DEFAULTS = {
  'workbench.colorTheme': 'Default Dark Modern',
  'files.autoSave': 'afterDelay', 'files.autoSaveDelay': 300, // Kiln saves as you type
  'editor.fontSize': 14, 'editor.lineHeight': 19, 'editor.minimap.enabled': false,
  'extensions.ignoreRecommendations': true, 'extensions.autoUpdate': false, // nothing is downloaded unless the person asks
  'telemetry.telemetryLevel': 'off', 'workbench.startupEditor': 'none', 'workbench.tips.enabled': false,
};

export async function start(h, k) {
  host = h; hooks = k;
  self.MonacoEnvironment = { getWorker: (_, label) => (label === 'TextMateWorker' ? new TextMateWorker() : new EditorWorker()) };
  const folder = ('/' + host.folder.replaceAll('\\', '/').replace(/^\//, '')).replace(/^\/[A-Z]:/, (d) => d.toLowerCase());
  root = monaco.Uri.from({ scheme: 'vscode-remote', authority: host.authority, path: folder });
  // Settings and extension choices survive a restart. A broken or full IndexedDB only loses that, not the whole workbench.
  await createIndexedDBProviders().catch((e) => console.warn('[kiln] settings storage unavailable, settings last until Kiln closes', e));
  const el = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'vs-root' }));
  const bridge = window.kilnDesktop.secrets;
  const secretStorageProvider = await Promise.resolve(bridge?.('available')).catch(() => false) ? {
    type: 'persisted', get: (key) => bridge('get', key), set: (key, value) => bridge('set', key, value), delete: (key) => bridge('delete', key), keys: () => bridge('keys'),
  } : undefined;
  await initialize({
    ...baseService(), ...hostService(), ...filesService(), ...layoutService(), ...environmentService(), ...extensionsService(), ...explorerService(),
    ...quickaccessService(), ...extensionGalleryService({ webOnly: false }), ...remoteAgentService({ scanRemoteExtensions: true }),
    ...configurationService(), ...keybindingsService(), ...modelService(), ...notificationsService(), ...dialogsService(), ...textmateService(),
    ...themeService(), ...languagesService(), ...logService(), ...storageService(), ...lifecycleService(), ...workspaceTrustService(),
    ...workingCopyService(), ...viewStatusBarService(), ...secretStorageService(), ...authenticationService(), ...userDataProfileService(),
    ...preferencesService(), ...outputService(), ...terminalService(), ...scmService(), ...markersService(), ...snippetsService(),
    ...viewsService(async () => undefined),
  }, el, {
    remoteAuthority: host.authority, connectionToken: host.token,
    workspaceProvider: { workspace: { folderUri: root }, open: async () => false },
    configurationDefaults: DEFAULTS, secretStorageProvider,
    productConfiguration: {
      nameShort: 'Kiln', nameLong: 'Kiln', commit: host.commit, quality: host.quality, urlProtocol: 'kiln',
      extensionEnabledApiProposals: host.proposals, // the engine's own list, so Codex and others get the same API on both sides
      extensionsGallery: {
        serviceUrl: 'https://open-vsx.org/vscode/gallery', resourceUrlTemplate: 'https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}',
        extensionUrlTemplate: 'https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest', controlUrl: '', nlsBaseUrl: '',
      },
    },
  });
  const [code, commands, groups, editors, extensions, files, panes, views, layout] = await Promise.all([ICodeEditorService, ICommandService,
    IEditorGroupsService, IEditorService, IExtensionService, IFileService, IPaneCompositePartService, IViewDescriptorService, IWorkbenchLayoutService].map((id) => getService(id)));
  svc = { code, commands, groups, editors, extensions, files, panes, views, layout };
  layout.setPartHidden(true, Parts.PANEL_PART); // Kiln has its own terminal; this one opens when an extension asks for it
  layout.setPartHidden(true, Parts.AUXILIARYBAR_PART);
  shell = el;
  new MutationObserver(() => hosts.forEach(style)).observe(el, { attributes: true, attributeFilter: ['class'] });
  const urls = await getService(IURLService);
  window.kilnDesktop.onExtensionLink((url) => urls.open(monaco.Uri.parse(url)));
  editors.onDidEditorsChange(syncTabs);
  editors.onDidActiveEditorChange(() => { syncTabs(); watchCursor(); watchContent(); paintDebug(); untitledHint(); });
  monaco.editor.onDidCreateModel((m) => { const id = wantLang.get(pathOf(m.uri)); if (id) monaco.editor.setModelLanguage(m, id); });
  // A language picked in VS Code's own list (status bar, Change Language Mode) for an Untitled file is the one Kiln runs it as.
  monaco.editor.onDidChangeModelLanguage(({ model }) => {
    const p = pathOf(model.uri), id = model.getLanguageId();
    if (p && isUntitled(p) && wantLang.get(p) !== id) { wantLang.set(p, id); hooks.onModelLanguage?.(p, id); }
    untitledHint();
  });
  // Colours: VS Code's themes lack what monaco's tokenizers ask of a theme, and the engine brings no grammars (monarch.js).
  try { lendTokenTheme((await getService(IThemeService)).getColorTheme()); } catch (e) { console.warn('[kiln] token colours', e); }
  extensions.whenInstalledExtensionsRegistered().then(() => {
    try { lendLanguages(monaco, extensions.extensions, monarchLoaders); } catch (e) { console.warn('[kiln] languages', e); }
  });
  // File > New Text File and Ctrl+N in VS Code's own editor make a project file (Untitled-N) with Kiln's language list, not an untitled: editor
  // that is outside the project and that Kiln's Save cannot reach.
  CommandsRegistry.registerCommand('workbench.action.files.newUntitledFile', () => hooks.onNewFile?.());
  // The rail follows the side views as they change, including a view that only shows once its extension runs (see side-views.js).
  const viewsChanged = watchSideViews(views, [ViewContainerLocation.Sidebar, ViewContainerLocation.AuxiliaryBar], sideViews, (v) => hooks.onViews(v));
  extensions.onDidChangeExtensions(() => { listCommands(); viewsChanged(); });
  extensions.whenInstalledExtensionsRegistered().then(() => { listCommands(); viewsChanged(); });
  panes.onDidPaneCompositeOpen(({ composite, viewContainerLocation }) => { if (viewContainerLocation === ViewContainerLocation.Sidebar) hooks.onViewOpened(composite.getId()); });
}

// VS Code styles its parts through classes on its root (platform, theme). Each place in Kiln's shell that holds a part gets the same ones.
let shell = null;
const hosts = new Set();
const style = (el) => { el.className = `${el.dataset.own ?? (el.dataset.own = el.className)} ${shell.className}`; };
const attached = new Map();
function put(part, el) {
  const old = attached.get(part);
  if (old) { old.sub.dispose(); hosts.delete(old.el); }
  hosts.add(el); style(el);
  attached.set(part, { el, sub: attachPart(part, el) });
}

// Tells main.js which project files are open, so the Explorer and the Run button follow VS Code's own tabs.
function syncTabs() {
  const paths = [];
  for (const g of svc.groups.groups) for (const e of g.editors) { const p = pathOf(e.resource); if (p && !paths.includes(p)) paths.push(p); }
  hooks.onTabs(paths, pathOf(svc.editors.activeEditor?.resource), svc.groups.groups.some((g) => g.count > 0));
}

// ---------- Views: the store and whatever installed extensions add ----------
// Both kinds of address come out encoded exactly once; main.js puts them in CSS with cssUrl() and encodes nothing again.
const iconOf = (ic) => (ic?.id ? { codicon: ic.id } : ic ? { url: ic.scheme === 'vscode-remote' ? remoteUrl(ic) : ic.toString() } : { codicon: 'extensions' });
const remoteUrl = (uri) => `http://${host.authority}/${host.quality}-${host.commit}/vscode-remote-resource?path=${encodeURIComponent(uri.path)}&tkn=${host.token}`;
function sideViews() {
  return [[ViewContainerLocation.Sidebar, 'side'], [ViewContainerLocation.AuxiliaryBar, 'aux']].flatMap(([loc, where]) => svc.views.getViewContainersByLocation(loc)
    .filter((c) => c.extensionId && svc.views.getViewContainerModel(c).activeViewDescriptors.length)
    .map((c) => ({ id: c.id, where, title: typeof c.title === 'string' ? c.title : c.title.value, icon: iconOf(c.icon) })));
}
export function mountSide(el) { put(Parts.SIDEBAR_PART, el); }
export function openView(id = STORE_ID, where = 'side') {
  return svc.panes.openPaneComposite(id, where === 'aux' ? ViewContainerLocation.AuxiliaryBar : ViewContainerLocation.Sidebar, true);
}

// Commands that installed extensions add, for Kiln's command palette.
let extCommands = [];
function listCommands() {
  extCommands = svc.extensions.extensions.filter((e) => !e.isBuiltin).flatMap((e) => {
    const hidden = new Set((e.contributes?.menus?.commandPalette ?? []).filter((m) => m.when === 'false').map((m) => m.command));
    return (e.contributes?.commands ?? []).filter((c) => !hidden.has(c.command)).map((c) => {
      const text = (t) => (typeof t === 'string' ? t : t?.value ?? '');
      return { id: c.command, label: (c.category ? text(c.category) + ': ' : '') + text(c.title) };
    });
  });
}
export const commands = { list: () => extCommands, run: (id) => { svc.commands.executeCommand(id).catch((e) => hooks.onError(e.message)); return true; } };

// ---------- The editor module's API (see ../editor.js) ----------
export function mountEditor(el) {
  let frame = document.getElementById('vs-frame');
  if (!frame) {
    frame = Object.assign(document.createElement('div'), { id: 'vs-frame', innerHTML: '<div id="vs-col"><div id="vs-editor"></div><div id="vs-panel"></div></div><div id="vs-aux"></div>' });
    el.append(frame);
    for (const [part, id] of [[Parts.EDITOR_PART, 'vs-editor'], [Parts.PANEL_PART, 'vs-panel'], [Parts.AUXILIARYBAR_PART, 'vs-aux']]) {
      const box = document.getElementById(id);
      put(part, box);
      if (part === Parts.EDITOR_PART) continue;
      box.hidden = !isPartVisibile(part);
      onPartVisibilityChange(part, (on) => { box.hidden = !on; });
    }
  } else el.append(frame);
  const bar = document.getElementById('sb-ext');
  if (bar) put(Parts.STATUSBAR_PART, bar);
  syncTabs();
}

// The workspace folder is fixed when VS Code starts, so another project needs a fresh page. main.js saved the project id already.
export function attachProject(_doc, _awareness, pid) { if (pid !== host.projectId) location.reload(); }

export async function openInEditor(path) {
  if (pathOf(svc.editors.activeEditor?.resource) === path) return true;
  await svc.layout.whenRestored;
  const uri = uriOf(path);
  for (let i = 0; i < 40 && !await svc.files.exists(uri); i++) await new Promise((r) => setTimeout(r, 100)); // a new file reaches the disk a moment later
  // A list of Kiln's own that is open (New Text File's languages) keeps the keyboard while the file opens.
  const preserveFocus = !!document.activeElement?.closest?.('#layer');
  return !!await svc.editors.openEditor({ resource: uri, options: { pinned: true, preserveFocus } });
}
// Same as ../editor.js: colours an open file as another language (New Text File's language list). The pick usually comes
// before the new file reaches the disk and has a model, so it is kept and applied when the model appears.
const wantLang = new Map();
export function setModelLanguage(path, id) {
  wantLang.set(path, id);
  for (const m of monaco.editor.getModels()) if (pathOf(m.uri) === path) monaco.editor.setModelLanguage(m, id);
}
// Save As on an Untitled file: main.js closes the old tab, so only the kept language pick moves.
export function moveModel(from) { wantLang.delete(from); }
// VS Code reports its own formatter errors.
export function onFormatError() {}
export function closeModel(path) {
  wantLang.delete(path);
  const uri = uriOf(path).toString();
  for (const g of svc.groups.groups) for (const e of [...g.editors]) if (e.resource?.toString() === uri) g.closeEditor(e);
}
// The engine only starts for people who can edit. If that right is taken away while the project is open, start again without it.
let couldEdit = false;
export function setReadOnly(ro) { if (ro && couldEdit) location.reload(); couldEdit ||= !ro; }
export const getEditor = () => svc?.code.getFocusedCodeEditor() ?? svc?.code.getActiveCodeEditor() ?? null;
export function setDiagnostics(diags) {
  for (const m of monaco.editor.getModels()) { const p = pathOf(m.uri); if (p) monaco.editor.setModelMarkers(m, 'kiln-run', toMonacoMarkers(diags, p, monaco.MarkerSeverity)); }
}
export function reveal(line, column = 1) {
  const ed = getEditor(); if (!ed?.getModel()) return;
  ed.setPosition({ lineNumber: line, column }); ed.revealLineInCenter(line); ed.focus();
}
function watchCursor() {
  cursorSub?.dispose();
  const ed = getEditor();
  cursorSub = ed && cursorFn ? ed.onDidChangeCursorPosition((e) => cursorFn(e.position)) : null;
}
export function onCursorChange(fn) { cursorFn = fn; watchCursor(); }
function watchContent() {
  contentSub?.dispose();
  const ed = svc?.code.getActiveCodeEditor();
  contentSub = ed ? ed.onDidChangeModelContent(() => { contentFns.forEach((f) => f()); untitledHint(); }) : null;
}

// ---------- The hint in an empty Untitled file, as VS Code shows in its own untitled files ----------
// Kiln's Untitled-N files are project files, so VS Code's own hint (for untitled: files) does not show. "Select a language"
// opens Kiln's language list (main.js), whose pick is also the language Run uses.
let hint = null; // { ed, widget }
function untitledHint() {
  const ed = svc?.code.getActiveCodeEditor(), model = ed?.getModel(), p = pathOf(model?.uri);
  const want = !!(p && hooks.onPickLanguage && wantsUntitledHint(p, model.getLanguageId(), model.getValueLength()));
  if (hint && (!want || hint.ed !== ed)) { try { hint.ed.removeContentWidget(hint.widget); } catch { /* its editor is gone */ } hint = null; }
  if (!want || hint) return;
  const node = document.createElement('div');
  node.className = 'kiln-untitled-hint';
  node.innerHTML = '<a role="button" tabindex="0">Select a language</a>, or start typing to dismiss.';
  const link = node.firstChild;
  const pick = (e) => { e.preventDefault(); e.stopPropagation(); hooks.onPickLanguage(pathOf(ed.getModel()?.uri) ?? p); };
  link.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); }); // the editor would take the click
  link.addEventListener('click', pick);
  link.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') pick(e); });
  const widget = {
    getId: () => 'kiln.untitledHint', getDomNode: () => node,
    getPosition: () => ({ position: { lineNumber: 1, column: 1 }, preference: [monaco.editor.ContentWidgetPositionPreference.EXACT] }),
  };
  ed.addContentWidget(widget);
  hint = { ed, widget };
}
export function onContentChange(fn) { contentFns.push(fn); watchContent(); }

// ---------- Debugger (src/debug): breakpoints in the gutter and the paused line, as ../editor.js draws them ----------
// hooks: { lines(path) -> number[], toggle(path, line), moved(path, lines), paused() -> { path, line } | null }
let dbg = null;
const dbgEditors = new WeakMap(); // VS Code code editor -> { bp, at } decoration collections
const activeCode = () => svc?.code.getActiveCodeEditor() ?? null;
function dbgFor(ed) {
  let d = dbgEditors.get(ed);
  if (d) return d;
  d = { bp: ed.createDecorationsCollection(), at: ed.createDecorationsCollection() };
  dbgEditors.set(ed, d);
  ed.onMouseDown((e) => {
    const p = pathOf(ed.getModel()?.uri);
    if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && p && dbg && e.target.position) dbg.toggle(p, e.target.position.lineNumber);
  });
  ed.onDidChangeModelContent(() => { // breakpoints move with their lines
    const p = pathOf(ed.getModel()?.uri);
    if (dbg && p && d.bp.length) dbg.moved(p, d.bp.getRanges().map((r) => r.startLineNumber));
  });
  return d;
}
export function setDebugHooks(h) { dbg = h; paintDebug(); }
export function paintDebug() {
  const ed = activeCode(), model = ed?.getModel(), path = pathOf(model?.uri);
  if (!ed || !model || (!dbg && !dbgEditors.has(ed))) return;
  const d = dbgFor(ed);
  if (!dbg || !path) { d.bp.clear(); d.at.clear(); return; }
  const n = model.getLineCount(), stick = monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges;
  d.bp.set(dbg.lines(path).filter((l) => l <= n).map((l) => ({
    range: new monaco.Range(l, 1, l, 1), options: { glyphMarginClassName: 'kiln-bp', glyphMarginHoverMessage: { value: 'Breakpoint' }, stickiness: stick },
  })));
  const at = dbg.paused();
  d.at.set(at && at.path === path && at.line <= n ? [{ range: new monaco.Range(at.line, 1, at.line, 1), options: { isWholeLine: true, className: 'kiln-dbg-line', glyphMarginClassName: 'kiln-dbg-at', stickiness: stick } }] : []);
}
// The caret's line in the open project file (F9), or null.
export function cursorLine() {
  const ed = activeCode();
  return (pathOf(ed?.getModel()?.uri) && ed.getPosition()?.lineNumber) || null;
}
