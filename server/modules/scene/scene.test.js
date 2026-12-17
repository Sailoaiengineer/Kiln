import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Y from 'yjs';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';
import { newId, sha256 } from '../../lib/access.js';
import { validateSceneObject } from './index.js';

const QUOTA = 200 * 1024 * 1024;

// Minimal binary glTF: 12-byte header + JSON chunk padded with spaces to a 4-byte boundary.
function glb({ json = { asset: { version: '2.0' } }, raw, pad = 0, version = 2, magic = 'glTF', length, chunkType = 0x4e4f534a } = {}) {
  let text = raw ?? JSON.stringify(json) + ' '.repeat(pad);
  while (text.length % 4) text += ' ';
  const chunk = Buffer.alloc(8 + text.length);
  chunk.writeUInt32LE(text.length, 0);
  chunk.writeUInt32LE(chunkType, 4);
  chunk.write(text, 8, 'utf8');
  const head = Buffer.alloc(12);
  head.write(magic, 0, 'latin1');
  head.writeUInt32LE(version, 4);
  head.writeUInt32LE(length ?? 12 + chunk.length, 8);
  return Buffer.concat([head, chunk]);
}

// Project with an Owner, Admin, two Editors (a, b), a Viewer and an outsider who is no member.
async function world(h) {
  const db = h.ctx.db;
  const owner = makeUser(db, 'Olive Owner');
  const pid = makeProject(db, owner.user.id);
  const member = (name, role) => { const u = makeUser(db, name); addMember(db, pid, u.user.id, role); return u; };
  return {
    pid, owner,
    admin: member('Ada Admin', 'Admin'),
    editor: member('Ed Editor', 'Editor'),
    editor2: member('Eve Editor', 'Editor'),
    viewer: member('Vic Viewer', 'Viewer'),
    outsider: makeUser(db, 'Mallory'),
  };
}

const upload = (h, token, pid, body, query = '') => fetch(`${h.base}/api/projects/${pid}/assets${query}`, {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, body,
}).then(async (r) => ({ status: r.status, data: await r.json() }));

const call = (h, method, path, token, body) => h.api(method, path, body, token);

// Replaces the server's Yjs docs with in-memory ones and returns the registry for seeding.
function stubSync(h) {
  const docs = new Map();
  h.ctx.services.sync = { getDoc: async (n) => docs.get(n) ?? docs.set(n, new Y.Doc()).get(n) };
  return docs;
}

function seedScene(doc, objects) {
  const m = doc.getMap('objects');
  doc.transact(() => {
    for (const [id, o] of Object.entries(objects)) {
      const y = new Y.Map();
      for (const [k, v] of Object.entries(o)) y.set(k, v);
      m.set(id, y);
    }
  });
}

const cube = (over = {}) => ({
  type: 'cube', name: 'Box', position: [0, 1, 2], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#F97316',
  preset: 'Standard', roughness: 0.5, metalness: 0, opacity: 1, transmission: 0, order: 0, ...over,
});

test('upload accepts a valid GLB and returns the asset row', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    const buf = glb();
    const r = await upload(h, w.editor.token, w.pid, buf, '?name=' + encodeURIComponent('Chair.glb'));
    assert.equal(r.status, 200);
    assert.equal(r.data.name, 'Chair.glb');
    assert.equal(r.data.size, buf.length);
    assert.equal(r.data.sha256, sha256(buf));
    assert.equal(r.data.projectId, w.pid);
    assert.equal(r.data.uploaderName, 'Ed Editor');
    assert.deepEqual(readFileSync(join(h.ctx.config.dataDir, 'assets', r.data.id + '.glb')), buf);
  } finally { await h.close(); }
});

