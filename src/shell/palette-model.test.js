import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fuzzyMatch, parseInput, rankItems, commandLabel, splitPath, pushRecent } from './palette-model.js';

test('fuzzy: subsequence matches in order, case-insensitive, returns positions', () => {
  const m = fuzzyMatch('ms', 'Main.js/Sample');
  assert.ok(m);
  assert.deepEqual(m.positions, [0, 6]);
  assert.equal(fuzzyMatch('xz', 'Main.js'), null);
  assert.equal(fuzzyMatch('', 'anything').score, 0);
});

test('fuzzy: word-start and consecutive matches score higher', () => {
  const boundary = fuzzyMatch('sh', 'Share Project').score;
  const middle = fuzzyMatch('sh', 'Dashboard').score;
  assert.ok(boundary > middle);
  const consecutive = fuzzyMatch('pro', 'Project').score;
  const spread = fuzzyMatch('pro', 'xpxrxo').score;
  assert.ok(consecutive > spread);
});

test('parseInput: > switches to commands, anything else is files', () => {
  assert.deepEqual(parseInput('app'), { mode: 'files', query: 'app' });
  assert.deepEqual(parseInput('>  share'), { mode: 'commands', query: 'share' });
  assert.deepEqual(parseInput(undefined), { mode: 'files', query: '' });
});

test('rankItems: filters, sorts by score, keeps order for ties, highlights', () => {
  const items = ['src/app.js', 'docs/readme.md', 'src/apple.js'].map((label) => ({ label }));
  const out = rankItems(items, 'app');
  assert.deepEqual(out.map((r) => r.item.label), ['src/app.js', 'src/apple.js']);
  assert.ok(out[0].positions.length === 3);
  assert.equal(rankItems(items, 'zzz').length, 0);
});

test('rankItems: empty query lists recently used first, then given order', () => {
  const items = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }];
  const out = rankItems(items, '', { recent: ['c', 'a'] });
  assert.deepEqual(out.map((r) => r.item.id), ['c', 'a', 'b']);
});

test('rankItems: limit caps the list', () => {
  const items = Array.from({ length: 50 }, (_, i) => ({ label: 'f' + i }));
  assert.equal(rankItems(items, '', { limit: 5 }).length, 5);
});

test('commandLabel and splitPath', () => {
  assert.equal(commandLabel({ category: 'Kiln', title: 'Share Project...' }), 'Kiln: Share Project...');
  assert.equal(commandLabel({ title: 'Show Welcome' }), 'Show Welcome');
  assert.deepEqual(splitPath('src/shell/palette.js'), { base: 'palette.js', dir: 'src/shell', baseStart: 10 });
  assert.deepEqual(splitPath('index.html'), { base: 'index.html', dir: '', baseStart: 0 });
});

test('pushRecent: moves to front, no duplicates, capped', () => {
  assert.deepEqual(pushRecent(['a', 'b'], 'b'), ['b', 'a']);
  assert.equal(pushRecent(['a', 'b', 'c'], 'd', 3).length, 3);
});

test('commandLabel does not double a category the title already has', async () => {
  const { commandLabel } = await import('./palette-model.js');
  assert.equal(commandLabel({ category: 'View', title: 'View: Toggle Panel' }), 'View: Toggle Panel');
  assert.equal(commandLabel({ category: 'View', title: 'Toggle Panel' }), 'View: Toggle Panel');
});
