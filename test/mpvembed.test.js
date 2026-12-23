'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { loadOptions } = require('../electron/mpvembed');

test('Drive load options quote the title, floor the start and read ahead', () => {
  const file = path.join(os.homedir(), 'Library', 'CloudStorage', 'GoogleDrive-a@b.c', 'My Drive', 'x.mkv');
  assert.equal(loadOptions(file, 'A, B', 12.7),
    'pause=no,force-media-title=%4%A, B,start=12,cache=yes,demuxer-max-bytes=64MiB,demuxer-max-back-bytes=64MiB,cache-pause-wait=2,sub-auto=no,cover-art-auto=no');
});

test('each load unpauses only the incoming file', () => {
  assert.equal(loadOptions('/Users/someone/Movies/x.mkv', '', 0), 'pause=no');
});

const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

function player() {
  const starts = [], commands = [], events = [], blockers = new Set();
  let stops = 0, teardown = Promise.resolve(), blockerId = 0, nativePip = false, visible = false, attached = true;
  const addon = {
    start(_libs, _handle, callback) { starts.push(callback); },
    command(args, id) { commands.push({ args: Array.from(args), id }); },
    stop() { stops++; nativePip = false; return teardown; },
    setNext() {}, hide() { visible = false; }, reveal() { visible = attached; return visible; }, pip(on) { nativePip = on; }, setRight() {}
  };
  const powerSaveBlocker = {
    start(type) { assert.equal(type, 'prevent-display-sleep'); const id = blockerId++; blockers.add(id); return id; },
    stop(id) { assert.ok(blockers.delete(id)); }
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../electron/mpvembed.js'), 'utf8'), {
    module, __dirname: path.join(__dirname, '../electron'), Buffer, Date, setTimeout, clearTimeout, process: { platform: 'darwin' },
    require(name) {
      if (name === './native/kinoir_mpv.node') return addon;
      if (name === './subtitle-timing') return require('../electron/subtitle-timing');
      if (name === './drive') return { isDrivePath: file => file.startsWith('/drive/') };
      if (name === 'fs') return { existsSync: () => true };
      if (name === 'electron') return { powerSaveBlocker };
      return require(name);
    }
  });
  const api = module.exports;
  const win = Object.assign(new EventEmitter(), {
    simple: false, native: false, exitCalls: 0,
    isDestroyed: () => false,
    getNativeWindowHandle: () => Buffer.alloc(8),
    isFullScreen() { return this.native; },
    setFullScreen(value) { assert.equal(value, false); this.exitCalls++; },
    isSimpleFullScreen() { return this.simple; },
    setSimpleFullScreen(value) { this.simple = value; },
    setWindowButtonPosition(place) { this.buttons = place; }
  });
  return { api, win, events, starts, commands, blockers,
    get stops() { return stops; },
    get visible() { return visible; },
    setAttached(value) { attached = value; },
    get nativePip() { return nativePip; },
    holdTeardown() { const pending = Promise.withResolvers(); teardown = pending.promise; return pending.resolve; },
    play(requestId = 1, { file = '/episode.mkv', ...options } = {}) {
      return api.play(win, file, { requestId, ...options }, '', e => events.push(e));
    },
    emit(type, value, index = starts.length - 1, id = commands.filter(c => c.args[0] === 'loadfile').at(-1)?.id) {
      starts[index](type, value, id);
    }
  };
}

test('subtitles beside a Drive film are looked for only once it has opened', async () => {
  const p = player(), looks = () => p.commands.filter(c => c.args[0] === 'rescan-external-files').length;
  await p.play(1);
  p.emit('file-loaded');
  assert.equal(looks(), 0, 'mpv finds the ones beside a local film itself');
  await p.play(2, { file: '/drive/film.mp4' });
  assert.equal(looks(), 0);
  p.emit('file-loaded');
  assert.equal(looks(), 1);
});

test('episode selections are bound to the menu load and a playable coordinate', async () => {
  const p = player();
  const series = { s: 0, e: 0, seasons: [{ name: 'Season 1', episodes: ['First', null, 'Last'] }] };
  await p.play(12, { series });
  p.emit('file-loaded');
  await p.play(13, { series });
  p.emit('file-loaded');
  for (const message of ['episode:1:0:2', 'episode:2:0:1', 'episode:2:0:20', 'episode:2:-1:2', 'episode:2:0:2:extra'])
    p.emit('message', message);
  assert.equal(p.events.length, 0);
  p.emit('message', 'episode:2:0:2');
  assert.deepEqual({ ...p.events[0] }, { type: 'episode', s: 0, e: 2, requestId: 13 });
});

