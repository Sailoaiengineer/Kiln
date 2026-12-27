import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canEditChannel, canManageMembers, canLeaveChannel, addablePeople } from './permissions.js';

const pub = { kind: 'channel', name: 'random', isPrivate: false, createdBy: 'olga', memberIds: ['olga'] };
const priv = { kind: 'channel', name: 'design', isPrivate: true, createdBy: 'olga', memberIds: ['olga', 'ed'] };
const general = { kind: 'channel', name: 'general', isPrivate: false, createdBy: 'olga', memberIds: ['olga'] };
const dm = { kind: 'dm', name: '', isPrivate: true, createdBy: 'olga', memberIds: ['olga', 'ed'] };

test('edit: the creator or a project Admin or Owner, never an Editor or Viewer who did not create it', () => {
  assert.equal(canEditChannel(pub, 'ed', 'Editor'), false);
  assert.equal(canEditChannel(pub, 'olga', 'Editor'), true);
  assert.equal(canEditChannel(pub, 'ada', 'Admin'), true);
  assert.equal(canEditChannel(pub, 'ada', 'Viewer'), false);
  assert.equal(canEditChannel(dm, 'olga', 'Owner'), false);
});

test('members: only private channels, and only the creator or a project Admin or Owner manage them', () => {
  assert.equal(canManageMembers(pub, 'olga', 'Owner'), false);
  assert.equal(canManageMembers(priv, 'ed', 'Editor'), false);
  assert.equal(canManageMembers(priv, 'olga', 'Editor'), true);
  assert.equal(canManageMembers(priv, 'ada', 'Admin'), true);
});

test('leave: any channel except #general; DMs never', () => {
  assert.equal(canLeaveChannel(pub), true);
  assert.equal(canLeaveChannel(priv), true);
  assert.equal(canLeaveChannel(general), false);
  assert.equal(canLeaveChannel(dm), false);
});

test('addable people: project members not yet in the channel, by name', () => {
  const users = {
    olga: { name: 'Olga', role: 'Owner' }, ed: { name: 'Ed', role: 'Editor' },
    vera: { name: 'Vera', role: 'Viewer' }, ghost: { name: 'Gone' },
  };
  assert.deepEqual(addablePeople(users, priv), [{ id: 'vera', name: 'Vera' }]);
});
