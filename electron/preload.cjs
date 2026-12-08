const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('syncstageDesktop', {
  isDesktop: true,
  windowsDisplayCapture: process.platform === 'win32',
  setRefererRule: (payload) => {
    try {
      ipcRenderer.sendSync('syncstage:set-referer', payload);
    } catch {
      ipcRenderer.send('syncstage:set-referer', payload);
    }
  },
  listCaptureSources: () => ipcRenderer.invoke('syncstage:list-capture-sources'),
  prepareCapture: (opts) => ipcRenderer.invoke('syncstage:prepare-capture', opts),
  startWasapiCapture: (opts) => ipcRenderer.invoke('syncstage:start-wasapi-capture', opts),
  stopWasapiCapture: () => ipcRenderer.invoke('syncstage:stop-wasapi-capture'),
  onWasapiPcm: (cb) => {
    const handler = (_event, buf) => cb(buf);
    ipcRenderer.on('syncstage:wasapi-pcm', handler);
    return () => ipcRenderer.removeListener('syncstage:wasapi-pcm', handler);
  },
  resolveStreamLocal: (payload) => ipcRenderer.invoke('syncstage:resolve-stream-local', payload),
  getLocalServerStatus: () => ipcRenderer.invoke('syncstage:local-server-status'),
  startLocalServer: (opts) => ipcRenderer.invoke('syncstage:local-server-start', opts),
  stopLocalServer: () => ipcRenderer.invoke('syncstage:local-server-stop'),
  detectPublicIp: () => ipcRenderer.invoke('syncstage:detect-public-ip'),
  openFirewallPorts: () => ipcRenderer.invoke('syncstage:open-firewall-ports'),
  pickMoviesFolder: () => ipcRenderer.invoke('syncstage:pick-movies-folder'),
  openExternalUrl: (url) => ipcRenderer.invoke('syncstage:open-external', url),
});
