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
// One paste, or everything typed offline, is one Yjs update, and a refused one stops the client's sync for good.
const MAX_MSG = 16 * 1024 * 1024;
const ROLE_TTL_MS = 5000; // a socket's cached role is re-read this often; projects calls roleChanged() at once on a change
const RATE = { windowMs: 1000, max: 100 }; // Yjs and awareness frames per socket per second (awareness bursts are normal)
const AWARENESS_FLUSH_MS = 50; // awareness changes in one window go to each client as one frame
const MAX_DOC_TEXT = 50 * 1024 * 1024; // stored state bytes per doc (encodeStateAsUpdate), enforced in applyEdit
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
const addsBadFileKey = (structs) => structs.some((s) => s.parent === 'files' && s.parentSub != null && !validPath(s.parentSub));
const MAX_FILES = 2000; // same as GitHub import and Run

// Index of the first struct that ends after clock (structs are sorted by clock and do not overlap).
const lowerBound = (structs, clock) => {
  let lo = 0; let hi = structs.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; const s = structs[mid]; if (s.id.clock + s.length <= clock) lo = mid + 1; else hi = mid; }
  return lo;
};
const structAt = (structs, clock) => { if (!structs) return null; const s = structs[lowerBound(structs, clock)]; return s && s.id.clock <= clock ? s : null; };

// Upper bound on the bytes an update adds to the stored state (encodeStateAsUpdate length). The update's own bytes
// hold its items and delete set. Integrating a struct can split one existing item (an origin or rightOrigin inside it,
// one extra item header of at most ~32 bytes) and start a client run (one run header of at most ~16 bytes); a delete
// range can split two items. Checked by the fuzz test in sync.test.js.
const STRUCT_ALLOWANCE = 80;
const RANGE_ALLOWANCE = 64;
export function growthOf(update, dec) {
  let ranges = 0;
  for (const r of dec.ds.clients.values()) ranges += r.length;
  return update.byteLength + STRUCT_ALLOWANCE * dec.structs.length + RANGE_ALLOWANCE * ranges;
}

// Lower bound on the bytes a delete set frees: GC keeps a deleted text item as its length, so its utf8 bytes go.
// Only ContentString items count, each once (ranges may overlap), and the walk stops after WALK_BUDGET items:
// the rest is simply not credited, and the exact measure in applyEdit covers it.
const WALK_BUDGET = 10_000;
export function freedBytes(doc, ds) {
  if (!doc.gc) return 0;
  let freed = 0; let budget = WALK_BUDGET;
  for (const [client, ranges] of ds.clients) {
    const structs = doc.store.clients.get(client);
    if (!structs) continue;
    ranges.sort((a, b) => a.clock - b.clock);
    let done = 0;
    for (const { clock, len } of ranges) {
      const from = Math.max(clock, done); const end = clock + len;
      if (from >= end) continue;
      done = end;
      for (let i = lowerBound(structs, from); i < structs.length && structs[i].id.clock < end; i++) {
        if (--budget < 0) return freed;
        const s = structs[i];
        if (!(s instanceof Y.Item) || s.deleted || s.keep || !(s.content instanceof Y.ContentString)) continue;
        const a = Math.max(from, s.id.clock) - s.id.clock; const b = Math.min(end, s.id.clock + s.length) - s.id.clock;
        if (b > a) freed += Buffer.byteLength(s.content.str.slice(a, b));
      }
    }
  }
  return freed;
}

// Items Yjs holds back in store.pendingStructs (a V2 update) until a missing clock or origin arrives.
export const pendingItemCount = (doc) => (doc.store.pendingStructs ? Y.decodeUpdateV2(doc.store.pendingStructs.update).structs.filter((s) => s instanceof Y.Item).length : 0);
// How many items of an update are still pending after it was applied (their start clock is not in the store).
export const unintegrated = (doc, structs) => structs.reduce((n, s) => n + (s instanceof Y.Item && !structAt(doc.store.clients.get(s.id.client), s.id.clock) ? 1 : 0), 0);

