'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { saveImage, refresh, loadIndex, movieInfo } = require('../electron/artwork');
const { artworkFor, blurb, coverImage, wideImage, episodeImage } = require('../js/artwork.js');

async function temporary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-art-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  return root;
}
const picture = (width, height) => sharp({create:{width,height,channels:3,background:'#253951'}}).jpeg().toBuffer();
const url = path => 'https://static.tvmaze.com/uploads/images/original_untouched/2/' + path + '.jpg';

test('stores HD bytes intact outside the library JSON, generates a small card and reuses both',async t => {
  const root = await temporary(t);
  const bytes = await picture(1920,1080);
  let calls = 0;
  const get = async () => { calls++; return bytes; };
  const art = await saveImage(root, url(10), 'backdrop', get);
  assert.equal(art.width,1920);
  assert.equal(art.height,1080);
  assert.deepEqual(await fs.readFile(path.join(root, art.file)),bytes);
  assert.equal((await sharp(path.join(root,art.card)).metadata()).width,960);
  assert.deepEqual(await saveImage(root,url(10),'backdrop',get),art);
  assert.equal(calls,1);
  await assert.rejects(saveImage(root,'https://static.tvmaze.com.evil.example/a.jpg','poster',get));
  await assert.rejects(saveImage(root,url(11),'poster',async()=>Buffer.from('not an image')));
  await assert.rejects(saveImage(root,url(12),'backdrop',async()=>picture(160,90)));
});

