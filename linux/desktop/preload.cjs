const { contextBridge, ipcRenderer } = require('electron')
if (process.isMainFrame) {
  const invoke = name => input => ipcRenderer.invoke('ps:' + name, input)
  contextBridge.exposeInMainWorld('desktop', {
    quworkLogin: invoke('quwork'),
    kroSignin: invoke('kro'),
    closeAction: invoke('close'),
    autoStart: invoke('startup'),
    openManager: invoke('manager'),
    ccLayout: invoke('layout'),
    onCCStatus: callback => { ipcRenderer.on('ps:panel-status', (_, status) => callback(status)) },
    ccTheme: invoke('theme'),
    download: invoke('download')
  })
}
