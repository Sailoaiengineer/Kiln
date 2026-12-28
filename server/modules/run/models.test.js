import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import { boot, makeUser, makeProject, addMember, wsClient } from '../../test/helpers.js';
import { modelKind, modelName, specsFromOutput, reelModelSource, KILN3D_SOURCE, MODEL_PAGE, MODEL_SECONDS, modelWorker, buildInWorker } from './models.js';

test('model files are recognised by their double extension, whatever the case', () => {
  assert.equal(modelKind('chair.model.js'), 'js');
  assert.equal(modelKind('a/b/Chair.MODEL.PY'), 'py');
  assert.equal(modelKind('lamp.model.reel'), 'reel');
  assert.equal(modelKind('app.js'), null);
  assert.equal(modelKind('model.js'), null);
  assert.equal(modelKind('chair.model.js.bak'), null);
  assert.equal(modelName('a/chair.model.py'), 'chair');
});

test('specs come from the last marked line; anything else is no model', () => {
  const good = '[{"node":"mesh","shape":"sphere"}]';
  assert.deepEqual(specsFromOutput(`hello\n@@kiln3d ${good}\n`), [{ node: 'mesh', shape: 'sphere' }]);
  assert.deepEqual(specsFromOutput(`@@kiln3d [{"node":"group"}]\n@@kiln3d ${good}\n`), [{ node: 'mesh', shape: 'sphere' }]);
  assert.equal(specsFromOutput('no marker'), null);
  assert.equal(specsFromOutput('@@kiln3d {not json'), null);
  assert.equal(specsFromOutput('@@kiln3d {"node":"mesh"}'), null, 'an object is not a list of nodes');
  assert.equal(specsFromOutput('@@kiln3d [1, 2]'), null);
});

test('a Reel model without a scene is wrapped on the same line; one with a scene is left alone', () => {
  assert.equal(reelModelSource('<mesh shape="sphere"/>'), '<reel title="3D model"><scene alt="3D model"><mesh shape="sphere"/></scene></reel>');
  assert.equal(reelModelSource('<scene alt="x"><mesh/></scene>'), '<scene alt="x"><mesh/></scene>');
});

