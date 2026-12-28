// The Extensions view in the side bar, like VS Code's: search Open VSX, install, turn off, uninstall,
// and install from a .vsix file. The work of applying extensions is in host.js.
import { get, post, patch, del, api } from '../api.js';
import { icon } from '../icons.js';
import { installedExtensions, extensionError, onExtensionsChanged, startExtensions } from './host.js';
import { setTheme, getTheme } from '../theme.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const count = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n));

let host = null, deps = null;
const st = { q: '', results: null, searching: false, error: '', registry: true, busy: new Set(), open: { installed: true, results: true } };
let searchSeq = 0, searchTimer = 0;
const iconUrls = new Map(); // ext id@version -> object URL of its icon

export function mountExtensionsView(el, d) {
  deps = d;
  if (host === el) return render();
  host = el;
  el.addEventListener('click', onClick);
  el.addEventListener('input', (e) => {
    if (e.target.id !== 'ext-q') return;
    st.q = e.target.value;
    clearTimeout(searchTimer); searchTimer = setTimeout(search, 300);
  });
  el.addEventListener('change', onFile);
  onExtensionsChanged(render);
  render();
  search();
}

async function search() {
  const my = ++searchSeq;
  st.searching = true; st.error = ''; paintResults();
  try {
    const r = await get('/api/extensions/search?q=' + encodeURIComponent(st.q.trim()));
    if (my !== searchSeq) return;
    st.registry = r.registry; st.results = r.extensions;
  } catch (e) {
    if (my !== searchSeq) return;
    st.results = []; st.error = e.status === 404 ? 'Extensions are not available on this server.' : `Could not search Open VSX: ${e.message}`;
  }
  st.searching = false; paintResults();
}

function head(key, title, n, acts = '') {
  return `<div class="sec-head" role="button" tabindex="0" data-x="sec" data-v="${key}" aria-expanded="${st.open[key]}"><span class="chev-s">${icon(st.open[key] ? 'chevron-down' : 'chevron-right', 16)}</span><span class="sec-title">${esc(title)}</span>${n != null ? `<span class="badge ext-count">${n}</span>` : ''}<span class="sec-acts">${acts}</span></div>`;
}

function render() {
  if (!host) return;
  const q = host.querySelector('#ext-q');
  const focus = document.activeElement === q, caret = q?.selectionStart;
  host.innerHTML = `<div class="panel-head"><span>EXTENSIONS</span><span style="margin-left:auto;display:flex">
      <button class="icon-btn" data-x="vsix" aria-label="Install from VSIX" title="Install from VSIX...">${icon('upload', 16)}</button>
      <button class="icon-btn" data-x="refresh" aria-label="Refresh" title="Refresh">${icon('refresh', 16)}</button></span></div>
    <div class="ext-search"><input class="input" id="ext-q" type="search" placeholder="Search Extensions in Open VSX" aria-label="Search Extensions in Open VSX" value="${esc(st.q)}" autocomplete="off" spellcheck="false"></div>
    <input type="file" id="ext-file" accept=".vsix" hidden>
    <div class="ext-body">
      <div id="ext-installed"></div>
      <div id="ext-results"></div>
    </div>`;
  paintInstalled(); paintResults();
  if (focus) { const n = host.querySelector('#ext-q'); n.focus(); n.setSelectionRange(caret, caret); }
}

function card(e, { installed }) {
  const err = installed && extensionError(e.id);
  const busy = st.busy.has(e.id);
  const mine = installedExtensions().find((x) => x.id === e.id);
  const pic = installed ? `<span class="ext-ic" data-icon="${esc(e.id)}">${icon('blocks', 24)}</span>` : e.icon ? `<img class="ext-ic" src="${esc(e.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="ext-ic">${icon('blocks', 24)}</span>`;
  const meta = installed
    ? `<span class="ext-adds">${esc(e.adds.join(' · ') || 'Nothing Kiln can use')}</span>`
    : `<span class="ext-dl" title="Installs">${icon('download', 12)} ${count(e.downloads)}</span>`;
  let acts;
  if (busy) acts = `<span class="caption">Working…</span>`;
  else if (installed) {
    const theme = e.enabled && e.summary.themes[0];
    acts = `${theme ? `<button class="btn ghost sm" data-x="theme" data-id="${esc(e.id)}">${`ext:${e.id}/${theme.id}` === getTheme() ? 'Theme in use' : 'Set Color Theme'}</button>` : ''}
      <button class="btn ghost sm" data-x="toggle" data-id="${esc(e.id)}">${e.enabled ? 'Disable' : 'Enable'}</button>
      <button class="btn ghost sm" data-x="remove" data-id="${esc(e.id)}">Uninstall</button>`;
  } else acts = mine ? `<span class="caption">Installed</span>` : `<button class="btn primary sm" data-x="install" data-id="${esc(e.id)}">Install</button>`;
  return `<div class="ext-card ${installed && !e.enabled ? 'off' : ''}" role="listitem">
    ${pic}
    <div class="ext-main">
      <div class="ext-title"><span class="ext-name">${esc(e.name)}</span>${installed ? `<span class="ext-ver">v${esc(e.version)}</span>` : ''}</div>
      <div class="ext-desc" title="${esc(e.description)}">${esc(e.description)}</div>
      <div class="ext-foot"><span class="ext-pub">${esc(e.publisher)}</span>${meta}</div>
      ${installed && e.summary.needsNode ? `<div class="ext-note">Part of this extension needs VS Code's Node.js host, which Kiln doesn't have. Its themes, snippets and languages still work.</div>` : ''}
      ${err ? `<div class="ext-err" role="alert">${icon('error', 12)} ${esc(err)}</div>` : ''}
      <div class="ext-acts">${acts}</div>
    </div></div>`;
}

