import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupRepeats, countLevels, filterRows, oneLine, isLongEntry, refFile, splitRefs, recall, pushHistory, fitScale, dimsLabel, VIEWPORTS } from './preview-logic.js';

const CAP = 'AbCdEfGhIjKlMnOpQrStUv'; // 22 characters, like a real capability id

test('groupRepeats merges consecutive identical entries and keeps the first id', () => {
  const rows = groupRepeats([
    { id: 1, level: 'log', text: 'tick' },
    { id: 2, level: 'log', text: 'tick' },
    { id: 3, level: 'log', text: 'tick' },
    { id: 4, level: 'error', text: 'tick' },
    { id: 5, level: 'log', text: 'tick' },
  ]);
  assert.deepEqual(rows.map((r) => [r.id, r.level, r.count]), [[1, 'log', 3], [4, 'error', 1], [5, 'log', 1]]);
});

test('groupRepeats does not mutate its input', () => {
  const entries = [{ id: 1, level: 'log', text: 'a' }, { id: 2, level: 'log', text: 'a' }];
  groupRepeats(entries);
  assert.equal(entries[0].count, undefined);
});

test('countLevels counts every repeat, and filterRows keeps the chosen level group', () => {
  const rows = groupRepeats([
    { id: 1, level: 'log', text: 'a' }, { id: 2, level: 'info', text: 'b' }, { id: 3, level: 'debug', text: 'c' },
    { id: 4, level: 'table', text: 'd' }, { id: 5, level: 'result', text: '3' }, { id: 6, level: 'echo', text: '1+2' },
    { id: 7, level: 'warn', text: 'w' }, { id: 8, level: 'error', text: 'e' }, { id: 9, level: 'error', text: 'e' },
  ]);
  assert.deepEqual(countLevels(rows), { all: 9, error: 2, warn: 1, log: 6 });
  assert.deepEqual(filterRows(rows, 'error').map((r) => r.text), ['e']);
  assert.deepEqual(filterRows(rows, 'warn').map((r) => r.text), ['w']);
  assert.equal(filterRows(rows, 'log').length, 6);
  assert.equal(filterRows(rows, 'all').length, rows.length);
});

test('oneLine collapses pretty JSON to a single line and truncates long text', () => {
  assert.equal(oneLine('{\n  "a": 1,\n  "b": [\n    2\n  ]\n}'), '{ "a": 1, "b": [ 2 ] }');
  const long = oneLine('x'.repeat(300), 20);
  assert.equal(long.length, 20);
  assert.ok(long.endsWith('…'));
  assert.equal(isLongEntry('{\n  "a": 1\n}'), true, 'multi-line is collapsible');
  assert.equal(isLongEntry('y'.repeat(161)), true);
  assert.equal(isLongEntry('short'), false);
});

test('splitRefs links a Chrome-style stack frame with the ?r= query the frame adds', () => {
  const line = `    at render (https://kiln.test/preview/${CAP}/js/app.js?r=1712345678901:12:5)`;
  assert.deepEqual(splitRefs(line), [
    { text: '    at render (' },
    { text: 'js/app.js:12:5', file: 'js/app.js', line: 12, column: 5 },
    { text: ')' },
  ]);
});

test('splitRefs handles a Firefox-style frame and the directory (index.html) form', () => {
  const ff = splitRefs(`render@http://localhost:5173/preview/${CAP}/app.js?r=1:3:4`)[1];
  assert.deepEqual([ff.file, ff.line, ff.column], ['app.js', 3, 4]);
  const dir = splitRefs(`    at <anonymous> (http://localhost:5173/preview/${CAP}/?r=99:4:2)`)[1];
  assert.deepEqual([dir.file, dir.line, dir.column], ['index.html', 4, 2]);
});

