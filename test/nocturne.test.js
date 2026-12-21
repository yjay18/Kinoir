'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { filterItems, DEFAULT_FILTER } = require('../js/homefilter.js');
const { fillEpisodeGaps, reviewLink, viewingMinutes, timeBudget } = require('../js/format.js');

test('Drive filter includes attached episodes and mounted Drive files only', () => {
  const film = { localPath: '/Users/test/Library/CloudStorage/GoogleDrive-foo/My Drive/film.mp4' };
  const show = { seasons: [{ episodes: [{ link: 'https://drive.google.com/file/d/abcdefghijk/view' }] }] };
  assert.deepEqual(filterItems([film, show, { localPath: '/Videos/drive.mp4' }], { ...DEFAULT_FILTER, drive: true }), [film, show]);
});

test('episode refresh respects manual edits, specials and conflicting IDs', () => {
  const ep = { season: 0, number: 2, subtitle: 'My note', localPath: '/private', watched: true };
  const other = { season: 1, number: 1, tvmazeId: '4' };
  const series = [{episodes: [ep, other]}];
  const incoming = [{episodes: [
    { season: 1, number: 1, tvmazeId: 3, subtitle: 'Wrong' },
    { season: 0, number: 2, tvmazeId: 5, subtitle: 'Overwrite', image: 'frame', runtime: 55 }
  ]}];
  assert.ok(fillEpisodeGaps(series, incoming));
  assert.equal(ep.subtitle, 'My note');
  assert.equal(ep.image, 'frame');
  assert.equal(ep.runtime, 55);
  assert.equal(ep.localPath, '/private');
  assert.equal(other.subtitle, undefined);
  assert.equal(fillEpisodeGaps(series, incoming), false);
});

test('review destinations never trust imported hosts and use actual season numbers', () => {
  assert.equal(reviewLink({ type: 'show', rt: { url: 'https://www.rottentomatoes.com/tv/series' } }, 4), 'https://www.rottentomatoes.com/tv/series/s04/reviews?type=user');
  assert.equal(reviewLink({ type: 'movie', title: 'A & B', rt: { url: 'https://www.rottentomatoes.com.evil/m/a' } }), 'https://www.rottentomatoes.com/search?search=A%20%26%20B');
});

test('time budgets use remaining playable minutes and avoid guessing durations', () => {
  assert.equal(timeBudget('I have 1h 15m'), 75);
  assert.equal(timeBudget('under 45 minutes'), 45);
  assert.equal(timeBudget('two picks from 1998'), null);
  assert.equal(viewingMinutes({ runtime: 80 }, { pos: 2300, dur: 4800 }), 42);
  assert.equal(viewingMinutes({ runtime: 80 }, { pos: 2300 }), 42);
  assert.equal(viewingMinutes({}, null), null);
});
