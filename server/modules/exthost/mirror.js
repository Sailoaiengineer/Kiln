// Keeps one project's Y.Doc files and a real folder on disk the same, so extensions (language servers, Claude Code, Codex) can work on them.
// Three-way: the hash of the last synced text decides which side changed. If both changed, the doc wins and the disk text goes to Version History.
// Passes are incremental: the folder watcher and the doc's change notices name the paths to look at, and per-path caches
// (size, mtime and hash on disk, hash in the doc) spare reading and hashing the rest. A full pass runs at start, when a
// notice can't name its paths, when a file is gone from disk (the folder may have been emptied or swapped), when names
// differ only by case, and when the minute's scan of the folder finds a file gone that the watcher did not report.
import { createHash } from 'node:crypto';
import { existsSync, watch as fsWatch } from 'node:fs';
import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const MAX_FILE = 2 * 1024 * 1024; // same as one Yjs message
const MAX_FILES = 2000; // same as the sync module
const DEBOUNCE_MS = 150;
const SCAN_EVERY_MS = 60_000; // safety net for changes the watcher missed: stats the folder, reads only files whose stat changed
const MAX_DIRTY = 500; // more changed disk paths than this in one go: a full pass costs the same
const RACY_MS = 2000; // a file changed this recently may change again within the same mtime, so its cached hash is not trusted
const SKIP_DIRS = new Set(['node_modules', '__pycache__', 'venv', 'target']);
// The project holds plain text with \n. A disk file keeps its own Windows line endings and byte order mark when Kiln writes it.
const norm = (s) => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const like = (text, disk) => (disk?.startsWith('\uFEFF') ? '\uFEFF' : '') + (disk?.includes('\r\n') ? norm(text).replace(/\n/g, '\r\n') : text);
const hash = (s) => createHash('sha1').update(norm(s)).digest('hex');
const STALE = Symbol('stale'); // a text changed between hashing it and using it: look again next pass

