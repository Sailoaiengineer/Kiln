import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaults, normalize, diff, finalTransform, mayDelete, presets, heldKeys, throttleWait,
  copyName, freeName, selectionCentre, groundOffset, normalizeSnap, snapOn, effectiveSnap, SNAP_DEFAULTS, viewOffset, frameDistance, disposeTree,
} from './modeler-model.js';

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

test('freeName: the base name first, then the first number not taken', () => {
  assert.equal(freeName('Sphere', new Set()), 'Sphere');
  assert.equal(freeName('Sphere', new Set(['Sphere'])), 'Sphere 2');
  assert.equal(freeName('Sphere', new Set(['Sphere', 'Sphere 2', 'Cube']) ), 'Sphere 3');
  assert.equal(freeName('Sphere', new Set(['Sphere 2'])), 'Sphere');
});

test('copyName: first free number after the base, replacing an existing number', () => {
  assert.equal(copyName('Cube', new Set(['Cube'])), 'Cube 2');
  assert.equal(copyName('Cube', new Set(['Cube', 'Cube 2'])), 'Cube 3');
  assert.equal(copyName('Cube 2', new Set(['Cube', 'Cube 2'])), 'Cube 3');
  assert.equal(copyName('Cube 2', new Set(['Cube 2', 'Cube 3', 'Cube 4'])), 'Cube 5');
  assert.equal(copyName('Model', new Set(['Cube'])), 'Model 2');
});

test('selectionCentre: average of the positions, null for an empty selection', () => {
  assert.deepEqual(selectionCentre([[0, 0, 0], [2, 4, -2]]), [1, 2, -1]);
  assert.deepEqual(selectionCentre([[3, 1, 1]]), [3, 1, 1]);
  assert.equal(selectionCentre([]), null);
});

test('groundOffset: lifts or sinks the lowest bottom to y = 0, zero when already there', () => {
  assert.equal(groundOffset([0.5, 2]), -0.5);
  assert.equal(groundOffset([-1, 3]), 1);
  assert.equal(groundOffset([0.0000001]), 0);
  assert.equal(groundOffset([]), 0);
});

test('normalizeSnap: keeps positive finite steps, everything else is off', () => {
  assert.deepEqual(normalizeSnap({ translate: 0.5, rotateDeg: 45, scale: 0.1 }), { translate: 0.5, rotateDeg: 45, scale: 0.1 });
  assert.deepEqual(normalizeSnap({ translate: 0, rotateDeg: -15, scale: NaN }), { translate: null, rotateDeg: null, scale: null });
  assert.deepEqual(normalizeSnap(), { translate: null, rotateDeg: null, scale: null });
  assert.equal(snapOn(normalizeSnap({ rotateDeg: 15 })), true);
  assert.equal(snapOn(normalizeSnap({})), false);
});

test('effectiveSnap: Ctrl inverts each channel; without Ctrl the config is used as is', () => {
  const on = { translate: 1, rotateDeg: null, scale: null };
  assert.equal(effectiveSnap(on, false), on);
  assert.deepEqual(effectiveSnap(on, true), { translate: null, rotateDeg: SNAP_DEFAULTS.rotateDeg, scale: SNAP_DEFAULTS.scale });
  const off = { translate: null, rotateDeg: null, scale: null };
  assert.deepEqual(effectiveSnap(off, true), SNAP_DEFAULTS);
});

test('viewOffset: unit axes for front, right and top, perspective angle for persp, null for unknown views', () => {
  assert.deepEqual(viewOffset('front', 5), [0, 0, 5]);
  assert.deepEqual(viewOffset('right', 2), [2, 0, 0]);
  const top = viewOffset('top', 4);
  assert.ok(Math.abs(Math.hypot(...top) - 4) < 1e-9 && top[1] > 3.99 && Math.abs(top[0]) < 1e-9);
  const p = viewOffset('persp', 10);
  assert.ok(Math.abs(Math.hypot(...p) - 10) < 1e-9);
  assert.equal(viewOffset('constructor', 1), null);
  assert.equal(viewOffset('back', 1), null);
});

test('frameDistance: grows with the radius and stays outside the sphere', () => {
  assert.ok(frameDistance(2, 50) > frameDistance(1, 50));
  assert.ok(frameDistance(1, 50) > 1);
});

test('returning to start commits the last live field but leaves untouched fields to peers', () => {
  const start = { position: [0,0,0], scale: [1,1,1] };
  assert.deepEqual(finalTransform(start, { position: [1,0,0] }, start), { position: [0,0,0] });
  assert.deepEqual(finalTransform(start, undefined, start), {});
});

test('neither a local lock nor an active peer drag allows deletion', () => {
  assert.equal(mayDelete({ locked: true }), false);
  assert.equal(mayDelete({ lockedBy: 'peer' }), false);
  assert.equal(mayDelete({}), true);
});

test('disposeTree frees geometries, materials and their textures', () => {
  const freed = [];
  const tex = (n) => ({ isTexture: true, dispose: () => freed.push(n) });
  const mat = (n, extra = {}) => ({ ...extra, color: {}, dispose: () => freed.push(n) });
  const nodes = [
    { geometry: { dispose: () => freed.push('g1') }, material: mat('m1', { map: tex('map'), normalMap: tex('nrm') }) },
    { geometry: { dispose: () => freed.push('g2') }, material: [mat('m2'), mat('m3', { emissiveMap: tex('em') })] },
    {}, // a plain group
  ];
  disposeTree({ traverse: (fn) => nodes.forEach(fn) });
  assert.deepEqual(freed.sort(), ['em', 'g1', 'g2', 'm1', 'm2', 'm3', 'map', 'nrm'].sort());
  assert.doesNotThrow(() => disposeTree(null));
});
