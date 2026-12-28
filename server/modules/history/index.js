// Module: history. Version history for project files, cut from the project Yjs doc. A file is recorded after 30 s without a
// change, at most 5 min after its first unrecorded change, on delete, on rename, on restore and when the doc unloads.
// While a project doc is loaded, each file keeps a string copy (shadow) that Yjs deltas are spliced into. Yjs drops a
// deleted file's content at once, so the shadow is the only way to record its last content.
import * as Y from 'yjs';
import { HttpError } from '../../lib/http.js';
import { tx } from '../../lib/db.js';
import { newId, requireRole } from '../../lib/access.js';
import { projectFiles, legal } from '../../lib/project-files.js';

const DAY = 86_400_000;
const DEFAULTS = {
  quietMs: 30_000, // recorded after this long without a change
  maxMs: 300_000, // and at most this long after the first unrecorded change, while the file keeps changing
  perPath: 50,
  maxAgeMs: 30 * DAY,
  budgetChars: 50 * 1024 * 1024, // content per project; oldest versions go first
};
const RETRY_MS = 5000; // a failed save is retried after this long
const SWEEP_MS = 3_600_000; // age retention also runs on its own, for projects that stop saving
const LIST_MAX = 100;
const VERSION_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const DOC_PREFIX = 'project:';

const closers = new WeakMap(); // ctx -> teardown, so several apps (tests) can run in one process
const isDup = (latest, content) => !!latest && latest.reason !== 'delete' && latest.content === content;
const authorOf = (origin) => (origin && typeof origin === 'object' && origin.user ? { id: origin.user.id, name: origin.user.name } : null);
// shortcut: each keystroke splices the file's shadow string, which V8 flattens at O(file size), and every loaded file keeps a
// second copy in memory; move to an op log per file if projects with many MB of text feel slow.
const applyDelta = (s, delta) => {
  let out = s, at = 0;
  for (const op of delta) {
    if (op.retain !== undefined) at += op.retain;
    else if (op.insert !== undefined) { const ins = typeof op.insert === 'string' ? op.insert : ''; out = out.slice(0, at) + ins + out.slice(at); at += ins.length; }
    else if (op.delete !== undefined) out = out.slice(0, at) + out.slice(at + op.delete);
  }
  return out;
};

