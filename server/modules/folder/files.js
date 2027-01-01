// Disk side of a folder link: which files load, safe paths, atomic writes, deletes. No Yjs and no database here.
import { createHash, randomBytes } from 'node:crypto';
import { watch } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { legal } from '../../lib/project-files.js';

export const MAX_FILE = 1_000_000; // bytes; bigger files are never loaded (same limit as GitHub import and Run)
export const MAX_FILES = 2000; // same as the project document limit in sync
export const MAX_BINARY = 50 * 1024 * 1024; // a binary file a run keeps or reads from the folder
export const IGNORED_DIRS = new Set(['.git', 'node_modules']);
const TEMP_RE = /\.kiln-tmp$/;
const UNTITLED = /(^|\/)Untitled-\d+$/; // the same rule as src/run/unsaved.js: unnamed tabs are never files on disk
export const isUntitled = (path) => UNTITLED.test(path ?? '');

export const sha = (text) => createHash('sha256').update(text).digest('hex');
export const shaBytes = (buf) => createHash('sha256').update(buf).digest('hex');
// Limits on what a run keeps from its work folder, and what a run may read from a linked folder.
export const RUN_FILE_LIMIT = 100;
export const RUN_TOTAL_LIMIT = 100 * 1024 * 1024;
// Kiln holds text with LF line ends. writeText puts back the CRLF of the file it replaces.
export const canon = (text) => text.replace(/\r\n/g, '\n');

// True for paths Kiln never loads, deletes or treats as project files: inside .git or node_modules, or a temp file of ours.
export function ignoredPath(rel) {
  return rel.split('/').some((p) => IGNORED_DIRS.has(p)) || TEMP_RE.test(rel);
}

const lstatOrNull = (p) => lstat(p).catch((e) => { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; });

// Where a project path lives under root. { skip } when a folder or the file on the way is a link (or a file where a folder
// should be), so nothing outside root is ever reached. Otherwise { abs, st } with st null when nothing is there yet.
// Names Windows cannot store or stores as something else: "a:b" is a hidden stream of a, "a." is a, CON and NUL are devices
// (reading one would wait forever). The same rule as the extension mirror's storable().
export const windowsName = (rel) => rel.split('/').every((p) => !/[<>:"|?*\x00-\x1f]|[. ]$/.test(p) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p));

export async function locate(root, rel, win = process.platform === 'win32') {
  if (!legal(rel)) throw new Error(`Not a valid file name: ${rel}`);
  if (win && !windowsName(rel)) throw new Error(`Windows cannot store a file named ${rel}. Rename it in Kiln to save it.`);
  const parts = rel.split('/');
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    const st = await lstatOrNull(dir);
    if (!st) break; // below a missing folder nothing exists yet
    if (st.isSymbolicLink()) return { skip: 'symlink' };
    if (!st.isDirectory()) return { skip: 'not-file' };
  }
  const abs = join(root, ...parts);
  if (!abs.startsWith(root.endsWith(sep) ? root : root + sep)) throw new Error(`Not a valid file name: ${rel}`); // a drive root (C:\ or /) already ends in sep
  const st = await lstatOrNull(abs);
  if (st?.isSymbolicLink()) return { skip: 'symlink' };
  return { abs, st };
}

// Picture types Kiln shows in a viewer tab. SVG is not one: people edit it as text.
const PICTURE_TYPES = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp']]);
export const pictureType = (rel) => PICTURE_TYPES.get(/\.([^./]+)$/.exec(rel)?.[1].toLowerCase()) ?? null;

// A big file is sniffed from its first 8 KB (a NUL byte means binary), so it is never read whole just to be listed.
async function headIsBinary(abs) {
  const fh = await open(abs, 'r');
  try {
    const head = Buffer.alloc(8192);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    return head.subarray(0, bytesRead).includes(0);
  } finally { await fh.close(); }
}

// What is on disk at a project path: null when nothing is there, { skip } when Kiln must not load it
// (linked, not a plain file, over 1 MB), { other, size, mtime } for a picture or any other non-text file (listed,
// never loaded as text), else { text, crlf, mode } with text in Kiln's LF form.
export async function readDisk(root, rel) {
  const loc = await locate(root, rel);
  if (loc.skip) return { skip: loc.skip };
  if (!loc.st) return null;
  if (!loc.st.isFile()) return { skip: 'not-file' };
  const other = { other: pictureType(rel) ? 'picture' : 'file', size: loc.st.size, mtime: Math.floor(loc.st.mtimeMs) };
  if (other.other === 'picture') return other;
  if (loc.st.size > MAX_FILE) return (await headIsBinary(loc.abs)) ? other : { skip: 'too-large' };
  const buf = await readFile(loc.abs);
  if (buf.length > MAX_FILE) return { skip: 'too-large' };
  if (buf.includes(0)) return other;
  let raw;
  try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { return other; }
  return { text: canon(raw), crlf: raw.includes('\r\n'), mode: loc.st.mode & 0o7777 };
}

// Relative paths of the files that may load: regular files outside .git and node_modules, at most MAX_FILES.
// The walk stops at the first file past the cap (more: true). Links are never followed. A failure to read a folder
// throws, so the caller never mistakes it for "all files gone".
export async function scanFolder(root) {
  const paths = [];
  let more = false;
  const walk = async (rel) => {
    for (const ent of await readdir(rel ? join(root, rel) : root, { withFileTypes: true })) {
      if (more) return;
      const p = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) { if (!IGNORED_DIRS.has(ent.name)) await walk(p); }
      else if (ent.isFile() && !ignoredPath(p) && !isUntitled(p)) {
        if (paths.length < MAX_FILES) paths.push(p);
        else { more = true; return; }
      }
    }
  };
  await walk('');
  return { paths, more };
}

