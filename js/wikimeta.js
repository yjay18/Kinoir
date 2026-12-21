/* Pure helpers for Wikipedia page summaries; no app state or side effects. */

const GENRES = [
  ['Science-Fiction', /\bsci(ence)?[- ]fi(ction)?\b/],
  ['Fantasy', /\bfantasy\b/],
  ['Superhero', /\bsuperhero\b/],
  ['Action', /\baction\b/],
  ['Adventure', /\badventure\b/],
  ['Comedy', /\b(comedy|sitcom|satir\w+|parody|mockumentary)\b/],
  ['Drama', /\b(drama|melodrama)\b/],
  ['Thriller', /\b(thriller|suspense)\b/],
  ['Horror', /\b(horror|slasher)\b/],
  ['Romance', /\b(romance|romantic)\b/],
  ['Crime', /\b(crime|heist|gangster|noir)\b/],
  ['Mystery', /\b(mystery|whodunit|detective)\b/],
  ['Animation', /\b(animated|animation|anime|stop[- ]motion)\b/],
  ['Documentary', /\b(documentary|docuseries)\b/],
  ['Musical', /\b(musical|concert)\b/],
  ['War', /\bwar\b/],
  ['Western', /\bwestern\b/],
  ['Family', /\b(family|children's)\b/],
  ['Sports', /\bsports?\b/],
  ['Biography', /\b(biographical|biopic)\b/]
];

// "Interstellar is a 2014 epic science fiction drama film directed by…" -> the
// words before "film" name the genre; anything after is cast and plot, so ignore it.
export function wikiGenres(description = '', extract = '') {
  const lead = String(extract).split(/(?<=[a-z)])\.\s/)[0].toLowerCase();
  const cut = lead.match(/^(.*?\b(?:film|movie|miniseries|series|sitcom|anime|show|special)\b)/);
  const text = `${String(description).toLowerCase()} ${cut ? cut[1] : ''}`;
  const found = GENRES.filter(([, re]) => re.test(text)).map(([label]) => label);
  return found.length ? found : null;
}

// Sharpest sensible poster. Wikimedia only serves fixed thumbnail widths, so ask for
// the 960px step when the original is larger, else the original itself.
export function wikiPoster(sum) {
  const thumb = sum?.thumbnail?.source || '';
  const orig = sum?.originalimage;
  if (!orig?.source) return thumb;
  if ((orig.width || 0) > 1200 && /\/\d+px-[^/]+$/.test(thumb))
    return thumb.replace(/\/\d+px-([^/]+)$/, '/960px-$1');
  return (orig.width || 0) <= 1200 ? orig.source : thumb;
}
