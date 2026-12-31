// Sandboxed preload (sandbox: true): only require('electron') works here.
// Expose a narrow API. Never expose ipcRenderer or a generic channel bridge.
const { contextBridge, ipcRenderer } = require('electron');

// Same shapes deeplink.js routeFor() produces: '#invite=<token>' and '#open=<projectId>'. Anything else is dropped.
const ROUTE_PATTERNS = [
  /^#invite=[A-Za-z0-9_-]{16,128}$/,
  /^#open=p_[A-Za-z0-9_-]{12}$/,
];
const isRoute = (route) => typeof route === 'string' && ROUTE_PATTERNS.some((re) => re.test(route));

contextBridge.exposeInMainWorld('kilnDesktop', {
  isDesktop: true,
  platform: process.platform,
  version: () => ipcRenderer.invoke('kiln:version'),
  // Google and GitHub sign-in when the app runs Kiln on this computer. signInStatus() is null otherwise.
  signInStatus: () => ipcRenderer.invoke('kiln:signin:status'),
  saveSignIn: (provider, clientId, clientSecret) => ipcRenderer.invoke('kiln:signin:save', String(provider), String(clientId), String(clientSecret)),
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
});
