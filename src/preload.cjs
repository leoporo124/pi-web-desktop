'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const actions = new Set(['state', 'page', 'install', 'start', 'stop', 'restart', 'check-runtime-update', 'runtime-versions', 'get-settings', 'save-settings', 'backup', 'restore', 'remove-backup', 'export-backup', 'open-data', 'open-upstream', 'open-browser', 'export-log', 'clear-log', 'check-desktop-update', 'download-desktop-update', 'install-desktop-update']);
contextBridge.exposeInMainWorld('piDesktop', Object.freeze({
  invoke: (action, value) => {
    if (!actions.has(action)) return Promise.reject(new Error('不支持的操作'));
    return ipcRenderer.invoke('desktop:action', action, value);
  },
  subscribe: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('desktop:state', listener);
    return () => ipcRenderer.removeListener('desktop:state', listener);
  },
  onLog: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, line) => callback(line);
    ipcRenderer.on('desktop:log', listener);
    return () => ipcRenderer.removeListener('desktop:log', listener);
  },
}));
