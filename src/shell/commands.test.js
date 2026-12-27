import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerCommand, runCommand, listCommands, matchesKeys, keyLabel, _reset } from './commands.js';

test('register, run, when and unregister', () => {
  _reset();
  let n = 0, on = true;
  const off = registerCommand({ id: 'a', title: 'A', run: () => n++, when: () => on });
  assert.equal(runCommand('a'), true); assert.equal(n, 1);
  on = false; assert.equal(runCommand('a'), false); assert.equal(listCommands().length, 0);
  on = true; off(); assert.equal(runCommand('a'), false);
});

test('key matching and labels', () => {
  const e = (o) => ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
  assert.ok(matchesKeys('Ctrl+Shift+P', e({ ctrlKey: true, shiftKey: true, key: 'P', code: 'KeyP' })));
  assert.ok(!matchesKeys('Ctrl+P', e({ ctrlKey: true, shiftKey: true, key: 'P' })));
  assert.ok(matchesKeys('Ctrl+`', e({ ctrlKey: true, key: 'Dead', code: 'Backquote' })));
  assert.ok(matchesKeys('Ctrl+B', e({ metaKey: true, key: 'b' }), true));
  assert.equal(keyLabel('Ctrl+Shift+P', true), '⌘⇧P');
  assert.equal(keyLabel('Ctrl+B'), 'Ctrl+B');
});

test('the physical key counts only when the layout types no Latin letter there', () => {
  const ev = (o) => ({ ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, ...o });
  assert.equal(matchesKeys('Ctrl+W', ev({ key: 'z', code: 'KeyW' })), false, 'AZERTY undo must not close the editor');
  assert.equal(matchesKeys('Ctrl+S', ev({ key: 'ы', code: 'KeyS' })), true, 'Cyrillic layout');
  assert.equal(matchesKeys('Ctrl+Alt+N', ev({ key: 'ń', code: 'KeyN', altKey: true })), false, 'AltGr types a letter');
  assert.equal(matchesKeys('Ctrl+Alt+N', ev({ key: 'n', code: 'KeyN', altKey: true })), true);
});
