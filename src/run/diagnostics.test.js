import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toMonacoMarkers, groupByFile } from './diagnostics.js';

const MarkerSeverity = { Hint: 1, Info: 2, Warning: 4, Error: 8 };
const diags = [
  { file: 'src/a.py', line: 3, column: 5, severity: 'error', message: 'boom' },
  { file: 'src/b.py', line: 1, column: 1, severity: 'warning', message: 'careful' },
  { file: 'src/a.py', line: 9, column: 2, severity: 'info', message: 'fyi' },
];

test('toMonacoMarkers returns markers only for the requested file', () => {
  const markers = toMonacoMarkers(diags, 'src/a.py', MarkerSeverity);
  assert.deepEqual(markers.map((m) => m.message), ['boom', 'fyi']);
});

test('toMonacoMarkers maps position, one-character range and severity', () => {
  const [first] = toMonacoMarkers(diags, 'src/a.py', MarkerSeverity);
  assert.deepEqual(first, {
    severity: MarkerSeverity.Error,
    message: 'boom',
    source: 'run',
    startLineNumber: 3,
    startColumn: 5,
    endLineNumber: 3,
    endColumn: 6,
  });
});

test('toMonacoMarkers clamps missing or zero positions to line 1, column 1', () => {
  const [m] = toMonacoMarkers([{ file: 'x', severity: 'warning', message: 'w' }], 'x', MarkerSeverity);
  assert.equal(m.startLineNumber, 1);
  assert.equal(m.startColumn, 1);
  assert.equal(m.severity, MarkerSeverity.Warning);
});

test('toMonacoMarkers falls back to Error for an unknown severity', () => {
  const [m] = toMonacoMarkers([{ file: 'x', line: 1, column: 1, severity: 'fatal', message: 'f' }], 'x', MarkerSeverity);
  assert.equal(m.severity, MarkerSeverity.Error);
});

test('groupByFile groups diagnostics by file in first-seen order', () => {
  const groups = groupByFile(diags);
  assert.deepEqual([...groups.keys()], ['src/a.py', 'src/b.py']);
  assert.deepEqual(groups.get('src/a.py').map((d) => d.line), [3, 9]);
  assert.equal(groups.get('src/b.py').length, 1);
  assert.equal(groupByFile([]).size, 0);
});
