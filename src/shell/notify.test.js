import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toastVisible } from './notify.js';

test('toasts show by default, and errors still show in Do Not Disturb', () => {
  assert.equal(toastVisible('circle-check'), true);
  assert.equal(toastVisible('circle-check', { dnd: true }), false);
  assert.equal(toastVisible('triangle-alert', { dnd: true }), true);
  assert.equal(toastVisible('circle-alert', { dnd: true }), true);
});

test('a Do Not Show Again toast stays hidden, errors excepted', () => {
  assert.equal(toastVisible('info', { quiet: true }), false);
  assert.equal(toastVisible('triangle-alert', { quiet: true }), true);
});
