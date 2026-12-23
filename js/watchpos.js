/* Pure playback-position helpers; no app state or side effects.
   A watchLog entry is {itemId, s, e, ts, pos?, dur?, byte?} with pos/dur in seconds and
   byte the place in the file, so a file on Google Drive can be fetched from there. */

export const FINISHED = 0.92;        // past this the credits are rolling: count it as watched
export const PLAYBACK_STALL_MS = 20000;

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

// Synopsis text covers the whole episode, including its ending. Never include the resume episode.
export function recapSources(item, log) {
  if (item?.type !== 'show' || !Number.isSafeInteger(log?.s) || !Number.isSafeInteger(log?.e) ||
      !item.seasons?.[log.s]?.episodes?.[log.e]) return [];
  const sources = [];
  for (let s = 0; s <= log.s; s++) {
    for (const [e,ep] of (item.seasons[s]?.episodes || []).entries()) {
      if (s === log.s && e >= log.e) break;
      if (ep.watched && typeof ep.subtitle === 'string' && ep.subtitle.trim())
        sources.push({s,e,synopsis:ep.subtitle.trim().slice(0,800)});
    }
  }
  return sources;
}
