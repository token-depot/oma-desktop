'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omaCredentials', Object.freeze({
  action: query => ipcRenderer.invoke('oma-credentials:action', query),
}));
