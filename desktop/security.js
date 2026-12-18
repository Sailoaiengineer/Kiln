// Pure Electron security policy. Takes the electron objects as arguments and never imports electron,
// so the decisions run and get tested in plain node.

const MAX_EXTERNAL_URL = 2048;
const EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);
// Only these permissions are granted, and only to the app's own origin.
const APP_PERMISSIONS = new Set(['clipboard-sanitized-write', 'notifications', 'fullscreen']);

function parseUrl(value) {
  if (typeof value !== 'string') return null;
  try { return new URL(value); } catch { return null; }
}

function hasCredentials(url) {
  return url.username !== '' || url.password !== '';
}

// Origin of a URL string (scheme + host + port), or null when malformed or opaque (file:, data:, about:).
export function appOriginOf(url) {
  const parsed = parseUrl(url);
  if (!parsed || parsed.origin === 'null') return null;
  return parsed.origin;
}

export function isAllowedNavigation(appOrigin, target) {
  const app = appOriginOf(appOrigin);
  const url = parseUrl(target);
  if (!app || !url || hasCredentials(url)) return false;
  return url.origin === app;
}

export function externalUrlAction(url) {
  if (typeof url !== 'string' || url.length > MAX_EXTERNAL_URL) return 'deny';
  const parsed = parseUrl(url);
  if (!parsed || !EXTERNAL_PROTOCOLS.has(parsed.protocol) || hasCredentials(parsed)) return 'deny';
  return 'open';
}

export function permissionDecision(permission, { requestingOrigin, appOrigin } = {}) {
  if (!APP_PERMISSIONS.has(permission)) return false;
  const app = appOriginOf(appOrigin);
  return app !== null && appOriginOf(requestingOrigin) === app;
}

function requireAppOrigin(appOrigin, who) {
  const app = appOriginOf(appOrigin);
  if (!app) throw new TypeError(`${who}: appOrigin must be an http(s) origin, got ${JSON.stringify(appOrigin)}`);
  return app;
}

export function windowWebPreferences(preloadPath) {
  return {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    webviewTag: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: true,
    preload: preloadPath,
  };
}

export function hardenWebContents(contents, { appOrigin, shell, log = () => {} }) {
  const app = requireAppOrigin(appOrigin, 'hardenWebContents');

  // Fire and forget; a failed open is logged without the URL, since URLs can carry invite tokens.
  const openExternally = (url) => {
    try {
      Promise.resolve(shell.openExternal(url)).catch((err) => log('openExternal failed', err?.message));
    } catch (err) {
      log('openExternal failed', err?.message);
    }
  };

  contents.setWindowOpenHandler((details) => {
    const url = details?.url;
    if (!isAllowedNavigation(app, url) && externalUrlAction(url) === 'open') openExternally(url);
    return { action: 'deny' };
  });

  const guardNavigation = (event, url) => {
    if (isAllowedNavigation(app, url)) return;
    event.preventDefault();
    if (externalUrlAction(url) === 'open') openExternally(url);
  };
  contents.on('will-navigate', guardNavigation);
  contents.on('will-redirect', guardNavigation);

  // Subframes: block off-origin navigation but do not hand frame navigations to the browser.
  // Main-frame navigation is left to will-navigate above.
  contents.on('will-frame-navigate', (details) => {
    if (details?.isMainFrame) return;
    if (!isAllowedNavigation(app, details?.url)) details?.preventDefault?.();
  });

  contents.on('will-attach-webview', (event) => event.preventDefault());
}

export function hardenSession(session, { appOrigin }) {
  const app = requireAppOrigin(appOrigin, 'hardenSession');

  session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    callback(permissionDecision(permission, { requestingOrigin: details?.requestingUrl, appOrigin: app }));
  });

  session.setPermissionCheckHandler((_webContents, permission, requestingOrigin) =>
    permissionDecision(permission, { requestingOrigin, appOrigin: app }));

  // Device permissions (hid, serial, usb) are never in APP_PERMISSIONS, so deny them all.
  session.setDevicePermissionHandler?.(() => false);
}
