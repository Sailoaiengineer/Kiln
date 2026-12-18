import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineDiff, merge3, changes } from './merge.js';

// Seeded PRNG (mulberry32) so property tests are reproducible.
function rng(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (n) => Math.floor(next() * n),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
  };
}

const POOL = ['a', 'b', 'c', 'd', '', 'e\r'];

function randomLines(r, max) {
  const n = r.int(max + 1);
  return Array.from({ length: n }, () => r.pick(POOL));
}

// Random small edits: insert, delete or replace a line, 1 to 4 times.
function mutate(r, lines) {
  const out = [...lines];
  const k = 1 + r.int(4);
  for (let i = 0; i < k; i++) {
    const op = r.int(3);
    const at = r.int(out.length + 1);
    if (op === 0) out.splice(at, 0, r.pick(POOL));
    else if (op === 1 && out.length) out.splice(Math.min(at, out.length - 1), 1);
    else if (out.length) out[Math.min(at, out.length - 1)] = r.pick(POOL);
  }
  return out;
}

const text = (lines) => lines.join('\n');

// Rebuild side a (ops that are not '+') or side b (ops that are not '-') from a diff.
function rebuild(ops, side) {
  const keep = side === 'a' ? (o) => o.op !== '+' : (o) => o.op !== '-';
  return ops.filter(keep).map((o) => o.text).join('\n');
}

// Longest common subsequence length on lines, used to check Myers is minimal.
function lcsLength(A, B) {
  const dp = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = 1; i <= A.length; i++) {
    for (let j = 1; j <= B.length; j++) {
      dp[i][j] = A[i - 1] === B[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[A.length][B.length];
}

// Edits on unique lines: each edit replaces base[s, e) with lines. Edits are separated by at least one kept line.
function randomEdits(r, n) {
  const edits = [];
  let i = 0;
  while (i <= n) {
    if (r.int(2) === 0) {
      i += 1 + r.int(3);
      continue;
    }
    const e = Math.min(i + r.int(3), n);
    const lines = Array.from({ length: r.int(3) }, (_, k) => `N${i}_${e}_${k}`);
    edits.push({ s: i, e, lines });
    i = e + 1;
  }
  return edits;
}

// Applies the edits (sorted, disjoint) to base lines.
function applyEdits(base, edits) {
  const out = [];
  let pos = 0;
  for (const ed of edits) {
    for (; pos < ed.s; pos++) out.push(base[pos]);
    out.push(...ed.lines);
    pos = ed.e;
  }
  for (; pos < base.length; pos++) out.push(base[pos]);
  return out;
}

// ---------- lineDiff ----------

test('lineDiff: identical inputs are all context', () => {
  assert.deepEqual(lineDiff('a\nb', 'a\nb'), [
    { op: ' ', text: 'a' },
    { op: ' ', text: 'b' },
  ]);
});

test('lineDiff: insert, delete and replace', () => {
  assert.deepEqual(lineDiff('a\nc', 'a\nb\nc'), [
    { op: ' ', text: 'a' },
    { op: '+', text: 'b' },
    { op: ' ', text: 'c' },
  ]);
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nc'), [
    { op: ' ', text: 'a' },
    { op: '-', text: 'b' },
    { op: ' ', text: 'c' },
  ]);
  const r = lineDiff('a\nb\nc', 'a\nX\nc');
  assert.deepEqual(r.filter((o) => o.op !== ' '), [
    { op: '-', text: 'b' },
    { op: '+', text: 'X' },
  ]);
});

test('lineDiff: empty inputs', () => {
  assert.deepEqual(lineDiff('', ''), [{ op: ' ', text: '' }]);
  assert.deepEqual(lineDiff('', 'x'), [{ op: '-', text: '' }, { op: '+', text: 'x' }]);
  assert.deepEqual(lineDiff('x', ''), [{ op: '-', text: 'x' }, { op: '+', text: '' }]);
});

test('lineDiff: missing final newline is a real difference and round-trips', () => {
  const r = lineDiff('x', 'x\n');
  assert.deepEqual(r, [{ op: ' ', text: 'x' }, { op: '+', text: '' }]);
  assert.equal(rebuild(r, 'a'), 'x');
  assert.equal(rebuild(r, 'b'), 'x\n');
  const back = lineDiff('x\n', 'x');
  assert.equal(rebuild(back, 'a'), 'x\n');
  assert.equal(rebuild(back, 'b'), 'x');
});

