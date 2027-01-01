// Notebook editor for .ipynb files, in the editor area (#viewer): code and Markdown cells, Run Cell, Run All, outputs,
// a Python kernel on This computer (server/modules/notebook). The file stays the project document's text: every change
// is written back as nbformat 4, so Kiln saves it to the folder like any file.
// A session lives while the notebook's tab is open, so its kernel and outputs survive switching tabs; the view is drawn
// only while the tab is showing.
import './notebook.css';
import { loadMonaco as loadEditorMonaco } from '../vscode/start.js';
import { icon } from '../icons.js';
import { filesMap } from '../sync/files.js';
import { changeSpan } from '../search-model.js';
import { addOutput, newCell, notebookLanguage, outputView, parseNotebook, serializeNotebook } from './nb-model.js';
import { renderMarkdown } from './markdown.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FONT = "Menlo, Monaco, Consolas, 'Droid Sans Mono', 'Courier New', monospace";
const MAX_BYTES = 1_000_000; // Kiln saves files up to 1 MB (server/modules/folder/files.js)
const WRITE_MS = 300;
export const isNotebook = (path) => /\.ipynb$/i.test(path ?? '');

// The Monaco that the editor in use runs on (VS Code's in the desktop app with This computer), never a second copy in the page.
const loadMonaco = () => loadEditorMonaco().then(({ m }) => m);

const sessions = new Map(); // path -> session
let env = null; // { rt, toast, projectId, doc, canEdit, canRun } from the host
let listening = null;

// Called by the host when a project opens. canRun(): cells can run (a folder on This computer).
export function setNotebookHost(next) {
  closeAllNotebooks();
  env = next;
  listening ??= [
    next.rt.on('nb.output', (m) => byKernel(m.kernelId)?.onOutput(m)),
    next.rt.on('nb.clear', (m) => byKernel(m.kernelId)?.onClear(m)),
    next.rt.on('nb.done', (m) => byKernel(m.kernelId)?.onDone(m)),
    next.rt.on('nb.exit', (m) => byKernel(m.kernelId)?.onExit(m)),
    next.rt.on('nb.restarted', (m) => byKernel(m.kernelId)?.onRestarted()),
  ];
}
const byKernel = (id) => [...sessions.values()].find((s) => s.kernel.id === id);
export function closeNotebook(path) { sessions.get(path)?.close(); }
export function closeAllNotebooks() { for (const s of [...sessions.values()]) s.close(); }

// Draws the notebook at path into host. Returns { dispose } (the session and its kernel stay until closeNotebook).
export async function showNotebook(host, path) {
  const monaco = await loadMonaco();
  const s = sessions.get(path) ?? openSession(path);
  return s.mount(host, monaco);
}