test('reusing a loaded engine rejects old callbacks, old load IDs and pre-load progress/EOF', async () => {
  const p = player();
  assert.equal(await p.play(10), true);
  assert.equal(p.win.simple, true);
  p.emit('file-loaded');
  p.emit('pause', false);
  assert.equal(p.blockers.size, 1);
  p.emit('time-pos', 120);
  const oldId = p.commands.filter(c => c.args[0] === 'loadfile').at(-1).id;
  assert.equal(await p.play(11), true);
  assert.equal(p.stops, 0);
  assert.equal(p.blockers.size, 0);
  const before = p.events.length;
  p.emit('eof-reached', true, 0, oldId);
  p.emit('eof-reached', true, 1, oldId);
  p.emit('duration', 900, 1, oldId);
  p.emit('time-pos', 800);
  p.emit('eof-reached', true);
  assert.equal(p.events.length, before);
  p.emit('file-loaded');
  p.emit('duration', 60);
  p.emit('pause', false);
  assert.equal(p.events.at(-1).requestId, 11);
  assert.equal(p.events.at(-1).value, 60);
  assert.equal(p.blockers.size, 1);
  assert.ok(p.commands.filter(c => c.args[0] === 'loadfile').every(c => c.args[4] === 'pause=no'));
  assert.ok(!p.commands.some(c => c.args[0] === 'set' && c.args[1] === 'pause'));
  await p.api.stop();
  assert.equal(p.win.simple, false);
  assert.equal(p.blockers.size, 0);
});

test('rapid replacements cancel a loading engine and wait for teardown; only latest starts', async () => {
  const p = player();
  await p.play(1);
  const finish = p.holdTeardown();
  const second = p.play(2);
  const third = p.play(3);
  assert.equal(p.stops, 1);
  await Promise.resolve();
  assert.equal(p.starts.length, 1);
  p.emit('file-loaded', undefined, 0, 1);
  assert.equal(p.events.length, 0);
  finish();
  assert.equal(await second, false);
  assert.equal(await third, true);
  assert.equal(p.starts.length, 2);
  p.emit('file-loaded');
  p.emit('playback-restart');
  assert.equal(p.events.at(-1).requestId, 3);
  await p.api.stop();
});

test('the player gets the file only once its opening pieces are here, and never after stopping', async () => {
  const p = player(), ready = Promise.withResolvers();
  const loads = () => p.commands.filter(c => c.args[0] === 'loadfile').length;
  const playing = p.play(1, { ready: ready.promise });
  await new Promise(setImmediate);
  assert.equal(p.win.simple, true, 'the wait screen already fills the display');
  assert.equal(loads(), 0);
  ready.resolve();
  assert.equal(await playing, true);
  assert.equal(loads(), 1);
  p.emit('file-loaded');
  p.emit('playback-restart');
  p.emit('stream-pos', 123456);
  p.emit('time-pos', 30);
  assert.equal(p.events.at(-1).byte, 123456, 'the place in the file travels with the time');

  const late = Promise.withResolvers();
  const stopped = p.play(2, { ready: late.promise });
  await new Promise(setImmediate);
  await p.api.stop();
  late.reject(new Error('gave up'));
  assert.equal(await stopped, false);
  assert.equal(loads(), 1);
});

test('cancelling a load in PiP reapplies PiP to the replacement engine', async () => {
  const p = player();
  await p.play(1, { pip: true });
  assert.equal(p.nativePip, true);
  const finish = p.holdTeardown();
  const next = p.play(2, { pip: true });
  assert.equal(p.nativePip, false);
  finish();
  assert.equal(await next, true);
  assert.equal(p.nativePip, true);
  assert.equal(p.win.simple, false);
  p.emit('file-loaded');
  p.emit('pause', false);
  assert.equal(p.blockers.size, 1);
  await p.api.stop();
});

test('Back during teardown cannot reopen the cancelled episode', async () => {
  const p = player();
  await p.play();
  const finish = p.holdTeardown();
  const next = p.play(2);
  const stop = p.api.stop();
  finish();
  assert.equal(await next, false);
  await stop;
  assert.equal(p.starts.length, 1);
  assert.equal(p.win.simple, false);
});

test('native fullscreen exit is shared and cancelled playback never starts afterward', async () => {
  const p = player();
  p.win.native = true;
  const first = p.play(1);
  await Promise.resolve();
  const second = p.play(2);
  await Promise.resolve();
  assert.equal(p.win.exitCalls, 1);
  await p.api.stop();
  p.win.native = false;
  p.win.emit('leave-full-screen');
  assert.equal(await first, false);
  assert.equal(await second, false);
  assert.equal(p.starts.length, 0);
  assert.equal(p.win.listenerCount('leave-full-screen'), 0);
});

