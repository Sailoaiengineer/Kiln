import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectLabel, sortProjects, pickStartProject, PERSONAL_NAME } from './solo.js';

const team = { id: 'p_team000000a', name: 'Game', personal: false };
const mine = { id: 'p_mine0000000', name: 'Personal', personal: true };

test('the personal workspace always reads Personal, other projects keep their name', () => {
  assert.equal(projectLabel({ ...mine, name: 'Renamed' }), PERSONAL_NAME);
  assert.equal(projectLabel(team), 'Game');
  assert.equal(projectLabel(undefined), 'Kiln');
});

test('the switcher lists the personal workspace first and keeps the rest in order', () => {
  const b = { id: 'p_b000000000a', name: 'B', personal: false };
  assert.deepEqual(sortProjects([team, b, mine]).map((p) => p.id), [mine.id, team.id, b.id]);
  assert.deepEqual(sortProjects([team]).map((p) => p.id), [team.id]);
});

test('start opens the saved project while it is listed, else the personal workspace', () => {
  assert.equal(pickStartProject([team, mine], team.id), team.id);
  assert.equal(pickStartProject([team, mine], 'p_gone0000000'), mine.id);
  assert.equal(pickStartProject([team, mine], null), mine.id);
  assert.equal(pickStartProject([team], null), null);
});
