import './history.css';
import { icon } from '../icons.js';
import { createHistoryApi, historyErrorMessage } from './history-api.js';
import {
  relativeTime, absoluteTime, sizeChange, reasonLabel, canRestore, sortDeleted, fileName, dirName, toMs,
} from './history-model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// editor.js registers the 'kiln-dark' theme and the Monaco workers, so load it first.
let monacoP = null;
const loadMonaco = () => (monacoP ??= Promise.all([import('../editor.js'), import('monaco-editor')]).then(([ed, m]) => ({ ed, m })));
// Timeline groups: "Today", "Yesterday", then the date.
function dayLabel(ts) {
  const d = new Date(toMs(ts));
  if (Number.isNaN(d.getTime())) return 'Earlier';
  const now = new Date(), yest = new Date(now.getTime() - 864e5);
  if (d.toDateString() === now.toDateString()) return 'Today';
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
// Shared by every history diff and never disposed: the TS worker may still read a model that is being disposed (see editor.js).
let diffModels = null;

// Right-side drawer over the editor column. Opened from the tab bar (active file) or the explorer menu (that file).
// deps: projectId() -> id|null, role() -> role, api: { get, post }, userOf(id) -> { color },
//       getCurrent(path) -> live text|null, watch(path, fn) -> unsubscribe, hasFile(path), openFile(path),
//       toast(msg, icon, action?)
export function mountHistory(host, deps) {
  const root = document.createElement('section');
  root.className = 'hist';
  root.hidden = true;
  root.setAttribute('aria-label', 'File history');
  host.appendChild(root);

  // The diff editor lives outside the markup we rewrite: it is detached on each render and re-attached after.
  const diffHost = document.createElement('div');
  diffHost.className = 'hist-diff';
  diffHost.setAttribute('role', 'region');
  diffHost.setAttribute('aria-label', 'Difference between this version and the current file');

  const S = {
    path: null, tab: 'versions',
    versions: null, listError: '', // null until the first load of this file
    selId: null, diffBusy: false, diffError: '',
    confirming: false, busy: '', opError: '', // busy: 'restore' | 'del:<path>' | ''
    deleted: null, deletedError: '', delOpError: '',
  };
  const contents = new Map(); // version id -> content; versions are immutable, so a cache never goes stale
  let open = false, disposed = false, listSeq = 0, diffSeq = 0, delSeq = 0;
  let ed = null, unwatch = null, lastFocus = null;

  const api = () => createHistoryApi(deps.api, deps.projectId());
  const current = () => deps.getCurrent(S.path) ?? '';

  // ---------- Rendering ----------
  function render() {
    if (!open || disposed) return;
    const focusKey = root.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    root.innerHTML = view();
    if (S.selId && !S.diffError) root.querySelector('[data-slot=diff]')?.append(diffHost);
    if (focusKey) root.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  }

  function view() {
    const head = `<div class="hist-head">
      <span class="hist-title">${icon('history', 14)} Timeline</span>
      <span class="hist-file mono" title="${esc(S.path ?? '')}">${esc(S.path ?? '')}</span>
      <button class="icon-btn" type="button" data-act="close" aria-label="Close timeline" title="Close">${icon('x', 15)}</button>
    </div>`;
    const tab = (v, label) => `<button class="tab ${S.tab === v ? 'on' : ''}" type="button" role="tab" aria-selected="${S.tab === v}" data-act="tab" data-v="${v}" data-focus="tab:${v}">${label}</button>`;
    const tabs = `<div class="tabs hist-tabs" role="tablist" aria-label="History views">${tab('versions', 'Versions')}${tab('deleted', 'Deleted files')}</div>`;
    return head + tabs + (S.tab === 'versions' ? versionsView() : deletedView());
  }

  const block = (title, detail, icName = 'cloud-off') => `<div class="hist-empty" role="alert">${icon(icName, 26)}<div class="title">${esc(title)}</div><div class="muted">${esc(detail)}</div><button class="btn ghost" type="button" data-act="retry" data-focus="retry">Try again</button></div>`;

  function versionsView() {
    if (!S.path) return `<div class="hist-empty">${icon('file-code', 26)}<div class="title">Open a file to see its history</div><div class="muted">Pick a file in the explorer, then press History.</div></div>`;
    if (S.listError) return block('History did not load.', S.listError);
    if (!S.versions) return `<div class="hist-empty caption" role="status">Loading history…</div>`;
    if (!S.versions.length) return `<div class="hist-empty">${icon('history', 26)}<div class="title">No history yet.</div><div class="muted">Versions are saved as you edit.</div></div>`;
    return `<div class="hist-body">${listHtml()}<div class="hist-main">${mainHtml()}</div></div>`;
  }

  // Newest first, grouped by day. Each row: "Edited by <name>", the relative time, then the dim details.
  function listHtml() {
    const vs = S.versions;
    let day = null;
    const rows = vs.map((v, i) => {
      const head = dayLabel(v.createdAt);
      const groupHead = head !== day ? `<li class="hist-day" role="presentation">${esc(head)}</li>` : '';
      day = head;
      const delta = sizeChange(v.size, vs[i + 1]?.size); // the list is newest first, so the next row is the previous version
      const tag = reasonLabel(v.reason);
      const on = v.id === S.selId;
      const names = (v.authors ?? []).map((a) => a.name).filter(Boolean).join(', ');
      return `${groupHead}<li><button class="hist-item ${on ? 'on' : ''}" type="button" data-act="pick" data-id="${esc(v.id)}" data-focus="v:${esc(v.id)}" aria-current="${on}">
        ${icon('git-commit-horizontal', 14, 'hist-ic')}
        <span class="hist-col">
          <span class="hist-row"><span class="hist-who">Edited by ${esc(names || 'unknown')}</span><time class="hist-time" title="${esc(absoluteTime(v.createdAt))}">${esc(relativeTime(v.createdAt))}</time></span>
          <span class="hist-row hist-dim"><span class="hist-delta ${delta.tone}">${esc(delta.text)}</span>${tag ? `<span>· ${esc(tag)}</span>` : ''}</span>
        </span>
      </button></li>`;
    });
    return `<ol class="hist-list" aria-label="Timeline, newest first">${rows.join('')}</ol>`;
  }

  function mainHtml() {
    const v = S.versions.find((x) => x.id === S.selId);
    if (!v) return `<div class="hist-empty"><div class="muted">Pick a version to compare it with the current file.</div></div>`;
    const can = canRestore(deps.role());
    const busy = S.busy ? 'disabled' : '';
    // VS Code diff title bar: "file.js (version time) ↔ Current", then Restore and Close.
    const bar = `<div class="hist-bar">
      <span class="hist-sel mono" title="${esc(absoluteTime(v.createdAt))}">${esc(fileName(S.path))} <span class="faint">(${esc(relativeTime(v.createdAt))})</span> ↔ Current</span>
      ${can ? (S.confirming ? '' : `<button class="btn primary" type="button" data-act="ask" data-focus="ask" ${busy}>Restore</button>`) : '<span class="caption faint">Read only. Editors can restore versions.</span>'}
      <button class="btn ghost" type="button" data-act="close-diff" data-focus="close-diff">Close</button>
    </div>`;
    const confirm = can && S.confirming ? `<div class="hist-confirm" role="group" aria-label="Confirm restore">
        <span>Restore this version? The current text stays in history, so you can undo.</span>
        <span class="hist-acts"><button class="btn ghost" type="button" data-act="cancel" data-focus="cancel" ${busy}>Cancel</button><button class="btn primary" type="button" data-act="confirm" data-focus="confirm" ${busy}>${S.busy === 'restore' ? 'Restoring…' : 'Restore'}</button></span>
      </div>` : '';
    const err = S.opError ? `<div class="hist-err" role="alert">${esc(S.opError)}</div>` : '';
    const status = S.diffError
      ? `<div class="hist-err" role="alert">${esc(S.diffError)} <button class="btn ghost" type="button" data-act="pick" data-id="${esc(S.selId)}" data-focus="retry-diff">Try again</button></div>`
      : S.diffBusy ? `<div class="hist-status caption" role="status">Loading version…</div>` : '';
    return `${bar}${confirm}${err}${status}<div class="hist-slot" data-slot="diff"></div>`;
  }

  function deletedView() {
    if (S.deletedError) return block('Deleted files did not load.', S.deletedError);
    if (!S.deleted) return `<div class="hist-empty caption" role="status">Loading deleted files…</div>`;
    if (!S.deleted.length) return `<div class="hist-empty">${icon('trash-2', 26)}<div class="title">No deleted files</div><div class="muted">Files you delete show up here with their history.</div></div>`;
    const can = canRestore(deps.role());
    return `${S.delOpError ? `<div class="hist-err" role="alert">${esc(S.delOpError)}</div>` : ''}
      <div class="hist-sec">DELETED FILES</div>
      <ul class="hist-del" aria-label="Deleted files">${S.deleted.map((f) => {
        const dir = dirName(f.path);
        return `<li class="hist-del-row">
          <span class="hist-del-name">${icon('file', 15, 'faint')}<span class="hist-del-txt"><span class="nm">${esc(fileName(f.path))}</span>${dir ? `<span class="faint mono">${esc(dir)}</span>` : ''}</span></span>
          <time class="caption muted" title="${esc(absoluteTime(f.deletedAt))}">Deleted ${esc(relativeTime(f.deletedAt))}</time>
          ${can ? `<button class="btn ghost" type="button" data-act="restore-deleted" data-path="${esc(f.path)}" data-focus="rd:${esc(f.path)}" ${S.busy ? 'disabled' : ''} aria-label="Restore ${esc(f.path)}">${icon('rotate-ccw', 14)} Restore</button>` : ''}
        </li>`;
      }).join('')}</ul>`;
  }

  // ---------- Versions ----------
  async function loadVersions() {
    if (!S.path) return;
    const seq = ++listSeq;
    S.listError = '';
    render();
    try {
      const versions = await api().list(S.path);
      if (disposed || seq !== listSeq) return;
      S.versions = versions;
    } catch (e) {
      if (disposed || seq !== listSeq) return;
      S.listError = historyErrorMessage(e);
    } finally {
      if (!disposed && seq === listSeq) render();
    }
  }

  function select(id) {
    S.selId = id; S.confirming = false; S.opError = '';
    showDiff();
  }

  async function showDiff() {
    const id = S.selId, seq = ++diffSeq;
    S.diffBusy = true; S.diffError = '';
    render();
    try {
      const [version, { ed: editorModule, m }] = await Promise.all([loadContent(id), loadMonaco()]);
      if (disposed || seq !== diffSeq) return;
      ensureEditor(m, editorModule);
      setTexts(m, version.content ?? '', current(), editorModule.langOf(S.path));
    } catch (e) {
      if (!disposed && seq === diffSeq) S.diffError = historyErrorMessage(e);
    } finally {
      if (!disposed && seq === diffSeq) { S.diffBusy = false; render(); }
    }
  }

  async function loadContent(id) {
    if (!contents.has(id)) contents.set(id, await api().get(id));
    return contents.get(id);
  }

  function ensureEditor(m, editorModule) {
    ed ??= m.editor.createDiffEditor(diffHost, {
      theme: editorModule.monacoTheme(), readOnly: true, originalEditable: false, renderSideBySide: false, automaticLayout: true,
      minimap: { enabled: false }, fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 12, lineHeight: 18,
      scrollBeyondLastLine: false,
    });
    return ed;
  }

  function setTexts(m, original, modified, lang) {
    diffModels ??= {
      original: m.editor.createModel('', 'plaintext', m.Uri.parse('file:///__history/original')),
      modified: m.editor.createModel('', 'plaintext', m.Uri.parse('file:///__history/modified')),
    };
    m.editor.setModelLanguage(diffModels.original, lang);
    m.editor.setModelLanguage(diffModels.modified, lang);
    diffModels.original.setValue(original);
    diffModels.modified.setValue(modified);
    ed.setModel(diffModels);
  }

  // Keeps the right pane live while the panel is open, so a restore shows as "no differences" without a reload.
  function refreshModified() {
    if (ed && diffModels && S.selId) diffModels.modified.setValue(current());
  }

  async function restoreSelected() {
    const v = S.versions?.find((x) => x.id === S.selId);
    if (!v || !canRestore(deps.role()) || S.busy) return;
    const path = S.path;
    S.busy = 'restore'; S.opError = '';
    render();
    try {
      const r = await api().restore(v.id);
      S.confirming = false;
      const undoId = r?.savedVersionId;
      deps.toast(`Restored ${fileName(path)} to the version from ${absoluteTime(v.createdAt)}`, 'circle-check',
        typeof undoId === 'string' && undoId ? { label: 'Undo', run: () => undo(undoId) } : undefined);
      S.busy = '';
      await loadVersions();
    } catch (e) {
      S.opError = historyErrorMessage(e);
    } finally {
      S.busy = ''; // one operation at a time: the guard at the top makes this safe
      render();
    }
  }

  async function undo(savedVersionId) {
    try {
      await api().undo(savedVersionId);
      deps.toast('Restore undone');
      if (open && !disposed) await loadVersions();
    } catch (e) {
      deps.toast(historyErrorMessage(e), 'triangle-alert');
    }
  }

  // ---------- Deleted files ----------
  async function loadDeleted() {
    const seq = ++delSeq;
    S.deletedError = '';
    render();
    try {
      const files = await api().deleted();
      if (!disposed && seq === delSeq) S.deleted = sortDeleted(files);
    } catch (e) {
      if (!disposed && seq === delSeq) S.deletedError = historyErrorMessage(e);
    } finally {
      if (!disposed && seq === delSeq) render();
    }
  }

  async function restoreDeleted(f) {
    if (S.busy) return;
    S.busy = `del:${f.path}`; S.delOpError = '';
    render();
    try {
      await api().restore(f.lastVersionId);
      deps.toast(`Restored ${f.path}`);
      S.busy = '';
      await loadDeleted();
      // The sync message that adds the file can arrive after the HTTP reply, so wait for it before opening.
      if (await whenFile(f.path)) deps.openFile(f.path);
      else deps.toast(`${f.path} is restored. Open it from the explorer in a moment.`, 'info');
    } catch (e) {
      S.delOpError = historyErrorMessage(e);
    } finally {
      S.busy = '';
      render();
    }
  }

  async function whenFile(path) {
    for (let i = 0; i < 30; i++) {
      if (deps.hasFile(path)) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }

  // ---------- Panel state ----------
  function refresh() {
    if (S.tab === 'versions') return loadVersions();
    return loadDeleted();
  }

  function openPanel(path) {
    if (!open) lastFocus = document.activeElement; // re-opening while open must not remember the drawer itself
    open = true;
    root.hidden = false;
    if (path !== S.path) {
      S.path = path; S.versions = null; S.selId = null; S.confirming = false; S.opError = ''; S.diffError = '';
    }
    if (!path) S.tab = 'deleted'; // no file to show history for, so offer the deleted files
    unwatch?.();
    unwatch = path ? deps.watch(path, refreshModified) : null;
    render();
    root.querySelector('[role=tab][aria-selected=true]')?.focus({ preventScroll: true });
    refresh();
  }

  function close() {
    if (!open) return;
    open = false;
    root.hidden = true;
    unwatch?.(); unwatch = null;
    listSeq++; diffSeq++; delSeq++; // answers still in flight are dropped
    S.confirming = false;
    if (lastFocus?.isConnected) lastFocus.focus?.({ preventScroll: true });
  }

  const ACTS = {
    close: () => close(),
    retry: () => refresh(),
    tab: (b) => {
      if (S.tab === b.dataset.v) return;
      S.tab = b.dataset.v; S.confirming = false;
      render();
      refresh();
    },
    pick: (b) => select(b.dataset.id),
    'close-diff': () => { S.selId = null; S.confirming = false; S.opError = ''; S.diffError = ''; S.diffBusy = false; diffSeq++; render(); },
    ask: () => { S.confirming = true; S.opError = ''; render(); },
    cancel: () => { S.confirming = false; render(); },
    confirm: () => restoreSelected(),
    'restore-deleted': (b) => { const f = S.deleted?.find((x) => x.path === b.dataset.path); if (f) restoreDeleted(f); },
  };
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (b && !b.disabled) ACTS[b.dataset.act]?.(b);
  });
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });

  return {
    open: openPanel,
    close,
    isOpen: () => open,
    dispose() {
      if (disposed) return;
      close();
      disposed = true;
      ed?.dispose(); ed = null;
      contents.clear();
      root.remove();
    },
  };
}
