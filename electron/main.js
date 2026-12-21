/* Kinoir — Electron main process (Mac).
   Starts the internal HTTP backend, then opens a native window pointed at it.
   External http(s) links (Google Drive) open in the user's default browser. */

const { app, BrowserWindow, shell, Menu, ipcMain, dialog, safeStorage } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { startServer, readLibrary } = require('./server');
const media = require('./media');
const nativeplay = require('./nativeplay');
const mpvembed = require('./mpvembed');
const onlinesubs = require('./onlinesubs');
const previews = require('./previews');
const subtitles = require('./subtitles');
const ai = require('./ai');
const drive = require('./drive');

// Keep the development menu and user-data location branded too; packaged builds
// also receive this name from productName in package.json.
app.setName('Kinoir');

const STATIC_ROOT = path.join(__dirname, '..');   // app code: index.html, css/, js/
// Writable data (library.json, watch.json, Media/). In the packaged app the bundle is
// read-only, so data lives in a visible ~/Movies/Kinoir folder; in dev it's the project
// root. Existing installs keep using ~/Movies/Linkflix in place, without moving or
// rewriting the user's library.
const preferredDataRoot = path.join(app.getPath('videos'), 'Kinoir');
const legacyDataRoot = path.join(app.getPath('videos'), 'Linkflix');
const packagedDataRoot = !fs.existsSync(preferredDataRoot) && fs.existsSync(legacyDataRoot)
  ? legacyDataRoot : preferredDataRoot;
const DATA_ROOT = process.env.KINOIR_DATA_ROOT || process.env.LINKFLIX_DATA_ROOT
  ? path.resolve(process.env.KINOIR_DATA_ROOT || process.env.LINKFLIX_DATA_ROOT)
  : (app.isPackaged ? packagedDataRoot : STATIC_ROOT);
// Optional runtimes and models live outside the application bundle so updates stay
// small and never remove packs the user chose to install.
const userDataRoot = app.getPath('userData');
const legacyUserDataRoot = path.join(path.dirname(userDataRoot), 'Linkflix');
const preferredPacksRoot = path.join(userDataRoot, 'packs');
const legacyPacksRoot = path.join(legacyUserDataRoot, 'packs');
const PACKS_ROOT = !fs.existsSync(preferredPacksRoot) && fs.existsSync(legacyPacksRoot)
  ? legacyPacksRoot : preferredPacksRoot;
const preferredPrefsPath = path.join(userDataRoot, 'preferences.json');
const legacyPrefsPath = path.join(legacyUserDataRoot, 'preferences.json');
const APP_PREFS_PATH = !fs.existsSync(preferredPrefsPath) && fs.existsSync(legacyPrefsPath)
  ? legacyPrefsPath : preferredPrefsPath;
const approvedVideoPaths = new Set();

function loadMainPreferences() {
  try { return JSON.parse(fs.readFileSync(APP_PREFS_PATH, 'utf8')); }
  catch { return {}; }
}