test('lineDiff: CRLF lines are compared exactly', () => {
  const r = lineDiff('a\r\nb', 'a\nb');
  assert.deepEqual(r.filter((o) => o.op !== ' '), [
    { op: '-', text: 'a\r' },
    { op: '+', text: 'a' },
  ]);
  assert.equal(rebuild(r, 'a'), 'a\r\nb');
  assert.equal(rebuild(r, 'b'), 'a\nb');
});

test('lineDiff: edit count is minimal (matches LCS) on 300 seeded small inputs', () => {
  const r = rng(11);
  for (let i = 0; i < 300; i++) {
    const A = randomLines(r, 10), B = randomLines(r, 10);
    // Split like lineDiff does: an empty text is one empty line.
    const SA = text(A).split('\n'), SB = text(B).split('\n');
    const edits = lineDiff(text(A), text(B)).filter((o) => o.op !== ' ').length;
    assert.equal(edits, SA.length + SB.length - 2 * lcsLength(SA, SB), `case ${i}: ${JSON.stringify([A, B])}`);
  }
});

test('lineDiff: round trip rebuilds both inputs on 200 seeded random inputs', () => {
  const r = rng(22);
  for (let i = 0; i < 200; i++) {
    const A = randomLines(r, 40), B = mutate(r, A);
    const ops = lineDiff(text(A), text(B));
    assert.equal(rebuild(ops, 'a'), text(A), `a, case ${i}`);
    assert.equal(rebuild(ops, 'b'), text(B), `b, case ${i}`);
  }
});

test('lineDiff: 20,000-line file with 3 changed lines is fast and exact', () => {
  const a = Array.from({ length: 20000 }, (_, i) => `const line${i} = ${i};`);
  const b = [...a];
  b[5000] = 'changed one';
  b[12000] = 'changed two';
  b[19999] = 'changed three';
  const start = performance.now();
  const ops = lineDiff(a.join('\n'), b.join('\n'));
  const ms = performance.now() - start;
  assert.ok(ms < 500, `took ${ms.toFixed(1)} ms`);
  assert.equal(ops.filter((o) => o.op === '+').length, 3);
  assert.equal(ops.filter((o) => o.op === '-').length, 3);
  assert.equal(rebuild(ops, 'a'), a.join('\n'));
  assert.equal(rebuild(ops, 'b'), b.join('\n'));
});

test('lineDiff: 20,000 lines with a 600-line block swap is over the default cap, exact with a larger maxD', () => {
  const a = Array.from({ length: 20000 }, (_, i) => `row ${i}`);
  const b = [...a.slice(0, 9000), ...a.slice(9600, 10200), ...a.slice(9000, 9600), ...a.slice(10200)];
  assert.equal(lineDiff(a.join('\n'), b.join('\n')), null);
  const start = performance.now();
  const ops = lineDiff(a.join('\n'), b.join('\n'), { maxD: 5000 });
  assert.ok(performance.now() - start < 2000);
  assert.equal(rebuild(ops, 'a'), a.join('\n'));
  assert.equal(rebuild(ops, 'b'), b.join('\n'));
});

// ---------- merge3 ----------

test('merge3: shortcuts for equal sides', () => {
  assert.deepEqual(merge3('a', 'x', 'x'), { text: 'x', conflicts: 0 });
  assert.deepEqual(merge3('a', 'a', 'y'), { text: 'y', conflicts: 0 });
  assert.deepEqual(merge3('a', 'x', 'a'), { text: 'x', conflicts: 0 });
});

test('merge3: change on one side only is taken', () => {
  assert.deepEqual(merge3('a\nb\nc', 'A\nb\nc', 'a\nb\nc'), { text: 'A\nb\nc', conflicts: 0 });
  assert.deepEqual(merge3('a\nb\nc', 'a\nb\nc', 'a\nb\nC'), { text: 'a\nb\nC', conflicts: 0 });
});

test('merge3: non-overlapping changes on different lines merge cleanly', () => {
  assert.deepEqual(merge3('a\nb\nc', 'A\nb\nc', 'a\nb\nC'), { text: 'A\nb\nC', conflicts: 0 });
});