test('pause, EOF, hide, error and shutdown release sleep prevention; PiP restores the window', async () => {
  const p = player();
  await p.play(1);
  p.emit('file-loaded');
  p.emit('pause', false);
  p.emit('pause', true);
  assert.equal(p.blockers.size, 0);
  p.emit('pause', false);
  p.api.setPip(true);
  assert.equal(p.win.simple, false);
  assert.equal(p.blockers.size, 1);
  p.api.setPip(false);
  assert.equal(p.win.simple, true);
  p.emit('eof-reached', true);
  p.emit('eof-reached', true);
  assert.equal(p.events.filter(e => e.type === 'eof').length, 1);
  assert.equal(p.blockers.size, 0);
  p.emit('pause', false);
  assert.equal(p.blockers.size, 0);
  p.api.hide();
  assert.equal(p.api.isOpen(), false);
  await p.play(2);
  p.emit('file-loaded');
  p.emit('pause', false);
  p.emit('error');
  assert.equal(p.blockers.size, 0);
  await p.play(3);
  p.emit('file-loaded');
  p.emit('pause', false);
  p.emit('shutdown');
  assert.equal(p.blockers.size, 0);
  assert.equal(p.api.isOpen(), false);
  await p.api.stop();
});

test('the window buttons sit above a video that plays in the window and go back into the bar after it', async () => {
  const p = player(), bar = p.api.BAR_BUTTONS;
  await p.play(1);
  p.emit('message', 'fullscreen');
  assert.deepEqual([p.win.simple, p.win.buttons], [false, null]);
  p.api.setPip(true);
  assert.equal(p.win.buttons, bar, 'the video floats elsewhere, Kinoir has its window back');
  p.api.setPip(false);
  p.emit('message', 'fullscreen');
  assert.equal(p.win.buttons, null);
  await p.api.stop();
  assert.equal(p.win.buttons, bar);
});

test('missing native addon fails cleanly for the fallback chain', async () => {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../electron/mpvembed.js'), 'utf8'), {
    module, Buffer, process: { platform: 'darwin' },
    require(name) {
      if (name === './native/kinoir_mpv.node') throw new Error('missing');
      return require(name.startsWith('./') ? '../electron/' + name.slice(2) : name);
    }
  });
  await assert.rejects(module.exports.play({}, '/episode.mkv', {}, '', () => {}), /not built/);
});

test('subtitle search from PiP restores the full player before asking the renderer to open search', async () => {
  const p = player();
  await p.play(7, { pip: true });
  p.emit('message', 'subs');
  assert.equal(p.win.simple, true);
  assert.deepEqual(p.events.slice(-2).map(event => [event.type, event.value]), [['pip', false], ['subs', undefined]]);
  await p.api.stop();
});

test('only real playback reveals the window, and a long cache wait uncovers recovery until data arrives', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { PLAYBACK_STALL_MS } = require('../js/watchpos.js');
  const p = player();
  await p.play();
  p.emit('file-loaded');
  assert.equal(p.visible, false);
  assert.equal(p.events.length, 0);
  p.emit('time-pos', 0);
  assert.equal(p.events.length, 0);
  p.setAttached(false);
  p.emit('playback-restart');
  assert.equal(p.events.length, 0);
  p.setAttached(true);
  p.emit('attached');
  p.emit('playback-restart');
  assert.equal(p.visible, true);
  p.emit('pause', false);
  p.emit('paused-for-cache', true);
  t.mock.timers.tick(PLAYBACK_STALL_MS - 1);
  assert.equal(p.visible, true);
  t.mock.timers.tick(1);
  assert.equal(p.visible, false);
  assert.equal(p.blockers.size, 0);
  p.setAttached(false);
  p.emit('paused-for-cache', false);
  assert.equal(p.visible, false);
  p.setAttached(true);
  p.emit('attached');
  assert.equal(p.visible, true);
  assert.equal(p.blockers.size, 1);
  assert.deepEqual(p.events.map(e => e.type), ['loaded', 'stalled', 'resumed']);
  p.emit('pause', true);
  p.emit('paused-for-cache', true);
  t.mock.timers.tick(PLAYBACK_STALL_MS);
  assert.equal(p.visible, true);
  p.emit('pause', false);
  p.api.prepareReplacement();
  p.emit('paused-for-cache', false);
  t.mock.timers.tick(PLAYBACK_STALL_MS);
  assert.equal(p.visible, false);
  assert.deepEqual(p.events.map(e => e.type), ['loaded', 'stalled', 'resumed']);
  await p.api.stop();
});

test('mute and volume observations reach the current load, including the skip shortcut',async()=>{
  const p=player(), observed=[];
  await p.api.play(p.win,'/episode.mkv',{requestId:6},'',()=>{},ev=>observed.push(ev));
  p.emit('mute',true);
  p.emit('volume',32);
  assert.deepEqual(observed.map(e=>[e.requestId,e.type,e.value]),[[6,'mute',true],[6,'volume',32]]);
  assert.ok(p.commands.some(c=>c.args.join(' ')==='keybind i script-message kinoir skip-segment'));
  await p.api.stop();
});