test('upload rejects anything that is not a binary glTF 2.0 with 400', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    const good = glb();
    const chunkUnaligned = glb(); chunkUnaligned.writeUInt32LE(chunkUnaligned.readUInt32LE(12) - 1, 12);
    const cases = {
      empty: Buffer.alloc(0),
      truncated: good.subarray(0, 30),
      'wrong magic': glb({ magic: 'glTX' }),
      'version 1': glb({ version: 1 }),
      'length field mismatch': glb({ length: 999 }),
      'first chunk not JSON': glb({ chunkType: 0x004e4942 }),
      'chunk length not a multiple of 4': chunkUnaligned,
      'invalid JSON': glb({ raw: '{"asset":' }),
      'asset.version 1.0': glb({ json: { asset: { version: '1.0' } } }),
      'no asset object': glb({ json: { scenes: [] } }),
      'JSON array': glb({ raw: '[]' }),
    };
    for (const [label, buf] of Object.entries(cases)) {
      const r = await upload(h, w.editor.token, w.pid, buf);
      assert.equal(r.status, 400, label);
    }
    assert.equal(readdirSync(join(h.ctx.config.dataDir, 'assets')).length, 0, 'no file kept for rejected uploads');
  } finally { await h.close(); }
});

test('upload needs Editor+, membership, and sign-in', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    assert.equal((await upload(h, w.viewer.token, w.pid, glb())).status, 403);
    assert.equal((await upload(h, w.outsider.token, w.pid, glb())).status, 404);
    assert.equal((await upload(h, null, w.pid, glb())).status, 401);
    assert.equal((await upload(h, w.admin.token, w.pid, glb())).status, 200);
  } finally { await h.close(); }
});

test('upload name: default model.glb, separators and control characters stripped, max 80', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    assert.equal((await upload(h, w.editor.token, w.pid, glb())).data.name, 'model.glb');
    assert.equal((await upload(h, w.editor.token, w.pid, glb(), '?name=%20%20')).data.name, 'model.glb');
    const r = await upload(h, w.editor.token, w.pid, glb(), '?name=' + encodeURIComponent('../etc\\passwd\x00x'));
    assert.equal(r.data.name, '..etcpasswdx');
    assert.equal((await upload(h, w.editor.token, w.pid, glb(), '?name=' + 'a'.repeat(81))).status, 400);
    assert.equal((await upload(h, w.editor.token, w.pid, glb(), '?name=' + 'a'.repeat(80))).status, 200);
  } finally { await h.close(); }
});

test('upload over 20 MB is refused and leaves no asset', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    const big = glb({ pad: 20 * 1024 * 1024 });
    const r = await upload(h, w.editor.token, w.pid, big).catch(() => ({ status: 'connection closed' }));
    assert.notEqual(r.status, 200);
    assert.equal((await call(h, 'GET', `/api/projects/${w.pid}/assets`, w.editor.token)).data.length, 0);
  } finally { await h.close(); }
});

test('per-project quota of 200 MB answers 413 and only affects that project', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    const other = makeProject(h.ctx.db, w.owner.user.id, 'other');
    h.ctx.db.prepare('INSERT INTO assets (id, project_id, name, size, uploaded_by, created_at, sha256) VALUES (?,?,?,?,?,?,?)')
      .run(newId('a_'), w.pid, 'filler', QUOTA - 100, w.owner.user.id, Date.now(), 'x');
    const small = await upload(h, w.owner.token, w.pid, glb());
    assert.equal(small.status, 200, 'fits in the remaining 100 bytes');
    const over = await upload(h, w.owner.token, w.pid, glb({ pad: 200 }));
    assert.equal(over.status, 413);
    assert.equal(readdirSync(join(h.ctx.config.dataDir, 'assets')).length, 1, 'rejected file removed from disk');
    assert.equal((await upload(h, w.owner.token, other, glb({ pad: 200 }))).status, 200);
  } finally { await h.close(); }
});

test('list is newest first with uploader names and is member-only', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    const a = await upload(h, w.editor.token, w.pid, glb(), '?name=a.glb');
    const b = await upload(h, w.owner.token, w.pid, glb(), '?name=b.glb');
    const r = await call(h, 'GET', `/api/projects/${w.pid}/assets`, w.viewer.token);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.map((x) => x.id), [b.data.id, a.data.id]);
    assert.deepEqual(r.data.map((x) => x.uploaderName), ['Olive Owner', 'Ed Editor']);
    assert.equal((await call(h, 'GET', `/api/projects/${w.pid}/assets`, w.outsider.token)).status, 404);
  } finally { await h.close(); }
});

