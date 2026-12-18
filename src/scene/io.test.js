import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import {
  importModelFile, exportScene, safeFilename, sniffFormat, formatsAccepted, MAX_INPUT_BYTES, MAX_TRIANGLES,
} from './io.js';

// GLTFExporter writes GLB and data-URI glTF through FileReader, and GLTFLoader streams data: URIs with ProgressEvent. Both are browser APIs that node lacks, so this test provides minimal ones. io.js does not need them.
if (!globalThis.ProgressEvent) {
  globalThis.ProgressEvent = class extends Event {
    constructor(type, init = {}) { super(type); Object.assign(this, init); }
  };
}
if (!globalThis.FileReader) {
  globalThis.FileReader = class {
    readAsArrayBuffer(blob) { blob.arrayBuffer().then((r) => { this.result = r; this.onloadend?.(); }); }
    readAsDataURL(blob) { blob.arrayBuffer().then((r) => { this.result = 'data:application/octet-stream;base64,' + Buffer.from(r).toString('base64'); this.onloadend?.(); }); }
  };
}

const fixture = (f) => {
  const b = readFileSync(new URL(`./fixtures/${f}`, import.meta.url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const enc = (s) => new TextEncoder().encode(s).buffer;
const text = (blob) => blob.text();

// Binary STL (80-byte header, count, 50 bytes per triangle) of a geometry. The header deliberately starts with "solid".
function binaryStl(geo) {
  const pos = geo.toNonIndexed().attributes.position;
  const tris = pos.count / 3;
  const buf = new ArrayBuffer(84 + tris * 50);
  const dv = new DataView(buf);
  new TextEncoder().encodeInto('solid cube', new Uint8Array(buf, 0, 80));
  dv.setUint32(80, tris, true);
  for (let t = 0; t < tris; t++) {
    for (let v = 0; v < 3; v++) {
      const o = 84 + t * 50 + 12 + v * 12, i = t * 3 + v;
      dv.setFloat32(o, pos.getX(i), true); dv.setFloat32(o + 4, pos.getY(i), true); dv.setFloat32(o + 8, pos.getZ(i), true);
    }
  }
  return buf;
}

const boxMesh = (id, x = 0) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  m.position.x = x;
  m.userData.id = id;
  return m;
};

async function glbBounds(glb) {
  const gltf = await new GLTFLoader().parseAsync(glb, '');
  return new THREE.Box3().setFromObject(gltf.scene);
}

test('sniffFormat reads the bytes, not the name', () => {
  assert.equal(sniffFormat(enc('glTF\x02\x00\x00\x00rest')), 'glb');
  assert.equal(sniffFormat(binaryStl(new THREE.BoxGeometry(1, 1, 1))), 'stl');
  assert.equal(sniffFormat(fixture('cube-ascii.stl')), 'stl');
  assert.equal(sniffFormat(fixture('cube.obj')), 'obj');
  assert.equal(sniffFormat(enc('{"asset":{"version":"2.0"}}')), 'gltf');
  assert.equal(sniffFormat(enc('hello world')), null);
});

test('a binary STL whose header says "solid" is still binary', () => {
  assert.equal(sniffFormat(binaryStl(new THREE.BoxGeometry(1, 1, 1))), 'stl');
});

test('wrong extensions are detected by magic bytes', async () => {
  const obj = await importModelFile({ name: 'part.stl', data: fixture('cube.obj') });
  assert.equal(obj.stats.triangles, 12);
  const stl = await importModelFile({ name: 'part.obj', data: binaryStl(new THREE.BoxGeometry(1, 1, 1)) });
  assert.equal(stl.stats.triangles, 12);
  await assert.rejects(importModelFile({ name: 'notes.txt', data: enc('hello world') }), /not a supported model/);
});

test('OBJ cube imports with one neutral material and a binary GLB', async () => {
  const r = await importModelFile({ name: 'cube.obj', data: fixture('cube.obj') });
  assert.deepEqual(r.stats, { meshes: 1, triangles: 12, materials: 1, bytes: r.glb.byteLength });
  assert.equal(new TextDecoder().decode(r.glb.slice(0, 4)), 'glTF');
});

test('output GLB passes the server structural check (header, length, JSON chunk first, asset 2.0)', async () => {
  const { glb } = await importModelFile({ name: 'cube.obj', data: fixture('cube.obj') });
  const dv = new DataView(glb);
  assert.equal(new TextDecoder().decode(glb.slice(0, 4)), 'glTF');
  assert.equal(dv.getUint32(4, true), 2);
  assert.equal(dv.getUint32(8, true), glb.byteLength);
  assert.equal(dv.getUint32(16, true), 0x4e4f534a); // 'JSON'
  const json = JSON.parse(new TextDecoder().decode(glb.slice(20, 20 + dv.getUint32(12, true))));
  assert.equal(json.asset.version, '2.0');
});

test('normalisation: centred on X/Z, bottom on y=0, largest side 2, factor recorded', async () => {
  // 3 x 1 x 2 box: the largest side (3) scales to 2, so the factor is 2/3.
  const r = await importModelFile({ name: 'box.stl', data: fixture('cube-ascii.stl') });
  assert.equal(r.stats.triangles, 12);
  assert.ok(Math.abs(r.scale - 2 / 3) < 1e-9, `scale ${r.scale}`);
  const b = await glbBounds(r.glb);
  const size = b.getSize(new THREE.Vector3());
  assert.ok(Math.abs(Math.max(size.x, size.y, size.z) - 2) < 1e-4);
  assert.ok(Math.abs(size.x - 2) < 1e-4 && Math.abs(size.y - 2 / 3) < 1e-4 && Math.abs(size.z - 4 / 3) < 1e-4, 'aspect ratio kept');
  assert.ok(Math.abs(b.min.y) < 1e-5, `min y ${b.min.y}`);
  const c = b.getCenter(new THREE.Vector3());
  assert.ok(Math.abs(c.x) < 1e-5 && Math.abs(c.z) < 1e-5, `centre ${c.x} ${c.z}`);
});

test('triangle limit rejects models over it, with the count in the message', async () => {
  assert.equal(MAX_TRIANGLES, 2_000_000);
  await assert.rejects(importModelFile({ name: 'cube.obj', data: fixture('cube.obj') }, { maxTriangles: 11 }), /12 triangles; the limit is 11/);
  await importModelFile({ name: 'cube.obj', data: fixture('cube.obj') }, { maxTriangles: 12 });
});

test('input over 25 MB is rejected before anything is parsed', async () => {
  await assert.rejects(importModelFile({ name: 'big.obj', data: new ArrayBuffer(MAX_INPUT_BYTES + 1) }), /25 MB/);
});

test('a .gltf that points at external .bin or texture files is rejected', async () => {
  const json = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'cube.bin', byteLength: 36 }] });
  await assert.rejects(importModelFile({ name: 'cube.gltf', data: enc(json) }), /external file "cube.bin"/);
});