test('merge3: adjacent edits on different lines conflict, as in git', () => {
  assert.deepEqual(merge3('a\nb\nc', 'A\nb\nc', 'a\nB\nc'), {
    text: '<<<<<<< Kiln\nA\nb\n=======\na\nB\n>>>>>>> GitHub\nc',
    conflicts: 1,
  });
  assert.deepEqual(merge3('a\nb\nc\nd', 'a\nB\nc\nd', 'a\nb\nC\nd'), {
    text: 'a\n<<<<<<< Kiln\nB\nc\n=======\nb\nC\n>>>>>>> GitHub\nd',
    conflicts: 1,
  });
});

test('merge3: edits separated by one unchanged line merge cleanly', () => {
  assert.deepEqual(merge3('a\nb\nc\nd', 'A\nb\nc\nd', 'a\nb\nC\nd'), { text: 'A\nb\nC\nd', conflicts: 0 });
});

test('merge3: same line changed differently is a conflict', () => {
  const r = merge3('a\nb\nc', 'a\nX\nc', 'a\nY\nc');
  assert.equal(r.text, 'a\n<<<<<<< Kiln\nX\n=======\nY\n>>>>>>> GitHub\nc');
  assert.equal(r.conflicts, 1);
});

test('merge3: identical change on both sides is taken once', () => {
  assert.deepEqual(merge3('a\nb\nc', 'a\nZ\nc', 'a\nZ\nc'), { text: 'a\nZ\nc', conflicts: 0 });
});

test('merge3: both sides insert at the same place with different content is a conflict', () => {
  const r = merge3('a\nb', 'a\nX\nb', 'a\nY\nb');
  assert.equal(r.text, 'a\n<<<<<<< Kiln\nX\n=======\nY\n>>>>>>> GitHub\nb');
  assert.equal(r.conflicts, 1);
});

test('merge3: both sides insert identical content at the same place is taken once', () => {
  assert.deepEqual(merge3('a\nb', 'a\nX\nb', 'a\nX\nb'), { text: 'a\nX\nb', conflicts: 0 });
});

test('merge3: deletion on one side and edit on the other is a conflict', () => {
  const r = merge3('a\nb\nc', 'a\nc', 'a\nB\nc');
  assert.equal(r.text, 'a\n<<<<<<< Kiln\n=======\nB\n>>>>>>> GitHub\nc');
  assert.equal(r.conflicts, 1);
});

test('merge3: deletion on both sides is clean', () => {
  assert.deepEqual(merge3('a\nb\nc', 'a\nc', 'a\nc'), { text: 'a\nc', conflicts: 0 });
});

test('merge3: deletion on one side and unrelated edit on the other merge', () => {
  assert.deepEqual(merge3('a\nb\nc\nd', 'a\nc\nd', 'a\nb\nc\nD'), { text: 'a\nc\nD', conflicts: 0 });
});

test('merge3: both sides append different content is a conflict', () => {
  const r = merge3('a\nb', 'a\nb\nX', 'a\nb\nY');
  assert.equal(r.text, 'a\nb\n<<<<<<< Kiln\nX\n=======\nY\n>>>>>>> GitHub');
  assert.equal(r.conflicts, 1);
});

test('merge3: both sides append identical content is clean', () => {
  assert.deepEqual(merge3('a\nb', 'a\nb\nX', 'a\nb\nX'), { text: 'a\nb\nX', conflicts: 0 });
});

test('merge3: append on one side and edit in the middle on the other merge', () => {
  assert.deepEqual(merge3('a\nb\nc', 'a\nb\nc\nd', 'a\nB\nc'), { text: 'a\nB\nc\nd', conflicts: 0 });
});

test('merge3: trailing newline removed on one side touching an edit on the other conflicts', () => {
  assert.deepEqual(merge3('a\nb\n', 'a\nb', 'a\nB\n'), {
    text: 'a\n<<<<<<< Kiln\nb\n=======\nB\n\n>>>>>>> GitHub',
    conflicts: 1,
  });
});

test('merge3: trailing newline added on one side is kept', () => {
  assert.deepEqual(merge3('a\nb', 'a\nb\n', 'A\nb'), { text: 'A\nb\n', conflicts: 0 });
});

