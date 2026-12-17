import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createAssetClient, exportSceneGlb, MAX_GLB_BYTES } from './assets.js';

const glb = (extra = '') => new Blob([new TextEncoder().encode('glTF' + extra)], { type: 'model/gltf-binary' });

function fakeApi(result = null) {
  const calls = [];
  const api = async (method, path, body) => { calls.push({ method, path, body }); return result; };
  return { api, calls };
}

// A 2x4x2 box offset far from the origin, standing in for a parsed GLB.
function offsetModel() {
  const g = new THREE.Group();
  const m = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), new THREE.MeshStandardMaterial());
  m.position.set(10, 0, 0);
  g.add(m);
  return g;
}
const firstMesh = (o) => { let m; o.traverse((x) => { if (!m && x.isMesh) m = x; }); return m; };

test('upload rejects non-GLB files before calling the server', async () => {
  const { api, calls } = fakeApi();
  const c = createAssetClient({ api, projectId: 'p1' });
  await assert.rejects(c.upload(new Blob(['{"asset":{}}']), 'x.glb'), /Not a GLB file/);
  await assert.rejects(c.upload(new Blob([]), 'x.glb'), /Not a GLB file/);
  assert.equal(calls.length, 0);
});

test('upload rejects files over 20 MB before reading them', async () => {
  const { api, calls } = fakeApi();
  const c = createAssetClient({ api, projectId: 'p1' });
  const big = { size: MAX_GLB_BYTES + 1, slice: () => { throw new Error('should not read'); } };
  await assert.rejects(c.upload(big, 'big.glb'), /larger than the 20 MB limit/);
  assert.equal(calls.length, 0);
});

test('upload posts the raw file with the name in the query', async () => {
  const { api, calls } = fakeApi({ id: 'a1' });
  const c = createAssetClient({ api, projectId: 'p1' });
  const file = glb();
  assert.deepEqual(await c.upload(file, 'Desk lamp.glb'), { id: 'a1' });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/api/projects/p1/assets?name=Desk%20lamp.glb');
  assert.equal(calls[0].body, file);
});

test('list, rename and remove call the asset endpoints', async () => {
  const { api, calls } = fakeApi([{ id: 'a1', name: 'a.glb' }]);
  const c = createAssetClient({ api, projectId: 'p1' });
  assert.deepEqual(await c.list(), [{ id: 'a1', name: 'a.glb' }]);
  await c.rename('a1', 'b.glb');
  await c.remove('a1');
  assert.deepEqual(calls.map((x) => [x.method, x.path]), [
    ['GET', '/api/projects/p1/assets'],
    ['PATCH', '/api/assets/a1'],
    ['DELETE', '/api/assets/a1'],
  ]);
  assert.deepEqual(calls[1].body, { name: 'b.glb' });
});

test('loader parses each asset once, even when requested concurrently, and returns separate copies', async () => {
  const urls = [];
  const parse = async (url) => { urls.push(url); await new Promise((r) => setTimeout(r, 5)); return offsetModel(); };
  const c = createAssetClient({ api: fakeApi().api, projectId: 'p1', tokenFn: () => 'tok 1', parse });
  const [a, b] = await Promise.all([c.loader('a1'), c.loader('a1')]);
  assert.equal(urls.length, 1);
  assert.equal(urls[0], '/api/assets/a1/file?token=tok%201');
  assert.notEqual(a, b);
  assert.notEqual(firstMesh(a).material, firstMesh(b).material);
  assert.equal(firstMesh(a).castShadow, true);
  assert.equal(firstMesh(a).receiveShadow, true);
});

test('loader centres the model and scales its longest side to one unit', async () => {
  const c = createAssetClient({ api: fakeApi().api, projectId: 'p1', parse: async () => offsetModel() });
  const obj = await c.loader('a1');
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  assert.ok(Math.abs(Math.max(size.x, size.y, size.z) - 1) < 1e-9);
  assert.ok(centre.length() < 1e-9);
});

test('loader retries after a failed parse and remove evicts the cached model', async () => {
  let n = 0;
  const parse = async () => { n += 1; if (n === 1) throw new Error('network'); return offsetModel(); };
  const c = createAssetClient({ api: fakeApi().api, projectId: 'p1', parse });
  await assert.rejects(c.loader('a1'), /network/);
  await c.loader('a1');
  assert.equal(n, 2);
  await c.loader('a1');
  assert.equal(n, 2);
  await c.remove('a1');
  await c.loader('a1');
  assert.equal(n, 3);
});

test('exportSceneGlb wraps modeler.exportGlb output in a GLB Blob', async () => {
  const modeler = { exportGlb: async () => new Uint8Array([0x67, 0x6C, 0x54, 0x46]).buffer };
  const blob = await exportSceneGlb(modeler);
  assert.ok(blob instanceof Blob);
  assert.equal(blob.type, 'model/gltf-binary');
  assert.equal(new TextDecoder().decode(await blob.arrayBuffer()), 'glTF');
});
