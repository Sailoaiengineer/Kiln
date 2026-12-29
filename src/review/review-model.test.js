import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { acceptBlock, rejectBlock, blocksOf, blockLabel, modeNote, rejectAllStep, rejectAllQuestion, rejectEvery } from './review-model.js';
import { filesMap, createFile, deleteFile } from '../sync/files.js';
import { changeSpan } from '../search-model.js';
import { isUntitled } from '../run/unsaved.js';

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

// Reject All, with a real project document and the same file steps the Review view uses.
function project(files) {
  const doc = new Y.Doc();
  for (const [p, t] of Object.entries(files)) createFile(doc, p, t);
  const live = (p) => filesMap(doc).get(p)?.toString() ?? null;
  const set = (p, text) => { const yt = filesMap(doc).get(p); const c = changeSpan(yt.toString(), text); doc.transact(() => { if (c.del) yt.delete(c.start, c.del); if (c.ins) yt.insert(c.start, c.ins); }); };
  return { doc, live, h: (bases, extra = {}) => ({ live, untitled: isUntitled, getBase: async (p) => bases[p], confirm: async () => true,
    del: (p) => deleteFile(doc, p), create: (p, t) => createFile(doc, p, t), set, ...extra }) };
}

test('Reject All asks once, then puts every listed file back: old text, deleted file back, new file gone', async () => {
  const { live, h } = project({ 'a.js': 'one\nTWO\nthree', 'new.txt': 'made by Claude', 'keep.md': 'not in the review', 'Untitled-1': 'my draft' });
  const files = [{ path: 'a.js', status: 'changed' }, { path: 'new.txt', status: 'added' }, { path: 'gone.py', status: 'deleted' }, { path: 'Untitled-1', status: 'changed' }];
  const asked = [];
  const left = await rejectEvery(files, h({ 'a.js': 'one\ntwo\nthree', 'new.txt': null, 'gone.py': 'print(1)\n', 'Untitled-1': '' }, { confirm: async (q) => { asked.push(q); return true; } }));
  assert.equal(left, 0);
  assert.equal(asked.length, 1, 'one question for every file, also the new one');
  assert.match(asked[0], /Reject every change in 3 files\? The old files come back\. 1 new file is deleted from the folder\./);
  assert.equal(live('a.js'), 'one\ntwo\nthree');
  assert.equal(live('new.txt'), null);
  assert.equal(live('gone.py'), 'print(1)\n');
  assert.equal(live('keep.md'), 'not in the review', 'files not listed are not touched');
  assert.equal(live('Untitled-1'), 'my draft', 'an Untitled (unsaved) file is never touched');
});

test('Reject All does nothing when the person says no, or when there is nothing to reject', async () => {
  const { live, h } = project({ 'a.js': 'new' });
  assert.equal(await rejectEvery([{ path: 'a.js', status: 'changed' }], h({ 'a.js': 'old' }, { confirm: async () => false })), null);
  assert.equal(live('a.js'), 'new');
  let asked = 0;
  assert.equal(await rejectEvery([{ path: 'Untitled-2', status: 'changed' }], h({}, { confirm: async () => { asked++; return true; } })), null);
  assert.equal(await rejectEvery([], h({})), null);
  assert.equal(asked, 0, 'no question when only Untitled files are listed');
});

test('a file that changes before the answer, or while others are put back, is left as it is', async () => {
  const { doc, live, h } = project({ 'a.js': 'claude a', 'b.js': 'claude b', 'c.js': 'claude c' });
  const files = ['a.js', 'b.js', 'c.js'].map((path) => ({ path, status: 'changed' }));
  const bases = { 'a.js': 'old a', 'b.js': 'old b', 'c.js': 'old c' };
  const typing = (p, more) => filesMap(doc).get(p).insert(filesMap(doc).get(p).length, more);
  const left = await rejectEvery(files, h(bases, {
    confirm: async () => { typing('a.js', ' and my words'); return true; }, // the person typed while the question was open
    getBase: async (p) => { if (p === 'b.js') typing('c.js', '!'); return bases[p]; }, // and c.js changed while b.js was read
  }));
  assert.equal(left, 2);
  assert.equal(live('a.js'), 'claude a and my words');
  assert.equal(live('b.js'), 'old b');
  assert.equal(live('c.js'), 'claude c!');
});

test('the Reject All step for each case', () => {
  const never = () => false;
  assert.equal(rejectAllStep('a', 'old', 'x', 'x', never), 'set');
  assert.equal(rejectAllStep('a', 'x', 'x', 'x', never), 'none');
  assert.equal(rejectAllStep('a', null, 'x', 'x', never), 'delete');
  assert.equal(rejectAllStep('a', null, null, null, never), 'none');
  assert.equal(rejectAllStep('a', 'old', null, null, never), 'create');
  assert.equal(rejectAllStep('a', 'old', 'x', 'y', never), 'skip');
  assert.equal(rejectAllStep('Untitled-1', 'old', 'x', 'x', isUntitled), 'skip');
  assert.equal(rejectAllQuestion([{ status: 'changed' }]), 'Reject every change in 1 file? The old files come back. A file that changes before you answer is left as it is.');
  assert.match(rejectAllQuestion([{ status: 'added' }, { status: 'added' }]), /2 new files are deleted/);
});
