import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import TsWorker from 'monaco-editor/languages/features/typescript/ts.worker?worker';
import JsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';
import CssWorker from 'monaco-editor/languages/features/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/languages/features/html/html.worker?worker';
import { filesMap } from './sync/files.js';
import { bindEditor } from './sync/monaco-binding.js';
import { toMonacoMarkers } from './run/diagnostics.js';
import { languageForPath, registerLanguages } from './languages/registry.js';
import { isUntitled } from './run/unsaved.js';
import { registerFormatters } from './run/format.js';
import { BASE_CPS, typeStep, minimalEdit, liveRegion } from './ai/typing.js';

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    // HTML links and folding come from its own language service; the base editor worker has neither.
    if (label === 'html' || label === 'handlebars') return new HtmlWorker();
    return new EditorWorker();
  },
};

// Kiln doesn't load project type definitions, so unresolved imports would paint every file red.
const tsd = monaco.typescript?.typescriptDefaults ?? monaco.languages.typescript?.typescriptDefaults;
tsd?.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: true });
tsd?.setCompilerOptions({ jsx: 2 });

let projectId = null; // set by attachProject; Format Document posts to this project
let formatFailed = null; // set by onFormatError; a failed Format Document says why in one sentence
registerFormatters(monaco, () => projectId, (model) => [...models].find(([, m]) => m === model)?.[0] ?? '', (msg) => formatFailed?.(msg));

// VS Code Dark Modern colours on the vs-dark base; token colours follow Dark+.
const EDITOR_FONT = "Menlo, Monaco, Consolas, 'Droid Sans Mono', 'Courier New', monospace";

monaco.editor.defineTheme('kiln-dark', {
  base: 'vs-dark', inherit: true,
  rules: [
    { token: '', foreground: 'CCCCCC' },
    { token: 'comment', foreground: '6A9955' },
    { token: 'keyword', foreground: '569CD6' },
    { token: 'keyword.control', foreground: 'C586C0' },
    { token: 'string', foreground: 'CE9178' },
    { token: 'number', foreground: 'B5CEA8' },
    { token: 'type', foreground: '4EC9B0' },
    { token: 'type.identifier', foreground: '4EC9B0' },
    { token: 'identifier', foreground: '9CDCFE' },
    { token: 'function', foreground: 'DCDCAA' },
    { token: 'variable', foreground: '9CDCFE' },
    { token: 'delimiter', foreground: 'D4D4D4' },
    { token: 'tag', foreground: '569CD6' },
    { token: 'attribute.name', foreground: '9CDCFE' },
  ],
  colors: {
    'editor.background': '#1F1F1F',
    'editor.foreground': '#CCCCCC',
    'editorLineNumber.foreground': '#6E7681',
    'editorLineNumber.activeForeground': '#CCCCCC',
    'editor.lineHighlightBackground': '#282828',
    'editor.lineHighlightBorder': '#282828',
    'editor.selectionBackground': '#264F78',
    'editor.inactiveSelectionBackground': '#3A3D41',
    'editorCursor.foreground': '#AEAFAD',
    'editorIndentGuide.background1': '#404040',
    'editorIndentGuide.activeBackground1': '#707070',
    'editorWidget.background': '#202020',
    'editorWidget.border': '#454545',
    'editorGutter.background': '#1F1F1F',
    'editorOverviewRuler.border': '#00000000',
    'minimap.background': '#1F1F1F',
    'scrollbarSlider.background': '#79797966',
    'scrollbarSlider.hoverBackground': '#646464B3',
    'scrollbarSlider.activeBackground': '#BFBFBF66',
  },
});

registerLanguages(monaco);
export const langOf = (p) => languageForPath(p).id;

