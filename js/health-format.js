/* Missing episodes in words; the caller says what is available. */
import { episodeCode } from './format.js';

/* "1 to 3, 9, 13" */
export function ranges(numbers) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (sorted[i + 1] === sorted[i] + 1) i++;
    parts.push(start === sorted[i] ? `${start}` : `${start} to ${sorted[i]}`);
  }
  return parts.join(', ');
}

export function missingEpisodeSummary(item, isAvailable) {
  let total = 0, missing = 0;
  const lines = [];
  let whole = [];                                 // seasons in a row with nothing there share a line
  const flush = () => {
    if (whole.length) lines.push(`Season${whole.length > 1 ? 's' : ''} ${ranges(whole)}`);
    whole = [];
  };
  (item.seasons || []).forEach((season, s) => {
    const episodes = season.episodes || [];
    const gone = episodes.map((_, e) => e).filter(e => !isAvailable(item, s, e));
    total += episodes.length;
    missing += gone.length;
    if (!gone.length) return;
    const [number, first] = episodeCode(item, s, gone[0]).slice(1).split(' E').map(Number);
    if (gone.length === episodes.length && number) {
      if (whole.length && whole.at(-1) !== number - 1) flush();
      whole.push(number);
      return;
    }
    flush();
    const numbers = [first, ...gone.slice(1).map(e => Number(episodeCode(item, s, e).split(' E')[1]))];
    lines.push(!number && gone.length === episodes.length ? 'Specials'
      : `${number ? `Season ${number}` : 'Specials'}, episode${gone.length > 1 ? 's' : ''} ${ranges(numbers)}`);
  });
  flush();
  return { total, missing, lines };
}
