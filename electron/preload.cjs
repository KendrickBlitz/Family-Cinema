const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('syncstageDesktop', {
  isDesktop: true,
  setRefererRule: (payload) => {
    try {
      ipcRenderer.sendSync('syncstage:set-referer', payload);
    } catch {
      ipcRenderer.send('syncstage:set-referer', payload);
    }
  },
  listCaptureSources: () => ipcRenderer.invoke('syncstage:list-capture-sources'),
  prepareCapture: (opts) => ipcRenderer.invoke('syncstage:prepare-capture', opts),
  resolveStreamLocal: (payload) => ipcRenderer.invoke('syncstage:resolve-stream-local', payload),
  getLocalServerStatus: () => ipcRenderer.invoke('syncstage:local-server-status'),
  startLocalServer: (opts) => ipcRenderer.invoke('syncstage:local-server-start', opts),
  stopLocalServer: () => ipcRenderer.invoke('syncstage:local-server-stop'),
  pickMoviesFolder: () => ipcRenderer.invoke('syncstage:pick-movies-folder'),
  openExternalUrl: (url) => ipcRenderer.invoke('syncstage:open-external', url),
});
