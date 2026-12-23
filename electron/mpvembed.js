/* Embedded mpv: plays a local file inside the Kinoir window through the native
   module built by scripts/build-mpv-embed.sh. Anything that goes wrong here
   throws, and the caller falls back to IINA and then the in-app player. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');
const { setTimeout: delay } = require('timers/promises');
const { SubtitleTiming } = require('./subtitle-timing');
const { isDrivePath } = require('./drive');
const { PLAYBACK_STALL_MS } = require('../js/watchpos.js');

const BAR_BUTTONS = { x: 26, y: 31 };      // the window's own buttons, level with the names in Kinoir's bar
const KEYS = {                   // keys mpv would otherwise handle itself -> messages back to Kinoir
  back: ['ESC', 'q', 'Q', 'BS', 'CLOSE_WIN'],
  next: ['n', 'N'],
  fullscreen: ['f', 'MBTN_LEFT_DBL'],
  pip: ['p', 'P'],
  'skip-segment':['i','I'], subs: ['S'], cut: ['b','B'], queue:['Ctrl+b'], ask:['a','A'], again:['r'], guide:['g','G'],
  'channel-up':['UP'], 'channel-down':['DOWN'], 'channel-last':['0'], restart:['ENTER'],
  ...Object.fromEntries(Array.from({ length:9 }, (_,i) => ['channel-'+(i+1), [String(i+1)]]))
};


let addon;
function load() {
  if (addon === undefined) {
    try { addon = require('./native/kinoir_mpv.node'); } catch { addon = null; }
  }
  return addon;
}

function libPaths(packsRoot) {
  return [
    packsRoot && path.join(packsRoot, 'mpv', 'current', 'lib', 'libmpv.2.dylib'),
    '/opt/homebrew/lib/libmpv.2.dylib',
    '/usr/local/lib/libmpv.2.dylib'
  ].filter(p => p && fs.existsSync(p));
}

// mpv's "%n%text" quoting, so titles with commas or quotes survive option lists.
const quote = text => `%${Buffer.byteLength(text)}%${text}`;

// Drive files arrive in bursts, and mpv reads only about 1 s of a local path ahead. A small buffer in memory is enough, because readAhead
// keeps far more on disk; a large one leaves mpv always waiting for Drive, and then it cannot let go of the film when the next one is chosen.
// Files beside the film are left for later: one small subtitle can take Drive 19 s, and mpv would not start without it.
const DRIVE_OPTIONS = 'cache=yes,demuxer-max-bytes=64MiB,demuxer-max-back-bytes=64MiB,cache-pause-wait=2,sub-auto=no,cover-art-auto=no';
function loadOptions(file, title, start, estimated) {
  const at = estimated > 0 ? Math.min(98, start / estimated * 100).toFixed(2) + '%' : Math.floor(start);
  return ['pause=no', title && `force-media-title=${quote(title)}`, start > 0 && `start=${at}`, isDrivePath(file) && DRIVE_OPTIONS]
    .filter(Boolean).join(',');
}

let session = null;               // current load, including the time spent opening it
let open = false;
let loadId = 0;
let stopping = Promise.resolve();
let sleepBlocker = null;

function preventSleep(playing) {
  const { powerSaveBlocker } = require('electron');
  if (playing && sleepBlocker === null) sleepBlocker = powerSaveBlocker.start('prevent-display-sleep');
  else if (!playing && sleepBlocker !== null) {
    powerSaveBlocker.stop(sleepBlocker);
    sleepBlocker = null;
  }
}

function destroy() {
  preventSleep(false);
  open = false;
  if (addon) stopping = Promise.resolve(addon.stop());
  return stopping;
}

// Uncover the renderer while the next file is checked, including slow cloud folders.
function prepareReplacement() {
  if (!session) return;
  session.sync.close();
  clearTimeout(session.bufferTimer);
  if (!session.loaded) { stop(false); return; }
  session.replacing = true;
  addon.hide();
  addon.command(['set', 'pause', 'yes']);
  preventSleep(false);
}

function updateBuffering(current) {
  if (current.started && current.buffering && !current.paused && !current.ended) {
    if (!current.bufferTimer && !current.stalled) current.bufferTimer = setTimeout(() => {
      if (session !== current || current.replacing) return;
      current.stalled = true;
      addon.hide();
      preventSleep(false);
      current.onEvent({ type: 'stalled', requestId: current.requestId });
    }, PLAYBACK_STALL_MS);
  } else {
    clearTimeout(current.bufferTimer);
    current.bufferTimer = null;
    if (current.stalled && !current.ended && addon.reveal()) {
      current.stalled = false;
      preventSleep(!current.paused);
      current.onEvent({ type: 'resumed', requestId: current.requestId });
    }
  }
}

// Picture-in-picture gives Kinoir its window back.
function setPip(on) {
  if (!session || session.pip === on) return;
  session.pip = on;
  addon.pip(on);
  addon.command(['set', 'window-dragging', on ? 'yes' : 'no']);
  if (on) leaveFullScreen(session.win); else enterFullScreen(session.win);
  session.onEvent({ type: 'pip', value: on, requestId: session.requestId });
}

// A second request shares an in-progress native fullscreen exit.
let fullscreenExit = null;
function leaveNativeFullScreen(win) {
  if (fullscreenExit) return fullscreenExit;
  if (!win.isFullScreen()) return Promise.resolve();
  fullscreenExit = new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      win.removeListener('leave-full-screen', left);
      win.removeListener('closed', closed);
    };
    const left = () => { cleanup(); resolve(); };
    const closed = () => { cleanup(); reject(new Error('window closed')); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('fullscreen exit timed out')); }, 5000);
    win.once('leave-full-screen', left);
    win.once('closed', closed);
    win.setFullScreen(false);
  }).finally(() => { fullscreenExit = null; });
  return fullscreenExit;
}

// Returns false if superseded or stopped while waiting for teardown/fullscreen.
async function play(win, file, { title = '', start = 0, pip = false, hasNext = false, requestId, episode = '', series, autoSync = false, estimated, ready } = {}, packsRoot, onEvent, onState) {
  if (process.platform !== 'darwin' || !load()) throw new Error('embedded player is not built');
  const libs = libPaths(packsRoot);
  if (!libs.length) throw new Error('mpv is not installed');
  const previous = session;
  previous?.sync.close();
  clearTimeout(previous?.bufferTimer);
  const sync = new SubtitleTiming(file, args => addon.command(args), autoSync);
  const current = { win, sync, onEvent, requestId, id: ++loadId, pip: Boolean(previous?.pip),
    loaded: false, paused: true, ended: false };
  session = current;
  preventSleep(false);
  // A loading file can still emit FILE_LOADED. Cancel that engine before reusing
  // a callback; an already-loaded engine can safely replace its current file.
  if (open && previous && !previous.loaded) {
    destroy();
    current.pip = false;
  }
  try {
    await stopping;
    if (session !== current) return false;
    await leaveNativeFullScreen(win);
    if (session !== current || win.isDestroyed()) return false;
    let lastTime = 0;
    const observe = (type,value) => onState?.({type,value,requestId});
    const emit = event => onEvent({ ...event, requestId });
    addon.start(libs, win.getNativeWindowHandle(), (type, value, id) => {
      if (session !== current || current.replacing || id !== current.id) return;
      if (type === 'attached' || type === 'playback-restart') {
        if (type === 'attached' && !current.pip) enterFullScreen(win);
        if (type === 'playback-restart' && current.loaded) current.restarted = true;
        if (current.restarted && !current.started && !current.ended && addon.reveal()) {
          current.started = true;
          emit({ type: 'loaded' });
          updateBuffering(current);
        } else if (current.stalled) updateBuffering(current);
      } else if (type === 'file-loaded') {
        current.loaded = true;
        if (isDrivePath(file)) {     // now the subtitles, while the film plays
          addon.command(['set', 'sub-auto', 'fuzzy']);
          addon.command(['rescan-external-files']);
        }
      } else if (type === 'track-list') {
        const tracks = JSON.parse(value);
        sync.select(tracks);
        observe('tracks',tracks);
      } else if (type === 'chapters') observe(type,JSON.parse(value));
      else if (['volume','mute','caption','sub-visibility'].includes(type)) observe(type,value);
      else if (type === 'sub-speed' || type === 'sub-delay' || type === 'audio-delay') {
        sync.observe(type, value);
        if (type !== 'audio-delay') observe(type,value);
      } else if (type === 'message' && value === 'sub-sync') {
        sync.start();
      } else if (type === 'message' && value === 'sub-undo') {
        sync.undo();
      } else if (type === 'message' && value === 'sub-reset') {
        sync.reset();
      } else if (type === 'paused-for-cache') {
        current.buffering = value;
        updateBuffering(current);
      } else if (type === 'pause') {
        current.paused = value;
        observe(type,value);
        preventSleep(current.loaded && !current.paused && !current.ended && !current.stalled);
        updateBuffering(current);
      } else if (type === 'time-pos') {
        if (!current.started || current.ended || Date.now() - lastTime < 1000 || !(value >= 0)) return;
        lastTime = Date.now();
        emit({ type: 'time', value, byte: current.byte });
      } else if (type === 'stream-pos') {
        current.byte = value;
      } else if (type === 'duration') {
        if (current.loaded) emit({ type, value });
      } else if (type === 'eof-reached') {
        if (value && current.loaded && !current.ended) {
          sync.cancel();
          current.ended = true;
          clearTimeout(current.bufferTimer);
          preventSleep(false);
          emit({ type: 'eof' });
        }
      } else if (type === 'message' && value === 'subs') {
        if (current.pip) setPip(false);
        emit({ type: 'subs' });
      } else if (type === 'message' && value === 'pip') setPip(!current.pip);
      else if (type === 'message' && value === 'fullscreen') {
        if (current.pip) setPip(false);
        else if (win.isSimpleFullScreen()) leaveFullScreen(win, null);
        else enterFullScreen(win);
      } else if (type === 'message' && value.startsWith('episode:')) {
        const match = /^episode:(\d+):(\d+):(\d+)$/.exec(value);
        if (match && Number(match[1]) === current.id) {
          const s = Number(match[2]), e = Number(match[3]);
          if (typeof series?.seasons?.[s]?.episodes?.[e] === 'string') emit({ type: 'episode', s, e });
        }
      } else if (type === 'message') emit({ type: value });
      else if (type === 'error' && !current.ended) {
        sync.cancel();
        current.ended = true;
        clearTimeout(current.bufferTimer);
        preventSleep(false);
        emit({ type });
      }
      else if (type === 'shutdown') {
        sync.cancel();
        clearTimeout(current.bufferTimer);
        session = null;
        destroy();
        emit({ type: 'closed' });
      }
    }, ['deband=yes'], path.join(__dirname.replace('/app.asar/electron', '/app.asar.unpacked/electron'), 'shaders'));
    open = true;
    addon.setNext(Boolean(hasNext), episode, series ? JSON.stringify(series) : '');
    setPip(pip);
    if (!pip) enterFullScreen(win);
    for (const [message, keys] of Object.entries(KEYS))
      for (const key of keys) addon.command(['keybind', key, 'script-message kinoir ' + message]);
    for (const [key, step] of [['PGUP', -1], ['PGDWN', 1]])
      addon.command(['keybind', key, `script-message kinoir chapter-step ${current.id} ${step}`]);
    await ready;                     // the pieces it opens with; the player's own reads would block one by one
    if (session !== current) return false;
    addon.command(['loadfile', file, 'replace', '-1', loadOptions(file, title, start, estimated)], current.id);
    return true;
  } catch (error) {
    if (session !== current) return false;
    stop();
    throw error;
  }
}

// Playback fullscreen stays on the current display and avoids Spaces transitions.
let restoreWindowed = null;
function enterFullScreen(win) {
  if (win.isSimpleFullScreen()) return;
  restoreWindowed = win;
  win.setSimpleFullScreen(true);
}

// Without a place for the buttons they take the one macOS gives them, in the strip above a video that plays in the window.
function leaveFullScreen(win = restoreWindowed, buttons = BAR_BUTTONS) {
  restoreWindowed = null;
  if (!win || win.isDestroyed()) return;
  win.setSimpleFullScreen(false);
  win.setWindowButtonPosition(buttons);
  if (!buttons) restoreWindowed = win;
}

function hide() {
  session?.sync.close();
  clearTimeout(session?.bufferTimer);
  if (addon && session) addon.hide();
  preventSleep(false);
  session = null;
}

function stop(restore = true) {
  session?.sync.close();
  clearTimeout(session?.bufferTimer);
  session = null;
  if (restore) leaveFullScreen();
  return destroy();
}

// Make room on the right for Kinoir's subtitle panel (0 closes it).
function setRight(px) { if (session) addon.setRight(Math.max(0, Number(px) || 0)); }

// Leave mpv loaded while the parent window shows a break or the film conversation.
function cover(on) {
  if (!session) return;
  if (on && session.pip) setPip(false);
  if (on) addon.hide();
  else addon.reveal();
}

// Raw commands are only exposed to the renderer under KINOIR_MPV_LOG.
const command = args => {
  if (args[0] === '__info') return addon ? addon.info() : 'no module';
  if (!session) return;
  if (args[0] === '__snapshot') addon.snapshot(String(args[1]));
  else addon.command(args.map(String));
};

// The picture on screen, taken from the player itself, so a film that is only on Google Drive has one too.
async function frame() {
  const file = path.join(os.tmpdir(), `kinoir-frame-${randomUUID()}.jpg`);
  command(['screenshot-to-file', file, 'video']);
  try {
    for (let tries = 60; tries; tries--) {
      await delay(25);
      const bytes = await fs.promises.readFile(file).catch(() => null);
      if (bytes?.subarray(-2).toString('hex') !== 'ffd9') continue;       // not there, or still being written
      const image = require('electron').nativeImage.createFromBuffer(bytes);
      return image.resize({ width: Math.min(1920, image.getSize().width) }).toJPEG(85).toString('base64');
    }
    return null;
  } finally { void fs.promises.rm(file, { force: true }); }
}

function isPlaying(file, requestId) {
  return Boolean(session && !session.replacing && !session.ended && session.requestId === requestId && session.sync.file === file);
}

function addSubtitle(file, autoSync) { session?.sync.add(file, autoSync); }

module.exports = { BAR_BUTTONS, cover, frame, play, prepareReplacement, stop, hide, quote, loadOptions, setPip, togglePip: () => setPip(!session?.pip), setRight, isPlaying, addSubtitle, command, isOpen: () => Boolean(session) };
