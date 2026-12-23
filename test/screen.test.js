const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { Readable } = require('node:stream');
const { screenPlayer } = require('../electron/screen');
const { filmContext, moments, fadeAt, askFilm } = require('../electron/film');
const { startServer } = require('../electron/server');
const { phones } = require('../electron/phones');
const { dialogue } = require('../electron/subsync');

async function fixtures(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'kinoir-breaks-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const film = path.join(dir,'fixture.mkv');
  await fs.writeFile(path.join(dir,'fixture.en.srt'),
    '1\n00:00:01,000 --> 00:00:03,200\n<i>Take the train</i>\n\n2\n00:00:06,000 --> 00:00:09,000\nFuture information');
  await fs.writeFile(path.join(dir,'funny.mp4'),'clip');
  await fs.symlink(path.join(dir,'funny.mp4'),path.join(dir,'shortcut.mp4'));
  return {dir,film};
}

test('Ask sees only finished lines, including a real citation at zero seconds', async () => {
  const lines = dialogue('WEBVTT\n\n00:00.000 --> 00:01.200\nA train.\n\n00:02.000 --> 00:03.900\nLater\n\n00:05.000 --> 00:07.000\nFuture');
  const {messages,relevant} = filmContext(lines,3,'Was that a train?',null,{title:'Film',file:'/private/film'});
  const request = JSON.stringify(messages);
  assert.match(request,/A train/);
  assert.doesNotMatch(request,/Later|Future|private/);
  assert.equal(relevant[0].start,0);
  await assert.rejects(askFilm({},'Question',undefined),/Choose a model/);
  assert.equal(fadeAt([55,24,2,0,8,66],3),-1);
  assert.equal(fadeAt([3,5,7,9],2),null);
});

test('Moments finds an episode line and refreshes an edited sidecar without reading video',async t=>{
  const {dir,film} = await fixtures(t);
  const items = [{id:'series',type:'show',seasons:[{episodes:[{},{localPath:film}]}]}];
  const search = () => moments(items,'someone says take the train',new AbortController().signal);
  const hit = (await search())[0];
  assert.deepEqual([hit.id,hit.s,hit.e,hit.start,hit.text,hit.length],['series',0,1,1,'Take the train',9]);
  assert.ok(!JSON.stringify(hit).includes(film));
  await fs.writeFile(path.join(dir,'fixture.en.srt'),'');
  assert.deepEqual(await search(),[]);
});

test('manual cuts keep the same load, require a real folder and restore the pre-break pause state',async t=>{
  const {dir,film} = await fixtures(t);
  const calls = [], events = [];
  const prefs = {adsFolder:dir,ads:{enabled:true,loop:true,shows:true,showEvery:10}};
  const player = screenPlayer({cover:on=>calls.push(on),frame:async()=>'paused picture',command:args=>calls.push(args)},e=>events.push(e),()=>prefs,()=>null);
  const event = (type,value) => player.event({type,value,requestId:11});
  t.after(()=>player.stop());
  assert.deepEqual((await player.refresh()).clips,['funny.mp4']);
  player.start({requestId:11,file:film,title:'Short',show:true});
  event('duration',1400);
  event('loaded');
  event('time',19);
  assert.equal(player.control({action:'loadfile',value:'/tmp/file'}),false);
  assert.equal(player.control({requestId:12,action:'pause'}),false);
  event('pause',true);
  event('cut');
  assert.equal(events.at(-1).loop,true);
  assert.equal(player.snapshot().overlay,'ads');
  assert.equal(JSON.stringify(player.snapshot()).includes(dir),false);
  assert.equal(await player.frame(11),'paused picture','the player has it, wherever the file is');
  assert.equal(player.frame(12),null);
  player.uncover(10);
  assert.equal(player.snapshot().overlay,'ads');
  player.uncover(11);
  assert.deepEqual(calls.at(-1),['set','pause','yes']);
  event('pause',false);
  event('queue');
  assert.ok(player.snapshot().times.includes(619));
  event('queue');
  assert.ok(!player.snapshot().times.includes(619));
  event('time',599);
  assert.equal(player.snapshot().overlay,'');
  event('time',600.2);
  assert.equal(player.snapshot().overlay,'ads');
  assert.equal(events.findLast(e=>e.type==='ads').loop,false);
  player.uncover(11);
  assert.deepEqual(calls.at(-1),['set','pause','no']);
  event('time',598);
  event('time',600.2);
  assert.equal(player.snapshot().overlay,'');
  event('eof',true);
  assert.deepEqual(player.snapshot(),{playing:false});
});

