import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerCommand, _reset } from './commands.js';
import { bindingAllowed, findBinding } from './keybindings.js';

const ev = (o) => ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });

test('plain keys do not fire inside fields; chords, F1 and the debug keys do', () => {
  assert.equal(bindingAllowed('F5', true), true);
  for (const k of ['F9', 'F10', 'F11', 'Shift+F11', 'Shift+F5', 'F6']) assert.equal(bindingAllowed(k, true), true, k);
  assert.equal(bindingAllowed('F12', true), false);
  assert.equal(bindingAllowed('F2', true), false);
  assert.equal(bindingAllowed('Ctrl+B', true), true);
  assert.equal(bindingAllowed('Ctrl+Alt+B', true), true);
  assert.equal(bindingAllowed('Ctrl+Shift+E', true), true);
  assert.equal(bindingAllowed('F2', false), true);
});

test('findBinding picks the enabled command with matching keys', () => {
  _reset();
  registerCommand({ id: 'x.side', title: 'Side', keys: 'Ctrl+B', run() {} });
  registerCommand({ id: 'x.aux', title: 'Aux', keys: 'Ctrl+Alt+B', run() {} });
  registerCommand({ id: 'x.off', title: 'Off', keys: 'Ctrl+J', when: () => false, run() {} });
  assert.equal(findBinding(ev({ ctrlKey: true, key: 'b' })).id, 'x.side');
  assert.equal(findBinding(ev({ ctrlKey: true, altKey: true, key: 'b' })).id, 'x.aux');
  assert.equal(findBinding(ev({ ctrlKey: true, key: 'j' })), null);
  assert.equal(findBinding(ev({ key: 'b' })), null);
  assert.equal(findBinding(ev({ key: 'b' }), { editing: true }), null);
});
