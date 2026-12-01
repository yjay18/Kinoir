/* Native <video> player for local files. The server transcodes/remuxes to HLS;
   Chromium (Electron) plays it via hls.js, Safari/WKWebView plays HLS natively.
   Embedded text subtitles are exposed as <track> elements (native CC menu). */

import { $ } from './dom.js';
import { state } from './state.js';
import { saveWatchPosition } from './progress.js';
import { resumeSeconds, formatClock } from './watchpos.js';

let hlsLib = null;
let currentHls = null;
let currentSessionBase = null;
let flushPosition = null;            // saves the open video's position; set per player

window.addEventListener('pagehide', () => flushPosition?.());

async function loadHls() {
  if (hlsLib) return hlsLib;
  const mod = await import('./vendor/hls.mjs');
  hlsLib = mod.default || mod.Hls;
  return hlsLib;
}

export function destroyLocalPlayer() {
  flushPosition?.();                 // the <video> is still in the page at this point
  flushPosition = null;
  if (currentHls) {
    try { currentHls.destroy(); } catch { /* already gone */ }
    currentHls = null;
  }
  if (currentSessionBase) {
    const base = currentSessionBase;
    currentSessionBase = null;
    fetch(base, { method: 'DELETE' }).catch(() => {});
  }
}

export async function initLocalPlayer(id, s = 0, e = 0) {
  const video = $('#local-video');
  if (!video) return;
  destroyLocalPlayer();
  const enc = encodeURIComponent(id);
  const base = `/hls/${enc}/${s}/${e}`;
  currentSessionBase = base;
  const src = `${base}/index.m3u8`;
  const status = t => { const el = $('#player-status'); if (el) el.textContent = t || ''; };
  status('Preparing stream…');
  video.addEventListener('playing', () => status(''), { once: true });
  video.addEventListener('canplay', () => status(''), { once: true });

  // subtitle tracks and the real length come from the probe
  let subs = [], fullDuration = 0;
  try {
    const info = await fetch(`/probe/${enc}/${s}/${e}`).then(r => r.json());
    if (info && info.ok) { subs = info.subs || []; fullDuration = info.duration || 0; }
  } catch { /* no subs */ }
  if (!video.isConnected) return;                      // left the player while probing

  // Resume where you left off. The stream is transcoded from the start, so the
  // saved spot may not exist yet: wait for it, and don't save positions until then.
  // shortcut: gives up after 45s on slow transcodes; start ffmpeg with -ss to resume instantly.
  const resume = resumeSeconds(state.watchLog.find(w => w.itemId === id), s, e);
  let resuming = resume > 0, lastSave = 0;
  if (resuming) {
    const trySeek = () => {
      const end = video.seekable.length ? video.seekable.end(video.seekable.length - 1) : 0;
      if (!resuming || end < resume) return;
      resuming = false;
      video.currentTime = resume;
      status('');
    };
    for (const type of ['loadedmetadata', 'durationchange', 'progress']) video.addEventListener(type, trySeek);
    video.addEventListener('playing', () => { if (resuming) status(`Resuming at ${formatClock(resume)}…`); });
    setTimeout(() => { if (resuming) { resuming = false; status(''); } }, 45000);
  }
  const save = () => {
    if (resuming || !video.isConnected) return;
    saveWatchPosition(id, s, e, video.currentTime,
      fullDuration || (Number.isFinite(video.duration) ? video.duration : 0));
  };
  flushPosition = save;
  video.addEventListener('pause', save);
  video.addEventListener('timeupdate', () => {
    if (Date.now() - lastSave < 5000) return;
    lastSave = Date.now(); save();
  });

  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = src;                                   // Safari / WKWebView native HLS
  } else {
    const Hls = await loadHls();
    if (Hls && Hls.isSupported()) {
      if (currentHls) {
        try { currentHls.destroy(); } catch { /* already gone */ }
        currentHls = null;
      }
      const hls = new Hls({ maxBufferLength: 30, enableWorker: true });
      currentHls = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, () => status(''));
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (data.fatal) status('Playback error: ' + (data.details || 'unknown') +
          ' — the file may use a codec ffmpeg could not transcode.');
      });
      hls.loadSource(src);
      hls.attachMedia(video);
    } else {
      video.src = src;                                 // last-ditch attempt
    }
  }

  for (const sub of subs) {
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = sub.lang || `Track ${sub.index}`;
    track.srclang = 'und';
    track.src = `/subs/${enc}/${s}/${e}/${sub.index}.vtt`;
    video.appendChild(track);
  }
  // show the first subtitle track by default
  video.addEventListener('loadedmetadata', () => {
    if (video.textTracks && video.textTracks[0]) video.textTracks[0].mode = 'showing';
  }, { once: true });

  video.play().catch(() => { /* autoplay may be blocked; user can hit play */ });
}
