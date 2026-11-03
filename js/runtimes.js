/* Fill runtime metadata slowly, without involving read-only Air viewers. */
import { state, saveLibrary, isAirClient } from './state.js';
import { isMovieAvailable } from './progress.js';
import { refreshLocalAvailability, hasMissingLocalMedia } from './local-media.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const showRuntimes = new Map();
const attemptedMovies = new Set();
let started = false;

export async function startRuntimeWorker() {
  if (isAirClient || started) return;
  started = true;
  await sleep(12000);
  let updates = 0;
  try {
    await refreshLocalAvailability({ force: true });
    for (const item of state.library) {
      // Probes read media files; keep the disk free for in-app playback.
      while (state.view?.name === 'player') await sleep(5000);
      let changed = false;
      try {
        if (item.type === 'show' && item.tvmazeId &&
            item.seasons?.some(s => s.episodes?.some(ep => !ep.runtime))) {
          const id = String(item.tvmazeId);
          if (!showRuntimes.has(id)) {
            // Cache failures too, so a duplicate title never repeats a failed request.
            showRuntimes.set(id, null);
            const response = await fetch(`https://api.tvmaze.com/shows/${encodeURIComponent(id)}/episodes`,
              { signal: AbortSignal.timeout(8000) });
            if (!response.ok) throw new Error('runtime lookup failed');
            const episodes = await response.json();
            showRuntimes.set(id, new Map(episodes.filter(ep => ep.runtime > 0)
              .map(ep => [`${ep.season}:${ep.number}`, ep.runtime])));
          }
          const runtimes = showRuntimes.get(id);
          if (runtimes && state.library.includes(item) && String(item.tvmazeId) === id) {
            for (const season of item.seasons || []) for (const ep of season.episodes || []) {
              const minutes = runtimes.get(`${ep.season}:${ep.number}`);
              if (!ep.runtime && minutes) { ep.runtime = minutes; changed = true; }
            }
          }
        } else if (item.type === 'movie' && item.localPath && !item.runtime &&
            isMovieAvailable(item) && !hasMissingLocalMedia(item.id)) {
          const key = `${item.id}:${item.localPath}`;
          if (attemptedMovies.has(key)) continue;
          attemptedMovies.add(key);
          const file = item.localPath;
          const response = await fetch('/api/runtime', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: item.id }), signal: AbortSignal.timeout(7000)
          });
          if (!response.ok) throw new Error('runtime probe failed');
          const result = await response.json();
          if (result.ok && Number.isFinite(result.minutes) && result.minutes > 0 &&
              state.library.includes(item) && item.localPath === file && !item.runtime) {
            item.runtime = result.minutes;
            changed = true;
          }
        } else continue;
      } catch { /* A failed lookup stays quiet and is not retried this session. */ }
      if (changed && ++updates >= 5) { saveLibrary(); updates = 0; }
      await sleep(1500);
    }
  } catch { /* Background metadata must never interrupt browsing. */ }
  finally { if (updates) saveLibrary(); }
}
