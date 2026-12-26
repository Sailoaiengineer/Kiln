import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClosedEditors } from './closed-editors.js';

test('reopens the most recently closed file that still exists', () => {
  const closed = createClosedEditors();
  closed.remember('a.js');
  closed.remember('gone.js');
  closed.remember('b.js');
  assert.equal(closed.reopen((p) => p !== 'b.js'), 'gone.js');
  assert.equal(closed.reopen((p) => p === 'a.js'), 'a.js');
  assert.equal(closed.reopen(), null);
});
