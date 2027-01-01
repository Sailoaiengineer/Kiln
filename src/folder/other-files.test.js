import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatSize } from './other-files.js';

test('formatSize: bytes, KB and MB in plain words', () => {
  assert.equal(formatSize(0), '0 B');
  assert.equal(formatSize(1023), '1023 B');
  assert.equal(formatSize(1536), '1.5 KB');
  assert.equal(formatSize(12 * 1024 * 1024), '12 MB');
  assert.equal(formatSize(2 * 1024 ** 3), '2.0 GB');
});