function openSession(path) {
  const { doc, rt, toast, projectId } = env;
  const ytext = () => filesMap(doc).get(path);
  const s = {
    path, nb: null, error: '', lastText: null, dirty: new Map(), writeTimer: 0, tooBig: false,
    kernel: { id: null, state: 'off', python: '', error: '' }, running: new Set(), pendingClear: new Set(),
    view: null,
  };
  sessions.set(path, s);

  function load() {
    const text = ytext()?.toString() ?? '';
    const r = parseNotebook(text);
    s.lastText = text;
    s.nb = r.nb ?? null;
    s.error = r.error ?? '';
  }
  load();

  // Writes the notebook into the document. If the file changed meanwhile (Claude, another program, a teammate), that text
  // is read first and only the cells typed here are put over it, by cell id.
  function write() {
    clearTimeout(s.writeTimer); s.writeTimer = 0;
    const yt = ytext();
    if (!yt || !s.nb) return;
    const now = yt.toString();
    if (now !== s.lastText) {
      const r = parseNotebook(now);
      if (r.error) { s.error = 'The file changed and is not a notebook any more, so Kiln did not save over it. ' + r.error; s.view?.render(); return; }
      for (const c of r.nb.cells) if (s.dirty.has(c.id)) c.source = s.dirty.get(c.id);
      s.nb = r.nb;
      s.view?.render();
    }
    const text = serializeNotebook(s.nb);
    s.tooBig = new TextEncoder().encode(text).length > MAX_BYTES;
    s.dirty.clear();
    if (text !== now) {
      const c = changeSpan(now, text);
      doc.transact(() => { if (c.del) yt.delete(c.start, c.del); if (c.ins) yt.insert(c.start, c.ins); }, 'notebook');
    }
    s.lastText = text;
    s.view?.paintTop();
  }
  s.schedule = () => { clearTimeout(s.writeTimer); s.writeTimer = setTimeout(write, WRITE_MS); };
  s.flush = () => { if (s.writeTimer) write(); };

  // Changes from elsewhere redraw the notebook when nothing typed here is waiting to be written.
  const onDoc = (_u, origin) => {
    if (origin === 'notebook') return;
    const now = ytext()?.toString() ?? null;
    if (now === null || now === s.lastText) return;
    if (s.dirty.size || s.writeTimer) return s.schedule();
    load();
    s.view?.render();
  };
  doc.on('update', onDoc);

  const cellById = (id) => s.nb?.cells.find((c) => c.id === id);

  async function ensureKernel() {
    if (s.kernel.id) return true;
    if (!env.canRun()) { s.kernel.error = 'Cells run in the desktop app on This computer, in a folder you opened there.'; s.view?.paintTop(); return false; }
    if (s.kernel.state === 'starting') return false;
    s.flush();
    Object.assign(s.kernel, { state: 'starting', error: '' });
    s.view?.paintTop();
    try {
      const r = await rt.request({ t: 'nb.start', projectId, path }, 100000);
      if (!sessions.has(path)) { rt.request({ t: 'nb.stop', kernelId: r.kernelId }).catch(() => {}); return false; }
      Object.assign(s.kernel, { id: r.kernelId, state: 'idle', python: r.python });
      return true;
    } catch (e) {
      Object.assign(s.kernel, { state: 'off', error: e.message });
      return false;
    } finally { s.view?.paintTop(); }
  }

  s.run = async (ids) => {
    const cells = ids.map(cellById).filter((c) => c?.cell_type === 'code' && c.source.trim());
    if (!cells.length || !(await ensureKernel())) return;
    for (const c of cells) { c.outputs = []; c.execution_count = null; s.running.add(c.id); s.view?.paintCell(c.id); }
    s.kernel.state = 'busy';
    s.view?.paintTop();
    s.schedule();
    rt.request({ t: 'nb.run', kernelId: s.kernel.id, cells: cells.map((c) => ({ cellId: c.id, code: c.source })) }).catch((e) => {
      for (const c of cells) s.running.delete(c.id);
      s.kernel.state = 'idle';
      toast(e.message, 'triangle-alert');
      s.view?.render();
    });
  };
  s.interrupt = () => { if (s.kernel.id) rt.request({ t: 'nb.interrupt', kernelId: s.kernel.id }).catch((e) => toast(e.message, 'triangle-alert')); };
  s.restart = () => { if (s.kernel.id) rt.request({ t: 'nb.restart', kernelId: s.kernel.id }).catch((e) => toast(e.message, 'triangle-alert')); };

  s.onOutput = (m) => {
    const c = cellById(m.cellId);
    if (!c) return;
    if (s.pendingClear.delete(c.id)) c.outputs = [];
    addOutput(c, m.output);
    s.view?.paintOutputs(c.id);
    s.schedule();
  };
  s.onClear = (m) => {
    const c = cellById(m.cellId);
    if (!c) return;
    if (m.wait) s.pendingClear.add(c.id); else { c.outputs = []; s.view?.paintOutputs(c.id); s.schedule(); }
  };
  s.onDone = (m) => {
    const c = cellById(m.cellId);
    s.running.delete(m.cellId);
    s.pendingClear.delete(m.cellId);
    if (c && m.count != null) c.execution_count = m.count;
    if (!s.running.size && s.kernel.id) s.kernel.state = 'idle';
    s.view?.paintCell(m.cellId);
    s.view?.paintTop();
    s.schedule();
  };
  s.onExit = (m) => {
    Object.assign(s.kernel, { id: null, state: 'off', error: m.message });
    s.running.clear();
    s.view?.render();
  };
  s.onRestarted = () => { s.running.clear(); s.kernel.state = 'idle'; toast('The kernel restarted. Variables are cleared.', 'info'); s.view?.render(); };

  s.close = () => {
    s.flush();
    s.view?.dispose();
    doc.off('update', onDoc);
    if (s.kernel.id) rt.request({ t: 'nb.stop', kernelId: s.kernel.id }).catch(() => {});
    sessions.delete(path);
  };

  s.mount = (host, monaco) => mountView(s, host, monaco, { canEdit: env.canEdit, toast });
  return s;
}

