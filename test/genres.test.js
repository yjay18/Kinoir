'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { genreName, genresOf, genreShelf } = require('../js/genres.js');

test('every spelling of a genre gets one short name', () => {
  assert.deepEqual(['Science-Fiction', 'Sci-Fi', 'sci fi', 'Action & Adventure', 'Thrillers', 'Horror', ''].map(genreName),
    ['Sci-fi', 'Sci-fi', 'Sci-fi', 'Action', 'Thriller', 'Horror', '']);
});

test('a known genre is never mixed with words found in the story', () => {
  const show = { title: 'Peaks', subtitle: 'A ghost story about a family at war.', genre: 'Comedy' };
  assert.deepEqual(genresOf(show, { genres: ['Animation', 'Comedy'] }), ['Comedy', 'Animation']);
  assert.deepEqual(genresOf({ ...show, genre: '' }, undefined), ['Action', 'Horror']);
});

test('genres are ordered by size and never repeat a picture while another is free', () => {
  const items = [['a', 'Horror,Action'], ['b', 'Action,Horror'], ['c', 'Action'], ['d', 'Horror'], ['e', 'Horror'], ['f', 'Drama'],
    ['g', 'Action'], ['h', 'Action']].map(([id, genre]) => ({ id, genre }));
  const shelf = genreShelf(items, genresOf, ['a', 'd']);
  assert.deepEqual(shelf.map(g => [g.name, g.count, g.face.id]), [['Action', 5, 'b'], ['Horror', 4, 'e']]);
  assert.deepEqual(genreShelf(items.slice(0, 1), genresOf, ['a']).map(g => g.face.id), ['a', 'a']);
});
