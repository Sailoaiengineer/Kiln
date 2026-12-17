import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults, normalize, diff, presets, heldKeys, throttleWait } from './modeler-model.js';

test('defaults: plane lies flat, glb is named Model, material starts at Standard', () => {
  assert.deepEqual(defaults('plane').rotation, [-Math.PI / 2, 0, 0]);
  assert.deepEqual(defaults('cube').rotation, [0, 0, 0]);
  assert.equal(defaults('glb').name, 'Model');
  assert.equal(defaults('torus').name, 'Torus');
  assert.deepEqual({ ...defaults('cube') }.roughness, presets.Standard.roughness);
});

test('normalize: rejects a missing id, a non-string id or an unknown type', () => {
  assert.equal(normalize(null), null);
  assert.equal(normalize({ type: 'cube' }), null);
  assert.equal(normalize({ id: 7, type: 'cube' }), null);
  assert.equal(normalize({ id: 'x', type: 'pyramid' }), null);
});

test('normalize: fills every schema field for a bare object', () => {
  assert.deepEqual(normalize({ id: 'a', type: 'cube' }), {
    id: 'a', type: 'cube', name: 'Cube', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    color: '#CBD5E1', preset: 'Standard', roughness: 0.5, metalness: 0.1, opacity: 1, transmission: 0, order: 0,
  });
});

test('normalize: clamps material values to 0..1 and rounds to 4 decimals', () => {
  const s = normalize({ id: 'a', type: 'cube', roughness: 3, metalness: -2, opacity: 0.123456, transmission: 0.5 });
  assert.equal(s.roughness, 1);
  assert.equal(s.metalness, 0);
  assert.equal(s.opacity, 0.1235);
  assert.equal(s.transmission, 0.5);
});

test('normalize: rounds transforms and drops non-finite or wrong-length vectors to defaults', () => {
  const s = normalize({ id: 'a', type: 'sphere', position: [1.123456, 2, 3], rotation: [NaN, 0, 0], scale: [2, 2] });
  assert.deepEqual(s.position, [1.1235, 2, 3]);
  assert.deepEqual(s.rotation, [0, 0, 0]);
  assert.deepEqual(s.scale, [1, 1, 1]);
});

test('normalize: bad colour or preset fall back, and missing numbers come from the object preset', () => {
  const s = normalize({ id: 'a', type: 'cube', color: 'red', preset: 'Chrome' });
  assert.equal(s.color, '#CBD5E1');
  assert.equal(s.preset, 'Standard');
  assert.equal(normalize({ id: 'b', type: 'cube', color: '#f97316' }).color, '#F97316');
  const glass = normalize({ id: 'g', type: 'cube', preset: 'Glass' });
  assert.equal(glass.transmission, 0.9);
  assert.equal(glass.opacity, 0.6);
});

test('normalize: keeps assetId only on glb objects and trims names', () => {
  assert.equal(normalize({ id: 'a', type: 'glb', assetId: 'lantern' }).assetId, 'lantern');
  assert.equal('assetId' in normalize({ id: 'a', type: 'cube', assetId: 'lantern' }), false);
  assert.equal(normalize({ id: 'a', type: 'cube', name: '  Crate  ' }).name, 'Crate');
  assert.equal(normalize({ id: 'a', type: 'cube', name: '   ' }).name, 'Cube');
});

test('diff: returns only the changed keys with their new values', () => {
  const a = normalize({ id: 'a', type: 'cube', color: '#FFFFFF' });
  const b = { ...a, color: '#000000', name: 'Box' };
  assert.deepEqual(diff(a, b), { color: '#000000', name: 'Box' });
  assert.deepEqual(diff(a, a), {});
});

test('diff: arrays compare element-wise and numbers within 1e-4', () => {
  assert.deepEqual(diff({ position: [0, 0, 0], opacity: 1 }, { position: [0, 0.00005, 0], opacity: 1.00005 }), {});
  assert.deepEqual(diff({ position: [0, 0, 0] }, { position: [0, 0.001, 0] }), { position: [0, 0.001, 0] });
  assert.deepEqual(diff({ scale: [1, 1, 1] }, { scale: [1, 1] }), { scale: [1, 1] });
});

test('heldKeys: keeps buffered transform keys the local drag did not change', () => {
  const buffered = { position: [1, 0, 0], rotation: [0, 1, 0], color: '#000000' };
  assert.deepEqual(heldKeys(buffered, { position: [0.5, 0, 0] }), { rotation: [0, 1, 0] });
  assert.deepEqual(heldKeys(buffered, {}), { position: [1, 0, 0], rotation: [0, 1, 0] });
  assert.deepEqual(heldKeys(undefined, {}), {});
});

test('throttleWait: waits out the rest of the 50 ms window, never negative', () => {
  assert.equal(throttleWait(0, 100, 50), 0);
  assert.equal(throttleWait(100, 120, 50), 30);
  assert.equal(throttleWait(100, 100, 50), 50);
  assert.equal(throttleWait(100, 90, 50), 60);
});
