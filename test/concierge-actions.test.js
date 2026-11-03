'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stripActionLines, parseActionLines, validateAction, isActionIntent } = require('../js/chat-actions.js');

const library = [
  { id: 'dune', title: 'Dune', type: 'movie' },
  { id: 'barbie', title: 'Barbie', type: 'movie' },
  { id: 'peacemaker', title: 'Peacemaker', type: 'show', seasons: [
    { episodes: [{}, {}] }, { episodes: [{}, {}, {}] }
  ] }
];

test('strips protocol lines and hides partial prefixes at every streaming boundary', () => {
  const raw = 'Done.\nACTION {"do":"continue_add","catalogNumber":1}\nACTION {"do":"open","catalogNumber":2}';
  for (let length = 'Done.\n'.length; length <= raw.length; length++)
    assert.equal(stripActionLines(raw.slice(0, length)), 'Done.');
  assert.equal(stripActionLines('Done.\r\n  ACTION {}\r\nStill here.'), 'Done.\nStill here.');
  assert.equal(stripActionLines('An ACTION in a sentence stays.'), 'An ACTION in a sentence stays.');
  assert.equal(stripActionLines('Actually, yes.'), 'Actually, yes.');
  assert.equal(stripActionLines(null), '');
});

test('parses each action independently, including malformed lines and an unterminated final line', () => {
  assert.deepEqual(parseActionLines('Done.\nACTION {"do":"open","catalogNumber":1}\nACTION nope\nACTION {"do":"continue_clear"}'), [
    { action: { do: 'open', catalogNumber: 1 } },
    { error: 'Invalid action JSON' },
    { action: { do: 'continue_clear' } }
  ]);
  assert.deepEqual(parseActionLines('Someone said ACTION {}'), []);
  assert.deepEqual(parseActionLines('ACTION'), [{ error: 'Invalid action JSON' }]);
});

test('accepts only known action objects', () => {
  for (const value of [null, true, [], 'open', {}, { do: 'erase_library' }])
    assert.ok(validateAction(value, library).error);
  for (const name of ['continue_add', 'continue_remove', 'open', 'play'])
    assert.deepEqual(validateAction({ do: name, catalogNumber: 1 }, library), { action: { do: name, itemId: 'dune' } });
  assert.deepEqual(validateAction({ do: 'continue_clear' }, []), { action: { do: 'continue_clear' } });
});

test('catalogue numbers must be integers in range without coercion', () => {
  for (const catalogNumber of [undefined, null, '1', 0, -1, 1.5, 4, NaN, Infinity])
    assert.ok(validateAction({ do: 'open', catalogNumber, title: 'Dune' }, library).error);
  assert.ok(validateAction({ do: 'open', catalogNumber: 1 }, []).error);
});

test('cross-checks optional titles and falls back only to an exact case-insensitive match', () => {
  assert.deepEqual(validateAction({ do: 'open', catalogNumber: 1, title: ' bArBiE ' }, library),
    { action: { do: 'open', itemId: 'barbie' } });
  assert.deepEqual(validateAction({ do: 'open', catalogNumber: 1, title: 'DUNE' }, library),
    { action: { do: 'open', itemId: 'dune' } });
  for (const title of ['Dune Part Two', 'Barb', '', null, 1])
    assert.ok(validateAction({ do: 'open', catalogNumber: 1, title }, library).error);
});

test('watched requires a boolean and preserves false', () => {
  for (const watched of [true, false])
    assert.deepEqual(validateAction({ do: 'mark_watched', catalogNumber: 1, watched }, library),
      { action: { do: 'mark_watched', itemId: 'dune', watched } });
  for (const watched of [undefined, 'false', 0, 1, null])
    assert.ok(validateAction({ do: 'mark_watched', catalogNumber: 1, watched }, library).error);
});

test('show positions are 1-based, default add to S1E1, and leave unspecified play to resume', () => {
  assert.deepEqual(validateAction({ do: 'continue_add', catalogNumber: 3 }, library),
    { action: { do: 'continue_add', itemId: 'peacemaker', season: 1, episode: 1, s: 0, e: 0 } });
  assert.deepEqual(validateAction({ do: 'play', catalogNumber: 3 }, library),
    { action: { do: 'play', itemId: 'peacemaker' } });
  for (const name of ['play', 'continue_add']) {
    assert.deepEqual(validateAction({ do: name, catalogNumber: 3, season: 2, episode: 3 }, library),
      { action: { do: name, itemId: 'peacemaker', season: 2, episode: 3, s: 1, e: 2 } });
    assert.deepEqual(validateAction({ do: name, catalogNumber: 3, season: 2 }, library),
      { action: { do: name, itemId: 'peacemaker', season: 2, episode: 1, s: 1, e: 0 } });
    for (const [season, episode] of [[0, 1], [3, 1], [1.5, 1], ['1', 1], [null, 1], [1, 0], [1, 3], [2, 4], [1, '2'], [1, null]])
      assert.ok(validateAction({ do: name, catalogNumber: 3, season, episode }, library).error);
  }
});

test('empty shows cannot be added or played at an explicit position', () => {
  for (const seasons of [undefined, [], [{ episodes: [] }]]) {
    const emptyShow = [{ id: 'empty', title: 'Empty', type: 'show', seasons }];
    assert.ok(validateAction({ do: 'continue_add', catalogNumber: 1 }, emptyShow).error);
    assert.ok(validateAction({ do: 'play', catalogNumber: 1, season: 1 }, emptyShow).error);
  }
});

