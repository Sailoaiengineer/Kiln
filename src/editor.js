import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import TsWorker from 'monaco-editor/languages/features/typescript/ts.worker?worker';
import JsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';
import CssWorker from 'monaco-editor/languages/features/css/css.worker?worker';
import { filesMap } from './sync/files.js';
import { bindEditor } from './sync/monaco-binding.js';
import { toMonacoMarkers } from './run/diagnostics.js';
import { registerFormatters } from './run/format.js';

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    if (label === 'json') return new JsonWorker();
    if (label === 'css') return new CssWorker();
    return new EditorWorker();
  },
};

// Kiln doesn't load project type definitions, so unresolved imports would paint every file red.
const tsd = monaco.typescript?.typescriptDefaults ?? monaco.languages.typescript?.typescriptDefaults;
tsd?.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: true });
tsd?.setCompilerOptions({ jsx: 2 });

let projectId = null; // set by attachProject; Format Document posts to this project
registerFormatters(monaco, () => projectId);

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

const EXT = { js: 'javascript', mjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', rs: 'rust', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', go: 'go', java: 'java', rb: 'ruby', php: 'php', sh: 'shell', html: 'html', css: 'css', json: 'json', md: 'markdown', yml: 'yaml', yaml: 'yaml', toml: 'ini', sql: 'sql' };
export const langOf = (p) => EXT[p.split('.').pop().toLowerCase()] ?? 'plaintext';

// One Monaco model per path while a project is open; contents come from the project's Y.Doc through y-monaco.
const models = new Map();
export const modelFor = (path) => {
  if (!models.has(path)) models.set(path, monaco.editor.createModel('', langOf(path), monaco.Uri.parse('file:///' + path)));
  return models.get(path);
};

let editor, binding, current, doc, awareness;
const viewStates = {};

export function mountEditor(el) {
  editor = monaco.editor.create(el, {
    model: null, theme: 'kiln-dark',
    fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 13, lineHeight: 20,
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
  lastDiff = monaco.editor.createDiffEditor(el, { theme: 'kiln-dark', readOnly: true, renderSideBySide: false, automaticLayout: true, minimap: { enabled: false }, fontFamily: "'JetBrains Mono', monospace", fontSize: 12, lineHeight: 18, scrollBeyondLastLine: false });
  lastDiff.setModel({ original: dOrig, modified: dMod });
  return lastDiff;
}
