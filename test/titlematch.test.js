'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findLibraryTitleMatch, mediaTitleKey, bestMatch, releaseYear, splitTitle } = require('../js/titlematch.js');

test('distinguishes remakes and keeps the release year separate from the title', () => {
  const versions = [{ type:'movie', title:'Dune', wikiTitle:'Dune (1984 film)' },
    { type:'movie', title:'Dune', subtitle:'Dune is a 2021 American epic science fiction film.' }];
  assert.equal(findLibraryTitleMatch(versions,'movie','Dune','2021'), versions[1]);
  assert.equal(findLibraryTitleMatch(versions,'movie','Dune (1984 film)'), versions[0]);
  assert.equal(findLibraryTitleMatch(versions,'movie','Dune'), null);
  assert.equal(findLibraryTitleMatch(versions.slice(0,1),'movie','Dune','2021'), null);
  assert.equal(releaseYear({title:'1917', subtitle:'1917 is a 2019 war film set during the First World War.'}), '2019');
  assert.equal(releaseYear({title:'Interstellar', subtitle:'In 2067, a pilot leaves Earth.'}), '');
  assert.deepEqual(splitTitle('2001 A Space Odyssey (1968 film)'), {title:'2001 A Space Odyssey', year:'1968'});
  assert.deepEqual(splitTitle('Blade Runner 2049'), { title:'Blade Runner 2049', year:'' });
});

test('keeps Unicode titles distinct and recognises accents, punctuation and compacted release names', () => {
  assert.notEqual(mediaTitleKey('怪物'), mediaTitleKey('別離'));
  const show = {title:'Shōgun', year:'2024'};
  assert.equal(bestMatch('Shogun', [show]), show);
  const movie = {title:'Spider-Man: Homecoming', year:'2017'};
  assert.equal(bestMatch('SpidermanHomecoming', [movie], 2017), movie);
  assert.equal(bestMatch('Spider-Man 3', [movie]), null);
  assert.equal(bestMatch('Spider-Man Homecoming', [movie], 2018), null);
  assert.equal(bestMatch('TheLastOfUs', [{title:'The Last of Us', year:2023}])?.year, 2023);
});

test('prefers a typed, dated match and never picks the first unrelated search result', () => {
  const results = [{type:'movie',title:'Fargo',year:1996},{type:'show',title:'Fargo',year:2014}];
  assert.equal(bestMatch('Fargo', results, '', 'show'), results[1]);
  assert.equal(bestMatch('Fargo', results, 2014, 'movie'), null);
  assert.equal(bestMatch('Fargo', [{title:'Fargo: Season One'}, {title:'Faraway'}]), null);
  assert.equal(bestMatch('The Office', [{title:'The Office', year:2001},{title:'The Office',year:2005}]), null);
  assert.equal(bestMatch('Interstllar', [{title:'Interstellar',year:2014}],2014)?.title, 'Interstellar');
  assert.equal(bestMatch('Interstllar', [{title:'Interstellar',year:2014}]), null);
});

test('library health flags ambiguous film pages and short-film runtime conflicts without requiring AI', () => {
  const {movieWarning} = require('../js/titlematch.js');
  const film = {type:'movie',runtime:122};
  assert.ok(movieWarning({...film,subtitle:'Example may refer to a book or a film.'}));
  assert.ok(movieWarning({...film,subtitle:'Example is a Canadian short animated film.'}));
  assert.ok(movieWarning({...film,subtitle:'Example is an American science fiction media franchise.'}));
  assert.equal(movieWarning({...film,subtitle:'Example is a 2022 film in the Example franchise.'}),'');
  assert.equal(movieWarning({...film,runtime:7,subtitle:'Example is a short film.'}),'');
});
