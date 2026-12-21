'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resumeSeconds, watchFraction, formatClock, timeLeftLabel, nextEpisode } =
  require('../js/watchpos.js');
const { parseWatchLater } = require('../electron/nativeplay.js');

test('resume only mid-way through the same episode', () => {
  assert.equal(resumeSeconds({ s: 0, e: 1, pos: 600, dur: 3000 }, 0, 1), 600);
  assert.equal(resumeSeconds({ s: 0, e: 1, pos: 600, dur: 3000 }, 0, 2), 0);
  assert.equal(resumeSeconds({ s: 0, e: 0, pos: 10, dur: 3000 }), 0);
  assert.equal(resumeSeconds({ s: 0, e: 0, pos: 2900, dur: 3000 }), 0);
  assert.equal(resumeSeconds({ s: 0, e: 0, pos: 600 }), 600);
  assert.equal(resumeSeconds({ s: 0, e: 0 }), 0);          // legacy entry
});

test('fraction, clock and time-left labels', () => {
  assert.equal(watchFraction({ pos: 30, dur: 120 }), 0.25);
  assert.equal(watchFraction({ pos: 30 }), 0);
  assert.equal(formatClock(2467), '41:07');
  assert.equal(formatClock(3725), '1:02:05');
  assert.equal(timeLeftLabel({ pos: 600, dur: 3120 }), '42 min left');
  assert.equal(timeLeftLabel({ pos: 60, dur: 5460 }), '1h 30m left');
  assert.equal(timeLeftLabel({}), '');
});

test('next episode crosses seasons and skips unavailable ones', () => {
  const item = { seasons: [{ episodes: [{}, {}] }, { episodes: [] }, { episodes: [{}, {}] }] };
  assert.deepEqual(nextEpisode(item, 0, 0), { s: 0, e: 1 });
  assert.deepEqual(nextEpisode(item, 0, 1), { s: 2, e: 0 });
  assert.deepEqual(nextEpisode(item, 0, 1, (_i, s, e) => !(s === 2 && e === 0)), { s: 2, e: 1 });
  assert.equal(nextEpisode(item, 2, 1), null);
});

test('watch-later files give the start position', () => {
  assert.equal(parseWatchLater('volume=80\nstart=1234.5\nsid=1\n'), 1234.5);
  assert.equal(parseWatchLater('restart=5\n'), null);
  assert.equal(parseWatchLater(''), null);
});