test('merge3: CRLF lines are compared exactly', () => {
  assert.deepEqual(merge3('a\r\nb\r\nc\r\n', 'A\r\nb\r\nc\r\n', 'a\r\nb\r\nC\r\n'), {
    text: 'A\r\nb\r\nC\r\n',
    conflicts: 0,
  });
  // Dropping the CR from line 0 is a change to that line; theirs edits line 2, one line away: clean.
  assert.deepEqual(merge3('a\r\nb\r\nc', 'a\nb\r\nc', 'a\r\nb\r\nC'), { text: 'a\nb\r\nC', conflicts: 0 });
  // Same line changed on both sides (CR dropped vs text changed): conflict.
  assert.equal(merge3('a\r\nb', 'a\nb', 'x\r\nb').conflicts, 1);
});

test('merge3: empty files', () => {
  assert.deepEqual(merge3('', '', ''), { text: '', conflicts: 0 });
  assert.deepEqual(merge3('', '', 'x'), { text: 'x', conflicts: 0 });
  assert.deepEqual(merge3('', 'x', ''), { text: 'x', conflicts: 0 });
  assert.deepEqual(merge3('', 'a', 'b'), { text: '<<<<<<< Kiln\na\n=======\nb\n>>>>>>> GitHub', conflicts: 1 });
});

test('merge3: line deleted on ours and a line added right after it on theirs conflict', () => {
  assert.deepEqual(merge3('x', '', 'x\ny'), { text: '<<<<<<< Kiln\n\n=======\nx\ny\n>>>>>>> GitHub', conflicts: 1 });
});

test('merge3: several clean hunks on each side in one file', () => {
  const base = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].join('\n');
  const ours = ['1', 'two', '3', '4', '5', '6', '7', 'eight', '9', '10'].join('\n');
  const theirs = ['1', '2', '3', 'four', '5', 'six', '7', '8', '9', '10', '11'].join('\n');
  assert.deepEqual(merge3(base, ours, theirs), {
    text: ['1', 'two', '3', 'four', '5', 'six', '7', 'eight', '9', '10', '11'].join('\n'),
    conflicts: 0,
  });
});

test('merge3: round trip merge3(b, x, b) equals x on 200 seeded random cases', () => {
  const r = rng(33);
  for (let i = 0; i < 200; i++) {
    const b = randomLines(r, 25);
    const x = text(mutate(r, b));
    assert.deepEqual(merge3(text(b), x, text(b)), { text: x, conflicts: 0 }, `case ${i}`);
    assert.equal(merge3(text(b), text(b), x).text, x, `mirror case ${i}`);
  }
});

test('merge3: identical edits on both sides are taken once, never a conflict (200 seeded cases)', () => {
  const r = rng(44);
  for (let i = 0; i < 200; i++) {
    const b = randomLines(r, 25);
    const x = text(mutate(r, b));
    assert.deepEqual(merge3(text(b), x, x), { text: x, conflicts: 0 }, `case ${i}`);
  }
});

test('merge3: disjoint edits on each side compose exactly, no conflicts (200 seeded cases)', () => {
  const r = rng(55);
  for (let i = 0; i < 200; i++) {
    const n = 1 + r.int(30);
    const base = Array.from({ length: n }, (_, k) => `L${k}`);
    const all = randomEdits(r, n);
    const ours = all.filter(() => r.int(2) === 0);
    const theirs = all.filter((ed) => !ours.includes(ed));
    const ourText = text(applyEdits(base, ours));
    const theirText = text(applyEdits(base, theirs));
    const expected = text(applyEdits(base, all));
    assert.deepEqual(merge3(text(base), ourText, theirText), { text: expected, conflicts: 0 }, `case ${i}`);
  }
});

test('merge3: both sides rewrite the same line differently gives one conflict per line (100 seeded cases)', () => {
  const r = rng(66);
  for (let i = 0; i < 100; i++) {
    const n = 1 + r.int(12);
    const base = Array.from({ length: n }, (_, k) => `L${k}`);
    const k = r.int(n);
    const ours = [...base];
    const theirs = [...base];
    ours[k] = 'OURS';
    theirs[k] = 'THEIRS';
    const res = merge3(text(base), text(ours), text(theirs));
    assert.equal(res.conflicts, 1, `case ${i}`);
    const expected = [...base.slice(0, k), '<<<<<<< Kiln', 'OURS', '=======', 'THEIRS', '>>>>>>> GitHub', ...base.slice(k + 1)];
    assert.equal(res.text, expected.join('\n'), `case ${i}`);
  }
});

