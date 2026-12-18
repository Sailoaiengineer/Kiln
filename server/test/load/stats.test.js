import { test } from 'node:test';
import assert from 'node:assert/strict';
import { percentile, summarize, parseMarkers, parseSceneName } from './stats.js';

test('percentile uses nearest rank', () => {
  const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(sorted, 50), 50);
  assert.equal(percentile(sorted, 95), 95);
  assert.equal(percentile(sorted, 99), 99);
  assert.equal(percentile([7], 99), 7);
  assert.equal(percentile([], 50), null);
});

test('summarize sorts a copy and reports nulls without samples', () => {
  const samples = [30, 10, 20];
  const s = summarize(samples);
  assert.deepEqual(s, { n: 3, p50: 20, p95: 30, p99: 30, max: 30 });
  assert.deepEqual(samples, [30, 10, 20]);
  assert.deepEqual(summarize([]), { n: 0, p50: null, p95: null, p99: null, max: null });
});

test('parseMarkers reads every keystroke stamp in a fragment', () => {
  assert.deepEqual(parseMarkers('ab<3:12:1045.250>cd<0:0:0.001>'), [
    { k: 3, n: 12, t: 1045.25 },
    { k: 0, n: 0, t: 0.001 },
  ]);
  assert.deepEqual(parseMarkers('no stamps here <3:x:1.0>'), []);
});

test('parseSceneName reads drag stamps and ignores other names', () => {
  assert.deepEqual(parseSceneName('load 4.17 @2044.125'), { k: 4, n: 17, t: 2044.125 });
  assert.equal(parseSceneName('Load 0'), null);
  assert.equal(parseSceneName(undefined), null);
});
