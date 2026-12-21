// VS Code's Edit and Selection menus. Each item runs a Monaco action on the editor, so keys, undo and multi-cursor
// behave exactly as they do from the keyboard. Find in Files and Replace in Files are workbench commands: they open
// the Search view, which is why they don't need an editor.
import { getCommand, registerCommands, runCommand } from './commands.js';

// Pure: the command list. `getEditor()` returns the Monaco editor or null; `focused()` says the user last worked in it.
export function editCommands({ getEditor, focused }) {
  const ready = () => focused() && !!getEditor()?.getModel();
  // Runs a Monaco action (or core handler such as 'undo') on the editor, focusing it first so it gets the keystroke-equivalent.
  const mon = (id, title, category, handler = id) => ({
    id, title, category, when: ready,
    run: () => { const ed = getEditor(); if (!ed?.getModel()) return; ed.focus(); ed.trigger('menu', handler, null); },
  });
  const searchReady = () => { const c = getCommand('workbench.view.search'); return !!c && (!c.when || c.when()); };
  return [
    mon('editor.action.undo', 'Undo', 'Edit', 'undo'),
    mon('editor.action.redo', 'Redo', 'Edit', 'redo'),
    mon('editor.action.clipboardCutAction', 'Cut', 'Edit'),
    mon('editor.action.clipboardCopyAction', 'Copy', 'Edit'),
    mon('editor.action.clipboardPasteAction', 'Paste', 'Edit'),
    mon('actions.find', 'Find', 'Edit'),
    mon('editor.action.startFindReplaceAction', 'Replace', 'Edit'),
    { id: 'workbench.action.findInFiles', title: 'Find in Files', category: 'Edit', when: searchReady, run: () => runCommand('workbench.view.search') },
    { id: 'workbench.action.replaceInFiles', title: 'Replace in Files', category: 'Edit', keys: 'Ctrl+Shift+H', when: searchReady, run: () => openReplaceInFiles() },
    mon('editor.action.commentLine', 'Toggle Line Comment', 'Edit'),
    mon('editor.action.blockComment', 'Toggle Block Comment', 'Edit'),

    mon('editor.action.selectAll', 'Select All', 'Selection'),
    mon('editor.action.smartSelect.expand', 'Expand Selection', 'Selection'),
    mon('editor.action.smartSelect.shrink', 'Shrink Selection', 'Selection'),
    mon('editor.action.copyLinesUpAction', 'Copy Line Up', 'Selection'),
    mon('editor.action.copyLinesDownAction', 'Copy Line Down', 'Selection'),
    mon('editor.action.moveLinesUpAction', 'Move Line Up', 'Selection'),
    mon('editor.action.moveLinesDownAction', 'Move Line Down', 'Selection'),
    mon('editor.action.duplicateSelection', 'Duplicate Selection', 'Selection'),
    mon('editor.action.insertCursorAbove', 'Add Cursor Above', 'Selection'),
    mon('editor.action.insertCursorBelow', 'Add Cursor Below', 'Selection'),
    mon('editor.action.insertCursorAtEndOfEachLineSelected', 'Add Cursors to Line Ends', 'Selection'),
    mon('editor.action.addSelectionToNextFindMatch', 'Add Next Occurrence', 'Selection'),
    mon('editor.action.addSelectionToPreviousFindMatch', 'Add Previous Occurrence', 'Selection'),
    mon('editor.action.selectHighlights', 'Select All Occurrences', 'Selection'),
    {
      id: 'editor.action.toggleColumnSelection', title: 'Column Selection Mode', category: 'Selection', when: ready,
      run: () => { const ed = getEditor(); if (!ed?.getModel()) return; ed.updateOptions({ columnSelection: !ed.getRawOptions().columnSelection }); },
    },
  ];
}

// Opens the Search view with its Replace row expanded and focused. The view renders on the route change, so wait for it.
function openReplaceInFiles(tries = 0) {
  if (!runCommand('workbench.view.search')) return;
  const search = document.querySelector('#sq');
  if (!search?.offsetParent) { if (tries < 40) setTimeout(() => openReplaceInFiles(tries + 1), 25); return; }
  if (document.querySelector('#srep-row')?.hidden) document.querySelector('[data-sv="rep-toggle"]')?.click();
  document.querySelector('#srep')?.focus();
}

// Registers the commands once from main.js. getEditor returns the mounted Monaco editor (or null before it loads).
// "Focused" is sticky: once the user has worked in the editor, its items stay enabled while they use a menu or the palette.
export function registerEditCommands(getEditor) {
  let focused = false;
  document.addEventListener('focusin', (e) => { if (e.target?.closest?.('#monaco')) focused = true; }, true);
  return registerCommands(editCommands({ getEditor, focused: () => focused }));
}
