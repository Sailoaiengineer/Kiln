import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerCommand, _reset } from './commands.js';
import { bindingAllowed, findBinding, findChordBinding, findPrefix, resolveKey } from './keybindings.js';

const ev = (o) => ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });

test('plain keys do not fire inside fields; chords and F1/F5 do', () => {
  assert.equal(bindingAllowed('F5', true), true);
  assert.equal(bindingAllowed('F2', true), false);
  assert.equal(bindingAllowed('Ctrl+B', true), true);
  assert.equal(bindingAllowed('Ctrl+Alt+B', true), true);
  assert.equal(bindingAllowed('Ctrl+Shift+E', true), true);
  assert.equal(bindingAllowed('Ctrl+K Ctrl+S', true), true);
  assert.equal(bindingAllowed('F2', false), true);
});

test('findBinding picks the enabled command with matching keys', () => {
  _reset();
  registerCommand({ id: 'x.side', title: 'Side', keys: 'Ctrl+B', run() {} });
  registerCommand({ id: 'x.aux', title: 'Aux', keys: 'Ctrl+Alt+B', run() {} });
  registerCommand({ id: 'x.off', title: 'Off', keys: 'Ctrl+J', when: () => false, run() {} });
  registerCommand({ id: 'x.chord', title: 'Chord', keys: 'Ctrl+K Ctrl+S', run() {} });
  registerCommand({ id: 'x.alt', title: 'Alt', keys: 'Ctrl+N', altKeys: ['Ctrl+Alt+N'], run() {} });
  assert.equal(findBinding(ev({ ctrlKey: true, key: 'b' })).id, 'x.side');
  assert.equal(findBinding(ev({ ctrlKey: true, altKey: true, key: 'b' })).id, 'x.aux');
  assert.equal(findBinding(ev({ ctrlKey: true, key: 'j' })), null);
  assert.equal(findBinding(ev({ key: 'b' })), null);
  assert.equal(findBinding(ev({ key: 'b' }), { editing: true }), null);
  assert.equal(findBinding(ev({ ctrlKey: true, key: 'k' })), null);
  assert.equal(findBinding(ev({ ctrlKey: true, altKey: true, key: 'n' })).id, 'x.alt');
});

test('multi-chord prefix waits, then the second chord runs the command', () => {
  _reset();
  registerCommand({ id: 'x.save', title: 'Save', keys: 'Ctrl+S', run() {} });
  registerCommand({ id: 'x.keys', title: 'Keyboard Shortcuts', keys: 'Ctrl+K Ctrl+S', run() {} });
  registerCommand({ id: 'x.theme', title: 'Color Theme', keys: 'Ctrl+K Ctrl+T', run() {} });
  const k = ev({ ctrlKey: true, key: 'k', code: 'KeyK' });
  const s = ev({ ctrlKey: true, key: 's', code: 'KeyS' });
  const t = ev({ ctrlKey: true, key: 't', code: 'KeyT' });
  assert.equal(findPrefix(k), 'Ctrl+K');
  assert.equal(findBinding(s).id, 'x.save');
  assert.equal(findChordBinding(s, 'Ctrl+K').id, 'x.keys');
  assert.equal(findChordBinding(t, 'Ctrl+K').id, 'x.theme');

  const wait = resolveKey(k, { prefix: '' });
  assert.equal(wait.action, 'wait');
  assert.equal(wait.prefix, 'Ctrl+K');
  assert.equal(wait.consume, false);

  const run = resolveKey(s, { prefix: 'Ctrl+K' });
  assert.equal(run.action, 'run');
  assert.equal(run.command.id, 'x.keys');
  assert.equal(run.consume, true);

  const cancel = resolveKey(ev({ key: 'Escape' }), { prefix: 'Ctrl+K' });
  assert.equal(cancel.action, 'cancel');

  const fallthrough = resolveKey(ev({ ctrlKey: true, key: 'b', code: 'KeyB' }), { prefix: 'Ctrl+K' });
  assert.equal(fallthrough.cancelled, true);
  assert.equal(fallthrough.action, 'none');
});
