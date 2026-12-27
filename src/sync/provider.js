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
const STABLE_MS = 5000; // a socket that lived this long resets the backoff; one closed right after opening does not

const docs = new Map(); // name -> entry
let localUser = null;   // { id, name, color }, applied to every awareness, including ones opened later

const frame = (type, write) => { const enc = encoding.createEncoder(); encoding.writeVarUint(enc, type); write(enc); return encoding.toUint8Array(enc); };
const sendAwareness = (e, clients) => frame(MSG_AWARENESS, (enc) => encoding.writeVarUint8Array(enc, awarenessProto.encodeAwarenessUpdate(e.awareness, clients)));

function send(e, bytes) { if (e.socket?.readyState !== WebSocket.OPEN) return false; e.socket.send(bytes); return true; } // dropped while offline; resync covers it

// Offline edits live only in this Y.Doc. The server's step 1 asks for what it lacks, and our reply carries them.
function flushed(e) {
  e.unsent = false;
  if (!e.refs) destroy(e);
}
function destroy(e) {
  if (e.closed) return;
  e.closed = true;
  e.resolveSynced(false);
  clearTimeout(e.timer);
  e.awareness.setLocalState(null); // tell peers we left while the socket is still open
  e.socket?.close(1000);
  e.awareness.destroy();
  e.doc.destroy();
  e.listeners.clear();
  if (docs.get(e.name) === e) docs.delete(e.name);
}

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
    const kind = syncProto.readSyncMessage(dec, enc, e.doc, e);
    if (kind === syncProto.messageYjsSyncStep2) e.resolveSynced();
    if (encoding.length(enc) > 1 && send(e, encoding.toUint8Array(enc)) && kind === syncProto.messageYjsSyncStep1) flushed(e);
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
  let openedAt = Infinity;
  ws.onopen = () => {
    openedAt = Date.now();
    setStatus(e, 'connected');
    send(e, frame(MSG_SYNC, (enc) => syncProto.writeSyncStep1(enc, e.doc)));
    if (e.awareness.getLocalState() !== null) send(e, sendAwareness(e, [e.awareness.clientID]));
  };
  ws.onmessage = (ev) => onMessage(e, ev.data);
  ws.onclose = (ev) => {
    if (e.socket === ws) e.socket = null;
    if (e.closed) return;
    if ([NO_ACCESS, 1003, 1009, 4408].includes(ev.code)) e.resolveSynced(false);
    if ([1003, 1009, 4408, NO_ACCESS].includes(ev.code)) { // the server will not take these edits: do not retry
      setStatus(e, ev.code === NO_ACCESS ? 'denied' : 'rejected');
      if (!e.refs) destroy(e);
      return;
    }
    setStatus(e, 'offline');
    if (Date.now() - openedAt > STABLE_MS) e.backoff = BACKOFF_MIN;
    e.timer = setTimeout(() => connect(e), e.backoff * (0.5 + Math.random() / 2)); // spread out, so a server restart is not met by every client at once
    e.backoff = Math.min(e.backoff * 2, BACKOFF_MAX);
  };
}

function open(name) {
  const doc = new Y.Doc();
  const awareness = new awarenessProto.Awareness(doc);
  const e = { name, doc, awareness, status: 'connecting', listeners: new Set(), refs: 0, socket: null, closed: false, unsent: false, timer: null, backoff: BACKOFF_MIN };
  e.whenSynced = new Promise((r) => { e.resolveSynced = r; });
  if (localUser) awareness.setLocalStateField('user', localUser);
  doc.on('update', (update, origin) => { if (origin !== e && !send(e, frame(MSG_SYNC, (enc) => syncProto.writeUpdate(enc, update)))) e.unsent = true; });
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
      // Edits made offline have not reached the server: keep the doc connecting in the background until they do.
      if (e.unsent && !['denied', 'rejected'].includes(e.status)) { e.awareness.setLocalState(null); return; }
      destroy(e);
    },
  };
}

// Returns { doc, awareness, whenSynced, status(), onStatus(fn) -> unsub, release() }.
// Status is 'connecting' | 'connected' | 'offline' | 'denied' | 'rejected'. Same name, same doc.
export function openDoc(docName) {
  const e = docs.get(docName) ?? open(docName);
  if (!e.refs++ && e.awareness.getLocalState() === null) e.awareness.setLocalState(localUser ? { user: localUser } : {}); // reopened while it was still sending
  return handle(e);
}

// Sets { id, name, color } on every open awareness and on those opened later.
export function setLocalUser({ id, name, color }) {
  localUser = { id, name, color };
  for (const e of docs.values()) e.awareness.setLocalStateField('user', localUser);
}

// True while edits made offline exist only in this tab.
export const hasUnsent = () => [...docs.values()].some((e) => e.unsent && !['denied', 'rejected'].includes(e.status));
// Sign-out: drops every document still waiting to send, so nothing goes out under the next account.
export function dropAll() { for (const e of [...docs.values()]) if (!e.refs) destroy(e); }

// Clear our presence when the tab closes so peers do not show a ghost cursor. Ask first when offline edits would be lost
// (not in the desktop app: Electron cancels the close without showing a question).
globalThis.addEventListener?.('beforeunload', (ev) => {
  if (hasUnsent() && !globalThis.kilnDesktop) ev.preventDefault();
  for (const e of docs.values()) e.awareness.setLocalState(null);
});