// ---------- changes ----------

test('changes: added, modified and deleted, sorted by path, unchanged files omitted', () => {
  const baseShas = new Map([
    ['a.txt', 'sha:A'],
    ['b.txt', 'sha:B'],
    ['c.txt', 'sha:C'],
  ]);
  const files = new Map([
    ['d.txt', 'new'],
    ['a.txt', 'A'],
    ['b.txt', 'changed'],
  ]);
  const seen = [];
  const shaOf = (t) => {
    seen.push(t);
    return `sha:${t}`;
  };
  assert.deepEqual(changes(baseShas, files, shaOf), [
    { path: 'b.txt', status: 'modified' },
    { path: 'c.txt', status: 'deleted' },
    { path: 'd.txt', status: 'added' },
  ]);
  assert.ok(seen.includes('changed'));
});

test('changes: empty maps give no changes', () => {
  assert.deepEqual(changes(new Map(), new Map(), (t) => t), []);
});

test('changes: a file whose sha matches the base is not changed', () => {
  const baseShas = new Map([['x', 'same']]);
  assert.deepEqual(changes(baseShas, new Map([['x', 'content']]), () => 'same'), []);
});

// ---------- edit-distance cap ----------

test('lineDiff: returns null when the edit distance exceeds maxD, and ops at the boundary', () => {
  // Edit distance here is 3 (delete q, delete r, insert X).
  assert.equal(lineDiff('p\nq\nr', 'p\nX', { maxD: 2 }), null);
  assert.equal(lineDiff('p\nq\nr', 'p\nX', { maxD: 3 }).filter((o) => o.op !== ' ').length, 3);
});

test('lineDiff: default cap rejects a fully different 2,000-line pair', () => {
  const a = Array.from({ length: 2000 }, (_, i) => `A${i}`).join('\n');
  const b = Array.from({ length: 2000 }, (_, i) => `B${i}`).join('\n');
  assert.equal(lineDiff(a, b), null);
});

test('lineDiff: 20,000 lines with 499 scattered edits (distance 998) stays under 200 ms', () => {
  const a = Array.from({ length: 20000 }, (_, i) => `line${i}`);
  const b = [...a];
  for (let i = 0; i < 499; i++) b[Math.floor((i * 20000) / 499)] = `chg${i}`;
  const start = performance.now();
  const ops = lineDiff(a.join('\n'), b.join('\n'));
  const ms = performance.now() - start;
  assert.ok(ms < 200, `took ${ms.toFixed(1)} ms`);
  assert.ok(ops);
  assert.equal(rebuild(ops, 'b'), b.join('\n'));
});

test('merge3: a fully rewritten 10,000-line file on both sides is one conflict within 300 ms', () => {
  const base = Array.from({ length: 10000 }, (_, i) => `B${i}`);
  const ours = Array.from({ length: 10000 }, (_, i) => `O${i}`);
  const theirs = Array.from({ length: 10000 }, (_, i) => `T${i}`);
  const start = performance.now();
  const res = merge3(text(base), text(ours), text(theirs));
  const ms = performance.now() - start;
  assert.ok(ms < 300, `took ${ms.toFixed(1)} ms`);
  assert.deepEqual(res, { text: `<<<<<<< Kiln\n${text(ours)}\n=======\n${text(theirs)}\n>>>>>>> GitHub`, conflicts: 1 });
});

test('merge3: small edits in a 20,000-line file still merge cleanly under the cap', () => {
  const base = Array.from({ length: 20000 }, (_, i) => `row ${i}`);
  const ours = [...base];
  ours[100] = 'ours';
  const theirs = [...base];
  theirs[19000] = 'theirs';
  const res = merge3(text(base), text(ours), text(theirs));
  assert.equal(res.conflicts, 0);
  assert.equal(res.text, text([...base.slice(0, 100), 'ours', ...base.slice(101, 19000), 'theirs', ...base.slice(19001)]));
});
