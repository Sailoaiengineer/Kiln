// Kiln's web extension host. Runs inside a Worker in an opaque-origin sandboxed iframe (see sandbox.js), so extension
// code has no DOM, no cookies, no storage and, through the frame's CSP, no network. It gives web extensions
// (package.json "browser") a part of the VS Code API; the rest throws or does nothing, and says so in the log.
// Plain script, no imports: sandbox.js loads it as text. Tests run it with a fake `self`.
(function (self) {
  'use strict';
  const post = (m) => self.postMessage(m);
  const log = (level, ext, msg) => post({ t: 'log', level, ext, msg: String(msg) });
  let seq = 1;
  const waits = new Map();
  const call = (method, ...args) => new Promise((resolve, reject) => { const reqId = seq++; waits.set(reqId, { resolve, reject }); post({ t: 'call', reqId, method, args }); });

  // ---------- Events and disposables ----------
  class Disposable {
    constructor(fn) { this._fn = fn; }
    static from(...ds) { return new Disposable(() => ds.forEach((d) => d?.dispose?.())); }
    dispose() { const f = this._fn; this._fn = null; f?.(); }
  }
  class EventEmitter {
    constructor() { this._l = new Set(); this.event = (fn, thisArg, list) => { const h = thisArg ? fn.bind(thisArg) : fn; this._l.add(h); const d = new Disposable(() => this._l.delete(h)); if (Array.isArray(list)) list.push(d); return d; }; }
    fire(v) { for (const f of [...this._l]) { try { f(v); } catch (e) { log('error', '', e?.stack || e); } } }
    dispose() { this._l.clear(); }
  }
  const noEvent = new EventEmitter().event;

  // ---------- Positions, ranges, text ----------
  class Position {
    constructor(line, character) { this.line = Math.max(0, line | 0); this.character = Math.max(0, character | 0); }
    isBefore(o) { return this.line < o.line || (this.line === o.line && this.character < o.character); }
    isBeforeOrEqual(o) { return !o.isBefore(this); }
    isAfter(o) { return o.isBefore(this); }
    isAfterOrEqual(o) { return !this.isBefore(o); }
    isEqual(o) { return this.line === o.line && this.character === o.character; }
    compareTo(o) { return this.isBefore(o) ? -1 : this.isEqual(o) ? 0 : 1; }
    translate(a = 0, b = 0) { if (typeof a === 'object') ({ lineDelta: a = 0, characterDelta: b = 0 } = a); return new Position(this.line + a, this.character + b); }
    with(a, b) { if (a && typeof a === 'object') ({ line: a, character: b } = a); return new Position(a ?? this.line, b ?? this.character); }
  }
  const pos = (p) => (p instanceof Position ? p : new Position(p?.line, p?.character));
  class Range {
    constructor(a, b, c, d) {
      const s = typeof a === 'number' ? new Position(a, b) : pos(a), e = typeof a === 'number' ? new Position(c, d) : pos(b);
      [this.start, this.end] = s.isAfter(e) ? [e, s] : [s, e];
    }
    get isEmpty() { return this.start.isEqual(this.end); }
    get isSingleLine() { return this.start.line === this.end.line; }
    contains(x) { return x instanceof Range ? this.contains(x.start) && this.contains(x.end) : !pos(x).isBefore(this.start) && !pos(x).isAfter(this.end); }
    isEqual(o) { return this.start.isEqual(o.start) && this.end.isEqual(o.end); }
    intersection(o) { const s = this.start.isAfter(o.start) ? this.start : o.start, e = this.end.isBefore(o.end) ? this.end : o.end; return s.isAfter(e) ? undefined : new Range(s, e); }
    union(o) { return new Range(this.start.isBefore(o.start) ? this.start : o.start, this.end.isAfter(o.end) ? this.end : o.end); }
    with(s, e) { if (s && !(s instanceof Position) && typeof s === 'object') ({ start: s, end: e } = s); return new Range(s ?? this.start, e ?? this.end); }
  }
  const range = (r) => (r instanceof Range ? r : r instanceof Position ? new Range(r, r) : new Range(pos(r?.start), pos(r?.end)));
  class Selection extends Range {
    constructor(a, b, c, d) {
      const an = typeof a === 'number' ? new Position(a, b) : pos(a), ac = typeof a === 'number' ? new Position(c, d) : pos(b);
      super(an, ac); this.anchor = an; this.active = ac;
    }
    get isReversed() { return this.active.isBefore(this.anchor); }
  }
  class TextEdit {
    constructor(r, newText) { this.range = range(r); this.newText = String(newText ?? ''); }
    static replace(r, t) { return new TextEdit(r, t); }
    static insert(p, t) { return new TextEdit(new Range(p, p), t); }
    static delete(r) { return new TextEdit(r, ''); }
    static setEndOfLine() { return new TextEdit(new Range(0, 0, 0, 0), ''); }
  }
  class SnippetString {
    constructor(v = '') { this.value = String(v); this._n = 1; }
    appendText(s) { this.value += String(s).replace(/[$}\\]/g, '\\$&'); return this; }
    appendTabstop(n = this._n++) { this.value += '$' + n; return this; }
    appendPlaceholder(v, n = this._n++) { this.value += '${' + n + ':' + (typeof v === 'function' ? (v(new SnippetString()).value) : String(v)) + '}'; return this; }
    appendChoice(vals, n = this._n++) { this.value += '${' + n + '|' + vals.join(',') + '|}'; return this; }
    appendVariable(name, def) { this.value += '${' + name + (def ? ':' + (typeof def === 'string' ? def : '') : '') + '}'; return this; }
  }
  class MarkdownString {
    constructor(v = '', supportThemeIcons = false) { this.value = String(v); this.supportThemeIcons = supportThemeIcons; this.isTrusted = false; }
    appendText(s) { this.value += String(s).replace(/[\\`*_{}[\]()#+\-.!]/g, '\\$&'); return this; }
    appendMarkdown(s) { this.value += String(s); return this; }
    appendCodeblock(code, lang = '') { this.value += '\n```' + lang + '\n' + code + '\n```\n'; return this; }
  }
  class Uri {
    constructor(scheme, authority, path, query, fragment) { Object.assign(this, { scheme: scheme || 'file', authority: authority || '', path: path || '/', query: query || '', fragment: fragment || '' }); }
    static parse(s) { const m = /^([a-z][a-z0-9+.-]*):(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(String(s)); return m ? new Uri(m[1], m[2], decodeURIComponent(m[3] || '/'), m[4], m[5]) : new Uri('file', '', String(s)); }
    static file(p) { return new Uri('file', '', String(p).startsWith('/') ? String(p) : '/' + p); }
    static from(c) { return new Uri(c.scheme, c.authority, c.path, c.query, c.fragment); }
    static joinPath(u, ...parts) { return u.with({ path: [u.path.replace(/\/+$/, ''), ...parts.map((x) => String(x).replace(/^\/+|\/+$/g, ''))].join('/') }); }
    get fsPath() { return this.path; }
    with(c) { return new Uri(c.scheme ?? this.scheme, c.authority ?? this.authority, c.path ?? this.path, c.query ?? this.query, c.fragment ?? this.fragment); }
    toString() { return `${this.scheme}://${this.authority}${encodeURI(this.path)}${this.query ? '?' + this.query : ''}${this.fragment ? '#' + this.fragment : ''}`; }
    toJSON() { return { scheme: this.scheme, authority: this.authority, path: this.path, query: this.query, fragment: this.fragment }; }
  }
  const pathOf = (u) => String(typeof u === 'string' ? Uri.parse(u).path : u?.path ?? '').replace(/^\/+/, '');
  const fileUri = (path) => Uri.file('/' + path);

  // Open files, kept in step by the host. Positions are 0-based, as in VS Code.
  const docs = new Map(); // path -> TextDocument
  class TextDocument {
    constructor(path, languageId, text, version) { this._path = path; this.languageId = languageId; this.version = version; this._set(text); this.isDirty = false; this.isUntitled = false; this.isClosed = false; this.eol = 1; }
    _set(text) { this._text = String(text ?? ''); this._lines = this._text.split(/\r\n|\n/); this._starts = []; let o = 0; for (const l of this._text.split('\n')) { this._starts.push(o); o += l.length + 1; } }
    get uri() { return fileUri(this._path); }
    get fileName() { return '/' + this._path; }
    get lineCount() { return this._lines.length; }
    getText(r) { if (!r) return this._text; const v = this.validateRange(r); return this._text.slice(this.offsetAt(v.start), this.offsetAt(v.end)); }
    lineAt(x) {
      const n = typeof x === 'number' ? x : x.line;
      if (n < 0 || n >= this._lines.length) throw new Error('Illegal value for `line`');
      const text = this._lines[n], ws = text.search(/\S/);
      return { lineNumber: n, text, range: new Range(n, 0, n, text.length), rangeIncludingLineBreak: new Range(n, 0, n + 1 < this._lines.length ? n + 1 : n, n + 1 < this._lines.length ? 0 : text.length), firstNonWhitespaceCharacterIndex: ws < 0 ? text.length : ws, isEmptyOrWhitespace: ws < 0 };
    }
    offsetAt(p) { const v = this.validatePosition(p); return this._starts[v.line] + v.character; }
    positionAt(off) { off = Math.max(0, Math.min(this._text.length, off | 0)); let lo = 0, hi = this._starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this._starts[mid] <= off) lo = mid; else hi = mid - 1; } return new Position(lo, off - this._starts[lo]); }
    validatePosition(p) { p = pos(p); const line = Math.min(p.line, this._lines.length - 1); return new Position(line, Math.min(p.character, this._lines[line].length)); }
    validateRange(r) { r = range(r); return new Range(this.validatePosition(r.start), this.validatePosition(r.end)); }
    getWordRangeAtPosition(p, re) {
      p = this.validatePosition(p);
      const text = this._lines[p.line], rx = new RegExp((re ?? /[A-Za-z_$][\w$]*|\d+(\.\d+)?/).source, 'g');
      for (let m; (m = rx.exec(text));) { if (!m[0]) { rx.lastIndex++; continue; } if (m.index <= p.character && p.character <= m.index + m[0].length) return new Range(p.line, m.index, p.line, m.index + m[0].length); }
      return undefined;
    }
    save() { return Promise.resolve(true); }
  }
  const docOf = (u) => docs.get(pathOf(u));

  // ---------- Editor ----------
  let active = null; // { path, selections: Selection[] }
  const onActive = new EventEmitter(), onSelection = new EventEmitter(), onDocChange = new EventEmitter(), onDocOpen = new EventEmitter(), onDocClose = new EventEmitter(), onConfig = new EventEmitter();
  const editorFor = (path) => {
    const doc = docs.get(path); if (!doc) return undefined;
    const sel = () => (active?.path === path && active.selections.length ? active.selections : [new Selection(0, 0, 0, 0)]);
    return {
      document: doc, viewColumn: 1, options: { tabSize: 2, insertSpaces: true },
      get selection() { return sel()[0]; }, set selection(s) { this.selections = [s]; },
      get selections() { return sel(); }, set selections(list) { if (active?.path === path) active.selections = list; call('setSelections', path, list.map(selJson)); },
      get visibleRanges() { return [new Range(0, 0, doc.lineCount, 0)]; },
      edit(cb) { const b = builder(); cb(b); return call('applyEdits', path, b.edits.map(editJson)); },
      insertSnippet(s, where) { const at = where ? range(where instanceof Position ? new Range(where, where) : where) : sel()[0]; return call('insertSnippet', path, rangeJson(at), s.value ?? String(s)); },
      revealRange(r) { call('reveal', path, rangeJson(range(r))); },
      setDecorations() { /* decorations are not shown in Kiln yet */ }, show() {}, hide() {},
    };
  };
  const builder = () => { const edits = []; return { edits, replace: (r, t) => edits.push(new TextEdit(r instanceof Position ? new Range(r, r) : r, t)), insert: (p, t) => edits.push(TextEdit.insert(p, t)), delete: (r) => edits.push(TextEdit.delete(r)), setEndOfLine() {} }; };
  const posJson = (p) => ({ line: p.line, character: p.character });
  const rangeJson = (r) => ({ start: posJson(r.start), end: posJson(r.end) });
  const selJson = (s) => ({ anchor: posJson(s.anchor ?? s.start), active: posJson(s.active ?? s.end) });
  const editJson = (e) => ({ range: rangeJson(range(e.range)), newText: String(e.newText ?? '') });

  // ---------- Registries ----------
  const commands = new Map(); // id -> fn
  const providers = new Map(); // handle -> { kind, provider, ext }
  let handleSeq = 1;
  const settings = {}; // full key -> value (defaults from package.json, then saved values)
  const exts = new Map(); // id -> { pkg, exports, active, context, module }
  const statusItems = new Map();
  const diagnostics = new Map(); // collection name -> Map(path -> Diagnostic[])

  const selectorLangs = (sel) => {
    const out = [];
    for (const s of [].concat(sel ?? [])) {
      if (typeof s === 'string') out.push(s);
      else if (s && typeof s === 'object') out.push(s.language ?? '*');
    }
    return out.length ? out : ['*'];
  };
  const register = (kind, ext, selector, provider, extra = {}) => {
    const handle = handleSeq++;
    providers.set(handle, { kind, provider, ext });
    post({ t: 'provider', handle, kind, languages: selectorLangs(selector), ...extra });
    return new Disposable(() => { providers.delete(handle); post({ t: 'unprovider', handle }); });
  };

  const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 };
  class Diagnostic { constructor(r, message, severity = 0) { this.range = range(r); this.message = String(message); this.severity = severity; } }
  class DiagnosticRelatedInformation { constructor(location, message) { this.location = location; this.message = message; } }
  class Location { constructor(uri, r) { this.uri = uri; this.range = r instanceof Position ? new Range(r, r) : range(r); } }
  const sendDiags = (name, path) => post({ t: 'diagnostics', name, path, items: (diagnostics.get(name)?.get(path) ?? []).map((d) => ({ range: rangeJson(range(d.range)), message: String(d.message), severity: d.severity ?? 0, source: d.source ?? '', code: typeof d.code === 'object' ? String(d.code?.value ?? '') : String(d.code ?? '') })) });

  const enumOf = (names) => Object.fromEntries(names.map((n, i) => [n, i]));
  const CompletionItemKind = enumOf(['Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter', 'User', 'Issue']);
  const KIND_NAME = Object.keys(CompletionItemKind);
  class CompletionItem { constructor(label, kind) { this.label = label; this.kind = kind; } }
  class CompletionList { constructor(items = [], isIncomplete = false) { this.items = items; this.isIncomplete = isIncomplete; } }
  class Hover { constructor(contents, r) { this.contents = [].concat(contents); this.range = r; } }
  class CancellationTokenSource { constructor() { this.token = { isCancellationRequested: false, onCancellationRequested: noEvent }; } cancel() { this.token.isCancellationRequested = true; } dispose() {} }
  const token = new CancellationTokenSource().token;
  class ThemeColor { constructor(id) { this.id = id; } }
  class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } static File = new ThemeIcon('file'); static Folder = new ThemeIcon('folder'); }
  class WorkspaceEdit {
    constructor() { this._m = new Map(); }
    _get(u) { const k = pathOf(u); if (!this._m.has(k)) this._m.set(k, { uri: u, edits: [] }); return this._m.get(k).edits; }
    replace(u, r, t) { this._get(u).push(new TextEdit(r, t)); }
    insert(u, p, t) { this._get(u).push(TextEdit.insert(p, t)); }
    delete(u, r) { this._get(u).push(TextEdit.delete(r)); }
    set(u, edits) { const e = this._get(u); e.length = 0; for (const x of edits ?? []) e.push(Array.isArray(x) ? x[0] : x); }
    has(u) { return this._m.has(pathOf(u)); }
    get(u) { return this._m.get(pathOf(u))?.edits ?? []; }
    entries() { return [...this._m.values()].map((v) => [v.uri, v.edits]); }
    get size() { return this._m.size; }
    createFile(u, o) { this._files = (this._files ?? []).concat({ op: 'create', path: pathOf(u), overwrite: !!o?.overwrite }); }
    deleteFile(u) { this._files = (this._files ?? []).concat({ op: 'delete', path: pathOf(u) }); }
    renameFile() { throw new Error('Kiln extensions cannot rename files yet'); }
  }
  const md = (x) => (x == null ? '' : typeof x === 'string' ? x : typeof x.value === 'string' ? (x.language ? '```' + x.language + '\n' + x.value + '\n```' : x.value) : String(x));

  // ---------- The vscode module, one per extension (for its context and log name) ----------
  function makeApi(extId) {
    const unsupported = (what) => { log('warn', extId, `${what} is not supported in Kiln yet`); return { dispose() {} }; };
    const message = (level) => (msg, ...rest) => {
      const items = rest.filter((x) => typeof x === 'string' || (x && typeof x.title === 'string'));
      const modal = !!rest.find((x) => x && typeof x === 'object' && !('title' in x))?.modal;
      return call('showMessage', level, String(msg), items.map((x) => (typeof x === 'string' ? x : x.title)), modal).then((i) => (i >= 0 ? items[i] : undefined));
    };
    const configFor = (section) => {
      const full = (k) => (section ? section + '.' + k : k);
      const get = (k, def) => {
        if (!k) { const pre = section ? section + '.' : ''; const o = {}; for (const [key, v] of Object.entries(settings)) if (key.startsWith(pre)) o[key.slice(pre.length)] = v; return o; }
        return full(k) in settings ? settings[full(k)] : def;
      };
      return { get, has: (k) => full(k) in settings, inspect: (k) => ({ key: full(k), defaultValue: settings[full(k)] }), update: (k, v) => { settings[full(k)] = v; onConfig.fire({ affectsConfiguration: (s) => full(k).startsWith(s) }); return call('saveSetting', full(k), v); } };
    };
    const vscode = {
      version: '1.96.0',
      Disposable, EventEmitter, Position, Range, Selection, TextEdit, SnippetString, MarkdownString, Uri, Diagnostic, DiagnosticSeverity,
      DiagnosticRelatedInformation, Location, CompletionItem, CompletionItemKind, CompletionList, Hover, CancellationTokenSource, ThemeColor, ThemeIcon, WorkspaceEdit,
      CompletionTriggerKind: { Invoke: 0, TriggerCharacter: 1, TriggerForIncompleteCompletions: 2 },
      StatusBarAlignment: { Left: 1, Right: 2 }, ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
      EndOfLine: { LF: 1, CRLF: 2 }, ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
      TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
      ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 }, OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
      DecorationRangeBehavior: { OpenOpen: 0, ClosedClosed: 1, OpenClosed: 2, ClosedOpen: 3 }, FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
      TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, ExtensionMode: { Production: 1, Development: 2, Test: 3 },
      TreeItem: class { constructor(label, collapsibleState = 0) { this.label = label; this.collapsibleState = collapsibleState; } },
      l10n: { t: (m, ...a) => String(typeof m === 'object' ? m.message : m).replace(/\{(\d+)\}/g, (_, i) => String(a[i] ?? '')), bundle: undefined, uri: undefined },
      commands: {
        registerCommand(id, fn, thisArg) { commands.set(id, thisArg ? fn.bind(thisArg) : fn); post({ t: 'command', id, ext: extId }); return new Disposable(() => { commands.delete(id); post({ t: 'uncommand', id }); }); },
        registerTextEditorCommand(id, fn, thisArg) {
          return vscode.commands.registerCommand(id, async (...args) => {
            const ed = active && editorFor(active.path); if (!ed) return;
            const b = builder(); await fn.call(thisArg, ed, b, ...args);
            if (b.edits.length) await call('applyEdits', active.path, b.edits.map(editJson));
          });
        },
        executeCommand(id, ...args) { return commands.has(id) ? Promise.resolve().then(() => commands.get(id)(...args)) : call('executeCommand', id, ...args.map(plain)); },
        getCommands: () => call('getCommands').then((list) => [...new Set([...commands.keys(), ...list])]),
      },
      window: {
        get activeTextEditor() { return active ? editorFor(active.path) : undefined; },
        get visibleTextEditors() { return active ? [editorFor(active.path)].filter(Boolean) : []; },
        onDidChangeActiveTextEditor: onActive.event, onDidChangeTextEditorSelection: onSelection.event, onDidChangeVisibleTextEditors: noEvent,
        onDidChangeTextEditorVisibleRanges: noEvent, onDidChangeWindowState: noEvent, onDidChangeActiveColorTheme: noEvent, onDidChangeTextEditorOptions: noEvent,
        state: { focused: true, active: true }, activeColorTheme: { kind: 2 },
        showInformationMessage: message('info'), showWarningMessage: message('warning'), showErrorMessage: message('error'),
        showInputBox: (o = {}) => call('showInputBox', { prompt: o.prompt ?? '', value: o.value ?? '', placeHolder: o.placeHolder ?? '', password: !!o.password, title: o.title ?? '' }).then(async (v) => {
          if (v != null && o.validateInput) { const err = await o.validateInput(v); if (err) { await call('showMessage', 'error', typeof err === 'string' ? err : err.message, [], false); return undefined; } }
          return v ?? undefined;
        }),
        showQuickPick: async (items, o = {}) => {
          const list = await items;
          const labels = list.map((x) => (typeof x === 'string' ? { label: x } : { label: String(x.label ?? ''), description: String(x.description ?? ''), detail: String(x.detail ?? '') }));
          const picked = await call('showQuickPick', labels, { placeHolder: o.placeHolder ?? '', title: o.title ?? '', canPickMany: !!o.canPickMany });
          if (o.canPickMany) return Array.isArray(picked) ? picked.map((i) => list[i]) : undefined;
          return picked >= 0 ? list[picked] : undefined;
        },
        createStatusBarItem(a, b, c) {
          const [id, alignment, priority] = typeof a === 'string' ? [a, b, c] : [`${extId}.${handleSeq++}`, a, b];
          const item = { id, alignment: alignment ?? 1, priority: priority ?? 0, text: '', tooltip: '', command: undefined, name: '', visible: false, color: undefined, backgroundColor: undefined };
          const sync = () => post({ t: 'status', id, item: { text: item.text, tooltip: typeof item.tooltip === 'string' ? item.tooltip : md(item.tooltip), command: typeof item.command === 'string' ? item.command : item.command?.command, args: plain(item.command?.arguments ?? []), alignment: item.alignment, priority: item.priority, visible: item.visible } });
          const proxy = new Proxy(item, { set(o, k, v) { o[k] = v; if (o.visible) sync(); return true; } });
          Object.assign(item, { show() { item.visible = true; sync(); }, hide() { item.visible = false; sync(); }, dispose() { item.visible = false; sync(); statusItems.delete(id); } });
          statusItems.set(id, item);
          return proxy;
        },
        setStatusBarMessage(text, t) { const id = `${extId}.msg`; post({ t: 'status', id, item: { text: String(text), visible: true, alignment: 1, priority: -1 } }); const hide = () => post({ t: 'status', id, item: { visible: false } }); if (typeof t === 'number') setTimeout(hide, t); else if (t?.then) t.then(hide, hide); return new Disposable(hide); },
        createOutputChannel(name) {
          let buf = '';
          const out = (s) => { buf += s; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) log('info', extId, `[${name}] ${l}`); };
          return { name, append: out, appendLine: (s) => out(String(s) + '\n'), replace: (s) => out(String(s)), clear() {}, show() {}, hide() {}, dispose() {}, trace: (s) => out(s + '\n'), debug: (s) => out(s + '\n'), info: (s) => out(s + '\n'), warn: (s) => out(s + '\n'), error: (s) => out(s + '\n'), logLevel: 2, onDidChangeLogLevel: noEvent };
        },
        withProgress: (o, task) => Promise.resolve(task({ report() {} }, token)),
        createTextEditorDecorationType: () => ({ key: 'deco' + handleSeq++, dispose() {} }),
        showTextDocument: (d) => { const p = d?.uri ? pathOf(d.uri) : pathOf(d); return call('openFile', p).then(() => editorFor(p)); },
        registerTreeDataProvider: () => unsupported('Tree views'),
        createTreeView: () => Object.assign(unsupported('Tree views'), { onDidChangeSelection: noEvent, onDidChangeVisibility: noEvent, reveal: async () => {} }),
        registerWebviewViewProvider: () => unsupported('Webview views'),
        createWebviewPanel: () => Object.assign(unsupported('Webview panels'), { webview: { html: '', options: {}, onDidReceiveMessage: noEvent, postMessage: async () => false, asWebviewUri: (u) => u, cspSource: '' }, onDidDispose: noEvent, onDidChangeViewState: noEvent, reveal() {}, visible: false }),
        registerUriHandler: () => unsupported('URI handlers'), registerCustomEditorProvider: () => unsupported('Custom editors'),
        createTerminal: () => Object.assign(unsupported('Terminals'), { sendText() {}, show() {} }), terminals: [], onDidOpenTerminal: noEvent, onDidCloseTerminal: noEvent,
        tabGroups: { all: [], activeTabGroup: { tabs: [] }, onDidChangeTabs: noEvent, onDidChangeTabGroups: noEvent },
      },
      workspace: {
        get workspaceFolders() { return [{ uri: Uri.file('/'), name: 'Kiln', index: 0 }]; },
        name: 'Kiln', rootPath: '/', workspaceFile: undefined, isTrusted: true,
        get textDocuments() { return [...docs.values()]; },
        getConfiguration: configFor, onDidChangeConfiguration: onConfig.event,
        onDidChangeTextDocument: onDocChange.event, onDidOpenTextDocument: onDocOpen.event, onDidCloseTextDocument: onDocClose.event,
        onDidSaveTextDocument: noEvent, onWillSaveTextDocument: noEvent, onDidChangeWorkspaceFolders: noEvent, onDidGrantWorkspaceTrust: noEvent,
        onDidCreateFiles: noEvent, onDidDeleteFiles: noEvent, onDidRenameFiles: noEvent,
        getWorkspaceFolder: () => ({ uri: Uri.file('/'), name: 'Kiln', index: 0 }), asRelativePath: (u) => pathOf(u),
        async openTextDocument(x) {
          if (x && typeof x === 'object' && !(x instanceof Uri) && ('content' in x || 'language' in x)) return new TextDocument('Untitled-' + handleSeq++, x.language ?? 'plaintext', x.content ?? '', 1);
          const p = pathOf(x); if (docs.has(p)) return docs.get(p);
          const f = await call('readFile', p); return new TextDocument(p, f.languageId, f.text, 1);
        },
        async applyEdit(we) {
          for (const [u, edits] of we.entries()) await call('applyEdits', pathOf(u), edits.map(editJson));
          for (const f of we._files ?? []) await call(f.op === 'create' ? 'createFile' : 'deleteFile', f.path, f.overwrite);
          return true;
        },
        findFiles: (inc, exc, max) => call('findFiles', globSrc(inc), exc ? globSrc(exc) : null, max ?? 10000).then((ps) => ps.map(fileUri)),
        fs: {
          readFile: (u) => call('readFile', pathOf(u)).then((f) => new TextEncoder().encode(f.text)),
          writeFile: (u, bytes) => call('writeFile', pathOf(u), new TextDecoder().decode(bytes)),
          stat: (u) => call('stat', pathOf(u)), readDirectory: (u) => call('readDirectory', pathOf(u)),
          delete: (u) => call('deleteFile', pathOf(u)), createDirectory: async () => {}, isWritableFileSystem: () => true,
        },
        registerTextDocumentContentProvider: () => unsupported('Virtual documents'), registerFileSystemProvider: () => unsupported('File system providers'),
        createFileSystemWatcher: () => ({ onDidChange: noEvent, onDidCreate: noEvent, onDidDelete: noEvent, dispose() {} }),
      },
      languages: {
        registerCompletionItemProvider: (sel, p, ...triggers) => register('completion', extId, sel, p, { triggers: triggers.flat().map(String) }),
        registerHoverProvider: (sel, p) => register('hover', extId, sel, p),
        registerDocumentFormattingEditProvider: (sel, p) => register('format', extId, sel, p),
        registerDocumentRangeFormattingEditProvider: (sel, p) => register('rangeFormat', extId, sel, p),
        registerDefinitionProvider: (sel, p) => register('definition', extId, sel, p),
        registerSignatureHelpProvider: () => unsupported('Signature help'), registerCodeActionsProvider: () => unsupported('Code actions'),
        registerCodeLensProvider: () => unsupported('Code lenses'), registerDocumentSymbolProvider: () => unsupported('Document symbols'),
        registerFoldingRangeProvider: () => unsupported('Folding providers'), registerColorProvider: () => unsupported('Colour pickers'),
        registerInlayHintsProvider: () => unsupported('Inlay hints'), registerDocumentSemanticTokensProvider: () => unsupported('Semantic colours'),
        registerReferenceProvider: () => unsupported('Find references'), registerRenameProvider: () => unsupported('Rename'),
        registerDocumentHighlightProvider: () => unsupported('Highlights'), registerDocumentLinkProvider: () => unsupported('Document links'),
        registerOnTypeFormattingEditProvider: () => unsupported('Format on type'), registerInlineCompletionItemProvider: () => unsupported('Inline completions'),
        setLanguageConfiguration: (lang, conf) => { post({ t: 'langConfig', lang, conf: rxPlain(conf) }); return new Disposable(() => {}); },
        getLanguages: () => call('getLanguages'),
        match: (sel, doc) => (selectorLangs(sel).some((l) => l === '*' || l === doc.languageId) ? 10 : 0),
        onDidChangeDiagnostics: noEvent,
        getDiagnostics: () => [],
        createDiagnosticCollection(name = `${extId}.${handleSeq++}`) {
          const m = new Map(); diagnostics.set(name, m);
          const c = {
            name,
            set(u, list) {
              if (Array.isArray(u)) { for (const [uu, l] of u) c.set(uu, l); return; }
              const p = pathOf(u); if (list && list.length) m.set(p, list); else m.delete(p); sendDiags(name, p);
            },
            delete(u) { const p = pathOf(u); m.delete(p); sendDiags(name, p); },
            clear() { for (const p of [...m.keys()]) { m.delete(p); sendDiags(name, p); } },
            get: (u) => m.get(pathOf(u)), has: (u) => m.has(pathOf(u)),
            forEach(fn) { for (const [p, l] of m) fn(fileUri(p), l, c); },
            dispose() { c.clear(); diagnostics.delete(name); },
          };
          return c;
        },
      },
      env: {
        appName: 'Kiln', appRoot: '', appHost: 'web', language: 'en', machineId: 'kiln', sessionId: 'kiln-' + Date.now(), uriScheme: 'kiln', uiKind: 2, remoteName: undefined, shell: '', isTelemetryEnabled: false, onDidChangeTelemetryEnabled: noEvent,
        clipboard: { readText: () => call('clipboardRead'), writeText: (s) => call('clipboardWrite', String(s)) },
        openExternal: (u) => call('openExternal', String(u)), asExternalUri: async (u) => u,
      },
      UIKind: { Desktop: 1, Web: 2 },
      extensions: {
        getExtension: (id) => { const e = exts.get(String(id).toLowerCase()); return e && { id: e.id, packageJSON: e.pkg, isActive: e.active, exports: e.exports, extensionUri: e.uri, extensionPath: e.uri.path, activate: () => activate(e.id).then(() => e.exports) }; },
        get all() { return [...exts.keys()].map((id) => vscode.extensions.getExtension(id)); }, onDidChange: noEvent,
      },
      authentication: { getSession: async () => undefined, onDidChangeSessions: noEvent },
      debug: { registerDebugConfigurationProvider: () => unsupported('Debugging'), onDidStartDebugSession: noEvent, onDidTerminateDebugSession: noEvent, activeDebugSession: undefined },
      tasks: { registerTaskProvider: () => unsupported('Tasks') },
      scm: { createSourceControl: () => unsupported('Source control providers') },
      comments: { createCommentController: () => unsupported('Comments') },
      notebooks: { createNotebookController: () => unsupported('Notebooks') },
      tests: { createTestController: () => unsupported('Testing') },
      chat: { createChatParticipant: () => unsupported('Chat participants') },
      lm: { selectChatModels: async () => [] },
    };
    return vscode;
  }

  // Simple glob (**, *, ?, {a,b}) -> regex source, sent to the host.
  function globSrc(g) {
    const s = typeof g === 'string' ? g : String(g?.pattern ?? '**');
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '*' && s[i + 1] === '*') { out += '.*'; i++; if (s[i + 1] === '/') i++; }
      else if (c === '*') out += '[^/]*';
      else if (c === '?') out += '[^/]';
      else if (c === '{') { const j = s.indexOf('}', i); out += '(' + s.slice(i + 1, j).split(',').map((x) => x.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|') + ')'; i = j; }
      else out += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
    }
    return '^' + out + '$';
  }
  // Language settings hold RegExps, which postMessage would copy but JSON would not: send them as { pattern, flags }.
  function rxPlain(v) {
    if (v instanceof RegExp) return { pattern: v.source, flags: v.flags };
    if (Array.isArray(v)) return v.map(rxPlain);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x !== 'function').map(([k, x]) => [k, rxPlain(x)]));
    return v;
  }
  // Values sent across postMessage: drop functions and class identity.
  function plain(v) { try { return JSON.parse(JSON.stringify(v ?? null)); } catch { return null; } }

  // ---------- Loading and activation ----------
  async function load(e) {
    const vscode = makeApi(e.id);
    const module = { exports: {} };
    const req = (name) => {
      if (name === 'vscode') return vscode;
      throw new Error(`${e.id} needs "${name}", which is not available to web extensions in Kiln`);
    };
    const proc = { env: {}, platform: 'browser', browser: true, cwd: () => '/', nextTick: (f, ...a) => Promise.resolve().then(() => f(...a)), version: '', versions: {} };
    try {
      if (/^\s*(import|export)\s/m.test(e.code) && !/\bmodule\.exports\b|\bexports\./.test(e.code)) throw new Error('This extension is an ES module; Kiln runs CommonJS web extensions only');
      // eslint-disable-next-line no-new-func
      new Function('module', 'exports', 'require', 'process', 'global', '__dirname', '__filename', e.code + '\n//# sourceURL=kiln-ext/' + e.id + '.js')(module, module.exports, req, proc, self, '/', '/extension.js');
    } catch (err) { log('error', e.id, `Could not load: ${err?.stack || err}`); return; }
    for (const [k, v] of Object.entries(e.settings ?? {})) if (!(k in settings)) settings[k] = v;
    const uri = new Uri('kiln-ext', e.id, '/');
    const mem = (key, init) => { const m = { ...(init ?? {}) }; return { get: (k, d) => (k in m ? m[k] : d), update: (k, v) => { if (v === undefined) delete m[k]; else m[k] = v; return call('saveState', e.id, key, m); }, keys: () => Object.keys(m), setKeysForSync() {} }; };
    const secrets = new Map();
    const context = {
      subscriptions: [], extensionUri: uri, extensionPath: '/', asAbsolutePath: (p) => '/' + p, storageUri: undefined, globalStorageUri: Uri.joinPath(uri, 'storage'), logUri: Uri.joinPath(uri, 'log'),
      storagePath: undefined, globalStoragePath: '/storage', logPath: '/log', extensionMode: 1,
      globalState: mem('global', e.state?.global), workspaceState: mem('workspace', e.state?.workspace),
      secrets: { get: async (k) => secrets.get(k), store: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); }, onDidChange: noEvent },
      environmentVariableCollection: { replace() {}, append() {}, prepend() {}, get() {}, forEach() {}, delete() {}, clear() {} },
    };
    exts.set(e.id, { id: e.id, pkg: e.pkg ?? {}, module, exports: undefined, active: false, context, uri });
    context.extension = vscode.extensions.getExtension(e.id);
  }
  const activating = new Map();
  function activate(id) {
    const e = exts.get(id);
    if (!e || e.active) return Promise.resolve();
    if (!activating.has(id)) {
      activating.set(id, (async () => {
        try {
          const fn = e.module.exports?.activate;
          e.exports = typeof fn === 'function' ? await fn(e.context) : undefined;
          e.active = true;
          post({ t: 'activated', ext: id });
        } catch (err) { log('error', id, `Failed to start: ${err?.stack || err}`); }
      })());
    }
    return activating.get(id);
  }

  async function provide(handle, args) {
    const p = providers.get(handle); if (!p) return null;
    const doc = docs.get(args.path); if (!doc) return null;
    const at = args.position && new Position(args.position.line, args.position.character);
    const v = p.provider;
    if (p.kind === 'completion') {
      const res = await v.provideCompletionItems(doc, at, token, { triggerKind: args.triggerCharacter ? 1 : 0, triggerCharacter: args.triggerCharacter || undefined });
      const items = Array.isArray(res) ? res : res?.items ?? [];
      const out = [];
      for (let it of items) {
        if (v.resolveCompletionItem && (it.documentation == null || it.detail == null)) { try { it = (await v.resolveCompletionItem(it, token)) ?? it; } catch { /* keep the unresolved item */ } }
        const label = typeof it.label === 'string' ? it.label : String(it.label?.label ?? '');
        const ins = it.insertText instanceof SnippetString ? { snippet: it.insertText.value } : typeof it.insertText === 'string' ? { text: it.insertText } : null;
        const r = it.range && (it.range instanceof Range ? it.range : it.range.replacing ?? it.range.inserting);
        out.push({
          label, kind: KIND_NAME[it.kind ?? 0] ?? 'Text', detail: it.detail ?? '', documentation: md(it.documentation), sortText: it.sortText, filterText: it.filterText, preselect: !!it.preselect,
          insert: ins, range: r ? rangeJson(range(r)) : null, commitCharacters: it.commitCharacters, command: it.command ? { id: it.command.command, title: it.command.title ?? '', arguments: plain(it.command.arguments ?? []) } : null,
          additionalTextEdits: (it.additionalTextEdits ?? []).map(editJson),
        });
      }
      return { items: out, incomplete: !!res?.isIncomplete };
    }
    if (p.kind === 'hover') {
      const h = await v.provideHover(doc, at, token);
      return h ? { contents: [].concat(h.contents).map(md).filter(Boolean), range: h.range ? rangeJson(range(h.range)) : null } : null;
    }
    if (p.kind === 'format' || p.kind === 'rangeFormat') {
      const opts = { tabSize: args.options?.tabSize ?? 2, insertSpaces: args.options?.insertSpaces ?? true };
      const edits = p.kind === 'format' ? await v.provideDocumentFormattingEdits(doc, opts, token) : await v.provideDocumentRangeFormattingEdits(doc, range(args.range), opts, token);
      return (edits ?? []).map(editJson);
    }
    if (p.kind === 'definition') {
      const d = await v.provideDefinition(doc, at, token);
      return [].concat(d ?? []).map((l) => ({ path: pathOf(l.uri ?? l.targetUri), range: rangeJson(range(l.range ?? l.targetSelectionRange ?? l.targetRange)) }));
    }
    return null;
  }

  self.addEventListener('message', async (ev) => {
    const m = ev.data; if (!m || typeof m !== 'object') return;
    try {
      if (m.t === 'reply') { const w = waits.get(m.reqId); if (!w) return; waits.delete(m.reqId); if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result); }
      else if (m.t === 'load') { for (const [k, v] of Object.entries(m.settings ?? {})) settings[k] = v; for (const e of m.exts) await load(e); for (const e of m.exts) await activate(e.id); post({ t: 'ready' }); }
      else if (m.t === 'open') {
        const had = docs.get(m.path);
        if (had) { had.isClosed = false; had.version = m.version; had._set(m.text); onDocChange.fire({ document: had, contentChanges: [{ range: new Range(0, 0, had.lineCount, 0), rangeOffset: 0, rangeLength: 0, text: m.text }], reason: undefined }); }
        else { const d = new TextDocument(m.path, m.languageId, m.text, m.version); docs.set(m.path, d); onDocOpen.fire(d); }
      }
      else if (m.t === 'close') { const d = docs.get(m.path); if (d) { docs.delete(m.path); d.isClosed = true; onDocClose.fire(d); } if (active?.path === m.path) { active = null; onActive.fire(undefined); } }
      else if (m.t === 'active') {
        const changed = active?.path !== m.path;
        active = m.path && docs.has(m.path) ? { path: m.path, selections: (m.selections ?? []).map((s) => new Selection(pos(s.anchor), pos(s.active))) } : null;
        const ed = active ? editorFor(active.path) : undefined;
        if (changed) onActive.fire(ed);
        else if (ed) onSelection.fire({ textEditor: ed, selections: ed.selections, kind: m.kind ?? 2 });
      }
      else if (m.t === 'run') { const ext = m.ext && exts.get(m.ext); if (ext) await activate(ext.id); const f = commands.get(m.id); if (!f) throw new Error(`Command ${m.id} is not registered`); post({ t: 'reply', reqId: m.reqId, result: plain(await f(...(m.args ?? []))) }); }
      else if (m.t === 'provide') post({ t: 'reply', reqId: m.reqId, result: await provide(m.handle, m.args ?? {}) });
      else if (m.t === 'settings') { Object.assign(settings, m.settings ?? {}); onConfig.fire({ affectsConfiguration: () => true }); }
    } catch (err) {
      if (m.reqId) post({ t: 'reply', reqId: m.reqId, error: String(err?.message || err) });
      else log('error', '', err?.stack || err);
    }
  });
  post({ t: 'boot' });
})(typeof self !== 'undefined' ? self : globalThis);
