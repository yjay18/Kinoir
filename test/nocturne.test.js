'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fillEpisodeGaps, folderName, reviewLink, viewingMinutes, timeBudget, writtenDates } = require('../js/format.js');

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
  const typed = { season: '0', number: '2' };
  assert.ok(fillEpisodeGaps([{ episodes: [typed, { season: '', number: null }] }], incoming));
  assert.equal(typed.runtime, 55);
});

test('review destinations never trust imported hosts and use actual season numbers', () => {
  assert.equal(reviewLink({ type: 'show', rt: { url: 'https://www.rottentomatoes.com/tv/series' } }, 4), 'https://www.rottentomatoes.com/tv/series/s04/reviews?type=user');
  assert.equal(reviewLink({ type: 'show', rt: { url: 'https://www.rottentomatoes.com/tv/series' } }, '4'), 'https://www.rottentomatoes.com/tv/series/s04/reviews?type=user');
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

test('dates are written out and folders lose the account in their path', () => {
  assert.equal(writtenDates('02/12/2013 - Running'), '2 December 2013, still running');
  assert.equal(writtenDates('17/04/2011 - 19/05/2019'), '17 April 2011 to 19 May 2019');
  assert.equal(writtenDates('05/05/2023 - To Be Determined'), '5 May 2023');
  assert.equal(writtenDates('2002'), '2002');
  const drive = '/Users/me/Library/CloudStorage/GoogleDrive-me@example.com';
  assert.deepEqual(folderName(drive + '/My Drive/Films/Ads'), { name: 'Ads', place: 'in Films on Google Drive' });
  assert.deepEqual(folderName(drive + '/My Drive'), { name: 'My Drive', place: 'on Google Drive' });
  assert.deepEqual(folderName('/Volumes/Disk/Clips'), { name: 'Clips', place: 'in Disk on this Mac' });
});
