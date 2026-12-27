import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { bindScene } from './scene-sync.js';

// Strict stand-in for the modeler: throws on calls that the binding should never make.
class FakeModeler {
  constructor(label) { this.label = label; this.map = new Map(); this.calls = []; this.h = null; }
  addObject(obj) {
    if (this.map.has(obj.id)) throw new Error(`${this.label}: addObject duplicate ${obj.id}`);
    this.calls.push(['add', obj.id]);
    this.map.set(obj.id, structuredClone(obj));
  }
  updateObject(id, patch) {
    const o = this.map.get(id);
    if (!o) throw new Error(`${this.label}: updateObject unknown ${id}`);
    this.calls.push(['update', id]);
    Object.assign(o, structuredClone(patch));
  }
  removeObject(id) {
    if (!this.map.delete(id)) throw new Error(`${this.label}: removeObject unknown ${id}`);
    this.calls.push(['remove', id]);
  }
  getObject(id) { return this.map.get(id); }
  getObjects() { return [...this.map.values()]; }
  // The user's own edits: the modeler updates itself, then reports to the binding (not in calls).
  userAdd(obj) { this.map.set(obj.id, structuredClone(obj)); this.h.onLocalAdd(obj); }
  userChange(id, patch, phase = 'commit') { Object.assign(this.map.get(id), structuredClone(patch)); this.h.onLocalChange(id, patch, phase); }
  userRemove(id) { this.map.delete(id); this.h.onLocalRemove(id); }
}

function rng(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n) => Math.floor(next() * n), pick: (arr) => arr[Math.floor(next() * arr.length)] };
}

const NET = Symbol('net');

// Docs connected by forwarding 'update' events into an inbox; delivery order is chosen by the test.
class Net {
  constructor(seed) { this.rnd = rng(seed); this.docs = []; this.inbox = []; }
  peer(label, opts) {
    const doc = new Y.Doc();
    if (this.docs.length) { this.drain(); Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.docs[0]), NET); }
    doc.on('update', (u, origin) => {
      if (origin !== NET) for (const to of this.docs) if (to !== doc) this.inbox.push({ to, u });
    });
    this.docs.push(doc);
    const m = new FakeModeler(label);
    m.doc = doc;
    m.h = bindScene(doc, m, opts);
    return m;
  }
  deliver(i) {
    const [msg] = this.inbox.splice(i, 1);
    Y.applyUpdate(msg.to, msg.u, NET);
  }
  deliverRandom() { if (this.inbox.length) this.deliver(this.rnd.int(this.inbox.length)); }
  drain() { while (this.inbox.length) this.deliverRandom(); }
  drainInOrder() { while (this.inbox.length) this.deliver(0); }
  drainReversed() { while (this.inbox.length) this.deliver(this.inbox.length - 1); }
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const plain = (x) => JSON.parse(JSON.stringify(x));
const yState = (doc) => plain([...doc.getMap('objects').entries()]
  .map(([id, ym]) => ({ id, ...Object.fromEntries(ym.entries()) })).sort(byId));
const mState = (m) => plain(m.getObjects().sort(byId));

const cube = (id, extra = {}) => ({
  id, type: 'cube', name: id, position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
  color: '#CBD5E1', preset: 'Standard', roughness: 0.5, metalness: 0.1, opacity: 1, transmission: 0, order: 0,
  ...extra,
});

test('initial load pushes existing objects sorted by order; seed is written in one transaction', () => {
  const doc = new Y.Doc();
  let txs = 0;
  doc.on('afterTransaction', () => { txs++; });
  const m = new FakeModeler('a');
  m.h = bindScene(doc, m, { seed: [cube('c', { order: 2 }), cube('a', { order: 0 }), cube('b', { order: 1 })] });
  assert.equal(txs, 1);
  assert.deepEqual(m.calls, [['add', 'a'], ['add', 'b'], ['add', 'c']]);
  assert.deepEqual(yState(doc).map((o) => o.id), ['a', 'b', 'c']);

  const m2 = new FakeModeler('b');
  m2.h = bindScene(doc, m2, { seed: [cube('x')] });
  assert.equal(txs, 1, 'seed is ignored on a non-empty doc');
  assert.deepEqual(m2.calls.map((c) => c[1]), ['a', 'b', 'c']);
  assert.deepEqual(mState(m2), yState(doc));
});

