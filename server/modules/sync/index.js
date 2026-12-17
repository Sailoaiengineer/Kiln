// Module: sync. y-websocket compatible Yjs server on /yjs/<docName> plus in-process doc services for other modules.
// Doc names: project:<id> (files map of Y.Text) and scene:<id>. One in-memory Y.Doc per name, persisted to yjs_docs.
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { WebSocket, WebSocketServer } from 'ws';
import { HttpError } from '../../lib/http.js';
import { roleIn } from '../../lib/access.js';

const NAME_RE = /^(project|scene):[A-Za-z0-9_-]{1,64}$/;
const MAX_MSG = 2 * 1024 * 1024;
const PING_MS = 30_000;
const SAVE_DEBOUNCE_MS = 1000;
const SAVE_MAX_WAIT_MS = 10_000; // under constant editing, at most one save per 10 s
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

const closers = new WeakMap(); // ctx -> teardown, so several apps (tests) can run in one process

export default {
  name: 'sync',
  migrations: [{ id: 'sync-001', sql: 'CREATE TABLE yjs_docs (name TEXT PRIMARY KEY, state BLOB NOT NULL, updated_at INTEGER NOT NULL)' }],

  init(ctx) {
    const { db } = ctx;
    const rooms = new Map(); // name -> { name, doc, awareness, conns, dirtySince, saveTimer, unloadTimer, holdUntil }
    const loading = new Map(); // name -> load promise, so concurrent first loads share one
    const listeners = new Map(); // name -> Set<fn(update, origin)>
    const conns = new Set();
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG });

    const send = (conn, bytes) => { if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(bytes); };

    function persist(room) {
      clearTimeout(room.saveTimer); room.saveTimer = null;
      if (room.dirtySince === null) return true;
      try {
        db.prepare(UPSERT).run(room.name, Y.encodeStateAsUpdate(room.doc), Date.now());
        room.dirtySince = null;
        return true;
      } catch (e) { ctx.log('error', e); return false; }
    }

    function markDirty(room) {
      const now = Date.now();
      room.dirtySince ??= now;
      clearTimeout(room.saveTimer);
      const wait = Math.min(SAVE_DEBOUNCE_MS, room.dirtySince + SAVE_MAX_WAIT_MS - now);
      room.saveTimer = setTimeout(() => persist(room), Math.max(0, wait));
    }

    function unload(room) {
      if (!persist(room)) { room.unloadTimer = setTimeout(() => scheduleUnload(room), RETRY_MS); return; }
      rooms.delete(room.name); room.awareness.destroy(); room.doc.destroy();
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
          const doc = new Y.Doc();
          if (row) Y.applyUpdate(doc, row.state);
          const awareness = new awarenessProtocol.Awareness(doc);
          awareness.setLocalState(null); // the server holds no presence of its own
          const room = { name, doc, awareness, conns: new Set(), dirtySince: null, saveTimer: null, unloadTimer: null, holdUntil: 0 };
          // Relay awareness changes; a connection that changed a client's state owns it until it closes.
          awareness.on('update', ({ added, updated, removed }, origin) => {
            if (origin?.controlled) {
              for (const id of [...added, ...updated]) origin.controlled.add(id);
              for (const id of removed) origin.controlled.delete(id);
            }
            const msg = awarenessFrame(awareness, [...added, ...updated, ...removed]);
            for (const c of room.conns) if (c !== origin) send(c, msg);
          });
          doc.on('update', (update, origin) => {
            const msg = frame(MSG_SYNC, (e) => syncProtocol.writeUpdate(e, update));
            for (const c of room.conns) if (c !== origin) send(c, msg);
            markDirty(room);
            for (const fn of listeners.get(name) ?? []) {
              try { fn(update, origin); } catch (e) { ctx.log('error', e); }
            }
          });
          rooms.set(name, room);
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

    // Sync step 1 is answered for everyone; viewers' step 2 and updates are dropped, never applied or relayed.
    function receive(room, conn, data) {
      const role = roleIn(db, conn.projectId, conn.user.id);
      if (!role) return conn.ws.close(4403, 'Not a project member');
      const dec = decoding.createDecoder(data);
      try {
        const type = decoding.readVarUint(dec);
        if (type === MSG_SYNC) {
          const step = decoding.readVarUint(dec);
          if (step === 0) return send(conn, frame(MSG_SYNC, (e) => syncProtocol.readSyncStep1(dec, e, room.doc)));
          if (step > 2) throw new Error('unknown sync step');
          if (role !== 'Viewer') Y.applyUpdate(room.doc, decoding.readVarUint8Array(dec), conn);
        } else if (type === MSG_AWARENESS) {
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
      if (!roleIn(db, projectId, user.id)) return ws.close(4403, 'Not a project member');
      const conn = { ws, user, projectId, room: null, closed: false, alive: true, controlled: new Set() };
      conns.add(conn);
      ws.on('pong', () => { conn.alive = true; });
      const fail = (e) => { ctx.log('error', e); ws.close(1011, 'Internal error'); };
      // Messages are handled strictly in order, after the room has loaded.
      let chain = loadRoom(name).then((room) => { if (!conn.closed) join(room, conn); }).catch(fail);
      const queue = (fn) => { chain = chain.then(() => conn.room && fn(conn.room)).catch(fail); };
      ws.on('message', (data, isBinary) => { if (isBinary) queue((room) => receive(room, conn, data)); });
      ws.on('close', () => { conn.closed = true; conns.delete(conn); queue(() => leave(conn)); });
    }

    wss.on('error', (e) => ctx.log('warn', 'yjs server', e.message));
    ctx.onUpgrade('/yjs/', (req, socket, head, user, url) => wss.handleUpgrade(req, socket, head, (ws) => connect(ws, user, url)));

    const ping = setInterval(() => {
      for (const c of conns) {
        if (!c.alive) { c.ws.terminate(); continue; }
        c.alive = false; c.ws.ping();
      }
    }, PING_MS);

    ctx.services.sync = {
      getDoc,
      async getProjectFiles(projectId) {
        const doc = await getDoc(`project:${projectId}`);
        const files = new Map();
        for (const [path, t] of doc.getMap('files')) if (t instanceof Y.Text) files.set(path, t.toString());
        return files;
      },
      async writeFile(projectId, path, content) {
        checkPath(path);
        if (typeof content !== 'string') throw new HttpError(400, 'content must be a string');
        const doc = await getDoc(`project:${projectId}`);
        doc.transact(() => {
          const files = doc.getMap('files');
          const t = files.get(path);
          if (!(t instanceof Y.Text)) files.set(path, new Y.Text(content));
          else if (t.toString() !== content) { t.delete(0, t.length); t.insert(0, content); }
        }, 'server');
      },
      async deleteFile(projectId, path) {
        checkPath(path);
        const doc = await getDoc(`project:${projectId}`);
        doc.transact(() => doc.getMap('files').delete(path), 'server');
      },
      onDocUpdate(name, fn) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(fn);
        return () => listeners.get(name)?.delete(fn);
      },
      disconnectUser(projectId, userId) {
        for (const c of [...conns]) if (c.projectId === projectId && c.user.id === userId) c.ws.close(4403, 'Removed from project');
      },
    };

    closers.set(ctx, () => {
      clearInterval(ping);
      for (const c of conns) { c.room = null; c.ws.terminate(); }
      conns.clear();
      for (const room of rooms.values()) {
        persist(room); clearTimeout(room.unloadTimer);
        room.awareness.destroy(); room.doc.destroy();
      }
      rooms.clear();
    });
  },

  close(ctx) { closers.get(ctx)?.(); closers.delete(ctx); },
};
