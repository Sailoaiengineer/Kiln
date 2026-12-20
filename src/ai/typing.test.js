import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_CPS, MAX_LAG_S, commonPrefix, typeStep, minimalEdit, liveRegion } from './typing.js';

// Runs frames of `ms` each until the shown text reaches the target; returns the frame count and the shown texts.
const run = (target, shown = '', ms = 1000 / 60, cps) => {
  let carry = 0, frames = 0;
  while (shown !== target && frames < 100000) {
    ({ text: shown, carry } = typeStep(target, shown, ms, carry, cps));
    frames++;
  }
  return { frames, shown };
};

test('reveals at the base pace when only a little is ahead', () => {
  let shown = '', carry = 0;
  const target = 'x'.repeat(20); // small remainder: the base pace decides
  for (let i = 0; i < 30; i++) ({ text: shown, carry } = typeStep(target, shown, 1000 / 60, carry));
  // Half a second at 60 cps is about 30 characters, so the 20 are all shown by then.
  assert.equal(shown.length, 20);
  // A big backlog is worked off faster than the base pace (see the catch-up test).
  assert.ok(typeStep('x'.repeat(600), '', 1000 / 60, 0).text.length > 2);
});

test('fractional pace still moves on every frame at slow rates', () => {
  let shown = '', carry = 0;
  const seen = [];
  const target = 'a'.repeat(30);
  for (let i = 0; i < 30; i++) {
    ({ text: shown, carry } = typeStep(target, shown, 1000 / 60, carry, 40));
    seen.push(shown.length);
  }
  assert.ok(seen[29] >= 19 && seen[29] <= 21, `about 20 chars in 0.5 s at 40 cps, got ${seen[29]}`);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1]);
});

test('catches up when far behind: the lag stays under about 1.5 s', () => {
  // The stream adds 30 characters every frame (1800 cps), far faster than the base pace.
  let target = '', shown = '', carry = 0, worst = 0;
  for (let f = 0; f < 120; f++) {
    target += 'x'.repeat(30);
    const before = shown.length;
    ({ text: shown, carry } = typeStep(target, shown, 1000 / 60, carry));
    const perSec = (shown.length - before) * 60;
    if (perSec > 0) worst = Math.max(worst, (target.length - shown.length) / perSec);
  }
  assert.ok(worst <= MAX_LAG_S + 0.5, `lag ${worst} s`);
});

test('finishes a realistic target after the stream stops', () => {
  const { frames, shown } = run('const total = items.reduce((a, b) => a + b.price, 0);\n'.repeat(3));
  assert.ok(shown.endsWith('\n'));
  assert.ok(frames / 60 < 10, `finished in ${frames / 60} s`);
  assert.equal(run('hello').shown, 'hello');
  assert.equal(run('').shown, '');
  assert.equal(run('a\u{1F600}b'.repeat(20)).shown.length, ('a\u{1F600}b'.repeat(20)).length);
});

test('never splits a surrogate pair', () => {
  const target = '\u{1F600}'.repeat(50);
  let shown = '', carry = 0;
  for (let i = 0; i < 200 && shown !== target; i++) {
    ({ text: shown, carry } = typeStep(target, shown, 7, carry, 13));
    assert.equal(shown, target.slice(0, shown.length));
    assert.ok(!/[\ud800-\udbff]$/.test(shown), 'ends in a lone high surrogate');
  }
});

test('goes back only to the common prefix when the target changes earlier', () => {
  const { text } = typeStep('const a = 2;', 'const a = 1; more', 0);
  assert.equal(text, 'const a = ');
  assert.equal(commonPrefix('abc', 'abd'), 2);
  assert.equal(typeStep('abc', 'abcdef', 16).text, 'abc', 'a shorter target stops at the target');
});

test('keeps shown text when the target only grows', () => {
  const first = typeStep('hello world', '', 1000).text;
  assert.ok(first.length > 0 && 'hello world'.startsWith(first));
  const next = typeStep('hello world, again', first, 0).text;
  assert.equal(next, first);
});

test('minimalEdit gives the single changed range', () => {
  assert.deepEqual(minimalEdit('abcdef', 'abcXYZdef'), { start: 3, end: 3, text: 'XYZ' });
  assert.deepEqual(minimalEdit('abc', 'abc'), { start: 3, end: 3, text: '' });
  assert.deepEqual(minimalEdit('one two three', 'one three'), { start: 5, end: 9, text: '' });
  assert.deepEqual(minimalEdit('', 'new'), { start: 0, end: 0, text: 'new' });
  const a = 'function f() {\n  return 1;\n}\n', b = 'function f() {\n  return 2;\n  // ok\n}\n';
  const e = minimalEdit(a, b);
  assert.equal(a.slice(0, e.start) + e.text + a.slice(e.end), b);
});

test('liveRegion splits a file around the search block', () => {
  assert.deepEqual(liveRegion('a\nOLD\nb', 'OLD', 'NEW'), { found: true, head: 'a\n', tail: '\nb', target: 'NEW' });
  assert.deepEqual(liveRegion('abc', '', 'whole'), { found: true, head: '', tail: '', target: 'whole' });
  assert.deepEqual(liveRegion('abc', 'zzz', 'x'), { found: false, head: 'abc', tail: '', target: '' });
});
