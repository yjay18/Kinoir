/* Keeps Kinoir off the screen, off the speakers and off the internet while a test drives it.
   The player is the real engine, told to draw and play nowhere. Call this before loading Kinoir's main process. */
const { app, shell } = require('electron');
const path = require('node:path');

module.exports = root => {
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
  app.on('browser-window-created', (_event, win) => {
    Object.assign(win, { show() {}, setSimpleFullScreen() {}, isSimpleFullScreen: () => false });
    const page = win.webContents;
    page.setBackgroundThrottling(false);
    page.setAudioMuted(true);
    page.session.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (_request, done) => done({ cancel: true }));
  });
  const fetchLocal = global.fetch;
  global.fetch = (url, ...options) => String(url?.url || url).startsWith('https:')
    ? Promise.reject(new Error('Offline while testing')) : fetchLocal(url, ...options);

  const file = path.join(root, 'electron/native/kinoir_mpv.node'), addon = require(file);
  const native = Object.fromEntries(Object.getOwnPropertyNames(addon).map(name => [name, addon[name]]));     // its own functions are read-only
  require.cache[file].exports = { ...native, reveal: () => true, pip() {},
    start: (libs, handle, callback, options, shaders) => addon.start(libs, handle, callback, [...options, 'vo=null', 'ao=null'], shaders) };

  // Nothing falls back to another player, a browser or a Finder window either.
  const refuse = () => { throw new Error('A hidden test opens nothing else'); };
  Object.assign(require(path.join(root, 'electron/nativeplay')), { playNative: refuse, openExternal: refuse });
  for (const name of ['openExternal', 'openPath', 'showItemInFolder']) shell[name] = async () => {};
};