export default {
  name: 'history',
  migrations: [{ id: 'history-001', sql: `
    CREATE TABLE history_versions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      reason TEXT NOT NULL CHECK (reason IN ('edit','restore','delete','import')),
      size INTEGER NOT NULL,
      content TEXT NOT NULL,
      authors TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX history_versions_path ON history_versions (project_id, path, created_at);
    CREATE INDEX history_versions_project ON history_versions (project_id, created_at);
    CREATE INDEX history_versions_age ON history_versions (created_at);` }],

  init(ctx) {
    const { db } = ctx;
    const cfg = { ...DEFAULTS, ...ctx.config.history }; // tests shorten the timings through ctx.config.history
    const states = new Map(); // doc name -> { projectId, tracked: Map<Y.Text, entry>, dropped }
    const latestStmt = db.prepare('SELECT id, content, reason FROM history_versions WHERE project_id = ? AND path = ? ORDER BY created_at DESC, rowid DESC LIMIT 1');
    const insertStmt = db.prepare('INSERT INTO history_versions (id, project_id, path, created_at, reason, size, content, authors) VALUES (?,?,?,?,?,?,?,?)');
    const capStmt = db.prepare('DELETE FROM history_versions WHERE id IN (SELECT id FROM history_versions WHERE project_id = ? AND path = ? ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)');
    // The newest version of a live path is kept past the age limit, so an untouched file keeps a restore point;
    // a deleted file's last version expires with the rest.
    const ageStmt = db.prepare(`DELETE FROM history_versions WHERE created_at < ? AND (reason = 'delete' OR id != (SELECT h.id FROM history_versions h
      WHERE h.project_id = history_versions.project_id AND h.path = history_versions.path ORDER BY h.created_at DESC, h.rowid DESC LIMIT 1))`);
    const ageProjectStmt = db.prepare(`DELETE FROM history_versions WHERE project_id = ? AND created_at < ? AND (reason = 'delete' OR id != (SELECT h.id FROM history_versions h
      WHERE h.project_id = history_versions.project_id AND h.path = history_versions.path ORDER BY h.created_at DESC, h.rowid DESC LIMIT 1))`);
    const sizeStmt = db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM history_versions WHERE project_id = ?');
    const oldestStmt = db.prepare(`SELECT id, size FROM history_versions WHERE project_id = ? AND (reason = 'delete' OR id != (SELECT h.id FROM history_versions h
      WHERE h.project_id = history_versions.project_id AND h.path = history_versions.path ORDER BY h.created_at DESC, h.rowid DESC LIMIT 1)) ORDER BY created_at, rowid LIMIT 100`);
    const deleteStmt = db.prepare('DELETE FROM history_versions WHERE id = ?');
    const listStmt = db.prepare(`SELECT id, path, created_at AS createdAt, reason, size, authors FROM history_versions
      WHERE project_id = ? AND path = ? ORDER BY created_at DESC, rowid DESC LIMIT ${LIST_MAX}`);
    const latestPerPathStmt = db.prepare(`SELECT id, path, created_at AS createdAt FROM (SELECT id, path, created_at,
      ROW_NUMBER() OVER (PARTITION BY path ORDER BY created_at DESC, rowid DESC) AS rn FROM history_versions WHERE project_id = ?)
      WHERE rn = 1 ORDER BY created_at DESC`);
    const oneStmt = db.prepare('SELECT id, path, created_at AS createdAt, reason, size, authors, content FROM history_versions WHERE id = ? AND project_id = ?');
    const projectStmt = db.prepare('SELECT 1 FROM projects WHERE id = ?');
    const pathsStmt = db.prepare('SELECT DISTINCT path FROM history_versions WHERE project_id = ?');

    // Keeps at most perPath versions of a path, the project's age limit (the hourly sweep covers the rest: a global pass on
    // each save blocks the server), and the project's content budget (oldest first, sparing each live path's newest version).
    function retain(pid, path) {
      ageProjectStmt.run(pid, Date.now() - cfg.maxAgeMs);
      capStmt.run(pid, path, cfg.perPath);
      let total = sizeStmt.get(pid).n;
      while (total > cfg.budgetChars) {
        const old = oldestStmt.all(pid);
        if (!old.length) break;
        for (const r of old) { if (total <= cfg.budgetChars) break; deleteStmt.run(r.id); total -= r.size; }
      }
    }

    function save(pid, path, reason, content, authors) {
      const id = newId('v_');
      tx(db, () => {
        insertStmt.run(id, pid, path, Date.now(), reason, content.length, content, JSON.stringify(authors));
        retain(pid, path);
      });
      return id;
    }

    // A window is one run of unrecorded changes to a file. Its version is recorded when quiet, or at the max age.
    const drop = (e) => { clearTimeout(e.timer); e.timer = null; e.pending = null; };
    const arm = (st, e, wait) => { e.timer = setTimeout(() => due(st, e), Math.max(0, wait)); };
    function open(st, e, origin) {
      const now = Date.now();
      e.pending = { since: now, last: now, reason: null, authors: new Map() };
      touch(st, e, origin);
    }
    function touch(st, e, origin) {
      const p = e.pending;
      const now = Date.now();
      p.last = now;
      const who = authorOf(origin);
      if (who) { p.reason = 'edit'; if (!p.authors.has(who.id)) p.authors.set(who.id, who); }
      else p.reason ??= 'import';
      if (!e.timer) arm(st, e, Math.min(cfg.quietMs, p.since + cfg.maxMs - now));
    }
    function record(st, e) {
      const p = e.pending;
      if (!p) return;
      if (!isDup(latestStmt.get(st.projectId, e.path), e.shadow)) save(st.projectId, e.path, p.reason, e.shadow, [...p.authors.values()]);
      drop(e);
    }
    function due(st, e) {
      e.timer = null;
      const p = e.pending;
      if (!p || st.dropped) return;
      const at = Math.min(p.last + cfg.quietMs, p.since + cfg.maxMs);
      if (Date.now() < at) return arm(st, e, at - Date.now());
      try { record(st, e); } catch (err) { ctx.log('error', err); arm(st, e, RETRY_MS); }
    }

    // Yjs observers: one call per transaction on the files map. Text edits splice into the shadow; key events add, remove or rename.
    function changed(st, events, origin) {
      const files = st.files;
      for (const ev of events) {
        if (ev.target === files) {
          for (const [key, ch] of ev.changes.keys) {
            if (ch.oldValue instanceof Y.Text && st.tracked.has(ch.oldValue) && files.get(key) !== ch.oldValue) gone(st, ch.oldValue, origin);
            const t = files.get(key);
            if (t instanceof Y.Text && !st.tracked.has(t)) added(st, key, t, origin);
          }
        } else if (ev.target instanceof Y.Text) {
          const e = st.tracked.get(ev.target);
          if (!e) continue;
          const edited = !!ev.delta?.length;
          if (edited) e.shadow = applyDelta(e.shadow, ev.delta);
          if (ev.keysChanged?.has('kilnPath')) renamed(st, e, ev.target, origin);
          else if (edited) (e.pending ? touch(st, e, origin) : open(st, e, origin));
        }
      }
    }
    function added(st, key, t, origin) {
      const alias = t.getAttribute('kilnPath'); // same path rule as projectFiles
      const path = legal(alias) ? alias : key;
      if (!legal(path)) return;
      const e = { path, shadow: t.toString(), pending: null, timer: null };
      st.tracked.set(t, e);
      open(st, e, origin);
    }
    function gone(st, t, origin) {
      const e = st.tracked.get(t);
      st.tracked.delete(t);
      const authors = new Map(e.pending?.authors ?? []);
      const who = authorOf(origin);
      if (who) authors.set(who.id, who);
      drop(e);
      save(st.projectId, e.path, 'delete', e.shadow, [...authors.values()]);
    }
    // A rename keeps the same Y.Text, so the old path is recorded as deleted and the new path starts its own window.
    function renamed(st, e, t, origin) {
      const alias = t.getAttribute('kilnPath');
      if (!legal(alias) || alias === e.path) return;
      const who = authorOf(origin);
      drop(e);
      save(st.projectId, e.path, 'delete', e.shadow, who ? [who] : []);
      e.path = alias;
      open(st, e, origin);
    }

    function attach(name, doc) {
      if (!name.startsWith(DOC_PREFIX)) return;
      const projectId = name.slice(DOC_PREFIX.length);
      if (!projectStmt.get(projectId)) return; // a deleted project must not get versions back
      const st = { projectId, files: doc.getMap('files'), tracked: new Map(), dropped: false };
      const versioned = new Set(pathsStmt.all(projectId).map((r) => r.path));
      for (const [path, t] of projectFiles(doc)) {
        if (!(t instanceof Y.Text)) continue;
        const e = { path, shadow: t.toString(), pending: null, timer: null };
        st.tracked.set(t, e);
        if (!versioned.has(path)) open(st, e, null); // a file with no history yet is recorded as an import
      }
      st.files.observeDeep((events, tr) => {
        try { changed(st, events, tr.origin); } catch (e) { ctx.log('error', e); }
      });
      states.set(name, st);
    }

    // Records every pending window of a doc before the doc is destroyed (room unload or server shutdown).
    function flush(name) {
      const st = states.get(name);
      if (!st) return;
      states.delete(name);
      st.dropped = true;
      for (const e of st.tracked.values()) {
        if (!e.pending) continue;
        try { record(st, e); } catch (err) { ctx.log('error', err); }
        drop(e);
      }
    }

    const sync = ctx.services.sync;
    sync.onDocLoad((name, doc) => attach(name, doc));
    sync.onDocUnload((name) => flush(name));
    // Deleting a project cascades to its versions, so its pending windows are dropped, not written.
    ctx.services.projects?.onProjectDeleted?.((pid) => {
      for (const [name, st] of states) {
        if (st.projectId !== pid) continue;
        states.delete(name); st.dropped = true;
        for (const e of st.tracked.values()) drop(e);
      }
    });
    ageStmt.run(Date.now() - cfg.maxAgeMs);
    const sweep = setInterval(() => ageStmt.run(Date.now() - cfg.maxAgeMs), SWEEP_MS);
    sweep.unref();
    closers.set(ctx, () => {
      clearInterval(sweep);
      for (const [name, st] of states) { states.delete(name); st.dropped = true; for (const e of st.tracked.values()) drop(e); }
    });

    const stateOf = (pid) => states.get(DOC_PREFIX + pid);
    const entryAt = (pid, path) => { const st = stateOf(pid); if (!st) return null; for (const e of st.tracked.values()) if (e.path === path) return e; return null; };
    // Restore and delete drop the pending window once the content is recorded, so it is not recorded twice.
    const settle = (pid, path) => { const e = entryAt(pid, path); if (e) drop(e); };
    const pathOf = (v) => { if (typeof v !== 'string' || !legal(v)) throw new HttpError(400, 'Invalid file path'); return v; };
    const versionIdOf = (v) => { if (typeof v !== 'string' || !VERSION_ID_RE.test(v)) throw new HttpError(400, 'Invalid version id'); return v; };
    const parseAuthors = (v) => JSON.parse(v);
    const versionOf = (pid, id) => {
      const v = oneStmt.get(versionIdOf(id), pid);
      if (!v) throw new HttpError(404, 'Version not found');
      return { ...v, authors: parseAuthors(v.authors) };
    };
    ctx.services.history = {
      snapshot(pid, path, content, authors = [], reason = 'edit') {
        pathOf(path);
        const latest = latestStmt.get(pid, path);
        if (isDup(latest, content)) { settle(pid, path); return latest.id; }
        const id = save(pid, path, reason, content, authors);
        settle(pid, path);
        return id;
      },
      getVersion(pid, id) {
        return oneStmt.get(versionIdOf(id), pid) ?? null;
      },
    };
    const r = ctx.router;

    r.get('/api/projects/:projectId/history', ({ params, query, user }) => {
      requireRole(db, params.projectId, user.id, 'Viewer');
      const path = pathOf(query.path);
      const versions = listStmt.all(params.projectId, path).map((v) => ({ ...v, authors: parseAuthors(v.authors) }));
      return { versions };
    });

    r.get('/api/projects/:projectId/history/deleted', async ({ params, user }) => {
      requireRole(db, params.projectId, user.id, 'Viewer');
      const live = new Set((await ctx.services.sync.previewFiles(params.projectId)).keys());
      const files = [];
      for (const v of latestPerPathStmt.all(params.projectId)) {
        if (live.has(v.path)) continue;
        files.push({ path: v.path, deletedAt: v.createdAt, lastVersionId: v.id });
        if (files.length === LIST_MAX) break;
      }
      return { files };
    });

    r.get('/api/projects/:projectId/history/versions/:versionId', ({ params, user }) => {
      requireRole(db, params.projectId, user.id, 'Viewer');
      return versionOf(params.projectId, params.versionId);
    });

    // The live content is saved first (unless the latest version already holds it), so the restore can be undone.
    r.post('/api/projects/:projectId/history/versions/:versionId/restore', async ({ params, user }) => {
      const pid = params.projectId;
      requireRole(db, pid, user.id, 'Editor');
      const v = versionOf(pid, params.versionId);
      const { path } = v;
      const doc = await ctx.services.sync.getDoc(DOC_PREFIX + pid);
      const files = projectFiles(doc);
      const current = files.get(path);
      if (!(current instanceof Y.Text) && [...files.keys()].some((k) => k.startsWith(path + '/') || path.startsWith(k + '/'))) throw new HttpError(409, 'A file or folder occupies this path');
      // savedVersionId is the version holding the live content: a new restore version, or the latest one if it already matches.
      let savedVersionId = null;
      if (current instanceof Y.Text) {
        const text = current.toString();
        const latest = latestStmt.get(pid, path);
        if (isDup(latest, text)) savedVersionId = latest.id;
        else {
          const pending = entryAt(pid, path)?.pending?.authors ?? new Map();
          savedVersionId = save(pid, path, 'restore', text, [...pending.values()]);
          settle(pid, path);
        }
      }
      await ctx.services.sync.writeFile(pid, path, v.content);
      const restored = projectFiles(doc).get(path).toString();
      if (!isDup(latestStmt.get(pid, path), restored)) save(pid, path, 'restore', restored, [{ id: user.id, name: user.name }]);
      settle(pid, path);
      return { ok: true, path, savedVersionId };
    });
  },

  // Sync closes first and flushes every loaded doc through the unload hook, so only the sweep timer is left here.
  close(ctx) { closers.get(ctx)?.(); closers.delete(ctx); },
};
