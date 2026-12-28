// Applies the person's installed VS Code extensions to Kiln: colour themes, snippets, languages, TextMate grammars,
// and web extension code (run in sandbox.js, with the VS Code API from worker-host.js).
// Extensions are per person; a change (install, disable, uninstall) reloads them all. Monaco can't take back a
// language or grammar once set, so turning one of those off asks for a page reload (view.js says so).
import * as monaco from 'monaco-editor';
import onigUrl from 'vscode-oniguruma/release/onig.wasm?url';
import { get, api } from '../api.js';
import { parseJsonc } from '../../server/lib/jsonc.js';
import { toMonacoTheme, cssVars, mergeThemes } from './theme-convert.js';
import { toLanguageConfiguration, parseSnippets, monacoLang } from './contrib.js';
import { createTextmate } from './textmate.js';
import { startSandbox } from './sandbox.js';
import { setExtensionThemes } from '../theme.js';
import { addLanguages } from '../languages/registry.js';
import { refreshLanguages, defineEditorTheme } from '../editor.js';
import { registerCommand, getCommand, listCommands, runCommand } from '../shell/commands.js';
import { quickPick } from '../shell/palette.js';

let deps = null; // from main.js: { files, ui }
let list = []; // installed extensions from the server
let disposers = []; // undo for everything applied in this round
let box = null; // sandbox
const errors = new Map(); // ext id -> last error message, shown in the Extensions view
const subs = new Set();
const changed = () => subs.forEach((f) => f());
export const onExtensionsChanged = (f) => { subs.add(f); return () => subs.delete(f); };
export const installedExtensions = () => list;
export const extensionError = (id) => errors.get(id) ?? null;