test('file download: headers, bytes, ?token= auth and access checks', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    const buf = glb({ pad: 16 });
    const { data: asset } = await upload(h, w.editor.token, w.pid, buf, '?name=' + encodeURIComponent('Stühle "x".glb'));
    const url = `${h.base}/api/assets/${asset.id}/file`;

    const r = await fetch(url, { headers: { authorization: `Bearer ${w.viewer.token}` } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'model/gltf-binary');
    assert.equal(r.headers.get('content-length'), String(buf.length));
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="St_hle _x_.glb"');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('cache-control'), 'private, max-age=3600');
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), buf);

    const byQuery = await fetch(`${url}?token=${w.editor.token}`);
    assert.equal(byQuery.status, 200);
    assert.deepEqual(Buffer.from(await byQuery.arrayBuffer()), buf);

    assert.equal((await fetch(url, { headers: { authorization: `Bearer ${w.outsider.token}` } })).status, 404);
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(`${h.base}/api/assets/a_missing/file`, { headers: { authorization: `Bearer ${w.owner.token}` } })).status, 404);
  } finally { await h.close(); }
});

test('rename: uploader (Editor+), Admin+ only; Viewers and others get 403, outsiders 404', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    const { data: asset } = await upload(h, w.editor.token, w.pid, glb(), '?name=old.glb');
    const path = `/api/assets/${asset.id}`;
    assert.equal((await call(h, 'PATCH', path, w.editor2.token, { name: 'x' })).status, 403);
    assert.equal((await call(h, 'PATCH', path, w.viewer.token, { name: 'x' })).status, 403);
    assert.equal((await call(h, 'PATCH', path, w.outsider.token, { name: 'x' })).status, 404);
    assert.equal((await call(h, 'PATCH', path, w.editor.token, { name: '   ' })).status, 400);
    assert.equal((await call(h, 'PATCH', path, w.editor.token, { name: 3 })).status, 400);
    const own = await call(h, 'PATCH', path, w.editor.token, { name: 'new/na\nme.glb' });
    assert.equal(own.status, 200);
    assert.equal(own.data.name, 'newname.glb');
    assert.equal((await call(h, 'PATCH', path, w.admin.token, { name: 'by admin' })).data.name, 'by admin');

    h.ctx.db.prepare('UPDATE members SET role = ? WHERE user_id = ? AND project_id = ?').run('Viewer', w.editor.user.id, w.pid);
    assert.equal((await call(h, 'PATCH', path, w.editor.token, { name: 'demoted' })).status, 403, 'a demoted uploader is read-only');
  } finally { await h.close(); }
});

test('delete: uploader or Admin+ removes the row and file; others refused', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    const { data: asset } = await upload(h, w.editor.token, w.pid, glb());
    const file = join(h.ctx.config.dataDir, 'assets', asset.id + '.glb');
    assert.equal((await call(h, 'DELETE', `/api/assets/${asset.id}`, w.editor2.token)).status, 403);
    assert.equal((await call(h, 'DELETE', `/api/assets/${asset.id}`, w.viewer.token)).status, 403);
    assert.equal((await call(h, 'DELETE', `/api/assets/${asset.id}`, w.outsider.token)).status, 404);
    assert.equal(existsSync(file), true);

    assert.equal((await call(h, 'DELETE', `/api/assets/${asset.id}`, w.editor.token)).status, 200);
    assert.equal(existsSync(file), false);
    assert.equal((await call(h, 'GET', `/api/projects/${w.pid}/assets`, w.owner.token)).data.length, 0);
    assert.equal((await call(h, 'DELETE', `/api/assets/${asset.id}`, w.owner.token)).status, 404);

    const second = await upload(h, w.editor.token, w.pid, glb());
    assert.equal((await call(h, 'DELETE', `/api/assets/${second.data.id}`, w.admin.token)).status, 200);
  } finally { await h.close(); }
});

