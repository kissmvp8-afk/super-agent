'use strict';
// The only things the page can ask the app to do. Each is checked again in main.js. No call ever returns an API key.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('superAgent', Object.freeze({
  state: () => ipcRenderer.invoke('app:state'),
  chooseProject: () => ipcRenderer.invoke('project:choose'),
  chooseProviders: ids => ipcRenderer.invoke('providers:choose', Array.isArray(ids) ? ids.map(String) : []),
  detectProviders: () => ipcRenderer.invoke('providers:detect'),
  setConnected: (id, yes) => ipcRenderer.invoke('provider:connected', String(id), yes === true),
  saveKey: (id, key) => ipcRenderer.invoke('key:save', String(id), String(key)),
  removeKey: id => ipcRenderer.invoke('key:remove', String(id)),
  setRole: (role, provider) => ipcRenderer.invoke('role:set', String(role), provider === null ? null : String(provider)),
  openTerminal: (id, kind, cols, rows) => ipcRenderer.invoke('terminal:open', String(id), String(kind), cols | 0, rows | 0),
  input: (terminal, data) => ipcRenderer.invoke('terminal:input', terminal | 0, String(data)),
  resize: (terminal, cols, rows) => ipcRenderer.invoke('terminal:resize', terminal | 0, cols | 0, rows | 0),
  closeTerminal: terminal => ipcRenderer.invoke('terminal:close', terminal | 0),
  listRequests: () => ipcRenderer.invoke('requests:list'),
  submitRequest: text => ipcRenderer.invoke('requests:submit', String(text)),
  status: () => ipcRenderer.invoke('status:get'),
  outlineState: request => ipcRenderer.invoke('outline:state', String(request)),
  runPlanner: (request, kind, note) => ipcRenderer.invoke('outline:run', String(request), String(kind), String(note || '')),
  cancelPlanner: request => ipcRenderer.invoke('outline:cancel', String(request)),
  editOutline: (request, outline) => ipcRenderer.invoke('outline:edit', String(request), outline),
  approveOutline: request => ipcRenderer.invoke('outline:approve', String(request)),
  onPlannerProgress: callback => ipcRenderer.on('outline:progress', (_event, message) => callback(message)),
  onTerminalData: callback => ipcRenderer.on('terminal:data', (_event, message) => callback(message)),
  onTerminalExit: callback => ipcRenderer.on('terminal:exit', (_event, message) => callback(message)),
}));
