/* Native <video> player for local files. The server transcodes/remuxes to HLS;
   Chromium (Electron) plays it via hls.js, Safari/WKWebView plays HLS natively.
   Embedded text subtitles are exposed as <track> elements (native CC menu). */

import { $ } from './dom.js';
import { state } from './state.js';
import { saveWatchPosition } from './progress.js';
import { resumeSeconds, formatClock } from './watchpos.js';

let hlsLib = null;
let flushPosition = null;            // saves the open video's position; set per player

window.addEventListener('pagehide', () => flushPosition?.());

async function loadHls() {
  if (hlsLib) return hlsLib;
  const mod = await import('./vendor/hls.mjs');
  hlsLib = mod.default || mod.Hls;
  return hlsLib;
}

let releasePlayer;

export function destroyLocalPlayer() {
  flushPosition?.();
  flushPosition = null;
  releasePlayer?.();
  releasePlayer = null;
}

export async function initLocalPlayer(id, s = 0, e = 0) {
  const video = $('#local-video');
  if (!video) return;
  destroyLocalPlayer();
  const key = `${encodeURIComponent(id)}/${s}/${e}`;
  const controller = new AbortController();
  const { signal } = controller;
  const status = $('#player-status');
  const panel = $('.air-controls');
  const quality = $('#air-quality');
  const seek = $('#air-position');
  const clock = $('#air-clock');
  const retry = $('#air-retry');
  let session, hls, watchdog, generation = 0, idle;
  let start = 0, position = resumeSeconds(state.watchLog.find(w => w.itemId === id), s, e);
  let ready = false, dragging = false, lastSave = 0;
  const message = (text, problem = false) => {
    status.textContent = text;
    retry.hidden = !problem;
    if (text) panel.closest('.player').classList.remove('idle');
  };
  const dispose = () => {
    generation++;
    ready = false;
    clearTimeout(watchdog);
    hls?.destroy();
    hls = null;
    video.removeAttribute('src');
    video.load();
    if (session) fetch(session, { method: 'DELETE' }).catch(() => {});
    session = null;
  };
  releasePlayer = () => {
    controller.abort();
    clearTimeout(idle);
    dispose();
    fetch('/hls/' + key, { method: 'DELETE' }).catch(() => {});
  };
  message('Checking source…');
  const info = await fetch('/probe/' + key, { signal }).then(r => r.json()).catch(() => null);
  if (signal.aborted) return;
  if (!info?.ok) {
    message('Can’t open the source. Check the file or Drive connection.', true);
    retry.onclick = () => initLocalPlayer(id, s, e);
    return;
  }
  const duration = info.duration || 0;
  const size = info.width && info.height ? `${info.width} × ${info.height}` : '';
  $('#air-source').textContent = [size, info.hdr && 'HDR ' + info.hdr].filter(Boolean).join(' · ');
  quality.replaceChildren(new Option('Source resolution', '0'),
    ...(info.qualities || []).map(h => new Option(h + 'p', String(h))));
  quality.hidden = quality.options.length < 2;
  seek.hidden = !duration;
  seek.max = String(duration);
  panel.hidden = false;
  const save = flushPosition = () => {
    if (ready && !signal.aborted) saveWatchPosition(id, s, e, position, duration || video.duration);
  };
  const show = () => {
    clearTimeout(idle);
    panel.closest('.player').classList.remove('idle');
    if (!video.paused) idle = setTimeout(() => {
      if (!dragging && !status.textContent && !panel.matches(':hover, :focus-within') && !video.paused)
        panel.closest('.player')?.classList.add('idle');
    }, 3500);
  };
  for (const event of ['pointermove', 'pointerdown', 'keydown', 'focusin'])
    panel.closest('.player').addEventListener(event, show, { signal });
  const display = t => {
    clock.textContent = formatClock(t) + (duration ? ' / ' + formatClock(duration) : '');
    if (!dragging) seek.value = String(t);
  };
  const wait = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => message('Playback stalled. Retry or select a lower resolution.', true), 12000);
  };
  const startStream = async (target, autoplay = true) => {
    const subtitle = Array.from(video.textTracks).findIndex(track => track.mode === 'showing');
    dispose();
    const rev = generation;
    start = position = Math.max(0, Math.floor(duration ? Math.min(target, duration - 1) : 0));
    display(start);
    const token = crypto.getRandomValues(new Uint32Array(2)).join('-');
    session = `/hls/${key}/${quality.value}/${start}-${token}`;
    const src = session + '/index.m3u8';
    message(start ? `Opening at ${formatClock(start)}…` : 'Preparing stream…');
    wait();
    video.replaceChildren();
    for (const [index, sub] of (info.subs || []).entries()) {
      const track = document.createElement('track');
      track.kind = 'subtitles';
      track.label = sub.lang || `Track ${sub.index}`;
      track.srclang = 'und';
      track.default = index === (rev === 1 ? 0 : subtitle);
      track.onload = () => {
        if (!start || rev !== generation) return;
        for (const cue of Array.from(track.track.cues || [])) {
          if (cue.endTime <= start) track.track.removeCue(cue);
          else { cue.startTime = Math.max(0, cue.startTime - start); cue.endTime -= start; }
        }
      };
      track.src = `/subs/${key}/${sub.index}.vtt`;
      video.appendChild(track);
    }
    video.autoplay = autoplay;
    try {
      // Chromium advertises native HLS but can jump to the growing playlist's
      // live edge on a seek. Use MSE when available and native HLS on WebKit.
      const native = video.canPlayType('application/vnd.apple.mpegurl');
      const Hls = native && navigator.vendor === 'Apple Computer, Inc.' ? null : await loadHls();
      if (rev !== generation) return;
      if (!Hls?.isSupported() && native) video.src = src;
      else {
        if (!Hls?.isSupported()) throw new Error('Unsupported player');
        hls = new Hls({ maxBufferLength: 30, enableWorker: true, startPosition: 0, lowLatencyMode: false,
          liveSyncDurationCount: 86400, initialLiveManifestSize: 1 });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (rev === generation && data.fatal) message('Stream interrupted. Retry this position.', true);
        });
        hls.loadSource(src);
        hls.attachMedia(video);
      }
      if (autoplay) video.play().catch(() => {});
    } catch { if (rev === generation) message('Couldn’t load the stream.', true); }
  };
  const on = (name, fn) => video.addEventListener(name, fn, { signal });
  on('loadedmetadata', () => {
    // Safari can join a growing EVENT playlist at its live edge.
    if (!hls && video.currentTime > .5) video.currentTime = 0;
  });
  const playable = () => {
    if (video.readyState < 2) return;
    ready = true;
    clearTimeout(watchdog);
    message('');
    show();
  };
  on('playing', playable);
  on('canplay', playable);
  on('waiting', () => {
    if (!ready) return;
    message('Buffering…');
    wait();
  });
  on('error', () => { if (video.error) message('Can’t play this stream.', true); });
  on('timeupdate', () => {
    if (!ready) return;
    position = start + video.currentTime;
    if (!dragging) display(position);
    if (Date.now() - lastSave > 5000) { lastSave = Date.now(); save(); }
  });
  on('pause', () => { show(); save(); });
  retry.onclick = () => startStream(position);
  quality.onchange = () => startStream(position, !video.paused || !ready);
  seek.oninput = () => { dragging = true; display(Number(seek.value)); };
  seek.onchange = () => {
    dragging = false;
    const t = Number(seek.value) - start;
    if (ready && video.seekable.length && t >= video.seekable.start(0) && t <= video.seekable.end(video.seekable.length - 1))
      video.currentTime = t;
    else startStream(Number(seek.value), !video.paused || !ready);
  };
  await startStream(position);
}
