import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerCommand, _reset } from './commands.js';
import { bindingAllowed, findBinding } from './keybindings.js';

const ev = (o) => ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });

test('plain keys do not fire inside fields; chords and F1/F5 do', () => {
  assert.equal(bindingAllowed('F5', true), true);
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

test('Ctrl+N fires New Untitled File, also from inside the editor', () => {
  _reset();
  registerCommand({ id: 'workbench.action.files.newFile', title: 'New Untitled File', keys: 'Ctrl+N', run() {} });
  assert.equal(findBinding(ev({ ctrlKey: true, key: 'n', code: 'KeyN' }), { editing: true }).id, 'workbench.action.files.newFile');
  assert.equal(findBinding(ev({ ctrlKey: true, altKey: true, key: 'n', code: 'KeyN' })), null);
});
