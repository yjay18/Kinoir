/* Google Drive files on the Mac: stream state hint and download-with-progress
   button on the detail page. "Download" makes Drive keep the file on disk in
   place (electron/drive.js), so the existing Play button then starts instantly.
   State lives in module maps so re-renders keep showing live progress. */

import { state, isAirClient, saveLibrary } from './state.js';
import { driveFileId } from './drive.js';
import { esc } from './dom.js';
import { hasMissingLocalFile, hasMissingLocalMedia, refreshLocalAvailability } from './local-media.js';

const jobs = new Map();          // path -> latest job from the main process
const fileStates = new Map();    // path -> 'online' | 'local'
let listening = false;

const DRIVE_RE = /\/Library\/CloudStorage\/GoogleDrive-[^/]+\//;
const ACTIVE = new Set(['queued', 'downloading']);

function selectedSeason(item) {
  if (state.view.season !== undefined) return +state.view.season || 0;
  return state.watchLog.find(w => w.itemId === item.id)?.s || 0;
}

// The Drive files this page offers: the movie, or the season currently shown.
function drivePaths(item) {
  const paths = item.type === 'movie' ? [item.localPath]
    : (item.seasons?.[selectedSeason(item)]?.episodes || []).map(ep => ep.localPath);
  return paths.filter(p => p && DRIVE_RE.test(p));
}

const available = () => !isAirClient && Boolean(window.kinoir?.driveDownload);

function fmtBytes(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}

function viewFor(item) {
  const paths = drivePaths(item);
  if (!paths.some(p => fileStates.has(p) || jobs.has(p))) return { mode: 'none', html: '' };
  const isShow = item.type === 'show';
  const active = paths.map(p => jobs.get(p)).filter(job => job && ACTIVE.has(job.state));
  if (active.length) {
    const job = active.find(j => j.state === 'downloading') || active[0];
    const pct = Math.round((job.pct || 0) * 100);
    const label = (job.state === 'queued' ? 'Waiting…'
      : `${pct}% · ${fmtBytes(job.done)} of ${fmtBytes(job.total)}${job.speed ? ` · ${fmtBytes(job.speed)}/s` : ''}`) +
      (active.length > 1 ? ` · ${active.length - 1} more queued` : '');
    return { mode: 'progress', pct: job.pct || 0, label, html: `
      <span class="drive-progress" role="progressbar" aria-label="Downloading from Google Drive"
        aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
        <span class="drive-bar"><span class="drive-fill" style="transform:scaleX(${job.pct || 0})"></span></span>
        <span class="drive-label">${esc(label)}</span>
      </span>
      <button class="pill-btn focusable" data-drive-cancel>Cancel</button>` };
  }
  const online = paths.filter(p => fileStates.get(p) === 'online');
  const error = paths.map(p => jobs.get(p)).find(job => job?.state === 'error')?.error;
  if (!online.length) return { mode: 'done', html: `<span class="badge drive-done">✓ Downloaded</span>
    <span class="drive-hint">Play starts instantly</span>` };
  return { mode: 'online', html: `
    <button class="pill-btn focusable" data-drive-start>${isShow ? 'Download season' : 'Download'}</button>
    <span class="drive-hint">☁ ${isShow && online.length > 1 ? `${online.length} episodes stream` : 'Streams'} from Drive</span>
    ${error ? `<span class="drive-error" role="alert">${esc(error)}</span>` : ''}` };
}

function update(el, item) {
  const view = viewFor(item);
  if (view.mode === 'progress' && el.dataset.mode === 'progress') {
    // Patch in place so the bar animates smoothly between events.
    el.querySelector('.drive-fill').style.transform = `scaleX(${view.pct})`;
    el.querySelector('.drive-label').textContent = view.label;
    el.querySelector('.drive-progress').setAttribute('aria-valuenow', Math.round(view.pct * 100));
    return;
  }
  const hadFocus = el.contains(document.activeElement);
  el.dataset.mode = view.mode;
  el.innerHTML = view.html;
  el.hidden = view.mode === 'none';
  if (hadFocus) el.querySelector('button')?.focus({ preventScroll: true });
}

function listen() {
  if (listening) return;
  listening = true;
  window.kinoir.onDriveProgress(job => {
    jobs.set(job.path, job);
    if (job.state === 'done') fileStates.set(job.path, 'local');
    const el = document.querySelector('[data-drive-dl]');
    const item = el && state.library.find(i => i.id === el.dataset.driveDl);
    if (item) update(el, item);
  });
  window.kinoir.driveDownloads().then(list => list.forEach(job => jobs.set(job.path, job))).catch(() => {});
}

export function downloadButtonHtml(item) {
  if (!available() || !drivePaths(item).length) return '';
  return `<span class="drive-dl" data-drive-dl="${esc(item.id)}" hidden></span>`;
}

export function bindDownload(root, item) {
  const el = root.querySelector('[data-drive-dl]');
  if (!el || !available()) return;
  listen();
  update(el, item);
  window.kinoir.driveState(drivePaths(item)).then(states => {
    for (const [p, s] of Object.entries(states)) fileStates.set(p, s);
    if (el.isConnected) update(el, item);
  }).catch(() => {});
  el.onclick = e => {
    // Progress events (sent before these calls return) update the page.
    const paths = drivePaths(item);
    if (e.target.closest('[data-drive-cancel]')) window.kinoir.driveCancel(paths);
    else if (e.target.closest('[data-drive-start]'))
      window.kinoir.driveDownload(paths.filter(p => fileStates.get(p) === 'online'));
  };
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
