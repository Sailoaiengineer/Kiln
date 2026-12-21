import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newId, initials, fileName, toHistory, fitToBudget, canAttach, systemPrompt, lineDiff, collapseDiff,
  summarizeBlocks, relTime, busyOf, meterView, blockedReason, proposalsByMsg, nearBottom, HISTORY_LIMIT,
} from './panel-model.js';

const nameOf = (who) => ({ a: 'Alex', b: 'Jamie' }[who] ?? 'Former member');
const strip = (t) => t.replace(/```edit path=(\S+)[\s\S]*?```/g, '[edit: $1]');

test('newId makes distinct prefixed ids', () => {
  const ids = new Set(Array.from({ length: 200 }, () => newId()));
  assert.equal(ids.size, 200);
  assert.match([...ids][0], /^m_/);
  assert.match(newId('p'), /^p_/);
});

test('initials and fileName', () => {
  assert.equal(initials('Alex Rivera'), 'AR');
  assert.equal(initials(''), '?');
  assert.equal(fileName('src/lib/main.js'), 'main.js');
  assert.equal(fileName('README'), 'README');
});

test('toHistory maps kinds to roles and names teammates', () => {
  const h = toHistory([
    { kind: 'user', who: 'a', text: 'hi' },
    { kind: 'ai', text: 'hello' },
  ], { nameOf, strip });
  assert.deepEqual(h, [{ role: 'user', content: 'Alex: hi' }, { role: 'assistant', content: 'hello' }]);
});

test('toHistory strips edit fences from AI messages only', () => {
  const edit = '```edit path=src/a.py\n<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE\n```';
  const h = toHistory([
    { kind: 'user', who: 'a', text: 'fix it' },
    { kind: 'ai', text: `Sure.\n${edit}` },
    { kind: 'user', who: 'b', text: '```edit path=kept.txt``` is literal from a user' },
  ], { nameOf, strip });
  assert.equal(h[1].content, 'Sure.\n[edit: src/a.py]');
  assert.match(h[2].content, /kept\.txt/);
});

test('toHistory keeps only the last 20 messages', () => {
  const msgs = Array.from({ length: 30 }, (_, i) => ({ kind: i % 2 ? 'ai' : 'user', who: 'a', text: `m${i}` }));
  const h = toHistory(msgs, { nameOf, strip });
  assert.equal(HISTORY_LIMIT, 20);
  assert.equal(h.length, 20);
  assert.equal(h[0].content, 'Alex: m10');
  assert.equal(h.at(-1).content, 'm29');
});

test('toHistory merges same-role turns, drops empty ones, and opens with a user turn', () => {
  const h = toHistory([
    { kind: 'ai', text: 'orphan answer' },
    { kind: 'user', who: 'a', text: 'one' },
    { kind: 'user', who: 'b', text: 'two' },
    { kind: 'ai', text: '   ' },
    { kind: 'ai', text: 'answer' },
  ], { nameOf, strip });
  assert.deepEqual(h, [{ role: 'user', content: 'Alex: one\n\nJamie: two' }, { role: 'assistant', content: 'answer' }]);
});

test('toHistory skips malformed entries', () => {
  assert.deepEqual(toHistory([null, { kind: 'user' }, 5, { kind: 'user', who: 'a', text: 'ok' }], { nameOf }), [{ role: 'user', content: 'Alex: ok' }]);
  assert.deepEqual(toHistory(undefined), []);
});

test('fitToBudget keeps files whole while they fit and cuts the one that does not', () => {
  const r = fitToBudget([{ path: 'a', text: 'x'.repeat(10) }, { path: 'b', text: 'y'.repeat(10) }, { path: 'c', text: 'z' }], 15);
  assert.deepEqual(r.files.map((f) => [f.path, f.text.length, f.truncated]), [['a', 10, false], ['b', 5, true]]);
  assert.equal(r.chars, 15);
});

test('fitToBudget under the limit returns everything untouched', () => {
  const r = fitToBudget([{ path: 'a', text: 'abc' }, { path: 'b', text: '' }]);
  assert.equal(r.chars, 3);
  assert.deepEqual(r.files.map((f) => f.truncated), [false, false]);
});