test('a self-contained .gltf (data URI) imports', async () => {
  const mesh = boxMesh('a');
  const json = await new GLTFExporter().parseAsync(mesh, { binary: false });
  const r = await importModelFile({ name: 'cube.gltf', data: enc(JSON.stringify(json)) });
  assert.equal(r.stats.triangles, 12);
});

test('OBJ export round trip keeps the triangle count', async () => {
  const scene = new THREE.Scene();
  scene.add(boxMesh('a'));
  const { blob, filename, mime } = await exportScene(scene, 'obj', { projectName: 'Round trip' });
  assert.equal(filename, 'Round-trip.obj');
  assert.equal(mime, 'model/obj');
  const r = await importModelFile({ name: filename, data: await blob.arrayBuffer() });
  assert.equal(r.stats.triangles, 12);
});

test('STL export is binary and re-imports with the same triangle count', async () => {
  const scene = new THREE.Scene();
  scene.add(boxMesh('a'));
  const { blob, filename, mime } = await exportScene(scene, 'stl');
  assert.equal(blob.size, 84 + 12 * 50);
  assert.equal(filename, 'kiln-scene.stl');
  assert.equal(mime, 'model/stl');
  const r = await importModelFile({ name: filename, data: await blob.arrayBuffer() });
  assert.equal(r.stats.triangles, 12);
});

test('GLB export holds only the tagged objects', async () => {
  const scene = new THREE.Scene();
  scene.add(boxMesh('a'), boxMesh('b', 3));
  const { blob, filename } = await exportScene(scene, 'glb');
  assert.equal(filename, 'kiln-scene.glb');
  const gltf = await new GLTFLoader().parseAsync(await blob.arrayBuffer(), '');
  let meshes = 0; gltf.scene.traverse((o) => { if (o.isMesh) meshes++; });
  assert.equal(meshes, 2);
});

test('helpers, lights, grid and hidden objects are left out of an export', async () => {
  const scene = new THREE.Scene();
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.ShadowMaterial());
  ground.userData.helper = true;
  const hidden = boxMesh('h', 5); hidden.visible = false;
  scene.add(new THREE.GridHelper(20, 20), new THREE.DirectionalLight(), ground, new THREE.BoxHelper(boxMesh('x')), hidden, boxMesh('a'));
  const { blob } = await exportScene(scene, 'obj');
  const r = await importModelFile({ name: 'scene.obj', data: await blob.arrayBuffer() });
  assert.equal(r.stats.triangles, 12);
  assert.equal(r.stats.meshes, 1);
});

test('ids limits the export to the selection', async () => {
  const scene = new THREE.Scene();
  scene.add(boxMesh('a'), boxMesh('b', 3));
  const { blob } = await exportScene(scene, 'stl', { ids: ['b'] });
  assert.equal(blob.size, 84 + 12 * 50);
  await assert.rejects(exportScene(scene, 'obj', { ids: ['nope'] }), /Nothing to export/);
});

test('exported positions are relative to the root', async () => {
  const root = new THREE.Group();
  root.position.set(10, 0, 0);
  root.add(boxMesh('a', 2));
  const { blob } = await exportScene(root, 'obj');
  const t = await text(blob);
  const xs = t.split('\n').filter((l) => l.startsWith('v ')).map((l) => Number(l.split(' ')[1]));
  assert.ok(Math.min(...xs) > 1.4 && Math.max(...xs) < 2.6, `x range ${Math.min(...xs)}..${Math.max(...xs)}`);
});

test('safeFilename keeps letters and digits and never leaves a path or empty name', () => {
  assert.equal(safeFilename('My Project: v2/../x', 'glb'), 'My-Project-v2-x.glb');
  assert.equal(safeFilename('  ', '.stl'), 'kiln-scene.stl');
  assert.equal(safeFilename(undefined, 'obj'), 'kiln-scene.obj');
  assert.ok(safeFilename('a'.repeat(200), 'obj').length <= 64);
});

test('formatsAccepted lists the importable extensions', () => {
  for (const ext of ['.glb', '.gltf', '.obj', '.stl']) assert.ok(formatsAccepted.split(',').includes(ext));
});