function paintInstalled() {
  const el = host?.querySelector('#ext-installed'); if (!el) return;
  const list = installedExtensions();
  el.innerHTML = head('installed', 'Installed', list.length) + (st.open.installed
    ? (list.length ? `<div role="list">${list.map((e) => card(e, { installed: true })).join('')}</div>` : `<div class="ext-empty caption">No extensions yet. Search above, or install a .vsix file.</div>`)
    : '');
  for (const e of list) loadIcon(e);
}

function paintResults() {
  const el = host?.querySelector('#ext-results'); if (!el) return;
  const title = st.q.trim() ? 'Open VSX: results' : 'Open VSX: popular';
  let body;
  if (!st.registry) body = `<div class="ext-empty caption">Search is turned off on this server. Download a .vsix file from open-vsx.org and install it with the upload button above.</div>`;
  else if (st.error) body = `<div class="ext-empty caption">${esc(st.error)} You can still install a .vsix file.</div>`;
  else if (st.searching && !st.results) body = `<div class="ext-empty caption">Searching…</div>`;
  else if (!st.results?.length) body = `<div class="ext-empty caption">No extensions found.</div>`;
  else body = `<div role="list">${st.results.map((e) => card(e, { installed: false })).join('')}</div>`;
  el.innerHTML = head('results', title, null) + (st.open.results ? body : '');
}

async function loadIcon(e) {
  const path = e.summary.icon; if (!path) return;
  const key = `${e.id}@${e.version}`;
  if (!iconUrls.has(key)) {
    iconUrls.set(key, api('GET', `/api/extensions/${encodeURIComponent(e.id)}/file?path=${encodeURIComponent(path)}&v=${encodeURIComponent(e.version)}`, undefined, { raw: true })
      .then((r) => r.blob()).then((b) => URL.createObjectURL(b)).catch(() => null));
  }
  const url = await iconUrls.get(key);
  const slot = url && host?.querySelector(`[data-icon="${CSS.escape(e.id)}"]`);
  if (slot) slot.innerHTML = `<img class="ext-ic" src="${esc(url)}" alt="">`;
}

// Runs a change, then reloads every extension so the change shows at once.
async function act(id, fn, done) {
  st.busy.add(id); render();
  try {
    const r = await fn();
    await startExtensions(deps);
    if (done) deps.toast(done(r), 'circle-check');
  } catch (e) { deps.toast(e.message, 'triangle-alert'); }
  finally { st.busy.delete(id); render(); }
}

const installedMsg = (r) => {
  const e = r.extensions.find((x) => x.id === r.id);
  const failed = r.packFailed?.length ? ` ${r.packFailed.length} extension${r.packFailed.length > 1 ? 's' : ''} in the pack could not be installed.` : '';
  return `${e?.name ?? r.id} is installed.${e?.summary.themes.length ? ' Pick its theme with Set Color Theme.' : ''}${failed}`;
};

function onClick(ev) {
  const b = ev.target.closest('[data-x]'); if (!b || b.disabled) return;
  const id = b.dataset.id, x = b.dataset.x;
  if (x === 'sec') { st.open[b.dataset.v] = !st.open[b.dataset.v]; render(); }
  else if (x === 'refresh') { startExtensions(deps).then(render); search(); }
  else if (x === 'vsix') host.querySelector('#ext-file').click();
  else if (x === 'install') act(id, () => post('/api/extensions/install', { id }), installedMsg);
  else if (x === 'remove') act(id, () => del(`/api/extensions/${encodeURIComponent(id)}`), () => 'Uninstalled.');
  else if (x === 'toggle') {
    const e = installedExtensions().find((y) => y.id === id);
    act(id, () => patch(`/api/extensions/${encodeURIComponent(id)}`, { enabled: !e.enabled }), () => (e.enabled ? `${e.name} is turned off.` : `${e.name} is turned on.`));
  } else if (x === 'theme') {
    const e = installedExtensions().find((y) => y.id === id);
    const themes = e.summary.themes;
    if (themes.length === 1) { setTheme(`ext:${id}/${themes[0].id}`); render(); }
    else deps.pickTheme(themes.map((t) => ({ label: t.label, id: `ext:${id}/${t.id}` })), render);
  }
}

async function onFile(ev) {
  if (ev.target.id !== 'ext-file') return;
  const f = ev.target.files?.[0]; ev.target.value = '';
  if (!f) return;
  await act('vsix:' + f.name, async () => api('POST', '/api/extensions/upload', f), installedMsg);
}
