// Kiln desktop main process: single instance, windows, server choice, deep links, hardening.
import { app, BrowserWindow, Menu, dialog, ipcMain, nativeImage, screen, session, shell } from 'electron';
import electronUpdater from 'electron-updater'; // CommonJS: only the default import works
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startLocalServer } from './server-host.js';
import { defaults, loadSettings, saveSettings, validateServerUrl, addServer, removeServer } from './settings.js';
import { appOriginOf, externalUrlAction, hardenSession, hardenWebContents, windowWebPreferences } from './security.js';
import { findDeepLinkArg, parseDeepLink, registerProtocol, routeFor } from './deeplink.js';
import { restoreBounds, trackWindow } from './window-state.js';
import { buildMenuTemplate } from './menu.js';
import { createUpdater } from './updater.js';

const BG = '#181818'; // matches the Kiln title bar / --bg-panel in src/style.css
const RELEASES_PAGE = 'https://github.com/Sailoaiengineer/Kiln/releases/latest'; // the publish target in package.json
const here = import.meta.dirname;
const isDev = !app.isPackaged;
const smoke = process.env.KILN_DESKTOP_SMOKE; // '1': print KILN_SMOKE_OK <url> after the app page loads; 'picker': same for the picker
const log = (...args) => console.log('[kiln]', ...args);
const pickerPage = join(here, 'picker', 'index.html');
const pickerUrl = pathToFileURL(pickerPage).href;
const appPreload = join(here, 'preload.cjs');
const pickerPreload = join(here, 'picker-preload.cjs');
// The Kiln flame, for window title bars, the taskbar and the About box (the .exe carries it too).
const iconPath = isDev ? resolve(here, 'build', 'icon.png') : join(process.resourcesPath, 'icon.png');
const distDir = isDev ? resolve(here, '..', 'dist') : join(process.resourcesPath, 'dist');
const serverDir = isDev ? undefined : join(process.resourcesPath, 'server');

