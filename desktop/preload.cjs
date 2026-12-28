"use strict";

const { contextBridge, ipcRenderer } = require('electron');
function subscribe(channel, listener) {
    ipcRenderer.on(channel, (_event, value) => listener(value));
}
contextBridge.exposeInMainWorld('hagemiDesktop', {
    setInteractive: (value) => ipcRenderer.send('hagemi:interactive', !!value),
    setFocus: (value) => ipcRenderer.send('hagemi:focus', !!value),
    setHidden: (value) => ipcRenderer.send('hagemi:hidden', !!value),
    setLabels: (labels) => ipcRenderer.send('hagemi:labels', labels && typeof labels === 'object' ? labels : {}),
    capture: () => ipcRenderer.invoke('hagemi:capture'),
    shortcut: () => ipcRenderer.invoke('hagemi:shortcut'),
    onCursor: (callback) => subscribe('hagemi:cursor', callback),
    onCommand: (callback) => subscribe('hagemi:command', callback),
    onDisplay: (callback) => subscribe('hagemi:display', callback),
});
