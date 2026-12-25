const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('sidebar', {
  onState: callback => {
    ipcRenderer.on('state', (_event, state) => callback(state))
  },
  action: message => ipcRenderer.send('action', message),
})
