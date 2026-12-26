import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNavHistory } from './nav-history.js';

test('records locations and walks back and forward', () => {
  const h = createNavHistory();
  h.record({ path: 'a.js', line: 1, column: 1 });
  h.record({ path: 'b.js', line: 4, column: 2 });
  h.record({ path: 'b.js', line: 4, column: 2 });
  assert.deepEqual(h.back(), { path: 'a.js', line: 1, column: 1 });
  assert.equal(h.back(), null);
  assert.deepEqual(h.forward(), { path: 'b.js', line: 4, column: 2 });
  assert.equal(h.forward(), null);
});

test('a new record after going back drops the forward tail', () => {
  const h = createNavHistory();
  h.record({ path: 'a.js' });
  h.record({ path: 'b.js' });
  h.back();
  h.record({ path: 'c.js', line: 3, column: 1 });
  assert.equal(h.forward(), null);
  assert.deepEqual(h.back(), { path: 'a.js', line: 1, column: 1 });
});