test('splitRefs decodes unusual file names the way the browser percent-encodes them', () => {
  const cases = [
    ['my%20file%20(1).js', 'my file (1).js'],
    ['what%3F.js', 'what?.js'],
    ['a%23b.js', 'a#b.js'],
    ['100%25.js', '100%.js'],
    ['a%3Ab.js', 'a:b.js'],
    ['%E2%9C%93%20ok.js', '✓ ok.js'],
    ['weird%E0%A4%A.js', 'weird%E0%A4%A.js'], // malformed escape: keep the raw text rather than throw
    ['src/a%20b/c.js', 'src/a b/c.js'],
  ];
  for (const [raw, file] of cases) {
    const [, ref] = splitRefs(`at f (http://h/preview/${CAP}/${raw}?r=5:7:8)`);
    assert.equal(ref.file, file, raw);
    assert.equal(ref.line, 7);
    assert.equal(ref.column, 8);
  }
});

test('splitRefs finds several references on one line and ignores lines with none', () => {
  const parts = splitRefs(`a http://h/preview/${CAP}/x.js:1:2 b /preview/${CAP}/y.js:3:4`);
  assert.deepEqual(parts.filter((p) => p.file).map((p) => p.file), ['x.js', 'y.js']);
  assert.deepEqual(splitRefs('plain text'), [{ text: 'plain text' }]);
  assert.deepEqual(splitRefs(''), []);
});

test('splitRefs does not link a bare file:line mention or a capability id of the wrong length', () => {
  assert.deepEqual(splitRefs('error at app.js:3:7'), [{ text: 'error at app.js:3:7' }]);
  assert.deepEqual(splitRefs('/preview/short/app.js:3:7'), [{ text: '/preview/short/app.js:3:7' }]);
});

test('refFile strips the query and hash and maps a directory to index.html', () => {
  assert.equal(refFile('app.js?r=1'), 'app.js');
  assert.equal(refFile('app.js#top'), 'app.js');
  assert.equal(refFile('?r=1'), 'index.html');
  assert.equal(refFile('docs/'), 'docs/index.html');
});

test('recall steps through history and stops at both ends, with an empty line at the end', () => {
  const h = ['a', 'b'];
  let r = recall(h, 2, -1);
  assert.deepEqual(r, { index: 1, value: 'b' });
  r = recall(h, r.index, -1);
  assert.deepEqual(r, { index: 0, value: 'a' });
  r = recall(h, r.index, -1);
  assert.deepEqual(r, { index: 0, value: 'a' }, 'stays at the oldest entry');
  r = recall(h, 0, 1);
  r = recall(h, r.index, 1);
  assert.deepEqual(r, { index: 2, value: '' }, 'past the newest is an empty new line');
  assert.deepEqual(recall([], 0, -1), { index: 0, value: '' });
});

test('pushHistory ignores blank lines and immediate repeats, and caps its length', () => {
  assert.deepEqual(pushHistory(['a'], '   '), ['a']);
  assert.deepEqual(pushHistory(['a'], 'a'), ['a']);
  assert.deepEqual(pushHistory(['a'], 'b'), ['a', 'b']);
  const full = Array.from({ length: 100 }, (_, i) => String(i));
  const next = pushHistory(full, 'new', 100);
  assert.equal(next.length, 100);
  assert.equal(next.at(-1), 'new');
  assert.equal(next[0], '1');
});

test('fitScale scales a frame to fit the stage and never enlarges it', () => {
  const [mobile, tablet, desktop] = [VIEWPORTS[1], VIEWPORTS[2], VIEWPORTS[3]];
  assert.equal(fitScale(390, 844, 1000, 1000), 1);
  assert.equal(fitScale(390, 844, 195, 844), 0.5, 'width-limited');
  assert.equal(fitScale(390, 844, 1000, 422), 0.5, 'height-limited');
  assert.ok(Math.abs(fitScale(1440, 900, 720, 900) - 0.5) < 1e-9);
  assert.equal(fitScale(820, 1180, 0, 0), 1, 'a hidden panel has no size: keep 1');
  assert.equal(fitScale(820, 1180, 900, 0), 1);
  assert.equal(dimsLabel(mobile, 1), '390 × 844');
  assert.equal(dimsLabel(desktop, 0.5), '1440 × 900 · 50%');
  assert.equal(tablet.label, 'Tablet 820×1180');
  assert.equal(VIEWPORTS[0].width, undefined, 'Responsive has no fixed size');
});
