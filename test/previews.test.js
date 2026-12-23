'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createPreviewStore } = require('../electron/previews');
const { startServer } = require('../electron/server');
const media = require('../electron/media');

process.env.FFMPEG_PATH = require('ffmpeg-static');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-previews-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const folder = path.join(root, 'Drive', 'Previews');
  await fs.mkdir(folder,{recursive:true});
  const store = createPreviewStore(root, folder);
  return {root, folder, store};
}

test('Drive previews keep legacy clips and report the real generation of each file', async t => {
  const {root, folder, store} = await fixture(t);
  await fs.writeFile(path.join(folder, 'old.mp4'), 'old');
  await fs.writeFile(path.join(folder, 'current.mp4'), 'hd');
  await fs.writeFile(path.join(folder, 'unfinished.tmp.mp4'), 'partial');
  await fs.writeFile(path.join(folder, 'previews.jsonl'),
    'broken\n{"id":"current","version":3,"width":1920,"height":804}\n{"id":"gone","version":3}\n');
  await fs.symlink(path.join(folder, 'current.mp4'), path.join(folder, 'link.mp4'));
  const entries = await store.listAvailable();
  assert.deepEqual(entries.map(e=>[e.id,e.version]), [['current',3],['old',2]]);
  assert.equal(entries[0].width,1920);
  assert.throws(() => store.clipPath('../outside'));
  const {server} = await startServer(root,0,root,{previews:store});
  const {port} = server.address();
  t.after(() => server.close());
  const get = (url, opts) => fetch('http://127.0.0.1:'+port+url,opts);
  for (const prefix of ['/library/previews/', '/preview/']) {
    const partial = await get(prefix+'old.mp4',{headers:{Range:'bytes=1-2'}});
    assert.equal(partial.status,206);
    assert.equal(await partial.text(),'ld');
    assert.equal((await get(prefix+'link.mp4')).status,404);
  }
  assert.equal((await get('/library/previews/previews.jsonl')).status,404);
  const manifest = await (await get('/library/previews.jsonl')).text();
  assert.match(manifest,/current/);
  assert.doesNotMatch(manifest,/broken|gone/);
  const list = await (await get('/api/preview/list')).json();
  assert.equal(list.entries.length,2);
  assert.ok(!JSON.stringify(list).includes(folder));
  const cached = await get('/api/preview/build',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'old',upgrade:true})});
  assert.equal((await cached.json()).cached,true);
  await fs.rename(folder,folder+'-offline');
  await assert.rejects(store.build('old','missing'));
  await assert.rejects(fs.stat(folder),{code:'ENOENT'});
});

test('a failed upgrade preserves the clip, then a real source replaces it at native resolution with sound', async t => {
  const {folder,store,root} = await fixture(t);
  const before = store.clipPath('film');
  await fs.writeFile(before, 'original');
  await fs.writeFile(before+'.jpg','old still');
  await assert.rejects(store.build('film',path.join(root,'unavailable.mp4')));
  assert.equal(await fs.readFile(before,'utf8'),'original');
  const source = path.join(root,'film.mp4');
  execFileSync(require('ffmpeg-static'),['-v','error','-f','lavfi','-i','color=blue:s=1280x720:r=24',
    '-f','lavfi','-i','sine=frequency=300','-t','34','-c:v','libx264','-preset','ultrafast','-g','24','-c:a','aac',source]);
  const result = await store.build('film',source);
  assert.equal(result.version,3);
  assert.equal(result.width,1280);
  assert.equal(result.height,720);
  const info = await media.probe(before);
  assert.equal(info.acodec,'aac');
  assert.equal(info.vcodec,'h264');
  assert.equal(info.fps,24);
  assert.ok(info.duration>9 && info.duration<11);
  const image = await store.still('film');
  assert.equal((await media.probe(image)).width,1280);
  assert.deepEqual((await store.listAvailable())[0],result);
  assert.equal(await fs.readFile(path.join(folder,'previews.jsonl'),'utf8'),JSON.stringify(result)+'\n');
});

test('wide sources fit 1080p without stretching or adding an audio track', async t => {
  const {root, store} = await fixture(t);
  const source = path.join(root,'wide.mp4');
  execFileSync(media.ffmpegPath(),['-v','error','-f','lavfi','-i','color=gray:s=2048x864:r=8',
    '-t','32','-c:v','libx264','-preset','ultrafast','-g','8',source]);
  const result = await store.build('wide',source);
  assert.deepEqual([result.width,result.height],[1920,810]);
  assert.equal((await media.probe(store.clipPath('wide'))).acodec,'');
});
