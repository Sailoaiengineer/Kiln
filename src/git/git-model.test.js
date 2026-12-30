import { test } from 'node:test';
import assert from 'node:assert/strict';
import { when, undoChoices, undoLastText } from './git-model.js';

test('when: short words for recent times, then the date', () => {
  const now = Date.UTC(2026, 11, 30, 12);
  assert.equal(when(now - 10_000, now), 'just now');
  assert.equal(when(now - 60_000, now), '1 minute ago');
  assert.equal(when(now - 3 * 3600_000, now), '3 hours ago');
  assert.equal(when(now - 2 * 86400_000, now), '2 days ago');
  assert.equal(when(Date.UTC(2026, 0, 5), now), '2026-01-05');
});

test('undo choices: Undo Commit only for the newest unpushed commit, Revert for any plain one', () => {
  const info = { branch: 'main', commits: [{ subject: 'Last', pushed: false }, { subject: 'Merge', pushed: true, merge: true }, { subject: 'First', pushed: true, first: true }] };
  assert.deepEqual(undoChoices(info, 0), { revert: true, undoLast: true });
  assert.deepEqual(undoChoices(info, 1), { revert: false, undoLast: false });
  assert.deepEqual(undoChoices(info, 2), { revert: false, undoLast: false });
  assert.equal(undoChoices({ ...info, commits: [{ subject: 'x', pushed: true }] }, 0).undoLast, false, 'pushed');
  assert.equal(undoChoices({ ...info, branch: null }, 0).undoLast, false, 'no branch (detached)');
  assert.deepEqual(undoChoices(info, 9), { revert: false, undoLast: false });
  assert.match(undoLastText(info.commits[0]), /stay in your files/);
});
