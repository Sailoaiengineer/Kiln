// Pure menu template for the Electron app menu. main.js passes it to Menu.buildFromTemplate.
// actions: { switchServer(), about() }
export function buildMenuTemplate({ platform, isDev, actions }) {
  const mac = platform === 'darwin';
  const file = {
    label: 'File',
    submenu: [
      { label: 'Switch server…', accelerator: 'CmdOrCtrl+Alt+S', click: actions.switchServer },
      ...(mac ? [] : [{ type: 'separator' }, { role: 'quit' }]),
    ],
  };
  const edit = {
    label: 'Edit',
    submenu: [
      { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
    ],
  };
  const view = {
    label: 'View',
    submenu: [
      { role: 'reload' },
      ...(isDev ? [{ role: 'toggleDevTools' }] : []),
      { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      { type: 'separator' },
      // F11 is also Step Into while debugging (as in VS Code), so the page handles the key: it toggles full screen
      // there when no program is paused. The menu still shows F11.
      { role: 'togglefullscreen', registerAccelerator: mac },
    ],
  };
  const windowMenu = { label: 'Window', role: 'window' };
  const help = { label: 'Help', submenu: [{ label: 'About Kiln', click: actions.about }] };
  const appMenu = {
    label: 'Kiln',
    submenu: [
      { label: 'About Kiln', click: actions.about },
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  };
  return mac ? [appMenu, file, edit, view, windowMenu, help] : [file, edit, view, windowMenu, help];
}
