'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { filterItems, sortItems, availableSorts, DEFAULT_FILTER } = require('../js/homefilter.js');

const lib = [
  { id: 'a', type: 'movie', title: 'The Zebra', added: 3, runtime: 150, rt: { critics: 60 }, localPath: '/a.mkv' },
  { id: 'b', type: 'show', title: 'Apple', added: 5, watched: true, dates: '01/02/2019', seasons: [{ episodes: [{ localPath: '/b.mkv' }] }] },
  { id: 'c', type: 'movie', title: 'Mango', added: 1, runtime: 90, rt: { audience: 95 }, subtitle: 'Mango is a 2021 film.' }
];
const ids = items => items.map(i => i.id).join('');

test('filters combine', () => {
  assert.equal(ids(filterItems(lib, DEFAULT_FILTER)), 'abc');
  assert.equal(ids(filterItems(lib, { ...DEFAULT_FILTER, type: 'movie' })), 'ac');
  assert.equal(ids(filterItems(lib, { ...DEFAULT_FILTER, type: 'movie', seen: 'watched' })), '');
  assert.equal(ids(filterItems(lib, { ...DEFAULT_FILTER, seen: 'unwatched' })), 'ac');
  assert.equal(ids(filterItems(lib, { ...DEFAULT_FILTER, seen: 'watched' })), 'b');
});

test('sorts put unknown values last and leave default order alone', () => {
  assert.equal(ids(sortItems(lib, 'default')), 'abc');
  assert.equal(ids(sortItems(lib, 'added')), 'bac');
  assert.equal(ids(sortItems(lib, 'year')), 'cba');
  assert.equal(ids(sortItems(lib, 'rating')), 'cab');
  assert.equal(ids(sortItems(lib, 'runtime')), 'cab');
  assert.equal(ids(sortItems(lib, 'title')), 'bca');
});

test('sorts without data are not offered', () => {
  assert.deepEqual(availableSorts(lib), ['added', 'title', 'year', 'rating', 'runtime']);
  assert.deepEqual(availableSorts([{ title: 'x', added: 1 }, { title: 'y', added: 2 }]), ['added', 'title']);
});
