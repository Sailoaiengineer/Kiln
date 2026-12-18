// Preload for the server picker window only. Arguments are primitives; main.js validates them and the sender.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kilnPicker', {
  getSettings: () => ipcRenderer.invoke('kiln:picker:get'),
  useLocal: () => ipcRenderer.invoke('kiln:picker:use-local'),
  useServer: (url, name) => ipcRenderer.invoke('kiln:picker:use-server', String(url ?? ''), String(name ?? '')),
  removeServer: (url) => ipcRenderer.invoke('kiln:picker:remove-server', String(url ?? '')),
});
