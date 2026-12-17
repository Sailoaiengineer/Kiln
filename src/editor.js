import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import TsWorker from 'monaco-editor/languages/features/typescript/ts.worker?worker';
import JsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';
import CssWorker from 'monaco-editor/languages/features/css/css.worker?worker';
import { files, langOf, cursorScripts, users } from './data.js';

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    if (label === 'json') return new JsonWorker();
    if (label === 'css') return new CssWorker();
    return new EditorWorker();
  },
};

// Fake project: imports can't resolve, so keep the editor free of red squiggles.
const tsd = monaco.typescript?.typescriptDefaults ?? monaco.languages.typescript?.typescriptDefaults;
tsd?.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: true });
tsd?.setCompilerOptions({ jsx: 2 });

monaco.editor.defineTheme('kiln-dark', {
  base: 'vs-dark', inherit: true,
  rules: [
    { token: '', foreground: 'E2E8F0' },
    { token: 'comment', foreground: '64748B', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'C4A1FF' },
    { token: 'string', foreground: 'FDBA74' },
    { token: 'number', foreground: 'FBBF24' },
    { token: 'type', foreground: '5EEAD4' },
    { token: 'type.identifier', foreground: '5EEAD4' },
    { token: 'identifier', foreground: 'E2E8F0' },
    { token: 'delimiter', foreground: '94A3B8' },
    { token: 'tag', foreground: '7DD3FC' },
    { token: 'attribute.name', foreground: 'C4B5FD' },
  ],
  colors: {
    'editor.background': '#0B1120',
    'editor.foreground': '#E2E8F0',
    'editorLineNumber.foreground': '#475569',
    'editorLineNumber.activeForeground': '#CBD5E1',
    'editor.lineHighlightBackground': '#111A2E',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#F9731633',
    'editor.inactiveSelectionBackground': '#F973161F',
    'editorCursor.foreground': '#F97316',
    'editorIndentGuide.background1': '#1E293B',
    'editorIndentGuide.activeBackground1': '#334155',
    'editorWidget.background': '#0F172A',
    'editorWidget.border': '#1E293B',
    'scrollbarSlider.background': '#33415566',
    'scrollbarSlider.hoverBackground': '#475569aa',
    'editorGutter.background': '#0B1120',
  },
});

const models = {};
export const modelFor = (path) => models[path] ??= monaco.editor.createModel(files[path] ?? '', langOf(path), monaco.Uri.parse('file:///' + path));

let editor;
const viewStates = {};
let current;

export function mountEditor(el, path, onChange) {
  editor = monaco.editor.create(el, {
    model: modelFor(path), theme: 'kiln-dark',
    fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 13, lineHeight: 20,
    fontLigatures: true, minimap: { enabled: false }, automaticLayout: true,
    scrollBeyondLastLine: false, renderLineHighlight: 'line', padding: { top: 8 },
    smoothScrolling: true, cursorBlinking: 'smooth', overviewRulerBorder: false,
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
    guides: { indentation: true }, stickyScroll: { enabled: false },
  });
  current = path;
  editor.onDidChangeModelContent((e) => { if (!e.isFlush) onChange?.(current); });
  startCursors();
  return editor;
}

export function openInEditor(path) {
  if (!editor || path === current) return;
  viewStates[current] = editor.saveViewState();
  editor.setModel(modelFor(path));
  if (viewStates[path]) editor.restoreViewState(viewStates[path]);
  current = path;
  renderCursors();
  editor.focus();
}

export function setReadOnly(ro) { editor?.updateOptions({ readOnly: ro }); }

