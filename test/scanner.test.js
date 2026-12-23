'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVideo } = require('../electron/scanner');

test('scanner parses a conventional TV episode filename', () => {
  const item = parseVideo('/media/The.Show.S02E03.1080p.mkv', '/media');
  assert.equal(item.kind, 'episode');
  assert.equal(item.show, 'The Show');
  assert.equal(item.season, 2);
  assert.equal(item.episode, 3);
});

test('scanner removes release noise while preserving movie year', () => {
  const item = parseVideo('/media/Movies/Arrival.2016.2160p.BluRay.x265.mkv', '/media');
  assert.equal(item.kind, 'movie');
  assert.equal(item.title, 'Arrival');
  assert.equal(item.year, '2016');
});

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { scanRoots } = require('../electron/scanner');

test('numbered episode files inherit the show and season, including specials and season folder roots', () => {
  for (const [file, root, season, episode, title] of [
    ['/tv/The Bear/Season 2/03.mp4','/tv',2,3,'The Bear'],
    ['/tv/The Bear/S3-English/04 - Violet.mkv','/tv',3,4,'The Bear'],
    ['/tv/The Bear/Specials/E01.mp4','/tv/The Bear',0,1,'The Bear'],
    ['/tv/The Bear/Season 02/Episode 5.mkv','/tv/The Bear/Season 02',2,5,'The Bear'],
    ['/tv/怪物/Season 1/9.mp4','/tv',1,9,'怪物'],
    ['/tv/Show.Name (2017)/Season_03/01_Pilot.mkv','/tv',3,1,'Show Name']
  ]) {
    const parsed = parseVideo(file,root);
    assert.deepEqual([parsed.kind,parsed.show,parsed.season,parsed.episode],['episode',title,season,episode],file);
  }
  assert.equal(parseVideo('/movies/1917.mp4','/movies').kind,'movie');
});

test('release groups, year titles and sequel numbers survive filename cleanup', () => {
  for (const [name, title, year] of [
    ['1917.2019.1080p.WEB-DL.DDP5.1.x264-GROUP.mkv','1917','2019'],
    ['2001.A.Space.Odyssey.1968.2160p.mkv','2001 A Space Odyssey','1968'],
    ['Blade.Runner.2049.2017.4K.HDR.mkv','Blade Runner 2049','2017'],
    ['Blade Runner 2049.mp4','Blade Runner 2049',''],
    ['[Group] Spider-Man.Homecoming_2017_Remux.mkv','Spider Man Homecoming','2017'],
    ['[Group] Ghost.in.the.Shell.1080p.BluRay.x265-Group.mkv','Ghost In The Shell',''],
    ['X (2022).mkv','X','2022'],
    ['Wall-E (2008) {imdb-tt0910970}.mkv','Wall E','2008'],
    ['The.Web.1947.mp4','The Web','1947']
  ]) {
    const parsed = parseVideo('/movies/'+name,'/movies');
    assert.deepEqual([parsed.title,parsed.year],[title,year],name);
  }
  const episode = parseVideo('/tv/[Group] Shogun (2024)_S01_E02_Servants.of.Two.Masters_1080p_WEB-DL.mkv','/tv');
  assert.deepEqual([episode.show,episode.year,episode.epTitle],['Shogun','2024','Servants Of Two Masters']);
});

test('overlapping roots are deduplicated and a known season anchors bare episode files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'kinoir-scan-'));
  t.after(() => fs.rm(root, {force:true,recursive:true}));
  const dir = path.join(root,'ambiguous');
  await fs.mkdir(dir);
  const known = path.join(dir,'1.mp4');
  for (const file of [known, path.join(dir,'2.mp4'), path.join(root,'Dune_1984.mkv'),path.join(root,'Dune_2021.mkv')])
    await fs.writeFile(file,'');
  const library = [{type:'show',id:'existing',title:'Real Name',seasons:[{episodes:[{season:"3",number:"1",localPath:known}]}]}];
  const result = await scanRoots([root,dir],library);
  assert.deepEqual(result.counts,{files:4,newFiles:3});
  assert.equal(result.shows[0].show,'Real Name');
  assert.equal(result.shows[0].existingId,'existing');
  assert.equal(result.shows[0].episodes[1].season,3);
  assert.deepEqual(result.movies.map(m => m.year).sort(),['1984','2021']);
});

test('a run of numbered files under a named series can be proposed for review on a first scan', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'kinoir-series-'));
  t.after(() => fs.rm(root, {force:true,recursive:true}));
  for (const dir of ['A Show','Movies','Another Show']) {
    await fs.mkdir(path.join(root,dir));
    for (const file of ['01.mp4','2.mkv','03.mp4']) await fs.writeFile(path.join(root,dir,file),'');
  }
  const known = ['01.mp4','2.mkv'].map((file,i)=>({type:'show',id:'s'+i,title:'Show '+i,
    seasons:[{episodes:[{season:1,number:i+1,localPath:path.join(root,'Another Show',file)}]}]}));
  const result = await scanRoots([root],known);
  assert.equal(result.shows.length,1);
  assert.equal(result.shows[0].show,'A Show');
  assert.equal(result.shows[0].inferred,true);
  assert.deepEqual(result.shows[0].episodes.map(x=>x.episode),[1,2,3]);
  assert.equal(result.movies.length,6);
});

test('combined episodes and same-number specials stay distinct', () => {
  const part = parseVideo('/tv/Show.S01E09E10.A_Long_Story.mkv','/tv');
  assert.deepEqual([part.episode,part.episodeEnd,part.epTitle],[9,10,'A Long Story']);
  const {findEpisode} = require('../js/titlematch.js');
  const first = {season:24,number:'',title:'Special One'};
  const second = {season:24,number:'',title:'Special Two'};
  const seasons = [{episodes:[first,second]}];
  assert.equal(findEpisode(seasons,parseVideo('/tv/Show.S24E00.Special_Two.mkv','/tv')),second);
  assert.equal(findEpisode(seasons,parseVideo('/tv/Show.S24E00.Other.mkv','/tv')),null);
  assert.equal(findEpisode(seasons,parseVideo('/tv/Show.S24E00.mkv','/tv')),null);
});

test('scanning the parent media folder ignores the configured ads and previews, including nested scan roots', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'kinoir-excluded-'));
  t.after(() => fs.rm(root, {force:true,recursive:true}));
  const excluded = ['Ads','Previews'].map(name=>path.join(root,name));
  const films = path.join(root,'Ads and other films');
  for (const dir of [...excluded,films]) {
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir,'title.mp4'),'');
  }
  const result = await scanRoots([root,...excluded],[],excluded);
  assert.deepEqual(result.movies.map(movie=>movie.path),[path.join(films,'title.mp4')]);
});
