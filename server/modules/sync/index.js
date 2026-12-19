// Module: sync. y-websocket compatible Yjs server on /yjs/<docName> plus in-process doc services for other modules.
// Doc names: project:<id> (files map of Y.Text) and scene:<id>. One in-memory Y.Doc per name, persisted to yjs_docs.
import { projectFiles } from '../../lib/project-files.js';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { WebSocketServer } from 'ws';
import { HttpError } from '../../lib/http.js';
import { WS_LIMITS, createHeartbeat, sendBounded } from '../../lib/ws.js';
import { createLimiter } from '../../lib/ratelimit.js';

const NAME_RE = /^(project|scene):[A-Za-z0-9_-]{1,64}$/;
// Kept at 2 MB (not the /ws 1 MB): one pasted file is one Yjs update, and a rejected update would loop on reconnect.
const MAX_MSG = 2 * 1024 * 1024;
const RATE = { windowMs: 1000, max: 100 }; // Yjs and awareness frames per socket per second (awareness bursts are normal)
const AWARENESS_FLUSH_MS = 50; // awareness changes in one window go to each client as one frame
const MAX_DOC_TEXT = 50 * 1024 * 1024; // file text per project doc (UTF-16 units of content, plus update bytes checked before apply)
const SAVE_DEBOUNCE_MS = 500;
const SAVE_MAX_WAIT_MS = 5000; // under constant editing, at most one save per 5 s per doc
const HOLD_MS = 60_000; // getDoc keeps a doc in memory this long
const RETRY_MS = 5000; // retry an unload whose save failed
const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const UPSERT = `INSERT INTO yjs_docs (name, state, updated_at) VALUES (?,?,?)
  ON CONFLICT(name) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`;

const frame = (type, write) => { const enc = encoding.createEncoder(); encoding.writeVarUint(enc, type); write(enc); return encoding.toUint8Array(enc); };
const awarenessFrame = (awareness, ids) => frame(MSG_AWARENESS, (e) => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(awareness, ids)));
const checkPath = (path) => {
  if (typeof path !== 'string' || !path || path.length > 256 || path.startsWith('/') || /[\\\0]/.test(path)
    || path.split('/').some((p) => p === '' || p === '.' || p === '..')) throw new HttpError(400, 'Invalid file path');
};

const validPath = (p) => { try { checkPath(p); return true; } catch { return false; } };
// Keys of `files` that an update adds. Only an item with no origin carries its key on the wire, and a key is
// first added with no origin, so checking these covers every new key (overwrites reuse a key checked when added).
const addsBadFileKey = (update) => Y.decodeUpdate(update).structs.some((s) => s.parent === 'files' && s.parentSub != null && !validPath(s.parentSub));
const MAX_FILES = 2000; // same as GitHub import and Run
// Legacy project docs can hold keys the sandbox refuses. Rebuild from the valid files only: the deleted items are gone,
// so no later update can point at them to re-add a bad key.
function rebuildWithoutBadKeys(doc) {
  const files = doc.getMap('files');
  if (![...files.keys()].some((p) => !validPath(p))) return null;
  const fresh = new Y.Doc();
  const out = fresh.getMap('files');
  for (const [p, v] of projectFiles(doc)) if (validPath(p) && v instanceof Y.Text) out.set(p, new Y.Text(v.toString()));
  return fresh;
}

const closers = new WeakMap(); // ctx -> teardown, so several apps (tests) can run in one process