test('add, move and remove propagate to the other modeler and never echo to the origin', () => {
  const net = new Net(1);
  const a = net.peer('a', { seed: [cube('c1')] });
  const b = net.peer('b');
  a.calls.length = 0; b.calls.length = 0;

  a.userAdd(cube('c2', { order: 1 }));
  net.drain();
  assert.deepEqual(b.getObject('c2'), a.getObject('c2'));

  a.userChange('c2', { position: [1, 0, 2] });
  net.drain();
  assert.deepEqual(b.getObject('c2').position, [1, 0, 2]);

  a.userRemove('c1');
  net.drain();
  assert.equal(b.getObject('c1'), undefined);

  assert.deepEqual(a.calls, [], 'origin modeler received no remote-apply calls for its own edits');
  assert.deepEqual(b.calls.map((c) => c[0]), ['add', 'update', 'remove']);
  assert.deepEqual(mState(b), yState(a.doc));
});

test('a drag (many live patches + commit) is one undo step', () => {
  const net = new Net(2);
  const a = net.peer('a', { seed: [cube('c1')] });
  const b = net.peer('b');
  assert.equal(a.h.canUndo(), false);

  for (let i = 1; i <= 20; i++) a.userChange('c1', { position: [i * 0.1, 0.5, 0] }, 'live');
  net.drainInOrder();
  assert.deepEqual(b.getObject('c1').position, [2, 0.5, 0]);
  assert.equal(b.calls.filter((c) => c[0] === 'update').length, 20, 'other user sees every live step');

  a.userChange('c1', { position: [2, 0.5, 0] }, 'commit');
  assert.equal(a.h.canUndo(), true);

  a.h.undo();
  assert.deepEqual(a.getObject('c1').position, [0, 0.5, 0]);
  net.drain();
  assert.deepEqual(b.getObject('c1').position, [0, 0.5, 0]);
  assert.equal(a.h.canUndo(), false, 'the whole drag was one step');
  assert.equal(a.h.canRedo(), true);

  a.h.redo();
  net.drain();
  assert.deepEqual(a.getObject('c1').position, [2, 0.5, 0]);
  assert.deepEqual(b.getObject('c1').position, [2, 0.5, 0]);
  assert.equal(a.h.canRedo(), false);
});

test('discrete changes are separate undo steps, and undo reaches the modeler', () => {
  const net = new Net(3);
  const a = net.peer('a');
  a.userAdd(cube('c1'));
  a.userChange('c1', { color: '#FF0000' });
  a.h.undo();
  assert.equal(a.getObject('c1').color, '#CBD5E1');
  a.h.undo();
  assert.equal(a.getObject('c1'), undefined);
  assert.equal(a.h.canUndo(), false);
  a.h.redo();
  a.h.redo();
  assert.equal(a.getObject('c1').color, '#FF0000');
  net.drain();
  assert.deepEqual(mState(a), yState(a.doc));
});

test("undo only undoes this user's changes", () => {
  const net = new Net(4);
  const a = net.peer('a', { seed: [cube('c1'), cube('c2', { order: 1 })] });
  const b = net.peer('b');
  a.userChange('c1', { position: [3, 0.5, 3] });
  b.userChange('c1', { color: '#00FF00' });
  b.userChange('c2', { color: '#0000FF' });
  net.drain();

  b.h.undo();
  b.h.undo();
  net.drain();
  for (const m of [a, b]) {
    assert.deepEqual(m.getObject('c1').position, [3, 0.5, 3], 'remote move survives b undo');
    assert.equal(m.getObject('c1').color, '#CBD5E1');
    assert.equal(m.getObject('c2').color, '#CBD5E1');
  }
  assert.equal(b.h.canUndo(), false);
  assert.equal(a.h.canUndo(), true);

  a.h.undo();
  net.drain();
  for (const m of [a, b]) assert.deepEqual(m.getObject('c1').position, [0, 0.5, 0]);
  assert.deepEqual(mState(a), yState(a.doc));
  assert.deepEqual(mState(b), yState(b.doc));
});

test('undo does not overwrite a newer remote change to the same key', () => {
  const net = new Net(5);
  const a = net.peer('a', { seed: [cube('c1')] });
  const b = net.peer('b');
  a.userChange('c1', { position: [1, 0.5, 0] });
  net.drain();
  b.userChange('c1', { position: [5, 0.5, 0] });
  net.drain();
  a.h.undo();
  net.drain();
  assert.deepEqual(a.getObject('c1').position, [5, 0.5, 0]);
  assert.deepEqual(b.getObject('c1').position, [5, 0.5, 0]);
});

