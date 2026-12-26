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
  assert.ok(matchesKeys('Ctrl+Alt+-', e({ ctrlKey: true, altKey: true, key: '-', code: 'Minus' })));
  assert.ok(matchesKeys('Ctrl+Shift+-', e({ ctrlKey: true, shiftKey: true, key: '_', code: 'Minus' })));
  assert.ok(matchesKeys('Ctrl+B', e({ metaKey: true, key: 'b' }), true));
  assert.equal(keyLabel('Ctrl+Shift+P', true), '⌘⇧P');
  assert.equal(keyLabel('Ctrl+B'), 'Ctrl+B');
  assert.ok(matchesKeys('Ctrl+K Ctrl+S', e({ ctrlKey: true, key: 'k', code: 'KeyK' })));
  assert.ok(!matchesKeys('Ctrl+K Ctrl+S', e({ ctrlKey: true, key: 's', code: 'KeyS' })));
  assert.equal(keyLabel('Ctrl+K Ctrl+S', true), '⌘K ⌘S');
  assert.equal(keyLabel('Ctrl+K Ctrl+S'), 'Ctrl+K Ctrl+S');
});