function saveMainPreferences(prefs) {
  try {
    fs.mkdirSync(path.dirname(APP_PREFS_PATH), { recursive: true });
    const tmp = `${APP_PREFS_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(prefs, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, APP_PREFS_PATH);
  } catch { /* the session still works even if preferences cannot persist */ }
}

// API keys are stored encrypted by macOS (safeStorage) under `<name>KeyEncrypted`.
function readSecret(name) {
  try {
    const stored = mainPreferences[`${name}KeyEncrypted`];
    if (!stored || !safeStorage.isEncryptionAvailable()) return '';
    return safeStorage.decryptString(Buffer.from(stored, 'base64'));
  } catch { return ''; }
}

function storeSecret(name, value) {
  const key = String(value || '').trim();
  if (!key) delete mainPreferences[`${name}KeyEncrypted`];
  else {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Encrypted storage is unavailable');
    mainPreferences[`${name}KeyEncrypted`] = safeStorage.encryptString(key).toString('base64');
  }
  saveMainPreferences(mainPreferences);
}

const readBraveKey = () => readSecret('brave');
const storeBraveKey = value => storeSecret('brave', value);

const AI_PROVIDERS = ['auto', 'antigravity', 'anthropic', 'openai', 'ollama'];

// models.anthropic / models.openai are the chat models; *Quick are optional
// faster models for background jobs, falling back to the chat model when empty.
const MODEL_SLOTS = ['antigravity', 'anthropic', 'openai', 'anthropicQuick', 'openaiQuick'];

function aiSettings() {
  const saved = mainPreferences.ai || {};
  return {
    provider: AI_PROVIDERS.includes(saved.provider) ? saved.provider : 'auto',
    models: { ...ai.DEFAULT_MODELS, ...(saved.models || {}) }
  };
}

/* The provider a request actually uses: an API with a key first ("auto"),
   local Ollama when no key is set or the user picked it. */
/* Startup check that never touches the keychain (it may not answer this early):
   local AI is needed only when picked, or when no API key is saved at all. */
function needsLocalAi() {
  const { provider } = aiSettings();
  if (provider === 'ollama') return true;
  const names = provider === 'auto' ? ['anthropic', 'openai'] : [provider];
  return !names.some(name => mainPreferences[`${name}KeyEncrypted`]);
}

function resolveAi(task = 'chat') {
  const { provider, models } = aiSettings();
  if (provider === 'antigravity') return { provider, key: readSecret(provider), model: models.antigravity };
  const order = provider === 'auto' ? ['anthropic', 'openai'] : [provider];
  for (const name of order) {
    if (name === 'ollama') break;
    const key = readSecret(name);
    const model = (task === 'quick' && models[`${name}Quick`]) || models[name];
    if (key && model) return { provider: name, model, key };
  }
  return { provider: 'ollama' };
}

const mainPreferences = loadMainPreferences();
const serverRuntime = {
  packsRoot: PACKS_ROOT,
  ai: { resolve: resolveAi, openaiKey: () => readSecret('openai') },   // OpenAI also serves voice search
  resourcesDir: process.resourcesPath,
  air: {
    enabled: Boolean(mainPreferences.airEnabled),
    token: crypto.randomBytes(24).toString('base64url')
  }
};

function prepareDataDir() {
  try {
    fs.mkdirSync(path.join(DATA_ROOT, 'library'), { recursive: true });
    fs.mkdirSync(path.join(DATA_ROOT, 'Media'), { recursive: true });
  } catch { /* best effort */ }
}

// Bundled ffmpeg (ffmpeg-static) so local playback works without a system install.
function resolveFfmpeg() {
  try {
    let p = require('ffmpeg-static');
    if (p && app.isPackaged) p = p.replace('app.asar', 'app.asar.unpacked');
    if (p && fs.existsSync(p)) { fs.chmodSync(p, 0o755); process.env.FFMPEG_PATH = p; }
  } catch { /* fall back to `ffmpeg` on PATH */ }
}

ipcMain.handle('pick-video-file', async (_e, { title } = {}) => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: title || 'Choose a video file',
    properties: ['openFile'],
    filters: [{ name: 'Video', extensions: ['mkv', 'mp4', 'm4v', 'mov', 'avi', 'webm', 'ts', 'wmv'] }]
  });
  if (r.canceled) return null;
  const selected = path.resolve(r.filePaths[0]);
  approvedVideoPaths.add(selected);
  return selected;
});

ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a media folder',
    properties: ['openDirectory']
  });
  return r.canceled ? null : r.filePaths[0];
});

// Native playback of a local file (mpv / IINA / VLC / system), plays MKV/AVI/anything.
async function isApprovedLibraryVideo(fp) {
  if (!fp || !path.isAbsolute(fp)) return false;
  const resolved = path.resolve(fp);
  if (approvedVideoPaths.has(resolved)) return true;
  try {
    const library = await readLibrary(DATA_ROOT);
    return library.some(item => item.localPath && path.resolve(item.localPath) === resolved ||
      (item.seasons || []).some(season => (season.episodes || []).some(episode =>
        episode.localPath && path.resolve(episode.localPath) === resolved)));
  } catch { return false; }
}

ipcMain.handle('play-native', async (_e, { path: fp, title, playlist, pip } = {}) => {
  try {
    if (!await isApprovedLibraryVideo(fp)) throw new Error('file is not part of the saved library');
    const safePlaylist = [];
    for (const entry of Array.isArray(playlist) ? playlist : [])
      if (await isApprovedLibraryVideo(entry)) safePlaylist.push(entry);
    return { ok: true, player: nativeplay.playNative(fp, process.resourcesPath, PACKS_ROOT, title, safePlaylist, pip) };
  }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});
// First choice for local files: mpv inside the Kinoir window. A failure here is
// reported back so the renderer can fall back to IINA, then the in-app player.
let embeddedRequest = 0;
let embeddedRequestId = null;
function stopEmbeddedPlayer(restore = true) {
  embeddedRequest++;
  return mpvembed.stop(restore);
}

ipcMain.handle('play-embedded', async (_e, { path: fp, title, start, pip, hasNext, requestId, episode, series, autoSync } = {}) => {
  const request = ++embeddedRequest;
  embeddedRequestId = requestId;
  try {
    if (!Number.isSafeInteger(requestId) || requestId <= 0) throw new Error('invalid playback request');
    if (!mainWindow) throw new Error('no window');
    mpvembed.prepareReplacement();
    if (!await isApprovedLibraryVideo(fp)) throw new Error('file is not part of the saved library');
    if (request !== embeddedRequest) return { ok: false, cancelled: true };
    const playing = await mpvembed.play(mainWindow, path.resolve(fp), { title: String(title || ''), start: Number(start) || 0, pip: Boolean(pip), hasNext: Boolean(hasNext), requestId, episode: String(episode || ''), series, autoSync: autoSync === true },
      PACKS_ROOT, event => mainWindow?.webContents.send('embedded-event', event));
    return { ok: playing, cancelled: !playing };
  }
  catch (err) { return { ok: false, cancelled: request !== embeddedRequest, error: String(err.message || err) }; }
});
ipcMain.handle('stop-embedded', (_e, restore) => stopEmbeddedPlayer(restore !== false));
ipcMain.handle('hide-embedded', () => { mpvembed.hide(); });
if (process.env.KINOIR_MPV_LOG) ipcMain.handle('embedded-command', (_e, args) => mpvembed.command(args));   // debugging aid
ipcMain.handle('embedded-pip', () => { mpvembed.togglePip(); });
ipcMain.handle('embedded-right', (_e, px) => { mpvembed.setRight(px); });

// Online subtitle search for a library file; the pick is saved beside the video and loaded.
ipcMain.handle('subs-search', async (_e, { path: fp, query, season, episode, lang } = {}) => {
  try {
    if (!await isApprovedLibraryVideo(fp)) throw new Error('file is not part of the saved library');
    return { ok: true, results: await onlinesubs.search({ file: path.resolve(fp),
      query: String(query || '').slice(0, 120), season, episode, lang: String(lang || 'eng').slice(0, 3) }) };
  }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});
ipcMain.handle('subs-load', async (_e, { path: fp, link, encoding, lang, requestId, autoSync } = {}) => {
  const request = embeddedRequest;
  try {
    const file = path.resolve(fp);
    if (!mpvembed.isPlaying(file, requestId)) return { ok: false, cancelled: true };
    if (!await isApprovedLibraryVideo(fp)) throw new Error('file is not part of the saved library');
    const saved = await onlinesubs.download({ file, link: String(link || ''), encoding, lang });
    if (request !== embeddedRequest || !mpvembed.isPlaying(file, requestId)) return { ok: false, cancelled: true };
    mpvembed.addSubtitle(saved, autoSync === true);
    return { ok: true };
  }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});

// Where IINA left off in each library file, so cards can show progress. Read-only.
ipcMain.handle('native-positions', async (_e, paths) => {
  const out = {};
  for (const fp of (Array.isArray(paths) ? paths : []).slice(0, 50))
    if (await isApprovedLibraryVideo(fp)) out[fp] = nativeplay.watchLaterPosition(path.resolve(fp));
  return out;
});
// Option 3: open in the user's default app for that file.
ipcMain.handle('open-external-file', async (_e, { path: fp } = {}) => {
  try {
    if (!await isApprovedLibraryVideo(fp)) throw new Error('file is not part of the saved library');
    nativeplay.openExternal(fp, process.resourcesPath, PACKS_ROOT);
    return { ok: true };
  }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});

// Finder is the trusted path-selection surface for a custom teaser source.
ipcMain.handle('build-preview-from-file', async (_e, { id, path: fp } = {}) => {
  try {
    if (!/^[\w-]+$/.test(String(id || ''))) throw new Error('invalid title id');
    if (!await isApprovedLibraryVideo(fp)) throw new Error('choose this video through Kinoir first');
    if (!fp || !fs.statSync(fp).isFile()) throw new Error('video file not found');
    await previews.buildPreview(DATA_ROOT, id, fp);
    return { ok: true, preview: previews.previewKey(id) };
  } catch (err) { return { ok: false, error: String(err.message || err) }; }
});

// Google Drive: online-only state and in-place downloads (see drive.js).
ipcMain.handle('drive-state', (_e, paths) => drive.driveState(paths));
ipcMain.handle('drive-download', async (_e, paths) => {
  const results = [];
  for (const fp of Array.isArray(paths) ? paths : []) {
    if (!drive.isDrivePath(fp) || !await isApprovedLibraryVideo(fp)) continue;
    results.push(drive.start(path.resolve(fp)));
  }
  return results;
});
ipcMain.handle('drive-cancel', (_e, paths) =>
  (Array.isArray(paths) ? paths : []).map(fp => drive.cancel(String(fp))));
ipcMain.handle('drive-downloads', () => drive.list());
ipcMain.handle('drive-resolve', async (_e, ids) => {
  const found = await drive.resolveDriveIds(ids);
  console.log(`[kinoir] Drive links: ${Object.keys(found).length} of ${Array.isArray(ids) ? ids.length : 0} found on this Mac`);
  return found;
});
drive.onProgress(job => mainWindow?.webContents.send('drive-progress', job));

let mainWindow = null;
let serverInfo = null;

async function createWindow() {
  if (!serverInfo) {
    serverInfo = await startServer(
      STATIC_ROOT,
      Number(process.env.KINOIR_PORT || process.env.LINKFLIX_PORT) || 4174,
      DATA_ROOT,
      serverRuntime
    );
    console.log(`[kinoir] app=${STATIC_ROOT} data=${DATA_ROOT} on http://127.0.0.1:${serverInfo.port}`);
  }

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#05060b',
    title: 'Kinoir',
    fullscreenable: process.platform !== 'darwin',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
      spellcheck: false
    }
  });

  // Dev runs: echo page warnings/errors into the terminal.
  if (!app.isPackaged) mainWindow.webContents.on('console-message', ({ level, message }) => {
    if (level === 'warning' || level === 'error') console.log(`[page ${level}] ${message}`);
  });
  // Google Drive / any external http link → default browser, not a new app window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) { shell.openExternal(url); return { action: 'deny' }; }
    return { action: 'deny' };
  });
  // A show/episode "play" navigates to a Drive URL; keep that in the browser too
  // while leaving the app's own localhost navigation intact.
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://127.0.0.1:${serverInfo.port}`)) {
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadURL(`http://127.0.0.1:${serverInfo.port}/index.html`);
  // Cmd+W (or the close button) during a movie closes the movie, not the whole window.
  mainWindow.on('close', event => {
    if (mpvembed.isOpen() && !quitting) {
      event.preventDefault();
      mainWindow.webContents.send('embedded-event', { type: 'back', requestId: embeddedRequestId });
    } else stopEmbeddedPlayer();
  });
  mainWindow.webContents.on('render-process-gone', () => stopEmbeddedPlayer());
  mainWindow.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) void stopEmbeddedPlayer();
  });
  mainWindow.on('closed', () => { stopEmbeddedPlayer(); mainWindow = null; });   // never leave a video without its window
}

