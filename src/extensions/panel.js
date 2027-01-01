// The Extensions side bar view, like VS Code's: a search box, Installed and Available groups, and each
// extension's own panel when it has one. Draws what host.js reports; every action goes through the host.
import { icon } from '../icons.js';
import { PERMISSIONS, parseExtensionFile, customIdFor } from './manifest.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Short plain words for the list line, e.g. "Can read files, show a panel".
const SHORT = { 'files:read': 'read files', 'files:write': 'change files', 'ui:panel': 'show a panel', 'status:item': 'show status text', commands: 'add commands', 'ui:theme': 'change colours' };
const ROLE_NOTE = 'Ask an Owner, Admin or Editor to change extensions';

// ui: { dialog(title, body, foot, wide, ic), closeLayer(), toast(msg, ic) } from main.js. canEdit() / isAdmin(): this user's role.
export function mountExtensionsView(host, { extHost, ui, canEdit, isAdmin }) {
  let query = '';
  let view = 'list'; // 'list' or 'panel'
  let openId = null;
  const collapsed = new Set();

  host.innerHTML = `
    <div class="ext-view" id="ext-list-view">
      <div class="panel-head"><span>EXTENSIONS</span><span class="ext-head-acts" style="margin-left:auto">
        <button class="icon-btn" data-ext="from-file" aria-label="Install from file" title="Install from File...">${icon('download', 16)}</button>
      </span></div>
      <div class="ext-search-row"><input class="input ext-search" id="ext-q" placeholder="Search Extensions" aria-label="Search Extensions" autocomplete="off" spellcheck="false"></div>
      <div class="ext-list" id="ext-list" role="list"></div>
      <input type="file" id="ext-file" accept=".js,.json" hidden>
    </div>
    <div class="ext-view ext-panel-view" id="ext-panel-view" hidden>
      <div class="panel-head"><button class="icon-btn" data-ext="back" aria-label="Back to Extensions" title="Back to Extensions">${icon('chevron-right', 16, 'ext-back-ic')}</button><span class="ext-panel-title" id="ext-panel-title"></span></div>
    </div>`;
  const list = host.querySelector('#ext-list');
  const listView = host.querySelector('#ext-list-view');
  const panelView = host.querySelector('#ext-panel-view');
  const panelTitle = host.querySelector('#ext-panel-title');
  const fileInput = host.querySelector('#ext-file');
  host.querySelector('#ext-panel-view').appendChild(extFramesHost());

  function extFramesHost() {
    const el = document.createElement('div');
    el.id = 'ext-frames';
    el.className = 'ext-frames';
    return el;
  }

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const nameOf = (it) => it.name;
  function permsLine(it) {
    if (!it.permissions.length) return 'Asks for nothing extra';
    return `Can ${it.permissions.map((p) => SHORT[p] || p).join(', ')}`;
  }

  function row(it) {
    const acts = [];
    const why = (ok, label) => (ok ? '' : ` disabled title="${esc(ROLE_NOTE)}"`);
    const editOk = canEdit();
    if (!it.installed && it.builtin) {
      acts.push(`<button class="btn primary sm" data-ext="install" data-id="${esc(it.id)}"${why(editOk)}>Install</button>`);
    } else if (it.needsApproval) {
      acts.push(`<button class="btn primary sm" data-ext="allow" data-id="${esc(it.id)}" title="Runs in its own sandbox only after you allow this exact code">Allow to run</button>`);
    } else if (!it.enabled) {
      acts.push(`<button class="btn primary sm" data-ext="on" data-id="${esc(it.id)}"${why(it.builtin ? editOk : isAdmin())}>Turn on</button>`);
    } else {
      acts.push(`<button class="btn ghost sm" data-ext="off" data-id="${esc(it.id)}"${why(it.builtin ? editOk : isAdmin())}>Turn off</button>`);
      if (it.hasPanel && it.ready) acts.push(`<button class="btn ghost sm" data-ext="open" data-id="${esc(it.id)}">Open</button>`);
    }
    if (it.installed || !it.builtin) {
      acts.push(`<button class="btn ghost sm" data-ext="remove" data-id="${esc(it.id)}"${why(it.builtin ? editOk : isAdmin())}>Remove</button>`);
    }
    const note = it.needsApproval ? '<div class="ext-note">Not running. Allow it only if you trust this code.</div>'
      : it.error ? `<div class="ext-note ext-err">${esc(it.error)}</div>` : '';
    return `<div class="ext-item ${it.enabled ? 'is-on' : ''}" role="listitem">
      <span class="ext-ico">${icon(it.icon || 'puzzle', 22)}</span>
      <div class="ext-body">
        <div class="ext-line1"><span class="ext-name">${esc(nameOf(it))}</span><span class="ext-ver">${esc(it.version)}</span></div>
        <div class="ext-desc">${esc(it.description)}</div>
        <div class="ext-pub">${esc(it.builtin ? 'Kiln' : 'Added to this project')} · ${esc(permsLine(it))}</div>
        <div class="ext-acts">${acts.join('')}</div>
        ${note}
      </div>
    </div>`;
  }

  function render() {
    if (view !== 'list') return;
    const q = query.trim().toLowerCase();
    const all = extHost.list().filter((it) => !q || [it.name, it.description, it.author, it.id].some((v) => String(v ?? '').toLowerCase().includes(q)));
    const groups = [
      ['installed', 'Installed', all.filter((it) => it.installed || !it.builtin)],
      ['available', 'Available', all.filter((it) => it.builtin && !it.installed)],
    ];
    list.innerHTML = groups.map(([key, label, items]) => {
      const open = !collapsed.has(key);
      return `<section class="ext-sec">
        <button class="ext-sec-h" data-sec="${key}" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right', 14)}<span>${label}</span><span class="badge">${items.length}</span></button>
        ${open ? (items.map(row).join('') || `<div class="ext-empty">${key === 'installed' ? (q ? 'No installed extensions match' : 'No extensions installed yet') : (q ? 'Nothing matches' : 'Everything is installed')}</div>`) : ''}
      </section>`;
    }).join('') || '<div class="ext-empty">No extensions match your search.</div>';
    host.querySelector('[data-ext=from-file]').disabled = !isAdmin();
    host.querySelector('[data-ext=from-file]').title = isAdmin() ? 'Install from File...' : 'Only an Owner or Admin can install from a file';
  }

  async function run(fn, okMsg) {
    try { await fn(); if (okMsg) ui.toast(okMsg); } catch (err) { ui.toast(err.message || 'That did not work', 'triangle-alert'); }
  }

  list.addEventListener('click', (ev) => {
    const sec = ev.target.closest('[data-sec]');
    if (sec) { collapsed.has(sec.dataset.sec) ? collapsed.delete(sec.dataset.sec) : collapsed.add(sec.dataset.sec); return render(); }
    const b = ev.target.closest('[data-ext]');
    if (!b || b.disabled) return;
    const id = b.dataset.id;
    const it = extHost.list().find((x) => x.id === id);
    if (b.dataset.ext === 'install') run(() => extHost.setEnabled(id, true), `Installed ${it?.name ?? id}`);
    else if (b.dataset.ext === 'on') run(() => extHost.setEnabled(id, true), `Turned on ${it?.name ?? id}`);
    else if (b.dataset.ext === 'off') run(() => extHost.setEnabled(id, false), `Turned off ${it?.name ?? id}`);
    else if (b.dataset.ext === 'allow') { extHost.allow(id); ui.toast(`Allowed ${it?.name ?? id}`); }
    else if (b.dataset.ext === 'open') openPanel(id);
    else if (b.dataset.ext === 'remove') {
      ui.dialog(`Remove ${it?.name ?? id}?`, `<p>${it?.builtin ? 'It goes back to Available. Its settings are removed.' : 'Its code is removed from this project.'}</p>`,
        `<button class="btn primary" id="ext-rm-ok">Remove</button><button class="btn ghost" data-act="close">Cancel</button>`, false, 'warning');
      document.querySelector('#ext-rm-ok')?.addEventListener('click', () => { ui.closeLayer(); run(() => extHost.remove(id), `Removed ${it?.name ?? id}`); });
    }
  });

  host.querySelector('#ext-q').addEventListener('input', (ev) => { query = ev.target.value; render(); });
  host.querySelector('[data-ext=from-file]').addEventListener('click', () => {
    if (!isAdmin()) return ui.toast('Only an Owner or Admin can install an extension from a file', 'info');
    fileInput.value = '';
    fileInput.click();
  });
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    let parsed;
    try { parsed = parseExtensionFile(f.name, await f.text()); } catch (err) { return ui.toast(err.message, 'triangle-alert'); }
    confirmInstall(parsed);
  });

  // One plain dialog: what the code may do, and the exact code. Nothing runs until the person allows it.
  function confirmInstall(p) {
    const perms = p.permissions.length
      ? `<ul class="ext-perms">${p.permissions.map((x) => `<li>${esc(PERMISSIONS[x] || x)}</li>`).join('')}</ul>`
      : '<p class="caption">It asks for no permissions. It can only run its own code.</p>';
    const preview = esc(p.code.split('\n').slice(0, 14).join('\n')) + (p.code.split('\n').length > 14 ? '\n...' : '');
    ui.dialog(`Install ${p.name}?`, `
      <p>${esc(p.description || 'A custom extension')}</p>
      <p class="caption">This extension may:</p>${perms}
      <p class="caption">It runs in its own sandbox. It cannot reach the internet, cannot see your sign-in, and cannot see other projects.</p>
      <pre class="ext-code">${preview}</pre>`,
      `<button class="btn primary" id="ext-allow">Allow and install</button><button class="btn ghost" data-act="close">Cancel</button>`, true, 'shield');
    document.querySelector('#ext-allow')?.addEventListener('click', () => {
      ui.closeLayer();
      run(() => extHost.installFromFile(p, customIdFor(p.name)), `Installed ${p.name}`);
    });
  }

  function openPanel(id) {
    const it = extHost.list().find((x) => x.id === id);
    if (!it?.hasPanel || !it.active) return;
    view = 'panel';
    openId = id;
    listView.hidden = true;
    panelView.hidden = false;
    panelTitle.textContent = it.name;
    extHost.showFrame(id);
  }
  function showList() {
    view = 'list';
    openId = null;
    extHost.showFrame(null);
    listView.hidden = false;
    panelView.hidden = true;
    render();
  }
  panelView.querySelector('[data-ext=back]').addEventListener('click', showList);

  render();
  return {
    render,
    openPanel,
    showList,
    get openId() { return openId; },
    dispose() { showList(); host.innerHTML = ''; },
  };
}
