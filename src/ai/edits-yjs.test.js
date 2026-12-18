import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { proposeEdits, applyProposal, rejectProposal, listProposals, observeProposals } from './edits-yjs.js';
import { applyBlocks } from './edits.js';

const F = '```';
const reply = (...fences) => fences.join('\n\n');
const fence = (path, search, replace) => `${F}edit path=${path}\n<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE\n${F}`;

// Two docs that start with the same state: a is seeded, b receives it.
function pair(files = {}) {
  const a = new Y.Doc();
  const b = new Y.Doc();
  a.transact(() => {
    for (const [path, text] of Object.entries(files)) a.getMap('files').set(path, new Y.Text(text));
  });
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  return [a, b];
}
// Full two-way exchange of state.
function sync(a, b) {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
}
const text = (doc, path) => doc.getMap('files').get(path)?.toString() ?? null;
// Replaces a file's whole content with one edit, like a user select-all and type.
const setText = (doc, path, s) => { const t = doc.getMap('files').get(path); t.delete(0, t.length); t.insert(0, s); };

test('proposeEdits: one pending proposal per file, with the plan fields', () => {
  const [a] = pair({ 'a.txt': 'x\n' });
  const out = proposeEdits(a, {
    msgId: 'm1', by: 'u1',
    text: reply(fence('a.txt', 'x', 'y'), fence('b.txt', '', 'new\n')),
  });
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((p) => p.path), ['a.txt', 'b.txt']);
  assert.deepEqual(out[0], {
    id: 'm1:a.txt', msgId: 'm1', path: 'a.txt', blocks: [{ search: 'x', replace: 'y' }],
    status: 'pending', by: 'u1', decidedBy: null, at: null,
  });
  assert.equal(listProposals(a, 'm1').length, 2);
  assert.equal(listProposals(a, 'other').length, 0);
});

test('proposeEdits: a reply with no valid edits records nothing; bad msgId throws', () => {
  const [a] = pair();
  assert.deepEqual(proposeEdits(a, { msgId: 'm', by: 'u', text: 'just prose' }), []);
  assert.equal(listProposals(a).length, 0);
  assert.throws(() => proposeEdits(a, { msgId: '', by: 'u', text: '' }), /msgId/);
});

test('proposeEdits: proposing the same reply again keeps the existing status', () => {
  const [a] = pair({ 'a.txt': 'x\n' });
  const text = fence('a.txt', 'x', 'y');
  proposeEdits(a, { msgId: 'm', by: 'u', text });
  assert.equal(applyProposal(a, 'm:a.txt', 'u').ok, true);
  const again = proposeEdits(a, { msgId: 'm', by: 'u', text });
  assert.equal(again[0].status, 'applied');
  assert.equal(listProposals(a).length, 1);
});

test('applyProposal: edits the file, marks it applied with decidedBy and at', () => {
  const [a] = pair({ 'src/main.py': 'def a():\n    return 1\n' });
  proposeEdits(a, { msgId: 'm', by: 'u1', text: fence('src/main.py', '    return 1', '    return 2') });
  const before = Date.now();
  assert.deepEqual(applyProposal(a, 'm:src/main.py', 'u2'), { ok: true });
  assert.equal(text(a, 'src/main.py'), 'def a():\n    return 2\n');
  const p = listProposals(a, 'm')[0];
  assert.equal(p.status, 'applied');
  assert.equal(p.decidedBy, 'u2');
  assert.ok(p.at >= before && p.at <= Date.now());
  assert.equal(p.reason, undefined);
});

test('applyProposal: applying twice reports already decided and leaves the file alone', () => {
  const [a] = pair({ 'a.txt': 'x\n' });
  proposeEdits(a, { msgId: 'm', by: 'u', text: fence('a.txt', 'x', 'y') });
  applyProposal(a, 'm:a.txt', 'u');
  assert.deepEqual(applyProposal(a, 'm:a.txt', 'u'), { ok: false, reason: 'already decided' });
  assert.equal(text(a, 'a.txt'), 'y\n');
});

test('applyProposal: unknown id', () => {
  const [a] = pair();
  assert.deepEqual(applyProposal(a, 'nope', 'u'), { ok: false, reason: 'no such proposal' });
});

