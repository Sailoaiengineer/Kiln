import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerCommand, _reset } from './commands.js';
import { editCommands } from './edit-commands.js';
import { MENUS } from './menubar.js';

function fakeEditor() {
  const calls = [];
  const ed = {
    calls,
    model: { id: 'm' },
    raw: {},
    getModel() { return this.model; },
    focus() { calls.push(['focus']); },
    trigger(source, handler) { calls.push(['trigger', handler]); },
    updateOptions(o) { calls.push(['updateOptions', o]); Object.assign(this.raw, o); },
    getRawOptions() { return this.raw; },
  };
  return ed;
}

test('every Edit and Selection menu row has a command', () => {
  const ids = new Set(editCommands({ getEditor: () => null, focused: () => false }).map((c) => c.id));
  for (const m of MENUS.filter((x) => x.label === 'Edit' || x.label === 'Selection')) {
    for (const it of m.items) if (it.cmd) assert.ok(ids.has(it.cmd), it.cmd);
  }
});

test('Monaco items are disabled until the editor is focused and has a file open', () => {
  _reset();
  let focused = false;
  const ed = fakeEditor();
  let editor = ed;
  const cmds = editCommands({ getEditor: () => editor, focused: () => focused });
  const find = cmds.find((c) => c.id === 'actions.find');
  assert.equal(find.when(), false);
  focused = true;
  assert.equal(find.when(), true);
  editor = { getModel: () => null };
  assert.equal(find.when(), false);
});

test('a Monaco item focuses the editor and triggers its handler', () => {
  const ed = fakeEditor();
  const cmds = editCommands({ getEditor: () => ed, focused: () => true });
  cmds.find((c) => c.id === 'editor.action.undo').run();
  cmds.find((c) => c.id === 'editor.action.clipboardCopyAction').run();
  assert.deepEqual(ed.calls, [['focus'], ['trigger', 'undo'], ['focus'], ['trigger', 'editor.action.clipboardCopyAction']]);
});

test('Column Selection Mode toggles the editor option', () => {
  const ed = fakeEditor();
  const col = editCommands({ getEditor: () => ed, focused: () => true }).find((c) => c.id === 'editor.action.toggleColumnSelection');
  col.run();
  assert.deepEqual(ed.raw, { columnSelection: true });
  col.run();
  assert.deepEqual(ed.raw, { columnSelection: false });
});

test('Find in Files needs the Search view and no editor focus', () => {
  _reset();
  const cmds = editCommands({ getEditor: () => null, focused: () => false });
  const fif = cmds.find((c) => c.id === 'workbench.action.findInFiles');
  assert.equal(fif.when(), false);
  registerCommand({ id: 'workbench.view.search', title: 'Show Search', run() {}, when: () => true });
  assert.equal(fif.when(), true);
});
