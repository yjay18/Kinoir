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

export function episodeMeta(ep) {
  return [ep.airdate && formatDate(ep.airdate), ep.subtitle].filter(Boolean).join(' · ');
}

// "S27 · E4" from the episode's own numbers: list positions drift when seasons have gaps or Specials.
export function episodeCode(item, s, e, sep = ' · ') {
  const ep = item?.seasons?.[s]?.episodes?.[e];
  const num = (v, fallback) => (v === '' || v == null || !Number.isFinite(+v) ? fallback : +v);
  return `S${num(ep?.season, s + 1)}${sep}E${num(ep?.number, e + 1)}`;
}

// Only fill gaps. Numbered entries can move between array positions and specials can be unnumbered.
export function fillEpisodeGaps(seasons, source) {
  const numbered = ep => Number.isInteger(ep.season) && Number.isInteger(ep.number);
  const key = ep => `${ep.season}:${ep.number}`;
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

export function reviewLink(item, season) {
  const root = 'https://www.rottentomatoes.com';
  const page = String(item.rt?.url || '').match(/^https:\/\/(?:www\.)?rottentomatoes\.com\/(tv|m)\/([a-z0-9_-]+)(?:[/?#]|$)/i);
  const show = item.type === 'show';
  const numbered = show && Number.isInteger(season) && season > 0;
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
