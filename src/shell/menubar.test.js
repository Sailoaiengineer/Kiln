import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerCommand, _reset } from './commands.js';
import { itemState, MENUS } from './menubar.js';

test('menu rows are greyed out until their command is registered', () => {
  _reset();
  const item = { cmd: 'x.run', label: 'Run' };
  assert.equal(itemState(item, { isMac: false }).enabled, false);
  registerCommand({ id: 'x.run', title: 'Run it', keys: 'Ctrl+Shift+R', run() {} });
  const s = itemState(item, { isMac: false });
  assert.equal(s.enabled, true);
  assert.equal(s.label, 'Run');
  assert.equal(s.hint, 'Ctrl+Shift+R');
  assert.equal(itemState({ cmd: 'x.run' }, { isMac: true }).label, 'Run it');
  assert.equal(itemState({ cmd: 'x.run' }, { isMac: true }).hint, '⌘⇧R');
});

test('submenus are always open and menu bar has the expected top-level menus', () => {
  assert.equal(itemState({ label: 'Pref', sub: [] }).enabled, true);
  assert.deepEqual(MENUS.map((m) => m.label), ['File', 'Edit', 'Selection', 'View', 'Go', 'Run', 'Terminal', 'Help']);
});

test('a chord shows VS Code style in the menu', () => {
  _reset();
  registerCommand({ id: 'x.theme', title: 'Color Theme', keys: 'Ctrl+K Ctrl+T', run() {} });
  assert.equal(itemState({ cmd: 'x.theme' }, { isMac: false }).hint, 'Ctrl+K Ctrl+T');
  assert.equal(itemState({ cmd: 'x.theme' }, { isMac: true }).hint, '⌘K ⌘T');
});