test('movies ignore season and episode fields', () => {
  for (const name of ['continue_add', 'play'])
    assert.deepEqual(validateAction({ do: name, catalogNumber: 1, season: -2, episode: 'oops' }, library),
      { action: { do: name, itemId: 'dune' } });
});

test('home rows require a nonempty string and retain the description', () => {
  assert.deepEqual(validateAction({ do: 'add_row', prompt: ' rainy-day comfort films ' }, library),
    { action: { do: 'add_row', prompt: 'rainy-day comfort films' } });
  for (const prompt of ['', '  ', null, 42, {}])
    assert.ok(validateAction({ do: 'add_row', prompt }, library).error);
});

test('routes app actions before recommendation keywords', () => {
  for (const text of [
    'add Dune to my continue watching', 'clear my continue watching',
    'remove Barbie from continue watching', 'mark Alien: Romulus as watched',
    "I haven't seen Nosferatu, unmark it", 'play Train to Busan', 'open South Park',
    'put me on season 2 episode 3 of Peacemaker', 'make a home row of rainy-day comfort films',
    'create a row of good movies', 'add this to my watchlist', 'reset my queue', 'resume Dune'
  ]) assert.equal(isActionIntent(text), true, text);
  for (const text of ['recommend a good movie', 'pick a film tonight', 'what should I watch', 'is Dune good?'])
    assert.equal(isActionIntent(text), false, text);
});

test('season numbers skip a leading Specials season', () => {
  const show = [{ id: 'sp', title: 'South Park', type: 'show', seasons: [
    { name: 'Specials', episodes: [{ season: 0, number: 1 }] },
    { name: 'Season 1', episodes: [{ season: 1, number: 1 }, { season: 1, number: 2 }] },
    { name: 'Season 27', episodes: [{ season: 27, number: 1 }, { season: 27, number: 4 }] }
  ] }];
  assert.deepEqual(validateAction({ do: 'play', catalogNumber: 1, season: 1, episode: 2 }, show),
    { action: { do: 'play', itemId: 'sp', season: 1, episode: 2, s: 1, e: 1 } });
  assert.deepEqual(validateAction({ do: 'play', catalogNumber: 1, season: 27, episode: 4 }, show),
    { action: { do: 'play', itemId: 'sp', season: 27, episode: 4, s: 2, e: 1 } });
});

test('episode-level actions map real season/episode numbers and require a series', () => {
  const show = [{ id: 'dune', title: 'Dune', type: 'movie' }, { id: 'sp', title: 'South Park', type: 'show', seasons: [
    { name: 'Specials', episodes: [{ season: 0, number: 1 }] },
    { name: 'Season 1', episodes: [{ season: 1, number: 1 }, { season: 1, number: 2 }] },
    { name: 'Season 27', episodes: [{ season: 27, number: 1 }, { season: 27, number: 4 }] }
  ] }];
  for (const watched of [true, false])
    assert.deepEqual(validateAction({ do: 'mark_episode', catalogNumber: 2, season: 27, episode: 4, watched }, show),
      { action: { do: 'mark_episode', itemId: 'sp', watched, season: 27, s: 2, episode: 4, e: 1 } });
  assert.deepEqual(validateAction({ do: 'mark_through', catalogNumber: 2, season: 1, episode: 2 }, show),
    { action: { do: 'mark_through', itemId: 'sp', season: 1, s: 1, episode: 2, e: 1 } });
  assert.deepEqual(validateAction({ do: 'mark_season', catalogNumber: 2, season: 1, watched: true }, show),
    { action: { do: 'mark_season', itemId: 'sp', watched: true, season: 1, s: 1 } });
  assert.deepEqual(validateAction({ do: 'open_season', catalogNumber: 2, season: 27 }, show),
    { action: { do: 'open_season', itemId: 'sp', season: 27, s: 2 } });
  assert.deepEqual(validateAction({ do: 'play_next', catalogNumber: 2 }, show),
    { action: { do: 'play_next', itemId: 'sp' } });
  for (const bad of [
    { do: 'mark_episode', catalogNumber: 2, season: 27, episode: 4 },
    { do: 'mark_episode', catalogNumber: 2, season: 27, episode: 9, watched: true },
    { do: 'mark_through', catalogNumber: 2, season: 5, episode: 1 },
    { do: 'mark_through', catalogNumber: 2, season: 1 },
    { do: 'mark_season', catalogNumber: 2, season: 1, watched: 'yes' },
    { do: 'open_season', catalogNumber: 2, season: '1' },
    { do: 'play_next', catalogNumber: 1 },
    { do: 'open_season', catalogNumber: 1, season: 1 }
  ]) assert.ok(validateAction(bad, show).error, JSON.stringify(bad));
});

test('the focused title fills a missing catalogue number, never an explicit one', () => {
  assert.deepEqual(validateAction({ do: 'play_next' }, library, 3), { action: { do: 'play_next', itemId: 'peacemaker' } });
  assert.deepEqual(validateAction({ do: 'open' }, library, 1), { action: { do: 'open', itemId: 'dune' } });
  assert.deepEqual(validateAction({ do: 'open', catalogNumber: 2 }, library, 1), { action: { do: 'open', itemId: 'barbie' } });
  assert.ok(validateAction({ do: 'open' }, library).error);
  assert.ok(validateAction({ do: 'open', catalogNumber: null }, library, 1).error);
});

test('routes episode and season requests to the action path', () => {
  for (const text of ["I've seen all of season 1", 'mark up to episode 5', 'play the next episode',
    'go to season 3', 'I watched through episode 4 of season 2', 'skip to the next episode'])
    assert.equal(isActionIntent(text), true, text);
  assert.equal(isActionIntent('who is the villain this season?'), false);
});
