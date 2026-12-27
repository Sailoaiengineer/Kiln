// Extension files, permissions and the checks on every message from an extension frame. Pure: see manifest.test.js.
import { isUntitled } from '../run/unsaved.js';

// What each permission lets an extension do, in plain words (shown before install and in the list).
export const PERMISSIONS = {
  'files:read': 'Read the files in this project, and see the file you have open',
  'files:write': 'Change files in this project. Each change is kept in Version History',
  'ui:panel': 'Show a panel in the Extensions side bar',
  'status:item': 'Show short text in the status bar',
  'commands': 'Add commands to the Command Palette',
  'ui:theme': 'Change the colours of this window',
};
export const SUPPORTED = Object.keys(PERMISSIONS);

// Each call an extension can make, and the permission it needs.
export const RPC_PERMISSION = {
  'files.list': 'files:read',
  'files.read': 'files:read',
  'editor.getActiveFile': 'files:read',
  'files.write': 'files:write',
  'editor.insert': 'files:write',
  'statusBar.set': 'status:item',
  'ui.render': 'ui:panel',
  'theme.apply': 'ui:theme',
};
export const FRAME_TYPES = new Set(['bootReady', 'ready', 'error', 'rpc', 'open']);
export const MAX_FRAME_MESSAGE = 3 * 1024 * 1024; // characters, JSON form
export const MAX_CODE = 256 * 1024;
export const MAX_NAME = 80;

// Untitled-N tabs are private drafts: extensions never see them, read or write them.
export const isPrivatePath = (path) => !path || isUntitled(path);

// Reads an extension file picked from this computer.
// .js: the code. A first line `// kiln-permissions: files:read, ui:panel` asks for permissions (none if absent).
// .json: { "name", "version", "description", "permissions": [...], "code": "..." }.
// Throws Error with a plain message when the file cannot be used.
export function parseExtensionFile(fileName, text) {
  const base = String(fileName || '').replace(/^.*[\\/]/, '');
  if (typeof text !== 'string' || !text.trim()) throw new Error('The file is empty');
  if (text.length > MAX_CODE) throw new Error('The file is larger than 256 KB');
  let out;
  if (/\.js$/i.test(base)) {
    const head = text.split('\n', 3).join('\n');
    const m = /^\s*\/\/\s*kiln-permissions:\s*(.*)$/mi.exec(head);
    out = {
      name: base.replace(/\.js$/i, ''),
      version: '1.0.0',
      description: '',
      permissions: m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : [],
      code: text,
    };
  } else if (/\.json$/i.test(base)) {
    let j;
    try { j = JSON.parse(text); } catch { throw new Error('The file is not valid JSON'); }
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('The JSON file must hold one object');
    if (typeof j.code !== 'string' || !j.code.trim()) throw new Error('The JSON file needs a "code" text');
    if (j.code.length > MAX_CODE) throw new Error('The code is larger than 256 KB');
    out = {
      name: typeof j.name === 'string' && j.name.trim() ? j.name.trim() : base.replace(/\.json$/i, ''),
      version: typeof j.version === 'string' && j.version.trim() ? j.version.trim() : '1.0.0',
      description: typeof j.description === 'string' ? j.description.trim().slice(0, 300) : '',
      permissions: Array.isArray(j.permissions) ? j.permissions.map(String) : [],
      code: j.code,
    };
  } else {
    throw new Error('Pick a .js or .json file');
  }
  if (out.name.length > MAX_NAME) out.name = out.name.slice(0, MAX_NAME);
  const bad = out.permissions.find((p) => !SUPPORTED.includes(p));
  if (bad) throw new Error(`This extension asks for "${bad}", which Kiln does not support`);
  out.permissions = [...new Set(out.permissions)];
  return out;
}

// The id a file-installed extension gets: custom.<name>. Server rules: 2 to 64 of a-z, 0-9, dot, dash, underscore.
export function customIdFor(name) {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'extension';
  return `custom.${slug}`;
}

// Checks one message from an extension frame before anything acts on it.
// sourceOk: the message came from that frame's own window. permissions: the ones this extension was given.
// -> { ok: true, type, ...} or { ok: false, error } with a plain reason.
export function checkFrameMessage(msg, { sourceOk, permissions = [] }) {
  if (!sourceOk) return { ok: false, error: 'Message from another window' };
  if (!msg || typeof msg !== 'object' || msg.__kilnExt !== true) return { ok: false, error: 'Not an extension message' };
  let size = 0;
  try { size = JSON.stringify(msg).length; } catch { return { ok: false, error: 'Message cannot be read' }; }
  if (size > MAX_FRAME_MESSAGE) return { ok: false, error: 'Message is too large' };
  if (!FRAME_TYPES.has(msg.type)) return { ok: false, error: `Unknown message type: ${String(msg.type)}` };
  const p = msg.payload || {};
  if (msg.type === 'rpc') {
    if (!Number.isInteger(p.reqId)) return { ok: false, error: 'Bad request id' };
    if (!Object.prototype.hasOwnProperty.call(RPC_PERMISSION, p.method)) return { ok: false, error: `Unknown call: ${String(p.method)}` };
    if (!Array.isArray(p.args ?? [])) return { ok: false, error: 'Arguments must be a list' };
    const need = RPC_PERMISSION[p.method];
    if (!permissions.includes(need)) return { ok: false, error: `Missing ${need} permission` };
  }
  if (msg.type === 'open') {
    if (!permissions.includes('files:read')) return { ok: false, error: 'Missing files:read permission' };
    if (typeof p.path !== 'string' || !p.path) return { ok: false, error: 'No file given' };
  }
  return { ok: true, type: msg.type, payload: p };
}
