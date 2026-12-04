/* Pure playback-position helpers; no app state or side effects.
   A watchLog entry is {itemId, s, e, ts, pos?, dur?} with pos/dur in seconds. */

export const FINISHED = 0.92;        // past this the credits are rolling: count it as watched
export const PLAYBACK_STALL_MS = 12000;

// Seconds to resume from, or 0 to start over (too early, finished, or another episode).
export function resumeSeconds(log, s = 0, e = 0) {
  if (!log || (log.s ?? 0) !== s || (log.e ?? 0) !== e) return 0;
  const pos = +log.pos || 0, dur = +log.dur || 0;
  return pos >= 30 && (!dur || pos < dur * FINISHED) ? pos : 0;
}

// 0..1 for a progress bar, or 0 when the position or length is unknown.
export function watchFraction(log) {
  const pos = +log?.pos || 0, dur = +log?.dur || 0;
  return pos > 0 && dur > 0 ? Math.min(1, pos / dur) : 0;
}

export function formatClock(seconds) {
  const t = Math.max(0, Math.floor(+seconds || 0));
  const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function timeLeftLabel(log) {
  if (!watchFraction(log)) return '';
  const min = Math.max(1, Math.round((log.dur - log.pos) / 60));
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m left` : `${min} min left`;
}

// The next episode in viewing order that `available(item, s, e)` accepts, or null.
export function nextEpisode(item, s, e, available = () => true) {
  const seasons = item?.seasons || [];
  for (let si = s; si < seasons.length; si++) {
    const eps = seasons[si].episodes || [];
    for (let ei = si === s ? e + 1 : 0; ei < eps.length; ei++)
      if (available(item, si, ei)) return { s: si, e: ei };
  }
  return null;
}
