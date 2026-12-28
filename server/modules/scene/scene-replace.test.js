// Saving a model under a name that exists replaces it in one step: one library entry, its file, and scene objects that used it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';

const glb = (tag) => {
  const json = Buffer.from(`{"asset":{"version":"2.0"},"extras":{"tag":"${tag}"}}`);
  const chunk = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.write('glTF', 0, 'ascii'); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + chunk.length, 8);
  head.writeUInt32LE(chunk.length, 12); head.write('JSON', 16, 'ascii');
  return Buffer.concat([head, chunk]);
};

test('replace=1 swaps the model with the same name in one step and repoints the scene', async () => {
  const t = await boot();
  try {
    const db = t.ctx.db;
    const owner = makeUser(db, 'Owner');
    const viewer = makeUser(db, 'Viewer');
    const pid = makeProject(db, owner.user.id);
    addMember(db, pid, viewer.user.id, 'Viewer');
    const upload = (token, name, bytes, extra = '') => fetch(`${t.base}/api/projects/${pid}/assets?name=${encodeURIComponent(name)}${extra}`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'model/gltf-binary' }, body: bytes,
    });
    const first = await (await upload(owner.token, 'lamp', glb('one'))).json();
    await t.api('POST', `/api/projects/${pid}/scene/import`, {
      objects: [{ type: 'glb', name: 'lamp', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#CBD5E1', preset: 'Standard', roughness: 0.5, metalness: 0, opacity: 1, transmission: 0, order: 0, assetId: first.id }],
    }, owner.token);

    assert.equal((await upload(viewer.token, 'lamp', glb('v'), '&replace=1')).status, 403, 'a Viewer cannot replace');
    const r = await upload(owner.token, 'lamp', glb('two'), '&replace=1');
    assert.equal(r.status, 200);
    const second = await r.json();
    assert.notEqual(second.id, first.id);
    assert.equal(second.name, 'lamp');

    const list = await t.api('GET', `/api/projects/${pid}/assets`, undefined, owner.token);
    assert.deepEqual(list.data.map((a) => a.id), [second.id], 'one library entry under that name');
    assert.equal(existsSync(join(t.ctx.config.dataDir, 'assets', first.id + '.glb')), false, 'the old file is gone');
    const scene = await t.api('GET', `/api/projects/${pid}/scene`, undefined, owner.token);
    assert.equal(scene.data.objects[0].assetId, second.id, 'the scene object now uses the new model');

    const plain = await upload(owner.token, 'lamp', glb('three'));
    assert.equal(plain.status, 200, 'without replace the upload adds a second entry with the same name, as before');
    assert.equal((await t.api('GET', `/api/projects/${pid}/assets`, undefined, owner.token)).data.length, 2);
  } finally { await t.close(); }
});
