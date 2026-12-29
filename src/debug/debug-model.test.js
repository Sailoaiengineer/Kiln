import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBreakpoints, debugKind, pausedLabel, firstFileFrame, endedLine } from './debug-model.js';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

test('breakpoints toggle, stay sorted, survive a reload and follow a renamed file', () => {
  const store = memory();
  const bp = createBreakpoints(store, 'kiln.bp.p1');
  let changes = 0;
  bp.onChange(() => changes++);
  assert.equal(bp.toggle('a.py', 5), true);
  assert.equal(bp.toggle('a.py', 2), true);
  assert.deepEqual(bp.lines('a.py'), [2, 5]);
  assert.equal(bp.toggle('a.py', 5), false);
  assert.deepEqual(bp.lines('a.py'), [2]);
  assert.equal(bp.set('a.py', [2]), false, 'no change, no save');
  bp.set('b.js', [3, 3, 0, 1.5, 7]);
  assert.deepEqual(bp.lines('b.js'), [3, 7]);
  assert.deepEqual(createBreakpoints(store, 'kiln.bp.p1').all(), { 'a.py': [2], 'b.js': [3, 7] });
  bp.move('a.py', 'src/a.py');
  assert.deepEqual(bp.list(), [{ path: 'b.js', line: 3 }, { path: 'b.js', line: 7 }, { path: 'src/a.py', line: 2 }]);
  bp.move('b.js', null);
  bp.set('src/a.py', []);
  assert.deepEqual(bp.all(), {});
  assert.ok(changes >= 5);
  assert.deepEqual(createBreakpoints({ getItem: () => '{bad', setItem() {} }, 'k').all(), {});
});

test('F5 debugs Python and JavaScript; the words for a stop and an end', () => {
  assert.equal(debugKind('x/main.py'), 'python');
  assert.equal(debugKind('app.mjs'), 'node');
  assert.equal(debugKind('page.html'), null);
  assert.equal(debugKind(null), null);
  assert.equal(pausedLabel('breakpoint'), 'Paused on breakpoint');
  assert.equal(pausedLabel('whatever'), 'Paused');
  assert.equal(firstFileFrame([{ path: null }, { path: 'a.py' }]), 1);
  assert.equal(firstFileFrame([{ path: null }]), 0);
  assert.equal(endedLine({ code: 0 }), 'The program ended (exit code 0).');
  assert.equal(endedLine({ code: null, message: 'No debugpy' }), 'No debugpy');
});