export default {
  name: 'sync',
  migrations: [{ id: 'sync-001', sql: 'CREATE TABLE yjs_docs (name TEXT PRIMARY KEY, state BLOB NOT NULL, updated_at INTEGER NOT NULL)' }],

  init(ctx) {
    const { db } = ctx;
    // ctx.config.realtime optionally overrides the socket limits (tests use short ping and small buffers).
    const lim = { pingMs: WS_LIMITS.pingMs, maxBuffered: WS_LIMITS.maxBuffered, rate: RATE, maxDocText: MAX_DOC_TEXT, ...ctx.config.realtime };
    const rooms = new Map(); // name -> { name, doc, awareness, conns, dirtySince, saveTimer, unloadTimer, holdUntil }
    const loading = new Map(); // name -> load promise, so concurrent first loads share one
    const listeners = new Map(); // name -> Set<fn(update, origin)>
    const docHooks = { load: new Set(), unload: new Set() }; // fn(name, doc), before a doc is destroyed (history flushes here)
    const runHooks = (set, name, doc) => { for (const fn of set) { try { fn(name, doc); } catch (e) { ctx.log('error', e); } } };
    const conns = new Set();
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG });
    const heartbeat = createHeartbeat({ pingMs: lim.pingMs });
    const rate = createLimiter(lim.rate); // keyed by connection id
    let seq = 0;
    // Prepared once: lib/access.js roleIn prepares its SQL on every call, which costs about 5x a cached statement per frame.
    const roleStmt = db.prepare('SELECT role FROM members WHERE project_id = ? AND user_id = ?');
    const roleOf = (projectId, userId) => roleStmt.get(projectId, userId)?.role ?? null;

    const send = (conn, bytes) => sendBounded(conn.ws, bytes, lim.maxBuffered);

    function persist(room) {
      clearTimeout(room.saveTimer); room.saveTimer = null;
      if (room.dirtySince === null) return true;
      try {
        const state = Y.encodeStateAsUpdate(room.doc);
        db.prepare(UPSERT).run(room.name, state, Date.now());
        room.bytes = state.byteLength;
        room.dirtySince = null;
        return true;
      } catch (e) { ctx.log('error', e); return false; }
    }

    function markDirty(room) {
      const now = Date.now();
      room.dirtySince ??= now;
      clearTimeout(room.saveTimer);
      const wait = Math.min(SAVE_DEBOUNCE_MS, room.dirtySince + SAVE_MAX_WAIT_MS - now);
      function save() {
        if (!persist(room) && rooms.get(room.name) === room) room.saveTimer = setTimeout(save, RETRY_MS);
      }
      room.saveTimer = setTimeout(save, Math.max(0, wait));
    }

    // Echoing a client its own state is harmless: y-protocols ignores a state whose clock it already has.
    function flushAwareness(room) {
      room.awareTimer = null;
      const ids = [...room.awarePending]; room.awarePending.clear();
      if (!ids.length || !room.conns.size) return;
      const msg = awarenessFrame(room.awareness, ids);
      for (const c of room.conns) send(c, msg);
    }

    function unload(room) {
      if (!persist(room)) { room.unloadTimer = setTimeout(() => scheduleUnload(room), RETRY_MS); return; }
      runHooks(docHooks.unload, room.name, room.doc);
      rooms.delete(room.name); clearTimeout(room.awareTimer); room.awareness.destroy(); room.doc.destroy();
    }

    function scheduleUnload(room) {
      clearTimeout(room.unloadTimer); room.unloadTimer = null;
      if (room.conns.size) return;
      const wait = room.holdUntil - Date.now();
      if (wait > 0) room.unloadTimer = setTimeout(() => scheduleUnload(room), wait);
      else unload(room);
    }

    function loadRoom(name) {
      const hit = rooms.get(name);
      if (hit) return Promise.resolve(hit);
      if (!loading.has(name)) {
        loading.set(name, (async () => {
          const row = db.prepare('SELECT state FROM yjs_docs WHERE name = ?').get(name);
          let doc = new Y.Doc();
          if (row) Y.applyUpdate(doc, row.state);
          const repaired = name.startsWith('project:') ? rebuildWithoutBadKeys(doc) : null;
          if (repaired) doc = repaired;
          const awareness = new awarenessProtocol.Awareness(doc);
          awareness.setLocalState(null); // the server holds no presence of its own
          const room = { name, doc, bytes: Y.encodeStateAsUpdate(doc).byteLength, awareness, conns: new Set(), dirtySince: null, saveTimer: null, unloadTimer: null, holdUntil: 0, awarePending: new Set(), awareTimer: null };
          // Relay awareness changes; a connection that changed a client's state owns it until it closes.
          awareness.on('update', ({ added, updated, removed }, origin) => {
            if (origin?.controlled) {
              for (const id of [...added, ...updated]) origin.controlled.add(id);
              for (const id of removed) origin.controlled.delete(id);
            }
            for (const id of [...added, ...updated, ...removed]) room.awarePending.add(id);
            room.awareTimer ??= setTimeout(() => flushAwareness(room), AWARENESS_FLUSH_MS);
          });
          doc.on('update', (update, origin) => {
            room.bytes += update.byteLength;
            const msg = frame(MSG_SYNC, (e) => syncProtocol.writeUpdate(e, update));
            for (const c of room.conns) if (c !== origin) send(c, msg);
            markDirty(room);
            for (const fn of listeners.get(name) ?? []) {
              try { fn(update, origin); } catch (e) { ctx.log('error', e); }
            }
          });
          rooms.set(name, room);
          runHooks(docHooks.load, name, doc);
          if (repaired) markDirty(room);
          return room;
        })().finally(() => loading.delete(name)));
      }
      return loading.get(name);
    }

    async function getDoc(name) {
      const room = await loadRoom(name);
      room.holdUntil = Date.now() + HOLD_MS;
      scheduleUnload(room);
      return room.doc;
    }

    function join(room, conn) {
      room.conns.add(conn); conn.room = room;
      send(conn, frame(MSG_SYNC, (e) => syncProtocol.writeSyncStep1(e, room.doc)));
      const ids = [...room.awareness.getStates().keys()];
      if (ids.length) send(conn, awarenessFrame(room.awareness, ids));
    }

    function leave(conn) {
      const room = conn.room;
      conn.room = null; room.conns.delete(conn);
      awarenessProtocol.removeAwarenessStates(room.awareness, [...conn.controlled], conn);
      if (!room.conns.size) { persist(room); scheduleUnload(room); }
    }

    // Editors' updates are checked before they are applied, so a refused update is never stored or relayed.
    function applyEdit(room, conn, update) {
      if (conn.refused) return;
      // The last snapshot plus subsequent updates bounds all roots, including scenes.
      // Near a limit, evaluate on a disposable copy so deletes can still shrink a full doc.
      const files = room.name.startsWith('project:') ? room.doc.getMap('files') : null;
      if (room.bytes + update.byteLength > lim.maxDocText ||
          (files && files.size + Y.decodeUpdate(update).structs.length > MAX_FILES)) {
        const trial = new Y.Doc();
        try {
          Y.applyUpdate(trial, Y.encodeStateAsUpdate(room.doc));
          Y.applyUpdate(trial, update);
          if ((files && trial.getMap('files').size > MAX_FILES) || Y.encodeStateAsUpdate(trial).byteLength > lim.maxDocText) {
            conn.refused = true;
            return conn.ws.close(1009, 'Document size or file count exceeded');
          }
        } finally { trial.destroy(); }
      }
      if (addsBadFileKey(update)) { conn.refused = true; return conn.ws.close(1003, 'Invalid file path'); }
      Y.applyUpdate(room.doc, update, conn);
    }

    // Sync step 1 is answered for everyone; viewers' step 2 and updates are dropped, never applied or relayed.
    function receive(room, conn, data) {
      const role = roleOf(conn.projectId, conn.user.id);
      if (!role) return conn.ws.close(4403, 'Not a project member');
      const dec = decoding.createDecoder(data);
      try {
        const type = decoding.readVarUint(dec);
        if (type === MSG_SYNC) {
          const step = decoding.readVarUint(dec);
          if (step === 0) return send(conn, frame(MSG_SYNC, (e) => syncProtocol.readSyncStep1(dec, e, room.doc)));
          if (step > 2) throw new Error('unknown sync step');
          if (role !== 'Viewer') applyEdit(room, conn, decoding.readVarUint8Array(dec));
        } else if (type === MSG_AWARENESS) {
          if (data.byteLength > 8192) return conn.ws.close(1009, 'Presence too large');
          awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(dec), conn);
        }
      } catch { conn.ws.close(1003, 'Malformed message'); }
    }

    function connect(ws, user, url) {
      ws.on('error', (e) => ctx.log('warn', 'yjs socket', e.message));
      let name = '';
      try { name = decodeURIComponent(url.pathname.slice('/yjs/'.length)); } catch { /* keep '' */ }
      if (!NAME_RE.test(name)) return ws.close(4400, 'Bad document name');
      const projectId = name.slice(name.indexOf(':') + 1);
      if (!roleOf(projectId, user.id)) return ws.close(4403, 'Not a project member');
      if ([...conns].filter(c => c.user.id === user.id).length >= 20) return ws.close(4408, 'Too many live connections');
      const conn = { ws, user, projectId, room: null, closed: false, controlled: new Set(), id: ++seq };
      conns.add(conn);
      heartbeat.track(ws);
      const fail = (e) => { ctx.log('error', e); ws.close(1011, 'Internal error'); };
      // Messages are handled strictly in order, after the room has loaded.
      let chain = loadRoom(name).then((room) => { if (!conn.closed) join(room, conn); }).catch(fail);
      const queue = (fn) => { chain = chain.then(() => conn.room && fn(conn.room)).catch(fail); };
      ws.on('message', (data, isBinary) => {
        if (!rate.take(conn.id)) return ws.close(1008, 'Rate limit exceeded');
        if (isBinary) queue((room) => receive(room, conn, data));
      });
      ws.on('close', () => { conn.closed = true; conns.delete(conn); rate.reset(conn.id); queue(() => leave(conn)); });
    }

    wss.on('error', (e) => ctx.log('warn', 'yjs server', e.message));
    ctx.onUpgrade('/yjs/', (req, socket, head, user, url) => wss.handleUpgrade(req, socket, head, (ws) => connect(ws, user, url)));

    ctx.services.sync = {
      getDoc,
      loadedDocs: () => [...rooms.keys()],
      async previewFiles(projectId) {
        const files = projectFiles(await getDoc(`project:${projectId}`));
        return { keys: () => files.keys(), get: path => {
          const t = files.get(path);
          return t instanceof Y.Text ? t.toString() : undefined;
        } };
      },
      async getProjectFiles(projectId) {
        const doc = await getDoc(`project:${projectId}`);
        const files = new Map();
        for (const [path, t] of projectFiles(doc)) if (t instanceof Y.Text) files.set(path, t.toString());
        return files;
      },
      async writeFile(projectId, path, content) {
        checkPath(path);
        if (typeof content !== 'string') throw new HttpError(400, 'content must be a string');
        const doc = await getDoc(`project:${projectId}`);
        doc.transact(() => {
          const files = projectFiles(doc);
          const t = files.get(path);
          if (!(t instanceof Y.Text)) files.set(path, new Y.Text(content));
          else if (t.toString() !== content) { t.delete(0, t.length); t.insert(0, content); }
        }, 'server');
      },
      async deleteFile(projectId, path) {
        checkPath(path);
        const doc = await getDoc(`project:${projectId}`);
        doc.transact(() => projectFiles(doc).delete(path), 'server');
      },
      onDocUpdate(name, fn) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(fn);
        return () => listeners.get(name)?.delete(fn);
      },
      onDocLoad(fn) { docHooks.load.add(fn); },
      onDocUnload(fn) { docHooks.unload.add(fn); },
      disconnectUser(projectId, userId) {
        for (const c of [...conns]) if (c.projectId === projectId && c.user.id === userId) c.ws.close(4403, 'Removed from project');
      },
    };

    closers.set(ctx, () => {
      heartbeat.close(); rate.close();
      for (const c of conns) { c.room = null; c.ws.terminate(); }
      conns.clear();
      for (const room of rooms.values()) {
        persist(room); clearTimeout(room.unloadTimer); clearTimeout(room.awareTimer);
        runHooks(docHooks.unload, room.name, room.doc);
        room.awareness.destroy(); room.doc.destroy();
      }
      rooms.clear();
    });
  },

  close(ctx) { closers.get(ctx)?.(); closers.delete(ctx); },
};
