// VS Code's default Windows keybindings for the commands Kiln registers, plus common VS Code defaults
// Kiln does not implement yet (the test lists those, it does not fail on them). Ctrl is Cmd on macOS.
// Rows: id = the Kiln command id (VS Code's when they match); vscodeId = VS Code's id when they differ;
// native = the key is handled by Monaco or the browser, so Kiln registers no command for it.
// Extensions are left out on purpose: they were removed from the plain edition.
export const VSCODE_KEYMAP = [
  // File
  { id: 'workbench.action.files.newFile', vscodeId: 'workbench.action.files.newUntitledFile', keys: 'Ctrl+N', label: 'File: New Untitled Text File' },
  { id: 'workbench.action.files.openFile', keys: 'Ctrl+O', label: 'File: Open File...' },
  { id: 'workbench.action.files.save', keys: 'Ctrl+S', label: 'File: Save' },
  { id: 'workbench.action.files.saveAs', keys: 'Ctrl+Shift+S', label: 'File: Save As...' },
  { id: 'workbench.action.reopenClosedEditor', keys: 'Ctrl+Shift+T', label: 'View: Reopen Closed Editor' },
  // Preferences
  { id: 'workbench.action.openSettings', keys: 'Ctrl+,', label: 'Preferences: Open Settings' },
  // Quick open, commands and navigation
  { id: 'workbench.action.quickOpen', keys: 'Ctrl+P', label: 'Go to File...' },
  { id: 'workbench.action.showCommands', keys: 'Ctrl+Shift+P', label: 'Show All Commands' },
  { id: 'workbench.action.showCommands.f1', vscodeId: 'workbench.action.showCommands', keys: 'F1', label: 'Show All Commands' },
  { id: 'workbench.action.gotoLine', keys: 'Ctrl+G', label: 'Go to Line/Column...' },
  { id: 'workbench.action.gotoSymbol', keys: 'Ctrl+Shift+O', label: 'Go to Symbol in Editor...' },
  { id: 'workbench.action.navigateBack', keys: 'Ctrl+Alt+-', label: 'Go Back' },
  { id: 'workbench.action.navigateForward', keys: 'Ctrl+Shift+-', label: 'Go Forward' },
  // Editor tabs
  { id: 'workbench.action.closeActiveEditor', keys: 'Ctrl+W', label: 'View: Close Editor' },
  { id: 'workbench.action.nextEditor', keys: 'Ctrl+PageDown', label: 'View: Open Next Editor' },
  { id: 'workbench.action.previousEditor', keys: 'Ctrl+PageUp', label: 'View: Open Previous Editor' },
  // Edit (native: Monaco handles these keys itself)
  { id: 'editor.action.undo', keys: 'Ctrl+Z', label: 'Undo', native: true },
  { id: 'editor.action.redo', keys: 'Ctrl+Y', label: 'Redo', native: true },
  { id: 'editor.action.clipboardCutAction', keys: 'Ctrl+X', label: 'Cut', native: true },
  { id: 'editor.action.clipboardCopyAction', keys: 'Ctrl+C', label: 'Copy', native: true },
  { id: 'editor.action.clipboardPasteAction', keys: 'Ctrl+V', label: 'Paste', native: true },
  { id: 'actions.find', keys: 'Ctrl+F', label: 'Find', native: true },
  { id: 'editor.action.startFindReplaceAction', keys: 'Ctrl+H', label: 'Replace', native: true },
  { id: 'editor.action.selectAll', keys: 'Ctrl+A', label: 'Select All', native: true },
  { id: 'editor.action.commentLine', keys: 'Ctrl+/', label: 'Toggle Line Comment', native: true },
  { id: 'editor.action.deleteLines', keys: 'Ctrl+Shift+K', label: 'Delete Line', native: true },
  { id: 'editor.action.moveLinesUpAction', keys: 'Alt+Up', label: 'Move Line Up', native: true },
  { id: 'editor.action.moveLinesDownAction', keys: 'Alt+Down', label: 'Move Line Down', native: true },
  { id: 'editor.action.addSelectionToNextFindMatch', keys: 'Ctrl+D', label: 'Add Selection To Next Find Match', native: true },
  { id: 'editor.action.revealDefinition', keys: 'F12', label: 'Go to Definition', native: true },
  { id: 'editor.action.goToReferences', keys: 'Shift+F12', label: 'Go to References', native: true },
  { id: 'editor.action.rename', keys: 'F2', label: 'Rename Symbol', native: true },
  { id: 'editor.action.triggerSuggest', keys: 'Ctrl+Space', label: 'Trigger Suggest', native: true },
  { id: 'editor.action.formatDocument', keys: 'Shift+Alt+F', label: 'Format Document', native: true },
  { id: 'workbench.action.replaceInFiles', keys: 'Ctrl+Shift+H', label: 'Replace in Files' },
  // View: side bar, panel and views
  { id: 'workbench.action.toggleSidebarVisibility', keys: 'Ctrl+B', label: 'View: Toggle Primary Side Bar Visibility' },
  { id: 'workbench.action.togglePanel', keys: 'Ctrl+J', label: 'View: Toggle Panel Visibility' },
  { id: 'workbench.view.explorer', keys: 'Ctrl+Shift+E', label: 'View: Show Explorer' },
  { id: 'workbench.view.search', keys: 'Ctrl+Shift+F', label: 'View: Show Search' },
  { id: 'workbench.view.scm', keys: 'Ctrl+Shift+G', label: 'View: Show Source Control' },
  { id: 'workbench.view.extensions', keys: 'Ctrl+Shift+X', label: 'View: Show Extensions' },
  { id: 'workbench.view.chat', keys: 'Ctrl+Alt+I', label: 'Chat: Open Chat' },
  { id: 'workbench.view.debug', keys: 'Ctrl+Shift+D', label: 'View: Show Run and Debug' },
  { id: 'workbench.action.output.toggleOutput', keys: 'Ctrl+Shift+U', label: 'View: Toggle Output' },
  { id: 'workbench.actions.view.problems', keys: 'Ctrl+Shift+M', label: 'View: Show Problems' },
  // Terminal
  { id: 'workbench.action.terminal.toggleTerminal', keys: 'Ctrl+`', label: 'Terminal: Toggle Terminal' },
  { id: 'workbench.action.terminal.new', keys: 'Ctrl+Shift+`', label: 'Terminal: Create New Terminal' },
  { id: 'workbench.action.toggleFullScreen', keys: 'F11', label: 'View: Toggle Full Screen' },
  // Run and Debug. Kiln's Run is VS Code's Run Without Debugging; F5 debugs a Python or JavaScript file, and runs others.
  { id: 'kiln.run', vscodeId: 'workbench.action.debug.run', keys: 'Ctrl+F5', label: 'Debug: Run Without Debugging' },
  { id: 'workbench.action.debug.start', keys: 'F5', label: 'Debug: Start Debugging' },
  { id: 'workbench.action.debug.continue', keys: 'F5', label: 'Debug: Continue' },
  { id: 'workbench.action.debug.pause', keys: 'F6', label: 'Debug: Pause' },
  { id: 'workbench.action.debug.stepOver', keys: 'F10', label: 'Debug: Step Over' },
  { id: 'workbench.action.debug.stepInto', keys: 'F11', label: 'Debug: Step Into' },
  { id: 'workbench.action.debug.stepOut', keys: 'Shift+F11', label: 'Debug: Step Out' },
  { id: 'workbench.action.debug.stop', keys: 'Shift+F5', label: 'Debug: Stop' },
  { id: 'workbench.action.debug.restart', keys: 'Ctrl+Shift+F5', label: 'Debug: Restart' },
  { id: 'editor.debug.action.toggleBreakpoint', keys: 'F9', label: 'Debug: Toggle Breakpoint' },
];

// Kiln keys that differ from VS Code on purpose or for now. The test reports these and accepts them.
export const KILN_KEY_GAPS = {
  'workbench.action.files.newFile': { keys: 'Ctrl+Alt+N', why: 'VS Code uses Ctrl+N for New Untitled Text File (File > New Text File)' },
};