// ---- Simulated teammates: decorations for a caret + name tag, typing their script.
const remote = cursorScripts.map((s, i) => ({ ...s, pos: { line: s.line, col: s.col }, typed: 0, deco: null, idx: i }));
const cssDone = new Set();
function cursorCss(who) {
  if (cssDone.has(who)) return;
  cssDone.add(who);
  const c = users[who].color;
  const st = document.createElement('style');
  st.textContent = `.rc-${who}{border-left:2px solid ${c};margin-left:-1px}
.rc-${who}-tag::after{content:'${users[who].name.split(' ')[0]}';position:absolute;transform:translate(-2px,-18px);background:${c};color:#0B1120;font:500 11px/16px Inter,sans-serif;padding:0 5px;border-radius:4px 4px 4px 0;white-space:nowrap;pointer-events:none;z-index:5}`;
  document.head.appendChild(st);
}
function renderCursors() {
  if (!editor) return;
  for (const r of remote) {
    cursorCss(r.who);
    const decos = r.file === current ? [{
      range: new monaco.Range(r.pos.line, r.pos.col, r.pos.line, r.pos.col),
      options: { className: `rc-${r.who}`, beforeContentClassName: `rc-${r.who}-tag`, stickiness: 1 },
    }] : [];
    r.deco ? r.deco.set(decos) : (r.deco = editor.createDecorationsCollection(decos));
  }
}
let timer;
function startCursors() {
  renderCursors();
  clearInterval(timer);
  timer = setInterval(() => {
    for (const r of remote) {
      const m = modelFor(r.file);
      if (r.typed < r.text.length) {
        // pause between bursts so it reads as human typing
        if (Math.random() < 0.25) continue;
        const ch = r.text[r.typed++];
        const maxCol = m.getLineMaxColumn(r.pos.line);
        const col = Math.min(r.pos.col, maxCol);
        m.applyEdits([{ range: new monaco.Range(r.pos.line, col, r.pos.line, col), text: ch }]);
        r.pos.col = col + 1;
      } else if (Math.random() < 0.03) {
        // erase and start again later so the demo keeps moving
        const m2 = modelFor(r.file);
        const start = r.pos.col - r.text.length;
        m2.applyEdits([{ range: new monaco.Range(r.pos.line, start, r.pos.line, r.pos.col), text: '' }]);
        r.pos.col = start; r.typed = 0;
      }
    }
    renderCursors();
  }, 140);
}

// ---- Shared AI edit: insert a block, highlight it, allow undo.
let aiDeco;
export function aiEdit(path, afterLine, text) {
  const m = modelFor(path);
  const before = m.getValue();
  m.pushEditOperations([], [{ range: new monaco.Range(afterLine + 1, 1, afterLine + 1, 1), text }], () => null);
  const lines = text.split('\n').length - 1;
  const highlight = () => {
    if (current !== path) return;
    aiDeco?.clear();
    aiDeco = editor.createDecorationsCollection([{ range: new monaco.Range(afterLine + 1, 1, afterLine + lines, 1), options: { isWholeLine: true, className: 'ai-line', linesDecorationsClassName: 'ai-gutter' } }]);
    editor.revealLineInCenter(afterLine + 1);
  };
  return { before, after: m.getValue(), highlight, undo: () => { m.setValue(before); aiDeco?.clear(); } };
}

// Two reusable models: disposing models while the TS worker still reads them throws.
let lastDiff, dOrig, dMod;
export function diffEditor(el, a, b, lang) {
  lastDiff?.dispose();
  dOrig ??= monaco.editor.createModel('', lang, monaco.Uri.parse('file:///__diff/original.tsx'));
  dMod ??= monaco.editor.createModel('', lang, monaco.Uri.parse('file:///__diff/modified.tsx'));
  for (const [m, v] of [[dOrig, a], [dMod, b]]) { monaco.editor.setModelLanguage(m, lang); m.setValue(v); }
  lastDiff = monaco.editor.createDiffEditor(el, { theme: 'kiln-dark', readOnly: true, renderSideBySide: false, automaticLayout: true, minimap: { enabled: false }, fontFamily: "'JetBrains Mono', monospace", fontSize: 12, lineHeight: 18, scrollBeyondLastLine: false });
  lastDiff.setModel({ original: dOrig, modified: dMod });
  return lastDiff;
}
