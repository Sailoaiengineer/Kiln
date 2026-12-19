import { mountSandboxedExtension } from "./sandbox.js";
// Kiln Extension Host: manages built-in + server-persisted sandboxed custom extensions
// with real sidebar panels, editor commands, status-bar items, and live CSS variable themes.

const KEY_ENABLED = 'kiln.ext.enabled.v1';
// Custom (Admin-uploaded) code runs in a member's browser only after that member allows this exact code.
const KEY_APPROVED = 'kiln.ext.approved.v1';

async function codeHash(code) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return 'raw:' + code; // plain-http origin: no WebCrypto, so key on the code itself
  const d = await subtle.digest('SHA-256', new TextEncoder().encode(code));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function safeStorage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

export function createExtensionHost(getEnv) {
  const catalog = new Map();
  const active = new Map();
  const panels = new Map();
  const commands = new Map();
  const statusItems = new Map();
  const themes = new Map();
  const listeners = new Set();

  let enabledSet = loadEnabled();
  const approved = loadApproved();
  let serverCtx = null; // { projectId, api: { get, post, patch, del } }

  function loadEnabled() {
    const ls = safeStorage();
    try {
      const raw = ls?.getItem(KEY_ENABLED);
      if (raw) return new Set(JSON.parse(raw));
    } catch {}
    return new Set(['kiln.todo-tree', 'kiln.code-stats']);
  }

  function loadApproved() {
    try { return new Set(JSON.parse(safeStorage()?.getItem(KEY_APPROVED) || '[]')); } catch { return new Set(); }
  }
  const approvalKey = (ext) => `${serverCtx?.projectId ?? 'local'}|${ext.id}|${ext.codeHash}`;
  const needsApproval = (ext) => !ext.builtin && !(ext.codeHash && approved.has(approvalKey(ext)));
  function approve(id) {
    const ext = catalog.get(id);
    if (!ext || ext.builtin || !ext.codeHash) return false;
    approved.add(approvalKey(ext));
    try { safeStorage()?.setItem(KEY_APPROVED, JSON.stringify([...approved])); } catch {}
    return enabledSet.has(id) ? activate(id) : true;
  }

  function saveEnabled() {
    const ls = safeStorage();
    try { ls?.setItem(KEY_ENABLED, JSON.stringify([...enabledSet])); } catch {}
  }

  function emit() {
    for (const fn of listeners) {
      try { fn(); } catch {}
    }
  }

  function registerBuiltin(ext) {
    catalog.set(ext.id, { ...ext, builtin: true });
  }

  function buildApi(extId, disposers) {
    const env = () => getEnv?.() || {};
    return {
      registerPanel(p) {
        if (!p?.id || typeof p.render !== 'function') return;
        const id = p.id.includes(':') ? p.id : `${extId}:${p.id}`;
        panels.set(id, { extId, id, title: p.title || id, icon: p.icon || 'puzzle', render: p.render });
        disposers.push(() => panels.delete(id));
        emit();
        return id;
      },
      registerCommand(c) {
        if (!c?.id || typeof c.run !== 'function') return;
        const id = c.id.includes(':') ? c.id : `${extId}:${c.id}`;
        commands.set(id, { extId, id, label: c.label || id, run: c.run });
        disposers.push(() => commands.delete(id));
        emit();
        return id;
      },
      registerStatusItem(s) {
        if (!s?.id) return;
        const id = s.id.includes(':') ? s.id : `${extId}:${s.id}`;
        const item = { extId, id, text: s.text || '', title: s.title || '', onClick: s.onClick || null };
        statusItems.set(id, item);
        disposers.push(() => statusItems.delete(id));
        emit();
        return {
          update(next) {
            const cur = statusItems.get(id);
            if (!cur) return;
            Object.assign(cur, next);
            emit();
          },
        };
      },
      registerTheme(t) {
        if (!t?.id || !t.vars) return;
        const id = t.id.includes(':') ? t.id : `${extId}:${t.id}`;
        themes.set(id, { extId, id, name: t.name || id, vars: t.vars });
        disposers.push(() => themes.delete(id));
        emit();
      },
      applyTheme(vars) {
        if (typeof document === 'undefined' || !vars) return;
        const root = document.documentElement;
        for (const [k, v] of Object.entries(vars)) {
          if (k.startsWith('--')) {
            if (v == null) root.style.removeProperty(k);
            else root.style.setProperty(k, String(v));
          }
        }
      },
      editor: {
        getActivePath: () => env().getActivePath?.() ?? null,
        listFiles: () => env().listFiles?.() ?? [],
        getText: (path) => env().getText?.(path) ?? null,
        setText: (path, text, callerExtId) => env().setText?.(path, text, callerExtId || extId),
        openFile: (path, line) => env().openFile?.(path, line),
        createFile: (path, text) => env().createFile?.(path, text),
      },
      toast: (msg, ic) => env().toast?.(msg, ic),
      onChange: (fn) => {
        const off = env().onWorkspaceChange?.(fn);
        if (typeof off === 'function') disposers.push(off);
      },
    };
  }

  function activate(id) {
    if (active.has(id)) return true;
    const ext = catalog.get(id);
    if (!ext) return false;
    if (needsApproval(ext)) { emit(); return false; }
    const disposers = [];
    const api = buildApi(id, disposers);
    try {
      let ret;
      if (typeof ext.activate === 'function') {
        ret = ext.activate(api);
      } else if (typeof ext.code === 'string') {
        const perms = Array.isArray(ext.permissions) ? ext.permissions : ['commands', 'status:item', 'files:read'];
        ret = mountSandboxedExtension({
          extId: id,
          code: ext.code,
          permissions: perms,
          api,
          canWrite: () => Boolean(getEnv?.()?.canWrite?.()),
          onError: (msg) => getEnv?.()?.toast?.(`Extension "${ext.name}" error: ${msg}`, 'triangle-alert'),
        });
      }
      if (typeof ret === 'function') disposers.push(ret);
      else if (ret && typeof ret.dispose === 'function') disposers.push(() => ret.dispose());
      active.set(id, { disposers });
      emit();
      return true;
    } catch (err) {
      for (const d of disposers) { try { d(); } catch {} }
      getEnv?.()?.toast?.(`Extension "${ext.name}" failed: ${err.message}`, 'triangle-alert');
      return false;
    }
  }

  function deactivate(id) {
    const entry = active.get(id);
    if (!entry) return;
    active.delete(id);
    for (const d of entry.disposers.reverse()) {
      try { d(); } catch {}
    }
    emit();
  }

  function enable(id) {
    if (!catalog.has(id)) return false;
    enabledSet.add(id);
    saveEnabled();
    const ok = activate(id);
    if (serverCtx && !catalog.get(id)?.builtin) {
      serverCtx.api.patch(`/api/projects/${serverCtx.projectId}/extensions/${encodeURIComponent(id)}`, { enabled: true }).catch(() => {});
    }
    return ok;
  }

  function disable(id) {
    enabledSet.delete(id);
    saveEnabled();
    deactivate(id);
    if (serverCtx && !catalog.get(id)?.builtin) {
      serverCtx.api.patch(`/api/projects/${serverCtx.projectId}/extensions/${encodeURIComponent(id)}`, { enabled: false }).catch(() => {});
    }
  }

  function disconnectProject() {
    serverCtx = null;
    for (const [id, ext] of [...catalog.entries()]) {
      if (!ext.builtin) {
        deactivate(id);
        catalog.delete(id);
      }
    }
    emit();
  }

  async function syncFromServer(projectId, apiClient) {
    serverCtx = { projectId, api: apiClient };
    try {
      const res = await apiClient.get(`/api/projects/${projectId}/extensions`);
      if (!serverCtx || serverCtx.projectId !== projectId) return;
      const list = Array.isArray(res?.extensions) ? res.extensions : [];
      const serverCustomIds = new Set();
      for (const item of list) {
        if (item.builtin) continue;
        serverCustomIds.add(item.id);
        const bundle = await apiClient.get(`/api/projects/${projectId}/extensions/${encodeURIComponent(item.id)}/bundle`).catch(() => null);
        if (!serverCtx || serverCtx.projectId !== projectId) return;
        const manifest = {
          id: item.id,
          name: item.name,
          version: item.version || '1.0.0',
          publisher: item.author || 'Project',
          category: item.category || 'Custom',
          description: item.description || 'Custom JavaScript extension',
          icon: item.icon || 'puzzle',
          permissions: Array.isArray(item.permissions) ? item.permissions : [],
          code: bundle?.code || '',
          codeHash: await codeHash(bundle?.code || ''),
          builtin: false,
        };
        if (!serverCtx || serverCtx.projectId !== projectId) return;
        const wasActive = active.has(item.id);
        if (wasActive) deactivate(item.id);
        catalog.set(item.id, manifest);
        if (item.enabled) {
          enabledSet.add(item.id);
          activate(item.id);
        } else {
          enabledSet.delete(item.id);
        }
      }
      for (const [id, ext] of [...catalog.entries()]) {
        if (!ext.builtin && !serverCustomIds.has(id)) {
          deactivate(id);
          catalog.delete(id);
          enabledSet.delete(id);
        }
      }
      emit();
    } catch {}
  }

  async function installCustom({ id, name, description = '', icon = 'puzzle', permissions = ['commands', 'status:item', 'files:read'], code }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Extension name is required');
    if (!String(code || '').trim()) throw new Error('Extension code is required');
    const extId = id || ('custom.' + cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now().toString(36).slice(-4));
    const perms = Array.isArray(permissions) ? permissions : ['commands', 'status:item', 'files:read'];

    // When connected to a Kiln project server, persist server-side (enforces Admin+ gating & manifest validation)
    if (serverCtx) {
      await serverCtx.api.post(`/api/projects/${serverCtx.projectId}/extensions/install`, {
        id: extId,
        name: cleanName,
        version: '1.0.0',
        description: String(description || 'Custom JavaScript extension').trim(),
        icon,
        category: 'Custom',
        permissions: perms,
        code: String(code),
      });
    }

    const manifest = {
      id: extId,
      name: cleanName,
      version: '1.0.0',
      publisher: serverCtx ? 'Project' : 'Local',
      category: 'Custom',
      description: String(description || 'Custom JavaScript extension').trim(),
      icon,
      permissions: perms,
      code: String(code),
      codeHash: await codeHash(String(code)),
      builtin: false,
    };
    catalog.set(extId, manifest);
    approve(extId); // the author has read their own code
    enabledSet.add(extId);
    saveEnabled();
    activate(extId);
    return manifest;
  }

  async function uninstallCustom(id) {
    const ext = catalog.get(id);
    if (!ext || ext.builtin) return false;
    if (serverCtx) {
      await serverCtx.api.del(`/api/projects/${serverCtx.projectId}/extensions/${encodeURIComponent(id)}`);
    }
    disable(id);
    catalog.delete(id);
    emit();
    return true;
  }

  function boot() {
    for (const id of [...enabledSet]) {
      if (catalog.has(id)) activate(id);
    }
    emit();
  }

  function runCommand(id) {
    const c = commands.get(id);
    if (!c) return false;
    try { c.run(); return true; } catch (err) {
      getEnv?.()?.toast?.(`Command failed: ${err.message}`, 'triangle-alert');
      return false;
    }
  }

  return {
    registerBuiltin,
    boot,
    syncFromServer,
    disconnectProject,
    enable,
    disable,
    installCustom,
    uninstallCustom,
    runCommand,
    isEnabled: (id) => enabledSet.has(id),
    listCatalog: () => [...catalog.values()].map((e) => ({ ...e, enabled: enabledSet.has(e.id), active: active.has(e.id), needsApproval: needsApproval(e) })),
    approve,
    listPanels: () => [...panels.values()],
    getPanel: (id) => panels.get(id) || null,
    listCommands: () => [...commands.values()],
    listStatusItems: () => [...statusItems.values()],
    listThemes: () => [...themes.values()],
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