test('a phone is told at once what its buttons did, and its questions come with a new picture',async t=>{
  const {dir,film} = await fixtures(t);
  let pictures = 0;
  const player = screenPlayer({cover(){},command(){},frame:async()=>{ pictures++; }},()=>{},()=>({adsFolder:dir,ads:{enabled:true}}),()=>null);
  const event = (type,value) => player.event({type,value,requestId:11});
  t.after(()=>player.stop());
  await player.refresh();
  player.start({requestId:11,file:film,title:'Short'});
  event('duration',1400);
  event('loaded');
  event('sub-visibility',true);
  event('time',19);
  player.control({action:'seek',value:9999});
  assert.equal(player.snapshot().position,1400);
  player.control({action:'seek',value:29});
  player.control({action:'volume',value:45});
  player.control({action:'queue'});
  const {position,volume,queue,ads,subs} = player.snapshot();
  assert.deepEqual({position,volume,queue,ads,subs},{position:29,volume:45,queue:629,ads:true,subs:true});
  await player.ask('Who is that?');
  assert.equal(pictures,1);
});

test('LAN pairing, separate watch, control and ask grants, origin and revocation',async t=>{
  const air = phones({enabled:true});
  const commands = [];
  const screen = {snapshot:()=>({requestId:8,playing:true}),control:c=>commands.push(c),ask:async()=>({answer:'Test'})};
  const {server} = await startServer(__dirname,0,__dirname,{air,screen});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const host = '192.168.11.2:4174';
  const request = (url,method='GET',cookie='',body='',origin='http://'+host) => new Promise(resolve=>{
    const req = Object.assign(Readable.from([body]),{url,method,socket:{remoteAddress:'192.168.11.5'},headers:{cookie,origin,host}});
    let status,headers;
    server.emit('request',req,{writeHead(s,h){status=s;headers=h;},end(text){resolve({status,headers,text});}});
  });
  const refused = await request('/api/remote');
  assert.equal(refused.status,403);
  assert.equal(JSON.parse(refused.text).ok,false);
  assert.match((await request('/')).text,/name="code"/);
  const stranger = await request('/js/app.js');
  assert.deepEqual([stranger.status,stranger.headers['Content-Type']],[403,'text/html; charset=utf-8']);
  const link='/pair/'+air.status().link;
  const result=await request(link);
  assert.equal(result.status,303);
  const cookie=result.headers['Set-Cookie'].split(';')[0];
  assert.equal((await request(link)).status,403);
  const {code} = air.status();
  assert.equal((await request('/pair','POST','',`code=${code.slice(0,3)}+${code.slice(3)}`)).status,303,'typed with the space it is shown with');
  const send = (action,origin)=>request('/api/remote','POST',cookie,JSON.stringify({action,requestId:8}),origin);
  assert.equal((await send('pause','http://other.invalid')).status,403);
  air.set({can:{control:false,watch:false}});
  assert.equal((await send('pause')).status,403);
  assert.equal((await send('ask')).status,200);
  for (const url of ['/library/library.json','/js/app.js']) assert.equal((await request(url,'GET',cookie)).status,403);
  for (const url of ['/css/moonlight.css','/css/icons/play.svg','/js/remote.js','/js/dom.js','/js/watchpos.js'])
    assert.equal((await request(url,'GET',cookie)).status,404,url+' is let through; this folder has no such file');
  air.set({can:{control:true,ask:false}});
  assert.equal((await send('ask')).status,403);
  assert.equal((await send('pause')).status,200);
  assert.equal(commands.length,1);
  air.forget(air.status().devices[0].id);
  assert.equal((await send('pause')).status,403);
});
