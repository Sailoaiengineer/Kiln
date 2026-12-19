import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toMs, relativeTime, absoluteTime, sizeChange, reasonLabel, canRestore, sortDeleted, initials, fileName, dirName,
} from './history-model.js';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const ago = (ms) => NOW - ms;
const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;

test('toMs: accepts epoch milliseconds and ISO strings, rejects junk', () => {
  assert.equal(toMs(NOW), NOW);
  assert.equal(toMs('2026-12-19T12:00:00.000Z'), NOW);
  assert.ok(Number.isNaN(toMs('not a date')));
});

test('relativeTime: plain words for recent times', () => {
  assert.equal(relativeTime(ago(30 * 1000), NOW), 'just now');
  assert.equal(relativeTime(ago(4 * MIN), NOW), '4 min ago');
  assert.equal(relativeTime(ago(59 * MIN), NOW), '59 min ago');
  assert.equal(relativeTime(ago(2 * HOUR), NOW), '2 h ago');
  assert.equal(relativeTime(ago(DAY), NOW), '1 day ago');
  assert.equal(relativeTime(ago(3 * DAY), NOW), '3 days ago');
});

test('relativeTime: a clock slightly ahead of this one reads as just now, and ISO input works', () => {
  assert.equal(relativeTime(NOW + 5000, NOW), 'just now');
  assert.equal(relativeTime(new Date(ago(4 * MIN)).toISOString(), NOW), '4 min ago');
});

test('relativeTime: older than a week falls back to a short date, bad input to empty text', () => {
  const old = ago(10 * DAY);
  assert.equal(relativeTime(old, NOW), new Date(old).toLocaleDateString([], { month: 'short', day: 'numeric' }));
  assert.equal(relativeTime('garbage', NOW), '');
  assert.equal(relativeTime(undefined, NOW), '');
});

test('absoluteTime: full date and time for hover text, empty for bad input', () => {
  assert.equal(absoluteTime(NOW), new Date(NOW).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }));
  assert.equal(absoluteTime('nope'), '');
});

test('sizeChange: signed character deltas against the previous version', () => {
  assert.deepEqual(sizeChange(130, 10), { text: '+120 chars', tone: 'up' });
  assert.deepEqual(sizeChange(92, 100), { text: '-8 chars', tone: 'down' });
  assert.deepEqual(sizeChange(6, 5), { text: '+1 char', tone: 'up' });
  assert.deepEqual(sizeChange(5, 5), { text: 'No size change', tone: 'same' });
});

test('sizeChange: the oldest version has nothing to compare with, so it shows its own size', () => {
  assert.deepEqual(sizeChange(42, undefined), { text: '42 chars', tone: 'new' });
  assert.deepEqual(sizeChange(1, null), { text: '1 char', tone: 'new' });
  assert.deepEqual(sizeChange(NaN, 3), { text: '', tone: 'same' });
});

test('reasonLabel: names restore, delete and import; edits carry no tag', () => {
  assert.equal(reasonLabel('restore'), 'Before restore');
  assert.equal(reasonLabel('delete'), 'Before delete');
  assert.equal(reasonLabel('import'), 'Imported');
  assert.equal(reasonLabel('edit'), null);
  assert.equal(reasonLabel('something-new'), null);
  assert.equal(reasonLabel(undefined), null);
});

test('canRestore: Editor and above may restore, Viewers and unknown roles may not', () => {
  for (const r of ['Owner', 'Admin', 'Editor']) assert.equal(canRestore(r), true, r);
  for (const r of ['Viewer', '', undefined, null, 'Nobody']) assert.equal(canRestore(r), false, String(r));
});

test('sortDeleted: newest deletion first, mixed time formats, ties by path, input not mutated', () => {
  const input = [
    { path: 'b.js', deletedAt: NOW - 2 * HOUR, lastVersionId: 'v1' },
    { path: 'a.js', deletedAt: new Date(NOW).toISOString(), lastVersionId: 'v2' },
    { path: 'c.js', deletedAt: NOW - 2 * HOUR, lastVersionId: 'v3' },
    { path: 'd.js', deletedAt: NOW - 5 * MIN, lastVersionId: 'v4' },
  ];
  const before = JSON.stringify(input);
  assert.deepEqual(sortDeleted(input).map((f) => f.path), ['a.js', 'd.js', 'b.js', 'c.js']);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(sortDeleted(null), []);
});

test('initials: first letters of the first two words, upper case, safe fallback', () => {
  assert.equal(initials('Ada Lovelace'), 'AL');
  assert.equal(initials('madonna'), 'M');
  assert.equal(initials('Jean-Luc Picard Esq'), 'JP');
  assert.equal(initials('  '), '?');
  assert.equal(initials(null), '?');
});

test('fileName and dirName split a project path', () => {
  assert.equal(fileName('src/lib/a.js'), 'a.js');
  assert.equal(dirName('src/lib/a.js'), 'src/lib');
  assert.equal(fileName('README.md'), 'README.md');
  assert.equal(dirName('README.md'), '');
});
