'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { wikiGenres, wikiPoster } = require('../js/wikimeta.js');

test('genres come from the lead sentence, not the plot', () => {
  assert.deepEqual(wikiGenres('2014 film by Christopher Nolan',
    'Interstellar is a 2014 epic science fiction drama film directed by Christopher Nolan. A war horror follows.'),
  ['Science-Fiction', 'Drama']);
  assert.deepEqual(wikiGenres('American romantic comedy film', ''), ['Comedy', 'Romance']);
  assert.equal(wikiGenres('2010 film', 'Foo is a 2010 film about a war.'), null);
});

test('poster prefers a sharper image without exceeding the original', () => {
  const thumb = 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/P.jpg/330px-P.jpg';
  assert.equal(wikiPoster({ thumbnail: { source: thumb }, originalimage: { source: 'o.jpg', width: 4000 } }),
    'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/P.jpg/960px-P.jpg');
  assert.equal(wikiPoster({ thumbnail: { source: thumb }, originalimage: { source: 'o.jpg', width: 800 } }), 'o.jpg');
  assert.equal(wikiPoster({ thumbnail: { source: thumb } }), thumb);
  assert.equal(wikiPoster({}), '');
});
