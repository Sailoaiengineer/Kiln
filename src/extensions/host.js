// Extension host: which extensions a project has, which run, and every call they make. The page (panel.js) only draws it.
// Built-in extensions come from the server catalog and their state is kept on the server per project.
// Custom extensions (installed from a file) run only after the person allows their exact code in this browser.
import { checkFrameMessage, isPrivatePath, PERMISSIONS } from './manifest.js';
import { mountFrame } from './sandbox.js';

const APPROVED_KEY = 'kiln.ext.approved.v2';
const THEME_KEY = 'kiln.ext.theme.v1'; // the last theme applied: { id, vars }, put back when its extension starts
// Colour tokens of the app that an extension theme may change (style.css). Nothing else can be set.
export const THEME_VARS = ['--bg-app', '--bg-panel', '--bg-elev', '--bg-sel', '--bg-input', '--bg-widget', '--border', '--border-strong',
  '--text', '--text-2', '--text-3', '--accent', '--accent-h', '--accent-soft', '--focus', '--link', '--list-active', '--list-hover',
  '--statusbar-bg', '--statusbar-fg'];
const COLOUR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]{1,40}\)|hsla?\([\d\s.,%deg]{1,40}\))$/i;

// SHA-256 of the code when the browser has WebCrypto (localhost and https); otherwise the code itself, which is exact.
export async function codeHash(code) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return 'raw:' + code;
  const d = await subtle.digest('SHA-256', new TextEncoder().encode(code));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function loadApproved() {
  try { return new Set(JSON.parse(globalThis.localStorage?.getItem(APPROVED_KEY) || '[]')); } catch { return new Set(); }
}
function saveApproved(set) {
  try { globalThis.localStorage?.setItem(APPROVED_KEY, JSON.stringify([...set])); } catch { /* storage blocked: asks again next time */ }
}

