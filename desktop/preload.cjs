// Sandboxed preload (sandbox: true): only require('electron') works here.
// Expose a narrow API. Never expose ipcRenderer or a generic channel bridge.
const { contextBridge, ipcRenderer } = require('electron');

// Same shapes deeplink.js routeFor() produces: '#invite=<token>' and '#open=<projectId>'. Anything else is dropped.
const ROUTE_PATTERNS = [
  /^#invite=[A-Za-z0-9_-]{16,128}$/,
  /^#open=p_[A-Za-z0-9_-]{12}$/,
];
const isRoute = (route) => typeof route === 'string' && ROUTE_PATTERNS.some((re) => re.test(route));

const UPDATE_STATUSES = new Set(['idle', 'available', 'downloading', 'ready', 'error']);
const isUpdateState = (s) => !!s && UPDATE_STATUSES.has(s.status)
  && (s.version === null || typeof s.version === 'string')
  && (s.percent === null || typeof s.percent === 'number')
  && (s.message === null || typeof s.message === 'string');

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
  onDeepLink(fn) {
    if (typeof fn !== 'function') throw new TypeError('onDeepLink expects a function');
    const listener = (_event, route) => {
      if (isRoute(route)) fn(route);
    };
    ipcRenderer.on('kiln:deeplink', listener);
    return () => ipcRenderer.removeListener('kiln:deeplink', listener);
  },
  // Auto-update. onState(fn) calls fn with the current state, then on every change; state is
  // { status: 'idle' | 'available' | 'downloading' | 'ready' | 'error', version, percent, message }.
  update: {
    onState(fn) {
      if (typeof fn !== 'function') throw new TypeError('onState expects a function');
      let live = true;
      const deliver = (state) => {
        if (live && isUpdateState(state)) fn(state);
      };
      const listener = (_event, state) => deliver(state);
      ipcRenderer.on('kiln:update:state', listener);
      ipcRenderer.invoke('kiln:update:get').then(deliver, () => {});
      return () => {
        live = false;
        ipcRenderer.removeListener('kiln:update:state', listener);
      };
    },
    download: () => ipcRenderer.invoke('kiln:update:download').then(() => undefined),
    install: () => ipcRenderer.invoke('kiln:update:install').then(() => undefined),
  },
});
