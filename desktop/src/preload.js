'use strict';
// The only things the page can ask the app to do. Each is checked again in main.js.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('superAgent', Object.freeze({
  state: () => ipcRenderer.invoke('app:state'),
  chooseProject: () => ipcRenderer.invoke('project:choose'),
  detectAssistants: () => ipcRenderer.invoke('assistants:detect'),
  setConnected: (id, yes) => ipcRenderer.invoke('assistant:connected', String(id), yes === true),
  openTerminal: (id, kind, cols, rows) => ipcRenderer.invoke('terminal:open', String(id), String(kind), cols | 0, rows | 0),
  input: (terminal, data) => ipcRenderer.invoke('terminal:input', terminal | 0, String(data)),
  resize: (terminal, cols, rows) => ipcRenderer.invoke('terminal:resize', terminal | 0, cols | 0, rows | 0),
  closeTerminal: terminal => ipcRenderer.invoke('terminal:close', terminal | 0),
  listRequests: () => ipcRenderer.invoke('requests:list'),
  submitRequest: text => ipcRenderer.invoke('requests:submit', String(text)),
  status: () => ipcRenderer.invoke('status:get'),
  onTerminalData: callback => ipcRenderer.on('terminal:data', (_event, message) => callback(message)),
  onTerminalExit: callback => ipcRenderer.on('terminal:exit', (_event, message) => callback(message)),
}));