// File of an installed extension, as text. ?v= makes the browser cache follow the version.
const fileUrl = (e, path) => `/api/extensions/${encodeURIComponent(e.id)}/file?path=${encodeURIComponent(path)}&v=${encodeURIComponent(e.version)}`;
async function readText(e, path) {
  const r = await api('GET', fileUrl(e, path), undefined, { raw: true });
  return r.text();
}
const readJson = async (e, path) => parseJsonc(await readText(e, path));
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
const join = (dir, rel) => {
  const out = [];
  for (const part of (dir + rel.replace(/^\.\//, '')).split('/')) { if (part === '..') out.pop(); else if (part && part !== '.') out.push(part); }
  return out.join('/');
};
const note = (id, err) => { errors.set(id, String(err?.message || err)); console.warn('[kiln extension]', id, err); };

// Reads the list from the server and applies it. Called once after sign-in and after every change.
export async function startExtensions(d) {
  deps = d;
  let res;
  try { res = await get('/api/extensions'); } catch { list = []; changed(); return; } // a server without extensions (the in-page app)
  list = res.extensions;
  stopAll();
  errors.clear();
  const on = list.filter((e) => e.enabled);
  await applyLanguages(on);
  await applyThemes(on);
  await applySnippets(on);
  await applyGrammars(on);
  await startWeb(on);
  changed();
}

function stopAll() {
  box?.stop(); box = null;
  for (const f of disposers.splice(0)) { try { f(); } catch { /* already gone */ } }
  for (const el of document.querySelectorAll('.ext-sb')) el.remove();
}

// ---------- Languages ----------
async function applyLanguages(on) {
  const rows = [];
  for (const e of on) {
    for (const l of e.summary.languages) {
      const id = monacoLang(l.id);
      if (!monaco.languages.getLanguages().some((x) => x.id === id)) monaco.languages.register({ id, extensions: l.extensions, filenames: l.filenames, aliases: l.aliases });
      if (l.extensions.length || l.filenames.length) rows.push({ id, name: l.aliases[0] || l.id, extensions: l.extensions, filenames: l.filenames });
      if (l.configuration) {
        try { disposers.push(dispose(monaco.languages.setLanguageConfiguration(id, toLanguageConfiguration(await readJson(e, l.configuration))))); } catch (err) { note(e.id, err); }
      }
    }
  }
  disposers.push(addLanguages(rows));
  refreshLanguages();
}
const dispose = (d) => () => d?.dispose?.();

// ---------- Colour themes ----------
let themeCss = [];
async function loadTheme(e, path, depth = 0) {
  const t = await readJson(e, path);
  if (typeof t.tokenColors === 'string') {
    try { const tc = await readJson(e, join(dirOf(path), t.tokenColors)); t.tokenColors = Array.isArray(tc) ? tc : tc.tokenColors ?? tc.settings ?? []; } catch { t.tokenColors = []; } // a .tmTheme (plist) file: no token colours
  }
  const parent = typeof t.include === 'string' && depth < 5 ? await loadTheme(e, join(dirOf(path), t.include), depth + 1) : [];
  return [...parent, t];
}
function clearThemeCss() {
  const st = document.documentElement.style;
  for (const k of themeCss) st.removeProperty(k);
  themeCss = [];
  document.documentElement.style.colorScheme = '';
}
async function applyThemes(on) {
  const themes = [];
  for (const e of on) {
    for (const t of e.summary.themes) {
      themes.push({
        id: `ext:${e.id}/${t.id}`, label: t.label, extId: e.id,
        async apply() {
          const merged = mergeThemes(await loadTheme(e, t.path));
          defineEditorTheme(toMonacoTheme(merged, t.uiTheme));
          clearThemeCss();
          const vars = cssVars(merged.colors, t.uiTheme);
          document.documentElement.style.colorScheme = vars['color-scheme'];
          for (const [k, v] of Object.entries(vars)) if (k.startsWith('--')) { document.documentElement.style.setProperty(k, v); themeCss.push(k); }
        },
      });
    }
  }
  setExtensionThemes(themes, (t) => {
    if (!t) { clearThemeCss(); defineEditorTheme(null); return; }
    t.apply().catch((err) => { note(t.extId, err); clearThemeCss(); defineEditorTheme(null); });
  });
}

// ---------- Snippets ----------
async function applySnippets(on) {
  const byLang = new Map(); // monaco language or '*' -> snippets
  for (const e of on) {
    for (const s of e.summary.snippets) {
      try {
        for (const sn of parseSnippets(await readJson(e, s.path))) {
          for (const lang of sn.languages ?? [s.language ? monacoLang(s.language) : '*']) {
            if (!byLang.has(lang)) byLang.set(lang, []);
            byLang.get(lang).push(sn);
          }
        }
      } catch (err) { note(e.id, err); }
    }
  }
  for (const [lang, items] of byLang) {
    disposers.push(dispose(monaco.languages.registerCompletionItemProvider(lang, {
      provideCompletionItems(model, position) {
        const w = model.getWordUntilPosition(position);
        const range = new monaco.Range(position.lineNumber, w.startColumn, position.lineNumber, w.endColumn);
        return {
          suggestions: items.flatMap((sn) => sn.prefixes.map((prefix) => ({
            label: prefix, kind: monaco.languages.CompletionItemKind.Snippet, detail: sn.description || sn.name,
            documentation: { value: '```\n' + sn.body + '\n```' }, insertText: sn.body,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, range,
          }))),
        };
      },
    })));
  }
}

// ---------- TextMate grammars ----------
let wasm = null;
async function applyGrammars(on) {
  const grammars = [];
  for (const e of on) for (const g of e.summary.grammars) grammars.push({ ...g, read: () => readText(e, g.path), extId: e.id });
  if (!grammars.length) return;
  const tm = createTextmate({ grammars, loadWasm: () => (wasm ??= fetch(onigUrl).then((r) => r.arrayBuffer())) });
  for (const g of grammars.filter((x) => x.language)) {
    const lang = monacoLang(g.language);
    try { disposers.push(dispose(monaco.languages.setTokensProvider(lang, await tm.provider(g.scopeName)))); } catch (err) { note(g.extId, err); }
  }
}

// ---------- Web extensions ----------
// Project files only: the diff views' own models (file:///__scm/..., __history/...) are not documents for extensions.
const pathOfModel = (m) => { const p = m.uri.scheme === 'file' ? decodeURIComponent(m.uri.path.slice(1)) : null; return p && !p.startsWith('__') ? p : null; };
const modelOf = (path) => monaco.editor.getModels().find((m) => pathOfModel(m) === path) ?? null;
const activeEditor = () => monaco.editor.getEditors().find((ed) => ed.getModel() && pathOfModel(ed.getModel()) && ed.hasTextFocus?.()) ?? monaco.editor.getEditors().find((ed) => ed.getModel() && pathOfModel(ed.getModel()));
const toPos = (p) => ({ lineNumber: p.line + 1, column: p.character + 1 });
const toRange = (r) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
const fromPos = (p) => ({ line: p.lineNumber - 1, character: p.column - 1 });
const MAX_DOC = 5 * 1024 * 1024;
const SEVERITY = [8, 4, 2, 1]; // VS Code Error, Warning, Information, Hint -> monaco.MarkerSeverity

// Keys as VS Code writes them in package.json ("ctrl+shift+x", "ctrl+k ctrl+s") -> Kiln's registry form.
export const kilnKeys = (k) => String(k).trim().split(/\s+/).map((part) => part.split('+').map((x) => {
  const l = x.toLowerCase();
  return ({ ctrl: 'Ctrl', cmd: 'Ctrl', meta: 'Ctrl', shift: 'Shift', alt: 'Alt', escape: 'Escape', enter: 'Enter', tab: 'Tab', space: 'Space' })[l] ?? (l.length === 1 ? l.toUpperCase() : l[0].toUpperCase() + l.slice(1));
}).join('+')).join(' ');

async function startWeb(on) {
  const web = on.filter((e) => e.summary.browser);
  if (!web.length) return;
  const loaded = [];
  for (const e of web) {
    try { loaded.push({ e, code: await readText(e, e.summary.browser) }); } catch (err) { note(e.id, err); }
  }
  let seq = 1;
  const waits = new Map();
  const ask = (m, ms = 4000) => new Promise((resolve, reject) => {
    const reqId = seq++;
    const t = setTimeout(() => { waits.delete(reqId); reject(new Error('The extension took too long to answer')); }, ms);
    waits.set(reqId, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (er) => { clearTimeout(t); reject(er); } });
    box?.post({ ...m, reqId });
  });
  const diags = new Map(); // `${name}\n${path}` -> markers
  const status = new Map();
  const extOfCommand = new Map(); // command -> ext id
  const versions = new Map();
  const timers = new Map();

  const sendDoc = (m) => {
    const path = pathOfModel(m); if (!path || m.getValueLength() > MAX_DOC) return;
    clearTimeout(timers.get(path)); timers.delete(path);
    versions.set(path, m.getVersionId());
    box?.post({ t: 'open', path, languageId: m.getLanguageId(), text: m.getValue(), version: m.getVersionId() });
  };
  const flush = (m) => { const p = pathOfModel(m); if (p && versions.get(p) !== m.getVersionId()) sendDoc(m); };
  const watchModel = (m) => {
    if (!pathOfModel(m)) return;
    sendDoc(m);
    const subs = [
      m.onDidChangeContent(() => { const p = pathOfModel(m); clearTimeout(timers.get(p)); timers.set(p, setTimeout(() => sendDoc(m), 150)); }),
      m.onDidChangeLanguage(() => sendDoc(m)),
    ];
    disposers.push(() => subs.forEach((s) => s.dispose()));
    for (const [k, markers] of diags) if (k.endsWith('\n' + pathOfModel(m))) monaco.editor.setModelMarkers(m, 'ext:' + k.split('\n')[0], markers);
  };
  const sendActive = (kind) => {
    const ed = activeEditor(), m = ed?.getModel();
    const path = m && pathOfModel(m);
    if (m) flush(m);
    box?.post({ t: 'active', path: path ?? null, kind, selections: path ? (ed.getSelections() ?? []).map((s) => ({ anchor: fromPos(s.getSelectionStart()), active: fromPos(s.getPosition()) })) : [] });
  };
  const watchEditor = (ed) => {
    if (ed.getEditorType?.() !== 'vs.editor.ICodeEditor') return;
    const subs = [ed.onDidChangeModel(() => sendActive()), ed.onDidChangeCursorSelection(() => sendActive(1)), ed.onDidFocusEditorText(() => sendActive())];
    disposers.push(() => subs.forEach((s) => s.dispose()));
  };

  // Text changes from extensions. The open editor's file goes through Monaco, so it reaches the project doc and undo;
  // any other file is changed in the project doc.
  const applyEdits = async (path, edits) => {
    if (!deps.files.canEdit()) throw new Error('You can view this project but not edit it');
    const ed = activeEditor(), m = ed?.getModel();
    if (m && pathOfModel(m) === path) {
      ed.pushUndoStop();
      ed.executeEdits('extension', edits.map((x) => ({ range: toRange(x.range), text: x.newText, forceMoveMarkers: true })));
      ed.pushUndoStop();
      return true;
    }
    const text = deps.files.read(path);
    if (text == null) throw new Error(`No file named ${path}`);
    const tmp = monaco.editor.createModel(text);
    tmp.applyEdits(edits.map((x) => ({ range: toRange(x.range), text: x.newText })));
    deps.files.write(path, tmp.getValue());
    tmp.dispose();
    return true;
  };

  const calls = {
    showMessage: (level, msg, items) => deps.ui.message(level, msg, items),
    showInputBox: (o) => deps.ui.input(o),
    showQuickPick: (items, o) => new Promise((resolve) => {
      let done = false;
      quickPick({ placeholder: o.placeHolder || o.title || '', items: items.map((it, i) => ({ label: it.label, desc: it.description || it.detail || '', run: () => { done = true; resolve(o.canPickMany ? [i] : i); } })) });
      // Closing the list without a choice: the layer empties.
      const iv = setInterval(() => { if (!document.querySelector('#qi-input')) { clearInterval(iv); if (!done) resolve(o.canPickMany ? undefined : -1); } }, 300);
    }),
    applyEdits,
    insertSnippet: (path, range, snippet) => {
      const ed = activeEditor();
      if (!ed || pathOfModel(ed.getModel()) !== path) throw new Error('The file is not open');
      if (!deps.files.canEdit()) throw new Error('You can view this project but not edit it');
      ed.setSelection(toRange(range));
      ed.getContribution('snippetController2')?.insert(snippet);
      return true;
    },
    setSelections: (path, sels) => { const ed = activeEditor(); if (ed && pathOfModel(ed.getModel()) === path) ed.setSelections(sels.map((s) => ({ selectionStartLineNumber: s.anchor.line + 1, selectionStartColumn: s.anchor.character + 1, positionLineNumber: s.active.line + 1, positionColumn: s.active.character + 1 }))); return true; },
    reveal: (path, range) => { const ed = activeEditor(); if (ed && pathOfModel(ed.getModel()) === path) ed.revealRangeInCenterIfOutsideViewport(toRange(range)); return true; },
    executeCommand: async (id, ...args) => {
      if (id === 'setContext') return undefined;
      if (id === 'vscode.open') { deps.files.open(String(args[0]?.path ?? args[0] ?? '').replace(/^\/+/, '')); return undefined; }
      if (getCommand(id)) { runCommand(id, ...args); return undefined; }
      const action = activeEditor()?.getAction(id);
      if (action) { await action.run(); return undefined; }
      throw new Error(`Kiln has no command ${id}`);
    },
    getCommands: () => [...listCommands().map((c) => c.id), ...(activeEditor()?.getSupportedActions().map((a) => a.id) ?? [])],
    getLanguages: () => monaco.languages.getLanguages().map((l) => l.id),
    readFile: (path) => {
      const m = modelOf(path), text = m ? m.getValue() : deps.files.read(path);
      if (text == null) throw new Error(`No file named ${path}`);
      return { text, languageId: m?.getLanguageId() ?? 'plaintext' };
    },
    writeFile: (path, text) => {
      if (!deps.files.canEdit()) throw new Error('You can view this project but not edit it');
      if (deps.files.read(path) == null) deps.files.create(path, text); else deps.files.write(path, text);
      return true;
    },
    createFile: (path, overwrite) => calls.writeFile(path, overwrite || deps.files.read(path) == null ? '' : deps.files.read(path)),
    deleteFile: (path) => { if (!deps.files.canEdit()) throw new Error('You can view this project but not edit it'); deps.files.remove(path); return true; },
    stat: (path) => {
      const files = deps.files.list();
      if (files.includes(path)) return { type: 1, size: deps.files.read(path)?.length ?? 0, ctime: 0, mtime: 0 };
      if (!path || files.some((f) => f.startsWith(path + '/'))) return { type: 2, size: 0, ctime: 0, mtime: 0 };
      throw new Error(`No file named ${path}`);
    },
    readDirectory: (path) => {
      const pre = path ? path + '/' : '', seen = new Map();
      for (const f of deps.files.list()) if (f.startsWith(pre)) { const rest = f.slice(pre.length), i = rest.indexOf('/'); seen.set(i < 0 ? rest : rest.slice(0, i), i < 0 ? 1 : 2); }
      return [...seen];
    },
    findFiles: (include, exclude, max) => {
      const inc = new RegExp(include), exc = exclude ? new RegExp(exclude) : null;
      return deps.files.list().filter((f) => inc.test(f) && !exc?.test(f)).slice(0, max);
    },
    openFile: (path) => { deps.files.open(path); return true; },
    clipboardRead: () => navigator.clipboard.readText(),
    clipboardWrite: (s) => navigator.clipboard.writeText(s),
    openExternal: async (url) => {
      if (!/^https?:\/\//i.test(url)) throw new Error('Only web links can be opened');
      if (await deps.ui.confirm('Open this website?', url, 'Open')) window.open(url, '_blank', 'noopener,noreferrer');
      return true;
    },
    saveSetting: (key, value) => { const s = readStore('kiln.ext.settings'); s[key] = value; writeStore('kiln.ext.settings', s); return true; },
    saveState: (id, which, value) => { const s = readStore('kiln.ext.state.' + id); s[which] = value; writeStore('kiln.ext.state.' + id, s); return true; },
  };

  const providerOf = new Map();
  const onMessage = async (m) => {
    if (m.t === 'reply') { const w = waits.get(m.reqId); if (w) { waits.delete(m.reqId); if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result); } return; }
    if (m.t === 'call') {
      const fn = calls[m.method];
      try {
        if (!fn) throw new Error(`${m.method} is not available`);
        box?.post({ t: 'reply', reqId: m.reqId, result: await fn(...(m.args ?? [])) });
      } catch (err) { box?.post({ t: 'reply', reqId: m.reqId, error: String(err?.message || err) }); }
      return;
    }
    if (m.t === 'log') {
      (m.level === 'error' ? console.error : m.level === 'warn' ? console.warn : console.log)(`[${m.ext || 'extensions'}]`, m.msg);
      if (m.level === 'error' && m.ext) { errors.set(m.ext, m.msg.split('\n')[0]); changed(); }
      return;
    }
    if (m.t === 'command') { addCommand(m.id, m.ext); return; }
    if (m.t === 'uncommand') return;
    if (m.t === 'provider') { providerOf.set(m.handle, registerProvider(m)); return; }
    if (m.t === 'unprovider') { providerOf.get(m.handle)?.dispose(); providerOf.delete(m.handle); return; }
    if (m.t === 'status') { status.set(m.id, { ...status.get(m.id), ...m.item }); paintStatus(m.id); return; }
    if (m.t === 'diagnostics') {
      const markers = m.items.map((d) => ({ startLineNumber: d.range.start.line + 1, startColumn: d.range.start.character + 1, endLineNumber: d.range.end.line + 1, endColumn: d.range.end.character + 1, message: d.message, severity: SEVERITY[d.severity] ?? 8, source: d.source, code: d.code }));
      diags.set(`${m.name}\n${m.path}`, markers);
      const model = modelOf(m.path);
      if (model) monaco.editor.setModelMarkers(model, 'ext:' + m.name, markers);
      return;
    }
    if (m.t === 'langConfig') { disposers.push(dispose(monaco.languages.setLanguageConfiguration(monacoLang(m.lang), toLanguageConfiguration(m.conf)))); return; }
    if (m.t === 'ready') { sendActive(); return; }
  };

  // Commands listed in package.json show in the Command Palette with their title (and keys, if free).
  const titles = new Map();
  for (const { e } of loaded) {
    for (const c of e.summary.commands) titles.set(c.command, { ...c, ext: e.id });
    for (const k of e.summary.keybindings) if (!titles.get(k.command)?.keys) titles.set(k.command, { ...titles.get(k.command), keys: kilnKeys(k.key) });
  }
  const runExt = (id, ...args) => ask({ t: 'run', id, ext: extOfCommand.get(id) ?? titles.get(id)?.ext, args: JSON.parse(JSON.stringify(args ?? [])) }, 60000).catch((err) => deps.ui.message('error', err.message, []));
  function addCommand(id, ext) {
    if (extOfCommand.has(id)) return;
    extOfCommand.set(id, ext);
    if (getCommand(id)) return; // a Kiln command of the same name stays
    const c = titles.get(id);
    const taken = c?.keys && listCommands().some((x) => x.keys === c.keys);
    disposers.push(registerCommand({ id, title: c?.title ?? id, category: c?.category ?? '', keys: taken ? '' : c?.keys ?? '', hidden: !c?.title, run: (...args) => runExt(id, ...args) }));
  }
  for (const [id, c] of titles) if (c.title) addCommand(id, c.ext);

  function paintStatus(id) {
    const s = status.get(id);
    document.querySelector(`.ext-sb[data-id="${CSS.escape(id)}"]`)?.remove();
    if (!s?.visible || !s.text) return;
    const host = document.getElementById(s.alignment === 2 ? 'sb-right' : 'sb-left'); if (!host) return;
    const b = document.createElement(s.command ? 'button' : 'span');
    b.className = 'sb-item ext-sb'; b.dataset.id = id; b.title = s.tooltip || '';
    // "$(name)" is a codicon, as in VS Code.
    b.innerHTML = String(s.text).split(/(\$\([a-z0-9-~]+\))/i).map((part) => {
      const ic = /^\$\(([a-z0-9-]+)(?:~spin)?\)$/i.exec(part);
      return ic ? `<span class="codicon codicon-${ic[1].toLowerCase()}" aria-hidden="true"></span>` : part.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    }).join('');
    if (s.command) b.onclick = () => (getCommand(s.command) ? runCommand(s.command, ...(s.args ?? [])) : runExt(s.command, ...(s.args ?? [])));
    if (s.alignment === 2) host.prepend(b); else host.append(b);
  }

  function registerProvider(p) {
    const langs = p.languages.map((l) => (l === '*' ? '*' : monacoLang(l)));
    const req = (model, args, ms) => { if (!pathOfModel(model)) return Promise.resolve(null); flush(model); return ask({ t: 'provide', handle: p.handle, args: { path: pathOfModel(model), ...args } }, ms).catch(() => null); };
    const regs = [];
    for (const lang of langs) {
      if (p.kind === 'completion') {
        regs.push(monaco.languages.registerCompletionItemProvider(lang, {
          triggerCharacters: p.triggers,
          async provideCompletionItems(model, position, context) {
            const res = await req(model, { position: fromPos(position), triggerCharacter: context.triggerCharacter }, 3000);
            if (!res) return { suggestions: [] };
            const w = model.getWordUntilPosition(position);
            const def = new monaco.Range(position.lineNumber, w.startColumn, position.lineNumber, w.endColumn);
            return {
              incomplete: res.incomplete,
              suggestions: res.items.map((it) => ({
                label: it.label, kind: monaco.languages.CompletionItemKind[it.kind] ?? monaco.languages.CompletionItemKind.Text,
                detail: it.detail, documentation: it.documentation ? { value: it.documentation } : undefined, sortText: it.sortText, filterText: it.filterText, preselect: it.preselect,
                insertText: it.insert?.snippet ?? it.insert?.text ?? it.label,
                insertTextRules: it.insert?.snippet != null ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
                range: it.range ? toRange(it.range) : def, commitCharacters: it.commitCharacters,
                command: it.command?.id ? { id: it.command.id, title: it.command.title, arguments: it.command.arguments } : undefined,
                additionalTextEdits: it.additionalTextEdits.map((x) => ({ range: toRange(x.range), text: x.newText })),
              })),
            };
          },
        }));
      } else if (p.kind === 'hover') {
        regs.push(monaco.languages.registerHoverProvider(lang, {
          async provideHover(model, position) {
            const h = await req(model, { position: fromPos(position) }, 2000);
            return h?.contents?.length ? { contents: h.contents.map((value) => ({ value })), range: h.range ? toRange(h.range) : undefined } : null;
          },
        }));
      } else if (p.kind === 'format' || p.kind === 'rangeFormat') {
        const toEdits = (edits) => (edits ?? []).map((x) => ({ range: toRange(x.range), text: x.newText }));
        regs.push(p.kind === 'format'
          ? monaco.languages.registerDocumentFormattingEditProvider(lang, { displayName: 'Extension', provideDocumentFormattingEdits: async (model, o) => toEdits(await req(model, { options: o }, 10000)) })
          : monaco.languages.registerDocumentRangeFormattingEditProvider(lang, { displayName: 'Extension', provideDocumentRangeFormattingEdits: async (model, r, o) => toEdits(await req(model, { options: o, range: { start: fromPos({ lineNumber: r.startLineNumber, column: r.startColumn }), end: fromPos({ lineNumber: r.endLineNumber, column: r.endColumn }) } }, 10000)) }));
      } else if (p.kind === 'definition') {
        regs.push(monaco.languages.registerDefinitionProvider(lang, {
          async provideDefinition(model, position) {
            const list = await req(model, { position: fromPos(position) }, 3000);
            return (list ?? []).map((l) => ({ uri: monaco.Uri.parse('file:///' + l.path), range: toRange(l.range) }));
          },
        }));
      }
    }
    return { dispose: () => regs.forEach((r) => r.dispose()) };
  }

  box = startSandbox(onMessage);
  const settings = {};
  for (const { e } of loaded) Object.assign(settings, e.summary.settings);
  Object.assign(settings, readStore('kiln.ext.settings'));
  box.post({ t: 'load', settings, exts: loaded.map(({ e, code }) => ({ id: e.id, code, pkg: { name: e.id.split('.')[1], publisher: e.publisher, version: e.version, displayName: e.name, contributes: { commands: e.summary.commands } }, settings: e.summary.settings, state: readStore('kiln.ext.state.' + e.id) })) });
  monaco.editor.getModels().forEach(watchModel);
  monaco.editor.getEditors().forEach(watchEditor);
  const subsTop = [
    monaco.editor.onDidCreateModel(watchModel),
    monaco.editor.onWillDisposeModel((m) => { const p = pathOfModel(m); if (p) box?.post({ t: 'close', path: p }); }),
    monaco.editor.onDidCreateEditor(watchEditor),
  ];
  disposers.push(() => subsTop.forEach((s) => s.dispose()));
}

function readStore(key) { try { return JSON.parse(localStorage.getItem(key) || '{}') ?? {}; } catch { return {}; } }
function writeStore(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage full or blocked */ } }
