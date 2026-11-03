/* Exposes a tiny, safe bridge to the renderer for native file/folder pickers.
   contextIsolation is on, so the frontend only sees these explicit methods. */
const { contextBridge, ipcRenderer } = require('electron');

const kinoir = {
  isElectron: true,
  pickVideoFile: (title) => ipcRenderer.invoke('pick-video-file', { title }),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  playNative: (path, title, playlist, pip) => ipcRenderer.invoke('play-native', { path, title, playlist, pip }),
  openExternalFile: (path) => ipcRenderer.invoke('open-external-file', { path }),
  buildPreviewFromFile: (id, path) => ipcRenderer.invoke('build-preview-from-file', { id, path }),
  getComponentStatus: () => ipcRenderer.invoke('get-component-status'),
  startOllama: () => ipcRenderer.invoke('start-ollama'),
  pullOllamaModel: (model) => ipcRenderer.invoke('pull-ollama-model', model),
  openComponentPage: (component) => ipcRenderer.invoke('open-component-page', component),
  getAirStatus: () => ipcRenderer.invoke('get-air-status'),
  setAirEnabled: (enabled) => ipcRenderer.invoke('set-air-enabled', Boolean(enabled)),
  getSecretStatus: () => ipcRenderer.invoke('get-secret-status'),
  setBraveKey: (key) => ipcRenderer.invoke('set-brave-key', key),
  searchBrave: (query) => ipcRenderer.invoke('brave-search', query),
  getAiSettings: () => ipcRenderer.invoke('get-ai-settings'),
  setAiSettings: (settings) => ipcRenderer.invoke('set-ai-settings', settings),
  setAiKey: (provider, key) => ipcRenderer.invoke('set-ai-key', { provider, key }),
  listAiModels: (provider) => ipcRenderer.invoke('list-ai-models', provider),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  openReleasePage: (url) => ipcRenderer.invoke('open-release-page', url),
  driveState: (paths) => ipcRenderer.invoke('drive-state', paths),
  driveDownload: (paths) => ipcRenderer.invoke('drive-download', paths),
  driveCancel: (paths) => ipcRenderer.invoke('drive-cancel', paths),
  driveDownloads: () => ipcRenderer.invoke('drive-downloads'),
  driveResolve: (ids) => ipcRenderer.invoke('drive-resolve', ids),
  onDriveProgress: (fn) => {
    const listener = (_event, job) => fn(job);
    ipcRenderer.on('drive-progress', listener);
    return () => ipcRenderer.removeListener('drive-progress', listener);
  }
};

contextBridge.exposeInMainWorld('kinoir', kinoir);
// Compatibility alias for extensions or cached renderer code from pre-rename builds.
contextBridge.exposeInMainWorld('linkflix', kinoir);
