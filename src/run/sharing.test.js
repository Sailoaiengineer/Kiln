import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canTypeIn, watchLabel, teammateTerminals, peopleLine } from './sharing.js';

test('only type mode lets Editors and above type; Viewers never can', () => {
  assert.equal(canTypeIn('type', 'Editor'), true);
  assert.equal(canTypeIn('type', 'Admin'), true);
  assert.equal(canTypeIn('type', 'Owner'), true);
  assert.equal(canTypeIn('type', 'Viewer'), false);
  assert.equal(canTypeIn('type', null), false);
  assert.equal(canTypeIn('view', 'Editor'), false);
  assert.equal(canTypeIn('off', 'Owner'), false);
});

test('the watch label says typing only when the viewer can type', () => {
  assert.equal(watchLabel('Ana', 'type', 'Editor'), 'Ana is letting you type');
  assert.equal(watchLabel('Ana', 'type', 'Viewer'), "Watching Ana's terminal");
  assert.equal(watchLabel('Ana', 'view', 'Editor'), "Watching Ana's terminal");
});

test('teammate terminals skip the viewer own and sort by owner name', () => {
  const t = (termId, id, name) => ({ termId, owner: { id, name }, mode: 'view', title: 'Kiln shell' });
  const list = [t('t_3', 'me', 'Me'), t('t_2', 'b', 'Ben'), t('t_1', 'a', 'Ana'), t('t_4', 'b', 'Ben')];
  assert.deepEqual(teammateTerminals(list, 'me').map((x) => x.termId), ['t_1', 't_2', 't_4']);
  assert.deepEqual(teammateTerminals([], 'me'), []);
  assert.equal(list.length, 4); // input is not reordered
});

test('the people line marks the owner and names the viewer as You', () => {
  const people = [{ id: 'a', name: 'Ana', owner: true }, { id: 'me', name: 'Me', owner: false }];
  assert.equal(peopleLine(people, 'me'), 'Ana (owner), You');
  assert.equal(peopleLine(people, 'a'), 'You (owner), Me');
  assert.equal(peopleLine([], 'me'), '');
});
