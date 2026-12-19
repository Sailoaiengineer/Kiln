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
  let filter = 'all'; // all | installed

  function render() {
    const list = extHost.listCatalog().filter((e) => {
      if (filter === 'installed' && !e.enabled) return false;
      if (!query) return true;
      const q = query.toLowerCase();
      return e.name.toLowerCase().includes(q) || e.description.toLowerCase().includes(q) || e.category.toLowerCase().includes(q);
    });
    const panelsByExt = new Map();
    for (const p of extHost.listPanels()) panelsByExt.set(p.extId, p.id);

    host.innerHTML = `
      <div class="ext-mkt">
        <div class="ext-mkt-top">
          <input class="input ext-search" id="ext-q" placeholder="Search extensions…" value="${esc(query)}" aria-label="Search extensions">
          <div class="ext-mkt-bar">
            <div class="seg">
              <button data-f="all" class="${filter === 'all' ? 'on' : ''}">Marketplace</button>
              <button data-f="installed" class="${filter === 'installed' ? 'on' : ''}">Installed</button>
            </div>
            <button class="btn ghost sm" data-ext-act="palette" title="Command Palette (⌘⇧P)">${icon('terminal', 13)} Commands</button>
          </div>
          ${isAdmin ? `<button class="btn primary sm block" data-ext-act="new-custom">${icon('plus', 13)} Build Custom Extension (Sandboxed)</button>` : `<div class="ext-card-pub" style="padding:2px 2px 0">Custom extension uploads require Admin+ role.</div>`}
        </div>
        <div class="ext-mkt-list">
          ${list.map((e) => {
            const panelId = panelsByExt.get(e.id);
            return `<div class="ext-card ${e.enabled ? 'is-on' : ''}">
              <div class="ext-card-head">
                <span class="ext-ico">${icon(e.icon || 'puzzle', 16)}</span>
                <div class="ext-card-meta">
                  <div class="ext-card-title">${esc(e.name)} <span class="ext-ver">v${esc(e.version)}</span></div>
                  <div class="ext-card-pub">${esc(e.publisher)} · ${esc(e.category)}</div>
                </div>
              </div>
              <p class="ext-card-desc">${esc(e.description)}</p>${e.enabled && e.needsApproval ? `<p class="ext-card-pub">Not running. An Admin added this custom code; allow it only if you trust it.</p>` : ''}${e.permissions?.length ? `<div style="display:flex;flex-wrap:wrap;gap:4px">${e.permissions.map((pm) => `<span class="ext-badge" style="background:var(--bg-3);padding:1px 5px;border-radius:4px">${esc(pm)}</span>`).join('')}</div>` : ''}
              <div class="ext-card-acts">
                ${e.enabled
                  ? `<button class="btn ghost sm" data-toggle="${esc(e.id)}" data-on="0">Disable</button>`
                  : `<button class="btn primary sm" data-toggle="${esc(e.id)}" data-on="1">Install</button>`}
                ${e.enabled && panelId ? `<button class="btn ghost sm" data-open-panel="${esc(panelId)}">Open</button>` : ''}
                ${e.enabled && e.needsApproval ? `<button class="btn primary sm" data-approve="${esc(e.id)}" title="An Admin added this code. It runs in your browser only after you allow it.">Allow to run</button>` : ''}
                ${!e.builtin ? `<button class="btn ghost sm" data-remove="${esc(e.id)}">Remove</button>` : ''}
              </div>
            </div>`;
          }).join('') || '<div class="ext-empty">No extensions match your search.</div>'}
        </div>
      </div>`;

    const qEl = host.querySelector('#ext-q');
    qEl?.addEventListener('input', (ev) => { query = ev.target.value; render(); });
    host.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.f; render(); }));
    host.querySelector('[data-ext-act=palette]')?.addEventListener('click', () => openCommandPalette?.());
    host.querySelector('[data-ext-act=new-custom]')?.addEventListener('click', () => showCustomModal());
    host.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.on === '1') { extHost.enable(b.dataset.toggle); toast?.('Extension installed & activated'); }
      else { extHost.disable(b.dataset.toggle); toast?.('Extension disabled'); }
    }));
    host.querySelectorAll('[data-open-panel]').forEach((b) => b.addEventListener('click', () => openExtPanel?.(b.dataset.openPanel)));
    host.querySelectorAll('[data-approve]').forEach((b) => b.addEventListener('click', () => {
      if (extHost.approve(b.dataset.approve)) toast?.('Extension allowed and running');
      render();
    }));
    host.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
      try {
        await extHost.uninstallCustom(b.dataset.remove);
        toast?.('Custom extension removed');
      } catch (err) {
        toast?.(err.message || 'Failed to remove extension', 'triangle-alert');
      }
    }));
  }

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

  const off = extHost.subscribe(render);
  render();
  return { dispose: off };
}
