// Model import (OBJ, STL, glTF, GLB -> normalised binary GLB) and scene export (GLB, OBJ, STL).
// No DOM use beyond Blob/TextDecoder, so it runs in the browser and in node tests.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MAX_GLB_BYTES } from './assets.js';

export const MAX_INPUT_BYTES = 25 * 1024 * 1024;
export const MAX_TRIANGLES = 2_000_000;
export const formatsAccepted = '.glb,.gltf,.obj,.stl';

const EXTS = ['glb', 'gltf', 'obj', 'stl'];
const MIME = { glb: 'model/gltf-binary', obj: 'model/obj', stl: 'model/stl' };
const NEUTRAL = { color: 0xB8BCC6, roughness: 0.6 };
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const count = (n) => n.toLocaleString('en-US');

// Format from the bytes, or null when they do not say. A binary STL header is free text, so binary STL is recognised by its size: 84 + 50 bytes per triangle.
export function sniffFormat(buf) {
  const u8 = new Uint8Array(buf);
  if (u8.length >= 4 && String.fromCharCode(u8[0], u8[1], u8[2], u8[3]) === 'glTF') return 'glb';
  if (u8.length >= 84 && 84 + new DataView(buf).getUint32(80, true) * 50 === u8.length) return 'stl';
  const head = new TextDecoder().decode(u8.subarray(0, 65536)).trimStart();
  if (head.startsWith('{')) return 'gltf';
  if (/^solid\s/.test(head) && /facet\s/.test(head)) return 'stl';
  if (/^(#|v |vt |vn |f |o |g |mtllib |usemtl )/m.test(head)) return 'obj';
  return null;
}

// The bytes win; the extension decides only when the bytes say nothing (for example a text OBJ with unusual content).
export function detectFormat(name, buf) {
  const ext = (/\.([^./\\]+)$/.exec(name)?.[1] ?? '').toLowerCase();
  const format = sniffFormat(buf) ?? (EXTS.includes(ext) ? ext : null);
  if (!format) throw new Error(`${name} is not a supported model. Choose a .glb, .gltf, .obj or .stl file`);
  return format;
}

async function parseModel(format, buf) {
  if (format === 'glb') return (await new GLTFLoader().parseAsync(buf, '')).scene;
  if (format === 'gltf') {
    const text = new TextDecoder().decode(buf);
    const json = JSON.parse(text);
    // Only data: URIs are self-contained; a .bin or texture file next to the .gltf is not available here.
    const external = [...(json.buffers ?? []), ...(json.images ?? [])].map((x) => x.uri).find((u) => u && !u.startsWith('data:'));
    if (external) throw new Error(`it refers to the external file "${external}". Export a single .glb, or embed the data in the .gltf`);
    return (await new GLTFLoader().parseAsync(text, '')).scene;
  }
  if (format === 'obj') return new OBJLoader().parse(new TextDecoder().decode(buf));
  return new THREE.Mesh(new STLLoader().parse(buf));
}

// Parses, normalises and re-exports a model as a binary GLB. Throws an Error with a message the user can act on.
// data is an ArrayBuffer. maxTriangles is injectable so tests can lower it.
export async function importModelFile({ name, data }, { maxTriangles = MAX_TRIANGLES } = {}) {
  if (data.byteLength > MAX_INPUT_BYTES) throw new Error(`${name} is ${mb(data.byteLength)}; the import limit is 25 MB`);
  const format = detectFormat(name, data);
  let root;
  try { root = await parseModel(format, data); } catch (e) { throw new Error(`${name} could not be read as ${format.toUpperCase()}: ${e.message}`); }

  const meshes = [];
  root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const triangles = meshes.reduce((n, m) => n + Math.floor((m.geometry.index ?? m.geometry.attributes.position)?.count / 3 || 0), 0);
  if (triangles > maxTriangles) throw new Error(`${name} has ${count(triangles)} triangles; the limit is ${count(maxTriangles)}. Simplify the model first`);
  if (!triangles) throw new Error(`${name} has no triangles to show`);

  const neutral = new THREE.MeshStandardMaterial(NEUTRAL);
  for (const m of meshes) {
    if (format !== 'glb') m.material = neutral; // OBJ/STL carry no usable materials
    if (format === 'stl') m.geometry.deleteAttribute('normal'); // STL normals are often zero; recompute from the faces
    if (!m.geometry.attributes.normal) m.geometry.computeVertexNormals();
    // Before merging, so vertices only join when position and normal match. Merging shrinks OBJ/STL output a lot.
    // shortcut: mergeVertices uses an absolute 1e-4 tolerance in file units, so a file in tiny units could merge real vertices; upgrade by normalising geometry first.
    if (format !== 'glb' && !m.geometry.index) m.geometry = mergeVertices(m.geometry);
  }

  // Centre on X/Z, sit on y=0, largest side 2 units. The fit goes on a holder node, so the GLB keeps the transform.
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);
  if (!(maxDim > 0)) throw new Error(`${name} has no size`);
  const k = 2 / maxDim;
  const c = box.getCenter(new THREE.Vector3());
  const holder = new THREE.Group().add(root);
  holder.scale.setScalar(k);
  holder.position.set(-c.x * k, -box.min.y * k, -c.z * k);

  const materials = new Set(meshes.flatMap((m) => [m.material].flat()));
  const glb = await new GLTFExporter().parseAsync(holder, { binary: true });
  if (glb.byteLength > MAX_GLB_BYTES) throw new Error(`The converted ${name} is ${mb(glb.byteLength)}; the asset library limit is 20 MB. Simplify the model first`);
  return { glb, name, stats: { meshes: meshes.length, triangles, materials: materials.size, bytes: glb.byteLength }, scale: k };
}

// Scene objects under root. The modeler tags them with userData.id; lights, grid, gizmos, outlines and ground carry userData.helper or no id.
// Hidden objects are skipped, so an export matches what is on screen.
function collect(root, ids) {
  const out = [];
  const walk = (o) => {
    if (!o.visible || o.userData.helper) return;
    if (o.userData.id !== undefined) { if (!ids || ids.includes(o.userData.id)) out.push(o); return; }
    o.children.forEach(walk);
  };
  [root].flat().forEach(walk);
  return out;
}

// format: 'glb' | 'obj' | 'stl'. ids: export only these schema ids (the modeler's selection). Positions are relative to root.
export async function exportScene(root, format, { ids, projectName } = {}) {
  if (!MIME[format]) throw new Error(`Unknown export format: ${format}`);
  const base = new THREE.Matrix4();
  if (!Array.isArray(root)) { root.updateWorldMatrix(true, false); base.copy(root.matrixWorld).invert(); }
  const group = new THREE.Group();
  for (const o of collect(root, ids)) {
    o.updateWorldMatrix(true, false);
    const m = o.matrixWorld.clone().premultiply(base);
    // A GLB object is a placeholder until its model loads; export the model, not the wireframe.
    let node = null;
    if (o.userData.type === 'glb') { if (o.userData.model) node = new THREE.Group().add(o.userData.model.clone()); }
    else node = o.clone(false);
    if (!node) continue;
    m.decompose(node.position, node.quaternion, node.scale);
    group.add(node);
  }
  if (!group.children.length) throw new Error('Nothing to export: add an object to the scene first');
  group.updateMatrixWorld(true);

  let data;
  if (format === 'glb') data = await new GLTFExporter().parseAsync(group, { binary: true });
  else if (format === 'obj') data = new OBJExporter().parse(group);
  else { const dv = new STLExporter().parse(group, { binary: true }); data = dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength); }
  return { blob: new Blob([data], { type: MIME[format] }), filename: safeFilename(projectName, format), mime: MIME[format] };
}

// "<project name>.<ext>" with only letters, digits and single hyphens, so it is safe in a download and in Content-Disposition.
export function safeFilename(projectName, ext) {
  const base = Array.from(String(projectName ?? '').normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')).slice(0, 60).join('');
  return `${base || 'kiln-scene'}.${String(ext).replace(/^\./, '')}`;
}