test('canAttach enforces the file count and the character budget', () => {
  assert.deepEqual(canAttach({ count: 0, chars: 0 }, 100), { ok: true, reason: null });
  assert.equal(canAttach({ count: 5, chars: 0 }, 1).reason, 'max-files');
  assert.equal(canAttach({ count: 1, chars: 59990 }, 11).reason, 'over-budget');
  assert.equal(canAttach({ count: 1, chars: 59990 }, 10).ok, true);
});

test('systemPrompt carries the intro, the edit rules and each file with its path', () => {
  const s = systemPrompt({
    projectName: 'Lantern "Game"\nv2',
    editInstructions: 'EDIT RULES HERE',
    files: [{ path: 'src/a.js', text: 'const a = 1;', truncated: false }, { path: 'b.md', text: 'x', truncated: true }],
  });
  assert.match(s, /coding assistant/);
  assert.match(s, /project "Lantern  Game v2"/);
  assert.match(s, /EDIT RULES HERE/);
  assert.match(s, /src\/a\.js\n```\nconst a = 1;\n```/);
  assert.match(s, /b\.md \(truncated to fit the context budget\)/);
});

test('systemPrompt fence is longer than any backtick run in the file', () => {
  const s = systemPrompt({ projectName: 'p', files: [{ path: 'f.md', text: 'a ```` b' }] });
  assert.match(s, /\n`````\na ```` b\n`````/);
});

test('systemPrompt without files or instructions is just the intro', () => {
  const s = systemPrompt({ projectName: '' });
  assert.match(s, /project "this project"/);
  assert.doesNotMatch(s, /Files the asker/);
});

test('lineDiff: identical, insert, delete, replace, and empty sides', () => {
  assert.deepEqual(lineDiff('a\nb', 'a\nb').map((o) => o.op), [' ', ' ']);
  assert.deepEqual(lineDiff('a\nc', 'a\nb\nc'), [{ op: ' ', text: 'a' }, { op: '+', text: 'b' }, { op: ' ', text: 'c' }]);
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nc'), [{ op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: ' ', text: 'c' }]);
  assert.deepEqual(lineDiff('x', 'y'), [{ op: '-', text: 'x' }, { op: '+', text: 'y' }]);
  assert.deepEqual(lineDiff('', 'new'), [{ op: '+', text: 'new' }]);
  assert.deepEqual(lineDiff('gone\n', ''), [{ op: '-', text: 'gone' }]);
});

test('lineDiff output rebuilds both sides exactly', () => {
  const before = ['one', 'two', 'three', 'four', 'five', 'six'].join('\n');
  const after = ['one', '2', 'three', 'five', 'six', 'seven'].join('\n');
  const ops = lineDiff(before, after);
  assert.equal(ops.filter((o) => o.op !== '+').map((o) => o.text).join('\n'), before);
  assert.equal(ops.filter((o) => o.op !== '-').map((o) => o.text).join('\n'), after);
});

test('lineDiff falls back for very large edits instead of building a huge table', () => {
  const big = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n');
  const ops = lineDiff(big, big + '\nextra');
  assert.equal(ops.filter((o) => o.op === '-').length, 3000);
  assert.equal(ops.filter((o) => o.op === '+').length, 3001);
});

test('collapseDiff keeps context around changes and marks the gaps', () => {
  const ops = Array.from({ length: 10 }, (_, i) => ({ op: i === 5 ? '+' : ' ', text: `l${i}` }));
  const c = collapseDiff(ops, 1);
  assert.deepEqual(c.map((o) => o.op), ['…', ' ', '+', ' ', '…']);
  assert.deepEqual(c.map((o) => o.text), ['', 'l4', 'l5', 'l6', '']);
  assert.deepEqual(collapseDiff(ops.slice(0, 1), 1), []);
});

test('summarizeBlocks counts added and removed lines across blocks', () => {
  const r = summarizeBlocks([
    { search: 'a\nb', replace: 'a\nc\nd' },
    { search: '', replace: 'new file line' },
  ]);
  assert.equal(r.removed, 1);
  assert.equal(r.added, 3);
  assert.deepEqual(r.lines.map((l) => l.op), [' ', '-', '+', '+', '…', '+']);
});