// Disk files that never enter the shared project on their own: dependencies, tool state and secrets. Teammates would receive them.
export const privatePath = (path) => {
  const parts = path.split('/');
  return parts.slice(0, -1).some((p) => SKIP_DIRS.has(p) || (p.startsWith('.') && p !== '.github' && p !== '.vscode')) || /^\.(env(\..*)?|npmrc|pypirc|netrc|git-credentials)$|^id_(rsa|ed25519|ecdsa)$|\.(pem|pfx|p12)$/i.test(parts.at(-1));
};
// Names Windows cannot store, or would store as something else (a:b is a hidden stream of a).
export const storable = (path) => path.split('/').every((p) => !/[<>:"|?*\\\x00-\x1f]|[. ]$/.test(p) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p));
// Whether the folder walk reaches a file: it skips private folders, whatever the file is called.
const walked = (path) => !path.includes('/') || !privatePath(dirname(path) + '/x');

const decode = (buf) => { try { return buf.includes(0) ? null : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { return null; } };
async function readText(file) {
  if ((await stat(file)).size > MAX_FILE) return null;
  return decode(await readFile(file));
}

// Every regular file the walk reaches under root: path -> stat (null when it could not be read).
async function listDisk(root, dir = '', out = new Map()) {
  for (const e of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!privatePath(path + '/x')) await listDisk(root, path, out); }
    else if (e.isFile()) out.set(path, await stat(join(root, path)).catch(() => null));
  }
  return out;
}

export async function createMirror({ root, stateFile, projectId, sync, saveVersion = () => {}, log = () => {}, watch = fsWatch, scanEveryMs = SCAN_EVERY_MS }) {
  const stored = await readFile(stateFile, 'utf8').catch(() => null);
  let base = new Map(Object.entries((() => { try { return JSON.parse(stored) ?? {}; } catch { return {}; } })()));
  let written = stored; // the state file's text: an unchanged state is not written again
  let timer = null, closed = false, watcher = null, watcherDead = false;
  let chain = Promise.resolve();
  const missing = new Set(); // a save can delete and recreate a file, so a delete on disk counts only when two passes see it
  const events = typeof sync.onFilesChanged === 'function'; // the doc names its changed paths; without it any doc update means a full pass
  const diskCache = new Map(); // path -> { size, mtimeMs, ino, h (hash, or null: leave alone), blank (text is ''), trust }
  const docHash = new Map(); // path -> hash of its doc text, dropped by every change notice for that path
  let pending = { full: true, disk: new Set(), doc: new Set() };
  let seq = 0, allAt = 0; const changedAt = new Map(); // change notices, to tell whether a doc text moved during a pass
  const stats = { passes: 0, full: 0, diskReads: 0, docReads: 0, diskWrites: 0, stateWrites: 0, paths: 0 };

  const soon = () => { clearTimeout(timer); if (!closed) timer = setTimeout(() => flush(false), DEBOUNCE_MS); };
  const onDocPaths = (paths) => {
    seq++;
    if (paths === null) { docHash.clear(); allAt = seq; pending.full = true; }
    else for (const p of paths) { docHash.delete(p); changedAt.set(p, seq); pending.doc.add(p); }
    soon();
  };
  const onDisk = (_event, filename) => {
    const p = filename == null ? '' : String(filename).replace(/\\/g, '/').replace(/^(\.\/)+|\/+$/g, '');
    if (!p || p === '.' || pending.disk.size >= MAX_DIRTY) pending.full = true; // no name: the watcher lost track (overflow)
    else pending.disk.add(p);
    soon();
  };

  const docView = async () => {
    if (sync.fileView) return sync.fileView(projectId);
    const files = await sync.getProjectFiles(projectId);
    return { size: files.size, keys: () => files.keys(), has: (p) => files.has(p), text: (p) => files.get(p) };
  };

  // Hash of a disk file (null: leave it alone), from the cache while its size, mtime and inode are unchanged. texts keeps what was read.
  async function diskEntry(path, st, texts, force) {
    const c = diskCache.get(path);
    if (c && !force && c.trust && c.size === st.size && c.mtimeMs === st.mtimeMs && c.ino === st.ino) return c.h;
    const at = Date.now();
    let text = null;
    if (st.size <= MAX_FILE) {
      try { text = decode(await readFile(join(root, path))); stats.diskReads++; } catch (e) {
        diskCache.set(path, { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, h: null, trust: false }); // locked: try again next time
        return e.code === 'ENOENT' && !texts.walk ? undefined : null;
      }
    }
    const h = text === null ? null : hash(text);
    if (text !== null) texts.set(path, text);
    diskCache.set(path, { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, h, blank: text === '', trust: at - st.mtimeMs > RACY_MS });
    return h;
  }

  // The safety net: 'full' when a file is gone or the folder is, else the files whose stat the caches have not seen.
  async function scanFolder() {
    if (!existsSync(root)) return 'full';
    const now = await listDisk(root), out = [];
    for (const path of diskCache.keys()) if (walked(path) && !now.has(path)) return 'full';
    for (const [path, st] of now) {
      const c = diskCache.get(path);
      if (st && (!c || c.size !== st.size || c.mtimeMs !== st.mtimeMs || c.ino !== st.ino || (!c.trust && c.h !== null && Date.now() - st.mtimeMs > RACY_MS))) out.push(path);
    }
    return out;
  }

  async function writeDisk(path, text, expected) {
    const file = join(root, path);
    const now = await readText(file).catch((e) => (e.code === 'ENOENT' ? undefined : null));
    if (now !== expected) return false; // changed since it was read: the next pass decides again
    diskCache.delete(path);
    stats.diskWrites++;
    if (text === undefined) await rm(file, { force: true });
    else { await mkdir(dirname(file), { recursive: true }); await writeFile(file, like(text, now)); }
    return true;
  }

  async function pass({ full, disk: dirtyDisk, doc: dirtyDoc }) {
    const wasGone = !existsSync(root);
    if (!full && !wasGone && !dirtyDisk.size && !dirtyDoc.size) return;
    await mkdir(root, { recursive: true });
    if ((wasGone || watcherDead) && watcher) arm(); // the old watcher died with the old folder
    if (wasGone) full = true;
    changedAt.clear();
    const view = await docView();
    const viewAt = seq;
    const moved = (path) => (changedAt.get(path) ?? 0) > viewAt || allAt > viewAt;
    const texts = new Map(); texts.walk = full; // disk texts read in this pass
    const docTexts = new Map();
    const disk = new Map(); // path -> hash or null, for files the walk reaches
    let byFold = new Map(), paths;

    if (full) {
      const listed = await listDisk(root);
      for (const path of diskCache.keys()) if (walked(path) && !listed.has(path)) diskCache.delete(path);
      for (const [path, st] of listed) disk.set(path, st ? await diskEntry(path, st, texts, false) : null);
      // Folder emptied or swapped for another one: restore it, never empty the project. Renaming every file keeps their text, so that is not a swap.
      const old = new Set(base.values());
      const nonEmpty = (p) => (texts.has(p) ? texts.get(p) !== '' : !diskCache.get(p)?.blank);
      if (disk.size === 0 || (base.size > 1 && ![...base.keys()].some((p) => disk.has(p)) && ![...disk].some(([p, h]) => h && nonEmpty(p) && old.has(h)))) base = new Map();
      byFold = new Map([...disk.keys()].map((p) => [p.toLowerCase(), p]));
      paths = [...new Set([...view.keys(), ...disk.keys(), ...base.keys()])];
    } else {
      const affected = new Set(dirtyDoc), fresh = new Set();
      const known = () => [...view.keys(), ...base.keys(), ...diskCache.keys()];
      for (const p of dirtyDisk) {
        affected.add(p); fresh.add(p);
        const st = await lstat(join(root, p)).catch(() => null);
        if (st?.isFile() || (!st && (view.has(p) || base.has(p) || diskCache.has(p)))) continue;
        // A folder, or a path that is gone and was no known file: everything under it.
        const prefix = p + '/';
        for (const q of known()) if (q.startsWith(prefix)) affected.add(q);
        if (st?.isDirectory() && !privatePath(prefix + 'x')) for (const q of (await listDisk(root, p).catch(() => new Map())).keys()) { affected.add(q); fresh.add(q); }
      }
      for (const path of affected) {
        if (!walked(path)) continue;
        const st = await lstat(join(root, path)).catch((e) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? undefined : null));
        if (st === null) disk.set(path, null);
        else if (st?.isFile()) { const h = await diskEntry(path, st, texts, fresh.has(path)); if (h !== undefined) disk.set(path, h); }
        else diskCache.delete(path);
      }
      // A synced file gone from disk, or names that differ only by case: the full pass decides, as it sees the whole folder.
      const folds = new Map(), clash = new Set();
      for (const q of [...known(), ...disk.keys()]) {
        const f = q.toLowerCase(), s = folds.get(f);
        if (s === undefined) folds.set(f, q); else if (s !== q) clash.add(f);
      }
      if ([...affected].some((p) => storable(p) && ((walked(p) && base.has(p) && !disk.has(p)) || clash.has(p.toLowerCase())))) {
        return pass({ full: true, disk: new Set(), doc: new Set() });
      }
      paths = [...affected];
    }
    stats.passes++; if (full) stats.full++; stats.paths = paths.length;

    const docH = (path) => {
      if (!view.has(path)) return undefined;
      const cached = events ? docHash.get(path) : undefined;
      if (cached) return cached;
      const text = view.text(path); stats.docReads++;
      if (text === undefined) return undefined;
      const h = hash(text);
      docTexts.set(path, text);
      if (events && !moved(path)) docHash.set(path, h);
      return h;
    };
    const docNow = (path, h) => { // the doc text that hashed to h, or STALE
      if (!docTexts.has(path)) { docTexts.set(path, view.text(path)); stats.docReads++; }
      const text = docTexts.get(path);
      return text !== undefined && hash(text) === h ? text : STALE;
    };
    const diskNow = async (kpath, h) => { // the disk text that hashed to h, or STALE
      if (texts.has(kpath)) return texts.get(kpath);
      const text = await readText(join(root, kpath)).catch(() => null); stats.diskReads++;
      return text !== null && hash(text) === h ? text : STALE;
    };
    // Is the doc text still what this pass saw? Without change notices, read the doc again as before.
    const docSame = async (path, dh) => {
      if (!events) return (await sync.getProjectFiles(projectId)).get(path) === view.text(path);
      if (!moved(path)) return true;
      const now = (await docView()).text(path);
      return (now === undefined ? undefined : hash(now)) === dh;
    };
    const again = (path) => { pending.disk.add(path); soon(); };

    // A folder on the way that is a link (a symlink, or a junction on Windows) leads outside the mirror: the walk never enters
    // it, so a file under it is neither read nor written, whichever side has it.
    const dirLinked = new Map();
    const throughLink = async (path) => {
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        if (!dirLinked.has(dir)) dirLinked.set(dir, (await lstat(join(root, dir)).catch(() => null))?.isSymbolicLink() ?? false);
        if (dirLinked.get(dir)) return true;
      }
      return false;
    };

    const seen = new Set(); // Windows and macOS treat A.txt and a.txt as one file, so only the first is mirrored
    let count = view.size;
    for (const path of paths) {
      const fold = path.toLowerCase();
      if (!storable(path) || seen.has(fold) || await throughLink(path)) continue;
      seen.add(fold);
      const inDoc = view.has(path), was = base.get(path);
      const own = privatePath(path);
      let kh, kpath = null, direct;
      if (own && !disk.has(path) && inDoc) { // the walk does not reach it: read it where it is
        direct = await readText(join(root, path)).catch((e) => (e.code === 'ENOENT' ? undefined : null));
        kh = direct == null ? direct : hash(direct);
      } else {
        kpath = disk.has(path) ? path : byFold.get(fold); // Kiln's spelling wins when only the case differs
        kh = kpath === undefined ? undefined : disk.get(kpath);
      }
      if (kh === null || (own && !inDoc && was === undefined)) continue;
      if (kh !== undefined) missing.delete(path);
      const dh = docH(path);
      const k = () => (kh === undefined ? undefined : kpath === null ? direct : diskNow(kpath, kh));
      try {
        if (dh !== kh) {
          if (kh === was || dh !== was) { // only the doc changed, or both did
            const kt = await k(), d = dh === undefined ? undefined : docNow(path, dh);
            if (kt === STALE || d === STALE) { again(path); continue; }
            if (kh !== was && kt !== undefined && d !== undefined) saveVersion(path, kt);
            if (d === undefined && kh !== was) { // deleted in Kiln but edited on disk: keep the edit
              if (!await docSame(path, dh)) continue;
              await sync.writeFile(projectId, path, norm(kt)); base.set(path, kh); continue;
            }
            if (!await writeDisk(path, d, kt)) continue;
          } else { // only the disk changed
            if (!await docSame(path, dh)) continue;
            if (kh === undefined && !missing.delete(path)) { missing.add(path); again(path); continue; }
            if (kh === undefined) {
              const d = docNow(path, dh);
              if (d === STALE) { again(path); continue; }
              saveVersion(path, d); await sync.deleteFile(projectId, path); base.delete(path); continue;
            }
            if (dh === undefined && ++count > MAX_FILES) continue;
            const kt = await k();
            if (kt === STALE) { again(path); continue; }
            await sync.writeFile(projectId, path, norm(kt)); base.set(path, kh); continue;
          }
        }
        if (dh === undefined) base.delete(path); else base.set(path, dh);
      } catch (e) { log('warn', `mirror: ${path}: ${e.message}`); }
    }
    const json = JSON.stringify(Object.fromEntries(base));
    if (json !== written) {
      await mkdir(dirname(stateFile), { recursive: true });
      await writeFile(stateFile + '.tmp', json);
      await rename(stateFile + '.tmp', stateFile);
      written = json; stats.stateWrites++;
    }
  }

  // flush(true): a full pass. flush(false): only what the watcher, the doc and the scan reported since the last pass.
  const flush = (full) => (chain = chain.then(() => {
    if (closed) return;
    if (full) pending.full = true;
    const p = pending;
    pending = { full: false, disk: new Set(), doc: new Set() };
    return pass(p);
  }).catch((e) => log('error', e)));
  const arm = () => {
    watcher?.close(); watcherDead = false;
    try {
      watcher = watch(root, { recursive: true }, onDisk);
      watcher.on('error', (e) => { log('warn', 'mirror watch', e.message); watcherDead = true; pending.full = true; soon(); });
    } catch (e) { log('warn', 'mirror watch', e.message); }
  };
  let off = events ? sync.onFilesChanged(projectId, onDocPaths) : null;
  await flush(true);
  off ??= sync.onDocUpdate(`project:${projectId}`, () => { pending.full = true; soon(); });
  arm();
  let scanning = false;
  const scan = setInterval(async () => {
    if (scanning || closed) return;
    scanning = true;
    try {
      const found = await scanFolder();
      if (found === 'full') pending.full = true; else for (const p of found) pending.disk.add(p);
      if (found === 'full' || found.length) await flush(false);
    } catch (e) { log('warn', 'mirror scan', e.message); } finally { scanning = false; }
  }, scanEveryMs);
  scan.unref?.();
  return {
    root, flush: () => flush(true), stats: () => ({ ...stats }),
    settle: () => { clearTimeout(timer); return flush(false); }, // runs the waiting incremental pass now (tests, benchmarks)
    // last: false stops without a final pass (the project was deleted, so its empty doc must not empty the folder).
    async close({ last = true } = {}) { clearTimeout(timer); clearInterval(scan); off(); watcher?.close(); if (last) await flush(true); closed = true; await chain; },
  };
}
