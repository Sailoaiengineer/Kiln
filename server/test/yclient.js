// Node Yjs client for the /yjs/<docName> endpoint (y-websocket protocol), for tests.
// connectY(port, token, docName) -> { doc, awareness, synced, ws, close() }
// synced resolves once the server's sync step 2 is applied; it rejects if the socket closes first.
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import WebSocket from 'ws';

const REMOTE = 'remote'; // transaction origin for updates applied from the server
const frame = (type, write) => { const enc = encoding.createEncoder(); encoding.writeVarUint(enc, type); write(enc); return encoding.toUint8Array(enc); };

export function connectY(port, token, docName) {
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/yjs/${encodeURIComponent(docName)}?token=${encodeURIComponent(token)}`);
  let resolveSynced; let rejectSynced;
  const synced = new Promise((res, rej) => { resolveSynced = res; rejectSynced = rej; });
  synced.catch(() => {}); // a caller that never awaits synced must not crash the process
  const send = (bytes) => { if (ws.readyState === WebSocket.OPEN) ws.send(bytes); };
  const awarenessFrame = (ids) => frame(1, (e) => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(awareness, ids)));

  doc.on('update', (update, origin) => {
    if (origin !== REMOTE) send(frame(0, (e) => syncProtocol.writeUpdate(e, update)));
  });
  awareness.on('update', ({ added, updated, removed }, origin) => {
    if (origin === REMOTE) return;
    const mine = [...added, ...updated, ...removed].filter((id) => id === doc.clientID);
    if (mine.length) send(awarenessFrame(mine));
  });

  ws.on('open', () => {
    send(frame(0, (e) => syncProtocol.writeSyncStep1(e, doc)));
    if (awareness.getLocalState() !== null) send(awarenessFrame([doc.clientID]));
  });
  ws.on('message', (data, isBinary) => {
    if (!isBinary) return;
    const dec = decoding.createDecoder(data);
    const type = decoding.readVarUint(dec);
    if (type === 0) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      const inner = syncProtocol.readSyncMessage(dec, enc, doc, REMOTE);
      if (encoding.length(enc) > 1) send(encoding.toUint8Array(enc));
      if (inner === syncProtocol.messageYjsSyncStep2) resolveSynced();
    } else if (type === 1) {
      awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(dec), REMOTE);
    }
  });
  ws.on('close', (code) => { awareness.destroy(); rejectSynced(new Error(`socket closed with ${code}`)); });
  ws.on('error', rejectSynced);

  return {
    doc, awareness, synced, ws,
    close() { awareness.destroy(); ws.close(); },
  };
}