// api: { get, post, patch, del } (src/api.js). env: what extensions may touch, supplied by main.js.
// frameHost(): the element the extension frames live in (null until the Extensions view is drawn). onChange(): the list or status changed.
// mount: makes the frame for one extension (tests pass a stand-in; the page uses sandbox.js).
export function createExtensionHost({ api, env, frameHost = () => null, onChange = () => {}, mount = mountFrame }) {
  let pid = null; // project the state below belongs to
  let items = new Map(); // id -> { id, name, version, author, description, icon, permissions, contributes, builtin, installed, enabled, code, hash, error }
  const frames = new Map(); // id -> { handle, hash, ready, applied }
  const statuses = new Map(); // id -> status bar text
  const approved = loadApproved();
  let loadSeq = 0;
  let notifyTimer = 0;

  const changed = () => onChange();
  const key = (it) => `${pid}|${it.id}|${it.hash}`;
  const needsApproval = (it) => !it.builtin && !approved.has(key(it));
  const base = (id) => `/api/projects/${pid}/extensions/${encodeURIComponent(id)}`;

  // Loads the project's extensions from the server and starts the ones that are on and allowed.
  async function load(projectId) {
    if (projectId !== pid) teardown();
    const seq = ++loadSeq;
    pid = projectId;
    if (!projectId) return;
    const res = await api.get(`/api/projects/${projectId}/extensions`).catch((e) => { env.toast?.(`Extensions unavailable: ${e.message}`, 'triangle-alert'); return null; });
    if (seq !== loadSeq || !res) return;
    const next = new Map();
    for (const e of res.extensions || []) {
      if (e.native) continue; // Kiln AI and other native parts are not offered here
      const bundle = await api.get(`/api/projects/${projectId}/extensions/${encodeURIComponent(e.id)}/bundle`).catch(() => null);
      if (seq !== loadSeq) return;
      const code = typeof bundle?.code === 'string' ? bundle.code : '';
      next.set(e.id, {
        id: e.id, name: e.name, version: e.version, author: e.author || '', description: e.description || '', icon: e.icon || 'puzzle',
        permissions: e.permissions || [], contributes: e.contributes || {}, builtin: !!e.builtin,
        installed: !!e.installed, enabled: !!e.enabled, code, hash: await codeHash(code), error: null,
      });
    }
    if (seq !== loadSeq) return;
    items = next;
    for (const id of [...frames.keys()]) {
      const it = items.get(id);
      if (!it || !it.enabled || frames.get(id).hash !== it.hash) deactivate(id);
    }
    for (const it of items.values()) if (it.enabled) activate(it.id);
    changed();
  }

  function activate(id) {
    const it = items.get(id);
    if (!it || !it.enabled) return;
    if (frames.get(id)?.hash === it.hash) return;
    if (needsApproval(it)) return; // shown as "Allow to run" until the person allows this code
    const parent = frameHost();
    if (!parent) return; // the view is not drawn yet: reactivate() starts it then
    deactivate(id);
    const handle = mount({ extId: id, parent, onMessage: (data, meta) => onFrame(id, data, meta) });
    frames.set(id, { handle, hash: it.hash, booted: false, ready: false, applied: null });
    try { // what is stored goes through the same checks as a fresh theme
      const saved = JSON.parse(globalThis.localStorage?.getItem(THEME_KEY) || 'null');
      if (saved?.id === id && it.permissions.includes('ui:theme')) applyTheme(id, saved.vars);
    } catch { /* unreadable or no longer valid: the normal colours stay */ }
  }

  function deactivate(id) {
    const fr = frames.get(id);
    if (!fr) return;
    frames.delete(id);
    fr.handle.dispose();
    statuses.delete(id);
    if (fr.applied) clearTheme(fr.applied);
  }

  // Every message from a frame goes through checkFrameMessage first.
  function onFrame(id, data, { sourceOk }) {
    const fr = frames.get(id);
    if (!fr) return;
    const it = items.get(id);
    const r = checkFrameMessage(data, { sourceOk, permissions: it?.permissions || [] });
    if (!r.ok) {
      if (!sourceOk) return; // another window: ignore, do not answer
      if (data?.type === 'rpc' && Number.isInteger(data.payload?.reqId)) fr.handle.post({ type: 'rpcResult', reqId: data.payload.reqId, error: r.error });
      else if (data?.type === 'error') report(id, 'Extension error');
      else report(id, r.error);
      return;
    }
    if (r.type === 'bootReady') {
      if (!fr.booted) { fr.booted = true; fr.handle.post({ type: 'boot', code: it.code }); }
    } else if (r.type === 'ready') {
      fr.ready = true; changed();
    } else if (r.type === 'error') {
      report(id, String(r.payload.message || 'Error').slice(0, 300));
    } else if (r.type === 'open') {
      if (isPrivatePath(r.payload.path)) return report(id, 'Unnamed files are private drafts and cannot be opened by an extension');
      env.openFile?.(r.payload.path, r.payload.line);
    } else if (r.type === 'rpc') {
      const reqId = data.payload.reqId;
      const owner = pid; // the project this call started in: a switch in the middle refuses it
      Promise.resolve()
        .then(() => handleRpc(id, data.payload.method, data.payload.args || [], owner))
        .then((result) => frames.get(id) === fr && fr.handle.post({ type: 'rpcResult', reqId, result: result ?? null }),
          (err) => frames.get(id) === fr && fr.handle.post({ type: 'rpcResult', reqId, error: String(err?.message || err) }));
    }
  }

  function report(id, message) {
    const it = items.get(id);
    if (it) it.error = message;
    env.toast?.(`Extension "${it?.name ?? id}": ${message}`, 'triangle-alert');
    changed();
  }

  async function handleRpc(id, method, args, owner) {
    const it = items.get(id);
    if (!it || owner !== pid) throw new Error('Extension is not running in this project');
    const path = String(args[0] ?? '');
    switch (method) {
      case 'files.list': return env.listFiles().filter((p) => !isPrivatePath(p));
      case 'files.read': return isPrivatePath(path) ? null : env.readFile(path);
      case 'editor.getActiveFile': {
        const active = env.activePath();
        if (isPrivatePath(active)) return null;
        return { path: active, content: env.readFile(active) ?? '' };
      }
      case 'files.write': return writeFile(it, path, String(args[1] ?? ''), owner);
      case 'editor.insert': {
        const active = env.activePath();
        if (isPrivatePath(active)) throw new Error('Open a saved file first');
        const cur = env.readFile(active) ?? '';
        return writeFile(it, active, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + String(args[0] ?? ''), owner);
      }
      case 'statusBar.set': statuses.set(id, String(args[0] ?? '').slice(0, 120)); changed(); return true;
      case 'ui.render': frames.get(id)?.handle.post({ type: 'ui', html: String(args[0] ?? '').slice(0, 2_000_000) }); return true;
      case 'theme.apply': return applyTheme(id, args[0]);
      default: throw new Error('Unknown call');
    }
  }

  // Writes go through the server route, which checks the role, that the extension is on, and files:write.
  async function writeFile(it, path, content, owner) {
    if (!path || isPrivatePath(path)) throw new Error('Unnamed files are private drafts and cannot be changed by extensions');
    if (owner !== pid) throw new Error('Extension is not running in this project');
    await api.post(`/api/projects/${owner}/extensions/${encodeURIComponent(it.id)}/write`, { path, content });
    env.afterWrite?.(path);
    notify('files:changed');
    return true;
  }

  function applyTheme(id, vars) {
    if (!vars || typeof vars !== 'object' || Array.isArray(vars)) throw new Error('A theme is a list of colours');
    const clean = {};
    for (const [k, v] of Object.entries(vars)) {
      if (!THEME_VARS.includes(k)) throw new Error(`${k} cannot be changed by a theme`);
      if (typeof v !== 'string' || !COLOUR.test(v)) throw new Error(`Bad colour for ${k}`);
      clean[k] = v;
    }
    const fr = frames.get(id);
    if (fr?.applied) clearTheme(fr.applied);
    for (const [k, v] of Object.entries(clean)) document.documentElement.style.setProperty(k, v);
    if (fr) fr.applied = clean;
    try { globalThis.localStorage?.setItem(THEME_KEY, JSON.stringify({ id, vars: clean })); } catch { /* storage blocked: the theme lasts until a reload */ }
    return true;
  }
  function clearTheme(vars) {
    for (const k of Object.keys(vars)) document.documentElement.style.removeProperty(k);
  }

  // Turns a built-in on (installing it first) or off, or turns a custom one on or off. Admin for custom ones.
  async function setEnabled(id, on) {
    const it = items.get(id);
    if (!it) throw new Error('Extension not found');
    if (it.builtin && !it.installed) {
      if (!on) return;
      await api.post(`/api/projects/${pid}/extensions/install`, { id });
    } else {
      await api.patch(base(id), { enabled: !!on });
    }
    it.enabled = !!on;
    if (it.builtin) it.installed = true;
    if (on) activate(id); else deactivate(id);
    changed();
  }

  // Removes a built-in (back to Available) or a custom extension from the project.
  async function remove(id) {
    const it = items.get(id);
    if (!it) throw new Error('Extension not found');
    await api.del(base(id));
    deactivate(id);
    if (it.builtin) { it.installed = false; it.enabled = false; } else items.delete(id);
    changed();
  }

  // The person allowed this exact code in this browser.
  function allow(id) {
    const it = items.get(id);
    if (!it) return;
    approved.add(key(it));
    saveApproved(approved);
    it.error = null;
    activate(id);
    changed();
  }

  // Installs a custom extension from a file that the person has just read and allowed (see panel.js).
  async function installFromFile(parsed, id) {
    if (!env.isAdmin()) throw new Error('Only an Owner or Admin can install an extension from a file');
    const extId = id;
    await api.post(`/api/projects/${pid}/extensions/install`, {
      id: extId, name: parsed.name, version: parsed.version, description: parsed.description,
      permissions: parsed.permissions, code: parsed.code, author: env.userName?.() || '',
    });
    approved.add(`${pid}|${extId}|${await codeHash(parsed.code)}`);
    saveApproved(approved);
    await load(pid);
    return extId;
  }

  function notify(name, arg) {
    if (name === 'editor:changed') { // typing sends many of these: one at most every 250 ms
      clearTimeout(notifyTimer);
      notifyTimer = setTimeout(() => send(name, arg), 250);
      return;
    }
    send(name, arg);
  }
  function send(name, arg) {
    for (const fr of frames.values()) if (fr.ready) fr.handle.post({ type: 'event', name, arg });
  }

  function runCommand(fullId) {
    const i = fullId.indexOf(':');
    const fr = frames.get(fullId.slice(0, i));
    if (!fr?.ready) return false;
    fr.handle.post({ type: 'invoke', cmd: fullId.slice(i + 1), arg: null });
    return true;
  }

  // Shows the frame of one extension in the panel, or hides them all with null.
  function showFrame(id) {
    for (const [k, fr] of frames) fr.handle.frame.hidden = k !== id;
  }

  // Starts every enabled extension that is allowed (after the view is drawn, or the project is opened).
  function reactivate() {
    for (const it of items.values()) if (it.enabled) activate(it.id);
    changed();
  }

  function teardown() {
    loadSeq++; // a load still in flight must not bring the list back (VS Code's editor tears Kiln's extensions down while one runs)
    for (const id of [...frames.keys()]) deactivate(id);
    items = new Map();
    clearTimeout(notifyTimer);
  }

  return {
    load,
    teardown,
    reactivate,
    setEnabled,
    remove,
    allow,
    installFromFile,
    notify,
    runCommand,
    showFrame,
    list: () => [...items.values()].map((it) => ({
      ...it,
      needsApproval: needsApproval(it),
      active: frames.has(it.id),
      ready: !!frames.get(it.id)?.ready,
      status: statuses.get(it.id) || '',
      hasPanel: it.permissions.includes('ui:panel'),
    })),
    statusItems: () => [...statuses].map(([id, text]) => ({ id, text, name: items.get(id)?.name ?? id })),
    commands: () => [...frames.keys()].flatMap((id) => {
      const it = items.get(id);
      return (it?.contributes?.commands || []).map((c) => ({ id: `${id}:${c.id}`, label: `${it.name}: ${c.title}` }));
    }),
    permissionText: (p) => PERMISSIONS[p] || p,
  };
}