test('delete removes scene objects that reference the asset, in one transaction', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    stubSync(h);
    const { data: a } = await upload(h, w.editor.token, w.pid, glb());
    const { data: b } = await upload(h, w.editor.token, w.pid, glb());
    const doc = await h.ctx.services.sync.getDoc('scene:' + w.pid);
    seedScene(doc, {
      o1: { ...cube(), type: 'glb', assetId: a.id, order: 0 },
      o2: { ...cube({ order: 1 }) },
      o3: { ...cube({ type: 'glb', order: 2 }), assetId: a.id },
      o4: { ...cube({ type: 'glb', order: 3 }), assetId: b.id },
    });
    let updates = 0;
    doc.on('update', () => updates++);
    assert.equal((await call(h, 'DELETE', `/api/assets/${a.id}`, w.editor.token)).status, 200);
    assert.equal(updates, 1);
    assert.deepEqual([...doc.getMap('objects').keys()].sort(), ['o2', 'o4']);
  } finally { await h.close(); }
});

test('scene snapshot is plain JSON, schema keys only, sorted by order', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    stubSync(h);
    const doc = await h.ctx.services.sync.getDoc('scene:' + w.pid);
    seedScene(doc, {
      late: { ...cube({ name: 'late', order: 2 }), junk: 'x' },
      early: cube({ name: 'early', order: 0 }),
      mid: cube({ name: 'mid', order: 1 }),
    });
    const r = await call(h, 'GET', `/api/projects/${w.pid}/scene`, w.viewer.token);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.objects.map((o) => o.id), ['early', 'mid', 'late']);
    assert.deepEqual(r.data.objects[2], { id: 'late', ...cube({ name: 'late', order: 2 }) });
    assert.equal((await call(h, 'GET', `/api/projects/${w.pid}/scene`, w.outsider.token)).status, 404);
  } finally { await h.close(); }
});

test('import replaces the scene atomically after validating every object', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    stubSync(h);
    const doc = await h.ctx.services.sync.getDoc('scene:' + w.pid);
    seedScene(doc, { old: cube({ name: 'old' }) });
    const { data: asset } = await upload(h, w.editor.token, w.pid, glb());
    const path = `/api/projects/${w.pid}/scene/import`;

    assert.equal((await call(h, 'POST', path, w.viewer.token, { objects: [cube()] })).status, 403);
    assert.equal((await call(h, 'POST', path, w.outsider.token, { objects: [cube()] })).status, 404);
    const bad = await call(h, 'POST', path, w.editor.token, { objects: [cube(), cube({ color: 'red' })] });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /^objects\[1\]: color/);
    assert.deepEqual([...doc.getMap('objects').keys()], ['old'], 'failed import leaves the scene untouched');
    assert.equal((await call(h, 'POST', path, w.editor.token, { objects: 'nope' })).status, 400);

    const ok = await call(h, 'POST', path, w.editor.token, { objects: [cube({ name: 'A', order: 1 }), cube({ type: 'glb', assetId: asset.id, name: 'B' })] });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.imported, 2);
    const snap = (await call(h, 'GET', `/api/projects/${w.pid}/scene`, w.viewer.token)).data.objects;
    assert.equal(snap.length, 2);
    assert.deepEqual(snap.map((o) => o.name).sort(), ['A', 'B']);
    assert.equal(snap.find((o) => o.type === 'glb').assetId, asset.id);
  } finally { await h.close(); }
});

test('import refuses glb objects whose asset is not in this project, and too many objects', async () => {
  const h = await boot();
  try {
    const w = await world(h);
    stubSync(h);
    const elsewhere = makeProject(h.ctx.db, w.owner.user.id, 'elsewhere');
    const { data: foreign } = await upload(h, w.owner.token, elsewhere, glb());
    const path = `/api/projects/${w.pid}/scene/import`;
    const r = await call(h, 'POST', path, w.editor.token, { objects: [cube({ type: 'glb', assetId: foreign.id })] });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /not an asset of this project/);
    const many = Array.from({ length: 2001 }, () => cube());
    assert.equal((await call(h, 'POST', path, w.editor.token, { objects: many })).status, 400);
    assert.equal((await call(h, 'POST', path, w.editor.token, { objects: many.slice(0, 2000) })).status, 200);
  } finally { await h.close(); }
});

