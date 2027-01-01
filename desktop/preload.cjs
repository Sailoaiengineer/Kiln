// Sandboxed preload (sandbox: true): only require('electron') works here.
// Expose a narrow API. Never expose ipcRenderer or a generic channel bridge.
const { contextBridge, ipcRenderer } = require('electron');

// Same shapes deeplink.js routeFor() produces: '#invite=<token>' and '#open=<projectId>'. Anything else is dropped.
const ROUTE_PATTERNS = [
  /^#invite=[A-Za-z0-9_-]{16,128}$/,
  /^#open=p_[A-Za-z0-9_-]{12}$/,
];
const isRoute = (route) => typeof route === 'string' && ROUTE_PATTERNS.some((re) => re.test(route));
// What main.js sends for `kiln <folder|file[:line]>`: the folder (absolute), the file relative to it with forward slashes (or null), and a line number or null.
const isOpenRequest = (req) => !!req && typeof req.folder === 'string' && req.folder.length > 0 && (req.file === null || typeof req.file === 'string') && (req.line === null || (Number.isInteger(req.line) && req.line > 0));

contextBridge.exposeInMainWorld('kilnDesktop', {
  isDesktop: true,
  platform: process.platform,
  version: () => ipcRenderer.invoke('kiln:version'),
  // Google and GitHub sign-in when the app runs Kiln on this computer. signInStatus() is null otherwise.
  signInStatus: () => ipcRenderer.invoke('kiln:signin:status'),
  // Local mode only: a fresh one-time secret for this window to trade for its session. null otherwise.
  localSecret: () => ipcRenderer.invoke('kiln:local:secret'),
  saveSignIn: (provider, clientId, clientSecret) => ipcRenderer.invoke('kiln:signin:save', String(provider), String(clientId), String(clientSecret)),
  // { path } for the folder the person picked (path null when cancelled); null when this is not Kiln on This computer.
  chooseFolder: () => ipcRenderer.invoke('kiln:folder:choose'),
  openSignIn: (provider, handoff) => ipcRenderer.invoke('kiln:signin:open', String(provider), String(handoff)),
  openServerPicker: () => {
    ipcRenderer.send('kiln:open-picker');
  },
  // Logins and keys that extensions store, encrypted by the main process (desktop/secrets.js). null: no keychain, or not on this computer.
  secrets: (op, key, value) => ipcRenderer.invoke('kiln:secrets', String(op), key === undefined ? undefined : String(key), value === undefined ? undefined : String(value)),
  // A sign-in page sent the person back to an extension: kiln://publisher.name/...
  onExtensionLink(fn) { ipcRenderer.on('kiln:extension-link', (_event, url) => { if (typeof url === 'string') fn(url); }); },
  onDeepLink(fn) {
    if (typeof fn !== 'function') throw new TypeError('onDeepLink expects a function');
    const listener = (_event, route) => {
      if (isRoute(route)) fn(route);
    };
    ipcRenderer.on('kiln:deeplink', listener);
    return () => ipcRenderer.removeListener('kiln:deeplink', listener);
  },
  // Files and folders named on the command line: { folder, file, line }. file is relative to folder, or null for a folder.
  onOpenPath(fn) {
    if (typeof fn !== 'function') throw new TypeError('onOpenPath expects a function');
    const listener = (_event, req) => {
      if (isOpenRequest(req)) fn(req);
    };
    ipcRenderer.on('kiln:open-path', listener);
    return () => ipcRenderer.removeListener('kiln:open-path', listener);
  },
});
