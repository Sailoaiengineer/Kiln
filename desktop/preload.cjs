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
  openServerPicker: () => {
    ipcRenderer.send('kiln:open-picker');
  },
  onDeepLink(fn) {
    if (typeof fn !== 'function') throw new TypeError('onDeepLink expects a function');
    const listener = (_event, route) => {
      if (isRoute(route)) fn(route);
    };
    ipcRenderer.on('kiln:deeplink', listener);
    return () => ipcRenderer.removeListener('kiln:deeplink', listener);
  },
});
