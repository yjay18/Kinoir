import { resumeSeconds } from './watchpos.js';
/* ================= Date / meta formatting ================= */

export function formatDate(date) {
  const s = String(date || '').trim();
  if (!s) return '';
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
}

export function formatShowDates(item) {
  if (item?.dates) return item.dates;
  const start = item?.premiered || '';
  const end = item?.ended || '';
  if (start && end) return `${formatDate(start)} - ${formatDate(end)}`;
  if (start && item?.status && !/ended/i.test(item.status))
    return `${formatDate(start)} - ${item.status}`;
  return start ? formatDate(start) : '';
}

// The library file keeps dates as "02/12/2013 - Running". On screen they are written out.
export const writtenDates = text => text
  .replace(/(\d{2})\/(\d{2})\/(\d{4})/g, (_, d, m, y) =>
    new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }))
  .replace(/ - Running$/, ', still running').replace(/ - To Be Determined$/, '').replace(' - ', ' to ');

// Season and episode numbers are kept as 4 or as "4", depending on how the title came in.
const whole = n => n !== '' && n != null && Number.isInteger(+n);

// "S27 E4" from the episode's own numbers: list positions drift when seasons have gaps or Specials.
export function episodeCode(item, s, e, sep = ' ') {
  const ep = item?.seasons?.[s]?.episodes?.[e];
  const num = (v, fallback) => whole(v) ? +v : fallback;
  return `S${num(ep?.season, s + 1)}${sep}E${num(ep?.number, e + 1)}`;
}

// Only fill gaps. Numbered entries can move between array positions and specials can be unnumbered.
export function fillEpisodeGaps(seasons, source) {
  const numbered = ep => whole(ep.season) && whole(ep.number);
  const key = ep => `${+ep.season}:${+ep.number}`;
  const byId = new Map(), byNumber = new Map();
  for (const season of source) for (const ep of season.episodes) {
    if (ep.tvmazeId) byId.set(String(ep.tvmazeId), ep);
    if (numbered(ep)) byNumber.set(key(ep), ep);
  }
  let changed = false;
  for (const season of seasons) for (const ep of season.episodes || []) {
    const found = byId.get(String(ep.tvmazeId)) || (numbered(ep) && byNumber.get(key(ep)));
    if (!found || (ep.tvmazeId && found.tvmazeId && String(ep.tvmazeId) !== String(found.tvmazeId))) continue;
    for (const field of ['title', 'tvmazeId', 'subtitle', 'image', 'runtime', 'airdate']) {
      if (!ep[field] && found[field]) { ep[field] = found[field]; changed = true; }
    }
  }
  return changed;
}

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* What to call a folder: its own name, and where it is without the account in a Drive path. */
export function folderName(folder) {
  const drive = folder.match(/\/CloudStorage\/GoogleDrive-[^/]+\/(?:My Drive(?:\/|$))?(.*)$/)?.[1];
  const parts = (drive ?? folder).split('/').filter(Boolean);
  const name = parts.pop() || 'My Drive', inside = parts.at(-1);
  return { name, place: `${inside ? `in ${inside} on` : 'on'} ${drive === undefined ? 'this Mac' : 'Google Drive'}` };
}

/* A long title is set smaller, so that none needs more than two lines. */
export const titleSize = ({ length }) => length > 34 ? 'longest' : length > 22 ? 'long' : length > 12 ? '' : 'short';

export function reviewLink(item, season) {
  const root = 'https://www.rottentomatoes.com';
  const page = String(item.rt?.url || '').match(/^https:\/\/(?:www\.)?rottentomatoes\.com\/(tv|m)\/([a-z0-9_-]+)(?:[/?#]|$)/i);
  const show = item.type === 'show';
  const numbered = show && whole(season) && season > 0;
  if (!page || page[1] !== (show ? 'tv' : 'm') || (show && !numbered))
    return `${root}/search?search=${encodeURIComponent(item.title + (numbered ? ' season ' + season : ''))}`;
  return `${root}/${page[1]}/${page[2]}${numbered ? '/s' + String(season).padStart(2, '0') : ''}/reviews?type=user`;
}

export function timeBudget(text) {
  const hours = text.match(/\b(\d{1,2})\s*(?:hours?|hrs?|h)\b/i);
  const minutes = text.match(/\b(\d{1,3})\s*(?:minutes?|mins?|m)\b/i);
  return Number(hours?.[1] || 0) * 60 + Number(minutes?.[1] || 0) || null;
}

export function viewingMinutes(media, log) {
  const duration = Number(log?.dur) || Number(media?.runtime) * 60;
  if (!(duration > 0)) return null;
  const start = resumeSeconds({ ...log, dur: duration }, log?.s, log?.e);
  return Math.ceil((duration - start) / 60);
}
