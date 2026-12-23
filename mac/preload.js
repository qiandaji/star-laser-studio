'use strict';
const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('laserAPI', {
  app: { info: () => ipcRenderer.invoke('app:info') },
  serial: {
    list: () => ipcRenderer.invoke('serial:list'),
    open: (args) => ipcRenderer.invoke('serial:open', args),
    close: () => ipcRenderer.invoke('serial:close'),
    write: (payload) => ipcRenderer.invoke('serial:write', payload),
    onData: (cb) => subscribe('serial:data', cb),
    onClose: (cb) => subscribe('serial:close', cb),
    onError: (cb) => subscribe('serial:error', cb)
  },
  dialog: {
    openImage: () => ipcRenderer.invoke('dialog:open-image'),
    openGcode: () => ipcRenderer.invoke('dialog:open-gcode'),
    openSvg: () => ipcRenderer.invoke('dialog:open-svg'),
    saveGcode: (args) => ipcRenderer.invoke('dialog:save-gcode', args)
  },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    get: (args) => ipcRenderer.invoke('projects:get', args),
    save: (args) => ipcRenderer.invoke('projects:save', args),
    delete: (args) => ipcRenderer.invoke('projects:delete', args),
    setFavorite: (args) => ipcRenderer.invoke('projects:set-favorite', args),
    export: (args) => ipcRenderer.invoke('projects:export', args),
    import: () => ipcRenderer.invoke('projects:import')
  },
  fonts: {
    list: () => ipcRenderer.invoke('fonts:list'),
    shape: (args) => ipcRenderer.invoke('fonts:shape', args)
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (args) => ipcRenderer.invoke('settings:save', args)
  }
});
