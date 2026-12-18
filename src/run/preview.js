import { filesMap } from '../sync/files.js';
// Live preview panel: toolbar, a sandboxed iframe on a capability URL (/preview/<id>/), and a console fed by the server-injected hook.
import { post } from '../api.js';
import { icon } from '../icons.js';
import './preview.css';

const DEBOUNCE_MS = 400;
const MAX_LINES = 500;
const MAX_ARGS = 20;
const MAX_ARG_CHARS = 2048;
const LEVELS = ['log', 'info', 'warn', 'error'];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');
const cleanPath = (p) => p.trim().replace(/^\/+/, '');
const VIEWS = {
  loading: () => '<div class="pv-spin" aria-hidden="true"></div><div class="title">Starting preview</div>',
  empty: () => `${icon('file-code', 28)}<div class="title">Nothing to preview yet</div><div class="pv-hint">Create an HTML file such as index.html and it appears here.</div>`,
  error: (msg) => `${icon('triangle-alert', 28)}<div class="title">Preview unavailable</div><div class="pv-hint">${esc(msg)}</div><button class="btn ghost" data-act="retry">Try again</button>`,
};

export function mountPreview(host, { projectId, doc }) {
  const files = doc.getMap('files');
  host.innerHTML = `<div class="pv">
    <div class="pv-bar">
      <button class="icon-btn" data-act="back" aria-label="Back" title="Back" disabled>${icon('chevron-right', 16, 'pv-flip')}</button>
      <button class="icon-btn" data-act="reload" aria-label="Reload preview" title="Reload">${icon('redo-2', 15)}</button>
      <label class="pv-addr"><span class="sr">Path in project, press Enter to open</span><input class="pv-input mono" spellcheck="false" autocomplete="off" value="/"></label>
      <button class="icon-btn" data-act="open" aria-label="Open preview in new tab" title="Open in new tab">${icon('arrow-right', 15, 'pv-ne')}</button>
      <button class="pv-switch" data-act="auto" role="switch" aria-checked="true" title="Reload when project files change"><i aria-hidden="true"></i>Auto-reload</button>
    </div>
    <div class="pv-stage">
      <iframe class="pv-frame" title="Live preview" sandbox="allow-scripts allow-forms allow-modals"></iframe>
      <div class="pv-state empty" hidden></div>
    </div>
    <section class="pv-console" data-open="true" aria-label="Preview console">
      <div class="pv-console-bar">
        <button class="pv-console-toggle" data-act="console" aria-expanded="true">${icon('chevron-down', 13)}Console<span class="pv-count" hidden>0</span></button>
        <button class="icon-btn" data-act="clear" aria-label="Clear console" title="Clear console">${icon('trash-2', 14)}</button>
      </div>
      <div class="pv-log" role="log" tabindex="0"><p class="pv-quiet">No console output yet.</p></div>
    </section>
  </div>`;
  const $ = (sel) => host.querySelector(sel);
  const frame = $('.pv-frame');
  const stateEl = $('.pv-state');
  const addr = $('.pv-input');
  const back = $('[data-act="back"]');
  const autoBtn = $('[data-act="auto"]');
  const consoleEl = $('.pv-console');
  const consoleBtn = $('[data-act="console"]');
  const logEl = $('.pv-log');
  const quiet = $('.pv-quiet');
  const countEl = $('.pv-count');

  let base = null; // '/preview/<capId>/' from the server
  let path = ''; // project path shown in the address field
  const trail = []; // earlier paths, for Back (the iframe's own history is cross-origin)
  let view = 'loading'; // 'loading' | 'empty' | 'error' | null = frame showing
  let navSeq = 0;
  let timer = 0;
  let errors = 0;
  let lines = 0;
  let disposed = false;

  const hasHtml = () => [...filesMap(doc).keys()].some((p) => /\.html?$/i.test(p));
  const setView = (kind, msg = '') => {
    view = kind;
    frame.hidden = kind !== null;
    stateEl.hidden = kind === null;
    stateEl.innerHTML = kind ? VIEWS[kind](msg) : '';
  };
  const showAddr = () => { addr.value = '/' + path; };
  const updateBack = () => { back.disabled = trail.length === 0; };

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

  const show = async (p) => {
    if (disposed) return;
    const seq = ++navSeq;
    if (!hasHtml()) return setView('empty');
    if (view === 'empty' || view === 'error') setView('loading');
    try {
      const url = await ensureBase();
      if (seq === navSeq && !disposed) frame.src = `${url}${encodePath(p)}?r=${Date.now()}`;
    } catch (e) {
      if (seq === navSeq && !disposed) setView('error', e.message);
    }
  };

  const setPath = (p) => {
    const next = cleanPath(p);
    if (next !== path) { trail.push(path); path = next; }
    showAddr();
    updateBack();
    show(path);
  };
  const goBack = () => {
    if (!trail.length) return;
    path = trail.pop();
    showAddr();
    updateBack();
    show(path);
  };
  const openTab = async () => {
    try {
      const url = await ensureBase();
      window.open(url + encodePath(path), '_blank', 'noopener');
    } catch (e) {
      append('error', `Could not open the preview: ${e.message}`);
    }
  };

  const append = (level, text) => {
    const atEnd = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 4;
    logEl.insertAdjacentHTML('beforeend', `<div class="pv-line ${level}">${esc(text)}</div>`);
    lines++;
    if (lines > MAX_LINES) { logEl.querySelector('.pv-line').remove(); lines--; }
    quiet.hidden = true;
    if (atEnd) logEl.scrollTop = logEl.scrollHeight;
    if (level === 'error') { errors++; countEl.textContent = errors; countEl.hidden = false; }
  };
  const clear = () => {
    logEl.querySelectorAll('.pv-line').forEach((n) => n.remove());
    lines = 0; errors = 0;
    countEl.hidden = true;
    quiet.hidden = false;
  };

  // Only the preview's own window may post here; the hook sets kilnPreview on every message it sends.
  const onMessage = (e) => {
    if (e.source !== frame.contentWindow || !e.data?.kilnPreview) return;
    const level = LEVELS.includes(e.data.level) ? e.data.level : 'log';
    const args = Array.isArray(e.data.args) ? e.data.args.slice(0, MAX_ARGS) : [];
    append(level, args.map((a) => String(a).slice(0, MAX_ARG_CHARS)).join(' '));
  };
  const onChange = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (autoBtn.getAttribute('aria-checked') === 'true') show(path); }, DEBOUNCE_MS);
  };
  const onClick = (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'back') goBack();
    else if (act === 'reload' || act === 'retry') show(path);
    else if (act === 'open') openTab();
    else if (act === 'auto') autoBtn.setAttribute('aria-checked', String(autoBtn.getAttribute('aria-checked') !== 'true'));
    else if (act === 'console') {
      const open = consoleEl.dataset.open !== 'true';
      consoleEl.dataset.open = String(open);
      consoleBtn.setAttribute('aria-expanded', String(open));
    } else if (act === 'clear') clear();
  };
  const onKey = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); setPath(addr.value); }
    else if (e.key === 'Escape') { showAddr(); addr.blur(); }
  };
  // The first load event after a src is set means the page is up; the blank iframe fires one before that.
  const onLoad = () => { if (view === 'loading' && frame.hasAttribute('src')) setView(null); };

  host.addEventListener('click', onClick);
  addr.addEventListener('keydown', onKey);
  frame.addEventListener('load', onLoad);
  window.addEventListener('message', onMessage);
  files.observeDeep(onChange);
  setView('loading');
  show(path);

  return {
    reload: () => show(path),
    setPath,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      files.unobserveDeep(onChange);
      window.removeEventListener('message', onMessage);
      host.removeEventListener('click', onClick);
      host.innerHTML = '';
    },
  };
}
