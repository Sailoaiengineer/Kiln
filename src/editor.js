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
import { registerReelAssist } from './languages/reel-assist.js';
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

const KILN_DARK = {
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
};
monaco.editor.defineTheme('kiln-dark', KILN_DARK);
// An extension's colour theme takes the 'kiln-dark' name, so every editor (diff views too) follows it. null restores Kiln's.
export function defineEditorTheme(data) {
  monaco.editor.defineTheme('kiln-dark', data ?? KILN_DARK);
  monaco.editor.setTheme('kiln-dark');
}

registerLanguages(monaco);
registerReelAssist(monaco);
export const langOf = (p) => languageForPath(p).id;
// After extensions add languages: open files take the language their name now maps to.
export function refreshLanguages() {
  for (const [path, m] of models) if (m.getLanguageId() !== langOf(path)) monaco.editor.setModelLanguage(m, langOf(path));
}

let lastDiags = []; // the last run's problems, so a file opened later is marked too
const markModel = (path, m) => monaco.editor.setModelMarkers(m, 'kiln-run', toMonacoMarkers(lastDiags, path, monaco.MarkerSeverity));

// One Monaco model per path while a project is open; contents come from the project's Y.Doc through y-monaco.
const models = new Map();
export const modelFor = (path) => {
  if (!models.has(path)) {
    models.set(path, monaco.editor.createModel('', langOf(path), monaco.Uri.parse('file:///' + path)));
    markModel(path, models.get(path));
  }
  return models.get(path);
};

let editor, binding, current, doc, awareness;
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
  models.clear(); lastDiags = [];
  for (const k of Object.keys(viewStates)) delete viewStates[k];
  doc = d; awareness = aw; projectId = pid; current = null;
}

export function openInEditor(path) {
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
export const getEditor = () => editor; // Edit and Selection menu commands (src/shell/edit-commands.js) run Monaco actions on it

// Run diagnostics as squiggles: clears every file, then marks the ones in the list.
export function setDiagnostics(diags) {
  lastDiags = diags;
  for (const [path, m] of models) markModel(path, m);
}

export function reveal(line, column = 1) {
  if (!editor?.getModel()) return;
  editor.setPosition({ lineNumber: line, column });
  editor.revealLineInCenter(line);
  editor.focus();
}

// Status bar: fires with the caret position of the current editor (call again after each mountEditor).
export function onCursorChange(fn) {
  return editor?.onDidChangeCursorPosition((e) => fn(e.position));
}