test('applyProposal: creates a new file for an empty SEARCH', () => {
  const [a] = pair();
  proposeEdits(a, { msgId: 'm', by: 'u', text: fence('new/hello.py', '', 'print("hi")') });
  assert.deepEqual(applyProposal(a, 'm:new/hello.py', 'u'), { ok: true });
  assert.equal(text(a, 'new/hello.py'), 'print("hi")');
  assert.ok(a.getMap('files').get('new/hello.py') instanceof Y.Text);
});

test('applyProposal: failure leaves the file unchanged and marks the proposal failed with a reason', () => {
  const [a] = pair({ 'a.txt': 'one\ntwo\n' });
  proposeEdits(a, { msgId: 'm', by: 'u', text: fence('a.txt', 'three', 'x') });
  assert.deepEqual(applyProposal(a, 'm:a.txt', 'u2'), { ok: false, reason: 'block 1: SEARCH not found' });
  assert.equal(text(a, 'a.txt'), 'one\ntwo\n');
  const p = listProposals(a)[0];
  assert.equal(p.status, 'failed');
  assert.equal(p.reason, 'block 1: SEARCH not found');
  assert.equal(p.decidedBy, 'u2');
});

test('applyProposal: a multi-block failure applies nothing, even the blocks that matched', () => {
  const [a] = pair({ 'a.txt': 'alpha\nbeta\n' });
  const text2 = reply(`${F}edit path=a.txt\n<<<<<<< SEARCH\nalpha\n=======\nALPHA\n>>>>>>> REPLACE\n<<<<<<< SEARCH\nmissing\n=======\nX\n>>>>>>> REPLACE\n${F}`);
  proposeEdits(a, { msgId: 'm', by: 'u', text: text2 });
  const r = applyProposal(a, 'm:a.txt', 'u');
  assert.equal(r.ok, false);
  assert.match(r.reason, /block 2: SEARCH not found/);
  assert.equal(text(a, 'a.txt'), 'alpha\nbeta\n');
});

test('applyProposal: a failed proposal can be retried after the file is fixed', () => {
  const [a] = pair({ 'a.txt': 'old\n' });
  proposeEdits(a, { msgId: 'm', by: 'u', text: fence('a.txt', 'new', 'fixed') });
  assert.equal(applyProposal(a, 'm:a.txt', 'u').ok, false);
  setText(a, 'a.txt', 'new\n');
  assert.deepEqual(applyProposal(a, 'm:a.txt', 'u'), { ok: true });
  assert.equal(text(a, 'a.txt'), 'fixed\n');
  assert.equal(listProposals(a)[0].status, 'applied');
});

test('applyProposal: a proposal with a path that escapes the project fails and creates nothing', () => {
  const [a] = pair();
  a.getMap('aiEdits').set('evil', {
    id: 'evil', msgId: 'm', path: '../outside.txt', blocks: [{ search: '', replace: 'x' }],
    status: 'pending', by: 'u', decidedBy: null, at: null,
  });
  assert.deepEqual(applyProposal(a, 'evil', 'u'), { ok: false, reason: 'path has a . or .. segment' });
  assert.equal(a.getMap('files').size, 0);
});

test('applyProposal: a new file cannot clash with an existing file or folder', () => {
  const [a] = pair({ 'src/a.py': 'x' });
  proposeEdits(a, { msgId: 'm', by: 'u', text: fence('src', '', 'oops') });
  assert.deepEqual(applyProposal(a, 'm:src', 'u'), { ok: false, reason: 'a file or folder already uses this path' });
  assert.equal(a.getMap('files').has('src'), false);
});

test('applyProposal: a malformed stored proposal fails without touching the file', () => {
  const [a] = pair({ 'a.txt': 'x' });
  a.getMap('aiEdits').set('bad', { id: 'bad', msgId: 'm', path: 'a.txt', blocks: [{ search: 1 }], status: 'pending' });
  assert.deepEqual(applyProposal(a, 'bad', 'u'), { ok: false, reason: 'malformed proposal' });
  assert.equal(text(a, 'a.txt'), 'x');
});

