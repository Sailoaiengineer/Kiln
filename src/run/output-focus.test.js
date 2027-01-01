import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUIET_MS, wantsOutputFocus, isTyping } from './output-focus.js';

const waiting = { endedLine: false, quietMs: QUIET_MS, running: true, typedInEditor: false };

test('output takes focus only for a prompt that has gone quiet while the run goes on', () => {
  assert.equal(wantsOutputFocus(waiting), true, 'a prompt with no newline, quiet, still running');
  assert.equal(wantsOutputFocus({ ...waiting, endedLine: true }), false, 'the last output ended a line');
  assert.equal(wantsOutputFocus({ ...waiting, quietMs: QUIET_MS - 1 }), false, 'output is still coming');
  assert.equal(wantsOutputFocus({ ...waiting, running: false }), false, 'the run has ended');
  assert.equal(wantsOutputFocus({ ...waiting, typedInEditor: true }), false, 'the person is typing in the editor');
  assert.equal(wantsOutputFocus({ ...waiting, quietMs: 400 }), false, 'progress dots every 400 ms are not a prompt');
});

test('isTyping: text keys count, the keys that start a run do not', () => {
  for (const key of ['a', ' ', 'Enter', 'Backspace']) assert.equal(isTyping({ key }), true, key);
  assert.equal(isTyping({ key: 'F5' }), false);
  assert.equal(isTyping({ key: 'Enter', ctrlKey: true }), false);
  assert.equal(isTyping({ key: 'Control', ctrlKey: true }), false);
});
