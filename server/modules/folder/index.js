// Module: folder. Opens a real folder on this computer as a project. Its text files load into the project's Yjs document,
// edits are written back to the real files, and changes made by other programs show up in Kiln.
// Only the desktop app in local mode turns it on (config.folderLocal). Disk rules are in files.js.
import { watch } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { HttpError } from '../../lib/http.js';
import { requireRole, newId } from '../../lib/access.js';
import { tx } from '../../lib/db.js';
import { projectFiles } from '../../lib/project-files.js';
import { canon, copyNameFor, ignoredPath, readDisk, removeText, scanFolder, sha, writeText } from './files.js';

const DEBOUNCE_MS = 500;
const MAX_WAIT_MS = 5000; // under constant typing, at most one write-back per 5 s
const MAX_NOTICES = 20;

const folderName = (root) => basename(root).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60) || 'Folder';

const closers = new WeakMap(); // ctx -> teardown, so several apps (tests) can run in one process

export default {
  name: 'folder',
  migrations: [{
    id: 'folder-001',
    sql: `CREATE TABLE folder_links (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE folder_files (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      sha TEXT NOT NULL,          -- hash of the text Kiln and the disk last agreed on; the base for telling who changed what
      PRIMARY KEY (project_id, path)
    );`,
  }],

  init(ctx) {
    const { db, log, router } = ctx;
    const enabled = ctx.config.folderLocal === true;
    const links = new Map(); // projectId -> live link: watcher, queue, errors

    const sync = () => ctx.services.sync;
    const baseOf = (projectId, path) => db.prepare('SELECT sha FROM folder_files WHERE project_id = ? AND path = ?').get(projectId, path)?.sha;
    const setBase = (projectId, path, value) => (value == null
      ? db.prepare('DELETE FROM folder_files WHERE project_id = ? AND path = ?').run(projectId, path)
      : db.prepare('INSERT OR REPLACE INTO folder_files (project_id, path, sha) VALUES (?,?,?)').run(projectId, path, value));
    const trackedPaths = (projectId) => db.prepare('SELECT path FROM folder_files WHERE project_id = ?').all(projectId).map((r) => r.path);
    const linkRow = (projectId) => db.prepare('SELECT project_id AS projectId, owner_id AS ownerId, path FROM folder_links WHERE project_id = ?').get(projectId);

    const note = (link, text) => { link.notices.push(text); link.fresh.push(text); if (link.notices.length > MAX_NOTICES) link.notices.shift(); };
    // Kiln's text for a path right now (Yjs), so each decision sees the latest edit.
    const docText = async (link, path) => {
      const t = projectFiles(await sync().getDoc(`project:${link.projectId}`)).get(path);
      return t === undefined ? undefined : canon(t.toString());
    };
    // link.last is updated by our own doc writes, so the next pass sees only edits made by Kiln's users.
    async function setDoc(link, path, text) {
      await sync().writeFile(link.projectId, path, text);
      link.last.set(path, text);
    }
    async function dropDoc(link, path) {
      await sync().deleteFile(link.projectId, path);
      link.last.delete(path);
    }
    async function keepCopy(link, path, text) {
      const copy = await copyNameFor(link.root, path);
      await writeText(link.root, copy, text, null);
      await setDoc(link, copy, text);
      setBase(link.projectId, copy, sha(text));
      note(link, `${path} changed in Kiln and on disk. Kiln's version is saved as ${copy}.`);
    }

    // One path, decided from three things: Kiln's text (K), the hash both last agreed on (B), and the disk now (D).
    // Nothing is written or deleted unless Kiln and the disk agreed on that file before, and nothing is overwritten.
    async function reconcile(link, path) {
      const { projectId, root } = link;
      const K = await docText(link, path);
      const B = baseOf(projectId, path);
      const disk = await readDisk(root, path);
      if (disk?.skip) { // binary, huge or linked: Kiln never loads it, never overwrites it, never deletes it
        const kilnChanged = K !== undefined && sha(K) !== B;
        if (kilnChanged && disk.skip === 'symlink') throw new Error('A folder or file on the way is a link, so it was not saved.');
        if (kilnChanged) await keepCopy(link, path, K);
        if (K !== undefined) await dropDoc(link, path);
        setBase(projectId, path, null);
        return;
      }
      if (disk === null) { // nothing on disk
        if (K === undefined) { setBase(projectId, path, null); return; }
        if (B !== undefined && sha(K) === B) { await dropDoc(link, path); setBase(projectId, path, null); return; } // removed outside
        await writeText(root, path, K, null); // new in Kiln, or edited in Kiln after the file went away
        setBase(projectId, path, sha(K));
        return;
      }
      const dsha = sha(disk.text);
      if (K === undefined) {
        if (B !== undefined && dsha === B && !ignoredPath(path)) { await removeText(root, path); setBase(projectId, path, null); return; } // deleted in Kiln
        await setDoc(link, path, disk.text); // new on disk, or changed on disk after Kiln deleted it
        setBase(projectId, path, dsha);
        return;
      }
      const ksha = sha(K);
      if (ksha === dsha) { setBase(projectId, path, dsha); return; }
      if (B !== undefined && dsha === B) { await writeText(root, path, K, disk); setBase(projectId, path, ksha); return; } // Kiln edited
      if (B !== undefined && ksha === B) { await setDoc(link, path, disk.text); setBase(projectId, path, dsha); return; } // disk edited
      await keepCopy(link, path, K); // both changed, or Kiln has text the disk already had: keep both
      await setDoc(link, path, disk.text);
      setBase(projectId, path, dsha);
    }

    // One pass: reconcile what changed in Kiln, on disk, or failed last time (or everything when full).
    // Errors are kept per path until a later pass succeeds, so Save can say what is still not on disk.
    async function runSync(link, full = false) {
      if (link.closed) return { ok: false, errors: [{ path: '', message: 'Kiln stopped watching this folder.' }] };
      const files = await sync().getProjectFiles(link.projectId);
      const paths = new Set(link.errors.keys());
      if (full || link.full) {
        link.full = false;
        const { paths: scanned, overflow } = await scanFolder(link.root);
        if (overflow) note(link, `${overflow} more files were not loaded. Kiln loads up to 2000 files.`);
        for (const p of [...scanned, ...files.keys(), ...trackedPaths(link.projectId)]) paths.add(p);
      } else {
        for (const p of link.dirty) paths.add(p);
        for (const [p, text] of files) if (link.last.get(p) !== text) paths.add(p);
        for (const p of link.last.keys()) if (!files.has(p)) paths.add(p);
      }
      link.dirty.clear();
      link.last = files; // edits made while this pass runs differ from it, so the next pass sees them
      for (const p of paths) {
        try { await reconcile(link, p); link.errors.delete(p); }
        catch (e) { link.errors.set(p, e.message); log('warn', 'folder', p, e.message); }
      }
      const errors = [...link.errors].map(([path, message]) => ({ path, message }));
      // The page hears about new copies and about errors that changed, so a failed write is never silent.
      const key = errors.map((e) => `${e.path}\n${e.message}`).join('\n');
      const notices = link.fresh.splice(0);
      if (notices.length || key !== link.errKey) {
        link.errKey = key;
        ctx.hub.toUser(link.ownerId, { t: 'folder.status', projectId: link.projectId, errors, notices });
      }
      return { ok: errors.length === 0, errors };
    }

    const enqueue = (link, fn) => { const run = link.queue.then(fn); link.queue = run.catch(() => {}); return run; };
    const flush = (link) => { link.timer = null; link.firstAt = 0; return enqueue(link, () => runSync(link)).catch((e) => log('error', e)); };
    function schedule(link) {
      if (link.closed) return;
      const now = Date.now();
      link.firstAt ||= now;
      clearTimeout(link.timer);
      link.timer = setTimeout(() => flush(link), Math.max(0, Math.min(DEBOUNCE_MS, link.firstAt + MAX_WAIT_MS - now)));
    }
    // A change by another program. Names are relative to root; a dropped name means "look at everything".
    function onDisk(link, name) {
      if (link.closed) return;
      if (!name) { link.full = true; schedule(link); return; }
      if (ignoredPath(name)) return;
      link.dirty.add(name);
      for (const p of trackedPaths(link.projectId)) if (p.startsWith(`${name}/`)) link.dirty.add(p); // a folder was removed
      schedule(link);
    }

    function stopLink(link) {
      link.closed = true;
      clearTimeout(link.timer);
      link.watcher?.close();
      link.unsubscribe?.();
      links.delete(link.projectId);
    }

    // Starts watching a linked folder. The first pass is the caller's job (open or the startup pass).
    function start(row) {
      if (links.has(row.projectId)) return links.get(row.projectId);
      const link = { projectId: row.projectId, ownerId: row.ownerId, root: row.path, last: new Map(), errors: new Map(), notices: [], fresh: [], errKey: '', dirty: new Set(), full: false, timer: null, firstAt: 0, queue: Promise.resolve(), closed: false, watcher: null, unsubscribe: null };
      links.set(row.projectId, link);
      try {
        link.watcher = watch(row.path, { recursive: true }, (_event, name) => onDisk(link, name));
      } catch (e) { stopLink(link); throw e; }
      link.watcher.on('error', (e) => log('warn', 'folder watch', e.message));
      link.unsubscribe = sync().onDocUpdate(`project:${row.projectId}`, () => schedule(link));
      return link;
    }
    // Starts the link and reconciles all of it, once. Returns the link.
    async function ensure(row) {
      const fresh = !links.has(row.projectId);
      const link = start(row);
      if (fresh) await enqueue(link, () => runSync(link, true));
      return link;
    }

    async function open(user, absPath) {
      if (typeof absPath !== 'string' || !isAbsolute(absPath) || absPath.length > 4096) throw new HttpError(400, 'Choose a folder on this computer.');
      const info = await stat(absPath).catch(() => null);
      if (!info?.isDirectory()) throw new HttpError(400, 'That folder does not exist.');
      const root = await realpath(absPath);
      let row = db.prepare('SELECT project_id AS projectId, owner_id AS ownerId, path FROM folder_links WHERE owner_id = ? AND path = ?').get(user.id, root);
      if (!row) {
        const projectId = newId('p_');
        const at = Date.now();
        tx(db, () => {
          db.prepare('INSERT INTO projects (id, name, description, icon, owner_id, created_at) VALUES (?,?,?,?,?,?)').run(projectId, folderName(root), '', 'code-xml', user.id, at);
          db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)').run(projectId, user.id, 'Owner', at);
          db.prepare('INSERT INTO folder_links (project_id, owner_id, path, created_at) VALUES (?,?,?,?)').run(projectId, user.id, root, at);
        });
        row = { projectId, ownerId: user.id, path: root };
      }
      const link = links.get(row.projectId) ?? start(row);
      await enqueue(link, () => runSync(link, true));
      return { projectId: row.projectId, name: db.prepare('SELECT name FROM projects WHERE id = ?').get(row.projectId).name, path: root };
    }

    // Only the owner of the link (the local user) sees or drives it.
    const ownLink = (projectId, user) => {
      const row = linkRow(projectId);
      if (!row || row.ownerId !== user.id) throw new HttpError(404, 'Not a linked folder');
      return row;
    };

    ctx.services.folder = {
      open: async (user, absPath) => {
        if (!enabled) throw new HttpError(403, 'Folders are only available in the desktop app on this computer.');
        return open(user, absPath);
      },
    };

    if (enabled) {
      router.post('/api/folder/open', ({ body, user }) => open(user, body?.path));
      router.get('/api/folder/:projectId', ({ params, user }) => {
        const row = ownLink(params.projectId, user);
        const link = links.get(params.projectId);
        return { projectId: params.projectId, path: row.path, notices: link?.notices ?? [], errors: link ? [...link.errors].map(([path, message]) => ({ path, message })) : [] };
      });
      router.post('/api/folder/:projectId/save', async ({ params, user }) => {
        requireRole(db, params.projectId, user.id, 'Editor');
        const row = linkRow(params.projectId);
        if (!row) throw new HttpError(404, 'Not a linked folder');
        const link = await ensure(row);
        const result = await enqueue(link, () => { clearTimeout(link.timer); link.timer = null; link.firstAt = 0; return runSync(link); });
        return { ...result, notices: [...link.notices] };
      });
      // Projects deleted here stop their watchers; the rows go with them (ON DELETE CASCADE).
      ctx.services.projects?.onProjectDeleted((projectId) => { const link = links.get(projectId); if (link) stopLink(link); });
      // Links from earlier runs start watching again at startup, so outside edits show up without opening the project.
      for (const row of db.prepare('SELECT project_id AS projectId, owner_id AS ownerId, path FROM folder_links').all()) {
        ensure(row).catch((e) => log('warn', 'folder link did not start', e.message));
      }
    }

    closers.set(ctx, async () => {
      const running = [...links.values()];
      for (const link of running) stopLink(link);
      await Promise.allSettled(running.map((link) => link.queue));
    });
  },

  close(ctx) { return closers.get(ctx)?.(); },
};
