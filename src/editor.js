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
import { registerFormatters } from './run/format.js';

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
registerFormatters(monaco, () => projectId);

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
export const modelFor = (path) => {
  if (!models.has(path)) models.set(path, monaco.editor.createModel('', langOf(path), monaco.Uri.parse('file:///' + path)));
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
  });
  return editor;
}

// Switch to another project's Y.Doc: drop every binding and model of the old one.
export function attachProject(d, aw, pid) {
  binding?.destroy(); binding = null;
  editor?.setModel(null);
  for (const m of models.values()) m.dispose();
  models.clear();
  for (const k of Object.keys(viewStates)) delete viewStates[k];
  doc = d; awareness = aw; projectId = pid; current = null;
}

// Returns false when the file no longer exists in the project.
export function clearAiLiveWrite() {
  if (!aiPreviewModel) return;
  if (editor) {
    aiDecos = editor.deltaDecorations(aiDecos, []);
    editor.updateOptions({ readOnly: aiSavedReadOnly });
  }
  const restore = aiRestorePath;
  aiPreviewModel.dispose();
  aiPreviewModel = null;
  aiRestorePath = null;
  current = null;
  if (restore) openInEditor(restore);
}

export function setAiLiveWrite(live) {
  if (!editor) return;
  if (!live || !live.path) { clearAiLiveWrite(); return; }
  const ytext = doc && filesMap(doc).get(live.path);
  let text = ytext ? ytext.toString() : "";
  // Apply completed blocks first, then the active streaming block
  let startLine = 1;
  let endLine = 1;
  const applyOne = (src, search, replace) => {
    if (!search) {
      const lines = replace.split("\n");
      startLine = 1;
      endLine = Math.max(1, lines.length);
      return replace;
    }
    const idx = src.indexOf(search);
    if (idx === -1) return src;
    const before = src.slice(0, idx);
    startLine = before.split("\n").length;
    endLine = startLine + Math.max(0, replace.split("\n").length - 1);
    return before + replace + src.slice(idx + search.length);
  };
  for (const b of (live.completedBlocks || [])) text = applyOne(text, b.search, b.replace);
  if (live.phase === "writing") text = applyOne(text, live.search, live.replace);

  if (!aiPreviewModel) {
    aiRestorePath = current || (ytext ? live.path : null);
    aiSavedReadOnly = editor.getOption(monaco.editor.EditorOption.readOnly);
    binding?.destroy();
    binding = null;
    aiPreviewModel = monaco.editor.createModel(text, langOf(live.path));
    editor.setModel(aiPreviewModel);
    editor.updateOptions({ readOnly: true });
  } else {
    if (aiPreviewModel.getLanguageId() !== langOf(live.path)) {
      monaco.editor.setModelLanguage(aiPreviewModel, langOf(live.path));
    }
    if (aiPreviewModel.getValue() !== text) aiPreviewModel.setValue(text);
  }
  const lineCount = aiPreviewModel.getLineCount();
  const s = Math.max(1, Math.min(startLine, lineCount));
  const e = Math.max(s, Math.min(endLine, lineCount));
  aiDecos = editor.deltaDecorations(aiDecos, [{
    range: new monaco.Range(s, 1, e, aiPreviewModel.getLineMaxColumn(e)),
    options: { isWholeLine: true, className: "ai-live-line", linesDecorationsClassName: "ai-live-gutter" },
  }]);
  if (live.follow !== false) editor.revealLineInCenterIfOutsideViewport(e);
}

export function openInEditor(path) {
  if (aiPreviewModel) clearAiLiveWrite();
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
  awareness?.setLocalStateField('file', path);
  editor.focus();
  return true;
}

export function closeModel(path) {
  if (path === current) { binding?.destroy(); binding = null; editor.setModel(null); current = null; awareness?.setLocalStateField('file', null); }
  models.get(path)?.dispose(); models.delete(path);
}

export function setReadOnly(ro) { editor?.updateOptions({ readOnly: ro }); }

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
