/* Exposes a tiny, safe bridge to the renderer for native file/folder pickers.
   contextIsolation is on, so the frontend only sees these explicit methods. */
const { contextBridge, ipcRenderer } = require('electron');

const kinoir = {
  isElectron: true,
  pickVideoFile: (title) => ipcRenderer.invoke('pick-video-file', { title }),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  playNative: (path, title, playlist, pip) => ipcRenderer.invoke('play-native', { path, title, playlist, pip }),
  playEmbedded: (path, title, start, pip, hasNext, requestId, episode, series, autoSync, station) =>
    ipcRenderer.invoke('play-embedded', { path, title, start, pip, hasNext, requestId, episode, series, autoSync, station }),
  warmVideo: (path, start, byte) => ipcRenderer.invoke('warm-video', { path, start, byte }),
  embeddedCommand: (args) => ipcRenderer.invoke('embedded-command', args),
  toggleEmbeddedPip: () => ipcRenderer.invoke('embedded-pip'),
  setEmbeddedRight: (px) => ipcRenderer.invoke('embedded-right', px),
  searchSubtitles: (request) => ipcRenderer.invoke('subs-search', request),
  loadSubtitle: (request) => ipcRenderer.invoke('subs-load', request),
  stopEmbedded: (restore) => ipcRenderer.invoke('stop-embedded', restore),
  hideEmbedded: () => ipcRenderer.invoke('hide-embedded'),
  onEmbeddedEvent: (fn) => {
    const listener = (_event, data) => fn(data);
    ipcRenderer.on('embedded-event', listener);
    return () => ipcRenderer.removeListener('embedded-event', listener);
  },
  nativePositions: (paths) => ipcRenderer.invoke('native-positions', paths),
  openExternalFile: (path) => ipcRenderer.invoke('open-external-file', { path }),
  previewFolder: open => ipcRenderer.invoke('preview-folder', open),
  buildPreviewFromFile: (id, path) => ipcRenderer.invoke('build-preview-from-file', { id, path }),
  getComponentStatus: () => ipcRenderer.invoke('get-component-status'),
  startOllama: () => ipcRenderer.invoke('start-ollama'),
  pullOllamaModel: (model) => ipcRenderer.invoke('pull-ollama-model', model),
  openEpochReviews: url => ipcRenderer.invoke('open-epoch-reviews', url),
  openComponentPage: (component) => ipcRenderer.invoke('open-component-page', component),
  getAirStatus: () => ipcRenderer.invoke('get-air-status'),
  setAir: settings => ipcRenderer.invoke('set-air', settings),
  adSettings: options => ipcRenderer.invoke('ad-settings', options),
  adStarted: (id, clip) => ipcRenderer.invoke('ad-started', id, clip),
  screenControl: action => ipcRenderer.invoke('screen-control', action),
  uncover: id => ipcRenderer.invoke('uncover', id),
  filmFrame: (id, at) => ipcRenderer.invoke('film-frame', id, at),
  previouslyOn: (id, position, seen) => ipcRenderer.invoke('previously-on',id,position,seen),
  askFilm: question => ipcRenderer.invoke('ask-film', question),
  planFilm: (id,minutes) => ipcRenderer.invoke('plan-film',id,minutes),
  momentFrame: index => ipcRenderer.invoke('moment-frame',index),
  moments: query => ipcRenderer.invoke('moments', query),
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
