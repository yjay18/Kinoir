/* Pure missing-episode summaries; availability is supplied by the caller. */
import { episodeCode } from './format.js';

export function compactEpisodes(numbers) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const ranges = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++;
    ranges.push(start === sorted[i] ? `E${start}` : `E${start}–E${sorted[i]}`);
  }
  return ranges.join(', ');
}

export function missingEpisodeSummary(item, isAvailable) {
  let total = 0, available = 0;
  const seasons = [];
  (item.seasons || []).forEach((season, s) => {
    const episodes = season.episodes || [];
    const missing = [];
    episodes.forEach((_, e) => {
      total++;
      if (isAvailable(item, s, e)) available++;
      else missing.push(e);
    });
    if (!missing.length) return;
    const seasonCode = episodeCode(item, s, missing[0], ' ').split(' ')[0];
    const numbers = missing.map(e => Number(episodeCode(item, s, e, ' ').split(' E')[1]));
    const whole = missing.length === episodes.length;
    seasons.push({ number: Number(seasonCode.slice(1)), whole,
      label: whole ? seasonCode : `${seasonCode} ${compactEpisodes(numbers)}` });
  });
  return { total, available, missing: total - available, seasons,
    label: joinSeasons(seasons) };
}

// Runs of wholly missing seasons collapse to "S1–S23" so long shows stay one line.
function joinSeasons(seasons) {
  const parts = [];
  for (let i = 0; i < seasons.length; i++) {
    const start = seasons[i];
    if (!start.whole) { parts.push(start.label); continue; }
    while (seasons[i + 1]?.whole && seasons[i + 1].number === seasons[i].number + 1) i++;
    parts.push(seasons[i] === start ? start.label : `${start.label}–${seasons[i].label}`);
  }
  return parts.join(' · ');
}