// Upper bound on how many keys of the `files` map an update makes live. A new key carries its name on the wire
// (origin-less item); an overwrite or re-add does not, so its origin is followed to the item that holds the key.
// An origin not in the doc yet counts as one key. Pending items that unlock later are counted by room.pendingItems.
export function newFileKeys(doc, files, structs) {
  const local = new Map(); // client -> this update's structs, sorted by clock
  for (const s of structs) { const a = local.get(s.id.client); if (a) a.push(s); else local.set(s.id.client, [s]); }
  for (const a of local.values()) a.sort((x, y) => x.id.clock - y.id.clock);
  const memo = new Map(); // struct -> key, null (not a file entry) or undefined (unknown)
  const keyOf = (first) => {
    const chain = [];
    let s = first; let key;
    for (;;) {
      if (memo.has(s)) { key = memo.get(s); break; }
      if (!(s instanceof Y.Item)) { key = null; break; }
      if (s.parent !== null) { key = s.parent === 'files' ? s.parentSub : null; break; }
      if (!s.origin) { key = null; break; }
      memo.set(s, undefined); chain.push(s); // set first: a cycle inside the update stays unknown
      const o = s.origin;
      const inUpdate = structAt(local.get(o.client), o.clock);
      if (inUpdate) { s = inUpdate; continue; }
      const inDoc = structAt(doc.store.clients.get(o.client), o.clock);
      if (!inDoc) { key = undefined; break; }
      key = inDoc instanceof Y.Item && inDoc.parent === files ? inDoc.parentSub : null;
      break;
    }
    for (const c of chain) memo.set(c, key);
    return key;
  };
  const keys = new Set(); let unknown = 0;
  for (const s of structs) {
    const k = keyOf(s);
    if (k === undefined) unknown++;
    else if (k !== null && !files.has(k)) keys.add(k);
  }
  return keys.size + unknown;
}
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
    const byUser = new Map(); // user id -> Set<conn>, so per-user lookups do not scan every socket
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG });
    const heartbeat = createHeartbeat({ pingMs: lim.pingMs });
    const rate = createLimiter(lim.rate); // keyed by connection id
    let seq = 0;
    // Prepared once: lib/access.js roleIn prepares its SQL on every call, which costs about 5x a cached statement per frame.
    const roleStmt = db.prepare('SELECT role FROM members WHERE project_id = ? AND user_id = ?');
    const roleOf = (projectId, userId) => roleStmt.get(projectId, userId)?.role ?? null;

    // The first full copy of a big project can exceed maxBuffered by itself, so it does not count while it is on its way.
    // Frames for one socket within one turn of the event loop go out in one write: at a few thousand people online the
    // system call per frame, not the Yjs work, was most of the server's time. Nothing waits longer than the current turn.
    const corked = new Set();
    let uncorkQueued = false;
    const uncorkAll = () => { uncorkQueued = false; for (const s of corked) s.uncork(); corked.clear(); };
    const send = (conn, bytes) => {
      if (conn.initial && conn.ws.bufferedAmount <= lim.maxBuffered) conn.initial = 0;
      const sock = conn.ws._socket; // ws has no public cork; its socket is a plain net.Socket
      if (sock && !corked.has(sock)) {
        sock.cork(); corked.add(sock);
        if (!uncorkQueued) { uncorkQueued = true; setImmediate(uncorkAll); }
      }
      return sendBounded(conn.ws, bytes, lim.maxBuffered + conn.initial);
    };
    // One timer for every room's awareness, so each socket gets its presence changes in the same turn (and write) as the rest.
    const awareDue = new Set();
    let awareTick = null;
    const flushDueAwareness = () => { awareTick = null; const due = [...awareDue]; awareDue.clear(); for (const room of due) flushAwareness(room); };
    const projectStmt = db.prepare('SELECT 1 FROM projects WHERE id = ?');
    const projectGone = (name) => !projectStmt.get(name.slice(name.indexOf(':') + 1));

    function persist(room) {
      clearTimeout(room.saveTimer); room.saveTimer = null;
      if (room.dirtySince === null) return true;
      try {
        if (projectGone(room.name)) { room.dirtySince = null; return true; } // a late writer must not bring a deleted project back
        const state = Y.encodeStateAsUpdate(room.doc);
        db.prepare(UPSERT).run(room.name, state, Date.now());
        room.bytes = state.byteLength; room.exact = true;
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
      if (rooms.get(room.name) !== room) return; // unloaded or dropped since it was due
      const ids = [...room.awarePending]; room.awarePending.clear();
      if (!ids.length || !room.conns.size) return;
      const msg = awarenessFrame(room.awareness, ids);
      for (const c of room.conns) send(c, msg);
    }

    function unload(room) {
      if (!persist(room)) { room.unloadTimer = setTimeout(() => scheduleUnload(room), RETRY_MS); return; }
      runHooks(docHooks.unload, room.name, room.doc);
      rooms.delete(room.name); awareDue.delete(room); room.awareness.destroy(); room.doc.destroy();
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
          // bytes bounds the stored state from above; exact says it equals the state's size (see applyEdit).
          const room = { name, doc, bytes: Y.encodeStateAsUpdate(doc).byteLength, exact: true, applying: false, pendingItems: pendingItemCount(doc), awareness, conns: new Set(), dirtySince: null, saveTimer: null, unloadTimer: null, holdUntil: 0, awarePending: new Set() };
          // Relay awareness changes; a connection that changed a client's state owns it until it closes.
          awareness.on('update', ({ added, updated, removed }, origin) => {
            if (origin?.controlled) {
              for (const id of [...added, ...updated]) origin.controlled.add(id);
              for (const id of removed) origin.controlled.delete(id);
            }
            for (const id of [...added, ...updated, ...removed]) room.awarePending.add(id);
            awareDue.add(room);
            awareTick ??= setTimeout(flushDueAwareness, AWARENESS_FLUSH_MS);
          });
          doc.on('update', (update, origin) => {
            // Client updates are charged in applyEdit (it also sees pending structs, which emit no update event).
            if (!room.applying) { room.bytes += growthOf(update, Y.decodeUpdate(update)); room.exact = false; }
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
    // The stored state is never measured per edit: room.bytes is an upper bound on it (growthOf adds, freedBytes
    // subtracts only what GC surely frees), so an update is accepted while the bound stays under the cap. Only when the
    // bound says the cap may be crossed is the state measured once (room.exact), and the update is refused if the exact
    // size plus its growth still crosses. So a delete on a full doc is allowed when it frees the bytes it adds, and
    // a delete that only adds range overhead is refused, as it would grow the stored state past the cap.
    function applyEdit(room, conn, update) {
      if (conn.refused) return;
      const dec = Y.decodeUpdate(update);
      const refuse = () => { conn.refused = true; return conn.ws.close(1009, 'Document size or file count exceeded'); };
      const files = room.name.startsWith('project:') ? room.doc.getMap('files') : null;
      // pendingItems: an update can unlock items that arrived earlier, so they count too (an upper bound while any are pending).
      if (files && files.size + newFileKeys(room.doc, files, dec.structs) + room.pendingItems > MAX_FILES) return refuse();
      const delta = growthOf(update, dec) - freedBytes(room.doc, dec.ds);
      if (room.bytes + delta > lim.maxDocText) {
        if (!room.exact) { room.bytes = Y.encodeStateAsUpdate(room.doc).byteLength; room.exact = true; }
        if (room.bytes + delta > lim.maxDocText) return refuse();
      }
      if (addsBadFileKey(dec.structs)) { conn.refused = true; return conn.ws.close(1003, 'Invalid file path'); }
      room.bytes += delta; room.exact = false;
      room.applying = true; // the doc 'update' listener would charge this update a second time
      try { Y.applyUpdate(room.doc, update, conn); } finally { room.applying = false; }
      if (files) room.pendingItems = room.doc.store.pendingStructs ? room.pendingItems + unintegrated(room.doc, dec.structs) : 0;
    }

    // Sync step 1 is answered for everyone; viewers' step 2 and updates are dropped, never applied or relayed.
    // The role is cached on the socket: reading it from SQLite on every frame was the biggest per-frame cost at scale.
    const roleFor = (conn) => {
      if (Date.now() - conn.roleAt > ROLE_TTL_MS) { conn.role = roleOf(conn.projectId, conn.user.id); conn.roleAt = Date.now(); }
      return conn.role;
    };

    function receive(room, conn, data) {
      const role = roleFor(conn);
      if (!role) return conn.ws.close(4403, 'Not a project member');
      const dec = decoding.createDecoder(data);
      try {
        const type = decoding.readVarUint(dec);
        if (type === MSG_SYNC) {
          const step = decoding.readVarUint(dec);
          if (step === 0) {
            const reply = frame(MSG_SYNC, (e) => syncProtocol.readSyncStep1(dec, e, room.doc));
            if (send(conn, reply)) conn.initial = reply.byteLength;
            return;
          }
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
      const role = roleOf(projectId, user.id);
      if (!role) return ws.close(4403, 'Not a project member');
      const mine = byUser.get(user.id) ?? new Set();
      if (mine.size >= 20) return ws.close(4408, 'Too many live connections');
      const conn = { ws, user, projectId, room: null, closed: false, controlled: new Set(), id: ++seq, initial: 0, role, roleAt: Date.now() };
      conns.add(conn); mine.add(conn); byUser.set(user.id, mine);
      heartbeat.track(ws);
      const fail = (e) => { ctx.log('error', e); ws.close(1011, 'Internal error'); };
      // Messages are handled strictly in order, after the room has loaded. Once it has and nothing is waiting, a message is
      // handled at once instead of through a promise per frame.
      let ready = false; let waiting = 0;
      let chain = loadRoom(name).then((room) => { if (!conn.closed) join(room, conn); ready = true; }).catch(fail);
      const queue = (fn) => {
        if (ready && !waiting) { try { if (conn.room) fn(conn.room); } catch (e) { fail(e); } return; }
        waiting++;
        chain = chain.then(() => conn.room && fn(conn.room)).catch(fail).finally(() => { waiting--; });
      };
      ws.on('message', (data, isBinary) => {
        if (!rate.take(conn.id)) return ws.close(1008, 'Rate limit exceeded');
        if (isBinary) queue((room) => receive(room, conn, data));
      });
      ws.on('close', () => {
        conn.closed = true; conns.delete(conn); rate.reset(conn.id);
        mine.delete(conn); if (!mine.size && byUser.get(user.id) === mine) byUser.delete(user.id);
        queue(() => leave(conn));
      });
    }

    wss.on('error', (e) => ctx.log('warn', 'yjs server', e.message));
    ctx.onUpgrade('/yjs/', (req, socket, head, user, url) => wss.handleUpgrade(req, socket, head, (ws) => connect(ws, user, url)));

    ctx.services.sync = {
      getDoc,
      loadedDocs: () => [...rooms.keys()],
      flush() { for (const room of rooms.values()) persist(room); }, // writes pending edits now (the in-page build, before it exports the database)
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
        for (const c of [...(byUser.get(userId) ?? [])]) if (c.projectId === projectId) c.ws.close(4403, 'Removed from project');
      },
      // A member's role changed: their open sockets read it again before their next frame.
      roleChanged(projectId, userId) {
        for (const c of byUser.get(userId) ?? []) if (c.projectId === projectId) c.roleAt = -Infinity;
      },
    };

    // Deleting a project deletes its documents too, loaded or stored.
    ctx.services.sync.dropProject = (projectId) => {
      for (const name of [`project:${projectId}`, `scene:${projectId}`]) {
        const room = rooms.get(name);
        if (room) {
          rooms.delete(name);
          for (const c of room.conns) c.room = null;
          for (const t of [room.saveTimer, room.unloadTimer]) clearTimeout(t);
          awareDue.delete(room);
          room.awareness.destroy(); room.doc.destroy();
        }
        db.prepare('DELETE FROM yjs_docs WHERE name = ?').run(name);
      }
    };

    closers.set(ctx, () => {
      heartbeat.close(); rate.close(); clearTimeout(awareTick); awareDue.clear();
      for (const c of conns) { c.room = null; c.ws.terminate(); }
      conns.clear(); byUser.clear();
      for (const room of rooms.values()) {
        persist(room); clearTimeout(room.unloadTimer);
        runHooks(docHooks.unload, room.name, room.doc);
        room.awareness.destroy(); room.doc.destroy();
      }
      rooms.clear();
    });
  },

  close(ctx) { closers.get(ctx)?.(); closers.delete(ctx); },
};