// 'missing' when the folder is not there (an unplugged drive), 'empty' when it holds nothing at its top level, else 'ok'.
export async function rootState(root) {
  const st = await lstatOrNull(root);
  if (!st?.isDirectory()) return 'missing';
  return (await readdir(root)).length ? 'ok' : 'empty';
}

// Writes text as the file at rel: a temp file beside it, then a rename, so a crash never leaves half a file.
// `disk` is what readDisk returned for the file being replaced (null for a new file): its mode and CRLF are kept.
// shortcut: no re-read right before the rename, so another program saving the same file in that instant can lose.
export async function writeText(root, rel, text, disk) {
  if (Buffer.byteLength(text) > MAX_FILE) throw new Error('The file is over 1 MB, so it was not saved.');
  await writeAtomic(root, rel, disk?.crlf ? text.replace(/\n/g, '\r\n') : text, disk?.mode ?? null);
}

// Bytes of a binary file (a run's picture, a small database). Atomic, mode kept when `mode` is given.
export async function writeBytes(root, rel, bytes, mode = null) {
  if (bytes.length > MAX_BINARY) throw new Error('The file is over 50 MB, so it was not saved.');
  await writeAtomic(root, rel, bytes, mode);
}

// Temp file beside the target, then a rename. The root must exist: it is never made again here.
async function writeAtomic(root, rel, body, mode) {
  if (!(await lstatOrNull(root))?.isDirectory()) throw new Error('The folder is missing, so it was not saved. Kiln keeps the text.');
  const loc = await locate(root, rel);
  if (loc.skip) throw new Error(loc.skip === 'symlink' ? 'A folder or file on the way is a link, so it was not saved.' : 'The path is not a plain file, so it was not saved.');
  const dir = dirname(loc.abs);
  await mkdir(dir, { recursive: true }); // the root is known to exist, so only folders inside it are made
  const tmp = join(dir, `.${basename(loc.abs)}.${randomBytes(4).toString('hex')}.kiln-tmp`);
  try {
    await writeFile(tmp, body, { flag: 'wx', mode: 0o666 });
    if (mode != null) await chmod(tmp, mode);
    await rename(tmp, loc.abs);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

// What is on disk at rel as bytes: null when nothing is there, { skip } for a link, a non-file or a file over 50 MB (never read into
// memory), else { buf, mode }.
export async function readRaw(root, rel) {
  const loc = await locate(root, rel);
  if (loc.skip) return { skip: loc.skip };
  if (!loc.st) return null;
  if (!loc.st.isFile()) return { skip: 'not-file' };
  if (loc.st.size > MAX_BINARY) return { skip: 'too-large' };
  return { buf: await readFile(loc.abs), mode: loc.st.mode & 0o7777 };
}

// Text of bytes in Kiln's LF form, or null when they are binary (a NUL byte or not UTF-8).
export function textOf(buf) {
  if (buf.includes(0)) return null;
  try { return canon(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf)); } catch { return null; }
}

// Regular files under root as relative paths, links never followed, top-level dot names, .git and node_modules left out.
// more: the walk stopped at `limit` entries.
export async function walkFiles(root, limit = 5000) {
  const paths = [];
  let more = false;
  const walk = async (rel) => {
    for (const ent of await readdir(rel ? join(root, rel) : root, { withFileTypes: true })) {
      const p = rel ? `${rel}/${ent.name}` : ent.name;
      if (!rel && ent.name.startsWith('.')) continue;
      if (ent.isDirectory()) { if (!IGNORED_DIRS.has(ent.name)) await walk(p); continue; }
      if (!ent.isFile() || ignoredPath(p)) continue;
      if (paths.length >= limit) { more = true; return; }
      paths.push(p);
      if (more) return;
    }
  };
  await walk('');
  return { paths, more };
}

// True when the folder lists abs's file under exactly that name. Windows and macOS find "A.txt" for "a.txt", and Windows
// finds "a.txt" for "a.txt." or "a.txt ", so a name that only matched that way must never be deleted as if it were Kiln's.
export async function storedAs(abs) {
  const name = basename(abs).normalize('NFC'); // macOS may list a name in its decomposed form
  return (await readdir(dirname(abs)).catch(() => [])).some((n) => n.normalize('NFC') === name);
}

// Deletes a plain file that Kiln had agreed with. Never inside .git or node_modules, never a link, never a file stored
// under another spelling of the name.
export async function removeText(root, rel) {
  if (ignoredPath(rel)) return false;
  const loc = await locate(root, rel);
  if (loc.skip || !loc.st?.isFile() || !(await storedAs(loc.abs))) return false;
  await rm(loc.abs);
  return true;
}

// A free name beside rel for Kiln's version of a conflicting file: "name (Kiln copy).ext", then "name (Kiln copy 2).ext".
export async function copyNameFor(root, rel, label = 'Kiln copy') {
  const slash = rel.lastIndexOf('/');
  const dir = rel.slice(0, slash + 1);
  const name = rel.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; i <= 100; i++) {
    const candidate = `${dir}${stem} (${label}${i > 1 ? ` ${i}` : ''})${ext}`;
    const loc = await locate(root, candidate);
    if (!loc.skip && !loc.st) return candidate;
  }
  throw new Error('Could not find a free name for the Kiln copy.');
}

