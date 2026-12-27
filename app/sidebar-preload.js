const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('sidebar', {
  onState: callback => {
    ipcRenderer.on('state', (_event, state) => callback(state))
  },
  onSearch: callback => {
    ipcRenderer.on('search', () => callback())
  },
  onRename: callback => {
    ipcRenderer.on('rename', (_event, id) => callback(id))
  },
  onCode: callback => {
    ipcRenderer.on('code', (_event, error) => callback(error))
  },
  action: message => ipcRenderer.send('action', message),
})