test('validateSceneObject is exposed on ctx.services.scene and names the failing rule', async () => {
  const h = await boot();
  try { assert.equal(h.ctx.services.scene.validateSceneObject, validateSceneObject); } finally { await h.close(); }
  assert.equal(validateSceneObject(cube()), null);
  assert.equal(validateSceneObject(cube({ type: 'glb', assetId: 'a_abcdefghijkl' })), null);
  const cases = [
    ['not an object', 'cube', /must be an object/],
    ['array', [], /must be an object/],
    ['unknown key', { ...cube(), evil: 1 }, /unknown key evil/],
    ['unknown type', cube({ type: 'blob' }), /type must be/],
    ['name not a string', cube({ name: 1 }), /name must be/],
    ['name too long', cube({ name: 'x'.repeat(81) }), /name must be/],
    ['position missing', cube({ position: undefined }), /position must be/],
    ['position of two', cube({ position: [0, 0] }), /position must be/],
    ['position not finite', cube({ position: [0, NaN, 0] }), /position must be/],
    ['position out of range', cube({ position: [10001, 0, 0] }), /position must be/],
    ['rotation not finite', cube({ rotation: [Infinity, 0, 0] }), /rotation must be/],
    ['scale with zero', cube({ scale: [1, 0, 1] }), /scale must be/],
    ['scale out of range', cube({ scale: [1, 1, -10001] }), /scale must be/],
    ['colour without hash', cube({ color: 'F97316' }), /color must be/],
    ['colour not hex', cube({ color: '#GGGGGG' }), /color must be/],
    ['colour short', cube({ color: '#FFF' }), /color must be/],
    ['preset unknown', cube({ preset: 'Chrome' }), /preset must be/],
    ['roughness above 1', cube({ roughness: 1.5 }), /roughness must be/],
    ['metalness negative', cube({ metalness: -0.1 }), /metalness must be/],
    ['opacity not a number', cube({ opacity: '1' }), /opacity must be/],
    ['transmission missing', cube({ transmission: undefined }), /transmission must be/],
    ['order not finite', cube({ order: NaN }), /order must be/],
    ['glb without assetId', cube({ type: 'glb' }), /glb objects need an assetId/],
    ['glb assetId with path', cube({ type: 'glb', assetId: '../../etc' }), /glb objects need an assetId/],
    ['assetId on a cube', cube({ assetId: 'a_abcdefghijkl' }), /only allowed on glb/],
  ];
  for (const [label, obj, re] of cases) assert.match(validateSceneObject(obj), re, label);
});

test('deleting a project removes its asset files', async () => {
  const { boot, makeUser, makeProject } = await import('../../test/helpers.js');
  const { readdir } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const t = await boot();
  try {
    const { user, token } = makeUser(t.ctx.db);
    const pid = makeProject(t.ctx.db, user.id);
    const json = Buffer.from('{"asset":{"version":"2.0"}} ');
    const glb = Buffer.alloc(12 + 8 + json.length);
    glb.write('glTF', 0); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(glb.length, 8);
    glb.writeUInt32LE(json.length, 12); glb.writeUInt32LE(0x4E4F534A, 16); json.copy(glb, 20);
    const up = await fetch(`${t.base}/api/projects/${pid}/assets?name=a.glb`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: glb });
    assert.equal(up.status, 200);
    const dir = join(t.ctx.config.dataDir, 'assets');
    assert.equal((await readdir(dir)).length, 1);
    assert.equal((await t.api('DELETE', `/api/projects/${pid}`, undefined, token)).status, 200);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await readdir(dir)).length, 0);
  } finally { await t.close(); }
});
