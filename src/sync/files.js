// Project file operations on the `project:<id>` Yjs document. Pure Yjs: no DOM, no network.
// Layout: doc.getMap('files') maps a relative path (e.g. 'src/main.py') to a Y.Text with its content.
import * as Y from 'yjs';

const MAX_PATH = 256;

import { projectFiles } from '../../server/lib/project-files.js';
export const filesMap = projectFiles;

// Same rules as the server (server/modules/sync). Throws on absolute paths, '..', empty or '.' segments, backslashes, NUL, > 256 chars.
export function checkPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_PATH || /[\\\0]/.test(path)) throw new Error('Invalid path');
  if (path.split('/').some((s) => s === '' || s === '.' || s === '..')) throw new Error(`Invalid path: ${path}`);
  return path;
}

// True when `path` would clash with an existing file or folder (ignoring `except`, a path being moved away).
function clashes(m, path, except) {
  for (const k of m.keys()) {
    if (k === except) continue;
    if (k === path || k.startsWith(path + '/') || path.startsWith(k + '/')) return true;
  }
  return false;
}

// Tree in the same shape as src/data.js `tree`: folders first, each group sorted by name. hide(path) leaves a file out.
// extra: paths that are not in the document (pictures and other files of a linked folder); they get other: true.
export function listTree(doc, hide = () => false, extra = []) {
  const root = { type: 'dir', name: '', path: '', children: [] };
  const dirs = new Map([['', root]]);
  const dirAt = (dir) => {
    if (dirs.has(dir)) return dirs.get(dir);
    const i = dir.lastIndexOf('/');
    const node = { type: 'dir', name: dir.slice(i + 1), path: dir, children: [] };
    dirAt(i < 0 ? '' : dir.slice(0, i)).children.push(node);
    dirs.set(dir, node);
    return node;
  };
  const m = filesMap(doc);
  for (const path of [...m.keys(), ...extra.filter((p) => !m.has(p))]) {
    if (hide(path)) continue;
    const i = path.lastIndexOf('/');
    const node = { type: 'file', name: path.slice(i + 1), path };
    if (!m.has(path)) node.other = true;
    dirAt(i < 0 ? '' : path.slice(0, i)).children.push(node);
  }
  const sort = (node) => {
    node.children.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    for (const c of node.children) if (c.type === 'dir') sort(c);
  };
  sort(root);
  return root.children;
}

// Content as a string, or null when the file does not exist.
export const readFile = (doc, path) => filesMap(doc).get(path)?.toString() ?? null;

export function createFile(doc, path, content = '') {
  checkPath(path);
  const m = filesMap(doc);
  if (clashes(m, path)) throw new Error(`File exists: ${path}`);
  m.set(path, new Y.Text(content));
}

// Rename the existing shared text in place so concurrent edits retain their target.
export function renameFile(doc, from, to) {
  checkPath(from); checkPath(to);
  if (from === to) return;
  const m = filesMap(doc);
  const old = m.get(from);
  if (!old) throw new Error(`No such file: ${from}`);
  if (clashes(m, to, from)) throw new Error(`File exists: ${to}`);
  doc.transact(() => {
    old.setAttribute('kilnPath', to);
  });
}

// Deletes a file, or every file under a folder path. Returns how many files were removed.
export function deleteFile(doc, path) {
  checkPath(path);
  const m = filesMap(doc);
  const gone = [...m.keys()].filter((k) => k === path || k.startsWith(path + '/'));
  if (gone.length) doc.transact(() => gone.forEach((k) => m.delete(k)));
  return gone.length;
}

// fn() runs when files are added, removed or replaced. Text edits inside a file do not fire it.
export function observeFiles(doc, fn) {
  const m = doc.getMap('files');
  let previous = filesMap(doc);
  const handler = events => {
    if (!events.some(e => e.target === m || e.keysChanged?.has('kilnPath'))) return;
    const current = filesMap(doc);
    const byText = new Map([...current].map(([path, text]) => [text, path]));
    const moves = new Map();
    for (const [path, text] of previous) if (byText.has(text) && byText.get(text) !== path) moves.set(path, byText.get(text));
    previous = current;
    fn(moves);
  };
  m.observeDeep(handler);
  return () => m.unobserveDeep(handler);
}
