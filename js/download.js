/* Downloading a title's Google Drive files, from the title page. Drive then keeps the file on
   disk in place (electron/drive.js), so the same Play button starts at once.
   State lives in module maps, so a page drawn again keeps showing live progress. */

import { state, isAirClient, saveLibrary } from './state.js';
import { driveFileId, isMountedDrive } from './drive.js';
import { $ } from './dom.js';
import { hasMissingLocalFile, hasMissingLocalMedia, refreshLocalAvailability } from './local-media.js';

const jobs = new Map();          // path -> latest job from the main process
const fileStates = new Map();    // path -> 'online' | 'local'
let listening = false;

const ACTIVE = new Set(['queued', 'downloading']);

function selectedSeason(item) {
  if (state.view.season !== undefined) return +state.view.season || 0;
  return state.watchLog.find(w => w.itemId === item.id)?.s || 0;
}

// The Drive files this page offers: the movie, or the season currently shown.
function drivePaths(item) {
  const paths = item.type === 'movie' ? [item.localPath]
    : (item.seasons?.[selectedSeason(item)]?.episodes || []).map(ep => ep.localPath);
  return paths.filter(p => p && isMountedDrive(p));
}

const available = () => !isAirClient && Boolean(window.kinoir?.driveDownload);

function fmtBytes(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  return `${Math.round(n / 1e6)} MB`;
}

/* The one download worth showing for this page: running, then waiting, then failed. */
function statusOf(all) {
  const active = all.filter(job => ACTIVE.has(job.state));
  const job = active.find(j => j.state === 'downloading') || active[0] || all.find(j => j.state === 'error');
  if (!job) return null;
  if (job.state === 'error') return { name: 'Download failed', detail: job.error, action: 'start', label: 'Try again' };
  const size = job.total ? `${fmtBytes(job.done)} of ${fmtBytes(job.total)}` : '';
  return { name: job.state === 'queued' ? 'Waiting to download' : `${Math.round(job.pct * 100)}% downloaded`,
    detail: [size, active.length > 1 && `${active.length - 1} more`].filter(Boolean).join(', '), action: 'cancel', label: 'Cancel' };
}

function sync(item) {
  const paths = drivePaths(item), status = statusOf(paths.map(p => jobs.get(p)).filter(Boolean));
  const el = $('#view [data-drive-dl]'), offer = $('#title-menu [data-drive-start]');
  if (offer) offer.hidden = Boolean(status) || !paths.some(p => fileStates.get(p) === 'online');
  if (!el) return;
  el.hidden = !status;
  if (!status) return;
  $('b', el).textContent = status.name;
  $('small', el).textContent = status.detail;
  const button = $('button', el);
  button.textContent = status.label;
  button.toggleAttribute('data-drive-cancel', status.action === 'cancel');
  button.toggleAttribute('data-drive-start', status.action === 'start');
}

function listen() {
  if (listening) return;
  listening = true;
  window.kinoir.onDriveProgress(job => {
    jobs.set(job.path, job);
    if (job.state === 'done') fileStates.set(job.path, 'local');
    const item = state.view.name === 'detail' && state.library.find(i => i.id === state.view.id);
    if (item) sync(item);
  });
  window.kinoir.driveDownloads().then(list => list.forEach(job => jobs.set(job.path, job))).catch(() => {});
}

export const downloadHtml = item => available() && drivePaths(item).length
  ? '<span class="download" data-drive-dl hidden><span><b></b><small></small></span><button class="focusable"></button></span>' : '';

// Progress events (sent before these calls return) update the page.
export const startDownload = item => window.kinoir.driveDownload(drivePaths(item).filter(p => fileStates.get(p) === 'online'));
export const cancelDownload = item => window.kinoir.driveCancel(drivePaths(item));

export function showDownload(item) {
  if (!available()) return;
  listen();
  sync(item);
  window.kinoir.driveState(drivePaths(item)).then(states => {
    for (const [p, s] of Object.entries(states)) fileStates.set(p, s);
    if (state.view.id === item.id) sync(item);
  }).catch(() => {});
}

/* Titles added by Drive link play through Google's web player, which asks for a
   sign-in inside the app. When Drive for desktop already has the file on this Mac,
   point the title at that copy so Play streams it locally instead.
   Resolves the number of titles/episodes that gained a local copy. */
export async function attachDriveCopies() {
  if (isAirClient || !window.kinoir?.driveResolve) return 0;
  // Also relink files that were moved off the Mac (e.g. into the synced Drive folder).
  await refreshLocalAvailability({ force: true });
  const targets = [];
  for (const item of state.library) {
    if (item.type === 'movie' && driveFileId(item.link) &&
        (!item.localPath || hasMissingLocalMedia(item.id))) targets.push(item);
    (item.seasons || []).forEach((season, s) => (season.episodes || []).forEach((ep, e) => {
      if (driveFileId(ep.link) && (!ep.localPath || hasMissingLocalFile(`${item.id}/${s}/${e}`)))
        targets.push(ep);
    }));
  }
  if (!targets.length) return 0;
  const found = await window.kinoir.driveResolve([...new Set(targets.map(t => driveFileId(t.link)))]).catch(() => ({}));
  let attached = 0;
  for (const t of targets) {
    const p = found?.[driveFileId(t.link)];
    if (p) { t.localPath = p; attached++; }
  }
  if (attached) { saveLibrary(); void refreshLocalAvailability({ force: true }); }
  return attached;
}
