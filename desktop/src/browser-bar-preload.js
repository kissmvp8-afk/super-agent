'use strict';
// The 浏览器小窗's bar (renderer/browser-bar.html): what it may ask the app for. The website below it gets no preload at all.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browserBar', Object.freeze({
  go: text => ipcRenderer.invoke('browserbar:go', String(text || '')),
  back: () => ipcRenderer.invoke('browserbar:back'),
  forward: () => ipcRenderer.invoke('browserbar:forward'),
  task: text => ipcRenderer.invoke('browserbar:task', String(text || '')),
  stop: () => ipcRenderer.invoke('browserbar:stop'),
  hold: on => ipcRenderer.invoke('browserbar:hold', Boolean(on)),
  reply: text => ipcRenderer.invoke('browserbar:reply', String(text || '')),
  openFolder: () => ipcRenderer.invoke('browserbar:folder'),
  saveSnapshot: () => ipcRenderer.invoke('browserbar:snapshot'),
  openOutside: () => ipcRenderer.invoke('browserbar:open-outside'),
  chromeLogin: () => ipcRenderer.invoke('browserbar:chrome-login'),
  onState: fn => ipcRenderer.on('browser:state', (_event, state) => fn(state)),
}));
