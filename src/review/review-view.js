// Review changes: a section at the top of Source Control for a folder on This computer, and a side-by-side diff in the
// editor area with Accept and Reject for each block and for the whole file. The server keeps "before" (folder/review.js);
// Reject edits the project document like typing does, so Kiln writes it to disk and the person's own edits elsewhere stay.
import './review.css';
import { loadMonaco as loadEditorMonaco } from '../vscode/start.js';
import { icon } from '../icons.js';
import { languageForPath } from '../languages/registry.js';
import { filesMap, createFile, deleteFile } from '../sync/files.js';
import { changeSpan } from '../search-model.js';
import { acceptBlock, rejectBlock, blocksOf, blockLabel, STATUS, modeNote, rejectEvery } from './review-model.js';
import { isUntitled } from '../run/unsaved.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FONT = "Menlo, Monaco, Consolas, 'Droid Sans Mono', 'Courier New', monospace";
// The Monaco that the editor in use runs on (VS Code's in the desktop app with This computer), never a second copy in the page.
const loadMonaco = () => loadEditorMonaco().then(({ m }) => m);

// host: the section's element. api: { get, post }. doc: the project's Y.Doc. stage(): { viewer, monaco } of the editor area.
// confirm(text) -> Promise<boolean>. onCount(n): the number of files to review (for the activity bar badge).
export function mountReview(host, { projectId, api, doc, canEdit, stage, confirm, toast, openFile, onCount = () => {} }) {
  const S = { mode: 'outside', at: null, git: false, files: [], error: '', busy: false, open: true };
  let disposed = false, seq = 0, timer = 0;
  let diff = null; // { path, base, el, editor, models, blocks, at, off }

  const live = (path) => filesMap(doc).get(path)?.toString() ?? null;
  const fileIcon = (path) => { const l = languageForPath(path); return icon(l.icon, 14, `fi ${l.color}`); };

  async function refresh() {
    const my = ++seq;
    try {
      const r = await api.get(`/api/folder/${projectId}/review`);
      if (disposed || my !== seq) return;
      Object.assign(S, { mode: r.mode, at: r.at, git: r.git, files: r.files, error: '' });
    } catch (e) { if (!disposed && my === seq) S.error = e.message; }
    onCount(S.files.length);
    render();
    if (diff && !S.files.some((f) => f.path === diff.path)) paintBar(); // the file is done: the bar says so
  }
  const later = () => { clearTimeout(timer); timer = setTimeout(refresh, 600); };
  const onDoc = () => { later(); if (diff) syncModified(); };
  doc.on('update', onDoc);

  function render() {
    if (disposed) return;
    const n = S.files.length;
    const modes = [['outside', 'Changes made outside Kiln'], ['checkpoint', 'The checkpoint'], ...(S.git ? [['head', 'The last commit']] : [])];
    host.innerHTML = `<div class="rv">
      <div class="sec-head rv-head" role="button" tabindex="0" data-rv="toggle" aria-expanded="${S.open}">
        <span class="chev-s">${icon(S.open ? 'chevron-down' : 'chevron-right', 16)}</span><span class="sec-title">Review Changes</span>
        ${n ? `<span class="badge rv-count">${n}</span>` : ''}
        <span class="sec-acts">
          <button class="icon-btn" data-rv="refresh" title="Refresh" aria-label="Refresh the review">${icon('refresh', 14)}</button>
          ${canEdit() ? `<button class="icon-btn" data-rv="reject-all" title="Reject All" aria-label="Reject all changes" ${n ? '' : 'disabled'}>${icon('discard', 14)}</button>` : ''}
          ${canEdit() ? `<button class="icon-btn" data-rv="accept-all" title="Accept All" aria-label="Accept all changes" ${n ? '' : 'disabled'}>${icon('check-all', 14)}</button>` : ''}
        </span>
      </div>
      ${S.open ? `<div class="rv-body">
        <div class="rv-mode">
          <label class="rv-lbl" for="rv-mode-${projectId}">Compare with</label>
          <select class="input rv-select" id="rv-mode-${projectId}" data-rv="mode" ${canEdit() ? '' : 'disabled'}>${modes.map(([v, t]) => `<option value="${v}" ${S.mode === v ? 'selected' : ''}>${t}</option>`).join('')}</select>
          ${canEdit() ? `<button class="btn ghost" data-rv="checkpoint" title="Compare every change from now on with the files as they are now">${icon('record', 14)} New checkpoint</button>` : ''}
        </div>
        <p class="rv-note">${esc(S.error || modeNote(S, S.git))}</p>
        <div class="rv-list" role="list">${n ? S.files.map(rowHtml).join('') : '<p class="rv-empty">Nothing to review.</p>'}</div>
      </div>` : ''}
    </div>`;
  }

  function rowHtml(f) {
    const slash = f.path.lastIndexOf('/');
    const st = STATUS[f.status];
    const on = diff?.path === f.path;
    return `<div class="rv-row ${on ? 'on' : ''}" role="listitem">
      <button class="rv-file" data-rv="open" data-path="${esc(f.path)}" title="${esc(f.path)}: ${st.title}">${fileIcon(f.path)}<span class="rv-name">${esc(f.path.slice(slash + 1))}</span><span class="rv-dir">${slash > 0 ? esc(f.path.slice(0, slash)) : ''}</span></button>
      ${canEdit() ? `<span class="rv-acts">
        <button class="icon-btn" data-rv="reject-file" data-path="${esc(f.path)}" title="Reject: put the old file back" aria-label="Reject all changes in ${esc(f.path)}">${icon('discard', 14)}</button>
        <button class="icon-btn" data-rv="accept-file" data-path="${esc(f.path)}" title="Accept the changes" aria-label="Accept all changes in ${esc(f.path)}">${icon('check', 14)}</button>
      </span>` : ''}
      <span class="rv-st rv-${f.status}" title="${st.title}">${st.letter}</span>
    </div>`;
  }

  // ---------- Whole-file Accept and Reject ----------
  async function getFile(path) { return api.get(`/api/folder/${projectId}/review/file?path=${encodeURIComponent(path)}`); }
  async function acceptFile(path) {
    await api.post(`/api/folder/${projectId}/review/accept`, { path, base: live(path) });
    if (diff?.path === path) { diff.base = live(path) ?? ''; diff.models.original.setValue(diff.base); }
    await refresh();
  }
  // Puts "before" back as the file: its old text, the file itself when it was deleted, or no file when it is new.
  async function rejectFile(path) {
    const { base } = await getFile(path);
    const now = live(path);
    if (base === null) {
      if (now !== null && !(await confirm(`${path} is a new file. Reject deletes it from the folder. Delete it?`))) return;
      if (live(path) !== null) deleteFile(doc, path);
    } else if (now === null) createFile(doc, path, base);
    else setText(path, base);
    await refresh();
  }
  // Reject All (review-model.js rejectEvery): one question, then every listed file is put back as Reject does it.
  async function rejectAll() {
    const left = await rejectEvery(S.files, { live, confirm, untitled: isUntitled, getBase: async (p) => (await getFile(p)).base,
      del: (p) => deleteFile(doc, p), create: (p, text) => createFile(doc, p, text), set: setText });
    if (left == null) return;
    if (left) toast(`${left === 1 ? '1 file' : `${left} files`} changed before you answered, so ${left === 1 ? 'it was' : 'they were'} left as ${left === 1 ? 'it is' : 'they are'}. Reject ${left === 1 ? 'it' : 'them'} one by one.`, 'info');
    await refresh();
  }
  // One small edit (Yjs), like typing: a teammate's or the person's edit in another place of the file is kept.
  function setText(path, text) {
    const yt = filesMap(doc).get(path);
    if (!yt) return createFile(doc, path, text);
    const c = changeSpan(yt.toString(), text);
    doc.transact(() => { if (c.del) yt.delete(c.start, c.del); if (c.ins) yt.insert(c.start, c.ins); });
  }

  // ---------- The diff in the editor area ----------
  async function openDiff(path) {
    const [monaco, file] = await Promise.all([loadMonaco(), getFile(path).catch((e) => { toast(e.message, 'triangle-alert'); return null; })]);
    if (disposed || !file) return;
    closeDiff();
    const { viewer, monaco: editorHost } = stage();
    editorHost.hidden = true;
    viewer.hidden = false;
    viewer.replaceChildren();
    const el = document.createElement('div');
    el.className = 'rv-diff';
    el.innerHTML = `<div class="rv-bar" role="toolbar" aria-label="Review ${esc(path)}"></div><div class="rv-cols"><span>Before</span><span>Now</span></div><div class="rv-editor"></div>`;
    viewer.append(el);
    const lang = languageForPath(path).id;
    const models = { original: monaco.editor.createModel(file.base ?? '', lang), modified: monaco.editor.createModel(live(path) ?? '', lang) };
    const editor = monaco.editor.createDiffEditor(el.querySelector('.rv-editor'), {
      theme: 'kiln-dark', readOnly: true, originalEditable: false, renderSideBySide: true, automaticLayout: true,
      minimap: { enabled: false }, fontFamily: FONT, fontSize: 14, lineHeight: 19, scrollBeyondLastLine: false, renderOverviewRuler: true,
    });
    editor.setModel(models);
    diff = { path, base: file.base ?? '', el, editor, models, blocks: [], at: 0 };
    diff.off = editor.onDidUpdateDiff(() => {
      if (!diff || diff.editor !== editor) return;
      diff.blocks = blocksOf(editor.getDiffComputationResult()?.changes2);
      diff.at = Math.min(diff.at, Math.max(0, diff.blocks.length - 1));
      paintBar();
    });
    el.addEventListener('click', onBarClick);
    el.addEventListener('keydown', onDiffKey);
    paintBar();
    render();
  }

  function paintBar() {
    if (!diff) return;
    const bar = diff.el.querySelector('.rv-bar');
    const n = diff.blocks.length, b = diff.blocks[diff.at];
    const edit = canEdit();
    const listed = S.files.some((f) => f.path === diff.path);
    bar.innerHTML = `<span class="rv-path">${fileIcon(diff.path)}<span>${esc(diff.path)}</span></span>
      <span class="rv-where" role="status">${n ? `Change ${diff.at + 1} of ${n}: ${esc(blockLabel(b))}` : listed ? 'Working out the changes…' : 'No changes left in this file.'}</span>
      <button class="icon-btn" data-rv="prev" title="Previous Change (Shift+Alt+F5)" aria-label="Previous change" ${n > 1 ? '' : 'disabled'}>${icon('arrow-up', 14)}</button>
      <button class="icon-btn" data-rv="next" title="Next Change (Alt+F5)" aria-label="Next change" ${n > 1 ? '' : 'disabled'}>${icon('arrow-down', 14)}</button>
      ${edit ? `<button class="btn ghost" data-rv="reject-block" ${n ? '' : 'disabled'} title="Put the old lines of this change back">${icon('discard', 14)} Reject change</button>
      <button class="btn ghost" data-rv="accept-block" ${n ? '' : 'disabled'} title="Keep this change">${icon('check', 14)} Accept change</button>
      <span class="rv-sep"></span>
      <button class="btn ghost" data-rv="reject-file" data-path="${esc(diff.path)}" ${listed ? '' : 'disabled'}>Reject file</button>
      <button class="btn primary" data-rv="accept-file" data-path="${esc(diff.path)}" ${listed ? '' : 'disabled'}>Accept file</button>` : ''}
      <button class="btn ghost" data-rv="edit" title="Open the file in the editor">${icon('go-to-file', 14)} Open file</button>
      <button class="icon-btn" data-rv="close" title="Close" aria-label="Close the review">${icon('x', 14)}</button>`;
  }

  function reveal() {
    const b = diff?.blocks[diff.at];
    if (!b) return;
    diff.editor.getModifiedEditor().revealLineInCenter(Math.max(1, b.modified[0]));
    paintBar();
  }

  // The modified side follows the document as it changes (the person typing, Claude writing again).
  function syncModified() {
    const now = live(diff.path) ?? '';
    const m = diff.models.modified;
    if (m.getValue() === now) return;
    const c = changeSpan(m.getValue(), now);
    m.applyEdits([{ range: rangeOf(m, c.start, c.start + c.del), text: c.ins }]);
  }
  const rangeOf = (m, a, b) => { const s = m.getPositionAt(a), e = m.getPositionAt(b); return { startLineNumber: s.lineNumber, startColumn: s.column, endLineNumber: e.lineNumber, endColumn: e.column }; };

  async function acceptOne() {
    const b = diff.blocks[diff.at];
    const now = live(diff.path) ?? '';
    if (!b || diff.models.modified.getValue() !== now) return syncModified();
    const base = acceptBlock(diff.base, now, b);
    const { path } = diff;
    await api.post(`/api/folder/${projectId}/review/accept`, { path, base: live(path) === null && base === '' ? null : base });
    if (diff?.path !== path) return;
    diff.base = base;
    diff.models.original.setValue(base);
    await refresh();
  }
  // Checked against the document at this moment, so a keystroke that arrived meanwhile is never undone.
  function rejectOne() {
    const b = diff.blocks[diff.at];
    const now = live(diff.path);
    if (!b || diff.models.modified.getValue() !== (now ?? '')) return syncModified();
    const text = rejectBlock(diff.base, now ?? '', b);
    if (now === null) createFile(doc, diff.path, text); else setText(diff.path, text);
  }

  function closeDiff() {
    if (!diff) return;
    const d = diff;
    diff = null;
    d.off?.dispose();
    d.editor.dispose();
    d.models.original.dispose(); d.models.modified.dispose();
    d.el.remove();
    const { viewer, monaco: editorHost } = stage();
    if (viewer && !viewer.childElementCount) { viewer.hidden = true; editorHost.hidden = false; }
    render();
  }

  function onDiffKey(e) {
    if (e.key !== 'F5' || !e.altKey || !diff?.blocks.length) return;
    e.preventDefault(); e.stopPropagation();
    diff.at = (diff.at + (e.shiftKey ? -1 : 1) + diff.blocks.length) % diff.blocks.length;
    reveal();
  }

  const act = async (fn) => {
    if (S.busy) return;
    S.busy = true;
    try { await fn(); } catch (e) { toast(e.message, 'triangle-alert'); } finally { S.busy = false; }
  };

  async function onBarClick(e) {
    const b = e.target.closest('[data-rv]');
    if (!b || !diff) return;
    const a = b.dataset.rv;
    if (a === 'prev' || a === 'next') { diff.at = (diff.at + (a === 'prev' ? -1 : 1) + diff.blocks.length) % diff.blocks.length; reveal(); }
    else if (a === 'accept-block') act(acceptOne);
    else if (a === 'reject-block') act(async () => rejectOne());
    else if (a === 'close') closeDiff();
    else if (a === 'edit') { const p = diff.path; closeDiff(); if (live(p) !== null) openFile(p); }
  }

  host.addEventListener('click', (e) => onClick(e));
  // Enter on a role=button row is clicked by the shell's own key handler; Space is ours.
  host.addEventListener('keydown', (e) => { if (e.key === ' ' && e.target.dataset.rv === 'toggle') { e.preventDefault(); onClick(e); } });
  host.addEventListener('change', (e) => {
    if (e.target.dataset.rv === 'mode') act(() => setMode(e.target.value));
  });
  // The diff's own buttons for the whole file are handled here too (the bar is outside host).
  const onWhole = (e) => { const b = e.target.closest('[data-rv=accept-file], [data-rv=reject-file]'); if (b && diff?.el.contains(b)) onClick(e); };
  document.addEventListener('click', onWhole);

  async function setMode(mode) {
    const r = await api.post(`/api/folder/${projectId}/review/mode`, { mode });
    Object.assign(S, { mode: r.mode, at: r.at, git: r.git, files: r.files });
    onCount(S.files.length);
    if (diff) { const p = diff.path; closeDiff(); if (S.files.some((f) => f.path === p)) openDiff(p); }
    render();
  }

  function onClick(e) {
    const b = e.target.closest('[data-rv]');
    if (!b) return;
    const a = b.dataset.rv, path = b.dataset.path;
    if (a === 'toggle') { S.open = !S.open; render(); }
    else if (a === 'refresh') refresh();
    else if (a === 'open') openDiff(path);
    else if (a === 'checkpoint') act(() => setMode('checkpoint').then(() => toast('Checkpoint set. Every change from now on shows here.', 'circle-check')));
    else if (a === 'accept-file') act(() => acceptFile(path));
    else if (a === 'reject-file') act(() => rejectFile(path));
    else if (a === 'reject-all') act(rejectAll);
    else if (a === 'accept-all') act(async () => {
      for (const f of [...S.files]) await api.post(`/api/folder/${projectId}/review/accept`, { path: f.path, base: live(f.path) });
      if (diff) { diff.base = live(diff.path) ?? ''; diff.models.original.setValue(diff.base); }
      await refresh();
    });
  }

  render();
  refresh();
  return {
    refresh,
    closeDiff,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      doc.off('update', onDoc);
      document.removeEventListener('click', onWhole);
      closeDiff();
      host.innerHTML = '';
    },
  };
}
