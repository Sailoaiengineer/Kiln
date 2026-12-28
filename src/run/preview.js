import { filesMap } from '../sync/files.js';
// Live preview panel: toolbar, a sandboxed iframe on a capability URL (/preview/<id>/), and a console fed by the server-injected hook.
import { post } from '../api.js';
import { icon } from '../icons.js';
import { FILTERS, VIEWPORTS, countLevels, dimsLabel, filterRows, fitScale, groupRepeats, isLongEntry, oneLine, pushHistory, recall, splitRefs } from './preview-logic.js';
import './preview.css';

const DEBOUNCE_MS = 400;
const MAX_LINES = 500;
const MAX_ARGS = 20;
const MAX_ARG_CHARS = 2048;
const MAX_CODE_CHARS = 10000;
const FRAME_LEVELS = ['log', 'info', 'debug', 'table', 'warn', 'error', 'result']; // what the hook sends
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');
const cleanPath = (p) => p.trim().replace(/^\/+/, '');
const VIEWS = {
  loading: () => '<div class="pv-spin" aria-hidden="true"></div><div class="title">Starting preview</div>',
  empty: () => `${icon('file-code', 28)}<div class="title">Nothing to preview yet</div><div class="pv-hint">Create an HTML file such as index.html and it appears here.</div>`,
  error: (msg) => `${icon('triangle-alert', 28)}<div class="title">Preview unavailable</div><div class="pv-hint">${esc(msg)}</div><button class="btn ghost" data-act="retry">Try again</button>`,
};

