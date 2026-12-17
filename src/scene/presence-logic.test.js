import { test } from 'node:test';
import assert from 'node:assert/strict';
import { remoteSelections, resolveLocks, conflicts, peersList } from './presence-logic.js';

const ann = { id: 'u-ann', name: 'Ann', color: '#F97316' };
const bob = { id: 'u-bob', name: 'Bob', color: '#60A5FA' };
const st = (user, scene) => ({ user, scene });
const names = { cube: 'Cube', ball: 'Ball' };
const nameOf = (id) => names[id];

test('remoteSelections excludes me and states without a user', () => {
  const states = new Map([
    [1, st(ann, { selection: ['cube'] })],
    [2, { scene: { selection: ['ball'] } }],
    [3, st(bob, { selection: ['ball'] })],
  ]);
  const out = remoteSelections(states, 1);
  assert.deepEqual([...out.keys()], ['u-bob']);
  assert.deepEqual(out.get('u-bob'), { ids: ['ball'], color: bob.color, name: 'Bob' });
});

test('remoteSelections merges one user across tabs and de-duplicates ids', () => {
  const states = new Map([
    [5, st(bob, { selection: ['cube'] })],
    [6, st(bob, { selection: ['cube', 'ball'] })],
    [7, st(bob, null)],
  ]);
  const out = remoteSelections(states, 1);
  assert.equal(out.size, 1);
  assert.deepEqual(out.get('u-bob').ids.sort(), ['ball', 'cube']);
});

test('resolveLocks is empty when nobody drags', () => {
  const states = new Map([[2, st(bob, { selection: ['cube'], dragging: null })]]);
  assert.equal(resolveLocks(states, 1).size, 0);
});

test('resolveLocks reports an object another client is dragging', () => {
  const states = new Map([
    [1, st(ann, { dragging: null })],
    [2, st(bob, { dragging: 'cube' })],
  ]);
  const locks = resolveLocks(states, 1);
  assert.deepEqual(locks.get('cube'), { clientId: 2, user: bob });
});

test('resolveLocks: the lower clientId wins, and the loser sees the lock', () => {
  const states = new Map([
    [9, st(ann, { dragging: 'cube' })],
    [4, st(bob, { dragging: 'cube' })],
  ]);
  // Bob (4) holds the cube: Ann (9) sees his lock.
  assert.deepEqual(resolveLocks(states, 9).get('cube'), { clientId: 4, user: bob });
  // Bob is the holder, so no lock for him.
  assert.equal(resolveLocks(states, 4).has('cube'), false);
});

test('resolveLocks ignores states without a user', () => {
  const states = new Map([[2, { scene: { dragging: 'cube' } }]]);
  assert.equal(resolveLocks(states, 1).size, 0);
});

test('conflicts is true only when my drag lost to another client', () => {
  const states = new Map([
    [1, st(ann, { dragging: 'cube' })],
    [2, st(bob, { dragging: 'cube' })],
  ]);
  assert.equal(conflicts(states, 1, 'cube'), false, 'lowest id keeps its drag');
  assert.equal(conflicts(states, 2, 'cube'), true, 'higher id is cancelled');
});

test('conflicts is false without a drag of mine or without contention', () => {
  const states = new Map([[2, st(bob, { dragging: 'cube' })]]);
  assert.equal(conflicts(states, 1, null), false);
  assert.equal(conflicts(states, 1, 'ball'), false);
});

test('peersList names what each other user edits, or says Viewing', () => {
  const states = new Map([
    [1, st(ann, { selection: ['cube'] })],
    [2, st(bob, { selection: ['ball'], dragging: 'cube' })],
    [3, { scene: { selection: ['ball'] } }],
  ]);
  const list = peersList(states, 1, nameOf);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].user, bob);
  assert.equal(list[0].activity, 'Editing Cube');
  assert.equal(list[0].focusId, 'cube');
  assert.deepEqual(list[0].selectionNames, ['Ball']);

  const idle = peersList(new Map([[2, st(bob, { selection: [] })]]), 1, nameOf);
  assert.equal(idle[0].activity, 'Viewing');
  assert.equal(idle[0].focusId, null);
});

test('peersList falls back when an object name is unknown and merges tabs', () => {
  const states = new Map([
    [2, st(bob, { selection: ['gone'] })],
    [3, st(bob, { dragging: null })],
  ]);
  const [peer] = peersList(states, 1, nameOf);
  assert.equal(peer.activity, 'Editing an object');
  assert.deepEqual(peer.selectionNames, ['an object']);
});