test('rejectProposal: marks rejected, file untouched; cannot be applied afterwards', () => {
  const [a] = pair({ 'a.txt': 'x\n' });
  proposeEdits(a, { msgId: 'm', by: 'u', text: fence('a.txt', 'x', 'y') });
  assert.deepEqual(rejectProposal(a, 'm:a.txt', 'u2'), { ok: true });
  assert.equal(listProposals(a)[0].status, 'rejected');
  assert.equal(listProposals(a)[0].decidedBy, 'u2');
  assert.equal(text(a, 'a.txt'), 'x\n');
  assert.deepEqual(applyProposal(a, 'm:a.txt', 'u'), { ok: false, reason: 'already decided' });
  assert.deepEqual(rejectProposal(a, 'm:a.txt', 'u'), { ok: false, reason: 'already decided' });
  assert.deepEqual(rejectProposal(a, 'zzz', 'u'), { ok: false, reason: 'no such proposal' });
});

test('sync: a proposal and its status reach the other doc', () => {
  const [a, b] = pair({ 'a.txt': 'x\n' });
  proposeEdits(a, { msgId: 'm', by: 'u1', text: fence('a.txt', 'x', 'y') });
  sync(a, b);
  assert.equal(listProposals(b)[0].status, 'pending');
  assert.equal(applyProposal(b, 'm:a.txt', 'u2').ok, true);
  sync(a, b);
  assert.equal(text(a, 'a.txt'), 'y\n');
  assert.equal(listProposals(a)[0].status, 'applied');
  assert.equal(listProposals(a)[0].decidedBy, 'u2');
});

test('concurrent typing: B types at the end while A applies an edit at the top; both survive', () => {
  const [a, b] = pair({ 'a.txt': 'top line\nmiddle\nend' });
  proposeEdits(a, { msgId: 'm', by: 'u1', text: fence('a.txt', 'top line', 'TOP') });
  sync(a, b);
  // B types at the end, before A's apply reaches B.
  b.transact(() => b.getMap('files').get('a.txt').insert(b.getMap('files').get('a.txt').length, ' +more'));
  assert.deepEqual(applyProposal(a, 'm:a.txt', 'u1'), { ok: true });
  sync(a, b);
  assert.equal(text(a, 'a.txt'), 'TOP\nmiddle\nend +more');
  assert.equal(text(b, 'a.txt'), 'TOP\nmiddle\nend +more');
});

test('applying from two docs that already synced: applied once, the second sees already decided', () => {
  const [a, b] = pair({ 'a.txt': 'x\n' });
  proposeEdits(a, { msgId: 'm', by: 'u1', text: fence('a.txt', 'x', 'y') });
  sync(a, b);
  assert.equal(applyProposal(a, 'm:a.txt', 'u1').ok, true);
  sync(a, b);
  assert.deepEqual(applyProposal(b, 'm:a.txt', 'u2'), { ok: false, reason: 'already decided' });
  assert.equal(text(b, 'a.txt'), 'y\n');
});

test('applying from two docs before they sync: both report ok, the merge keeps both insertions, the status converges', () => {
  // Yjs cannot serialise two offline writers. Documented behaviour: the file ends up with the replacement twice
  // and the proposal shows one 'applied' record (last writer). Exactly-once needs a single writer, such as the server.
  const [a, b] = pair({ 'a.txt': 'x\n' });
  proposeEdits(a, { msgId: 'm', by: 'u1', text: fence('a.txt', 'x', 'y') });
  sync(a, b);
  assert.equal(applyProposal(a, 'm:a.txt', 'u1').ok, true);
  assert.equal(applyProposal(b, 'm:a.txt', 'u2').ok, true);
  sync(a, b);
  assert.equal(text(a, 'a.txt'), text(b, 'a.txt'));
  assert.equal(text(a, 'a.txt'), 'yy\n');
  assert.deepEqual(listProposals(a)[0], listProposals(b)[0]);
  assert.equal(listProposals(a)[0].status, 'applied');
});

test('apply on A and reject on B before syncing: the proposal converges to one status', () => {
  const [a, b] = pair({ 'a.txt': 'x\n' });
  proposeEdits(a, { msgId: 'm', by: 'u1', text: fence('a.txt', 'x', 'y') });
  sync(a, b);
  applyProposal(a, 'm:a.txt', 'u1');
  rejectProposal(b, 'm:a.txt', 'u2');
  sync(a, b);
  assert.equal(listProposals(a)[0].status, listProposals(b)[0].status);
});