// One Monaco model per path while a project is open; contents come from the project's Y.Doc through y-monaco.
const models = new Map();
let untitledModels = 0;
export const modelFor = (path) => {
  if (!models.has(path)) {
    // An Untitled file's model keeps its URI when it is saved under a new name, so it gets a URI of its own.
    const uri = isUntitled(path) ? `file:///__untitled/${++untitledModels}` : 'file:///' + path;
    models.set(path, monaco.editor.createModel('', langOf(path), monaco.Uri.parse(uri)));
  }
  return models.get(path);
};

let editor, binding, current, doc, awareness, aiPreviewModel = null, aiDecos = [], aiSavedReadOnly = false, aiRestorePath = null;
const viewStates = {};

// Called again when the shell is re-rendered (sign out, then sign in): the old host is gone, so drop its editor and binding first.
export function mountEditor(el) {
  binding?.destroy(); binding = null; current = null;
  editor?.dispose();
  editor = monaco.editor.create(el, {
    model: null, theme: 'kiln-dark',
    fontFamily: EDITOR_FONT, fontSize: 14, lineHeight: 19,
    fontLigatures: true, minimap: { enabled: false }, automaticLayout: true,
    scrollBeyondLastLine: false, renderLineHighlight: 'line', padding: { top: 8 },
    smoothScrolling: true, cursorBlinking: 'smooth', overviewRulerBorder: false,
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
    guides: { indentation: true }, stickyScroll: { enabled: false },
    glyphMargin: true, // the debugger's breakpoints, as in VS Code
  });
  bpDecos = editor.createDecorationsCollection();
  atDecos = editor.createDecorationsCollection();
  // A click left of the line numbers sets or removes a breakpoint.
  editor.onMouseDown((e) => {
    if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && current && dbg && e.target.position) dbg.toggle(current, e.target.position.lineNumber);
  });
  // Breakpoints move with the lines they are on when text is added or removed above them.
  editor.onDidChangeModelContent(() => {
    if (!dbg || !current || !bpDecos.length) return;
    dbg.moved(current, bpDecos.getRanges().map((r) => r.startLineNumber));
  });
  paintDebug();
  return editor;
}

