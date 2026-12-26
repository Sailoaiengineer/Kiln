import './scm.css';
import { icon } from '../icons.js';
import { languageForPath } from '../languages/registry.js';
import {
  esc, hasRole, statusBadge, sortChanges, summarize, langOf, commitMessageError, branchError,
  repoKey, filterRepos, mergeRepos, shortSha, countOf, plural, reconcileSelection,
  isTokenRejected, githubErrorMessage, githubErrorFromHash, isGitHubAuthUrl,
} from './scm-model.js';

const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';
const OAUTH_START = '/api/github/oauth/start'; // authenticated JSON route: { url } when GitHub OAuth is configured, 404 when not

// editor.js registers the 'kiln-dark' theme and the Monaco workers. Load it once and reuse its Monaco instance.
let monacoP = null;
let monacoTheme = () => 'kiln-dark';
const loadMonaco = () => (monacoP ??= Promise.all([import('../editor.js'), import('monaco-editor')]).then(([ed, m]) => { monacoTheme = ed.monacoTheme; return m; }));
// Shared by every diff and never disposed: the TS worker may still read a model that is being disposed (see editor.js).
let diffModels = null;

const page = (inner) => `<div class="scm-view">${inner}</div>`;
// Side bar title row, like VS Code's SCM view title (the sidebar CSS uppercases it).
const sbHead = (actions = '') => `<div class="panel-head scm-sb-head"><span class="scm-sb-title">Source Control</span><span class="grow"></span>${actions}</div>`;
const fileIcon = (path) => { const l = languageForPath(path); return icon(l.icon, 14, `fi ${l.color}`); };

