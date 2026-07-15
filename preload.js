const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Config Management
  readConfig: () => ipcRenderer.invoke('config:read'),
  writeConfig: (config) => ipcRenderer.invoke('config:write', config),

  // Clipboard Controls
  writeText: (text) => ipcRenderer.send('clipboard:writeText', text),
  writeImage: (base64) => ipcRenderer.send('clipboard:writeImage', base64),
  
  // Listeners from Main Process (for local clipboard copy events)
  onTextCopied: (callback) => {
    // Remove existing listener to avoid duplication
    ipcRenderer.removeAllListeners('clipboard:onTextCopied');
    ipcRenderer.on('clipboard:onTextCopied', (event, text) => callback(text));
  },
  onImageCopied: (callback) => {
    ipcRenderer.removeAllListeners('clipboard:onImageCopied');
    ipcRenderer.on('clipboard:onImageCopied', (event, base64) => callback(base64));
  },

  // Listeners for Tray Settings updates
  onSettingsChanged: (callback) => {
    ipcRenderer.removeAllListeners('settings:changed');
    ipcRenderer.on('settings:changed', (event, settings) => callback(settings));
  },
  updateTray: () => ipcRenderer.send('settings:update-tray'),

  // Auto-Start Controls
  getAutoStart: () => ipcRenderer.invoke('autostart:get'),
  setAutoStart: (enable) => ipcRenderer.send('autostart:set', enable),

  // Window Controls
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  closeWindow: () => ipcRenderer.send('window:close')
});
