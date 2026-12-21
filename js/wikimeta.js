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

export function wikiPoster(sum) {
  return sum?.originalimage?.source || sum?.thumbnail?.source || '';
}
