import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { isModelFile, modelName, starterFor, importLine, buildMessage, isFrameReply, runBuild, MODEL_MAX_BYTES } from './model.js';

test('model files are told apart by their double extension', () => {
  assert.equal(isModelFile('chair.model.js'), true);
  assert.equal(isModelFile('a/b/Lamp.MODEL.PY'), true);
  assert.equal(isModelFile('x.model.reel'), true);
  assert.equal(isModelFile('app.js'), false);
  assert.equal(isModelFile('model.js'), false);
  assert.equal(modelName('shop/chair.model.py'), 'chair');
});

test('each model kind has a starter that matches its language', () => {
  assert.match(starterFor('a.model.js'), /export default function/);
  assert.match(starterFor('a.model.py'), /scene\.export\(\)/);
  assert.match(starterFor('a.model.reel'), /<mesh /);
});

test('the import line leaves out the object when the project has one model', () => {
  assert.equal(importLine('Chair Shop', [{ name: 'oak' }], 'oak'), 'import from modeler (Chair Shop)');
  assert.equal(importLine('Chair Shop', [{ name: 'oak' }, { name: 'pine' }], 'pine'), 'import from modeler (Chair Shop) (pine)');
  assert.equal(importLine('Shop', [{ name: 'a' }, { name: 'b' }], 'Oak (old)'), 'import from modeler (Shop) "Oak (old)"');
  assert.equal(importLine('Café', [], 'crème 100%'), 'import from modeler (Café) (crème 100%)');
});

test('a build message carries only the model data and the request id', () => {
  assert.deepEqual(buildMessage('r1', { kind: 'specs', specs: [{ node: 'mesh' }] }), { kilnModel: 1, op: 'build', req: 'r1', kind: 'specs', code: undefined, specs: [{ node: 'mesh' }], html: undefined });
});

test('only the frame window, with an opaque origin and the marker, may answer', () => {
  const frame = { name: 'frame' };
  const ok = { source: frame, origin: 'null', data: { kilnModel: 1 } };
  assert.equal(isFrameReply(ok, frame), true);
  assert.equal(isFrameReply({ ...ok, source: { name: 'other' } }, frame), false, 'another window');
  assert.equal(isFrameReply({ ...ok, origin: 'https://kiln.example' }, frame), false, 'a real origin');
  assert.equal(isFrameReply({ ...ok, data: { kilnModel: 2 } }, frame), false);
  assert.equal(isFrameReply(ok, null), false);
});

// A fake window and event target, so the protocol runs in node.
let listeners, posted, frame;
beforeEach(() => {
  listeners = new Set(); posted = []; frame = { postMessage: (m, origin) => posted.push([m, origin]) };
  globalThis.addEventListener = (type, fn) => listeners.add(fn);
  globalThis.removeEventListener = (type, fn) => listeners.delete(fn);
});
afterEach(() => { delete globalThis.addEventListener; delete globalThis.removeEventListener; });
const send = (data, source = frame, origin = 'null') => [...listeners].forEach((fn) => fn({ data, source, origin }));
const model = { kind: 'js', code: 'export default () => null' };

test('a build waits for the viewer to be ready, then sends the model once', () => {
  const cancel = runBuild({ frameWindow: () => frame, model, onGlb: () => {}, onError: () => {} });
  send({ kilnModel: 1, op: 'ready' });
  send({ kilnModel: 1, op: 'ready' });
  assert.equal(posted.length, 1);
  assert.equal(posted[0][1], '*');
  assert.equal(posted[0][0].kind, 'js');
  assert.equal(posted[0][0].code, model.code);
  cancel();
});

test('a GLB from the frame is delivered once, and a stranger or a wrong request is ignored', () => {
  const got = [];
  const cancel = runBuild({ frameWindow: () => frame, model, onGlb: (b) => got.push(b), onError: () => got.push('err') });
  send({ kilnModel: 1, op: 'ready' });
  const req = posted[0][0].req;
  const buf = new ArrayBuffer(16);
  send({ kilnModel: 1, op: 'glb', req: 'not-mine', buffer: buf }, frame);
  send({ kilnModel: 1, op: 'glb', req, buffer: buf }, { postMessage() {} });
  assert.equal(got.length, 0, 'other window or other request');
  send({ kilnModel: 1, op: 'glb', req, buffer: buf }, frame);
  send({ kilnModel: 1, op: 'glb', req, buffer: buf }, frame);
  assert.deepEqual(got, [buf]);
  cancel();
});

test('an oversize or empty GLB is refused with an error', () => {
  const errs = [];
  runBuild({ frameWindow: () => frame, model, onGlb: () => errs.push('glb'), onError: (m) => errs.push(m), });
  send({ kilnModel: 1, op: 'ready' });
  const req = posted[0][0].req;
  send({ kilnModel: 1, op: 'glb', req, buffer: new ArrayBuffer(MODEL_MAX_BYTES + 1) }, frame);
  assert.deepEqual(errs, ['The model is empty or larger than the 20 MB limit']);
});

test('an error from the viewer carries its message and line', () => {
  const errs = [];
  runBuild({ frameWindow: () => frame, model, onGlb: () => errs.push('glb'), onError: (m, line) => errs.push([m, line]), });
  send({ kilnModel: 1, op: 'ready' });
  send({ kilnModel: 1, op: 'error', req: posted[0][0].req, message: 'boom', line: 4 }, frame);
  assert.deepEqual(errs, [['boom', 4]]);
});

test('a cancelled build reports nothing, and a silent one times out', async () => {
  const errs = [];
  const cancel = runBuild({ frameWindow: () => frame, model, onGlb: () => errs.push('glb'), onError: (m) => errs.push(m), timeoutMs: 5 });
  cancel();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(errs, []);
  runBuild({ frameWindow: () => frame, model, onGlb: () => errs.push('glb'), onError: (m) => errs.push(m), timeoutMs: 5 });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(errs, ['The model did not finish within 60 seconds']);
});
