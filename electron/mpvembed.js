/* Embedded mpv: plays a local file inside the Kinoir window through the native
   module built by scripts/build-mpv-embed.sh. Anything that goes wrong here
   throws, and the caller falls back to IINA and then the in-app player. */
const fs = require('fs');
const path = require('path');
const { once } = require('events');
const { isDrivePath } = require('./drive');

const TOP_INSET = 0;             // the video fills the window; its own controls carry Back and the title
const KEYS = {                   // keys mpv would otherwise handle itself -> messages back to Kinoir
  back: ['ESC', 'q', 'Q', 'BS', 'CLOSE_WIN'],
  next: ['n', 'N'],
  fullscreen: ['f', 'MBTN_LEFT_DBL'],
  pip: ['p', 'P'],
  subs: ['S']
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

// Drive online-only files arrive in bursts and mpv reads a local path only ~1 s ahead, so each slow fetch stuttered: read far ahead into memory.
const DRIVE_CACHE = 'cache=yes,demuxer-max-bytes=512MiB,demuxer-max-back-bytes=64MiB,cache-pause-wait=2';
function loadOptions(file, title, start) {
  return [title && `force-media-title=${quote(title)}`, start > 0 && `start=${Math.floor(start)}`, isDrivePath(file) && DRIVE_CACHE]
    .filter(Boolean).join(',');
}

let session = null;               // { win, onEvent, pip } while a video is open
let open = false;                 // an mpv instance exists, possibly hidden between episodes

// Picture-in-picture: the video floats above everything and Kinoir gets its window back.
function setPip(on) {
  if (!session || session.pip === on) return;
  session.pip = on;
  addon.pip(on);
  addon.command(['set', 'window-dragging', on ? 'yes' : 'no']);
  if (on) leaveFullScreen(); else enterFullScreen(session.win);
  session.onEvent({ type: 'pip', value: on });
}

// onEvent({ type: 'time'|'duration'|'eof'|'back'|'next'|'subs'|'pip'|'error'|'closed', value? })
async function play(win, file, { title = '', start = 0, pip = false, hasNext = false } = {}, packsRoot, onEvent) {
  if (process.platform !== 'darwin' || !load()) throw new Error('embedded player is not built');
  if (!fs.existsSync(file)) throw new Error('file not found');
  const libs = libPaths(packsRoot);
  if (!libs.length) throw new Error('mpv is not installed');
  let refull = false;
  if (!pip && !open && win.isFullScreen()) {
    const left = once(win, 'leave-full-screen');
    win.setFullScreen(false);                       // mpv's window must be born beside a windowed Kinoir
    await left;
    refull = true;
  }
  if (!pip && open) enterFullScreen(win);
  let lastTime = 0;
  try {
    addon.start(libs, win.getNativeWindowHandle(), TOP_INSET, (type, value) => {
      if (type === 'attached') {
        if (session && !session.pip) { if (refull) win.setFullScreen(true); else enterFullScreen(win); }
      } else if (type === 'time-pos') {
        if (Date.now() - lastTime < 1000 || !(value >= 0)) return;      // once a second is plenty
        lastTime = Date.now();
        onEvent({ type: 'time', value });
      } else if (type === 'duration') onEvent({ type, value });
      else if (type === 'eof-reached') { if (value) onEvent({ type: 'eof' }); }
      else if (type === 'message' && value === 'pip') setPip(!session?.pip);
      else if (type === 'message' && value === 'fullscreen') {
        if (session?.pip) setPip(false);            // double-click the mini-player to come back
        else { restoreWindowed = null; win.setFullScreen(!win.isFullScreen()); }
      }
      else if (type === 'message') onEvent({ type: value });
      else if (type === 'error') onEvent({ type });
      else if (type === 'shutdown') { open = false; onEvent({ type: 'closed' }); }
    }, ['deband=yes']);             // smooths colour banding in low-bitrate encodes
  } catch (err) {
    if (refull) win.setFullScreen(true);
    throw err;
  }
  open = true;
  addon.setNext(Boolean(hasNext));
  session = { win, onEvent, pip: Boolean(session?.pip) };   // a new title reuses an open mini-player
  setPip(pip);
  for (const [message, keys] of Object.entries(KEYS))
    for (const key of keys) addon.command(['keybind', key, `script-message kinoir ${message}`]);
  addon.command(['set', 'pause', 'no']);             // keep-open leaves the previous episode paused at EOF
  addon.command(['loadfile', file, 'replace', '-1', loadOptions(file, title, start)]);
}

// Playback opens fullscreen; leaving the player puts the window back how it was.
let restoreWindowed = null;
function enterFullScreen(win) {
  if (win.isFullScreen()) return;
  restoreWindowed = win;
  win.setFullScreen(true);
}

function leaveFullScreen() {
  if (restoreWindowed && !restoreWindowed.isDestroyed()) restoreWindowed.setFullScreen(false);
  restoreWindowed = null;
}

function hide() {
  if (addon && session) addon.hide();
  session = null;
}

function stop(restore = true) {
  if (addon) addon.stop();
  open = false;
  session = null;
  if (restore) leaveFullScreen();             // not between episodes: those stay fullscreen
}

// Make room on the right for Kinoir's subtitle panel (0 closes it).
function setRight(px) { if (session) addon.setRight(Math.max(0, Number(px) || 0)); }

// Debugging aid (only reachable when KINOIR_MPV_LOG is set): raw mpv commands, or a PNG of the controls.
const command = args => {
  if (args[0] === '__info') return addon ? addon.info() : 'no module';
  if (!session) return;
  if (args[0] === '__snapshot') addon.snapshot(String(args[1]));
  else addon.command(args.map(String));
};

function addSubtitle(file) { if (session) addon.command(['sub-add', file, 'select']); }

module.exports = { play, stop, hide, quote, loadOptions, setPip, togglePip: () => setPip(!session?.pip), setRight, addSubtitle, command, isOpen: () => Boolean(session) };