test('remote delete during a local drag is not resurrected by the live or commit patches', () => {
  const net = new Net(6);
  const a = net.peer('a', { seed: [cube('c1'), cube('c2', { order: 1 })] });
  const b = net.peer('b');
  a.userChange('c1', { position: [1, 0.5, 0] }, 'live');
  // Race: b deletes c1 while a's drag is still in flight, so a's next patch is written before a hears of it.
  b.userRemove('c1');
  a.userChange('c1', { position: [2, 0.5, 0] }, 'live');
  net.drain();
  assert.equal(a.getObject('c1'), undefined);

  assert.doesNotThrow(() => a.h.onLocalChange('c1', { position: [3, 0.5, 0] }, 'commit'));
  net.drain();
  assert.equal(yState(a.doc).some((o) => o.id === 'c1'), false);
  assert.equal(b.getObject('c1'), undefined);
  assert.equal(a.getObject('c1'), undefined);
  assert.deepEqual(mState(a), yState(a.doc));

  a.h.undo();
  net.drain();
  assert.equal(yState(b.doc).some((o) => o.id === 'c1'), false, 'undo does not resurrect it either');
  assert.deepEqual(mState(a), yState(a.doc));
  assert.deepEqual(mState(b), yState(b.doc));
});

test('concurrent edits on different keys both survive', () => {
  const net = new Net(7);
  const a = net.peer('a', { seed: [cube('c1')] });
  const b = net.peer('b');
  a.userChange('c1', { position: [4, 0.5, 4] }, 'live');
  b.userChange('c1', { color: '#123456', roughness: 0.2 });
  net.drain();
  for (const m of [a, b]) {
    assert.deepEqual(m.getObject('c1').position, [4, 0.5, 4]);
    assert.equal(m.getObject('c1').color, '#123456');
    assert.equal(m.getObject('c1').roughness, 0.2);
  }
  assert.deepEqual(mState(a), yState(a.doc));
});

test('invalid local values are dropped, valid keys in the same patch still apply', () => {
  const net = new Net(8);
  const a = net.peer('a', { seed: [cube('c1')] });
  const b = net.peer('b');
  a.h.onLocalChange('c1', {
    position: [NaN, 0, 0], rotation: [1, 2], scale: [2, 2, 2], color: 'red', roughness: 2,
    metalness: -1, opacity: Infinity, order: 3, bogus: 1, id: 'hack', preset: 'Chrome', name: 'Renamed',
  }, 'commit');
  net.drain();
  const y = yState(a.doc);
  assert.deepEqual(y, yState(b.doc));
  assert.equal(y.length, 1);
  assert.equal(y[0].id, 'c1');
  assert.deepEqual(y[0].position, [0, 0.5, 0]);
  assert.deepEqual(y[0].rotation, [0, 0, 0]);
  assert.deepEqual(y[0].scale, [2, 2, 2]);
  assert.equal(y[0].color, '#CBD5E1');
  assert.equal(y[0].roughness, 1);
  assert.equal(y[0].metalness, 0);
  assert.equal(y[0].opacity, 1);
  assert.equal(y[0].order, 3);
  assert.equal(y[0].bogus, undefined);
  assert.equal(y[0].preset, 'Standard');
  assert.equal(y[0].name, 'Renamed');

  a.h.onLocalAdd({ id: 'bad', type: 'pyramid' });
  a.h.onLocalAdd({ type: 'cube' });
  net.drain();
  assert.deepEqual(yState(a.doc).map((o) => o.id), ['c1']);
  assert.doesNotThrow(() => a.h.onLocalChange('missing', { position: [1, 1, 1] }, 'commit'));
});

test('stack change listeners see can-undo / can-redo transitions', () => {
  const net = new Net(9);
  const a = net.peer('a');
  const seen = [];
  const off = a.h.onStackChange((s) => seen.push(s));
  a.userAdd(cube('c1'));
  a.h.undo();
  a.h.redo();
  off();
  a.userChange('c1', { color: '#111111' });
  assert.deepEqual(seen, [
    { canUndo: true, canRedo: false },
    { canUndo: false, canRedo: true },
    { canUndo: true, canRedo: false },
  ], 'one call per change of state');
});

