'use strict';
// What the capsule on the desktop may ask (desk-isle.js checks each again): what to draw, and what the person tapped.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('deskIsle', Object.freeze({
  ready: () => ipcRenderer.invoke('desk-isle:ready'),
  over: yes => ipcRenderer.invoke('desk-isle:over', yes === true),
  size: size => ipcRenderer.invoke('desk-isle:size', size === 'big' ? 'big' : 'small'),
  act: (act, id = null, option = null) => ipcRenderer.invoke('desk-isle:act', String(act), id === null ? null : String(id), option === null ? null : Number(option)),
  onView: cb => ipcRenderer.on('desk-isle:view', (_event, view) => cb(view)),
}));
