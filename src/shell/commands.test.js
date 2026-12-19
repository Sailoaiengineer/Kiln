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
