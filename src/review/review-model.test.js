import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptBlock, rejectBlock, blocksOf, blockLabel, modeNote } from './review-model.js';

// A small line diff (LCS) that gives blocks the way Monaco does: [start, end) on each side.
function diffBlocks(a, b) {
  const x = a.split('\n'), y = b.split('\n');
  const n = x.length, m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0, open = null;
  const close = () => { if (open) { out.push({ original: [open.i + 1, i + 1], modified: [open.j + 1, j + 1] }); open = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { close(); i++; j++; continue; }
    open ??= { i, j };
    if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) j++; else i++;
  }
  close();
  return out;
}

const CASES = [
  ['a\nb\nc\n', 'a\nB\nc\n'],
  ['a\nb\nc\n', 'a\nb\nc\nd\n'],
  ['a\nb\nc\n', 'b\nc\n'],
  ['', 'new file\n'],
  ['old\n', ''],
  ['one\ntwo\nthree\nfour\nfive\n', 'zero\none\nTWO\nthree\nfive\nsix'],
  ['x', 'x\n'],
];

test('accepting every block turns "before" into the new text; rejecting every block puts the old text back', () => {
  for (const [base, current] of CASES) {
    const blocks = diffBlocks(base, current).reverse(); // bottom first, so earlier line numbers stay right
    assert.equal(blocks.reduce((b, blk) => acceptBlock(b, current, blk), base), current, JSON.stringify([base, current]));
    assert.equal(blocks.reduce((c, blk) => rejectBlock(base, c, blk), current), base, JSON.stringify([base, current]));
  }
});

test('one block alone changes only its own lines', () => {
  const base = 'a\nb\nc\nd\n', current = 'A\nb\nc\nD\n';
  const [first, second] = diffBlocks(base, current);
  assert.equal(rejectBlock(base, current, first), 'a\nb\nc\nD\n');
  assert.equal(acceptBlock(base, current, second), 'a\nb\nc\nD\n');
  // The person's own edit elsewhere in the file stays when a block is rejected.
  const typed = 'A\nb\nc typed\nD\n';
  assert.equal(rejectBlock(base, typed, diffBlocks(base, typed)[0]), 'a\nb\nc typed\nD\n');
});

test('Monaco mappings become blocks, with plain labels', () => {
  const [blk] = blocksOf([{ original: { startLineNumber: 2, endLineNumberExclusive: 3 }, modified: { startLineNumber: 2, endLineNumberExclusive: 5 } }]);
  assert.deepEqual(blk, { original: [2, 3], modified: [2, 5] });
  assert.equal(blockLabel(blk), 'Lines 2 to 4');
  assert.equal(blockLabel({ original: [1, 2], modified: [3, 4] }), 'Line 3');
  assert.equal(blockLabel({ original: [3, 5], modified: [3, 3] }), 'Removed after line 2');
  assert.equal(blockLabel({ original: [1, 2], modified: [1, 1] }), 'Removed at the top');
  assert.deepEqual(blocksOf(null), []);
});

test('the note says what the list compares with', () => {
  assert.match(modeNote({ mode: 'outside' }, false), /outside Kiln/);
  assert.match(modeNote({ mode: 'head' }, true), /last Git commit/);
  assert.match(modeNote({ mode: 'checkpoint', at: null }, true), /checkpoint \(kept with Git\)/);
});
