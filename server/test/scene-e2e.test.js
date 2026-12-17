// Group 4 end to end through the real app: asset library over HTTP, then the scene over Yjs (once the sync module is real).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import * as syncProtocol from 'y-protocols/sync.js';
import * as awarenessProtocol from 'y-protocols/awareness.js';
import WebSocket from 'ws';
import { boot, makeUser, makeProject, addMember } from './helpers.js';

// 12-byte GLB header, then one JSON chunk padded with spaces to a 4-byte boundary.
function minimalGlb() {
  const json = Buffer.from('{"asset":{"version":"2.0"}}');
  const chunk = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.write('glTF', 0, 'ascii');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + chunk.length, 8);
  head.writeUInt32LE(chunk.length, 12);
  head.write('JSON', 16, 'ascii');
  return Buffer.concat([head, chunk]);
}

async function setup() {
  const s = await boot();
  const owner = makeUser(s.ctx.db, 'Owner');
  const editor = makeUser(s.ctx.db, 'Editor');
  const viewer = makeUser(s.ctx.db, 'Viewer');
  const projectId = makeProject(s.ctx.db, owner.user.id);
  addMember(s.ctx.db, projectId, editor.user.id, 'Editor');
  addMember(s.ctx.db, projectId, viewer.user.id, 'Viewer');
  return { s, owner, editor, viewer, projectId };
}

test('asset library: upload is Editor+ and validated, then list, download with ?token=, rename, delete', async () => {
  const { s, editor, viewer, projectId } = await setup();
  try {
    const glb = minimalGlb();
    const upload = (token, name, bytes) => fetch(`${s.base}/api/projects/${projectId}/assets?name=${encodeURIComponent(name)}`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'model/gltf-binary' }, body: bytes,
    });
    assert.equal((await upload(viewer.token, 'lamp.glb', glb)).status, 403);
    assert.equal((await upload(editor.token, 'bad.glb', Buffer.from('not a glb file'))).status, 400);
    assert.ok((await upload(editor.token, 'lamp.glb', glb)).ok);

    const list = await s.api('GET', `/api/projects/${projectId}/assets`, undefined, editor.token);
    assert.equal(list.status, 200);
    assert.equal(list.data.length, 1);
    const [asset] = list.data;
    assert.equal(asset.name, 'lamp.glb');
    assert.equal(asset.size, glb.length);
    assert.equal(asset.uploaderName, 'Editor');

    const file = await fetch(`${s.base}/api/assets/${asset.id}/file?token=${editor.token}`);
    assert.equal(file.status, 200);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), glb);
    assert.equal((await fetch(`${s.base}/api/assets/${asset.id}/file`)).status, 401);

    assert.equal((await s.api('PATCH', `/api/assets/${asset.id}`, { name: 'desk.glb' }, editor.token)).status, 200);
    assert.equal((await s.api('GET', `/api/projects/${projectId}/assets`, undefined, editor.token)).data[0].name, 'desk.glb');

    assert.equal((await s.api('DELETE', `/api/assets/${asset.id}`, undefined, editor.token)).status, 200);
    assert.deepEqual((await s.api('GET', `/api/projects/${projectId}/assets`, undefined, editor.token)).data, []);
    assert.equal((await fetch(`${s.base}/api/assets/${asset.id}/file?token=${editor.token}`)).status, 404);
  } finally { await s.close(); }
});

// Yjs client speaking the y-websocket protocol: sync and awareness messages over one WebSocket.
function yClient(port, path, token) {
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}?token=${token}`);
  const send = (enc) => { if (ws.readyState === WebSocket.OPEN) ws.send(encoding.toUint8Array(enc)); };
  const awarenessMsg = (clients) => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, 1);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(awareness, clients));
    return enc;
  };
  doc.on('update', (update, origin) => {
    if (origin === 'remote') return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, 0);
    syncProtocol.writeUpdate(enc, update);
    send(enc);
  });
  awareness.on('update', ({ added, updated, removed }, origin) => {
    if (origin !== 'remote') send(awarenessMsg([...added, ...updated, ...removed]));
  });
  ws.on('message', (data) => {
    const dec = decoding.createDecoder(new Uint8Array(data));
    const type = decoding.readVarUint(dec);
    if (type === 0) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.readSyncMessage(dec, enc, doc, 'remote');
      if (encoding.length(enc) > 1) send(enc);
    } else if (type === 1) {
      awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(dec), 'remote');
    }
  });
  const opened = new Promise((resolve, reject) => {
    ws.on('open', () => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeSyncStep1(enc, doc);
      send(enc);
      send(awarenessMsg([doc.clientID]));
      resolve();
    });
    ws.on('error', reject);
  });
  return { doc, awareness, opened, close() { awareness.destroy(); ws.close(); } };
}

async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('scene: two Yjs clients converge on add, move and remove, and GET /scene reflects it', async (t) => {
  const { s, owner, editor, projectId } = await setup();
  const clients = [];
  try {
    if (!s.ctx.services?.sync) return t.skip('sync module not merged yet');
    const path = `/yjs/scene:${projectId}`;
    const a = yClient(s.port, path, owner.token);
    const b = yClient(s.port, path, editor.token);
    clients.push(a, b);
    await Promise.all([a.opened, b.opened]);
    a.awareness.setLocalState({ user: { id: owner.user.id, name: owner.user.name, color: '#F97316' }, scene: { selection: [], dragging: null } });

    const obj = (position) => new Y.Map(Object.entries({
      type: 'cube', name: 'Cube', position, rotation: [0, 0, 0], scale: [1, 1, 1], color: '#CBD5E1',
      preset: 'Standard', roughness: 0.5, metalness: 0.1, opacity: 1, transmission: 0, order: 0,
    }));
    const objectsOf = (c) => c.doc.getMap('objects');

    a.doc.transact(() => { objectsOf(a).set('o1', obj([0, 0.5, 0])); objectsOf(a).set('o2', obj([2, 0.5, 0])); });
    await until(() => objectsOf(b).has('o1') && objectsOf(b).has('o2'));

    objectsOf(a).get('o1').set('position', [1, 0.5, 0]);
    await until(() => objectsOf(b).get('o1').get('position')[0] === 1);

    objectsOf(a).delete('o2');
    await until(() => !objectsOf(b).has('o2'));

    await until(() => [...b.awareness.getStates().values()].some((st) => st.user?.id === owner.user.id));

    const sceneObjects = async () => {
      const r = await s.api('GET', `/api/projects/${projectId}/scene`, undefined, editor.token);
      assert.equal(r.status, 200);
      return r.data.objects;
    };
    await until(async () => {
      const objs = await sceneObjects();
      return objs.length === 1 && objs[0].id === 'o1' && objs[0].position[0] === 1;
    });
    assert.deepEqual((await sceneObjects()).map((o) => [o.id, o.type, o.position]), [['o1', 'cube', [1, 0.5, 0]]]);
  } finally {
    clients.forEach((c) => c.close());
    await s.close();
  }
});
