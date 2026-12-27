import test from 'node:test';
import assert from 'node:assert/strict';
import { mixedEolFixes } from './eol.js';

const apply = (s) => mixedEolFixes(s).reduce((t, { at, del, ins }) => t.slice(0, at) + ins + t.slice(at + del), s);

test('only text with mixed line endings is rewritten, to LF', () => {
  for (const s of ['', 'one line', 'a\nb\n', 'a\r\nb\r\n']) assert.equal(apply(s), s);
  assert.equal(apply('a\r\nb\nc\r\n'), 'a\nb\nc\n');
  assert.equal(apply('a\rb\n\r\n'), 'a\nb\n\n');
});
