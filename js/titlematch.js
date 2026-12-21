/* Shared by the scanner, the metadata lookups and the on-disk artwork index. */
export function exactTitleKey(value) {
  return String(value || '').normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/&/g, ' and ').replace(/['‘’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function splitTitle(value) {
  const title = String(value || '').replace(/_/g, ' ').trim();
  const match = title.match(/\s*[([](?:(\d{4})\s*)?(?:[^()\]]*\b(?:film|movie|series|miniseries|tv show|sitcom))?[)\]]$/i);
  if (!match || !match.index) return { title, year: '' };
  return { title: title.slice(0, match.index).trim(), year: match[1] || '' };
}

export function mediaTitleKey(value) {
  return exactTitleKey(splitTitle(value).title);
}

export function releaseYear(item) {
  const explicit = String(item.year || item.dates || item.premiered || '').match(/\b(?:18|19|20)\d{2}\b/);
  if (explicit) return explicit[0];
  const year = splitTitle(item.wikiTitle || item.title).year;
  if (year) return year;
  // A date in the plot is often unrelated to the release. Use only a film description.
  return String(item.subtitle || '').match(/(?:^|(?:is|was) (?:an? )?)((?:18|19|20)\d{2})\s+(?!is |was )[^.!?]{0,65}\b(?:film|movie|television series)\b/i)?.[1] || '';
}

function oneLetterOff(a, b) {
  if (a.length < 9 || Math.abs(a.length - b.length) > 1 || a.match(/\d/g)?.join() !== b.match(/\d/g)?.join()) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + Number(a.length >= b.length)) === b.slice(i + Number(b.length >= a.length));
}

// A tie or a conflicting year needs review. A single typo is acceptable for
// provider searches only when the release year independently agrees.
export function bestMatch(value, candidates, year = '', type = '', allowTypo = true) {
  const query = splitTitle(value);
  const target = exactTitleKey(query.title), compact = target.replaceAll(' ', '');
  if (!target) return null;
  const wanted = String(year || query.year);
  let winner = null, top = 0;
  for (const candidate of candidates || []) {
    if (!candidate || (type && candidate.type && candidate.type !== type)) continue;
    const date = releaseYear(candidate);
    if (wanted && date && wanted !== date) continue;
    const named = mediaTitleKey(candidate.title);
    const joined = named.replaceAll(' ', '');
    let score = named === target ? 4 : compact === joined ? 3 :
      allowTypo && wanted && date && oneLetterOff(compact, joined) ? 1 : 0;
    if (!score) continue;
    if (wanted && date) score += 2;
    if (score > top) { top = score; winner = candidate; }
    else if (score === top) winner = null;
  }
  return winner;
}

export function findLibraryTitleMatch(library, type, candidateTitle, year) {
  return bestMatch(candidateTitle, library, year, type, false);
}

// Providers can list several unnumbered specials under a single season.
// SxxE00 alone must never replace a different special's link.
export function findEpisode(seasons, file) {
  const title = exactTitleKey(file.epTitle);
  const episodes = (seasons || []).flatMap(s => s.episodes || []);
  const matches = episodes.filter(ep => {
    if (+ep.season !== file.season) return false;
    if (file.episode === 0) return !Number(ep.number) && title && exactTitleKey(ep.title) === title;
    return +ep.number === file.episode;
  });
  return matches.length === 1 ? matches[0] : null;
}

export function movieWarning(item) {
  if (item.type !== 'movie') return '';
  const lead = String(item.subtitle || '').split(/[.!?]/,1)[0];
  if (/\bmay refer to\b/i.test(lead)) return 'The description lists several possible titles.';
  if (/\bis an? .*?\bfranchise\b/i.test(lead) && !/\bfilm\b/i.test(lead))
    return 'The description covers a franchise. Check the film and release year.';
  if (item.runtime >= 60 && /\bshort (?:\w+ ){0,2}film\b/i.test(lead))
    return `The description says short film, but the file runs ${item.runtime} minutes.`;
  return '';
}
