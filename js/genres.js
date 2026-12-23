/* One short name for each genre, whatever a catalogue or a person calls it. */
const NAMES = {
  'action adventure': 'Action', 'sci fi': 'Sci-fi', 'science fiction': 'Sci-fi', 'science-fiction': 'Sci-fi',
  'sci-fi fantasy': 'Sci-fi', 'thrillers': 'Thriller', 'detective': 'Crime', 'crime mystery': 'Crime',
  'romcom': 'Romance', 'rom-com': 'Romance', 'kids': 'Family', 'children': 'Family', 'documentaries': 'Documentary',
  'docuseries': 'Documentary', 'stand up': 'Stand-up', 'musical': 'Music', 'sports': 'Sport', 'reality-tv': 'Reality'
};

// Only for a title that no catalogue has described yet.
const GUESSES = [
  ['Action', /\b(action|adventure|superhero|spy|martial|battle|war)\b/i],
  ['Comedy', /\b(comedy|comic|funny|sitcom|satire|parody)\b/i],
  ['Drama', /\b(drama|dramatic|coming.of.age|period)\b/i],
  ['Sci-fi', /\b(sci.?fi|science fiction|space|alien|dystopia|time travel)\b/i],
  ['Fantasy', /\b(fantasy|magic|dragons?|witch(?:es)?)\b/i],
  ['Thriller', /\b(thriller|suspense|paranoid|conspiracy)\b/i],
  ['Crime', /\b(crime|detective|murder|heist|noir|serial killer)\b/i],
  ['Horror', /\b(horror|haunted|ghost|monster|slasher|zombie|vampire)\b/i],
  ['Romance', /\b(romance|romantic|love story|rom-com)\b/i],
  ['Animation', /\b(animation|animated|anime|cartoon)\b/i],
  ['Documentary', /\b(documentary|docuseries|biography)\b/i],
  ['Reality', /\b(reality|competition|cooking|makeover)\b/i],
  ['Stand-up', /\bstand.?up\b/i],
  ['Music', /\b(musical|concert)\b/i]
];

export function genreName(raw) {
  const key = String(raw || '').toLowerCase().replace(/[&/\s]+/g, ' ').trim();
  return NAMES[key] || key.charAt(0).toUpperCase() + key.slice(1);
}

/* entry is the title's row in the artwork index, which also holds the catalogue's genres. */
export function genresOf(item, entry) {
  const known = [...String(item.genre || '').split(/[,·|/]/), ...(entry?.genres || [])].map(genreName).filter(Boolean);
  if (known.length) return [...new Set(known)];
  const text = [item.title, item.subtitle].filter(Boolean).join(' ');
  return GUESSES.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

/* The fullest genres first. Each gets a picture of its own: the first title in `items` that
   is mainly this genre and is not already on the screen. */
export function genreShelf(items, genres, taken = []) {
  const groups = new Map();
  for (const item of items) for (const name of genres(item)) {
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  }
  const used = new Set(taken);
  return [...groups].filter(([, titles]) => titles.length > 1 || items.length < 8)
    .sort((a, b) => b[1].length - a[1].length)
    .map(([name, titles]) => {
      const free = titles.filter(title => !used.has(title.id));
      const face = free.find(title => genres(title)[0] === name) || free[0] || titles[0];
      used.add(face.id);
      return { name, count: titles.length, face };
    });
}
