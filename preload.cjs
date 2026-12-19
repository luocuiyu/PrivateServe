const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('desktop', {
  quworkLogin: () => ipcRenderer.invoke('quwork:login'),
  kroSignin: input => ipcRenderer.invoke('kro:signin', input),
  ccLayout: bounds => ipcRenderer.invoke('cc-switch:layout', bounds),
  ccTheme: value => ipcRenderer.invoke('cc-switch:theme', value),
  onCCStatus: callback => ipcRenderer.on('cc-switch:status', (_event, value) => callback(value)),
  closeAction: action => ipcRenderer.invoke('window:close-action', action),
  autoStart: enabled => ipcRenderer.invoke('window:auto-start', enabled),
  openStartupSettings: () => ipcRenderer.invoke('window:open-startup-settings'),
  ccInfo: () => ipcRenderer.invoke('cc-switch:info'),
  ccOpen: selection => ipcRenderer.invoke('cc-switch:open', selection),
  version: () => ipcRenderer.invoke('app:version'),
  checkUpdate: source => ipcRenderer.invoke('update:check', source),
  currentUpdate: () => ipcRenderer.invoke('update:state'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: callback => ipcRenderer.on('update-status', (_event, value) => callback(value))
})
