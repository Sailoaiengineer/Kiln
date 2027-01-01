// Kiln desktop main process: single instance, windows, server choice, deep links, hardening.
import { app, BrowserWindow, Menu, dialog, ipcMain, nativeImage, safeStorage, screen, session, shell } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startLocalServer } from './server-host.js';
import { defaults, loadSettings, saveSettings, validateServerUrl, addServer, removeServer } from './settings.js';
import { appOriginOf, externalUrlAction, hardenSession, hardenWebContents, windowWebPreferences } from './security.js';
import { findDeepLinkArg, parseDeepLink, registerProtocol, routeFor } from './deeplink.js';
import { createSecrets } from './secrets.js';
import { openTarget, pathArgs, relativeFile } from './open-path.js';
import { restoreBounds, trackWindow } from './window-state.js';
import { buildMenuTemplate } from './menu.js';
import { fileLog, watchApp, watchWindow } from './diagnostics.js';
import * as logFs from 'node:fs';
import { createUpdater, repoFromAppUpdateYml, repoFromPackage } from './updater.js';

const BG = '#181818'; // matches the Kiln title bar / --bg-panel in src/style.css
const NOT_LOCAL = 'Files on this computer open in "This computer" mode. Choose This computer in the server picker to open them.';
const here = import.meta.dirname;
const isDev = !app.isPackaged;
const smoke = process.env.KILN_DESKTOP_SMOKE; // '1': print KILN_SMOKE_OK <url> after the app page loads; 'picker': same for the picker
// Also written to %APPDATA%\Kiln\logs\main.log (userData/logs), because an installed Windows app has no console to print to.
const logToFile = fileLog(() => join(app.getPath('userData'), 'logs'), { fs: logFs, join });
const log = (...args) => { console.log('[kiln]', ...args); logToFile(...args); };
// Every quit Kiln asks for says why first, so a log shows which path ended the app (see diagnostics.js for the rest).
const quit = (reason) => { log('quit:', reason); app.quit(); };
const pickerPage = join(here, 'picker', 'index.html');
const pickerUrl = pathToFileURL(pickerPage).href;
const appPreload = join(here, 'preload.cjs');
const pickerPreload = join(here, 'picker-preload.cjs');
// The Kiln flame, for window title bars, the taskbar and the About box (the .exe carries it too).
const iconPath = isDev ? resolve(here, 'build', 'icon.png') : join(process.resourcesPath, 'icon.png');
const distDir = isDev ? resolve(here, '..', 'dist') : join(process.resourcesPath, 'dist');
const serverDir = isDev ? undefined : join(process.resourcesPath, 'server');
// The GitHub repo whose releases carry updates: build.publish in package.json. Installed, that is resources/app-update.yml,
// because electron-builder drops "build" from the package.json it packs into app.asar.
const updateRepo = (() => {
  if (!isDev) {
    try {
      const fromYml = repoFromAppUpdateYml(readFileSync(join(process.resourcesPath, 'app-update.yml'), 'utf8'));
      if (fromYml) return fromYml;
    } catch { /* not there: fall back below */ }
  }
  try {
    return repoFromPackage(JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')));
  } catch {
    return repoFromPackage(null);
  }
})();
const engineDir = process.env.KILN_ENGINE_DIR ?? (isDev ? resolve(here, 'engine') : join(process.resourcesPath, 'engine'));

app.setName('Kiln');
if (!app.requestSingleInstanceLock()) {
  quit('another Kiln is already running');
} else {
  main();
}

// On Wayland a hidden window is never drawn, so ready-to-show may not come and the window would stay hidden for good.
// The page having loaded is the second sign. The dark background covers the moment before its first picture.
function showWhenReady(win) {
  const show = () => { if (!win.isDestroyed() && !win.isVisible()) win.show(); };
  win.once('ready-to-show', show);
  win.webContents.once('did-finish-load', show);
}

function main() {
  let settingsFile = null;
  let settings = defaults();
  let hasChoice = false; // a settings file exists only after the user picked a server or This computer
  let saving = Promise.resolve();
  let pickerWin = null;
  let appWin = null;
  let appOrigin = null; // origin allowed in the app window
  let appBase = null; // URL the app window was opened at
  let appLoaded = false;
  let localServer = null;
  let localStarting = null;
  let pendingRoute = null; // deep-link route waiting for an app window
  let pendingOpen = []; // { folder, file, line } from the command line, waiting for an app window
  let creating = null; // role of the window whose webContents is being created
  let quitting = false;
  watchApp(app, log);

  const persist = () => {
    saving = saving.then(() => saveSettings(settingsFile, settings)).catch((err) => log('could not save settings:', err.message));
    return saving;
  };
  const snapshot = () => ({ hasChoice, mode: settings.mode, servers: settings.servers, activeServer: settings.activeServer });
  const displays = () => {
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d) => ({ workArea: d.workArea, primary: d.id === primary }));
  };

  // Every webContents is hardened here. The app window is created with its origin set in `creating`;
  // the picker is a file:// page, which the app-origin policy cannot describe, so it gets its own guard.
  app.on('web-contents-created', (_event, contents) => {
    const role = creating;
    creating = null;
    if (role) hardenWebContents(contents, { appOrigin: role.origin, shell, log });
    else guardOther(contents);
  });

  app.on('second-instance', (_event, argv, workingDirectory) => {
    const link = findDeepLinkArg(argv);
    if (link) handleLink(link);
    openPaths(argv, workingDirectory);
    focusWindow();
  });
  app.on('open-url', (event, url) => {
    event.preventDefault();
    const link = parseDeepLink(url);
    if (link) handleLink(link);
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') quit('the last window closed');
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openFromSettings();
  });
  // Run once the local server has closed, just before Kiln exits (the updater starts its installer here, so the
  // installer never replaces files the server or the extension engine still holds).
  const afterQuit = [];
  // Waits for a server start in flight, closes the local server and the last settings write, then really quits.
  // will-quit, not before-quit: it comes only after every window has closed. A window can refuse to close (VS Code
  // asks before losing unsaved changes, see will-prevent-unload in openApp), which cancels the quit; closing the
  // server in before-quit left that window open on a dead server.
  app.on('will-quit', (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    (localStarting ?? Promise.resolve())
      .catch(() => null)
      .then(() => localServer?.close())
      .catch((err) => log('local server did not close cleanly:', err.message))
      .then(() => saving)
      .then(() => Promise.all(afterQuit.splice(0).map((fn) => Promise.resolve().then(fn).catch((err) => log('after-quit step failed:', err.message)))))
      .finally(() => {
        localServer = null;
        localStarting = null;
        quit('local server closed, quitting now');
      });
  });

  // Only the picker page may call the picker channels; only the app's top frame may call the app channels.
  const fromPicker = (e) => !!pickerWin && e.sender === pickerWin.webContents && e.senderFrame?.url === pickerUrl;
  const fromApp = (e) => !!appWin && e.sender === appWin.webContents && !e.senderFrame?.parent && appOriginOf(e.senderFrame?.url) === appOrigin;

  ipcMain.handle('kiln:version', (e) => {
    if (!fromApp(e)) throw new Error('Not allowed from this page.');
    return app.getVersion();
  });
  ipcMain.on('kiln:open-picker', (e) => {
    if (fromApp(e)) openPicker();
  });
  // Google and GitHub sign-in on This computer. Only the app window, and only while it shows the local server.
  const localFor = (e) => (fromApp(e) && localServer && appOrigin === new URL(localServer.url).origin ? localServer : null);
  // Local mode: the app window asks for a one-time secret to trade for its session (server/modules/auth). Only that window gets one.
  ipcMain.handle('kiln:local:secret', (e) => localFor(e)?.issueLocalSecret() ?? null);
  const PROVIDER_RE = /^(github|google)$/;
  ipcMain.handle('kiln:signin:status', (e) => localFor(e)?.oauthStatus() ?? null);
  // Open Folder on This computer: the system folder dialog. Null when this is not the local server; { path: null } when cancelled.
  ipcMain.handle('kiln:folder:choose', async (e) => {
    if (!localFor(e)) return null;
    const picked = await dialog.showOpenDialog(appWin, { properties: ['openDirectory'] });
    return { path: picked.canceled ? null : picked.filePaths[0] ?? null };
  });
  ipcMain.handle('kiln:signin:save', async (e, provider, clientId, clientSecret) => {
    const server = localFor(e);
    if (!server) return { ok: false, error: 'Sign-in setup works only for Kiln on this computer.' };
    try {
      await server.setOAuth(provider, clientId, clientSecret);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  // Opens the sign-in in the person's own browser, where they are usually already signed in to Google or GitHub.
  ipcMain.handle('kiln:signin:open', (e, provider, handoff) => {
    const server = localFor(e);
    if (!server || !PROVIDER_RE.test(provider) || !/^[A-Za-z0-9_-]{43}$/.test(handoff)) return false;
    return shell.openExternal(`${server.url}/api/auth/oauth/${provider}/start?handoff=${handoff}`).then(() => true, (err) => {
      log('openExternal failed', err.message);
      return false;
    });
  });
  let secrets = null;
  ipcMain.handle('kiln:secrets', (e, op, key, value) => {
    if (!localFor(e) || !['available', 'get', 'set', 'delete', 'keys'].includes(op)) return null;
    secrets ??= createSecrets(join(app.getPath('userData'), 'extensions', 'secrets.json'), safeStorage);
    return secrets[op](key, value);
  });
  ipcMain.handle('kiln:picker:get', (e) => {
    if (!fromPicker(e)) throw new Error('Not allowed from this page.');
    return snapshot();
  });
  ipcMain.handle('kiln:picker:use-local', async (e) => {
    if (!fromPicker(e)) throw new Error('Not allowed from this page.');
    try {
      const server = await ensureLocal();
      settings.mode = 'local';
      hasChoice = true;
      persist();
      openApp(new URL(server.url).origin, new URL('/', server.url).href);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `Kiln could not start on this computer: ${err.message}` };
    }
  });
  ipcMain.handle('kiln:picker:use-server', (e, url, name) => {
    if (!fromPicker(e)) throw new Error('Not allowed from this page.');
    let origin;
    try {
      origin = validateServerUrl(url);
      if (!settings.servers.some((s) => s.url === origin)) {
        addServer(settings, { name: String(name ?? '').trim() || new URL(origin).host, url: origin });
      }
    } catch (err) {
      return { ok: false, error: err.message };
    }
    settings.mode = 'remote';
    settings.activeServer = origin;
    hasChoice = true;
    persist();
    openApp(origin, new URL('/', origin).href);
    return { ok: true };
  });
  ipcMain.handle('kiln:picker:remove-server', (e, url) => {
    if (!fromPicker(e)) throw new Error('Not allowed from this page.');
    try {
      removeServer(settings, url);
    } catch (err) {
      return { ok: false, error: err.message };
    }
    persist();
    return { ok: true, settings: snapshot() };
  });

  // Picker and app windows must not navigate or open anything else. Used for the picker and any other webContents.
  function guardOther(contents) {
    contents.setWindowOpenHandler(({ url }) => {
      if (externalUrlAction(url) === 'open') {
        shell.openExternal(url).catch((err) => log('openExternal failed', err.message));
      }
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
  }

  function focusWindow() {
    const win = appWin ?? pickerWin;
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  }

  function ensureLocal() {
    const extHost = { engineDir, dataDir: join(app.getPath('userData'), 'extensions'), projectsDir: process.env.KILN_PROJECTS_DIR ?? join(app.getPath('home'), 'Kiln Projects') };
    localStarting ??= startLocalServer({ dataRoot: join(app.getPath('userData'), 'kiln'), distDir, serverDir, log, port: settings.localPort, folderLocal: true, extHost }).then(
      (server) => {
        localServer = server;
        if (settings.localPort !== server.port) {
          settings.localPort = server.port;
          if (hasChoice) persist();
        }
        return server;
      },
      (err) => {
        localStarting = null;
        throw err;
      },
    );
    return localStarting;
  }

  function openPicker() {
    if (pickerWin) {
      pickerWin.focus();
      return;
    }
    const win = new BrowserWindow({
      autoHideMenuBar: true, // Kiln draws its own menus; Alt shows the system one (Linux and Windows)
      width: 560,
      height: 680,
      minWidth: 420,
      minHeight: 480,
      title: 'Kiln',
      icon: iconPath,
      backgroundColor: BG,
      show: false,
      webPreferences: windowWebPreferences(pickerPreload),
    });
    pickerWin = win;
    watchWindow(win, 'picker', log);
    showWhenReady(win);
    win.on('closed', () => {
      if (pickerWin === win) pickerWin = null;
    });
    win.webContents.on('did-finish-load', () => {
      if (smoke !== 'picker') return;
      win.webContents
        .executeJavaScript(
          `new Promise((r) => setTimeout(() => r({ bridge: !!window.kilnPicker, scriptRan: document.getElementById('empty').hidden === false, localBadge: document.getElementById('local-badge').hidden === false }), 300))`,
        )
        .then((result) => {
          console.log('KILN_SMOKE_OK picker', JSON.stringify(result));
          quit('smoke test done');
        });
    });
    win.loadFile(pickerPage);
  }

  // Opens the app at url in a fresh window bound to origin. The old app window is closed after the new one exists.
  function openApp(origin, url) {
    const old = appWin;
    appOrigin = origin;
    appBase = url;
    appLoaded = false;
    hardenSession(session.defaultSession, { appOrigin: origin, engineOrigin: () => localServer?.engineOrigin?.() ?? null });

    // Until the user has chosen, the saved bounds are just defaults; use the built-in 1440x900.
    const saved = settings.window?.x == null ? { width: 1440, height: 900 } : settings.window;
    const { maximized, ...bounds } = restoreBounds(saved, displays());
    creating = { origin };
    const win = new BrowserWindow({
      autoHideMenuBar: true, // Kiln draws its own menus; Alt shows the system one (Linux and Windows)
      ...bounds,
      minWidth: 960,
      minHeight: 600,
      backgroundColor: BG,
      show: false,
      title: 'Kiln',
      icon: iconPath,
      webPreferences: windowWebPreferences(appPreload),
    });
    creating = null;
    appWin = win;
    watchWindow(win, 'app', log);
    if (maximized) win.maximize();
    showWhenReady(win);
    win.on('page-title-updated', (event) => event.preventDefault());
    // VS Code's web lifecycle vetoes unload (beforeunload) while changes are not saved. Electron then cancels the close or
    // quit without a word, so the X button and File > Quit seemed to do nothing. Ask, as a browser would.
    win.webContents.on('will-prevent-unload', (event) => {
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning',
        title: 'Kiln',
        message: 'Some changes are not saved.',
        detail: 'Close anyway and lose them, or stay and save them first?',
        buttons: ['Close anyway', 'Stay'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      log('diag: unsaved changes on close, the person chose', choice === 0 ? 'close anyway' : 'stay');
      if (choice === 0) event.preventDefault(); // preventDefault here means: ignore the page's veto and unload
    });
    win.on('closed', () => {
      if (appWin !== win) return;
      appWin = null;
      appOrigin = null;
      appLoaded = false;
    });
    trackWindow(win, (b) => {
      settings.window = b;
      if (hasChoice) persist();
    });
    win.webContents.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
      if (!isMainFrame) return;
      log('page failed to load:', code, description);
      if (smoke === '1') {
        console.log('KILN_SMOKE_FAIL', code, description);
        process.exitCode = 1;
        quit('smoke test failed');
      }
    });
    win.webContents.on('did-finish-load', () => {
      if (appWin !== win) return;
      appLoaded = true;
      sendOpens();
      if (smoke === '1') {
        console.log('KILN_SMOKE_OK', win.webContents.getURL());
        quit('smoke test done');
      }
    });

    const route = pendingRoute;
    pendingRoute = null;
    win.loadURL(route ? new URL(route, url).href : url);
    if (old && old !== win) { log('diag: closing the old app window for', origin); old.close(); }
    if (pickerWin) pickerWin.close();
  }

  function serverFailed(err) {
    log('local server failed:', err.message);
    return dialog
      .showMessageBox({
        type: 'error',
        title: 'Kiln',
        message: 'Kiln could not start on this computer.',
        detail: err.message,
        buttons: ['Choose a server', 'Quit'],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (response === 0) openPicker();
        else quit('the person chose Quit after the local server failed');
      });
  }

  async function openFromSettings() {
    if (!hasChoice) return openPicker();
    if (settings.mode === 'remote') {
      if (!settings.activeServer) return openPicker();
      return openApp(settings.activeServer, new URL('/', settings.activeServer).href);
    }
    let server;
    try {
      server = await ensureLocal();
    } catch (err) {
      return serverFailed(err);
    }
    openApp(new URL(server.url).origin, new URL('/', server.url).href);
  }

  // `kiln <folder|file[:line]>`: files on this computer open in This computer mode only. A bad path gets a plain message.
  function openPaths(argv, cwd) {
    for (const arg of pathArgs(argv, { isDev })) {
      const target = openTarget(arg, { cwd });
      if (!target.ok) showMessage(target.message);
      else if (hasChoice && settings.mode !== 'local') showMessage(NOT_LOCAL);
      else pendingOpen.push({ folder: target.folder, file: target.file, line: target.line });
    }
    sendOpens();
  }
  // Sends the waiting targets to the app window once it has loaded. The window receives them over kiln:open-path.
  function sendOpens() {
    if (!pendingOpen.length || !appWin || appWin.isDestroyed() || !appLoaded) return;
    const targets = pendingOpen;
    pendingOpen = [];
    if (settings.mode !== 'local') return showMessage(NOT_LOCAL);
    for (const t of targets) appWin.webContents.send('kiln:open-path', { folder: t.folder, file: relativeFile(t), line: t.line });
    focusWindow();
  }
  function showMessage(message) {
    log(message);
    dialog.showMessageBox({ type: 'info', title: 'Kiln', message, buttons: ['OK'] });
  }

  // A deep link opens the app window at the route, or waits for it if no app window exists yet.
  function handleLink(link) {
    if (link.kind === 'extension') { // only a sign-in started from an open window can come back
      if (appWin && !appWin.isDestroyed() && appLoaded && localServer) { appWin.webContents.send('kiln:extension-link', link.url); focusWindow(); }
      else log('extension sign-in link dropped: no open window on this computer');
      return;
    }
    const route = routeFor(link);
    if (!route) return;
    if (appWin && !appWin.isDestroyed() && appLoaded) {
      appWin.webContents.send('kiln:deeplink', route);
      focusWindow();
    } else if (appWin && !appWin.isDestroyed()) {
      appWin.loadURL(new URL(route, appBase).href);
    } else {
      pendingRoute = route;
    }
  }

  if (process.platform === 'win32') app.setAppUserModelId('dev.kiln.app');
  app.whenReady().then(async () => {
    registerProtocol(app, { execPath: process.execPath, argv: process.argv, isDefaultApp: isDev });
    // Deny everything until an app origin is known; openApp() replaces these with hardenSession().
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);

    settingsFile = join(app.getPath('userData'), 'settings.json');
    if (existsSync(settingsFile)) {
      try {
        settings = await loadSettings(settingsFile);
        hasChoice = existsSync(settingsFile); // an unreadable file is renamed to .bak, which means no choice now
      } catch (err) {
        log('could not read settings, starting fresh:', err.message);
      }
    }
    // A first start works on this computer at once, so a file given to Kiln opens. A team server is chosen later in the picker.
    if (!hasChoice) {
      settings.mode = 'local';
      hasChoice = true;
    }
    const updater = createUpdater({
      app, dialog, shell, log, quit,
      afterQuit: (fn) => afterQuit.push(fn),
      getWindow: () => appWin ?? pickerWin,
      getSettings: () => settings,
      // Only saved once the person has chosen a server, like the window bounds; until then it lives in memory.
      persist: () => { if (hasChoice) persist(); },
      platform: process.platform,
      isPackaged: app.isPackaged,
      repo: updateRepo,
    });
    const setMenu = () => Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        buildMenuTemplate({
          platform: process.platform,
          isDev,
          updates: settings.updates,
          actions: {
            switchServer: openPicker,
            checkForUpdates: () => updater.check(),
            setAutoUpdate: (on) => { updater.setAutoCheck(on); setMenu(); },
            about: () =>
              dialog.showMessageBox({
                type: 'info',
                icon: nativeImage.createFromPath(iconPath),
                title: 'About Kiln',
                message: `Kiln ${app.getVersion()}`,
                detail: `Electron ${process.versions.electron}`,
                buttons: ['OK', 'Check for Updates…'],
                defaultId: 0,
                cancelId: 0,
              }).then(({ response }) => { if (response === 1) updater.check(); }),
          },
        }),
      ),
    );
    setMenu();

    const link = findDeepLinkArg(process.argv);
    if (link) handleLink(link);
    openPaths(process.argv, process.cwd());
    await openFromSettings();
    if (!smoke && !process.env.KILN_NO_UPDATE_CHECK) updater.scheduleStartupCheck();
  });
}