test('the viewer page is inline and imports only the shared engine and three through the import map', () => {
  assert.match(MODEL_PAGE, /import \{ buildNodes, mountViewer, exportGLB \} from 'kiln-model';/);
  assert.match(MODEL_PAGE, /parent\.postMessage\(\{ kilnModel: 1, \.\.\.m \}/);
  assert.doesNotMatch(MODEL_PAGE, /<script[^>]+src=/, 'no fetched scripts: the model code arrives by message');
  assert.match(MODEL_PAGE, /e\.source !== parent/, 'only the parent window may send a build');
  assert.match(MODEL_PAGE, /MAX_BYTES = 20971520/);
  assert.match(MODEL_PAGE, new RegExp(`buildInWorker\\(workerUrl, d\\.code, import\\.meta\\.resolve\\('three'\\), ${MODEL_SECONDS}\\)`), 'the model code runs only in the worker');
  const dir = mkdtempSync(join(tmpdir(), 'model-page-'));
  writeFileSync(join(dir, 'page.mjs'), /<script type="module">([\s\S]*?)<\/script>/.exec(MODEL_PAGE)[1]);
  execFileSync(process.execPath, ['--check', join(dir, 'page.mjs')]); // the embedded functions are valid where they land
});

// The worker in node: the exact modelWorker source, with node's worker thread standing in for a Web Worker. Node cannot
// import blob: URLs, so a blob becomes a data: URL with the same text (lines stay the same).
const THREE_URL = new URL('./reel/runtime/three.js', import.meta.url).href; // the three the preview serves
const WORKER_URL = 'data:text/javascript,' + encodeURIComponent(`
import { parentPort } from 'node:worker_threads';
globalThis.self = globalThis;
globalThis.postMessage = (m) => parentPort.postMessage(m);
globalThis.Blob = class { constructor(parts) { this.text = parts.join(''); } };
URL.createObjectURL = (b) => 'data:text/javascript;base64,' + Buffer.from(b.text).toString('base64');
URL.revokeObjectURL = () => {};
(${modelWorker})();
parentPort.on('message', (data) => self.onmessage({ data }));
`);
class FakeWebWorker {
  constructor(url) {
    this.w = new NodeWorker(new URL(url));
    this.w.on('message', (data) => this.onmessage?.({ data }));
    this.w.on('error', (err) => this.onerror?.({ message: err.message }));
  }
  postMessage(m) { this.w.postMessage(m); }
  terminate() { this.w.terminate(); }
}
const build = async (code, seconds = MODEL_SECONDS) => {
  globalThis.Worker = FakeWebWorker;
  try { return await buildInWorker(WORKER_URL, code, THREE_URL, seconds); } finally { delete globalThis.Worker; }
};

test('a normal model builds in the worker and comes back as the same object', async () => {
  const out = await build(`import * as THREE from 'three';
export default function () {
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.8, 48, 32), new THREE.MeshStandardMaterial({ color: '#F97316', roughness: 0.4 }));
  body.position.y = 0.8;
  body.rotation.set(0.1, 0.2, 0.3);
  group.scale.setScalar(2);
  group.add(body);
  return group;
}`);
  const THREE = await import(THREE_URL);
  const group = await new THREE.ObjectLoader().parseAsync(out.json); // what the viewer page does with the answer
  const body = group.children[0];
  assert.equal(group.type, 'Group');
  assert.equal(body.geometry.type, 'SphereGeometry');
  assert.equal(body.geometry.parameters.widthSegments, 48);
  assert.equal(body.material.color.getHexString(), 'f97316');
  assert.equal(body.material.roughness, 0.4);
  assert.ok(Math.abs(body.position.y - 0.8) < 1e-9 && Math.abs(body.rotation.z - 0.3) < 1e-9 && Math.abs(group.scale.x - 2) < 1e-9, 'where it was put');
  assert.deepEqual(await build('export default () => [{ node: "mesh", shape: "box" }]'), { specs: [{ node: 'mesh', shape: 'box' }] });
});

test("the model's console lines reach the page's console, capped", async (t) => {
  const seen = [];
  t.mock.method(console, 'log', (...a) => seen.push(a));
  await build('console.log("hi", { a: 1 });\nexport default () => { for (let i = 0; i < 2000; i++) console.log(i); return [{ node: "group" }]; }');
  assert.deepEqual(seen[0], ['hi', '{"a":1}']);
  assert.equal(seen.length, 500);
});

test('an endless loop is stopped after the time limit and reported; the next model still builds', async () => {
  for (const code of ['export default function () { while (true) {} }', 'while (true) {}\nexport default () => null', 'export default () => new Promise(() => {})']) {
    const started = Date.now();
    await assert.rejects(build(code, 1), { message: 'The model took longer than 1 seconds to build and was stopped' });
    assert.ok(Date.now() - started < 5000, 'stopped at the limit, not later');
  }
  assert.deepEqual(await build('export default () => ({ node: "group" })'), { specs: [{ node: 'group' }] });
});

test('a model error comes back with the line of the file', async () => {
  await assert.rejects(build("import * as THREE from 'three';\nexport default function () {\n  throw new Error('no legs');\n}"), (err) => {
    assert.equal(err.message, 'no legs');
    assert.equal(err.line, 3);
    return true;
  });
  await assert.rejects(build('export const x = 1;'), { message: 'The model must export a default function' });
  await assert.rejects(build('export default () => 42'), { message: /must return a THREE\.Object3D or an array of node specs/ });
});

test('kiln3d prints the node specs Reel expects, on one marked line', { skip: !hasPython() }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'kiln3d-'));
  writeFileSync(join(dir, 'kiln3d.py'), KILN3D_SOURCE);
  writeFileSync(join(dir, 'model.py'), [
    'import kiln3d as k',
    's = k.Scene()',
    "s.add(k.Mesh('sphere', material='gloss', color='#F97316', pos=(0, 1, 0), size=0.8, float_=0.2))",
    "s.add(k.Group(name='arm', rot=(0, 90, 0)).add(k.lathe([(0, 0), (1, 0.5), (0, 1)])))",
    's.add(k.custom([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [(0, 1, 2)], material="metal"))',
    's.export()',
  ].join('\n'));
  const out = execFileSync('python3', ['-I', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); import runpy; runpy.run_path(sys.argv[2])', dir, join(dir, 'model.py')], { encoding: 'utf8' });
  const specs = specsFromOutput(out);
  assert.deepEqual(specs[0], { node: 'mesh', shape: 'sphere', material: 'gloss', color: '#F97316', pos: '0 1 0', size: '0.8', float: '0.2' });
  assert.equal(specs[1].node, 'group');
  assert.equal(specs[1].rot, '0 90 0');
  assert.equal(specs[1].children[0].shape, 'lathe');
  assert.equal(specs[1].children[0].points, '0 0, 1 0.5, 0 1');
  assert.deepEqual(JSON.parse(specs[2].points), [[0, 0, 0], [1, 0, 0], [0, 1, 0]]);
  assert.deepEqual(JSON.parse(specs[2].faces), [[0, 1, 2]]);
});

