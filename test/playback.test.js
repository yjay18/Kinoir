const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { screenPlayer } = require('../electron/screen');
const { quietPoint } = require('../js/programme');

test('choose a clean chapter or a quiet gap, never a chapter that splits a sentence', () => {
  assert.equal(quietPoint(600,[601],[{start:594,end:605},{start:616,end:624}],30),606);
  assert.equal(quietPoint(600,[601,610],[{start:594,end:605},{start:616,end:624}],30),610);
  assert.equal(quietPoint(600,[],[{start:599,end:603}],30),604);
});

test('breaks follow live mute and volume, preserve mute on replacement and only consume clips reached',async t=>{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'kinoir-ads-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  for (const clip of ['a','b','c']) await fs.writeFile(path.join(dir,clip+'.mp4'),'fixture');
  const prefs = {adsFolder:dir,ads:{enabled:true,loop:true,leveling:false,shuffle:true,shows:true}};
  const events=[], commands=[];
  const player=screenPlayer({cover(){},frame:async()=>null,command:args=>commands.push(args)},e=>events.push(e),()=>prefs);
  t.after(()=>player.stop());
  await player.refresh();
  let requestId=1;
  const event=(type,value)=>player.event({type,value,requestId});
  function start() {
    player.start({requestId,file:path.join(dir,'sample.mkv'),show:true});
    event('loaded'); event('duration',1400);
  }
  start();
  event('time',593);
  event('mute',true); event('volume',45);
  const seen=[];
  for (let i=0;i<7;i++) {
    event('cut');
    const ad=events.at(-1);
    assert.equal(ad.muted,true);
    assert.equal(ad.volume,45);
    assert.equal(ad.list.length,3);
    seen.push(ad.list[0].id);
    assert.equal(player.adStarted(requestId-1,ad.list[0].id),undefined);
    player.adStarted(requestId,ad.list[0].id);
    assert.equal(player.control({action:'mute'}),true);
    assert.deepEqual(commands.at(-1),['cycle','mute']);
    event('mute',false);
    assert.equal(events.at(-1).type,'ad-audio');
    assert.equal(events.at(-1).muted,false);
    event('volume',25);
    assert.equal(events.at(-1).volume,25);
    event('mute',true); event('volume',45);
    player.uncover(requestId);
    if (!i) {
      event('time',598); event('time',600.2);
      assert.notEqual(player.snapshot().overlay,'ads','no second break just after returning');
      requestId++;
      start();
    }
  }
  for(const i of [0,3]) assert.equal(new Set(seen.slice(i,i+3)).size,3);
  assert.ok(seen.every((id,i)=>!i || seen[i-1]!==id));
});

const MB = 1024 * 1024;
// The boxes an MP4 is made of, each [type, size]; only the headers matter here.
function boxes(...list) {
  const head = Buffer.alloc(4 * MB);
  let at = 0;
  for (const [type, size] of list) {
    if (at + 8 > head.length) break;
    head.writeUInt32BE(size, at);
    head.write(type, at + 4, 'latin1');
    at += size;
  }
  return head;
}

test('an opening fetches the index wherever the file keeps it, and the scene to resume from', () => {
  const { openingRanges } = require('../electron/drive');
  const size = 600 * MB, ahead = 4 * MB;
  const inMegabytes = ranges => ranges.map(range => range.map(n => Math.round(n / MB)));
  const early = boxes(['ftyp', 32], ['moov', 6 * MB], ['mdat', 594 * MB]);
  const late = boxes(['ftyp', 32], ['mdat', 594 * MB], ['moov', 6 * MB]);
  const other = Buffer.alloc(4 * MB);
  const short = boxes(['ftyp', 32], ['moov', MB], ['mdat', 599 * MB]);
  assert.deepEqual(openingRanges(short, size, 0, ahead), [], 'one piece holds a short index and enough film to start');
  const tagged = boxes(['ftyp', 32], ['moov', MB], ['mdat', 597 * MB], ['free', 2 * MB]);
  assert.deepEqual(inMegabytes(openingRanges(tagged, size, 0, ahead)), [[598, 600]], 'a player looks behind the pictures too');
  assert.deepEqual(inMegabytes(openingRanges(early, size, 0, ahead)), [[4, 8]], 'the rest of a long index and the first scene');
  assert.deepEqual(inMegabytes(openingRanges(late, size, 0, ahead)), [[594, 600]]);
  assert.deepEqual(inMegabytes(openingRanges(other, size, 0, ahead)), [], 'an MKV starts without its index');
  assert.deepEqual(inMegabytes(openingRanges(early, size, 300 * MB, ahead)), [[4, 6], [294, 304]]);
  assert.deepEqual(inMegabytes(openingRanges(late, size, 300 * MB, ahead)), [[594, 600], [294, 304]]);
  assert.deepEqual(inMegabytes(openingRanges(other, size, 300 * MB, ahead)), [[596, 600], [294, 304]]);
  assert.deepEqual(inMegabytes(openingRanges(late, size, null, ahead)), [[594, 600]], 'no known place: the index only');
  assert.deepEqual(openingRanges(other.subarray(0, 100), 100, 0, ahead), [], 'a small file is complete after the first piece');
});

