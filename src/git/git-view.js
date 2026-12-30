// Git: a section in Source Control for a folder on This computer that is a Git repository. The last 50 commits of the
// branch, the branches with Switch, and undo: Revert (a new commit that takes one back) or, for the newest commit when
// it was never pushed, Undo Commit (its changes stay in the files). Both ask first. Server: server/modules/folder/git.js.
// No CSS or icon imports (main.js brings git.css and passes icon), so node:test can run it with a small stand-in page.
import { when, undoChoices, undoLastText, revertText } from './git-model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// host: the section's element. api: { get, post }. confirm(title, text, ok) -> Promise<boolean>. icon: icons.js icon().
export function mountGit(host, { projectId, api, canEdit, confirm, toast, icon }) {
  const S = { info: null, error: '', busy: false, open: true, pick: '' };
  let disposed = false, seq = 0;
  const base = `/api/folder/${projectId}/git`;

  async function refresh() {
    const my = ++seq;
    try { const r = await api.get(base); if (!disposed && my === seq) Object.assign(S, { info: r, error: '' }); }
    catch (e) { if (!disposed && my === seq) S.error = e.message; }
    render();
  }

  function render() {
    if (disposed) return;
    const i = S.info;
    if (i && !i.git) { host.innerHTML = ''; return; } // not a repository: no section
    const edit = canEdit() && !S.busy;
    const branches = i?.branches ?? [];
    S.pick = branches.some((b) => b.name === S.pick && !b.current) ? S.pick : (branches.find((b) => !b.current)?.name ?? '');
    host.innerHTML = `<div class="gv">
      <div class="sec-head" role="button" tabindex="0" data-gv="toggle" aria-expanded="${S.open}">
        <span class="chev-s">${icon(S.open ? 'chevron-down' : 'chevron-right', 16)}</span><span class="sec-title">Git${i?.branch ? `: ${esc(i.branch)}` : ''}</span>
        <span class="sec-acts"><button class="icon-btn" data-gv="refresh" title="Refresh" aria-label="Refresh the Git history">${icon('refresh', 14)}</button></span>
      </div>
      ${S.open ? `<div class="gv-body">
        ${S.error ? `<p class="gv-note gv-bad" role="alert">${esc(S.error)}</p>` : ''}
        ${!i ? '<p class="gv-note">Reading the history…</p>' : `
        <div class="gv-branch">
          <span class="gv-lbl">On ${i.branch ? `branch <b>${esc(i.branch)}</b>` : 'no branch (a single commit is checked out)'}</span>
          ${branches.length > 1 ? `<label class="gv-lbl" for="gv-br-${projectId}">Switch to</label>
          <select class="input gv-select" id="gv-br-${projectId}" data-gv="pick" ${edit ? '' : 'disabled'}>${branches.filter((b) => !b.current).map((b) => `<option value="${esc(b.name)}" ${b.name === S.pick ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>
          <button class="btn ghost" data-gv="switch" ${edit ? '' : 'disabled'}>Switch</button>` : ''}
        </div>
        ${i.clean ? '' : '<p class="gv-note">There are changes in the files that are not committed yet.</p>'}
        <ol class="gv-list" aria-label="Commits, newest first">${i.commits.length ? i.commits.map((c, n) => rowHtml(i, c, n, edit)).join('') : '<li class="gv-note">No commits yet.</li>'}</ol>
        ${i.more ? '<p class="gv-note">Only the last 50 commits are shown.</p>' : ''}`}
      </div>` : ''}
    </div>`;
  }

  function rowHtml(i, c, n, edit) {
    const can = undoChoices(i, n);
    return `<li class="gv-row">
      <span class="gv-subj" title="${esc(c.subject)}">${icon('git-commit', 14)}<span>${esc(c.subject)}</span></span>
      <span class="gv-meta"><code>${esc(c.short)}</code> ${esc(c.author)}, ${esc(when(c.date))}${c.pushed ? '' : ' <span class="gv-tag">not pushed</span>'}</span>
      ${edit && (can.revert || can.undoLast) ? `<span class="gv-acts">
        ${can.undoLast ? `<button class="btn ghost" data-gv="undo-last" data-n="${n}" aria-label="Undo commit ${esc(c.subject)}">Undo Commit</button>` : ''}
        ${can.revert ? `<button class="btn ghost" data-gv="revert" data-n="${n}" aria-label="Revert ${esc(c.subject)}">Revert</button>` : ''}
      </span>` : ''}
    </li>`;
  }

  // Runs one action, then shows the new history (the server answers with it).
  async function act(path, body, done) {
    S.busy = true; render();
    try { S.info = await api.post(`${base}/${path}`, body); S.error = ''; toast?.(done); }
    catch (e) { S.error = e.message; }
    S.busy = false; render();
  }

  async function onClick(e) {
    const b = e.target.closest('[data-gv]');
    if (!b || !host.contains(b) || b.tagName === 'SELECT') return;
    const a = b.dataset.gv;
    const c = S.info?.commits?.[Number(b.dataset.n)];
    if (a === 'toggle') { S.open = !S.open; render(); }
    else if (a === 'refresh') refresh();
    else if (a === 'switch' && S.pick) {
      if (await confirm(`Switch to ${S.pick}?`, 'The files change to that branch. Git refuses if a change that is not committed would be lost.', 'Switch')) act('switch', { branch: S.pick }, `Switched to ${S.pick}.`);
    } else if (a === 'revert' && c) {
      if (await confirm('Revert this commit?', revertText(c), 'Revert')) act('revert', { sha: c.sha }, 'Added a commit that takes it back.');
    } else if (a === 'undo-last' && c) {
      if (await confirm('Undo the last commit?', undoLastText(c), 'Undo Commit')) act('undo-last', { sha: c.sha, confirmed: true }, 'The commit was taken out. Its changes are still in your files.');
    }
  }
  const onKey = (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset?.gv === 'toggle') { e.preventDefault(); S.open = !S.open; render(); } };
  const onChange = (e) => { if (e.target.dataset?.gv === 'pick') S.pick = e.target.value; };
  host.addEventListener('click', onClick);
  host.addEventListener('keydown', onKey);
  host.addEventListener('change', onChange);
  render();
  refresh();
  return {
    refresh,
    dispose() { disposed = true; host.removeEventListener('click', onClick); host.removeEventListener('keydown', onKey); host.removeEventListener('change', onChange); host.innerHTML = ''; },
  };
}
