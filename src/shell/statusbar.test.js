import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cursorLabel, problemsSummary, onlineLabel } from './statusbar.js';

test('status bar text', () => {
  assert.equal(cursorLabel(12, 4), 'Ln 12, Col 4');
  assert.deepEqual(problemsSummary(2, 5), { errors: 2, warnings: 5 });
  assert.deepEqual(problemsSummary(-1, undefined), { errors: 0, warnings: 0 });
  assert.equal(onlineLabel(0), 'Only you');
  assert.equal(onlineLabel(3), '3 online');
});