test('destroy detaches the binding from the doc and the modeler', () => {
  const net = new Net(10);
  const a = net.peer('a', { seed: [cube('c1')] });
  const b = net.peer('b');
  b.h.destroy();
  const before = b.calls.length;
  a.userChange('c1', { color: '#222222' });
  net.drain();
  assert.equal(b.calls.length, before, 'destroyed binding ignores remote changes');
  assert.doesNotThrow(() => b.h.onLocalChange('c1', { color: '#333333' }));
  assert.equal(yState(a.doc)[0].color, '#222222');
});

test('delayed delivery in reverse order converges across three peers', () => {
  const net = new Net(11);
  const a = net.peer('a', { seed: [cube('c1'), cube('c2', { order: 1 })] });
  const b = net.peer('b');
  const c = net.peer('c');
  a.userChange('c1', { position: [1, 0.5, 0] }, 'live');
  a.userChange('c1', { position: [2, 0.5, 0] }, 'commit');
  b.userRemove('c2');
  b.userAdd(cube('c3', { order: 2 }));
  c.userChange('c1', { color: '#ABCDEF' });
  net.drainReversed();
  for (const m of [a, b, c]) assert.deepEqual(mState(m), yState(a.doc));
  assert.deepEqual(yState(a.doc).map((o) => o.id), ['c1', 'c3']);
});

test('fuzz: 3 peers x 200 random ops with shuffled, delayed delivery converge', () => {
  for (const seed of [21, 97]) {
    const net = new Net(seed);
    const rnd = net.rnd;
    const peers = [];
    peers.push(net.peer('p0', { seed: [cube('s1', { order: 0 }), cube('s2', { order: 1 })] }));
    peers.push(net.peer('p1'));
    peers.push(net.peer('p2'));
    const f = () => Math.round(rnd.next() * 1000) / 1000;
    const vec = () => [f() * 4 - 2, f() * 2, f() * 4 - 2];
    const hex = () => '#' + Math.floor(rnd.next() * 0xffffff).toString(16).padStart(6, '0');
    const patch = () => {
      const all = {
        position: vec, rotation: vec, scale: () => [0.5 + f(), 0.5 + f(), 0.5 + f()],
        color: hex, preset: () => rnd.pick(['Standard', 'Metal', 'Glass', 'Matte']),
        roughness: f, metalness: f, opacity: f, transmission: f, order: () => rnd.int(50),
      };
      const out = {};
      for (let n = 1 + rnd.int(3); n > 0; n--) { const k = rnd.pick(Object.keys(all)); out[k] = all[k](); }
      return out;
    };
    const newObj = (id) => cube(id, { type: rnd.pick(['cube', 'sphere', 'torus']), order: rnd.int(50), ...patch() });
    let n = 0;
    for (let i = 0; i < 200; i++) {
      peers.forEach((m, pi) => {
        const ids = [...m.map.keys()];
        const r = rnd.next();
        if (r < 0.15 || ids.length === 0) m.userAdd(newObj(`p${pi}-${++n}`));
        else if (r < 0.28) m.userRemove(rnd.pick(ids));
        else if (r < 0.55) m.userChange(rnd.pick(ids), patch(), 'live');
        else if (r < 0.75) m.userChange(rnd.pick(ids), patch(), 'commit');
        else if (r < 0.85) m.h.undo();
        else if (r < 0.93) m.h.redo();
        else m.userChange(rnd.pick(ids), patch(), 'commit');
      });
      for (let k = rnd.int(4); k > 0; k--) net.deliverRandom();
    }
    net.drain();
    const ref = yState(peers[0].doc);
    assert.ok(ref.length > 0, `seed ${seed}: scene should not be empty`);
    for (const m of peers) {
      assert.deepEqual(yState(m.doc), ref, `seed ${seed}: docs diverged`);
      assert.deepEqual(mState(m), ref, `seed ${seed}: modeler ${m.label} diverged from its doc`);
    }
  }
});

test('onRemote runs for edits from elsewhere and for undo, but not for the binding\'s own edits', () => {
  const doc = new Y.Doc();
  const other = new Y.Doc();
  const m = new FakeModeler('a');
  let refreshed = 0;
  m.h = bindScene(doc, m, { onRemote: () => { refreshed++; } });
  m.userAdd(cube('own'));
  assert.equal(refreshed, 0);
  other.getMap('objects').set('far', new Y.Map(Object.entries(cube('far')).filter(([k]) => k !== 'id')));
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
  assert.equal(refreshed, 1);
  assert.ok(m.getObject('far'));
  m.h.undo();
  assert.equal(refreshed, 2);
  assert.equal(m.getObject('own'), undefined);
});
