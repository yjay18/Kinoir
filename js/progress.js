/* Shared watch-progress and availability helpers. Episode ticks live on the
   episode objects (ep.watched) so they travel with library.json; runtimes are
   minutes on item.runtime (movies) and ep.runtime (episodes). */
import { state, saveLibrary } from './state.js';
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
