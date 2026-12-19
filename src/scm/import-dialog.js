import './scm.css';
import { icon } from '../icons.js';
import { esc, filterRepos, mergeRepos, repoKey, branchError, projectNameError, projectNameFor, plural, countOf, isTokenRejected, isGitHubAuthUrl } from './scm-model.js';

const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';
const OAUTH_START = '/api/github/oauth/start';

// Modal to create a project from a GitHub repo: POST /api/projects, then PUT /api/projects/:id/github (link and import).
// A user without a GitHub account connects right here (token or OAuth), then picks the repo.
// onCreated(projectId) runs when the user opens the new project, also after a failed import so they can link it from Source control.
export function openImportDialog({ api, toast, onCreated }) {
  const { get, post, put } = api;
  const opener = document.activeElement;
  const S = {
    phase: 'loading', // loading | connect | form | working | done | partial
    error: '', busy: false, oauth: false,
    repos: null, repoPage: 0, repoMore: false, repoError: '', q: '',
    picked: '', branch: '', name: '',
    target: null, // { key, branch, name } of the import in progress
    projectId: null, imported: 0, skipped: [], // skipped: [{ path, reason }]
  };
  let closed = false, want = null;

  const root = document.createElement('div');
  root.className = 'scrim scm-imp-scrim';
  root.innerHTML = `<div class="dialog wide scm-dialog" role="dialog" aria-modal="true" aria-labelledby="scm-imp-title">
    <div class="dlg-h"><h2 class="title" id="scm-imp-title" tabindex="-1" data-focus="dlg">Import from GitHub</h2><button class="icon-btn" type="button" data-act="imp-close" data-focus="close" aria-label="Close">${icon('x')}</button></div>
    <div class="dlg-b"></div>
    <div class="dlg-f"></div>
  </div>`;
  const dialog = root.querySelector('.dialog');
  const body = root.querySelector('.dlg-b');
  const foot = root.querySelector('.dlg-f');

  // ---------- Markup ----------
  function bodyHtml() {
    if (S.phase === 'loading') return '<p class="muted" role="status">Loading your repositories…</p>';
    if (S.phase === 'connect') return connectHtml();
    if (S.phase === 'working') return `<p role="status">Creating the project and importing files from ${esc(S.target.key)} on ${esc(S.target.branch)}…</p>`;
    if (S.phase === 'done') {
      const list = S.skipped.length
        ? `<details><summary class="muted">${plural(S.skipped.length, 'file')} skipped</summary><ul class="scm-skips">${S.skipped.map((s) => `<li><span class="mono">${esc(s.path)}</span> · ${esc(s.reason)}</li>`).join('')}</ul></details>`
        : '<p class="muted">Every file was imported.</p>';
      return `<p role="status">Imported ${plural(S.imported, 'file')} from ${esc(S.target.key)} on ${esc(S.target.branch)} into <b>${esc(S.target.name)}</b>.</p>${list}`;
    }
    if (S.phase === 'partial') return `<div class="scm-err" role="alert">Linking failed: ${esc(S.error)}</div><p class="muted">The project <b>${esc(S.target.name)}</b> was created. Open it, then link the repository from Source control.</p>`;
    return formHtml();
  }

  function connectHtml() {
    return `<p>Connect GitHub to pick a repository. Kiln uses a fine-grained personal access token that can reach only the repositories you choose.</p>
      <ol class="scm-steps">
        <li>Open <a href="${TOKEN_PAGE}" target="_blank" rel="noopener">GitHub's token page</a> and choose the repositories.</li>
        <li>Under repository permissions, set Contents to Read and write.</li>
        <li>Paste the token below.</li>
      </ol>
      ${S.oauth ? `<button class="btn ghost lg block" type="button" data-act="imp-oauth" data-focus="oauth" ${S.busy ? 'disabled' : ''}>${icon('github', 16)} Connect with GitHub</button><div class="scm-or">or use a token</div>` : ''}
      <form class="scm-form" data-form="imp-connect">
        <label class="field"><span>Personal access token</span><input class="input mono" type="password" name="token" autocomplete="off" autocapitalize="off" spellcheck="false" required data-focus="token" ${S.busy ? 'disabled' : ''}></label>
        <div class="scm-hint">Encrypted on the server. Kiln never shows it again.</div>
        <div class="scm-err" role="alert">${esc(S.error)}</div>
        <div><button class="btn primary lg" type="submit" data-focus="connect" ${S.busy ? 'disabled' : ''}>${icon('key-round', 15)} Connect</button></div>
      </form>`;
  }

  function formHtml() {
    const repos = S.repos ?? [];
    const shown = filterRepos(repos, S.q);
    const list = S.repoError && !repos.length
      ? `<div class="scm-repos-empty">Could not load repositories: ${esc(S.repoError)} <button class="btn ghost" type="button" data-act="imp-more" data-focus="more">Try again</button></div>`
      : !S.repos ? '<div class="scm-repos-empty">Loading repositories…</div>'
      : shown.length ? shown.map((r) => {
        const key = repoKey(r);
        return `<button class="scm-repo" type="button" data-act="imp-pick" data-key="${esc(key)}" data-focus="r:${esc(key)}" aria-pressed="${S.picked === key}">${icon('folder', 14, 'faint')}<span class="nm mono">${esc(key)}</span>${r.private ? '<span class="badge">Private</span>' : ''}<span class="faint">${esc(r.defaultBranch || '')}</span></button>`;
      }).join('')
      : `<div class="scm-repos-empty">${S.q ? `No loaded repositories match “${esc(S.q)}”. Load more to search further.` : 'No repositories on this account.'}</div>`;
    const more = `<div class="scm-more"><span class="scm-hint">${plural(repos.length, 'repository', 'repositories')} loaded${S.repoMore ? ', more available' : ''}</span>${S.repoMore ? `<button class="btn ghost" type="button" data-act="imp-more" data-focus="more" ${S.loadingMore ? 'disabled' : ''}>${S.loadingMore ? 'Loading…' : 'Load more'}</button>` : ''}</div>`;
    const err = S.error || (!S.picked ? 'Pick a repository to import.' : branchError(S.branch) || projectNameError(S.name));
    return `<div class="scm-warn" role="note">${icon('triangle-alert', 15)}<span>Repository files replace any file with the same path, including the starter files Kiln creates (README.md, main.py and so on).</span></div>
      <label class="field"><span>Search your repositories</span><input class="input" type="search" name="q" value="${esc(S.q)}" placeholder="owner/name" autocomplete="off" spellcheck="false" data-field="q" data-focus="q"></label>
      <div class="scm-repos" role="group" aria-label="Repositories">${list}</div>
      ${more}
      <div class="grid2">
        <label class="field"><span>Branch</span><input class="input mono" name="branch" value="${esc(S.branch)}" autocomplete="off" spellcheck="false" data-field="branch" data-focus="branch" ${S.picked ? '' : 'disabled'}></label>
        <label class="field"><span>Project name</span><input class="input mono" name="name" value="${esc(S.name)}" autocomplete="off" spellcheck="false" data-field="name" data-focus="name" ${S.picked ? '' : 'disabled'}></label>
      </div>
      <div class="${S.error || (S.picked && err) ? 'scm-err' : 'scm-hint'}" id="scm-imp-hint" role="status">${esc(err)}</div>`;
  }

  function footHtml() {
    if (S.phase === 'loading' || S.phase === 'connect') return '<button class="btn ghost lg" type="button" data-act="imp-close" data-focus="close-foot">Close</button>';
    if (S.phase === 'working') return '<button class="btn primary lg" type="button" disabled>Importing…</button>';
    if (S.phase === 'done' || S.phase === 'partial') return '<button class="btn primary lg" type="button" data-act="imp-open" data-focus="open">Open project</button>';
    return `<button class="btn ghost lg" type="button" data-act="imp-close" data-focus="close-foot">Cancel</button><button class="btn primary lg" type="button" data-act="imp-import" data-focus="import" ${importBlocked() ? 'disabled' : ''}>${icon('download', 15)} Import</button>`;
  }

  function importBlocked() {
    return !S.picked || !!branchError(S.branch) || !!projectNameError(S.name) || S.phase === 'working';
  }

  // Redraws the body and footer. Restores focus (and the caret in a text field) so typing keeps working.
  function paint() {
    if (closed) return;
    const a = document.activeElement;
    const inside = root.contains(a);
    const key = want ?? (inside ? a.dataset.focus : undefined);
    const caret = inside && !want && a.setSelectionRange ? [a.selectionStart, a.selectionEnd] : null;
    want = null;
    body.innerHTML = bodyHtml();
    foot.innerHTML = footHtml();
    let el = key ? root.querySelector(`[data-focus="${CSS.escape(key)}"]`) : null;
    if (!el || el.disabled) el = inside ? root.querySelector('.dlg-h [data-focus="dlg"]') : null;
    if (el) {
      el.focus({ preventScroll: true });
      if (caret && el.setSelectionRange) el.setSelectionRange(caret[0], caret[1]);
    }
  }

  // ---------- Data ----------
  async function loadRepos() {
    const page = S.repoPage + 1;
    try {
      const list = await get(`/api/github/repos?page=${page}`);
      const items = Array.isArray(list) ? list : [];
      S.repos = mergeRepos(S.repos ?? [], items);
      S.repoPage = page; S.repoMore = items.length > 0; S.repoError = '';
    } catch (e) {
      if (isTokenRejected(e)) throw e; // a revoked token sends the user to the connect step
      S.repos ??= []; S.repoError = e.message;
    }
  }

  // A revoked token shows the connect step again instead of a repo list that cannot load.
  function sendToConnect(e) {
    S.phase = 'connect'; S.error = e.message; S.busy = false; want = 'token';
    paint();
  }

  // Any error hides the OAuth button, same as the Source control page.
  async function oauthAvailable() {
    try { await get(OAUTH_START); return true; }
    catch { return false; }
  }

  async function init() {
    try {
      const account = await get('/api/github/account');
      if (closed) return;
      if (!account?.connected) {
        S.phase = 'connect';
        S.oauth = await oauthAvailable();
        if (closed) return;
        want = 'token';
      } else { S.phase = 'form'; await loadRepos(); }
    } catch (e) {
      if (closed) return;
      if (isTokenRejected(e)) return sendToConnect(e);
      S.phase = 'form'; S.repos ??= []; S.repoError = e.message;
    }
    if (S.phase === 'form') want = 'q';
    paint();
  }

  // Saves the token, then continues to the repo picker in the same dialog.
  async function connectAccount(token) {
    if (S.busy) return;
    S.busy = true; S.error = '';
    paint();
    try {
      await put('/api/github/account', { token });
    } catch (e) {
      S.busy = false; S.error = e.message; want = 'token';
      paint();
      return;
    }
    S.busy = false; S.phase = 'form';
    S.repos = null; S.repoPage = 0; S.repoMore = false; S.repoError = '';
    try { await loadRepos(); }
    catch (e) { return sendToConnect(e); }
    want = 'q';
    paint();
  }

  // Calls the start route from a click (it needs the Bearer token), then goes to GitHub only for a github.com URL.
  async function startOAuth() {
    if (S.busy) return;
    S.busy = true; S.error = '';
    paint();
    try {
      const r = await get(OAUTH_START);
      if (!isGitHubAuthUrl(r?.url)) throw new Error('GitHub sign-in is not available right now.');
      location.href = r.url;
    } catch (e) {
      S.busy = false; S.error = e.message; want = 'oauth';
      paint();
    }
  }

  // One request at a time: a double click on Load more must not skip a page.
  async function loadMore() {
    if (S.loadingMore) return;
    S.loadingMore = true; S.error = '';
    paint();
    try { await loadRepos(); }
    catch (e) { S.loadingMore = false; return sendToConnect(e); }
    S.loadingMore = false;
    paint();
  }

  async function doImport() {
    const repo = (S.repos ?? []).find((r) => repoKey(r) === S.picked);
    const name = S.name.trim();
    const branch = S.branch.trim();
    const err = !repo ? 'Pick a repository to import.' : branchError(branch) || projectNameError(name);
    if (err) { S.error = err; paint(); return; }
    S.target = { key: repoKey(repo), branch, name };
    S.phase = 'working'; S.error = '';
    want = 'dlg';
    paint();
    let project;
    try {
      project = await post('/api/projects', { name });
    } catch (e) {
      S.phase = 'form'; S.error = e.message; want = 'name';
      paint();
      return;
    }
    S.projectId = project.id;
    try {
      const r = await put(`/api/projects/${project.id}/github`, { owner: repo.owner, repo: repo.name, branch });
      S.imported = countOf(r?.imported);
      S.skipped = Array.isArray(r?.skipped) ? r.skipped : [];
      S.phase = 'done';
      toast(`${name} imported from ${S.target.key}`);
    } catch (e) {
      S.phase = 'partial'; S.error = e.message;
      toast(e.message, 'triangle-alert');
    }
    want = 'open';
    paint();
  }

  function pick(key) {
    const r = (S.repos ?? []).find((x) => repoKey(x) === key);
    if (!r) return;
    S.picked = key; S.branch = r.defaultBranch || 'main'; S.name = projectNameFor(r.name); S.error = '';
    want = `r:${key}`;
    paint();
  }

  function close() {
    if (closed || S.phase === 'working') return;
    closed = true;
    document.removeEventListener('keydown', onEscape, true);
    root.remove();
    opener?.focus?.();
  }

  // ---------- Events ----------
  // Escape is caught on the document, so it closes the dialog whatever element has focus.
  const onEscape = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault(); e.stopPropagation();
    close();
  };

  const ACTS = {
    'imp-oauth': () => startOAuth(),
    'imp-close': () => close(),
    'imp-pick': (el) => pick(el.dataset.key),
    'imp-more': () => loadMore(),
    'imp-import': () => { if (!importBlocked()) doImport(); },
    'imp-open': () => { const id = S.projectId; close(); if (id) onCreated(id); },
  };
  root.addEventListener('click', (e) => {
    if (e.target === root) { close(); return; }
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    ACTS[el.dataset.act]?.(el);
  });
  root.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.field === 'q') { S.q = t.value; paint(); }
    else if (t.dataset.field === 'branch') { S.branch = t.value; S.error = ''; paint(); }
    else if (t.dataset.field === 'name') { S.name = t.value; S.error = ''; paint(); }
  });
  root.addEventListener('submit', (e) => {
    if (e.target.dataset?.form !== 'imp-connect') return;
    e.preventDefault();
    const token = e.target.token.value.trim();
    if (!token) { S.error = 'Paste your token first.'; want = 'token'; paint(); return; }
    connectAccount(token);
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && ['name', 'branch'].includes(e.target.dataset?.field)) {
      e.preventDefault();
      if (!importBlocked()) doImport();
      return;
    }
    if (e.key === 'Tab') {
      // Focus trap: keep Tab and Shift+Tab inside the dialog.
      const f = [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), a[href]')];
      if (!f.length) { e.preventDefault(); return; }
      const first = f[0], last = f.at(-1), cur = document.activeElement;
      if (e.shiftKey && (cur === first || !dialog.contains(cur))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (cur === last || !dialog.contains(cur))) { e.preventDefault(); first.focus(); }
    }
  });

  document.addEventListener('keydown', onEscape, true);
  document.body.append(root);
  paint();
  dialog.querySelector('[data-focus="dlg"]').focus({ preventScroll: true });
  init();
  return close;
}
