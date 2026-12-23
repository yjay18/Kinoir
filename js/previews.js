/* Cached clips stay playable after the movie is moved. Only an explicit Preview
   action can start playback or ask Drive for an online-only source. */
import { state, isAirClient } from './state.js';
import { isMountedDrive } from './drive.js';
import { hasMissingLocalMedia, hasLocalDownload, refreshLocalAvailability } from './local-media.js';

const versions = new Map();
const inflight = new Map();
let currentVersion;
const firstPath = item => item.localPath ||
  item.seasons?.flatMap(s => s.episodes || []).find(ep => ep.localPath)?.localPath;

export async function previewServiceReady() {
  return fetch('/api/preview/status', {cache:'no-store'})
    .then(async r => r.ok && (await r.json()).version >= 3).catch(() => false);
}

export async function loadPreviewManifest() {
  let entries;
  try {
    const api = await fetch('/api/preview/list', {cache:'no-store'});
    if (api.ok) {
      const data = await api.json();
      currentVersion = data.version;
      entries = data.entries;
    }
  } catch { /* static host */ }
  if (!Array.isArray(entries)) {
    try {
      const r = await fetch('library/previews.jsonl', {cache:'no-store'});
      if (!r.ok) return;
      entries = (await r.text()).split(/\r?\n/).flatMap(line => {
        try { return [JSON.parse(line)]; } catch { return []; }
      });
    } catch { return; }
  }
  versions.clear();
  for (const entry of entries) {
    if (/^[\w-]+$/.test(entry?.id || '') && entry.file === `previews/${entry.id}.mp4`)
      versions.set(entry.id, Number(entry.version) || 2);
  }
}

export function hydratePreviews(root, onlyId) {
  for (const button of root.querySelectorAll('[data-preview]')) {
    const id = button.dataset.preview;
    const item = state.library.find(i => i.id === id);
    button.hidden = !versions.has(id) && (isAirClient || !item || !firstPath(item) ||
      (hasMissingLocalMedia(id) && !hasLocalDownload(id)));
  }
  for (const slot of root.querySelectorAll('[data-still]')) {
    const id = slot.dataset.still;
    if ((onlyId && onlyId !== id) || !versions.has(id) || (slot.firstChild && !onlyId)) continue;
    const image = new Image();
    image.alt = '';
    image.loading = slot.closest('.hero') ? 'eager' : 'lazy';
    image.addEventListener('load', () => slot.parentElement?.classList.add('still-ready'));
    image.dataset.removeOnError = '';
    image.src = '/api/preview/still/' + encodeURIComponent(id) + '?v=' + versions.get(id);
    slot.replaceChildren(image);
  }
}

async function prepare(id, background) {
  if (inflight.has(id)) return inflight.get(id);
  const job = fetch('/api/preview/build', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({id, allowCloud:!background, upgrade:background})
  }).then(async r => {
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || 'Could not generate preview');
    versions.set(id, data.version);
    if (!data.cached) hydratePreviews(document,id);
  }).finally(() => inflight.delete(id));
  inflight.set(id,job);
  return job;
}

export async function previewUrl(id) {
  if (!versions.has(id)) {
    if (isAirClient) throw new Error('No preview on this Mac');
    await prepare(id,false);
  }
  return `/library/previews/${encodeURIComponent(id)}.mp4`;
}

let warming = false;
export async function startPreviewWorker() {
  if (isAirClient || warming || !currentVersion) return;
  warming = true;
  try {
    await refreshLocalAvailability();
    // Limit automatic work to three downloaded titles. Legacy clips stay
    // playable immediately, including while a replacement is being made.
    const recent = state.watchLog.map(w => state.library.find(item => item.id === w.itemId));
    const local = [...new Set([...recent,...state.library])].filter(item =>
      item && firstPath(item) && (versions.get(item.id) || 0) < currentVersion);
    const states = await window.kinoir?.driveState?.(local.map(firstPath)).catch(() => null) || {};
    const candidates = local.filter(item => {
      const file = firstPath(item);
      return isMountedDrive(file) ? states[file] === 'local' : hasLocalDownload(item.id);
    });
    for (const item of candidates.slice(0,3)) {
      if (state.view.name === 'player') break;
      await prepare(item.id,true).catch(() => {});
    }
  } finally { warming = false; }
}