const MAX_WATCHED_DIRS = 2000;
// Calls onChange(rel) when something under root changes (rel null: look at everything). Returns { close }.
// On Linux, Node's recursive watch stops reporting a file once another program replaces it with a rename (as editors and
// coding agents do), so there every folder gets a watcher of its own, and new folders get one as they appear.
export function watchTree(root, onChange, onError = () => {}, linux = process.platform === 'linux') {
  if (!linux) {
    const w = watch(root, { recursive: true }, (_e, name) => onChange(name ? String(name).split(sep).join('/') : null));
    w.on('error', onError);
    return { close: () => w.close() };
  }
  const watchers = new Map(); // folder (relative, '' is root) -> its watcher
  let closed = false;
  const drop = (rel) => { for (const [d, w] of watchers) if (d === rel || d.startsWith(`${rel}/`)) { w.close(); watchers.delete(d); } };
  const add = (rel) => {
    if (closed || watchers.has(rel)) return;
    if (watchers.size >= MAX_WATCHED_DIRS) return onError(new Error(`Kiln watches up to ${MAX_WATCHED_DIRS} folders; changes in the others show after a reload.`));
    let w;
    try {
      w = watch(rel ? join(root, rel) : root, (_e, name) => {
        if (!name) return onChange(null);
        const p = rel ? `${rel}/${name}` : String(name);
        if (IGNORED_DIRS.has(String(name))) return;
        if (watchers.has(p)) { lstatOrNull(join(root, p)).then((st) => { if (!st?.isDirectory()) drop(p); }, () => {}); onChange(p); return; }
        // A new folder: watch it, and look at everything once so the files already inside it load.
        lstatOrNull(join(root, p)).then((st) => { if (st?.isDirectory() && !st.isSymbolicLink()) { add(p); onChange(null); } }, () => {});
        onChange(p);
      });
    } catch (e) { if (!rel) onError(e); return; }
    w.on('error', (e) => { w.close(); watchers.delete(rel); if (!rel) onError(e); });
    watchers.set(rel, w);
    readdir(rel ? join(root, rel) : root, { withFileTypes: true }).then((ents) => {
      for (const ent of ents) if (ent.isDirectory() && !IGNORED_DIRS.has(ent.name)) add(rel ? `${rel}/${ent.name}` : ent.name);
    }, () => {});
  };
  add('');
  return { close() { closed = true; for (const w of watchers.values()) w.close(); watchers.clear(); } };
}
