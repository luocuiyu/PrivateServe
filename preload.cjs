const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('desktop', {
  ccInfo: () => ipcRenderer.invoke('cc-switch:info'),
  ccOpen: selection => ipcRenderer.invoke('cc-switch:open', selection),
  version: () => ipcRenderer.invoke('app:version'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  currentUpdate: () => ipcRenderer.invoke('update:state'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: callback => ipcRenderer.on('update-status', (_event, value) => callback(value))
})
