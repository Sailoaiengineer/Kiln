// Keeps one project's Y.Doc files and a real folder on disk the same, so extensions (language servers, Claude Code, Codex) can work on them.
// Three-way: the hash of the last synced text decides which side changed. If both changed, the doc wins and the disk text goes to Version History.
import { createHash } from 'node:crypto';
import { existsSync, watch } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const MAX_FILE = 2 * 1024 * 1024; // same as one Yjs message
const MAX_FILES = 2000; // same as the sync module
const DEBOUNCE_MS = 150;
const SKIP_DIRS = new Set(['node_modules', '__pycache__', 'venv', 'target']);
// The project holds plain text with \n. A disk file keeps its own Windows line endings and byte order mark when Kiln writes it.
const norm = (s) => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const like = (text, disk) => (disk?.startsWith('\uFEFF') ? '\uFEFF' : '') + (disk?.includes('\r\n') ? norm(text).replace(/\n/g, '\r\n') : text);
const hash = (s) => createHash('sha1').update(norm(s)).digest('hex');

// Disk files that never enter the shared project on their own: dependencies, tool state and secrets. Teammates would receive them.
export const privatePath = (path) => {
  const parts = path.split('/');
  return parts.slice(0, -1).some((p) => SKIP_DIRS.has(p) || (p.startsWith('.') && p !== '.github' && p !== '.vscode')) || /^\.(env(\..*)?|npmrc|pypirc|netrc|git-credentials)$|^id_(rsa|ed25519|ecdsa)$|\.(pem|pfx|p12)$/i.test(parts.at(-1));
};
// Names Windows cannot store, or would store as something else (a:b is a hidden stream of a).
export const storable = (path) => path.split('/').every((p) => !/[<>:"|?*\\\x00-\x1f]|[. ]$/.test(p) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p));

async function readText(file) {
  if ((await stat(file)).size > MAX_FILE) return null;
  const buf = await readFile(file);
  try { return buf.includes(0) ? null : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { return null; }
}

// path -> text, or null for a file that is there but must be left alone (binary, too big, locked).
async function readDisk(root) {
  const out = new Map();
  const walk = async (dir) => {
    for (const e of await readdir(join(root, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!privatePath(path + '/x')) await walk(path); }
      else if (e.isFile()) out.set(path, await readText(join(root, path)).catch(() => null));
    }
  };
  await walk('');
  return out;
}

export async function createMirror({ root, stateFile, projectId, sync, saveVersion = () => {}, log = () => {} }) {
  let base = new Map(Object.entries(await readFile(stateFile, 'utf8').then(JSON.parse).catch(() => ({}))));
  let timer = null, closed = false, watcher = null;
  let chain = Promise.resolve();
  const missing = new Set(); // a save can delete and recreate a file, so a delete on disk counts only when two passes see it
  const docText = async (path) => (await sync.getProjectFiles(projectId)).get(path);

  async function writeDisk(path, text, expected) {
    const file = join(root, path);
    const now = await readText(file).catch((e) => (e.code === 'ENOENT' ? undefined : null));
    if (now !== expected) return false; // changed since it was read: the next pass decides again
    if (text === undefined) await rm(file, { force: true });
    else { await mkdir(dirname(file), { recursive: true }); await writeFile(file, like(text, now)); }
    return true;
  }

  async function pass() {
    const wasGone = !existsSync(root);
    await mkdir(root, { recursive: true });
    if (wasGone && watcher) arm(); // the old watcher died with the old folder
    const disk = await readDisk(root);
    const doc = await sync.getProjectFiles(projectId);
    // Folder emptied or swapped for another one: restore it, never empty the project. Renaming every file keeps their text, so that is not a swap.
    if (disk.size === 0 || (base.size > 1 && ![...base.keys()].some((p) => disk.has(p)) && ![...disk.values()].some((v) => v && [...base.values()].includes(hash(v))))) base = new Map();
    const byFold = new Map([...disk.keys()].map((p) => [p.toLowerCase(), p]));
    const seen = new Set(); // Windows and macOS treat A.txt and a.txt as one file, so only the first is mirrored
    let count = doc.size;
    for (const path of [...new Set([...doc.keys(), ...disk.keys(), ...base.keys()])]) {
      const fold = path.toLowerCase();
      if (!storable(path) || seen.has(fold)) continue;
      seen.add(fold);
      const d = doc.get(path), was = base.get(path);
      const own = privatePath(path);
      const k = own && !disk.has(path) && d !== undefined ? await readText(join(root, path)).catch((e) => (e.code === 'ENOENT' ? undefined : null)) : disk.get(disk.has(path) ? path : byFold.get(fold)); // Kiln's spelling wins when only the case differs
      if (k === null || (own && d === undefined && was === undefined)) continue;
      if (k !== undefined) missing.delete(path);
      const dh = d === undefined ? undefined : hash(d), kh = k === undefined ? undefined : hash(k);
      try {
        if (dh !== kh) {
          if (kh === was || dh !== was) { // only the doc changed, or both did
            if (kh !== was && k !== undefined && d !== undefined) saveVersion(path, k);
            if (d === undefined && kh !== was) { // deleted in Kiln but edited on disk: keep the edit
              if (await docText(path) !== undefined) continue;
              await sync.writeFile(projectId, path, norm(k)); base.set(path, kh); continue;
            }
            if (!await writeDisk(path, d, k)) continue;
          } else { // only the disk changed
            if (await docText(path) !== d) continue;
            if (k === undefined && !missing.delete(path)) { missing.add(path); soon(); continue; }
            if (k === undefined) { saveVersion(path, d); await sync.deleteFile(projectId, path); base.delete(path); continue; }
            if (d === undefined && ++count > MAX_FILES) continue;
            await sync.writeFile(projectId, path, norm(k)); base.set(path, kh); continue;
          }
        }
        if (dh === undefined) base.delete(path); else base.set(path, dh);
      } catch (e) { log('warn', `mirror: ${path}: ${e.message}`); }
    }
    await mkdir(dirname(stateFile), { recursive: true });
    await writeFile(stateFile + '.tmp', JSON.stringify(Object.fromEntries(base)));
    await rename(stateFile + '.tmp', stateFile);
  }

  const flush = () => (chain = chain.then(() => (closed ? undefined : pass())).catch((e) => log('error', e)));
  const soon = () => { clearTimeout(timer); if (!closed) timer = setTimeout(flush, DEBOUNCE_MS); };
  const arm = () => {
    watcher?.close();
    try { watcher = watch(root, { recursive: true }, soon); watcher.on('error', (e) => log('warn', 'mirror watch', e.message)); } catch (e) { log('warn', 'mirror watch', e.message); }
  };
  await flush();
  const off = sync.onDocUpdate(`project:${projectId}`, soon);
  arm();
  return { root, flush, async close() { clearTimeout(timer); off(); watcher?.close(); await flush(); closed = true; await chain; } };
}
