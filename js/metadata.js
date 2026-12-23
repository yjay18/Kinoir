/* ================= Web lookup (free — TVMaze + Wikipedia, optional Brave) ================= */
import { state } from './state.js';
import { bestMatch, splitTitle, mediaTitleKey, releaseYear } from './titlematch.js';
import { wikiGenres, wikiPoster } from './wikimeta.js';

const CHARACTERS = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
export const stripTags = s => String(s || '').replace(/<[^>]+>/g, '').replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, c => CHARACTERS[c]).trim();

export const withTimeout = (p, ms = 5000) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

export async function lookupShow(q, year) {
  const {title} = splitTitle(q);
  const r = await fetch(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(title)}`);
  if (!r.ok) return null;
  return bestMatch(q, (await r.json()).map(x => tvmazeShowInfo(x.show)), year);
}

export async function tvmazeShow(showId) {
  const r = await fetch(`https://api.tvmaze.com/shows/${encodeURIComponent(showId)}`);
  if (!r.ok) return null;
  return tvmazeShowInfo(await r.json());
}

function tvmazeShowInfo(show) {
  return {
    id: show.id,
    title: show.name,
    year: (show.premiered || '').slice(0, 4),
    premiered: show.premiered || '',
    ended: show.ended || '',
    status: show.status || '',
    genres: show.genres || [],
    summary: stripTags(show.summary),
    image: show.image?.original || show.image?.medium || ''
  };
}

/* full episode list for a TVMaze show id — keyless, grouped by season */
export async function tvmazeEpisodes(showId) {
  const r = await fetch(`https://api.tvmaze.com/shows/${encodeURIComponent(showId)}/episodes?specials=1`);
  if (!r.ok) return [];
  const bySeason = {};
  for (const e of await r.json()) {
    (bySeason[e.season] ??= []).push({
      tvmazeId: e.id || '',
      season: e.season,
      image: e.image?.original || e.image?.medium || '',
      number: e.number ?? '',
      title: e.name || `Episode ${e.number}`,
      airdate: e.airdate || '',
      runtime: e.runtime || null,
      subtitle: stripTags(e.summary), link:'', localPath:''
    });
  }
  return Object.keys(bySeason).sort((a, b) => a - b)
    .map(n => ({ name: n === '0' ? 'Specials' : `Season ${n}`, episodes: bySeason[n] }));
}

export async function wikiSummary(page) {
  const sum = await fetch('https://en.wikipedia.org/api/rest_v1/page/summary/' +
    encodeURIComponent(page)).then(r => r.json());
  if (!sum.title || sum.type === 'disambiguation') return null;
  const {title} = splitTitle(sum.title);
  const year = releaseYear({wikiTitle:sum.title, subtitle:sum.description}) || releaseYear({subtitle:sum.extract});
  const film = /\b(?:film|movie)\b/i.test(sum.description || '') && !/\b(?:series|franchise|novel|book)\b/i.test(sum.description);
  return { title, year, film, summary: sum.extract || '',
    image: wikiPoster(sum), genres: wikiGenres(sum.description, sum.extract), wikiTitle: sum.title };
}

export async function lookupMovie(q, year, runtime) {
  const query = splitTitle(q);
  const date = year || query.year;
  const response = await fetch('/api/artwork/movie', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({title:query.title, year:date, runtime}), signal:AbortSignal.timeout(6000)
  }).catch(() => null);
  // A null response means the catalogue could not distinguish the releases.
  if (response?.ok) return response.json();
  const search = await fetch('https://en.wikipedia.org/w/api.php?action=opensearch' +
    `&search=${encodeURIComponent(query.title)}&limit=10&origin=*&format=json`).then(r => r.json());
  const pages = (search[1] || []).filter(t => mediaTitleKey(t) === mediaTitleKey(query.title)
    && (!date || !splitTitle(t).year || splitTitle(t).year === date));
  if (pages.length > 4) return null;
  const results = await Promise.all(pages.map(t => wikiSummary(t).catch(() => null)));
  return bestMatch(query.title, results.filter(x => x?.film), date);
}

async function braveSearch(q) {
  if (!state.settings.useBraveSearch ||
      !(state.settings.braveKeyConfigured || state.settings.braveKey)) return null;
  if (window.kinoir?.searchBrave) {
    const response = await window.kinoir.searchBrave(q);
    if (!response?.ok) throw new Error(response?.error || 'Brave search failed');
    return (response.results || []).map(result => ({
      title: result.title,
      desc: stripTags(result.description),
      url: result.url
    }));
  }
  // Browser-only development fallback. Packaged builds keep the key encrypted
  // behind the preload bridge and never expose it to page JavaScript.
  if (!state.settings.braveKey) return null;
  const r = await fetch('https://api.search.brave.com/res/v1/web/search' +
    `?q=${encodeURIComponent(q)}&count=5`,
    { headers: { 'X-Subscription-Token': state.settings.braveKey, Accept: 'application/json' } });
  if (!r.ok) throw new Error(`Brave search: HTTP ${r.status}`);
  const d = await r.json();
  return (d.web?.results || []).map(x =>
    ({ title: x.title, desc: stripTags(x.description), url: x.url }));
}

export function wantsWebContext(text) {
  return /\b(search|web|lookup|look up|current|latest|new|news|brave)\b/i.test(text);
}

export async function braveContext(query) {
  const results = await withTimeout(braveSearch(query), 6000);
  if (!results?.length) return '';
  return 'Brave Search results for optional recommendation context:\n' +
    results.map(x => `- ${x.title}: ${x.desc.slice(0, 200)}`).join('\n');
}