// ---------- Debugger: breakpoints in the gutter, and the line where the program is paused (src/debug) ----------
// hooks: { lines(path) -> number[], toggle(path, line), moved(path, lines), paused() -> { path, line } | null }
let dbg = null, bpDecos = null, atDecos = null;
export function setDebugHooks(hooks) { dbg = hooks; paintDebug(); }
export function paintDebug() {
  if (!editor || !bpDecos) return;
  const model = editor.getModel();
  if (!dbg || !current || !model) { bpDecos.clear(); atDecos.clear(); return; }
  const n = model.getLineCount();
  bpDecos.set(dbg.lines(current).filter((l) => l <= n).map((l) => ({
    range: new monaco.Range(l, 1, l, 1),
    options: { glyphMarginClassName: 'kiln-bp', glyphMarginHoverMessage: { value: 'Breakpoint' }, stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
  })));
  const at = dbg.paused();
  atDecos.set(at && at.path === current && at.line <= n ? [{
    range: new monaco.Range(at.line, 1, at.line, 1),
    options: { isWholeLine: true, className: 'kiln-dbg-line', glyphMarginClassName: 'kiln-dbg-at', stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
  }] : []);
}
// The line of the caret in the open file (F9), or null.
export const cursorLine = () => (current && editor?.getPosition()?.lineNumber) || null;

// Switch to another project's Y.Doc: drop every binding and model of the old one.
export function attachProject(d, aw, pid) {
  binding?.destroy(); binding = null;
  editor?.setModel(null);
  for (const m of models.values()) m.dispose();
  models.clear();
  for (const k of Object.keys(viewStates)) delete viewStates[k];
  doc = d; awareness = aw; projectId = pid; current = null;
}

// ---------- Live AI writes: the preview model types the streamed code in at a steady pace ----------
// aiLive: the preview text is head + shown + tail. `target` is the block being typed; `shown` is how much of it is on screen.
let aiLive = null, aiBadge = null, typeFrame = 0, typeT = 0, finishing = null, keeping = false, inserting = false;
const reduceMotion = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

// Ends the live write. While text is still being typed the preview stays until it is done, then `done` runs.
// keep: when the typing is done, leave the finished code on screen (read-only) until Keep/Undo or another file opens.
export function clearAiLiveWrite(done, keep = false) {
  if (!aiPreviewModel) { done?.(); return; }
  if (aiLive && aiLive.shown !== aiLive.target && !reduceMotion()) { finishing = done ?? (() => {}); keeping = keep; kick(); return; }
  if (keep) { if (aiLive) { aiLive.writing = false; paint(); } } else dropLive();
  done?.();
}

function dropLive() {
  cancelAnimationFrame(typeFrame);
  typeFrame = 0; finishing = null; keeping = false; aiLive = null;
  if (!aiPreviewModel) return;
  if (editor) {
    aiDecos = editor.deltaDecorations(aiDecos, []);
    editor.updateOptions({ readOnly: aiSavedReadOnly });
  }
  const restore = aiRestorePath;
  aiPreviewModel.dispose();
  aiPreviewModel = null;
  aiRestorePath = null;
  aiBadge?.remove(); aiBadge = null;
  editor?.getContainerDomNode().classList.remove('ai-writing');
  current = null;
  if (restore) openInEditor(restore);
}

export function setAiLiveWrite(live) {
  if (!editor) return;
  if (!live || !live.path) { clearAiLiveWrite(); return; }
  finishing = null; keeping = false;
  const ytext = doc && filesMap(doc).get(live.path);
  const blocks = live.completedBlocks || [];
  const writing = live.phase === 'writing';
  let text = (ytext ? ytext.toString() : '').replace(/\r\n?/g, '\n');
  // Blocks before the one on screen land at once; the newest block keeps typing until the next block starts.
  for (const b of blocks.slice(0, writing ? blocks.length : Math.max(0, blocks.length - 1))) {
    const r = liveRegion(text, b.search, b.replace);
    if (r.found) text = r.head + r.target + r.tail;
  }
  const last = writing ? { search: live.search ?? '', replace: live.replace ?? '', key: blocks.length }
    : blocks.length ? { ...blocks[blocks.length - 1], key: blocks.length - 1 } : null;
  const r = last ? liveRegion(text, last.search, last.replace) : null;
  const same = !!aiLive && !!last && aiLive.path === live.path && aiLive.key === last.key;
  const follow = live.follow !== false;
  aiLive = r?.found
    ? { ...(same ? aiLive : { shown: '', carry: 0 }), path: live.path, key: last.key, head: r.head, tail: r.tail, target: r.target, writing, follow }
    : { path: live.path, key: last?.key ?? -1, head: text, tail: '', target: '', shown: '', carry: 0, writing, follow };

  if (!aiPreviewModel) {
    aiRestorePath = current || (ytext ? live.path : null);
    aiSavedReadOnly = editor.getOption(monaco.editor.EditorOption.readOnly);
    binding?.destroy();
    binding = null;
    aiPreviewModel = monaco.editor.createModel('', langOf(live.path));
    editor.setModel(aiPreviewModel);
    editor.updateOptions({ readOnly: true });
    const host = editor.getContainerDomNode();
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.classList.add('ai-writing'); // the typing caret below replaces Monaco's own cursor
    aiBadge = Object.assign(document.createElement('div'), { className: 'ai-live-badge' });
    host.append(aiBadge);
  }
  if (aiPreviewModel.getLanguageId() !== langOf(live.path)) monaco.editor.setModelLanguage(aiPreviewModel, langOf(live.path));
  aiBadge.textContent = languageForPath(live.path).name;
  kick();
}

// Writes the preview text with one minimal edit, then moves the caret, highlight and follow.
function paint() {
  if (!aiPreviewModel || !aiLive) return;
  const { head, shown, tail, target, writing, follow } = aiLive;
  const model = aiPreviewModel;
  const edit = minimalEdit(model.getValue(), head + shown + tail);
  if (edit.start !== edit.end || edit.text) {
    model.applyEdits([{ range: monaco.Range.fromPositions(model.getPositionAt(edit.start), model.getPositionAt(edit.end)), text: edit.text, forceMoveMarkers: true }]);
  }
  const caret = model.getPositionAt(head.length + shown.length);
  const decos = [];
  if (target) {
    const from = model.getPositionAt(head.length).lineNumber;
    decos.push({
      range: new monaco.Range(from, 1, caret.lineNumber, model.getLineMaxColumn(caret.lineNumber)),
      options: { isWholeLine: true, className: 'ai-live-line', linesDecorationsClassName: 'ai-live-gutter' },
    });
  }
  if (writing || shown !== target) {
    decos.push({
      range: new monaco.Range(caret.lineNumber, caret.column, caret.lineNumber, caret.column),
      options: { afterContentClassName: 'ai-type-caret', stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
    });
  }
  aiDecos = editor.deltaDecorations(aiDecos, decos);
  if (follow) editor.revealLineInCenterIfOutsideViewport(caret.lineNumber);
}

function kick() {
  if (!typeFrame) typeFrame = requestAnimationFrame(tick);
}

function tick(now) {
  typeFrame = 0;
  if (!aiPreviewModel || !aiLive) return;
  const a = aiLive;
  const dt = typeT ? Math.min(now - typeT, 100) : 0; // a background tab can resume with a huge gap
  typeT = now;
  if (reduceMotion()) a.shown = a.target;
  else ({ text: a.shown, carry: a.carry } = typeStep(a.target, a.shown, dt, a.carry));
  paint();
  if (a.shown !== a.target) { kick(); return; }
  typeT = 0;
  if (finishing) { const done = finishing; finishing = null; if (keeping) { a.writing = false; paint(); } else dropLive(); done(); }
}

// Types `text` at the caret. The animation goes in with applyEdits (no undo entries); at the end the animated
// text is taken out and the whole insert is pushed as one undoable edit. Returns false if nothing can be typed here.
export function insertAtCursor(text) {
  const model = editor?.getModel();
  if (!model || inserting || aiPreviewModel || editor.getOption(monaco.editor.EditorOption.readOnly)) return false;
  const code = String(text ?? '').replace(/\r\n?/g, '\n');
  const start = model.getOffsetAt(editor.getPosition());
  const at = (n) => model.getPositionAt(start + n);
  const span = (a, b) => monaco.Range.fromPositions(at(a), at(b));
  const commit = (shown) => {
    if (shown) model.applyEdits([{ range: span(0, shown), text: '' }]);
    model.pushEditOperations([], [{ range: span(0, 0), text: code, forceMoveMarkers: true }], () => null);
    if (editor.getModel() === model) editor.setPosition(at(code.length));
  };
  if (!code || reduceMotion()) { commit(0); return true; }

  inserting = true;
  editor.updateOptions({ readOnly: true }); // the user's keys stay out of the animated range
  const cps = Math.max(BASE_CPS, code.length / 1.5); // a long snippet still lands in about 1.5 s
  let shown = '', carry = 0, last = 0, frame = 0;
  const end = () => {
    cancelAnimationFrame(frame);
    inserting = false;
    editor.updateOptions({ readOnly: false });
    commit(shown.length);
  };
  const step = (now) => {
    if (editor.getModel() !== model) { end(); return; }
    const dt = last ? Math.min(now - last, 100) : 0;
    last = now;
    const r = typeStep(code, shown, dt, carry, cps);
    carry = r.carry;
    if (r.text.length > shown.length) {
      model.applyEdits([{ range: span(shown.length, shown.length), text: r.text.slice(shown.length) }]);
      shown = r.text;
    }
    editor.setPosition(at(shown.length));
    editor.revealPositionInCenterIfOutsideViewport(at(shown.length));
    if (shown.length < code.length) frame = requestAnimationFrame(step);
    else end();
  };
  frame = requestAnimationFrame(step);
  return true;
}

export function openInEditor(path) {
  if (aiPreviewModel) dropLive();
  const ytext = doc && filesMap(doc).get(path);
  if (!editor || !ytext) return false;
  if (path === current) return true;
  if (current) viewStates[current] = editor.saveViewState();
  binding?.destroy(); // before setModel, so the old file's remote cursors are cleared
  const model = modelFor(path);
  editor.setModel(model);
  binding = bindEditor(editor, model, ytext, awareness);
  if (viewStates[path]) editor.restoreViewState(viewStates[path]);
  current = path;
  paintDebug();
  awareness?.setLocalStateField('file', path);
  editor.focus();
  return true;
}

// Untitled files: colour the text in the language the tab runs as (see src/run/unsaved.js).
export function setModelLanguage(path, id) {
  const m = models.get(path);
  if (m) monaco.editor.setModelLanguage(m, id);
}

// Save As on an Untitled file: the same model (undo history, cursor, colours) now belongs to the new name.
export function moveModel(from, to) {
  const m = models.get(from);
  if (!m) return;
  models.delete(from); models.set(to, m);
  if (viewStates[from]) { viewStates[to] = viewStates[from]; delete viewStates[from]; }
  if (current === from) { current = to; awareness?.setLocalStateField('file', to); }
  monaco.editor.setModelLanguage(m, langOf(to));
}

export function closeModel(path) {
  if (path === current) { binding?.destroy(); binding = null; editor.setModel(null); current = null; awareness?.setLocalStateField('file', null); }
  models.get(path)?.dispose(); models.delete(path);
}

export function setReadOnly(ro) { editor?.updateOptions({ readOnly: ro }); }
export const getEditor = () => editor; // Edit and Selection menu commands (src/shell/edit-commands.js) run Monaco actions on it

// Run diagnostics as squiggles: clears every file, then marks the ones in the list.
export function setDiagnostics(diags) {
  for (const [path, m] of models) monaco.editor.setModelMarkers(m, 'kiln-run', toMonacoMarkers(diags, path, monaco.MarkerSeverity));
}

export function reveal(line, column = 1) {
  if (!editor?.getModel()) return;
  editor.setPosition({ lineNumber: line, column });
  editor.revealLineInCenter(line);
  editor.focus();
}

// Two reusable models: disposing models while the TS worker still reads them throws.
let lastDiff, dOrig, dMod;
export function diffEditor(el, a, b, lang) {
  lastDiff?.dispose();
  dOrig ??= monaco.editor.createModel('', lang, monaco.Uri.parse('file:///__diff/original.tsx'));
  dMod ??= monaco.editor.createModel('', lang, monaco.Uri.parse('file:///__diff/modified.tsx'));
  for (const [m, v] of [[dOrig, a], [dMod, b]]) { monaco.editor.setModelLanguage(m, lang); m.setValue(v); }
  lastDiff = monaco.editor.createDiffEditor(el, { theme: 'kiln-dark', readOnly: true, renderSideBySide: false, automaticLayout: true, minimap: { enabled: false }, fontFamily: EDITOR_FONT, fontSize: 14, lineHeight: 19, scrollBeyondLastLine: false });
  lastDiff.setModel({ original: dOrig, modified: dMod });
  return lastDiff;
}

// Status bar: fires with the caret position of the current editor (call again after each mountEditor).
export function onCursorChange(fn) {
  return editor?.onDidChangeCursorPosition((e) => fn(e.position));
}
export function onContentChange(fn) {
  return editor?.onDidChangeModelContent(() => fn());
}
export function onFormatError(fn) {
  formatFailed = fn;
}