app.setName('Kiln');
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  main();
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
  let creating = null; // role of the window whose webContents is being created
  let quitting = false;
  let closedDown = false; // the local server has saved and stopped
  let started = false; // the first window has been asked for
  let installOnQuit = false; // the user chose Restart to update: install once the local server has closed

  const updater = createUpdater({
    updater: electronUpdater.autoUpdater,
    packaged: app.isPackaged,
    platform: process.platform,
    appImage: process.env.APPIMAGE,
    log,
    notify: (state) => {
      if (appWin && !appWin.isDestroyed()) appWin.webContents.send('kiln:update:state', state);
    },
  });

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

  app.on('second-instance', (_event, argv) => {
    const link = findDeepLinkArg(argv);
    if (link) handleLink(link);
    focusWindow();
  });
  app.on('open-url', (event, url) => {
    event.preventDefault();
    const link = parseDeepLink(url);
    if (link) handleLink(link);
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openFromSettings();
  });
  // Waits for a server start in flight, closes the local server and the last settings write, then really quits.
  app.on('before-quit', (event) => {
    if (closedDown) return;
    event.preventDefault(); // also for a second quit while the first is still saving
    if (quitting) return;
    quitting = true;
    (localStarting ?? Promise.resolve())
      .catch(() => null)
      .then(() => localServer?.close())
      .catch((err) => log('local server did not close cleanly:', err.message))
      .then(() => saving)
      .finally(() => {
        localServer = null;
        localStarting = null;
        closedDown = true;
        // The installer kills Kiln if it is still running about a second after it starts, so it starts only now.
        if (installOnQuit) updater.install();
        app.quit();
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
  // The update banner in the page (window.kilnDesktop.update). The page is told about changes by kiln:update:state.
  ipcMain.handle('kiln:update:get', (e) => {
    if (!fromApp(e)) throw new Error('Not allowed from this page.');
    return updater.state;
  });
  ipcMain.handle('kiln:update:download', (e) => {
    if (!fromApp(e)) throw new Error('Not allowed from this page.');
    return updater.download();
  });
  ipcMain.handle('kiln:update:install', (e) => {
    if (!fromApp(e)) throw new Error('Not allowed from this page.');
    restartToUpdate();
  });
  // Google and GitHub sign-in on This computer. Only the app window, and only while it shows the local server.
  const localFor = (e) => (fromApp(e) && localServer && appOrigin === new URL(localServer.url).origin ? localServer : null);
  const PROVIDER_RE = /^(github|google)$/;
  ipcMain.handle('kiln:signin:status', (e) => localFor(e)?.oauthStatus() ?? null);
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
    localStarting ??= startLocalServer({ dataRoot: join(app.getPath('userData'), 'kiln'), distDir, serverDir, log, port: settings.localPort }).then(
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
    win.once('ready-to-show', () => win.show());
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
          app.quit();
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
    hardenSession(session.defaultSession, { appOrigin: origin });

    // Until the user has chosen, the saved bounds are just defaults; use the built-in 1440x900.
    const saved = settings.window?.x == null ? { width: 1440, height: 900 } : settings.window;
    const { maximized, ...bounds } = restoreBounds(saved, displays());
    creating = { origin };
    const win = new BrowserWindow({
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
    updater.start(); // once the app has a window: the first check comes about 10 s later
    if (maximized) win.maximize();
    win.once('ready-to-show', () => win.show());
    win.on('page-title-updated', (event) => event.preventDefault());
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
        app.quit();
      }
    });
    win.webContents.on('did-finish-load', () => {
      if (appWin !== win) return;
      appLoaded = true;
      if (smoke === '1') {
        console.log('KILN_SMOKE_OK', win.webContents.getURL());
        app.quit();
      }
    });

    const route = pendingRoute;
    pendingRoute = null;
    win.loadURL(route ? new URL(route, url).href : url);
    if (old && old !== win) old.close();
    if (pickerWin) pickerWin.close();
  }

  // Quitting first lets before-quit save and close the local server; the update installs right after that.
  function restartToUpdate() {
    if (updater.state.status !== 'ready') return;
    installOnQuit = true;
    app.quit();
  }

  // Help > Check for Updates…: native dialogs, so it also works when a team server's page has no update banner.
  async function checkForUpdatesFromMenu() {
    const info = (message, detail = '') => dialog.showMessageBox({ type: 'info', title: 'Kiln', message, detail, buttons: ['OK'] });
    const failed = (detail) => dialog.showMessageBox({ type: 'error', title: 'Kiln', message: 'The update failed.', detail, buttons: ['OK'] });
    if (!app.isPackaged) return info('Updates are checked only in installed builds.');
    if (!updater.enabled) {
      const { response } = await dialog.showMessageBox({
        type: 'info', title: 'Kiln', message: 'This copy of Kiln cannot update itself.',
        detail: 'Download the newest version from the download page.', buttons: ['Open download page', 'Cancel'], defaultId: 0, cancelId: 1,
      });
      if (response === 0) shell.openExternal(RELEASES_PAGE).catch((err) => log('openExternal failed', err.message));
      return;
    }
    let s = await updater.check({ manual: true });
    if (s.status === 'error') return failed(s.message);
    if (s.status === 'idle') return info(`Kiln ${app.getVersion()} is up to date.`);
    if (s.status === 'downloading') return info(`Kiln ${s.version} is downloading (${s.percent}%).`);
    if (s.status === 'available') {
      const { response } = await dialog.showMessageBox({
        type: 'info', title: 'Kiln', message: `Update available: Kiln ${s.version}`, detail: `You have Kiln ${app.getVersion()}.`,
        buttons: ['Download and update', 'Later'], defaultId: 0, cancelId: 1,
      });
      if (response !== 0) return;
      s = await updater.download();
      if (s.status === 'error') return failed(s.message);
    }
    if (s.status === 'ready') {
      const { response } = await dialog.showMessageBox({
        type: 'info', title: 'Kiln', message: `Kiln ${s.version} is ready to install.`,
        detail: 'Kiln saves your work, restarts and installs the update.', buttons: ['Restart to update', 'Later'], defaultId: 0, cancelId: 1,
      });
      if (response === 0) restartToUpdate();
    }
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
        else app.quit();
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

  // A deep link opens the app window at the route, or waits for it if no app window exists yet.
  function handleLink(link) {
    const route = routeFor(link);
    if (!route) return;
    if (appWin && !appWin.isDestroyed() && appLoaded) {
      appWin.webContents.send('kiln:deeplink', route);
      focusWindow();
    } else if (appWin && !appWin.isDestroyed()) {
      appWin.loadURL(new URL(route, appBase).href);
    } else {
      pendingRoute = route;
      // macOS keeps running with no window. While starting up, the window on its way takes the route.
      if (started && BrowserWindow.getAllWindows().length === 0) openFromSettings();
    }
  }

  if (process.platform === 'win32') app.setAppUserModelId('dev.kiln.app');
  app.whenReady().then(async () => {
    registerProtocol(app, { execPath: process.execPath, argv: process.argv, isDefaultApp: isDev });
    // Deny everything until an app origin is known; openApp() replaces these with hardenSession().
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        buildMenuTemplate({
          platform: process.platform,
          isDev,
          actions: {
            switchServer: openPicker,
            checkForUpdates: checkForUpdatesFromMenu,
            about: () =>
              dialog.showMessageBox({
                type: 'info',
                icon: nativeImage.createFromPath(iconPath),
                title: 'About Kiln',
                message: `Kiln ${app.getVersion()}`,
                detail: `Electron ${process.versions.electron}`,
                buttons: ['OK'],
              }),
          },
        }),
      ),
    );

    settingsFile = join(app.getPath('userData'), 'settings.json');
    if (existsSync(settingsFile)) {
      try {
        settings = await loadSettings(settingsFile);
        hasChoice = existsSync(settingsFile); // an unreadable file is renamed to .bak, which means no choice now
      } catch (err) {
        log('could not read settings, starting fresh:', err.message);
      }
    }
    // Smoke runs go straight to local mode on a fresh profile instead of stopping at the picker.
    if (smoke === '1' && !hasChoice) {
      settings.mode = 'local';
      hasChoice = true;
    }
    const link = findDeepLinkArg(process.argv);
    if (link) handleLink(link);
    started = true;
    await openFromSettings();
  });
}
