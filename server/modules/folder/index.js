// Module: folder. Opens a real folder on this computer as a project. Its text files load into the project's Yjs document,
// edits are written back to the real files, and changes made by other programs show up in Kiln.
// Only the desktop app in local mode turns it on (config.folderLocal). Disk rules are in files.js.
import { watch } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, parse as parsePath } from 'node:path';
import { HttpError } from '../../lib/http.js';
import { requireRole, newId } from '../../lib/access.js';
import { tx } from '../../lib/db.js';
import { projectFiles } from '../../lib/project-files.js';
import { legal } from '../../lib/project-files.js';
import { REVIEW_MIGRATION, createReview } from './review.js';
import { createGit } from './git.js';
import { APITESTER_MIGRATION, createSaved, send as sendRequest } from './apitester.js';
import { canon, copyNameFor, ignoredPath, isUntitled, locate, pictureType, readDisk, readRaw, removeText, RUN_FILE_LIMIT, RUN_TOTAL_LIMIT, rootState, scanFolder, sha, shaBytes, textOf, walkFiles, watchTree, writeBytes, writeText } from './files.js';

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
  }, {
    // 1: only files opened by name belong to the project, never everything in the folder (the home folder, a drive's root).
    id: 'folder-002',
    sql: 'ALTER TABLE folder_links ADD COLUMN single INTEGER NOT NULL DEFAULT 0;',
  }, REVIEW_MIGRATION, APITESTER_MIGRATION],

  init(ctx) {
    const { db, log, router } = ctx;
    const enabled = ctx.config.folderLocal === true;
    const links = new Map(); // projectId -> live link: watcher, queue, errors

    const sync = () => ctx.services.sync;
    // Hashes agreed during a pass wait in link.agreed until Kiln's own copy is stored (keepAgreed). Stored the other way round, a
    // crash in between would leave old text in Kiln beside a new hash, and the next start would write the old text over the file.
    const baseOf = (link, path) => (link.agreed.has(path) ? link.agreed.get(path)
      : db.prepare('SELECT sha FROM folder_files WHERE project_id = ? AND path = ?').get(link.projectId, path)?.sha) ?? undefined;
    const setBase = (link, path, value) => link.agreed.set(path, value);
    function keepAgreed(link) {
      if (!link.agreed.size) return;
      if (!sync().saveNow(`project:${link.projectId}`)) return; // logged by sync; the next pass tries again
      const put = db.prepare('INSERT OR REPLACE INTO folder_files (project_id, path, sha) VALUES (?,?,?)');
      const drop = db.prepare('DELETE FROM folder_files WHERE project_id = ? AND path = ?');
      tx(db, () => { for (const [path, value] of link.agreed) value == null ? drop.run(link.projectId, path) : put.run(link.projectId, path, value); });
      link.agreed.clear();
    }
    const trackedPaths = (projectId) => db.prepare('SELECT path FROM folder_files WHERE project_id = ?').all(projectId).map((r) => r.path);
    const linkRow = (projectId) => db.prepare('SELECT project_id AS projectId, owner_id AS ownerId, path, single FROM folder_links WHERE project_id = ?').get(projectId);

    const git = createGit({ root: (projectId) => linkRow(projectId)?.path });
    const savedRequests = createSaved(db);
    const review = createReview({ db, root: (projectId) => linkRow(projectId)?.path, files: (projectId) => sync().getProjectFiles(projectId) });
    // A change Kiln's user did not type is kept for Review (review.js) with what the file held before.
    const outside = (link, path, before) => { if (review.noteOutside(link.projectId, path, before)) link.reviewNew++; };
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
      setBase(link, copy, sha(text));
      note(link, `${path} changed in Kiln and on disk. Kiln's version is saved as ${copy}.`);
    }

    // One path, decided from three things: Kiln's text (K), the hash both last agreed on (B), and the disk now (D).
    // Nothing is written or deleted unless Kiln and the disk agreed on that file before, and nothing is overwritten.
    // A real file is deleted only when this process saw Kiln remove the path (link.removed). After a restart, or when the
    // document is empty, a file the hashes know is loaded from disk instead.
    async function reconcile(link, path) {
      const { projectId, root } = link;
      if (isUntitled(path)) { link.removed.delete(path); return; } // unnamed tabs are never written, loaded or deleted
      const K = await docText(link, path);
      if (K !== undefined) link.removed.delete(path);
      const B = baseOf(link, path);
      const seenRemoved = link.removed.has(path);
      const disk = await readDisk(root, path);
      if (!disk?.other) link.others.delete(path);
      if (disk?.other) { // a picture or other non-text file: listed for the page, never loaded as text, written or deleted
        if (K !== undefined && sha(K) !== B) await keepCopy(link, path, K); // Kiln's text is kept as a copy
        if (K !== undefined) await dropDoc(link, path);
        setBase(link, path, null);
        link.removed.delete(path);
        link.others.set(path, { path, kind: disk.other, size: disk.size, mtime: disk.mtime });
        return;
      }
      if (disk?.skip) { // huge or linked: Kiln never loads it, never overwrites it, never deletes it
        const kilnChanged = K !== undefined && sha(K) !== B;
        if (kilnChanged && disk.skip === 'symlink') throw new Error('A folder or file on the way is a link, so it was not saved.');
        if (kilnChanged) await keepCopy(link, path, K);
        if (K !== undefined) await dropDoc(link, path);
        setBase(link, path, null);
        link.removed.delete(path);
        return;
      }
      if (disk === null) { // nothing on disk
        link.removed.delete(path);
        if (K === undefined) { setBase(link, path, null); return; }
        if (B !== undefined && sha(K) === B) { outside(link, path, K); await dropDoc(link, path); setBase(link, path, null); return; } // removed outside
        await writeText(root, path, K, null); // new in Kiln, or edited in Kiln after the file went away
        setBase(link, path, sha(K));
        return;
      }
      const dsha = sha(disk.text);
      if (K === undefined) {
        if (seenRemoved && B !== undefined && dsha === B) { // Kiln removed it in this process, and the disk still has what Kiln last saw
          await removeText(root, path); // false inside .git or node_modules: the file stays
          setBase(link, path, null);
          link.removed.delete(path);
          return;
        }
        link.removed.delete(path);
        if (link.loaded && B === undefined) outside(link, path, null); // a new file made by another program
        await setDoc(link, path, disk.text); // not seen going in this process, or changed on disk: the file is real, load it
        setBase(link, path, dsha);
        return;
      }
      const ksha = sha(K);
      if (ksha === dsha) { setBase(link, path, dsha); return; }
      if (B !== undefined && dsha === B) { await writeText(root, path, K, disk); setBase(link, path, ksha); return; } // Kiln edited
      if (B !== undefined && ksha === B) { outside(link, path, K); await setDoc(link, path, disk.text); setBase(link, path, dsha); return; } // disk edited
      outside(link, path, K); // Review shows the disk's text against Kiln's, so Reject puts Kiln's back
      await keepCopy(link, path, K); // both changed, or Kiln has text the disk already had: keep both
      await setDoc(link, path, disk.text);
      setBase(link, path, dsha);
    }

    // The root is missing, or empty while files were agreed before (an unplugged drive): nothing is reconciled then,
    // so no file is dropped from Kiln or made again on disk. Returns the message to show, or null.
    async function rootProblem(link) {
      const state = await rootState(link.root);
      if (state === 'missing') return 'The folder is missing, so nothing was saved. Kiln keeps its files. Put the folder back to continue.';
      if (state === 'empty' && trackedPaths(link.projectId).length) return 'The folder looks empty, so nothing was saved or removed. Kiln keeps its files. Put the files back in the folder.';
      return null;
    }

    // One pass: reconcile what changed in Kiln, on disk, or failed last time (or everything when full).
    // Errors are kept per path until a later pass succeeds, so Save can say what is still not on disk.
    async function runSync(link, full = false) {
      if (link.closed) return finish(link, [{ path: '', message: 'Kiln stopped watching this folder.' }]);
      link.rootError = await rootProblem(link);
      if (link.rootError) return finish(link, [{ path: '', message: link.rootError }]);
      const files = await sync().getProjectFiles(link.projectId);
      const paths = new Set(link.errors.keys());
      if (full || link.full) {
        link.full = false;
        const { paths: scanned, more } = link.single ? { paths: [], more: false } : await scanFolder(link.root);
        if (more) note(link, 'Kiln loads up to 2000 files. The rest of this folder was not loaded.');
        for (const p of [...scanned, ...files.keys(), ...trackedPaths(link.projectId)]) paths.add(p);
        if (link.single) for (const p of link.dirty) paths.add(p); // the file just opened by name
      } else {
        for (const p of link.dirty) paths.add(p);
        for (const [p, text] of files) if (link.last.get(p) !== text) paths.add(p);
        for (const p of link.last.keys()) if (!files.has(p)) { paths.add(p); link.removed.add(p); } // removed in Kiln, in this process
      }
      link.dirty.clear();
      link.last = files; // edits made while this pass runs differ from it, so the next pass sees them
      for (const p of paths) {
        try { await reconcile(link, p); link.errors.delete(p); }
        catch (e) { link.errors.set(p, e.message); log('warn', 'folder', p, e.message); }
      }
      if (!link.closed) keepAgreed(link);
      link.loaded = true;
      if (link.reviewNew) { ctx.hub.toUser(link.ownerId, { t: 'folder.review', projectId: link.projectId, added: link.reviewNew }); link.reviewNew = 0; }
      return finish(link, [...link.errors].map(([path, message]) => ({ path, message })));
    }

    // The page hears about new copies and about errors that changed, so a failed write is never silent.
    function finish(link, errors) {
      const files = [...link.others.values()];
      const key = errors.map((e) => `${e.path}\n${e.message}`).join('\n') + '\n' + JSON.stringify(files);
      const notices = link.fresh.splice(0);
      if (notices.length || key !== link.errKey) {
        link.errKey = key;
        ctx.hub.toUser(link.ownerId, { t: 'folder.status', projectId: link.projectId, errors, notices, files });
      }
      return { ok: errors.length === 0, errors };
    }
    const errorsOf = (link) => (link.rootError ? [{ path: '', message: link.rootError }] : [...link.errors].map(([path, message]) => ({ path, message })));

    // Save waits up to 2 s for the document to hold the text the page sent: its last keystrokes may still be on the way.
    async function waitForText(link, path, want, ms = 2000) {
      const t0 = Date.now();
      for (;;) {
        const text = await docText(link, path);
        if (text !== undefined && sha(text) === want) return true;
        if (Date.now() - t0 >= ms) return false;
        await new Promise((r) => setTimeout(r, 50));
      }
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
      if (link.single && !trackedPaths(link.projectId).includes(name)) return; // somebody else's file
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
      const link = { projectId: row.projectId, ownerId: row.ownerId, root: row.path, single: !!row.single, last: new Map(), removed: new Set(), agreed: new Map(), others: new Map(), errors: new Map(), rootError: null, notices: [], fresh: [], errKey: '', dirty: new Set(), full: false, timer: null, firstAt: 0, queue: Promise.resolve(), closed: false, watcher: null, unsubscribe: null, loaded: false, reviewNew: 0 };
      links.set(row.projectId, link);
      try {
        if (row.single) {
          link.watcher = watch(row.path, (_event, name) => onDisk(link, name));
          link.watcher.on('error', (e) => log('warn', 'folder watch', e.message));
        } else link.watcher = watchTree(row.path, (name) => onDisk(link, name), (e) => log('warn', 'folder watch', e.message));
      } catch (e) { log('warn', 'folder watch did not start', e.message); } // a missing folder is reported by the pass, not here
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

    // file (optional, relative to absPath): the file the person opened. In the home folder or a drive's root only that file is loaded.
    async function open(user, absPath, file) {
      if (typeof absPath !== 'string' || !isAbsolute(absPath) || absPath.length > 4096) throw new HttpError(400, 'Choose a folder on this computer.');
      const info = await stat(absPath).catch(() => null);
      if (!info?.isDirectory()) throw new HttpError(400, 'That folder does not exist.');
      const root = await realpath(absPath);
      const isHome = root === await realpath(homedir()).catch(() => homedir());
      const single = isHome || root === parsePath(root).root;
      if (single && (typeof file !== 'string' || !legal(file) || ignoredPath(file))) {
        throw new HttpError(400, isHome ? 'Choose a folder inside your home folder, not the home folder itself.' : 'Choose a folder inside your home folder. Kiln does not open a whole drive.');
      }
      let row = db.prepare('SELECT project_id AS projectId, owner_id AS ownerId, path, single FROM folder_links WHERE owner_id = ? AND path = ?').get(user.id, root);
      if (!row) {
        const projectId = newId('p_');
        const at = Date.now();
        tx(db, () => {
          db.prepare('INSERT INTO projects (id, name, description, icon, owner_id, created_at) VALUES (?,?,?,?,?,?)').run(projectId, isHome ? 'Home' : folderName(root), '', 'code-xml', user.id, at);
          db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)').run(projectId, user.id, 'Owner', at);
          db.prepare('INSERT INTO folder_links (project_id, owner_id, path, created_at, single) VALUES (?,?,?,?,?)').run(projectId, user.id, root, at, single ? 1 : 0);
        });
        row = { projectId, ownerId: user.id, path: root, single };
      }
      const link = links.get(row.projectId) ?? start(row);
      if (single) link.dirty.add(file);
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
      open: async (user, absPath, file) => {
        if (!enabled) throw new HttpError(403, 'Folders are only available in the desktop app on this computer.');
        return open(user, absPath, file);
      },
      active: () => [...links.keys()], // project ids whose folder is being watched
      // For the run module: the folder a project is linked to (null when none), and what the disk holds at a path.
      linkRoot: (projectId) => linkRow(projectId)?.path ?? null,
      // Notebooks and the debugger run a file of a folder on This computer: its absolute path, or null (no folder, not a
      // plain file there, or a link on the way). Only the desktop app in local mode has folders.
      localFile: async (projectId, rel) => {
        const root = enabled ? linkRow(projectId)?.path : null;
        if (!root || typeof rel !== 'string' || !legal(rel) || ignoredPath(rel)) return null;
        const loc = await locate(root, rel).catch(() => ({ skip: 'bad' }));
        return !loc.skip && loc.st?.isFile() ? { root, abs: loc.abs } : null;
      },
      // `checkpoint` in Kiln's terminal: Review compares with what the folder holds now. Null when the project has no folder.
      checkpoint: async (projectId) => {
        const row = linkRow(projectId);
        if (!row || !enabled) return null;
        const r = await review.setMode(projectId, 'checkpoint');
        ctx.hub.toUser(row.ownerId, { t: 'folder.review', projectId, mode: r.mode });
        return r;
      },
      diskState: async (projectId, path) => {
        const row = linkRow(projectId);
        const raw = row ? await readRaw(row.path, path).catch(() => ({ skip: 'unreadable' })) : { skip: 'no folder' };
        if (raw === null) return { kind: 'missing', sha: null };
        if (raw.skip) return { kind: 'unsafe', sha: null };
        const text = textOf(raw.buf);
        return text === null ? { kind: 'binary', sha: shaBytes(raw.buf) } : { kind: 'text', sha: sha(text) };
      },
      // A run's binary file goes to the folder. It replaces the file only when the disk still holds what the run started with
      // (startSha, null for a file that did not exist); otherwise it is saved as "name (from run).ext". Returns { path, copied }.
      keepBinary: async (projectId, path, bytes, startSha = null) => {
        const row = linkRow(projectId);
        if (!row) throw new Error('This project has no folder linked.');
        const raw = await readRaw(row.path, path);
        const same = raw && !raw.skip ? startSha !== null && shaBytes(raw.buf) === startSha : raw === null && startSha === null;
        const target = same ? path : await copyNameFor(row.path, path, 'from run');
        await writeBytes(row.path, target, bytes, same && raw ? raw.mode : null);
        return { path: target, copied: target !== path };
      },
      // Writes what is pending to the disk now (a run's text files), and reports what is still not written.
      saveNow: async (projectId) => {
        const row = linkRow(projectId);
        if (!row) throw new HttpError(404, 'Not a linked folder');
        const link = await ensure(row);
        return enqueue(link, () => { clearTimeout(link.timer); link.timer = null; link.firstAt = 0; return runSync(link); });
      },
      // Binary files of the linked folder, copied into a run's work folder so the program can read them. Text the project
      // already has is not copied again. Left out, without a line: links, files over 50 MB, and anything past the run's limits.
      binariesFor: async (projectId, textPaths) => {
        const out = { files: [], shas: new Map() };
        const row = linkRow(projectId);
        if (!row || row.single) return out;
        const { paths } = await walkFiles(row.path);
        let total = 0;
        for (const rel of paths) {
          if (out.files.length >= RUN_FILE_LIMIT) break;
          if (textPaths.has(rel) || isUntitled(rel) || !legal(rel)) continue;
          const raw = await readRaw(row.path, rel).catch(() => null);
          if (!raw || raw.skip || total + raw.buf.length > RUN_TOTAL_LIMIT) continue;
          total += raw.buf.length;
          out.files.push({ path: rel, bytes: raw.buf });
          out.shas.set(rel, shaBytes(raw.buf));
        }
        return out;
      },
    };

    if (enabled) {
      router.post('/api/folder/open', ({ body, user }) => open(user, body?.path, body?.file));
      router.get('/api/folder/:projectId', async ({ params, user }) => {
        const row = ownLink(params.projectId, user);
        const link = await ensure(row); // the page asks when a linked project opens, so its folder is watched from then on
        return { projectId: params.projectId, path: row.path, notices: [...link.notices], errors: errorsOf(link), files: [...link.others.values()] };
      });
      // The bytes of one picture listed for this folder. Other files never leave the server.
      router.get('/api/folder/:projectId/picture', async ({ params, query, user, res }) => {
        const row = ownLink(params.projectId, user);
        const link = await ensure(row);
        const path = query.path;
        if (link.others.get(path)?.kind !== 'picture') throw new HttpError(404, 'Not a picture in this folder');
        const raw = await readRaw(row.path, path);
        if (raw?.skip === 'too-large') throw new HttpError(413, 'The picture is over 50 MB, so Kiln does not show it.');
        if (!raw || raw.skip) throw new HttpError(404, 'The picture is not there now');
        res.writeHead(200, { 'content-type': pictureType(path), 'content-length': raw.buf.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(raw.buf);
      });
      router.post('/api/folder/:projectId/save', async ({ params, body, user }) => {
        requireRole(db, params.projectId, user.id, 'Editor');
        const row = linkRow(params.projectId);
        if (!row) throw new HttpError(404, 'Not a linked folder');
        const { path, sha: want } = body ?? {};
        if (typeof path !== 'string' || typeof want !== 'string' || !/^[0-9a-f]{64}$/.test(want)) throw new HttpError(400, 'Send the path of the open file and the hash of its text.');
        if (isUntitled(path)) throw new HttpError(400, 'An unnamed tab is not saved to a folder. Use Save As.');
        const link = await ensure(row);
        if (!(await waitForText(link, path, want))) {
          return { ok: false, errors: [{ path, message: 'Kiln has not received the latest text of this file yet, so it was not saved. Save again.' }], notices: [...link.notices] };
        }
        const result = await enqueue(link, () => { clearTimeout(link.timer); link.timer = null; link.firstAt = 0; return runSync(link); });
        return { ...result, notices: [...link.notices] };
      });
      // Review (review.js): the changed files, one file's two texts, Accept, and the mode (outside, checkpoint, head).
      const reviewOf = async (params, user, role) => {
        if (role) requireRole(db, params.projectId, user.id, role);
        const row = ownLink(params.projectId, user);
        await ensure(row);
        return row.projectId;
      };
      router.get('/api/folder/:projectId/review', async ({ params, user }) => review.list(await reviewOf(params, user)));
      router.get('/api/folder/:projectId/review/file', async ({ params, query, user }) => review.file(await reviewOf(params, user), query.path));
      router.post('/api/folder/:projectId/review/accept', async ({ params, body, user }) => {
        review.accept(await reviewOf(params, user, 'Editor'), body?.path, body?.base ?? null);
        return { ok: true };
      });
      router.post('/api/folder/:projectId/review/mode', async ({ params, body, user }) => review.setMode(await reviewOf(params, user, 'Editor'), body?.mode));
      // Git (git.js): history, branches, switch branch, revert a commit, undo the last unpushed commit. The folder watcher loads what git changes.
      router.get('/api/folder/:projectId/git', async ({ params, user }) => git.info(await reviewOf(params, user)));
      router.post('/api/folder/:projectId/git/revert', async ({ params, body, user }) => git.revert(await reviewOf(params, user, 'Editor'), body?.sha));
      router.post('/api/folder/:projectId/git/undo-last', async ({ params, body, user }) => git.undoLast(await reviewOf(params, user, 'Editor'), body?.sha, body?.confirmed));
      // API tester (apitester.js): send one request from this computer; saved requests per project.
      router.post('/api/folder/:projectId/http/send', async ({ params, body, user }) => { await reviewOf(params, user, 'Editor'); return sendRequest(body); });
      router.get('/api/folder/:projectId/http/requests', async ({ params, user }) => savedRequests.list(await reviewOf(params, user)));
      router.post('/api/folder/:projectId/http/requests', async ({ params, body, user }) => savedRequests.save(await reviewOf(params, user, 'Editor'), body));
      router.post('/api/folder/:projectId/http/requests/delete', async ({ params, body, user }) => savedRequests.remove(await reviewOf(params, user, 'Editor'), body?.name));
      router.post('/api/folder/:projectId/git/switch', async ({ params, body, user }) => git.switchBranch(await reviewOf(params, user, 'Editor'), body?.branch));
      // Projects deleted here stop their watchers; the rows go with them (ON DELETE CASCADE).
      ctx.services.projects?.onProjectDeleted((projectId) => { const link = links.get(projectId); if (link) stopLink(link); });
      // A folder starts being watched when its project document is first loaded (opened, or edited by a connection).
      // Nothing is started at boot, so an old folder that nobody opens is never walked or watched.
      const startById = async (projectId) => { const row = linkRow(projectId); if (row) await ensure(row); };
      ctx.services.sync.onDocLoad((name) => {
        if (closing || !name.startsWith('project:')) return;
        setImmediate(() => startById(name.slice('project:'.length)).catch((e) => log('warn', 'folder link did not start', e.message)));
      });
    }

    let closing = false;
    closers.set(ctx, async () => {
      closing = true;
      const running = [...links.values()];
      for (const link of running) stopLink(link);
      await Promise.allSettled(running.map((link) => link.queue));
    });
  },

  close(ctx) { return closers.get(ctx)?.(); },
};
