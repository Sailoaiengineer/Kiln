// VS Code-style Extensions Marketplace sidebar + Custom Extension creator modal.
import { icon } from '../icons.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const STARTER_CODE = `// Custom Kiln Extension
// Available on api: registerPanel, registerCommand, registerStatusItem,
// registerTheme, applyTheme, editor, toast, onChange
api.registerCommand({
  id: 'hello',
  label: 'My Extension: Say Hello',
  run() {
    const file = api.editor.getActivePath() || 'workspace';
    api.toast('Hello from custom extension on ' + file + '!');
  },
});
api.registerStatusItem({
  id: 'badge',
  text: 'Custom Ext',
  title: 'Run custom command',
  onClick: () => api.toast('Custom extension status clicked!'),
});`;

export function mountExtensionsPanel(host, { extHost, isAdmin = false, openExtPanel, openCommandPalette, openModal, closeModal, toast }) {
  let query = '';
  const collapsed = new Set(); // section keys folded shut
  const managing = new Set(); // extension ids with the gear row open

  host.innerHTML = `
    <div class="ext-mkt">
      <div class="ext-mkt-top">
        <div class="ext-search-row">
          <input class="input ext-search" id="ext-q" placeholder="Search Extensions in Kiln" aria-label="Search Extensions in Kiln" autocomplete="off" spellcheck="false">
          <button class="icon-btn" data-ext-act="palette" title="Show Commands" aria-label="Show Commands">${icon('terminal', 14)}</button>
        </div>
        ${isAdmin ? `<button class="btn primary block" data-ext-act="new-custom">${icon('plus', 14)} Build Custom Extension (Sandboxed)</button>` : '<div class="ext-note">Custom extension uploads require Admin+ role.</div>'}
      </div>
      <div class="ext-mkt-list" id="ext-list"></div>
    </div>`;
  const list = host.querySelector('#ext-list');

  // Sections: INSTALLED = enabled custom extensions, BUILT-IN = Kiln's own, RECOMMENDED = custom ones not enabled yet.
  const SECTIONS = [['installed', 'Installed'], ['builtin', 'Built-in'], ['recommended', 'Recommended']];

  function item(e, panelsByExt) {
    const panelId = panelsByExt.get(e.id);
    const perms = e.permissions?.length ? ` · ${e.permissions.map((pm) => esc(pm)).join(', ')}` : '';
    const approve = e.enabled && e.needsApproval
      ? `<button class="btn primary sm" data-approve="${esc(e.id)}" title="An Admin added this code. It runs in your browser only after you allow it.">Allow to run</button>` : '';
    const main = !e.enabled
      ? `<button class="btn primary sm" data-toggle="${esc(e.id)}" data-on="1">${e.builtin ? 'Enable' : 'Install'}</button>` : '';
    const manage = managing.has(e.id) ? `<div class="ext-manage">
        ${e.enabled ? `<button class="btn ghost sm" data-toggle="${esc(e.id)}" data-on="0">Disable</button>` : ''}
        ${e.enabled && panelId ? `<button class="btn ghost sm" data-open-panel="${esc(panelId)}">Open</button>` : ''}
        ${!e.builtin ? `<button class="btn ghost sm" data-remove="${esc(e.id)}">Remove</button>` : ''}
      </div>` : '';
    return `<div class="ext-item ${e.enabled ? 'is-on' : ''}">
      <span class="ext-ico">${icon(e.icon || 'puzzle', 22)}</span>
      <div class="ext-body">
        <div class="ext-line1"><span class="ext-name">${esc(e.name)}</span><span class="ext-ver">v${esc(e.version)}</span></div>
        <div class="ext-desc">${esc(e.description)}</div>
        <div class="ext-line3"><span class="ext-pub">${esc(e.publisher)}${perms}</span></div>
        <div class="ext-acts">${main}${approve}<button class="icon-btn ext-gear" data-manage="${esc(e.id)}" aria-expanded="${managing.has(e.id)}" title="Manage ${esc(e.name)}" aria-label="Manage ${esc(e.name)}">${icon('settings', 14)}</button></div>
        ${e.enabled && e.needsApproval ? '<div class="ext-note">Not running. An Admin added this custom code; allow it only if you trust it.</div>' : ''}
        ${manage}
      </div>
    </div>`;
  }

  function renderList() {
    const q = query.trim().toLowerCase();
    const all = extHost.listCatalog().filter((e) => !q || [e.name, e.description, e.category, e.publisher].some((v) => String(v ?? '').toLowerCase().includes(q)));
    const groups = { installed: all.filter((e) => e.enabled && !e.builtin), builtin: all.filter((e) => e.builtin), recommended: all.filter((e) => !e.enabled && !e.builtin) };
    const panelsByExt = new Map();
    for (const p of extHost.listPanels()) panelsByExt.set(p.extId, p.id);
    const html = SECTIONS.map(([key, label]) => {
      const items = groups[key];
      if (!items.length && (q || key === 'recommended')) return '';
      const open = !collapsed.has(key);
      return `<section class="ext-sec">
        <button class="ext-sec-h" data-sec="${key}" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right', 14)}<span>${label}</span><span class="badge">${items.length}</span></button>
        ${open ? (items.map((e) => item(e, panelsByExt)).join('') || '<div class="ext-empty">None</div>') : ''}
      </section>`;
    }).join('');
    list.innerHTML = html || '<div class="ext-empty">No extensions match your search.</div>';
  }

  // Delegated once: the list is redrawn on every change, the search box keeps its focus.
  list.addEventListener('click', (ev) => {
    const t = (sel) => ev.target.closest(sel)?.dataset;
    const sec = t('[data-sec]'), man = t('[data-manage]'), tog = t('[data-toggle]'), pan = t('[data-open-panel]');
    const appr = t('[data-approve]'), rm = t('[data-remove]');
    if (sec) { collapsed.has(sec.sec) ? collapsed.delete(sec.sec) : collapsed.add(sec.sec); renderList(); }
    else if (man) { managing.has(man.manage) ? managing.delete(man.manage) : managing.add(man.manage); renderList(); }
    else if (tog) {
      if (tog.on === '1') { extHost.enable(tog.toggle); toast?.('Extension installed & activated'); }
      else { extHost.disable(tog.toggle); toast?.('Extension disabled'); }
    }
    else if (pan) openExtPanel?.(pan.openPanel);
    else if (appr) { if (extHost.approve(appr.approve)) toast?.('Extension allowed and running'); renderList(); }
    else if (rm) {
      extHost.uninstallCustom(rm.remove)
        .then(() => toast?.('Custom extension removed'))
        .catch((err) => toast?.(err.message || 'Failed to remove extension', 'triangle-alert'));
    }
  });
  host.querySelector('#ext-q').addEventListener('input', (ev) => { query = ev.target.value; renderList(); });
  host.querySelector('[data-ext-act=palette]')?.addEventListener('click', () => openCommandPalette?.());
  host.querySelector('[data-ext-act=new-custom]')?.addEventListener('click', () => showCustomModal());

  function showCustomModal() {
    openModal?.(`
      <form class="dialog" id="custom-ext-form" style="max-width:560px">
        <div class="title" style="margin-bottom:4px">Build a Custom Kiln Extension</div>
        <p class="muted" style="margin:0 0 12px;font-size:12px">Runs inside Kiln with access to <code>api.registerPanel</code>, <code>api.registerCommand</code>, <code>api.registerStatusItem</code>, and <code>api.editor</code>.</p>
        <label class="field"><span>Name</span><input class="input" name="name" placeholder="My Studio Helper" required></label>
        <label class="field" style="margin-top:8px"><span>Description</span><input class="input" name="description" placeholder="Adds custom commands and status item"></label>
        <label class="field" style="margin-top:8px"><span>Permissions</span><div style="display:flex;flex-wrap:wrap;gap:10px;font-size:12px;margin-top:4px"><label><input type="checkbox" name="perm" value="commands" checked> commands</label><label><input type="checkbox" name="perm" value="status:item" checked> status:item</label><label><input type="checkbox" name="perm" value="files:read" checked> files:read</label><label><input type="checkbox" name="perm" value="files:write"> files:write</label></div></label>
        <label class="field" style="margin-top:8px"><span>JavaScript (<code>api</code>)</span><textarea class="input mono" name="code" rows="10" style="height:auto;padding:8px;font-size:12px" required>${esc(STARTER_CODE)}</textarea></label>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px">
          <button type="button" class="btn ghost" id="ce-cancel">Cancel</button>
          <button type="submit" class="btn primary">Install &amp; Activate</button>
        </div>
      </form>`, (box) => {
      box.querySelector('#ce-cancel')?.addEventListener('click', () => closeModal?.());
      box.querySelector('#custom-ext-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.currentTarget);
        const permissions = fd.getAll('perm').map(String);
        try {
          const m = await extHost.installCustom({ name: fd.get('name'), description: fd.get('description'), permissions, code: fd.get('code') });
          closeModal?.();
          toast?.(`Installed "${m.name}"`);
        } catch (err) {
          toast?.(err.message || 'Install failed', 'triangle-alert');
        }
      });
    });
  }

  const off = extHost.subscribe(renderList);
  renderList();
  return { dispose: off };
}
