const { contextBridge, ipcRenderer } = require('electron')
if (process.isMainFrame) {
  const invoke = name => input => ipcRenderer.invoke('ps:' + name, input)
  contextBridge.exposeInMainWorld('desktop', {
    quworkLogin: invoke('quwork'),
    kroSignin: invoke('kro'),
    closeAction: invoke('close'),
    autoStart: invoke('startup'),
    openManager: invoke('manager'),
    ccTheme: invoke('theme'),
    download: invoke('download')
  })
}