// Mounts the Source control page into `host` (the side bar). Returns dispose(), which tears down the diff editor, realtime and listeners.
export function renderScmPage(host, { projectId, role, api, toast, openFile, onRealtime }) {
  const { get, put, post, del } = api;
  const canLink = hasRole(role, 'Admin');
  const canWrite = hasRole(role, 'Editor');
  const S = {
    view: 'loading', // loading | error | connect | repos | linked
    error: '', // shown inline on the connect form and the error view
    login: '', oauth: false,
    link: null, changes: [], selected: new Set(), known: new Set(), secOpen: true,
    focus: null, // path open in the diff column
    diffPath: null, diffBusy: false,
    conflicts: [], message: '',
    busy: '', menu: false, confirmUnlink: false,
    repos: null, repoPage: 0, repoMore: false, repoError: '', q: '', picked: '', branch: '',
    admins: null,
  };
  let disposed = false, loadSeq = 0, diffSeq = 0, ed = null, want = null;
  const diffHost = document.createElement('div');
  diffHost.className = 'scm-diff';
  diffHost.setAttribute('role', 'region');
  diffHost.setAttribute('aria-label', 'File diff against GitHub');
  const stale = (seq) => disposed || seq !== loadSeq;

  // ---------- Rendering ----------
  // The diff editor lives outside the markup we rewrite: it is detached before each render and re-attached after.
  function render() {
    if (disposed) return;
    const a = document.activeElement;
    const inside = a && host.contains(a);
    const focusKey = want ?? (inside ? a.dataset.focus : undefined);
    const caret = inside && !want && a.setSelectionRange ? [a.selectionStart, a.selectionEnd] : null;
    diffHost.remove();
    host.innerHTML = VIEWS[S.view]();
    if (S.view === 'linked') host.querySelector('[data-slot=diff]')?.append(diffHost);
    else disposeDiff();
    const all = host.querySelector('[data-act="all"]');
    if (all) all.indeterminate = !all.checked && S.changes.some((c) => S.selected.has(c.path));
    want = null;
    const el = focusKey ? host.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`) : null;
    if (el && !el.disabled) {
      el.focus({ preventScroll: true });
      if (caret) el.setSelectionRange(caret[0], caret[1]);
    }
  }

  const VIEWS = {
    loading: () => page(`${sbHead()}<div class="scm-status" role="status">Loading source control…</div>`),
    error: () => page(`${sbHead(refreshBtn())}<div class="scm-welcome scm-error">${icon('cloud-off', 24)}<div class="title">Source control did not load</div><div class="muted">${esc(S.error)}</div><div><button class="btn ghost block" type="button" data-act="retry" data-focus="retry">Try again</button></div></div>`),
    connect: connectHtml,
    repos: reposHtml,
    linked: linkedHtml,
  };

  const refreshBtn = () => `<button class="icon-btn" type="button" data-act="refresh" data-focus="refresh" aria-label="Refresh source control" title="Refresh" ${S.busy ? 'disabled' : ''}>${icon('refresh', 14)}</button>`;
  const menuHtml = () => `<div class="scm-menu-wrap">
          <button class="icon-btn" type="button" data-act="menu" data-focus="menu" aria-haspopup="menu" aria-expanded="${S.menu}" aria-label="More source control actions" title="More Actions..." ${S.busy ? 'disabled' : ''}>${icon('ellipsis', 14)}</button>
          ${S.menu ? `<div class="pop menu scm-menu" role="menu" aria-label="Source control actions">
            ${canLinkAdminOnly()}
            <button type="button" role="menuitem" data-act="disconnect" data-focus="disconnect" ${S.busy ? 'disabled' : ''}>${icon('user-minus', 14)} Disconnect GitHub account</button>
          </div>` : ''}
        </div>`;

  function connectHtml() {
    return page(`${sbHead(refreshBtn())}
      <div class="scm-welcome">
        <p class="scm-lead">Sync this project with a GitHub repository.</p>
        <p class="scm-hint">Kiln reads and commits through your GitHub account. Use a fine-grained personal access token that can reach only the repositories you choose.</p>
        <ol class="scm-steps">
          <li>Open <a href="${TOKEN_PAGE}" target="_blank" rel="noopener">GitHub's token page</a> and choose the repositories.</li>
          <li>Under repository permissions, set Contents to Read and write.</li>
          <li>Paste the token below.</li>
        </ol>
        ${S.oauth ? `<button class="btn primary block" type="button" data-act="oauth" data-focus="oauth" ${S.busy ? 'disabled' : ''}>${icon('github', 14)} Connect with GitHub</button><div class="scm-or">or use a token</div>` : ''}
        <form class="scm-form" data-form="connect">
          <label class="field"><span>Personal access token</span><input class="input mono" type="password" name="token" autocomplete="off" autocapitalize="off" spellcheck="false" required aria-describedby="scm-tok-help" data-focus="token"></label>
          <div class="scm-hint" id="scm-tok-help">Encrypted on the server. Kiln never shows it again.</div>
          <div class="scm-err" role="alert">${esc(S.error)}</div>
          <button class="btn primary block" type="submit" data-focus="connect" ${S.busy ? 'disabled' : ''}>${icon('key-round', 14)} Connect</button>
        </form>
      </div>`);
  }

  const accountRow = () => `<div class="scm-account">${icon('github', 14)}<span>Connected as <b>${esc(S.login || 'GitHub account')}</b></span><button class="btn ghost" type="button" data-act="disconnect" data-focus="disconnect" ${S.busy ? 'disabled' : ''}>Disconnect</button></div>`;

  function reposHtml() {
    if (!canLink) {
      const names = (S.admins ?? []).map((m) => esc(m.name)).join(', ') || 'a project owner or admin';
      return page(`${sbHead(refreshBtn())}<div class="scm-welcome">${accountRow()}<div class="scm-note">${icon('lock', 14)}<span>Only owners and admins can link a repository. Ask ${names}.</span></div></div>`);
    }
    const repos = S.repos ?? [];
    const shown = filterRepos(repos, S.q);
    const list = S.repoError && !repos.length
      ? `<div class="scm-repos-empty">Could not load repositories: ${esc(S.repoError)} <button class="btn ghost" type="button" data-act="retry" data-focus="retry">Try again</button></div>`
      : !S.repos ? '<div class="scm-repos-empty">Loading repositories…</div>'
      : shown.length ? shown.map((r) => {
        const key = repoKey(r);
        return `<button class="scm-repo" type="button" data-act="pick" data-key="${esc(key)}" data-focus="r:${esc(key)}" aria-pressed="${S.picked === key}" ${S.busy ? 'disabled' : ''}>${icon('folder', 14, 'faint')}<span class="nm mono">${esc(key)}</span>${r.private ? '<span class="badge">Private</span>' : ''}</button>`;
      }).join('')
      : `<div class="scm-repos-empty">${S.q ? `No loaded repositories match “${esc(S.q)}”. Load more to search further.` : 'No repositories on this account.'}</div>`;
    const more = `<div class="scm-more"><span class="scm-hint">${plural(repos.length, 'repository', 'repositories')} loaded${S.repoMore ? ', more available' : ''}</span>${S.repoMore ? `<button class="btn ghost" type="button" data-act="more" data-focus="more" ${S.busy ? 'disabled' : ''}>Load more</button>` : ''}</div>`;
    const berr = S.picked ? branchError(S.branch) : '';
    const hint = !S.picked ? '<div class="scm-hint" id="scm-br-hint">Pick a repository to link it.</div>' : `<div class="${berr ? 'scm-err' : 'scm-hint'}" id="scm-br-hint" role="status">${esc(berr)}</div>`;
    return page(`${sbHead(refreshBtn())}
      <div class="scm-welcome">
        ${accountRow()}
        <p class="scm-hint">Link this project to a GitHub repository. Files in Kiln and the repo stay in step.</p>
        <label class="field"><span>Search loaded repositories</span><input class="input" type="search" name="q" value="${esc(S.q)}" placeholder="owner/name" autocomplete="off" spellcheck="false" data-field="q" data-focus="q"></label>
        <div class="scm-repos" role="group" aria-label="Repositories">${list}</div>
        ${more}
        <div class="scm-warn" role="note">${icon('triangle-alert', 14)}<span>Linking imports the repository now. Files in Kiln with the same path are replaced by the repository's version. Files only in Kiln stay and show as added.</span></div>
        <label class="field"><span>Branch</span><input class="input mono" name="branch" value="${esc(S.branch)}" autocomplete="off" spellcheck="false" aria-describedby="scm-br-hint" data-field="branch" data-focus="branch" ${S.busy ? 'disabled' : ''}></label>
        ${hint}
        <button class="btn primary block" type="button" data-act="link" data-focus="link" ${!S.picked || berr || S.busy ? 'disabled' : ''}>${icon('link', 14)} Link repository</button>
      </div>`);
  }

  function linkedHtml() {
    const L = S.link;
    const busy = S.busy ? 'disabled' : '';
    const focusChange = S.changes.find((c) => c.path === S.focus);
    const count = S.changes.filter((c) => S.selected.has(c.path)).length;
    return `<div class="scm-wrap">
      ${sbHead(refreshBtn() + menuHtml())}
      <div class="scm-repo-row">
        ${icon('github', 14)}
        <span class="scm-head-title mono" title="${esc(`${L.owner}/${L.repo}`)}">${esc(L.owner)}/${esc(L.repo)}</span>
        <span class="badge" title="Branch">${esc(L.branch)}</span>
        <span class="badge" title="Last synced commit">${esc(shortSha(L.baseSha))}</span>
        <span class="grow"></span>
        ${canWrite ? `<button class="btn ghost" type="button" data-act="pull" data-focus="pull" title="Pull from GitHub" ${busy}>${icon('download', 14)} Pull</button>` : ''}
      </div>
      ${S.confirmUnlink ? `<div class="scm-confirm" role="group" aria-label="Confirm unlink">
        <p>Unlink ${esc(L.owner)}/${esc(L.repo)}? Files stay in Kiln. GitHub is not changed.</p>
        <button class="btn ghost" type="button" data-act="unlink-cancel" data-focus="unlink-cancel" ${busy}>Cancel</button>
        <button class="btn danger" type="button" data-act="unlink" data-focus="unlink" ${busy}>Unlink</button>
      </div>` : ''}
      <div class="scm-scroll">
        ${canWrite ? commitHtml(count) : `<div class="scm-commit"><div class="scm-note">${icon('lock', 14)}<span>Viewers can read changes and diffs. Editors can pull and commit.</span></div></div>`}
        ${changesHtml()}
        <section class="scm-main" aria-label="Diff" ${focusChange || S.diffBusy ? '' : 'hidden'}>
          ${focusChange ? diffBarHtml(focusChange) : ''}
          ${S.diffPath ? '' : placeholderHtml()}
          <div class="scm-diff-slot" data-slot="diff" ${S.diffPath ? '' : 'hidden'}></div>
        </section>
      </div>
    </div>`;
  }

  function canLinkAdminOnly() {
    return canLink ? `<button type="button" role="menuitem" data-act="unlink-ask" data-focus="unlink-ask" ${S.busy ? 'disabled' : ''}>${icon('link', 14)} Unlink repository</button>` : '';
  }

  function placeholderHtml() {
    if (S.diffBusy) return '<div class="scm-status" role="status">Loading diff…</div>';
    if (!S.focus) return '';
    return '<div class="scm-status">This diff did not load. Open the file again to retry.</div>';
  }

  function diffBarHtml(c) {
    const b = statusBadge(c.status);
    return `<div class="scm-diffbar">
      <span class="st ${b.cls}" aria-hidden="true">${b.letter}</span><span class="sr">${b.label}</span>
      <span class="nm">${esc(c.path)}</span>
      ${c.status !== 'deleted' ? `<button class="icon-btn" type="button" data-act="open" data-path="${esc(c.path)}" data-focus="open" aria-label="Open in editor" title="Open in editor" ${S.busy ? 'disabled' : ''}>${icon('file-code', 14)}</button>` : ''}
    </div>`;
  }

  // Changes section: collapsible, with a count badge, one row per changed file.
  function changesHtml() {
    const sum = summarize(S.changes);
    const count = S.changes.filter((c) => S.selected.has(c.path)).length;
    const allOn = S.changes.length > 0 && count === S.changes.length;
    const rows = S.changes.map((c) => {
      const b = statusBadge(c.status);
      const on = S.focus === c.path;
      const p = esc(c.path);
      const slash = c.path.lastIndexOf('/');
      return `<div class="scm-row ${on ? 'on' : ''}" title="${p}">
        <input type="checkbox" class="scm-box" data-act="toggle" data-path="${p}" data-focus="t:${p}" ${S.selected.has(c.path) ? 'checked' : ''} ${S.busy ? 'disabled' : ''} aria-label="Include ${p} in the commit">
        <button class="change ${on ? 'on' : ''}" type="button" data-act="diff" data-path="${p}" data-focus="d:${p}" ${on ? 'aria-current="true"' : ''} ${S.busy ? 'disabled' : ''}>
          ${fileIcon(c.path)}<span class="nm">${esc(c.path.slice(slash + 1))}</span>${slash > 0 ? `<span class="scm-dir">${esc(c.path.slice(0, slash))}</span>` : ''}
        </button>
        <span class="scm-row-acts">${c.status !== 'deleted' ? `<button class="icon-btn" type="button" data-act="open" data-path="${p}" data-focus="o:${p}" aria-label="Open ${p}" title="Open file" ${S.busy ? 'disabled' : ''}>${icon('file-code', 14)}</button>` : ''}</span>
        <span class="st ${b.cls}" aria-hidden="true">${b.letter}</span><span class="sr">${b.label}</span>
      </div>`;
    }).join('');
    const conflicts = S.conflicts.length ? `<div class="scm-conflicts" role="region" aria-label="Conflicts">
      <p>${plural(S.conflicts.length, 'file')} changed on both sides. Kiln kept both versions with conflict markers. Resolve them, then commit.</p>
      ${S.conflicts.map((p) => `<div class="scm-conflict"><span class="nm" title="${esc(p)}">${esc(p)}</span><button class="btn ghost" type="button" data-act="open" data-path="${esc(p)}" data-focus="open-${esc(p)}" aria-label="Open ${esc(p)}" ${S.busy ? 'disabled' : ''}>${icon('file-code', 14)} Open</button></div>`).join('')}
    </div>` : '';
    const body = !S.secOpen ? '' : S.changes.length
      ? `<div class="scm-hint scm-sum">${sum.added} added · ${sum.modified} modified · ${sum.deleted} deleted</div><div class="scm-list">${rows}</div>`
      : `<div class="scm-status">${icon('git-commit-horizontal', 20)}<div>No changes. Edits you make in Kiln show up here.</div></div>`;
    return `<div class="scm-sec">
      <div class="scm-sec-h">
        <button class="scm-sec-tog" type="button" data-act="sec" data-focus="sec" aria-expanded="${S.secOpen}">${icon(S.secOpen ? 'chevron-down' : 'chevron-right', 14)}<span class="sec-title">Changes</span></button>
        <span class="badge">${S.changes.length}</span>
        <span class="grow"></span>
        ${S.changes.length ? `<label class="scm-all" title="Include all changes in the commit"><input type="checkbox" class="scm-box" data-act="all" data-focus="all" ${allOn ? 'checked' : ''} ${S.busy ? 'disabled' : ''} aria-label="Include all changes in the commit"> All</label>` : ''}
      </div>
      ${body}${conflicts}
    </div>`;
  }

  function commitHtml(count) {
    const st = commitState(count);
    const branch = S.link?.branch ?? '';
    return `<form class="scm-commit" data-form="commit">
      <textarea class="input scm-msg" name="message" rows="3" placeholder="Message (Ctrl+Enter to commit on '${esc(branch)}')" aria-label="Commit message" aria-describedby="scm-msg-hint" data-field="message" data-focus="message" ${S.busy ? 'disabled' : ''}>${esc(S.message)}</textarea>
      <div class="${st.err ? 'scm-err' : 'scm-hint'}" id="scm-msg-hint" role="status">${st.hint}</div>
      <button class="btn primary block" type="submit" data-focus="commit" title="Commit and push to GitHub" ${st.disabled ? 'disabled' : ''}>${icon('check', 14)} Commit${count ? ` (${count})` : ''}</button>
    </form>`;
  }

  // Shared by the markup and the live patch while typing, so the button and hint never disagree.
  function commitState(count = S.changes.filter((c) => S.selected.has(c.path)).length) {
    const msgErr = commitMessageError(S.message);
    if (!count) return { disabled: true, err: false, hint: 'Select at least one file to commit.' };
    if (!S.message.trim()) return { disabled: true, err: false, hint: 'Ctrl+Enter or Cmd+Enter commits.' };
    return { disabled: !!msgErr || !!S.busy, err: !!msgErr, hint: esc(msgErr || 'Ctrl+Enter or Cmd+Enter commits.') };
  }

  // ---------- Data ----------
  function applyStatus(status) {
    S.link = status?.link ?? null;
    S.changes = sortChanges(Array.isArray(status?.changes) ? status.changes : []);
    const { selected, known } = reconcileSelection(S.selected, S.known, S.changes.map((c) => c.path));
    S.selected = selected; S.known = known;
    if (!S.link || (S.focus && !S.changes.some((c) => c.path === S.focus))) { S.focus = null; S.diffPath = null; }
  }

  // Any error (404 when OAuth is not configured, or anything else) hides the button.
  async function oauthAvailable() {
    try { await get(OAUTH_START); return true; }
    catch { return false; }
  }

  // The start route is single-use and needs the Bearer token, so it is called from a click, not a link.
  async function startOAuth() {
    const r = await get(OAUTH_START);
    if (!isGitHubAuthUrl(r?.url)) throw new Error('GitHub sign-in is not available right now.');
    location.href = r.url;
  }

  async function loadRepos() {
    const page = S.repoPage + 1;
    try {
      const list = await get(`/api/github/repos?page=${page}`);
      const items = Array.isArray(list) ? list : [];
      S.repos = mergeRepos(S.repos ?? [], items);
      S.repoPage = page; S.repoMore = items.length > 0; S.repoError = '';
    } catch (e) {
      if (isTokenRejected(e)) throw e; // load() sends the user back to the connect card
      S.repos ??= []; S.repoError = e.message;
    }
  }

  async function loadAdmins() {
    try {
      const members = await get(`/api/projects/${projectId}/members`);
      return (Array.isArray(members) ? members : []).filter((m) => hasRole(m.role, 'Admin')).map((m) => ({ name: m.name || 'a member' }));
    } catch { return []; }
  }

  async function load() {
    const seq = ++loadSeq;
    try {
      const account = await get('/api/github/account');
      if (stale(seq)) return;
      S.login = account?.login ?? '';
      if (!account?.connected) {
        S.oauth = await oauthAvailable();
        if (stale(seq)) return;
        S.view = 'connect';
      } else {
        const status = await get(`/api/projects/${projectId}/github`);
        if (stale(seq)) return;
        applyStatus(status);
        if (S.link) S.view = 'linked';
        else {
          S.view = 'repos';
          if (canLink && !S.repos) { await loadRepos(); if (stale(seq)) return; }
          if (!canLink && !S.admins) { S.admins = await loadAdmins(); if (stale(seq)) return; }
        }
      }
    } catch (e) {
      if (stale(seq)) return;
      if (isTokenRejected(e)) { S.view = 'connect'; S.error = e.message; S.login = ''; }
      else { S.view = 'error'; S.error = e.message; }
    }
    if (!stale(seq)) render();
  }

  // Runs a user action: busy state, errors to toast (and inline on the connect form), then a fresh render.
  async function run(key, fn) {
    if (S.busy || disposed) return;
    S.busy = key; S.error = '';
    render();
    try { await fn(); }
    catch (e) {
      S.error = e.message; toast(e.message, 'triangle-alert');
      if (isTokenRejected(e)) { S.view = 'connect'; S.login = ''; }
    }
    finally { S.busy = ''; render(); }
  }

  async function connect(token) {
    await run('connect', async () => {
      await put('/api/github/account', { token });
      toast('GitHub account connected');
      await load();
    });
  }

  async function disconnect() {
    await run('disconnect', async () => {
      await del('/api/github/account');
      S.login = ''; S.repos = null; S.repoPage = 0; S.repoMore = false; S.repoError = '';
      S.picked = ''; S.admins = null; S.menu = false;
      toast('GitHub account disconnected');
      await load();
    });
  }

  async function linkRepo() {
    const repo = (S.repos ?? []).find((r) => repoKey(r) === S.picked);
    const branch = S.branch.trim();
    if (!repo) throw new Error('Pick a repository first.');
    const err = branchError(branch);
    if (err) throw new Error(err);
    let r;
    try {
      r = await put(`/api/projects/${projectId}/github`, { owner: repo.owner, repo: repo.name, branch });
    } catch (e) {
      if (e.status !== 409) throw e;
      // Already linked (a teammate linked it first). Show the current link.
      toast(e.message || 'This project is already linked to a repository.', 'triangle-alert');
      S.picked = ''; S.q = '';
      await load();
      return;
    }
    const imported = countOf(r?.imported), skipped = countOf(r?.skipped);
    toast(`Linked ${repoKey(repo)} on ${branch}: ${plural(imported, 'file')} imported${skipped ? `, ${plural(skipped, 'file')} skipped` : ''}.`);
    S.picked = ''; S.q = '';
    await load();
  }

  async function pull() {
    const r = await post(`/api/projects/${projectId}/github/pull`);
    S.conflicts = Array.isArray(r?.conflicts) ? r.conflicts : [];
    const summary = `${countOf(r?.updated)} updated, ${countOf(r?.deleted)} deleted`;
    toast(S.conflicts.length
      ? `Pulled: ${summary}. ${plural(S.conflicts.length, 'conflict', 'conflicts')} to resolve.`
      : `Pulled from GitHub: ${summary}`, S.conflicts.length ? 'triangle-alert' : undefined);
    await load();
  }

  async function commit() {
    const paths = S.changes.filter((c) => S.selected.has(c.path)).map((c) => c.path);
    const message = S.message.trim();
    const err = commitMessageError(message) || (paths.length ? '' : 'Select at least one file to commit.');
    if (err) throw new Error(err);
    const branch = S.link?.branch ?? '';
    const r = await post(`/api/projects/${projectId}/github/commit`, { message, paths });
    S.message = ''; S.conflicts = [];
    toast(`Committed ${shortSha(r?.sha) || 'changes'} to ${branch}`);
    await load();
  }

  async function unlink() {
    await run('unlink', async () => {
      await del(`/api/projects/${projectId}/github`);
      S.confirmUnlink = false; S.menu = false;
      S.link = null; S.changes = []; S.selected = new Set(); S.known = new Set();
      S.focus = null; S.diffPath = null; S.conflicts = []; S.message = ''; S.picked = ''; S.branch = '';
      toast('Repository unlinked. Files stay in Kiln.');
      await load();
    });
  }

  // ---------- Diff ----------
  function ensureEditor(m) {
    ed ??= m.editor.createDiffEditor(diffHost, {
      theme: monacoTheme(), readOnly: true, originalEditable: false, renderSideBySide: false, automaticLayout: true,
      minimap: { enabled: false }, fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 12, lineHeight: 18,
      scrollBeyondLastLine: false,
    });
    return ed;
  }

  function setDiffText(m, base, current, lang) {
    diffModels ??= {
      original: m.editor.createModel('', 'plaintext', m.Uri.parse('file:///__scm/original')),
      modified: m.editor.createModel('', 'plaintext', m.Uri.parse('file:///__scm/modified')),
    };
    m.editor.setModelLanguage(diffModels.original, lang);
    m.editor.setModelLanguage(diffModels.modified, lang);
    diffModels.original.setValue(base);
    diffModels.modified.setValue(current);
    ed.setModel(diffModels);
  }

  function disposeDiff() {
    ed?.dispose(); ed = null;
    diffHost.remove();
    S.diffPath = null;
  }

  async function openDiff(path) {
    const seq = ++diffSeq;
    S.focus = path; S.diffPath = null; S.diffBusy = true;
    render();
    try {
      const [d, m] = await Promise.all([get(`/api/projects/${projectId}/github/diff?path=${encodeURIComponent(path)}`), loadMonaco()]);
      if (disposed || seq !== diffSeq || S.view !== 'linked') return;
      ensureEditor(m);
      setDiffText(m, String(d?.base ?? ''), String(d?.current ?? ''), langOf(path));
      S.diffPath = path;
    } catch (e) {
      if (!disposed && seq === diffSeq) toast(e.message, 'triangle-alert');
    } finally {
      if (!disposed && seq === diffSeq) { S.diffBusy = false; render(); }
    }
  }

  // ---------- Events (delegated on host, bound once) ----------
  const ACTS = {
    retry: () => { S.repos = null; S.repoPage = 0; S.repoMore = false; S.repoError = ''; load(); },
    pick: (el) => {
      const r = (S.repos ?? []).find((x) => repoKey(x) === el.dataset.key);
      if (!r) return;
      S.picked = repoKey(r); S.branch = r.defaultBranch || 'main';
      render();
    },
    oauth: () => run('oauth', startOAuth),
    more: () => run('more', loadRepos),
    link: () => run('link', linkRepo),
    pull: () => run('pull', pull),
    diff: (el) => openDiff(el.dataset.path),
    open: (el) => openFile(el.dataset.path),
    menu: () => {
      S.menu = !S.menu;
      want = S.menu ? (canLink ? 'unlink-ask' : 'disconnect') : 'menu';
      render();
    },
    'unlink-ask': () => { S.menu = false; S.confirmUnlink = true; want = 'unlink-cancel'; render(); },
    'unlink-cancel': () => { S.confirmUnlink = false; want = 'menu'; render(); },
    unlink: () => unlink(),
    disconnect: () => disconnect(),
    refresh: () => load(),
    sec: () => { S.secOpen = !S.secOpen; want = 'sec'; render(); },
  };

  function onClick(e) {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled || el.tagName === 'INPUT') return;
    const fn = ACTS[el.dataset.act];
    if (fn) fn(el);
  }

  function onChange(e) {
    const t = e.target;
    if (t.dataset.act === 'toggle') {
      t.checked ? S.selected.add(t.dataset.path) : S.selected.delete(t.dataset.path);
      render();
    } else if (t.dataset.act === 'all') {
      S.selected = new Set(t.checked ? S.changes.map((c) => c.path) : []);
      render();
    }
  }

  function onInput(e) {
    const t = e.target;
    if (t.dataset.field === 'q') { S.q = t.value; render(); }
    else if (t.dataset.field === 'branch') { S.branch = t.value; render(); }
    else if (t.dataset.field === 'message') {
      S.message = t.value;
      const btn = host.querySelector('[data-focus="commit"]');
      const hint = host.querySelector('#scm-msg-hint');
      if (!btn || !hint) return;
      const st = commitState();
      btn.disabled = st.disabled;
      hint.className = st.err ? 'scm-err' : 'scm-hint';
      hint.innerHTML = st.hint;
    }
  }

  function onSubmit(e) {
    const f = e.target;
    if (f.dataset.form === 'connect') {
      e.preventDefault();
      const token = f.token.value.trim();
      if (!token) { S.error = 'Paste your token first.'; render(); return; }
      connect(token);
    } else if (f.dataset.form === 'commit') {
      e.preventDefault();
      if (!commitState().disabled) run('commit', commit);
    }
  }

  function onKeydown(e) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.dataset?.field === 'message') {
      e.preventDefault();
      if (!commitState().disabled) run('commit', commit);
    } else if (e.key === 'Escape' && (S.menu || S.confirmUnlink)) {
      S.menu = false; S.confirmUnlink = false; want = 'menu'; render();
    }
  }

  const onDocDown = (e) => {
    if (S.menu && !e.target.closest?.('.scm-menu-wrap')) { S.menu = false; render(); }
  };

  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  host.addEventListener('input', onInput);
  host.addEventListener('submit', onSubmit);
  host.addEventListener('keydown', onKeydown);
  document.addEventListener('pointerdown', onDocDown);
  // The server pushes project.github events; refresh on any for this project (also covers re-showing the page).
  const unsubscribe = onRealtime?.((m) => { if (m?.projectId === projectId) load(); });

  // OAuth returns to #scm, or #scm&github_error=<code> when sign-in failed. Say why once, then clean the URL.
  const ghErr = githubErrorFromHash(location.hash);
  if (ghErr) {
    toast(githubErrorMessage(ghErr), 'triangle-alert');
    history.replaceState(null, '', `${location.pathname}${location.search}#scm`);
  }
  render();
  load();

  return function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe?.();
    host.removeEventListener('click', onClick);
    host.removeEventListener('change', onChange);
    host.removeEventListener('input', onInput);
    host.removeEventListener('submit', onSubmit);
    host.removeEventListener('keydown', onKeydown);
    document.removeEventListener('pointerdown', onDocDown);
    disposeDiff();
    host.innerHTML = '';
  };
}