test('prebuffer reports each piece, reads nothing twice and honors cancellation', async t => {
  const { prebuffer } = require('../electron/drive');
  const reads = [], progress = [], size = 600 * MB, cancel = new AbortController();
  const late = boxes(['ftyp', 32], ['mdat', 594 * MB], ['moov', 6 * MB]);
  let closed = 0;
  t.mock.method(fs, 'open', async () => ({ stat: async () => ({ size }), close: async () => { closed++; },
    read: async (buffer, _offset, length, at) => { reads.push([at / MB, length / MB]); if (!at) late.copy(buffer); return { bytesRead: length }; } }));
  const { signal } = new AbortController();
  await prebuffer('film', { at: 300 * MB }, signal, (got, need, asking) => progress.push([got, need, asking].map(n => Math.round(n / MB))));
  assert.deepEqual(reads.map(r => r.map(Math.round)), [[0, 4], [594, 6], [294, 10]]);
  assert.deepEqual(progress, [[0, 12, 4], [4, 20, 6], [10, 20, 10], [20, 20, 0]]);
  progress.length = 0;
  await prebuffer('film', { at: null }, signal, (...n) => progress.push(n.map(n => Math.round(n / MB))));
  assert.deepEqual(progress.at(-1), [10, 14, 4], 'the scene the player finds itself is still to come');
  reads.length = 0;
  await assert.rejects(prebuffer('film', { at: 0 }, cancel.signal, () => cancel.abort()), { name: 'AbortError' });
  assert.equal(reads.length, 1, 'no further piece after giving up');
  await assert.rejects(prebuffer('film', {}, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(closed, 3);
});

test('read-ahead grows its requests, follows a jump and survives a moment offline', async t => {
  const { readAhead } = require('../electron/drive');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reads = [], cancel = new AbortController(), size = 900 * MB;
  let now = 100 * MB, gate = Promise.withResolvers(), offline = false;
  t.mock.method(fs, 'open', async () => ({ stat: async () => ({ size }), close: async () => {},
    read: async (_buffer, _offset, length, at) => {
      reads.push([at / MB, length / MB]);
      await gate.promise;
      if (offline) throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
      return { bytesRead: length };
    } }));
  const step = async () => { const { resolve } = gate; gate = Promise.withResolvers(); resolve(); await new Promise(setImmediate); };
  const done = readAhead('film', () => now, cancel.signal);
  await new Promise(setImmediate);
  await step(); await step(); await step();
  assert.deepEqual(reads, [[100, 4], [104, 8], [112, 16], [128, 16]]);
  now = 98 * MB;                       // audio lies a little before the picture: not a jump
  await step();
  assert.deepEqual(reads.at(-1), [144, 16]);
  now = 500 * MB;
  await step();
  assert.deepEqual(reads.at(-1), [500, 4], 'starts over where the film is now');
  offline = true;
  await step();
  const count = reads.length;
  offline = false;
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  assert.equal(reads.length, count + 1, 'asks again after a pause');
  assert.deepEqual(reads.at(-1), [500, 4]);
  cancel.abort();
  await step();
  await done.catch(() => {});
  assert.equal(reads.length, count + 1);
});

test('Drive read-ahead starts once during the final two minutes, respects pause and can be disabled',async t=>{
  const next=path.join(os.homedir(),'Library/CloudStorage/GoogleDrive-fixture/Next.mkv');
  const player=screenPlayer({command(){}},()=>{},()=>({}));
  t.after(()=>player.stop());
  const opens=[], reads=[];
  const open=fs.open;
  t.mock.method(fs,'open',async (file,...args)=>{
    if (file!==next) return open(file,...args);
    opens.push(file);
    return {stat:async()=>({size:512*1024*1024}),close:async()=>{},
      read:async (_buf,_offset,len)=>{ reads.push(len); return {bytesRead:len}; }};
  });
  const event=(type,value)=>player.event({type,value,requestId:11});
  for (const prefetch of [0,8]) {
    player.start({requestId:11,file:'/missing',show:true,next,prefetch});
    event('duration',1400); event('loaded'); event('time',1279);
    assert.equal(opens.length,0);
    event('pause',true); event('time',1280);
    assert.equal(opens.length,0);
    event('pause',false); event('time',1281); event('time',1282);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(opens.length,Number(Boolean(prefetch)));
    assert.equal(reads.reduce((sum,n)=>sum+n,0),prefetch*1024*1024);
  }
});

test('chapter skips preserve cold opens and postcredits, ignore ordinary scenes and protect manual replays',()=>{
  const { chapterSegments } = require('../electron/segments');
  const chapters=[{title:'Cold open',time:0},{title:'OP',time:54},{title:'Episode',time:143},
    {title:'End of the Road',time:812},{title:'Ending Credits',time:1240},{title:'After credits',time:1340}];
  assert.deepEqual(chapterSegments(chapters,1400),[{kind:'intro',start:54,end:143},{kind:'credits',start:1240,end:1340}]);
  assert.deepEqual(chapterSegments([{title:'Opening',time:0}],1400),[]);
  assert.deepEqual(chapterSegments([{title:'Credits',time:1190}],1400),[{kind:'credits',start:1190,end:1400}]);
  const commands=[];
  const player=screenPlayer({command:args=>commands.push(args)},()=>{},()=>({}));
  const event=(type,value)=>player.event({type,value,requestId:1});
  for (const skipMode of ['ask','auto','off']) {
    commands.length=0;
    player.start({requestId:1,show:true,file:'/missing',skipMode});
    event('chapters',chapters); event('duration',1400); event('loaded');
    event('time',52); event('time',55);
    if(skipMode==='ask') {
      assert.equal(player.snapshot().segment,'intro');
      assert.equal(player.control({action:'skip-segment'}),true);
    }
    event('time',145); event('time',60);
    assert.deepEqual(commands.filter(c=>c[0]==='seek'),skipMode==='off'?[]:[['seek','143','absolute+exact']]);
    event('time',1241);
    if (skipMode==='ask') {
      assert.equal(player.snapshot().segment,'credits');
      event('skip-segment');
      assert.deepEqual(commands.at(-1),['seek','1340','absolute+exact']);
    }
    player.stop();
  }
});

function pcm(seconds,seed) {
  const b=Buffer.alloc(8000*seconds);
  for(let i=0;i<seconds*4000;i++){
    if (i%400===0) seed=(seed*16807)%2147483647;
    const frame=seed%23;
    b.writeInt16LE(Math.round(180*(1+frame)*Math.sin(i*(.1+frame/11))),2*i);
  }
  return b;
}

test('repeating audio is found at different offsets and gains, silence and unrelated content are rejected',async()=>{
  const { fingerprint, compare }=require('../electron/segments');
  const repeatedSection=(a,b)=>compare(a,b,new AbortController().signal);
  const shared=pcm(42,13), louder=Buffer.from(shared);
  for(let i=0;i<shared.length;i+=2) louder.writeInt16LE(2*shared.readInt16LE(i),i);
  const a=fingerprint(Buffer.concat([pcm(16,123),shared,pcm(20,36)]));
  const b=fingerprint(Buffer.concat([pcm(3,132),Buffer.alloc(216),louder,pcm(22,76)]));
  const found=await repeatedSection(a,b);
  assert.ok(Math.abs(found.start-16)<2 && Math.abs(found.end-58)<2,JSON.stringify(found));
  assert.equal(await repeatedSection(a,fingerprint(pcm(78,999))),null);
  const quiet=fingerprint(Buffer.alloc(8000*80));
  assert.equal(await repeatedSection(quiet,quiet),null);
});

test('loud ads are attenuated against the programme without ever boosting quiet ads',()=>{
  const { adGain } = require('../electron/film');
  assert.ok(Math.abs(adGain(-24,-12)-.251)<.01);
  assert.equal(adGain(-20,-26),1);
  assert.ok(adGain(undefined,undefined)<1);
});

test('bundled ffmpeg measures actual levels and finds both opening and ending themes',async t=>{
  const { execFileSync }=require('node:child_process');
  const { loudness }=require('../electron/film');
  const { matchThemes }=require('../electron/segments');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'kinoir-theme-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  process.env.FFMPEG_PATH=require('ffmpeg-static');
  const episode=(offset,gain)=>{
    const file=path.join(dir,offset+'.flac');
    const tail=offset===12 ? 5 : 17;
    const data=Buffer.concat([Buffer.alloc(8000*offset),pcm(60,47),Buffer.alloc(8000*(380-tail-offset)),pcm(60,11),Buffer.alloc(8000*tail)]);
    execFileSync(process.env.FFMPEG_PATH,['-v','error','-f','s16le','-ar','4000','-ac','1','-i','pipe:0',
      '-af','volume='+gain,'-ar','16000','-threads','1',file],{input:data});
    return file;
  };
  const a=episode(12,1),b=episode(34,.5),signal=new AbortController().signal;
  const delta=await loudness(a,14,signal)-await loudness(b,36,signal);
  assert.ok(Math.abs(delta-6)<.5,'measured difference '+delta);
  const hits=[];
  await matchThemes(a,b,500,[],signal,m=>hits.push(m));
  assert.deepEqual(hits.map(m=>m.kind),['intro','credits']);
  assert.ok(Math.abs(hits[0].start-12)<4 && Math.abs(hits[0].end-72)<4,JSON.stringify(hits));
  assert.ok(Math.abs(hits[1].start-435)<4 && Math.abs(hits[1].end-495)<4,JSON.stringify(hits));
});