test('apply on B after A changed the searched text: failed on B, file untouched', () => {
  const [a, b] = pair({ 'a.txt': 'x = 1\n' });
  proposeEdits(a, { msgId: 'm', by: 'u1', text: fence('a.txt', 'x = 1', 'x = 2') });
  sync(a, b);
  setText(a, 'a.txt', 'import os\nx = 3\n');
  sync(a, b);
  const r = applyProposal(b, 'm:a.txt', 'u2');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'block 1: SEARCH not found');
  assert.equal(text(b, 'a.txt'), 'import os\nx = 3\n');
  assert.equal(listProposals(b)[0].status, 'failed');
});

test('applyProposal keeps CRLF files CRLF in the Y.Text', () => {
  const [a] = pair({ 'w.txt': 'a\r\nb\r\n' });
  proposeEdits(a, { msgId: 'm', by: 'u', text: fence('w.txt', 'a\nb', 'c') });
  assert.equal(applyProposal(a, 'm:w.txt', 'u').ok, true);
  assert.equal(text(a, 'w.txt'), 'c\r\n');
});

test('observeProposals: called on propose, apply and reject; unobserve stops it', () => {
  const [a] = pair({ 'a.txt': 'x\n' });
  const seen = [];
  const stop = observeProposals(a, (list) => seen.push(list.map((p) => p.status)));
  proposeEdits(a, { msgId: 'm', by: 'u', text: fence('a.txt', 'x', 'y') });
  applyProposal(a, 'm:a.txt', 'u');
  assert.deepEqual(seen, [['pending'], ['applied']]);
  stop();
  rejectProposal(a, 'm:a.txt', 'u');
  assert.equal(seen.length, 2);
});

test('observeProposals: fires for changes that arrive from another doc', () => {
  const [a, b] = pair({ 'a.txt': 'x\n' });
  let last = null;
  observeProposals(b, (list) => { last = list; });
  proposeEdits(a, { msgId: 'm', by: 'u', text: fence('a.txt', 'x', 'y') });
  sync(a, b);
  assert.equal(last[0].status, 'pending');
});

test('minimal write: the Y.Text always ends up equal to applyBlocks output (seeded random edits)', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 16) % n; };
  const alphabet = 'ab \n';
  const count = (hay, n) => { let c = 0; for (let k = hay.indexOf(n); k >= 0; k = hay.indexOf(n, k + 1)) c++; return c; };
  let ran = 0;
  for (let round = 0; round < 200; round++) {
    const base = Array.from({ length: 8 + rnd(40) }, () => alphabet[rnd(4)]).join('');
    // Pick a substring that occurs exactly once, so the edit applies. Retry a few times.
    let search = null;
    for (let tries = 0; tries < 30 && search === null; tries++) {
      const start = rnd(base.length);
      const cand = base.slice(start, start + 3 + rnd(6));
      if (cand && count(base, cand) === 1) search = cand;
    }
    if (search === null) continue;
    ran++;
    const replace = Array.from({ length: rnd(5) }, () => alphabet[rnd(4)]).join('');
    const [a, b] = pair({ 'r.txt': base });
    proposeEdits(a, { msgId: 'm', by: 'u', text: fence('r.txt', search, replace) });
    const expected = applyBlocks(base, [{ search, replace }]).text;
    // B types a Z at a random position after the sync; it must survive the apply on A.
    sync(a, b);
    const bt = b.getMap('files').get('r.txt');
    bt.insert(rnd(bt.length + 1), 'Z');
    assert.equal(applyProposal(a, 'm:r.txt', 'u').ok, true, `round ${round}`);
    sync(a, b);
    const merged = text(a, 'r.txt');
    assert.equal(text(b, 'r.txt'), merged, `round ${round}: peers diverged`);
    assert.equal(count(merged, 'Z'), 1, `round ${round}: typing lost`);
    assert.equal(merged.replace('Z', ''), expected, `round ${round}: base=${JSON.stringify(base)} search=${JSON.stringify(search)}`);
  }
  assert.ok(ran >= 100, `only ${ran} rounds had a unique search`);
});
