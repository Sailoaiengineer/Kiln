import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatMode, shouldAnnounce } from './notify.js';

test('chatMode: This computer first, then the Personal project, else a team project', () => {
  assert.equal(chatMode({ localOnly: true, personal: true }), 'local');
  assert.equal(chatMode({ localOnly: false, personal: true }), 'personal');
  assert.equal(chatMode({ localOnly: false, personal: false }), 'team');
});

test('shouldAnnounce: a direct message from someone else, once per conversation, not in the open one', () => {
  const dm = { userId: 'ada', channelId: 'dm1' };
  const announced = new Set();
  assert.equal(shouldAnnounce({ message: dm, meId: 'me', isChannel: false, open: false, announced }), true);
  announced.add('dm1');
  assert.equal(shouldAnnounce({ message: dm, meId: 'me', isChannel: false, open: false, announced }), false);
  assert.equal(shouldAnnounce({ message: { ...dm, channelId: 'dm2' }, meId: 'me', isChannel: false, open: true, announced }), false);
  assert.equal(shouldAnnounce({ message: { ...dm, userId: 'me' }, meId: 'me', isChannel: false, open: false, announced }), false);
  assert.equal(shouldAnnounce({ message: { ...dm, channelId: 'c1' }, meId: 'me', isChannel: true, open: false, announced }), false);
});
