// y-websocket style client: one WebSocket per Yjs document, shared by every caller that opens the same name.
// Wire format (y-websocket compatible): varuint type, 0 = sync (y-protocols/sync), 1 = awareness (y-protocols/awareness).
import * as Y from 'yjs';
import * as syncProto from 'y-protocols/sync';
import * as awarenessProto from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { wsUrl } from '../api.js';

const MSG_SYNC = 0, MSG_AWARENESS = 1;
const NO_ACCESS = 4403;
const BACKOFF_MIN = 500, BACKOFF_MAX = 10000;

const docs = new Map(); // name -> entry
let localUser = null;   // { id, name, color }, applied to every awareness, including ones opened later

const frame = (type, write) => { const enc = encoding.createEncoder(); encoding.writeVarUint(enc, type); write(enc); return encoding.toUint8Array(enc); };
const sendAwareness = (e, clients) => frame(MSG_AWARENESS, (enc) => encoding.writeVarUint8Array(enc, awarenessProto.encodeAwarenessUpdate(e.awareness, clients)));

function send(e, bytes) { if (e.socket?.readyState === WebSocket.OPEN) e.socket.send(bytes); } // dropped while offline; resync covers it

function setStatus(e, status) {
  if (e.status === status) return;
  e.status = status;
  for (const fn of e.listeners) fn(status);
}

function onMessage(e, data) {
  const dec = decoding.createDecoder(new Uint8Array(data));
  const type = decoding.readVarUint(dec);
  if (type === MSG_SYNC) {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    const step = syncProto.readSyncMessage(dec, enc, e.doc, e);
    if (step === syncProto.messageYjsSyncStep2) e.resolveSynced();
    if (encoding.length(enc) > 1) send(e, encoding.toUint8Array(enc));
    // Our answer to the server's step 1 carries every local change it lacks, so nothing is left unsent.
    if (step === syncProto.messageYjsSyncStep1 && e.socket?.readyState === WebSocket.OPEN) {
      e.unsent = false;
      if (e.draining) finish(e);
    }
  } else if (type === MSG_AWARENESS) {
    awarenessProto.applyAwarenessUpdate(e.awareness, decoding.readVarUint8Array(dec), e);
  }
}

function connect(e) {
  if (e.closed) return;
  setStatus(e, 'connecting');
  const ws = new WebSocket(wsUrl('/yjs/' + e.name));
  e.socket = ws;
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    e.backoff = BACKOFF_MIN;
    setStatus(e, 'connected');
    send(e, frame(MSG_SYNC, (enc) => syncProto.writeSyncStep1(enc, e.doc)));
    if (e.awareness.getLocalState() !== null) send(e, sendAwareness(e, [e.awareness.clientID]));
  };
  ws.onmessage = (ev) => onMessage(e, ev.data);
  ws.onclose = (ev) => {
    if (e.socket === ws) e.socket = null;
    if (e.closed) return;
    if ([NO_ACCESS, 1003, 1009, 4408].includes(ev.code)) e.resolveSynced(false);
    if ([1003, 1009, 4408].includes(ev.code)) { setStatus(e, 'rejected'); if (e.draining) finish(e); return; }
    if (ev.code === NO_ACCESS) { setStatus(e, 'denied'); if (e.draining) finish(e); return; } // not a member: do not retry
    setStatus(e, 'offline');
    e.timer = setTimeout(() => connect(e), e.backoff);
    e.backoff = Math.min(e.backoff * 2, BACKOFF_MAX);
  };
}

function open(name) {
  const doc = new Y.Doc();
  const awareness = new awarenessProto.Awareness(doc);
  // unsent: a local change may not have reached the server yet. draining: released, but kept until it has (see release).
  const e = { name, doc, awareness, status: 'connecting', listeners: new Set(), refs: 0, socket: null, closed: false, timer: null, backoff: BACKOFF_MIN, unsent: false, draining: false };
  e.whenSynced = new Promise((r) => { e.resolveSynced = r; });
  if (localUser) awareness.setLocalStateField('user', localUser);
  doc.on('update', (update, origin) => {
    if (origin === e) return;
    if (e.status !== 'connected' || e.socket?.readyState !== WebSocket.OPEN) e.unsent = true; // dropped: the next resync sends it
    send(e, frame(MSG_SYNC, (enc) => syncProto.writeUpdate(enc, update)));
  });
  awareness.on('update', ({ added, updated, removed }, origin) => {
    if (origin !== e) send(e, sendAwareness(e, [...added, ...updated, ...removed])); // remote changes are not echoed
  });
  docs.set(name, e);
  connect(e);
  return e;
}

function handle(e) {
  let released = false;
  return {
    doc: e.doc,
    awareness: e.awareness,
    whenSynced: e.whenSynced,
    status: () => e.status,
    // fn is called once right away with the current status, then on every change.
    onStatus(fn) { e.listeners.add(fn); fn(e.status); return () => e.listeners.delete(fn); },
    release() {
      if (released) return;
      released = true;
      if (--e.refs > 0) return;
      e.awareness.setLocalState(null); // tell peers we left while the socket is still open
      // Edits made offline (or before the first resync) exist only in this doc: keep it, reconnecting, until the
      // server has them, instead of destroying them with the doc. Opening the same name again picks it back up.
      if (e.unsent && e.status !== 'denied' && e.status !== 'rejected') { e.draining = true; return; }
      finish(e);
    },
  };
}

function finish(e) {
  e.closed = true;
  e.draining = false;
  e.resolveSynced(false);
  clearTimeout(e.timer);
  e.awareness.setLocalState(null);
  e.socket?.close(1000);
  e.awareness.destroy();
  e.doc.destroy();
  e.listeners.clear();
  if (docs.get(e.name) === e) docs.delete(e.name);
}

// Returns { doc, awareness, whenSynced, status(), onStatus(fn) -> unsub, release() }.
// Status is 'connecting' | 'connected' | 'offline' | 'denied' | 'rejected'. Same name, same doc.
export function openDoc(docName) {
  const e = docs.get(docName) ?? open(docName);
  if (e.draining) { e.draining = false; if (localUser) e.awareness.setLocalState({ user: localUser }); }
  e.refs++;
  return handle(e);
}

// Sets { id, name, color } on every open awareness and on those opened later.
export function setLocalUser({ id, name, color }) {
  localUser = { id, name, color };
  for (const e of docs.values()) e.awareness.setLocalStateField('user', localUser);
}

// Clear our presence when the tab closes so peers do not show a ghost cursor.
globalThis.addEventListener?.('beforeunload', () => {
  for (const e of docs.values()) e.awareness.setLocalState(null);
});
