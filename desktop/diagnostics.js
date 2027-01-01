// Logs why the app, a window or a child process goes away, so a run on Windows tells us why Kiln quit.
// Only listens and logs: nothing here changes what the app does. Takes the electron objects as arguments, so it runs in plain node.

// app: Electron's app. proc: process (its 'exit' event has the exit code).
export function watchApp(app, log, proc = process) {
  app.on('window-all-closed', () => log('diag: all windows closed'));
  app.on('before-quit', () => log('diag: before-quit'));
  app.on('will-quit', () => log('diag: will-quit'));
  app.on('quit', (_event, exitCode) => log('diag: quit, exit code', exitCode));
  // A renderer or helper (GPU, network, utility) that crashed or was killed. Neither quits the app by itself.
  app.on('render-process-gone', (_event, contents, details) =>
    log('diag: renderer gone:', details?.reason, 'exit code', details?.exitCode, 'url', originOf(safe(() => contents?.getURL())))
  );
  app.on('child-process-gone', (_event, details) =>
    log('diag: child process gone:', details?.type, details?.name ?? '', details?.reason, 'exit code', details?.exitCode)
  );
  proc.on?.('exit', (code) => log('diag: process exit, code', code));
}

// win: a BrowserWindow. name: 'app' or 'picker', for the log.
export function watchWindow(win, name, log) {
  const wc = win.webContents;
  // Closing by the page (window.close()), the user, the OS or the DevTools protocol (Browser.close) all land here.
  win.on('close', () => log(`diag: ${name} window closing`));
  win.on('closed', () => log(`diag: ${name} window closed`));
  win.on('unresponsive', () => log(`diag: ${name} window not responding`));
  win.on('responsive', () => log(`diag: ${name} window responding again`));
  // A reload or a new page in the window. Only the origin and path are logged: hashes and queries can carry tokens.
  wc.on('did-start-navigation', (details) => {
    if (details?.isMainFrame && !details.isSameDocument) log(`diag: ${name} page loading`, pathOf(details.url));
  });
  wc.on('destroyed', () => log(`diag: ${name} page destroyed`));
}

const safe = (fn) => { try { return fn(); } catch { return null; } };
function originOf(url) { try { return new URL(url).origin; } catch { return ''; } }
function pathOf(url) { try { const u = new URL(url); return u.origin === 'null' ? u.protocol : u.origin + u.pathname; } catch { return ''; } }
