/* Shared watch-progress and availability helpers. Episode ticks live on the
   episode objects (ep.watched) so they travel with library.json; runtimes are
   minutes on item.runtime (movies) and ep.runtime (episodes). */
import { state, store, saveLibrary } from './state.js';
import { FINISHED, nextEpisode } from './watchpos.js';
import { driveFileId } from './drive.js';
import { hasMissingLocalFile, hasMissingLocalMedia } from './local-media.js';

export const episodeAt = (item, s, e) => item?.seasons?.[s]?.episodes?.[e];

// Playable now: a local file that the server hasn't reported missing, or a Drive link.
export function isEpisodeAvailable(item, s, e) {
  const ep = episodeAt(item, s, e);
  if (!ep) return false;
  const local = (ep.localPath || ep.localAvailable) && !hasMissingLocalFile(`${item.id}/${s}/${e}`);
  return Boolean(local || driveFileId(ep.link));
}

export function isMovieAvailable(item) {
  return Boolean(((item.localPath || item.localAvailable) && !hasMissingLocalMedia(item.id)) ||
    driveFileId(item.link));
}

export function playbackPosition(item, log = state.watchLog.find(w => w.itemId === item.id)) {
  if (item.type === 'movie') return isMovieAvailable(item) ? { s: 0, e: 0 } : null;
  if (log && isEpisodeAvailable(item, log.s, log.e)) return { s: log.s, e: log.e };
  return nextEpisode(item, 0, -1, isEpisodeAvailable);
}

export function seasonAvailability(item, s) {
  const eps = item?.seasons?.[s]?.episodes || [];
  const available = eps.filter((_, e) => isEpisodeAvailable(item, s, e)).length;
  return { available, total: eps.length };
}

export const isEpisodeWatched = (item, s, e) => Boolean(episodeAt(item, s, e)?.watched);

export function setEpisodeWatched(item, s, e, watched = true) {
  const ep = episodeAt(item, s, e);
  if (!ep) return false;
  if (watched) ep.watched = true; else delete ep.watched;
  saveLibrary();
  return true;
}

// Ticks every episode before (s, e) in viewing order, plus (s, e) itself when inclusive.
export function markWatchedThrough(item, s, e, { inclusive = true } = {}) {
  (item.seasons || []).forEach((season, si) => (season.episodes || []).forEach((ep, ei) => {
    if (si < s || (si === s && (ei < e || (inclusive && ei === e)))) ep.watched = true;
  }));
  saveLibrary();
}

export function setSeasonWatched(item, s, watched = true) {
  for (const ep of item?.seasons?.[s]?.episodes || []) {
    if (watched) ep.watched = true; else delete ep.watched;
  }
  saveLibrary();
}

// Starting an episode means the one you were on before it is finished.
export function noteEpisodeStarted(item, s, e) {
  const prev = state.watchLog.find(w => w.itemId === item.id);
  if (!prev || (prev.s === s && prev.e === e)) return;
  const before = prev.s < s || (prev.s === s && prev.e < e);
  if (before && episodeAt(item, prev.s, prev.e)) episodeAt(item, prev.s, prev.e).watched = true;
}

/* What the user has seen of a title, for spoiler-safe AI context. */
export function progressSummary(item) {
  if (!item) return null;
  const log = state.watchLog.find(w => w.itemId === item.id) || null;
  if (item.type === 'movie') return { type: 'movie', watched: Boolean(item.watched), started: Boolean(log) };
  let watchedCount = 0, total = 0, furthest = null;
  (item.seasons || []).forEach((season, s) => (season.episodes || []).forEach((ep, e) => {
    total++;
    if (ep.watched) { watchedCount++; furthest = { s, e }; }
  }));
  return { type: 'show', watched: Boolean(item.watched), current: log ? { s: log.s, e: log.e } : null,
    furthestWatched: furthest, watchedCount, total };
}

export function formatRuntime(minutes) {
  const m = Math.round(Number(minutes) || 0);
  if (!m) return '';
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m} min`;
}

/* ---- playback position (watchLog entries carry optional pos/dur seconds) ---- */
const saveLog = () => store.set('watchLog', state.watchLog);

// Played to the end: tick it, then point Continue Watching at the next episode
// (or drop the title when there is nothing left to continue).
export function finishWatching(id, s = 0, e = 0) {
  const item = state.library.find(i => i.id === id);
  if (!item) return null;
  const next = item.type === 'show' ? nextEpisode(item, s, e, isEpisodeAvailable) : null;
  if (item.type === 'show') { if (episodeAt(item, s, e)) episodeAt(item, s, e).watched = true; }
  else item.watched = true;
  const log = state.watchLog.find(w => w.itemId === id);
  if (log && (log.s ?? 0) === s && (log.e ?? 0) === e) {
    if (next) Object.assign(log, { s: next.s, e: next.e, pos: undefined, dur: undefined, native: undefined });
    else state.watchLog = state.watchLog.filter(w => w !== log);
  }
  saveLibrary(); saveLog();
  return next;
}

export function saveWatchPosition(id, s, e, pos, dur) {
  const log = state.watchLog.find(w => w.itemId === id && (w.s ?? 0) === s && (w.e ?? 0) === e);
  if (!log || !(pos > 0)) return;
  if (dur > 0 && pos >= dur * FINISHED) { finishWatching(id, s, e); return; }
  log.pos = Math.floor(pos);
  if (dur > 0) log.dur = Math.floor(dur);
  delete log.native;
  saveLog();
}

// Pull IINA's saved positions into the log. Returns true when anything changed.
export async function syncNativePositions() {
  if (!window.kinoir?.nativePositions) return false;
  const rows = state.watchLog.map(log => {
    const item = state.library.find(i => i.id === log.itemId);
    const src = item?.type === 'show' ? episodeAt(item, log.s, log.e) : item;
    return { log, path: src?.localPath, dur: Math.round((Number(src?.runtime) || 0) * 60) };
  }).filter(r => r.path);
  if (!rows.length) return false;
  const got = await window.kinoir.nativePositions(rows.map(r => r.path)).catch(() => null);
  if (!got) return false;
  let changed = false;
  for (const { log, path, dur } of rows) {
    const pos = Math.floor(got[path] || 0);
    // Kinoir's own saved spot (embedded or in-app player) wins over an older IINA one.
    if (pos > 0 && pos !== log.pos && (!log.pos || log.native)) { Object.assign(log, { pos, dur: dur || log.dur, native: true }); changed = true; }
    // IINA forgets a file once it plays to the end, so a vanished entry clears our bar too.
    else if (!pos && log.native) { delete log.pos; delete log.dur; delete log.native; changed = true; }
  }
  if (changed) saveLog();
  return changed;
}