// host holds the toolbar and the page (the editor area's preview pane); consoleHost holds the console (the panel's Debug Console tab).
export function mountPreview(host, { projectId, doc, onOpenLocation, consoleHost }) {
  const files = doc.getMap('files');
  const sizes = VIEWPORTS.map((v) => `<option value="${v.id}">${v.label}</option>`).join('');
  const filters = FILTERS.map(([id, label]) => `<button class="pv-filter" data-act="filter" data-filter="${id}" aria-pressed="${id === 'all'}">${label}<span class="pv-fc">0</span></button>`).join('');
  host.innerHTML = `<div class="pv">
    <div class="pv-bar">
      <button class="icon-btn" data-act="back" aria-label="Back" title="Back" disabled>${icon('chevron-right', 16, 'pv-flip')}</button>
      <button class="icon-btn" data-act="forward" aria-label="Forward" title="Forward" disabled>${icon('chevron-right', 16)}</button>
      <button class="icon-btn" data-act="reload" aria-label="Reload preview" title="Reload">${icon('redo-2', 15)}</button>
      <label class="pv-addr"><span class="sr">Path in project, press Enter to open</span><input class="pv-input mono" spellcheck="false" autocomplete="off" value="/"></label>
      <select class="pv-size" aria-label="Viewport size" title="Viewport size">${sizes}</select>
      <button class="icon-btn" data-act="open" aria-label="Open preview in new tab" title="Open in new tab">${icon('arrow-right', 15, 'pv-ne')}</button>
      <button class="pv-switch" data-act="auto" role="switch" aria-checked="true" title="Reload when project files change"><i aria-hidden="true"></i>Auto-reload</button>
    </div>
    <div class="pv-stage">
      <iframe class="pv-frame" title="Live preview" sandbox="allow-scripts allow-forms allow-modals"></iframe>
      <div class="pv-state empty" hidden></div>
      <span class="pv-dims" hidden></span>
    </div>
  </div>`;
  consoleHost.innerHTML = `<section class="pv-console" data-open="true" aria-label="Preview console">
      <div class="pv-console-bar">
        <button class="pv-console-toggle" data-act="console" aria-expanded="true">${icon('chevron-down', 13)}Console<span class="pv-count" hidden>0</span></button>
        <div class="pv-filters" role="group" aria-label="Show levels">${filters}</div>
        <button class="pv-switch" data-act="preserve" role="switch" aria-checked="false" title="Keep the console when the preview reloads">Preserve log</button>
        <button class="icon-btn" data-act="clear" aria-label="Clear console" title="Clear console">${icon('trash-2', 14)}</button>
      </div>
      <div class="pv-log" role="log" aria-live="off" aria-label="Console output" tabindex="0"><p class="pv-quiet">No console output yet.</p></div>
      <label class="pv-repl"><span class="pv-prompt" aria-hidden="true">&gt;</span><input class="pv-repl-input mono" spellcheck="false" autocomplete="off" maxlength="${MAX_CODE_CHARS}" aria-label="Evaluate in the preview" placeholder="Evaluate in the preview"></label>
      <p class="sr" aria-live="polite" data-announce></p>
    </section>`;
  const $ = (sel) => host.querySelector(sel) ?? consoleHost.querySelector(sel);
  const frame = $('.pv-frame');
  const stateEl = $('.pv-state');
  const addr = $('.pv-input');
  const back = $('[data-act="back"]');
  const forwardBtn = $('[data-act="forward"]');
  const sizeSel = $('.pv-size');
  const dimsEl = $('.pv-dims');
  const stageEl = $('.pv-stage');
  const autoBtn = $('[data-act="auto"]');
  const preserveBtn = $('[data-act="preserve"]');
  const consoleEl = $('.pv-console');
  const consoleBtn = $('[data-act="console"]');
  const logEl = $('.pv-log');
  const quiet = $('.pv-quiet');
  const countEl = $('.pv-count');
  const filterBtns = [...consoleHost.querySelectorAll('[data-act="filter"]')];
  const repl = $('.pv-repl-input');
  const announce = $('[data-announce]');

  let base = null; // '/preview/<capId>/' from the server
  let path = ''; // project path shown in the address field
  const trail = []; // earlier paths, for Back (the iframe's own history is cross-origin)
  const forward = []; // paths Back stepped over, for Forward
  let view = 'loading'; // 'loading' | 'empty' | 'error' | null = frame showing
  let navSeq = 0;
  let timer = 0;
  let disposed = false;
  let entries = []; // console entries, newest last, at most MAX_LINES
  let nextId = 0;
  let filter = 'all';
  const expanded = new Set(); // ids of collapsed-by-default entries the user opened
  let history = []; // REPL input, for Up/Down
  let histIndex = 0;
  let viewport = VIEWPORTS[0];
  let renderQueued = false;

  const hasHtml = () => [...filesMap(doc).keys()].some((p) => /\.(html?|reel)$/i.test(p));
  const setView = (kind, msg = '') => {
    view = kind;
    frame.hidden = kind !== null;
    stateEl.hidden = kind === null;
    stateEl.innerHTML = kind ? VIEWS[kind](msg) : '';
  };
  const showAddr = () => { addr.value = '/' + path; };
  const updateBack = () => { back.disabled = trail.length === 0; forwardBtn.disabled = forward.length === 0; };

  // A preset keeps its real size and is scaled to fit the stage; the frame is centred with a transform.
  const applySize = () => {
    const sized = viewport.width !== undefined;
    frame.classList.toggle('pv-sized', sized);
    dimsEl.hidden = !sized;
    if (!sized) { frame.removeAttribute('style'); return; }
    const scale = fitScale(viewport.width, viewport.height, stageEl.clientWidth, stageEl.clientHeight);
    Object.assign(frame.style, { width: `${viewport.width}px`, height: `${viewport.height}px`, transform: `translate(-50%, -50%) scale(${scale})` });
    dimsEl.textContent = dimsLabel(viewport, scale);
  };
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => applySize());
  ro?.observe(stageEl);

  // The capability lapses after an hour. The server answers 404 on its root once it has lapsed or access was removed.
  const stillValid = async () => {
    const r = await fetch(base);
    r.body?.cancel();
    return r.status !== 404;
  };
  const ensureBase = async () => {
    if (!base || !(await stillValid())) base = (await post(`/api/preview/${encodeURIComponent(projectId)}`)).url;
    return base;
  };

  // Clears the console when the frame loads a new page, unless "Preserve log" is on. model: the viewer page for 3D models.
  const show = async (p, { model = false } = {}) => {
    if (disposed) return;
    const seq = ++navSeq;
    if (!model && !hasHtml()) return setView('empty');
    if (view === 'empty' || view === 'error') setView('loading');
    try {
      const url = await ensureBase();
      if (seq === navSeq && !disposed) {
        if (preserveBtn.getAttribute('aria-checked') !== 'true') clearLog();
        frame.src = `${url}${model ? '__model/' : encodePath(p)}?r=${Date.now()}`;
      }
    } catch (e) {
      if (seq === navSeq && !disposed) setView('error', e.message);
    }
  };

  const setPath = (p) => {
    const next = cleanPath(p);
    if (next !== path) { trail.push(path); path = next; forward.length = 0; }
    showAddr();
    updateBack();
    show(path);
  };
  const goBack = () => {
    if (!trail.length) return;
    forward.push(path);
    path = trail.pop();
    showAddr();
    updateBack();
    show(path);
  };
  const goForward = () => {
    if (!forward.length) return;
    trail.push(path);
    path = forward.pop();
    showAddr();
    updateBack();
    show(path);
  };
  const openTab = async () => {
    try {
      const url = await ensureBase();
      window.open(url + encodePath(path), '_blank', 'noopener');
    } catch (e) {
      addEntry('error', `Could not open the preview: ${e.message}`);
    }
  };

  // ---- console ----
  // Entries are stored raw and grouped on each render, so the repeat counts and filter counts stay exact.
  const rowEl = (row) => {
    const collapsible = row.json && isLongEntry(row.text);
    const open = !collapsible || expanded.has(row.id);
    const el = document.createElement('div');
    el.className = `pv-line ${row.level}`;
    const text = document.createElement('span');
    text.className = 'pv-text';
    for (const p of splitRefs(open ? row.text : oneLine(row.text))) {
      if (!p.file) { text.append(p.text); continue; }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pv-loc';
      b.textContent = p.text;
      b.title = `Open ${p.file} at line ${p.line}`;
      Object.assign(b.dataset, { file: p.file, line: p.line, column: p.column });
      text.append(b);
    }
    el.append(text);
    if (row.count > 1) {
      const n = document.createElement('span');
      n.className = 'pv-rep';
      n.textContent = row.count;
      n.title = `Repeated ${row.count} times`;
      el.append(n);
    }
    if (collapsible) {
      const t = document.createElement('button');
      t.type = 'button';
      t.className = 'pv-more';
      t.dataset.act = 'expand';
      t.dataset.id = row.id;
      t.setAttribute('aria-expanded', String(open));
      t.textContent = open ? 'Collapse' : 'Expand';
      el.append(t);
    }
    return el;
  };
  const render = () => {
    renderQueued = false;
    if (disposed) return;
    const rows = groupRepeats(entries);
    const counts = countLevels(rows);
    const shown = filterRows(rows, filter).map(rowEl);
    const atEnd = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 4;
    quiet.textContent = entries.length ? 'Nothing matches this filter.' : 'No console output yet.';
    logEl.replaceChildren(...(shown.length ? shown : [quiet]));
    if (atEnd) logEl.scrollTop = logEl.scrollHeight;
    for (const b of filterBtns) {
      b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
      b.querySelector('.pv-fc').textContent = counts[b.dataset.filter];
    }
    countEl.textContent = counts.error;
    countEl.hidden = counts.error === 0;
  };
  const schedule = () => { if (!renderQueued) { renderQueued = true; requestAnimationFrame(render); } };
  const addEntry = (level, text, json = false) => {
    entries.push({ id: ++nextId, level, text, json });
    if (entries.length > MAX_LINES) expanded.delete(entries.shift().id);
    if (level === 'error') announce.textContent = text.slice(0, 200); // only errors are announced
    schedule();
  };
  const clearLog = () => {
    entries = [];
    expanded.clear();
    announce.textContent = '';
    render();
  };

  // Only the preview's own window may post here; the hook sets kilnPreview on every message it sends.
  const onMessage = (e) => {
    if (e.source !== frame.contentWindow || !e.data?.kilnPreview) return;
    const level = FRAME_LEVELS.includes(e.data.level) ? e.data.level : 'log';
    const args = Array.isArray(e.data.args) ? e.data.args.slice(0, MAX_ARGS) : [];
    addEntry(level, args.map((a) => String(a).slice(0, MAX_ARG_CHARS)).join(' '), e.data.json === true);
  };
  // The code runs in the preview frame, which is sandboxed with an opaque origin (see the hook in server/modules/run/preview.js).
  // Its result comes back through onMessage as a 'result' or 'error' entry.
  const onReplKey = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const code = repl.value;
      if (!code.trim()) return;
      if (view !== null) return addEntry('warn', 'The preview is not running yet.');
      history = pushHistory(history, code);
      histIndex = history.length;
      repl.value = '';
      addEntry('echo', code);
      frame.contentWindow?.postMessage({ kilnPreviewEval: true, code }, '*');
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const r = recall(history, histIndex, e.key === 'ArrowUp' ? -1 : 1);
      histIndex = r.index;
      repl.value = r.value;
    }
  };

  const onChange = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (autoBtn.getAttribute('aria-checked') === 'true') show(path); }, DEBOUNCE_MS);
  };
  const onClick = (e) => {
    const loc = e.target.closest('.pv-loc');
    if (loc) { onOpenLocation?.(loc.dataset.file, Number(loc.dataset.line), Number(loc.dataset.column)); return; }
    const el = e.target.closest('[data-act]');
    const act = el?.dataset.act;
    if (act === 'back') goBack();
    else if (act === 'forward') goForward();
    else if (act === 'reload' || act === 'retry') show(path);
    else if (act === 'open') openTab();
    else if (act === 'auto' || act === 'preserve') el.setAttribute('aria-checked', String(el.getAttribute('aria-checked') !== 'true'));
    else if (act === 'console') {
      const open = consoleEl.dataset.open !== 'true';
      consoleEl.dataset.open = String(open);
      consoleBtn.setAttribute('aria-expanded', String(open));
    } else if (act === 'clear') clearLog();
    else if (act === 'filter') { filter = el.dataset.filter; render(); }
    else if (act === 'expand') {
      const id = Number(el.dataset.id);
      if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
      render();
    }
  };
  const onKey = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); setPath(addr.value); }
    else if (e.key === 'Escape') { showAddr(); addr.blur(); }
  };
  const onSize = () => {
    viewport = VIEWPORTS.find((v) => v.id === sizeSel.value) ?? VIEWPORTS[0];
    applySize();
  };
  // The first load event after a src is set means the page is up; the blank iframe fires one before that.
  const onLoad = () => { if (view === 'loading' && frame.hasAttribute('src')) setView(null); };

  host.addEventListener('click', onClick);
  consoleHost.addEventListener('click', onClick);
  addr.addEventListener('keydown', onKey);
  repl.addEventListener('keydown', onReplKey);
  sizeSel.addEventListener('change', onSize);
  frame.addEventListener('load', onLoad);
  window.addEventListener('message', onMessage);
  files.observeDeep(onChange);
  setView('loading');
  applySize();
  render();
  show(path);

  return {
    reload: () => show(path),
    setPath,
    showModel: () => show(path, { model: true }),
    frameWindow: () => frame.contentWindow, // the model viewer's window: the only one its replies come from
    dispose() {
      disposed = true;
      clearTimeout(timer);
      ro?.disconnect();
      files.unobserveDeep(onChange);
      window.removeEventListener('message', onMessage);
      host.removeEventListener('click', onClick);
      consoleHost.removeEventListener('click', onClick);
      host.innerHTML = '';
      consoleHost.innerHTML = ''; // the Debug Console tab falls back to its placeholder
    },
  };
}