function hasPython() {
  try { execFileSync('python3', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

async function setup(files) {
  const t = await boot();
  const owner = makeUser(t.ctx.db, 'Owner');
  const viewer = makeUser(t.ctx.db, 'Viewer');
  const outsider = makeUser(t.ctx.db, 'Outsider');
  const projectId = makeProject(t.ctx.db, owner.user.id);
  addMember(t.ctx.db, projectId, viewer.user.id, 'Viewer');
  t.ctx.services.sync = { getProjectFiles: async () => new Map(Object.entries(files)) };
  return { t, owner, viewer, outsider, projectId };
}

test('a JS model is handed to the viewer, not run here; Viewers may look at it', async () => {
  const code = 'export default function () { return null; }';
  const { t, viewer, projectId } = await setup({ 'chair.model.js': code });
  try {
    const c = wsClient(t.port, viewer.token); await c.opened;
    const started = await c.request({ t: 'run.start', projectId, entry: 'chair.model.js' });
    assert.equal(started.t, 'run.start.ok');
    assert.deepEqual(started.model, { kind: 'js', code, name: 'chair' });
    c.close();
  } finally { await t.close(); }
});

test('a Reel model compiles on the server and its exit carries the page; a Viewer may run it', async () => {
  const { t, viewer, projectId } = await setup({ 'lamp.model.reel': '<mesh shape="sphere" pos="0 1 0"/>' });
  try {
    const c = wsClient(t.port, viewer.token); await c.opened;
    const started = await c.request({ t: 'run.start', projectId, entry: 'lamp.model.reel' });
    assert.equal(started.t, 'run.start.ok');
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 20000);
    assert.equal(exit.code, 0, JSON.stringify(exit.diagnostics));
    assert.equal(exit.model.kind, 'reel');
    assert.match(exit.model.html, /data-node="mesh"|<mesh /, 'the page the viewer builds from');
    c.close();
  } finally { await t.close(); }
});

test('a .reel page that imports a model Kiln does not have shows it as a Problem with its name', async () => {
  const page = '<reel title="x">\n<p>hi</p>\n<model src="modeler/Nope%20Shop/chair"></model>\n</reel>\n';
  const { t, owner, projectId } = await setup({ 'page.reel': page });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const started = await c.request({ t: 'run.start', projectId, entry: 'page.reel' });
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 20000);
    assert.equal(exit.code, 1);
    assert.deepEqual(exit.diagnostics.map((d) => [d.file, d.line, d.severity]), [['page.reel', 3, 'error']]);
    assert.match(exit.diagnostics[0].message, /^import from modeler: No project named "Nope Shop" that you can open/);
    c.close();
  } finally { await t.close(); }
});

test('a Python model runs in the sandbox with kiln3d and its exit carries the specs', { skip: !hasPython() }, async () => {
  const py = 'import kiln3d as k\nk.Scene().add(k.Mesh("box", color="#60A5FA")).export()\n';
  const { t, owner, viewer, projectId } = await setup({ 'cube.model.py': py });
  try {
    const denied = wsClient(t.port, viewer.token); await denied.opened;
    const refused = await denied.request({ t: 'run.start', projectId, entry: 'cube.model.py' });
    assert.equal(refused.t, 'run.start.error', 'Python runs need Editor, like every program');
    denied.close();

    const c = wsClient(t.port, owner.token); await c.opened;
    const started = await c.request({ t: 'run.start', projectId, entry: 'cube.model.py' });
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 30000);
    assert.equal(exit.code, 0, JSON.stringify(exit.diagnostics));
    assert.deepEqual(exit.model, { kind: 'specs', specs: [{ node: 'mesh', shape: 'box', color: '#60A5FA' }] });
    c.close();
  } finally { await t.close(); }
});

test('a Python model that prints no nodes fails with a Problem that says how to fix it', { skip: !hasPython() }, async () => {
  const { t, owner, projectId } = await setup({ 'empty.model.py': 'print("hi")\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const started = await c.request({ t: 'run.start', projectId, entry: 'empty.model.py' });
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 30000);
    assert.equal(exit.code, 1);
    assert.equal(exit.model, undefined);
    assert.ok(exit.diagnostics.some((d) => d.file === 'empty.model.py' && /scene\.export\(\)/.test(d.message)), JSON.stringify(exit.diagnostics));
    c.close();
  } finally { await t.close(); }
});

test('outsiders cannot start a model run', async () => {
  const { t, outsider, projectId } = await setup({ 'chair.model.js': 'export default () => null' });
  try {
    const c = wsClient(t.port, outsider.token); await c.opened;
    const r = await c.request({ t: 'run.start', projectId, entry: 'chair.model.js' });
    assert.equal(r.t, 'run.start.error');
    c.close();
  } finally { await t.close(); }
});