test('summarizeBlocks with no blocks is empty', () => {
  assert.deepEqual(summarizeBlocks(undefined), { added: 0, removed: 0, lines: [] });
});

test('relTime: just now, minutes, hours, days, then a date', () => {
  const now = 1_000_000_000_000;
  assert.equal(relTime(now - 10_000, now), 'just now');
  assert.equal(relTime(now - 3 * 60_000, now), '3m ago');
  assert.equal(relTime(now - 5 * 3_600_000, now), '5h ago');
  assert.equal(relTime(now - 2 * 86_400_000, now), '2d ago');
  assert.match(relTime(now - 30 * 86_400_000, now), /\S/);
  assert.equal(relTime(undefined, now), '');
  assert.equal(relTime(now + 5000, now), 'just now');
});

test('busyOf: idle, mine, someone else fresh, someone else stale', () => {
  const now = 10_000_000;
  assert.deepEqual(busyOf({}, { meId: 'me', now }), { by: null, mine: false, other: false, expiresIn: 0 });
  assert.equal(busyOf({ busyBy: 'me', since: now }, { meId: 'me', now }).mine, true);
  const fresh = busyOf({ busyBy: 'jamie', since: now - 10_000 }, { meId: 'me', now });
  assert.equal(fresh.other, true);
  assert.equal(fresh.expiresIn, 150_000 - 10_000);
  assert.equal(busyOf({ busyBy: 'jamie', since: now - 200_000 }, { meId: 'me', now }).other, false);
  assert.equal(busyOf({ busyBy: 'jamie' }, { meId: 'me', now }).other, false);
});

test('meterView matches the header numbers and warns from 80 percent', () => {
  assert.equal(meterView(null), null);
  const capped = meterView({ capUsd: 10, usedUsd: 8.5 });
  assert.equal(capped.label, 'Your share this month');
  assert.equal(capped.value, '$8.50 / $10');
  assert.equal(capped.pct, 85);
  assert.equal(capped.warn, true);
  assert.equal(capped.capped, false);
  assert.equal(meterView({ capUsd: 10, usedUsd: 10 }).capped, true);
  const own = meterView({ usedUsd: 1.234 });
  assert.equal(own.label, 'Spend on your key this month');
  assert.equal(own.value, '$1.23');
  assert.equal(own.showBar, false);
  assert.equal(meterView({ usedUsd: 'oops' }).value, '$0.00');
});

test('blockedReason gives the first reason that applies', () => {
  assert.equal(blockedReason({ canEdit: false, source: { id: 1 } }), 'Viewers can read the thread but cannot prompt.');
  assert.equal(blockedReason({ canEdit: true, source: null }), 'Connect a key or accept a grant to prompt.');
  assert.equal(blockedReason({ canEdit: true, source: {}, capped: true }), 'This grant hit its monthly cap.');
  assert.equal(blockedReason({ canEdit: true, source: {}, capped: false }), '');
});

test('proposalsByMsg groups by message and path, keeping order', () => {
  const by = proposalsByMsg([
    { id: 'm1:a', msgId: 'm1', path: 'a' },
    { id: 'm1:b', msgId: 'm1', path: 'b' },
    { id: 'm2:a', msgId: 'm2', path: 'a' },
    { id: 'x', path: 'a' },
    null,
  ]);
  assert.deepEqual([...by.keys()], ['m1', 'm2']);
  assert.deepEqual([...by.get('m1').keys()], ['a', 'b']);
  assert.equal(by.get('m2').get('a')[0].id, 'm2:a');
  assert.equal(proposalsByMsg().size, 0);
});

test('nearBottom uses the slack in pixels', () => {
  assert.equal(nearBottom({ scrollTop: 900, scrollHeight: 1000, clientHeight: 100 }), true);
  assert.equal(nearBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 100 }), false);
  assert.equal(nearBottom({ scrollTop: 800, scrollHeight: 1000, clientHeight: 100 }, 0), false);
  assert.equal(nearBottom({ scrollTop: 900, scrollHeight: 1000, clientHeight: 100 }, 0), true);
});
