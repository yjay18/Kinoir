/* The artwork index is disposable. Title IDs and provider identities must
   both agree so replacing a bad match cannot show the old film's pictures. */
import { mediaTitleKey, releaseYear } from './titlematch.js';

export function identity(item) {
  return JSON.stringify([item.type, mediaTitleKey(item.title), releaseYear(item), item.wikiTitle || '',
    String(item.tvmazeId || ''), item.imdbId || '']);
}

let activeIndex = {};

export async function loadArtwork() {
  const res = await fetch('/api/artwork', {signal:AbortSignal.timeout(2500)});
  if (!res.ok) throw new Error('Artwork index unavailable');
  activeIndex = await res.json();
}

export async function refreshArtwork(force = false) {
  const res = await fetch('/api/artwork/refresh' + (force ? '?force=1' : ''), {method:'POST'});
  if (!res.ok) throw new Error('Artwork refresh failed');
  if ((await res.json()).updated) {
    await loadArtwork();
    window.dispatchEvent(new Event('artwork-ready'));
  }
}

export function artworkFor(item, index = activeIndex) {
  const entry = index?.[item.id];
  return entry && entry.identity === identity(item) ? entry : undefined;
}

export const titleYear = item => releaseYear(item) || artworkFor(item)?.year || '';

/* A title's own description when it is complete. Scanned ones stop mid-sentence, so the catalogue's stands in for them. */
export function synopsis(item, entry = artworkFor(item)) {
  const own = (item.subtitle || '').trim();
  return /[.!?…]["”’)]?$/.test(own) ? own : entry?.about || own || item.aiSummary || '';
}

const SENTENCE = /(?<=[.!?…]["”’)]?)(?<!\b(?:[A-Z]|Mr|Mrs|Ms|Dr|St|Jr|Sr|vs)\.)\s+(?=["“‘(]?[A-Z0-9])/;

/* The first one or two whole sentences of it, for the big screens. */
export function blurb(item, entry) {
  let [text, ...rest] = synopsis(item, entry).split(SENTENCE);
  for (const next of rest) {
    if (text.length + next.length >= 170) break;
    text += ' ' + next;
  }
  return text;
}

export function managedCover(src) {
  return !src || /^https:\/\/(?:static\.tvmaze\.com\/uploads\/images\/|upload\.wikimedia\.org\/wikipedia\/|images\.metahub\.space\/poster\/)/i.test(src);
}

export function episodeKey(ep) {
  if (ep.tvmazeId) return 'id-' + ep.tvmazeId;
  return /^\d+$/.test(ep.season) && /^\d+$/.test(ep.number) ? `s${+ep.season}e${+ep.number}` : '';
}

function local(asset, full) {
  const file = (full ? asset?.file : asset?.card) || asset?.file;
  return /^[a-f0-9]{24}\.(?:jpg|webp|png)$/.test(file || '') ? '/library/artwork/' + file : '';
}

export function coverImage(item, entry, full = false) {
  if (item.customCover || !managedCover(item.cover)) return local(item.hdCover, full) || item.cover || '';
  return local(entry?.poster, full) || item.cover || '';
}

export function wideImage(item, entry, full = false) {
  return item.backdrop || local(entry?.backdrop, full);
}

export function episodeImage(ep, entry, full = false) {
  if (!ep) return '';
  if (ep.image && !ep.image.startsWith('https://static.tvmaze.com/')) return ep.image;
  return local(entry?.episodes?.[episodeKey(ep)], full) || ep.image || '';
}