// ---------- Drawing ----------
function mountView(s, host, monaco, { canEdit, toast }) {
  s.view?.dispose();
  host.replaceChildren();
  host.hidden = false;
  const root = document.createElement('div');
  root.className = 'nb';
  root.innerHTML = '<div class="nb-top" role="toolbar" aria-label="Notebook"></div><div class="nb-banner" role="alert" hidden></div><div class="nb-cells"></div>';
  host.append(root);
  const top = root.querySelector('.nb-top'), banner = root.querySelector('.nb-banner'), list = root.querySelector('.nb-cells');
  const editors = new Map(); // cell id -> { editor, model }
  let editing = new Set(); // Markdown cells open for editing
  let selected = null;
  const lang = () => (s.nb ? notebookLanguage(s.nb) : 'python');

  function paintTop() {
    const k = s.kernel;
    const state = k.state === 'starting' ? 'Starting the kernel…' : k.state === 'busy' ? `${k.python} · Running` : k.id ? k.python : 'Kernel not started';
    top.innerHTML = `
      ${canEdit() ? `<button class="btn ghost" data-nb="add-code" title="Add a code cell at the end">${icon('add', 14)} Code</button>
      <button class="btn ghost" data-nb="add-md" title="Add a Markdown cell at the end">${icon('add', 14)} Markdown</button>
      <span class="nb-sep"></span>
      <button class="btn ghost" data-nb="run-all" ${s.nb ? '' : 'disabled'}>${icon('run-all', 14)} Run All</button>
      <button class="btn ghost" data-nb="interrupt" ${k.state === 'busy' ? '' : 'disabled'}>${icon('debug-stop', 14)} Interrupt</button>
      <button class="btn ghost" data-nb="restart" ${k.id ? '' : 'disabled'}>${icon('debug-restart', 14)} Restart</button>
      <button class="btn ghost" data-nb="clear-all" ${s.nb ? '' : 'disabled'}>${icon('clear-all', 14)} Clear All Outputs</button>` : ''}
      <span class="nb-grow"></span>
      <button class="btn ghost" data-nb="as-text" title="Edit the file's JSON in the text editor">${icon('file-code', 14)} Open as Text</button>
      <span class="nb-kernel" role="status">${icon('notebook', 14)} ${esc(state)}</span>`;
    const msg = s.error || k.error || (s.tooBig ? 'This notebook with its outputs is over 1 MB, so Kiln cannot save it to the folder. Clear some outputs (Clear All Outputs) to save it again.' : '');
    banner.hidden = !msg;
    banner.innerHTML = msg ? `${icon('warning', 14)}<span>${esc(msg)}</span>` : '';
  }

  function outputsHtml(c) {
    return c.outputs.map((o) => {
      const v = outputView(o);
      if (v.kind === 'image') return `<img class="nb-img" alt="Picture output" src="${esc(v.src)}">`;
      return v.text ? `<pre class="nb-out nb-${v.kind}">${esc(v.text)}</pre>` : '';
    }).join('');
  }

  function cellHtml(c, i) {
    const run = s.running.has(c.id);
    const count = c.cell_type === 'code' ? `[${run ? '*' : esc(c.execution_count ?? ' ')}]` : ''; // from the file: escaped
    const md = c.cell_type === 'markdown' && !editing.has(c.id);
    return `<div class="nb-cell nb-${c.cell_type} ${selected === c.id ? 'sel' : ''}" data-id="${esc(c.id)}" tabindex="-1">
      <div class="nb-gutter">
        ${c.cell_type === 'code' && canEdit() ? `<button class="icon-btn nb-run" data-nb="run" title="Run Cell (Ctrl+Enter)" aria-label="Run cell ${i + 1}">${icon(run ? 'loading' : 'play', 14, run ? 'codicon-modifier-spin' : '')}</button>` : ''}
        <span class="nb-count">${count}</span>
      </div>
      <div class="nb-body">
        ${md ? `<div class="nb-md" data-nb="edit-md" title="Double-click to edit">${renderMarkdown(c.source) || '<p class="nb-ph">Empty Markdown cell. Double-click to write.</p>'}</div>` : '<div class="nb-editor"></div>'}
        ${c.cell_type === 'code' ? `<div class="nb-outputs" aria-live="polite">${outputsHtml(c)}</div>` : ''}
      </div>
      ${canEdit() ? `<div class="nb-acts">
        ${c.cell_type === 'markdown' && editing.has(c.id) ? `<button class="icon-btn" data-nb="done-md" title="Show the Markdown (Shift+Enter)" aria-label="Show the Markdown">${icon('check', 14)}</button>` : ''}
        <button class="icon-btn" data-nb="up" title="Move Cell Up" aria-label="Move cell up" ${i ? '' : 'disabled'}>${icon('arrow-up', 14)}</button>
        <button class="icon-btn" data-nb="down" title="Move Cell Down" aria-label="Move cell down" ${i < s.nb.cells.length - 1 ? '' : 'disabled'}>${icon('arrow-down', 14)}</button>
        <button class="icon-btn" data-nb="delete" title="Delete Cell" aria-label="Delete cell">${icon('trash', 14)}</button>
      </div>` : ''}
    </div>
    ${canEdit() ? `<div class="nb-insert"><button class="btn ghost" data-nb="ins-code" data-after="${esc(c.id)}">${icon('add', 12)} Code</button><button class="btn ghost" data-nb="ins-md" data-after="${esc(c.id)}">${icon('add', 12)} Markdown</button></div>` : ''}`;
  }

  function makeEditor(c, el) {
    const model = monaco.editor.createModel(c.source, c.cell_type === 'code' ? lang() : c.cell_type === 'markdown' ? 'markdown' : 'plaintext');
    const editor = monaco.editor.create(el, {
      model, theme: 'kiln-dark', fontFamily: FONT, fontSize: 14, lineHeight: 19, readOnly: !canEdit(),
      minimap: { enabled: false }, lineNumbers: 'off', glyphMargin: false, folding: false, lineDecorationsWidth: 8,
      scrollBeyondLastLine: false, automaticLayout: true, renderLineHighlight: 'none', overviewRulerLanes: 0,
      scrollbar: { vertical: 'hidden', alwaysConsumeMouseWheel: false, horizontalScrollbarSize: 8 }, wordWrap: 'on', padding: { top: 6, bottom: 6 },
    });
    const fit = () => { el.style.height = `${Math.max(31, editor.getContentHeight())}px`; editor.layout(); };
    editor.onDidContentSizeChange(fit);
    fit();
    model.onDidChangeContent(() => { c.source = model.getValue(); s.dirty.set(c.id, c.source); s.schedule(); });
    editor.onDidFocusEditorText(() => select(c.id));
    // addAction, not addCommand: a command's keys would go to the last cell made, whichever cell has focus.
    editor.addAction({ id: 'kiln.nb.run', label: 'Run Cell', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter], run: () => runOne(c.id, false) });
    editor.addAction({ id: 'kiln.nb.runNext', label: 'Run Cell and Select Below', keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.Enter], run: () => runOne(c.id, true) });
    editors.set(c.id, { editor, model });
  }

  function disposeEditors() { for (const { editor, model } of editors.values()) { editor.dispose(); model.dispose(); } editors.clear(); }

  function render() {
    const focusId = [...editors].find(([, e]) => e.editor.hasTextFocus())?.[0];
    disposeEditors();
    paintTop();
    if (!s.nb) { list.innerHTML = ''; return; }
    list.innerHTML = s.nb.cells.length ? s.nb.cells.map(cellHtml).join('') : `<p class="nb-empty">This notebook has no cells yet.${canEdit() ? ' Add a code or Markdown cell above.' : ''}</p>`;
    for (const c of s.nb.cells) {
      const el = list.querySelector(`[data-id="${CSS.escape(c.id)}"] .nb-editor`);
      if (el) makeEditor(c, el);
    }
    if (focusId) editors.get(focusId)?.editor.focus();
  }
  function paintCell(id) {
    const c = s.nb?.cells.find((x) => x.id === id);
    const el = list.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!c || !el) return;
    const i = s.nb.cells.indexOf(c);
    const tmp = document.createElement('div');
    tmp.innerHTML = cellHtml(c, i);
    el.querySelector('.nb-gutter').replaceWith(tmp.querySelector('.nb-gutter'));
    paintOutputs(id);
  }
  function paintOutputs(id) {
    const c = s.nb?.cells.find((x) => x.id === id);
    const el = list.querySelector(`[data-id="${CSS.escape(id)}"] .nb-outputs`);
    if (c && el) el.innerHTML = outputsHtml(c);
  }
  function select(id) {
    selected = id;
    for (const el of list.querySelectorAll('.nb-cell')) el.classList.toggle('sel', el.dataset.id === id);
  }

  // Shift+Enter: run, then go to the next cell (a new code cell at the end, as in Jupyter).
  function runOne(id, next) {
    const c = s.nb.cells.find((x) => x.id === id);
    if (!c) return;
    if (c.cell_type === 'markdown') { editing.delete(id); render(); } else s.run([id]);
    if (!next) return;
    const i = s.nb.cells.indexOf(c);
    if (i === s.nb.cells.length - 1 && canEdit()) { insert('code', i + 1); return; }
    const after = s.nb.cells[i + 1];
    if (after) { select(after.id); editors.get(after.id)?.editor.focus(); list.querySelector(`[data-id="${CSS.escape(after.id)}"]`)?.scrollIntoView({ block: 'nearest' }); }
  }
  function insert(type, at) {
    const c = newCell(type);
    s.nb.cells.splice(at, 0, c);
    if (type === 'markdown') editing.add(c.id);
    s.dirty.set(c.id, '');
    s.schedule();
    render();
    select(c.id);
    editors.get(c.id)?.editor.focus();
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-nb]');
    const cellEl = e.target.closest('.nb-cell');
    if (cellEl) select(cellEl.dataset.id);
    if (!b || !s.nb && !['as-text'].includes(b.dataset.nb)) return;
    const id = cellEl?.dataset.id;
    const i = id ? s.nb.cells.findIndex((c) => c.id === id) : -1;
    switch (b.dataset.nb) {
      case 'run': s.run([id]); break;
      case 'run-all': s.run(s.nb.cells.map((c) => c.id)); break;
      case 'interrupt': s.interrupt(); break;
      case 'restart': s.restart(); break;
      case 'clear-all': for (const c of s.nb.cells) if (c.cell_type === 'code') { c.outputs = []; c.execution_count = null; } s.schedule(); render(); break;
      case 'add-code': insert('code', s.nb.cells.length); break;
      case 'add-md': insert('markdown', s.nb.cells.length); break;
      case 'ins-code': case 'ins-md': insert(b.dataset.nb === 'ins-code' ? 'code' : 'markdown', s.nb.cells.findIndex((c) => c.id === b.dataset.after) + 1); break;
      case 'up': case 'down': {
        const j = i + (b.dataset.nb === 'up' ? -1 : 1);
        if (i < 0 || j < 0 || j >= s.nb.cells.length) break;
        [s.nb.cells[i], s.nb.cells[j]] = [s.nb.cells[j], s.nb.cells[i]];
        s.schedule(); render(); break;
      }
      case 'delete': s.nb.cells.splice(i, 1); s.schedule(); render(); break;
      case 'done-md': editing.delete(id); render(); break;
      case 'as-text': s.flush(); s.view?.onAsText?.(); break;
      default:
    }
  });
  root.addEventListener('dblclick', (e) => {
    const md = e.target.closest('[data-nb="edit-md"]');
    if (!md || !canEdit()) return;
    const id = md.closest('.nb-cell').dataset.id;
    editing.add(id); render();
    editors.get(id)?.editor.focus();
  });

  const view = {
    render, paintTop, paintCell, paintOutputs,
    onAsText: null,
    dispose() { disposeEditors(); root.remove(); if (s.view === view) s.view = null; },
  };
  s.view = view;
  render();
  return view;
}
