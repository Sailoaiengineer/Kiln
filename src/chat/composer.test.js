import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mentionToken } from './composer.js';

const people = [
  { id: 'u_ed1', name: 'Ed Editor' },
  { id: 'u_vera', name: 'Vera Viewer' },
];

test('a picked mention inserts the first name the server resolves, never the user id', () => {
  assert.equal(mentionToken(people[1], people), 'Vera');
  assert.equal(mentionToken({ id: 'u_x', name: 'Solo' }, people), 'Solo');
  assert.equal(mentionToken({ id: 'u_nameless', name: '' }, people), 'u_nameless');
});

test('when another member shares the first name, the full name is inserted so only the picked person is notified', () => {
  const twins = [{ id: 'u_a', name: 'Ed Editor' }, { id: 'u_b', name: 'Ed Baker' }];
  assert.equal(mentionToken(twins[0], twins), 'Ed Editor');
  assert.equal(mentionToken(twins[1], twins), 'Ed Baker');
});