test('maps stills to episode IDs, protects custom images and leaves the saved title untouched',async t => {
  const root = await temporary(t);
  const item = {id:'film',type:'show',title:'Example',tvmazeId:7,cover:'https://static.tvmaze.com/uploads/images/medium_portrait/2/10.jpg',
    seasons:[{episodes:[{tvmazeId:45,season:1,number:1},{tvmazeId:42,season:1,number:2}]}]};
  const library = [item], before = structuredClone(library);
  const getJson = async () => ({id:7,name:'Example',image:{original:url(10)},_embedded:{
    images:[{type:'background',resolutions:{original:{width:1920,height:1080,url:url(12)}}}],
    episodeswithspecials:[{id:42,season:1,number:1,image:{original:url(13)}}]
  }});
  const getImage = async src=>src===url(10)?picture(1000,1500):picture(1920,1080);
  await refresh(root,library,{getJson,getImage});
  assert.deepEqual(library,before);
  const index = await loadIndex(root);
  const entry = artworkFor(item,index);
  assert.equal(entry.poster.width,1000);
  assert.equal(entry.backdrop.height,1080);
  assert.ok(coverImage(item,entry).startsWith('/library/artwork/'));
  assert.equal(wideImage(item,entry,true), '/library/artwork/'+entry.backdrop.file);
  const [unrelated,correct] = item.seasons[0].episodes;
  assert.equal(episodeImage(unrelated,entry),'');
  assert.match(episodeImage(correct,entry),/^\/library\/artwork\//);
  assert.equal(artworkFor({...item,tvmazeId:8},index),undefined);
  assert.equal(coverImage({...item,cover:'data:image/jpeg;base64,a'},entry),'data:image/jpeg;base64,a');
  assert.equal(wideImage({...item,backdrop:'https://example.org/photo'},entry,true),'https://example.org/photo');
  assert.equal(episodeImage({...correct,image:'mine.jpg'},entry),'mine.jpg');
  assert.equal(artworkFor({...item,title:'Another'},index),undefined);
  let count = 0;
  await refresh(root,library,{getJson:async()=>{ count++; },getImage});
  assert.equal(count,0);
});

test('movie search filters conflicting years and unrelated results',async () => {
  const get = async () => ({metas:[{type:'movie',name:'Dune',id:'tt0087182',releaseInfo:'1984'},
    {type:'movie',name:'Dune',id:'tt1160419',releaseInfo:'2021'}]});
  assert.equal((await movieInfo('Dune','2021',get)).imdbId,'tt1160419');
  assert.equal(await movieInfo('Dune','',get),null);
  assert.equal(await movieInfo('Other','2021',get),null);
});

test('a unique matching runtime can resolve a franchise page, but ties never choose a remake', async () => {
  const values = {'tt1111111':'87 min','tt2222222':'120 min'};
  const get = async url => url.includes('/catalog/') ? {metas:Object.keys(values).map(id => ({
    type:'movie',name:'Example',id
  }))} : {meta:{id:url.match(/tt\d+/)[0],runtime:values[url.match(/tt\d+/)[0]],description:'Chosen edition'}};
  const picked = await movieInfo('Example','',get,119);
  assert.equal(picked.imdbId,'tt2222222');
  assert.equal(picked.summary,'Chosen edition');
  values.tt1111111 = '119 min';
  assert.equal(await movieInfo('Example','',get,119),null);
  assert.equal(await movieInfo('/Users/me/Private.mp4','',get),null);
});

test('missing originals use the largest available provider fallback and repair lost thumbnails',async t => {
  const root = await temporary(t);
  const item = {id:'film',title:'Example',type:'movie',imdbId:'tt1234567'};
  const getImage = async src => {
    if (src.includes('/original/')) throw new Error('not available');
    return src.includes('/poster/') ? picture(780,1170) : picture(1280,720);
  };
  const getJson = async () => ({});
  const entry = (await refresh(root,[item],{getImage,getJson})).film;
  assert.equal(entry.poster.width,780);
  assert.equal(entry.backdrop.width,1280);
  const card = path.join(root,'library/artwork',entry.poster.card);
  await fs.unlink(card);
  await refresh(root,[item],{getImage,getJson});
  assert.ok((await fs.stat(card)).size);
});

test('the local service serves saved art and keeps temporary files and stale entries private', async t => {
  const {startServer,saveLibrary} = require('../electron/server');
  const root = await temporary(t);
  const item = {id:'a',title:'Example',type:'movie',imdbId:'tt1234567'};
  const library = [item,{...item,id:'deleted'}];
  const getImage = async src=>src.includes('poster')?picture(960,1440):picture(1920,1080);
  const index = await refresh(root,library,{getImage,getJson:async()=>({})});
  await saveLibrary(root,{library:[item]});
  const {server} = await startServer(root,0,root);
  t.after(() => new Promise(resolve=>server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const data = await (await fetch(base+'/api/artwork')).json();
  assert.deepEqual(Object.keys(data),['a']);
  const poster = await fetch(base+coverImage(item,index.a));
  assert.equal(poster.headers.get('content-type'),'image/webp');
  assert.match(poster.headers.get('cache-control'), /private.+immutable/);
  assert.equal((await fetch(base+'/library/artwork/index.json')).status,404);
  assert.equal((await fetch(base+'/api/artwork/refresh',{method:'POST',headers:{Origin:'https://example.org'}})).status,403);
  const upload = await fetch(base+'/api/artwork/upload',{method:'POST',body:await picture(1400,2100)});
  assert.equal(upload.status,200);
  assert.equal((await upload.json()).width,1400);
  assert.equal((await fetch(base+'/api/artwork/upload',{method:'POST',body:'invalid'})).status,400);
});

test('only upgrades episode frames when the second catalogue agrees on the episode title and position',async t=>{
  const root = await temporary(t);
  const item = {id:'series',type:'show',title:'Example',tvmazeId:4,
    seasons:[{episodes:[{tvmazeId:1,season:1,number:1},{tvmazeId:2,season:1,number:2}]}]};
  const getJson = async url => url.includes('tvmaze') ? {id:4,externals:{imdb:'tt1456789'},_embedded:{
    episodeswithspecials:[{id:1,season:1,number:1,name:'Pilot',image:{original: 'https://static.tvmaze.com/uploads/images/original_untouched/2/1.jpg'}},
      {id:2,season:1,number:2,name:'Reunion'}]
  }} : {meta:{id:'tt1456789',videos:[{season:1,episode:1,name:'Pilot'},{season:1,episode:2,name:'Different episode'}]}};
  const getImage = async url => url.includes('episodes.metahub') ? picture(1920,1080) :
    url.includes('tvmaze') ? picture(480,270) : (url.includes('poster') ? picture(780,1170) : picture(1920,1080));
  const result = await refresh(root,[item],{getJson,getImage});
  assert.equal(result.series.episodes['id-1'].width,1920);
  assert.equal(result.series.episodes['id-2'],undefined);
});

test('hydrating a catalogue result returns the selected film’s synopsis and genres', async()=>{
  const get = async url => url.includes('/catalog/') ? {metas:[{type:'movie',name:'Example',id:'tt1234567',releaseInfo:2015}]} :
    {meta:{id:'tt1234567',name:'Example',releaseInfo:2016,description:'A test film.',genres:['Comedy']}};
  const info = await movieInfo('Example','2015',get);
  assert.equal(info.summary,'A test film.');
  assert.deepEqual(info.genres,['Comedy']);
  assert.equal(info.year,'2015');
});

test('keeps genres, director, year and a one-line description beside the pictures and asks for them once', async t => {
  const root = await temporary(t);
  const library = [{id:'film',type:'movie',title:'Example',imdbId:'tt1234567',backdrop:'mine',cover:'mine'},
    {id:'series',type:'show',title:'Example',tvmazeId:4,backdrop:'mine',cover:'mine'},
    {id:'away',type:'movie',title:'Offline',imdbId:'tt7654321',backdrop:'mine',cover:'mine'}];
  const before = structuredClone(library);
  let online = false, calls = 0;
  const getJson = async url => {
    calls++;
    if (url.includes('tt7654321') && !online) throw new Error('offline');
    if (url.includes('tvmaze')) return {id:4,genres:['Fantasy','Family'],externals:{imdb:'tt1456789'}};
    const id = url.match(/tt\d+/)[0];
    return {meta:{id,genres:['Horror','Sci-Fi'],director:['Ana Lind','Bo Ek','Cy Dahl'],releaseInfo:'2019–2022',
      description:'A complete sentence. A cut one ...'}};
  };
  let index = await refresh(root,library,{getJson});
  assert.deepEqual(library,before);
  assert.deepEqual([index.film.genres,index.film.director,index.film.year,index.film.about],
    [['Horror','Sci-Fi'],'Ana Lind and Bo Ek','2019','A complete sentence.']);
  assert.deepEqual(index.series.genres,['Horror','Sci-Fi','Fantasy']);
  assert.equal(index.away.genres,undefined);
  online = true;
  calls = 0;
  index = await refresh(root,library,{getJson});
  assert.equal(calls,1);
  assert.deepEqual((await loadIndex(root)).away.genres,['Horror','Sci-Fi']);
  await refresh(root,library,{getJson});
  assert.equal(calls,1);
});

test('the short description is made of whole sentences', () => {
  const long = 'This one goes on ' + 'and on '.repeat(24) + 'until the end.';
  assert.equal(blurb({subtitle:`From a book by George R.R. Martin. ${long} Then it stops.`},null),'From a book by George R.R. Martin.');
  assert.equal(blurb({subtitle:'A film by Dr. Lind. It was shot in a single ni'},{about:'She has one night. Then the ice breaks.'}),
    'She has one night. Then the ice breaks.');
  assert.equal(blurb({subtitle:'My own words.'},{about:'The catalogue’s words.'}),'My own words.');
  assert.equal(blurb({subtitle:long},null),long);
  assert.equal(blurb({},null),'');
});
