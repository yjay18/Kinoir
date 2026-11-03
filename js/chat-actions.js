/* Plain-text action protocol; no app state or side effects. */
const actionNames = new Set([
  'continue_add', 'continue_remove', 'continue_clear', 'mark_watched', 'play', 'open', 'add_row',
  'mark_episode', 'mark_through', 'mark_season', 'play_next', 'open_season'
]);
// Episode-level actions only make sense for shows; each lists the position fields it needs.
const showActions = {
  mark_episode: ['season', 'episode'], mark_through: ['season', 'episode'],
  mark_season: ['season'], play_next: [], open_season: ['season']
};

export function stripActionLines(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  // Hide a protocol prefix even when the stream stops halfway through the word.
  if (/^\s*(?:A|AC|ACT|ACTI|ACTIO)\s*$/.test(lines.at(-1))) lines.pop();
  return lines.filter(line => !/^\s*ACTION/.test(line)).join('\n').trimEnd();
}

export function parseActionLines(raw) {
  return String(raw || '').split(/\r?\n/).filter(line => /^\s*ACTION/.test(line)).map(line => {
    try { return { action: JSON.parse(line.trimStart().slice(6).trim()) }; }
    catch { return { error: 'Invalid action JSON' }; }
  });
}

// focusNumber: catalogue number of the title on screen, used when the model omits catalogNumber.
export function validateAction(value, library, focusNumber) {
  const fail = error => ({ error });
  if (!value || typeof value !== 'object' || Array.isArray(value) || !actionNames.has(value.do))
    return fail('Unknown action');
  if (value.do === 'continue_clear') return { action: { do: value.do } };
  if (value.do === 'add_row') {
    if (typeof value.prompt !== 'string' || !value.prompt.trim()) return fail('Missing row description');
    return { action: { do: value.do, prompt: value.prompt.trim() } };
  }
  const catalogNumber = value.catalogNumber === undefined && value.title === undefined
    ? focusNumber : value.catalogNumber;
  if (!Number.isInteger(catalogNumber) || catalogNumber < 1 || catalogNumber > library.length)
    return fail('Invalid catalogue number');
  let item = library[catalogNumber - 1];
  if (value.title !== undefined) {
    if (typeof value.title !== 'string' || !value.title.trim()) return fail('Invalid title');
    const title = value.title.trim().toLowerCase();
    if (item?.title.toLowerCase() !== title)
      item = library.find(candidate => candidate.title.toLowerCase() === title);
  }
  if (!item) return fail('Title does not match the library');
  const action = { do: value.do, itemId: item.id };
  if (value.do === 'mark_watched' || value.do === 'mark_episode' || value.do === 'mark_season') {
    if (typeof value.watched !== 'boolean') return fail('Watched must be true or false');
    action.watched = value.watched;
  }
  const needs = showActions[value.do];
  if (needs) {
    if (item.type !== 'show') return fail('That only works for a series');
    if (needs.includes('season')) {
      const s = Number.isInteger(value.season) && value.season >= 1 ? seasonIndex(item.seasons || [], value.season) : -1;
      if (s < 0) return fail('Season is not in the library');
      Object.assign(action, { season: value.season, s });
      if (needs.includes('episode')) {
        const e = Number.isInteger(value.episode) && value.episode >= 1
          ? episodeIndex(item.seasons[s].episodes || [], value.episode) : -1;
        if (e < 0) return fail('Episode is not in that season');
        Object.assign(action, { episode: value.episode, e });
      }
    }
    return { action };
  }
  if (item.type === 'show' && (value.do === 'continue_add' || value.do === 'play')) {
    // Unspecified playback resumes through playItem; adding starts at S1E1.
    if (value.do === 'continue_add' || value.season !== undefined || value.episode !== undefined) {
      const season = value.season === undefined ? 1 : value.season;
      const episode = value.episode === undefined ? 1 : value.episode;
      const s = Number.isInteger(season) && season >= 1 ? seasonIndex(item.seasons || [], season) : -1;
      if (s < 0) return fail('Season is not in the library');
      const e = Number.isInteger(episode) && episode >= 1 ? episodeIndex(item.seasons[s].episodes || [], episode) : -1;
      if (e < 0) return fail('Episode is not in that season');
      Object.assign(action, { season, episode, s, e });
    }
  }
  return { action };
}

// Season/episode numbers -> array indexes; TVMaze lists often start with "Specials".
function seasonIndex(seasons, n) {
  const i = seasons.findIndex(se => se.name === `Season ${n}` || se.episodes?.some(ep => +ep.season === n));
  return i >= 0 ? i : seasons[n - 1] ? n - 1 : -1;
}

function episodeIndex(episodes, n) {
  const i = episodes.findIndex(ep => +ep.number === n);
  return i >= 0 ? i : episodes[n - 1] ? n - 1 : -1;
}

export function isActionIntent(text) {
  return /\b(?:add|put|remove|delete|clear|reset|mark|unmark|play|open|start|resume|make|create)\b[\s\S]*\b(?:watching|watched|continue|list|watchlist|queue|row|episode|season)\b/i.test(text)
    || /\b(?:play|open|start|resume|unmark)\s+\S/i.test(text)
    || /\b(?:seen|watched|finished)\b[\s\S]*\b(?:season|episode)\b/i.test(text)
    || /\b(?:go|jump|take me|skip)\s+to\s+(?:the\s+)?(?:next\s+)?(?:season|episode)\b/i.test(text)
    || /\bnext episode\b/i.test(text);
}