function buildMenu() {
  const template = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        ...(!app.isPackaged ? [{ role: 'toggleDevTools' }] : []),
        { type: 'separator' },
        { label: 'Toggle Full Screen', accelerator: 'Control+Command+F', click: () => {
          if (!mainWindow) return;
          if (process.platform === 'darwin') mainWindow.setSimpleFullScreen(!mainWindow.isSimpleFullScreen());
          else mainWindow.setFullScreen(!mainWindow.isFullScreen());
        } }
      ]
    },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
let ollamaProcess = null;
let ollamaLogPath = null;
let ollamaStarting = null;

const OLLAMA_URL = 'http://127.0.0.1:11434';

async function ollamaReady() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 750);
  try {
    const response = await fetch(`${OLLAMA_URL}/api/tags`, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function waitForOllama(timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await ollamaReady()) return true;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return false;
}

function findOllamaBinary() {
  const candidates = [
    { bin: path.join(PACKS_ROOT, 'ollama', 'current', 'ollama'), source: 'Managed pack' },
    { bin: '/Applications/Ollama.app/Contents/Resources/ollama', source: 'Ollama app' },
    { bin: '/opt/homebrew/bin/ollama', source: 'Homebrew' },
    { bin: '/usr/local/bin/ollama', source: 'Command line tools' }
  ];
  return candidates.find(({ bin }) => fs.existsSync(bin)) || null;
}

async function startOllama() {
  if (ollamaStarting) return ollamaStarting;
  ollamaStarting = startOllamaOnce();
  try { return await ollamaStarting; }
  finally { ollamaStarting = null; }
}

async function startOllamaOnce() {
  // Reuse a system/user Ollama service if one is already listening.
  if (await ollamaReady()) {
    console.log('[kinoir] using the Ollama service already running on 127.0.0.1:11434');
    return true;
  }

  const found = findOllamaBinary();
  if (!found) {
    console.log('[kinoir] Ollama is optional and is not installed');
    return false;
  }
  const ollamaBin = found.bin;

  try {
    // Packaging preserves the executable bit. A copied app can live on a
    // read-only/translocated volume, so a chmod failure must not block launch.
    try { fs.chmodSync(ollamaBin, 0o755); } catch { /* already executable/read-only bundle */ }
    const logsDir = app.getPath('logs');
    fs.mkdirSync(logsDir, { recursive: true });
    ollamaLogPath = path.join(logsDir, 'ollama.log');
    const logFd = fs.openSync(ollamaLogPath, 'a');
    try {
      ollamaProcess = spawn(ollamaBin, ['serve'], {
        cwd: path.dirname(ollamaBin),
        env: { ...process.env, OLLAMA_HOST: '127.0.0.1:11434' },
        stdio: ['ignore', logFd, logFd]
      });
    } finally {
      fs.closeSync(logFd);
    }

    ollamaProcess.on('error', err => {
      console.error(`[kinoir] failed to start Ollama: ${err.message || err}`);
    });
    ollamaProcess.on('exit', (code, signal) => {
      if (code && code !== 0)
        console.error(`[kinoir] Ollama exited with code ${code}${signal ? ` (${signal})` : ''}; log: ${ollamaLogPath}`);
      ollamaProcess = null;
    });

    const ready = await waitForOllama();
    if (ready) console.log(`[kinoir] Ollama ready via ${ollamaBin}`);
    else console.error(`[kinoir] Ollama did not become ready; log: ${ollamaLogPath}`);
    return ready;
  } catch (err) {
    console.error(`[kinoir] could not launch Ollama: ${err.message || err}`);
    return false;
  }
}

function sourceLabel(file, fallback) {
  if (!file) return fallback;
  if (file.startsWith(PACKS_ROOT)) return 'Managed pack';
  if (file.startsWith('/Applications/')) return 'Installed app';
  if (file.startsWith('/opt/homebrew/')) return 'Homebrew';
  return fallback;
}

async function componentStatus() {
  const ollamaIsReady = await ollamaReady();
  const ollama = findOllamaBinary();
  const player = nativeplay.resolvePlayer(process.resourcesPath, PACKS_ROOT);
  const whisperBin = subtitles.resolveWhisper(process.resourcesPath, PACKS_ROOT);
  const whisperModel = subtitles.resolveModelPath(PACKS_ROOT);
  return {
    ollama: {
      state: ollamaIsReady ? 'ready' : (ollama ? (ollamaStarting ? 'starting' : 'installed') : 'missing'),
      source: ollamaIsReady && !ollama ? 'Running service' : (ollama?.source || ''),
      detail: ollamaIsReady ? 'Ready for Concierge' : (ollama ? 'Installed; Kinoir can start it' : 'Optional local AI')
    },
    iina: {
      state: player ? 'ready' : 'missing',
      source: player ? sourceLabel(player.bin, 'Installed player') : '',
      detail: player ? 'Ready for native playback' : 'Optional; in-app playback remains available'
    },
    whisper: {
      state: whisperBin ? 'ready' : 'missing',
      source: whisperBin ? sourceLabel(whisperBin, 'Command line tools') : '',
      detail: whisperBin
        ? (whisperModel ? 'Ready for local subtitles' : 'Model downloads on first use')
        : 'Optional local subtitle generation'
    }
  };
}

ipcMain.handle('get-component-status', () => componentStatus());
ipcMain.handle('start-ollama', async () => {
  const ok = await startOllama();
  return { ok, components: await componentStatus() };
});
ipcMain.handle('pull-ollama-model', async (_event, model) => {
  const name = String(model || '').trim();
  if (!/^[A-Za-z0-9._:/-]{1,120}$/.test(name)) return { ok: false, error: 'Invalid model name' };
  if (!await startOllama()) return { ok: false, error: 'Ollama is not available' };
  const found = findOllamaBinary();
  if (!found) return { ok: false, error: 'Ollama is not installed' };
  return new Promise(resolve => {
    const child = spawn(found.bin, ['pull', name], {
      cwd: path.dirname(found.bin),
      env: { ...process.env, OLLAMA_HOST: '127.0.0.1:11434' },
      stdio: ['ignore', 'ignore', 'pipe']
    });
    let errorText = '';
    child.stderr.on('data', chunk => { errorText = (errorText + chunk).slice(-1000); });
    child.on('error', error => resolve({ ok: false, error: String(error.message || error) }));
    child.on('exit', code => resolve(code === 0
      ? { ok: true }
      : { ok: false, error: errorText.trim() || `Ollama exited with code ${code}` }));
  });
});
ipcMain.handle('open-epoch-reviews', async (_event, url) => {
  if (typeof url !== 'string' || !/^https:\/\/www\.rottentomatoes\.com\/(?:search\?search=|(?:m|tv)\/)/.test(url)) return false;
  const opened = await new Promise(resolve => {
    const child = spawn('/usr/bin/open', ['-a', 'Epoch Browser', url], { stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('exit', code => resolve(code === 0));
  });
  if (!opened) await shell.openExternal(url);
  return opened;
});
ipcMain.handle('open-component-page', async (_event, component) => {
  const pages = {
    ollama: 'https://ollama.com/download/mac',
    iina: 'https://iina.io/download/',
    whisper: 'https://github.com/ggerganov/whisper.cpp#quick-start'
  };
  const url = pages[component];
  if (!url) return { ok: false };
  await shell.openExternal(url);
  return { ok: true };
});

function networkAddress() {
  const interfaces = require('os').networkInterfaces();
  const candidates = [];
  for (const [name, list] of Object.entries(interfaces))
    for (const iface of list || [])
      if (iface.family === 'IPv4' && !iface.internal)
        candidates.push({ name, address: iface.address });
  const isPrivate = address => /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(address);
  candidates.sort((a, b) => (isPrivate(b.address) - isPrivate(a.address)) ||
    (/^en/.test(b.name) - /^en/.test(a.name)));
  return candidates[0]?.address || '127.0.0.1';
}

function airStatus() {
  const ip = networkAddress();
  const port = serverInfo?.port || Number(process.env.KINOIR_PORT || process.env.LINKFLIX_PORT) || 4174;
  const baseUrl = ip === '127.0.0.1' ? '' : `http://${ip}:${port}`;
  return {
    enabled: serverRuntime.air.enabled,
    available: Boolean(baseUrl),
    url: baseUrl,
    pairUrl: serverRuntime.air.enabled && baseUrl
      ? `${baseUrl}/pair/${serverRuntime.air.token}` : ''
  };
}

ipcMain.handle('get-air-status', () => airStatus());
ipcMain.handle('set-air-enabled', (_event, enabled) => {
  const next = Boolean(enabled);
  if (next && !serverRuntime.air.enabled)
    serverRuntime.air.token = crypto.randomBytes(24).toString('base64url');
  serverRuntime.air.enabled = next;
  mainPreferences.airEnabled = next;
  saveMainPreferences(mainPreferences);
  return airStatus();
});

ipcMain.handle('get-secret-status', () => ({ braveKey: Boolean(readBraveKey()) }));
ipcMain.handle('set-brave-key', (_event, value) => {
  try { storeBraveKey(value); return { ok: true, configured: Boolean(readBraveKey()) }; }
  catch (error) { return { ok: false, error: String(error.message || error) }; }
});
ipcMain.handle('get-ai-settings', () => {
  const { provider, models } = aiSettings();
  return { provider, models, active: resolveAi().provider,
    antigravityInstalled: require('./antigravity').installed(),
    keys: { antigravity: Boolean(readSecret('antigravity')), anthropic: Boolean(readSecret('anthropic')), openai: Boolean(readSecret('openai')) } };
});
ipcMain.handle('set-ai-settings', (_event, { provider, models } = {}) => {
  const current = aiSettings();
  const clean = {};
  for (const slot of MODEL_SLOTS)
    clean[slot] = String(models?.[slot] ?? current.models[slot] ?? '').trim().slice(0, 100);
  mainPreferences.ai = { provider: AI_PROVIDERS.includes(provider) ? provider : current.provider, models: clean };
  saveMainPreferences(mainPreferences);
  const active = resolveAi().provider;
  if (active === 'ollama') void startOllama();      // switched to local: bring it up now
  return { ok: true, active };
});
ipcMain.handle('set-ai-key', (_event, { provider, key } = {}) => {
  if (!['anthropic', 'openai', 'antigravity'].includes(provider)) return { ok: false, error: 'unknown provider' };
  try { storeSecret(provider, key); return { ok: true, configured: Boolean(readSecret(provider)) }; }
  catch (error) { return { ok: false, error: String(error.message || error) }; }
});
ipcMain.handle('list-ai-models', async (_event, provider) => {
  const key = ['anthropic', 'openai'].includes(provider) ? readSecret(provider) : '';
  if (!key) return { ok: false, models: [], error: 'Add a key first' };
  try { return { ok: true, models: await ai.listModels(provider, key) }; }
  catch (error) { return { ok: false, models: [], error: String(error.message || error) }; }
});
ipcMain.handle('brave-search', async (_event, query) => {
  const key = readBraveKey();
  const q = String(query || '').trim().slice(0, 500);
  if (!key || !q) return { ok: false, results: [], error: 'Brave Search is not configured' };
  try {
    const response = await fetch('https://api.search.brave.com/res/v1/web/search' +
      `?q=${encodeURIComponent(q)}&count=5`, {
        headers: { 'X-Subscription-Token': key, Accept: 'application/json' }
      });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    return { ok: true, results: (data.web?.results || []).slice(0, 5).map(result => ({
      title: String(result.title || '').slice(0, 300),
      description: String(result.description || '').slice(0, 1000),
      url: String(result.url || '').slice(0, 2000)
    })) };
  } catch (error) {
    return { ok: false, results: [], error: String(error.message || error) };
  }
});

function versionParts(value) {
  return String(value || '').replace(/^v/, '').split(/[.-]/).slice(0, 3)
    .map(part => Number.parseInt(part, 10) || 0);
}

function isNewerVersion(candidate, current) {
  const next = versionParts(candidate);
  const now = versionParts(current);
  for (let i = 0; i < 3; i++) {
    if (next[i] !== now[i]) return next[i] > now[i];
  }
  return false;
}

ipcMain.handle('check-for-updates', async () => {
  const currentVersion = app.getVersion();
  try {
    const response = await fetch('https://api.github.com/repos/yjay18/Kinoir/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Kinoir/${currentVersion}` }
    });
    if (response.status === 404) return { ok: true, currentVersion, updateAvailable: false, noReleases: true };
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
    const release = await response.json();
    const latestVersion = String(release.tag_name || '').replace(/^v/, '');
    const url = /^https:\/\/github\.com\/yjay18\/Kinoir\/releases\//.test(release.html_url || '')
      ? release.html_url : 'https://github.com/yjay18/Kinoir/releases/latest';
    return { ok: true, currentVersion, latestVersion,
      updateAvailable: isNewerVersion(latestVersion, currentVersion), url };
  } catch (error) {
    return { ok: false, currentVersion, error: String(error.message || error) };
  }
});
ipcMain.handle('open-release-page', async (_event, url) => {
  const target = /^https:\/\/github\.com\/yjay18\/Kinoir\/releases(?:\/|$)/.test(String(url || ''))
    ? String(url) : 'https://github.com/yjay18/Kinoir/releases/latest';
  await shell.openExternal(target);
  return { ok: true };
});

app.whenReady().then(async () => {
  prepareDataDir();
  resolveFfmpeg();
  buildMenu();
  await createWindow();
  // Optional AI should never delay startup, and local Ollama only runs when no
  // API key is in use — it costs a lot of CPU.
  if (needsLocalAi()) void startOllama();
  else console.log('[kinoir] using an API key for AI; local Ollama not started');
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let quitting = false;
app.on('before-quit', event => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  if (ollamaProcess) { try { ollamaProcess.kill(); } catch {} }
  try { media.killAllSessions(); } catch { /* nothing to clean */ } 
  try { subtitles.cleanup(); } catch { /* nothing to clean */ }
  drive.cancelAll();
  // Keep AppKit's main loop alive until mpv has closed its Cocoa window.
  void stopEmbeddedPlayer().finally(() => app.quit());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
