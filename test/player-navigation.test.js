'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PLAYBACK_STALL_MS, nextEpisode } = require('../js/watchpos.js');

test.beforeEach(t => t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 }));

function navigation() {
  const calls = [], stops = [], fallback = [], saved = [], warmed = [], downloads = [];
  let listener;
  const items = ['a', 'b', 'c'].map(id => ({ id, title: id, type: 'movie', localPath: '/' + id + '.mkv' }));
  const state = { library: items, watchLog: [], view: { name: 'detail', id: 'a' }, settings: { upNextSeconds: 8 } };
  const main = { dataset: {}, hasChildNodes: () => false, classList: { toggle() {} }, contains: () => false,
    innerHTML: '', insertAdjacentHTML(_where, html) { this.innerHTML += html; } };
  const count = {};
  const imports = /^import \{([\s\S]*?)\} from '[^']+';$/gm;
  const views = fs.readFileSync(path.join(__dirname, '../js/views.js'), 'utf8');
  const source = views.replace(imports, '').replace(/^export /gm, '');
  // Whatever this test has no use for does nothing.
  const idle = [...views.matchAll(imports)].flatMap(([, names]) => names.split(',')).map(name => [name.trim(), () => '']);
  const context = {
    ...Object.fromEntries(idle), ...require('../js/artwork.js'), ...require('../js/homefilter.js'), ...require('../js/format.js'),
    state, isAirClient: false, playbackPosition: () => ({ s: 0, e: 0 }), store: { get: (_key, value) => value, set() {} },
    window: { scrollTo() {}, addEventListener() {}, kinoir: {
      onEmbeddedEvent(fn) { listener = fn; },
      playEmbedded(...args) { const pending = Promise.withResolvers(); calls.push({ args, ...pending }); return pending.promise; },
      stopEmbedded(restore) { stops.push(restore); },
      playNative(...args) { fallback.push(args); return Promise.resolve({ ok: true }); },
      setEmbeddedRight() {}, hideEmbedded() {},
      warmVideo(...args) { warmed.push(args); }, driveDownload(paths) { downloads.push(...paths); }
    } },
    document: { activeElement: null, body: { classList: { contains: () => false } } },
    matchMedia: () => ({ matches: true }),
    $: selector => ({ '#btn-back': {}, '#view': main, '#view .player': main, '#view [data-un-count]': count }[selector] || null),
    $$: () => [],
    esc: String, nextEpisode, PLAYBACK_STALL_MS,
    finishWatching(id, s, e) { return nextEpisode(items.find(i => i.id === id), s, e); },
    isEpisodeAvailable(item, s, e) { const ep = item.seasons?.[s]?.episodes?.[e]; return Boolean(ep?.localPath || ep?.link); },
    waitScreen: (host, _film, load) => host.insertAdjacentHTML('beforeend', `<wait ${load.problem || 'start'}${load.pip ? ' floating' : ''}>`),
    saveWatchPosition: (...args) => saved.push(args), resumeSeconds: () => 0,
    refreshLocalAvailability: () => Promise.resolve(), enrichDetail: () => Promise.resolve(),
    setTimeout, clearTimeout, setInterval, clearInterval, Date
  };
  const api = vm.runInNewContext(source + `
    bindView = () => {}; detailHtml = () => ''; syncEpisodes = () => {};
    ({ playLocalNative, stopEmbedded, recoverPlayback, dismissPlayerOverlay, playNextEpisode, render, state,
       current: () => embedded, prompt: () => upNext });`, context);
  return { ...api, items, calls, stops, fallback, saved, warmed, downloads, main, count, emit: event => listener(event) };
}

test('pending playback survives a background render, and events can arrive before IPC resolves', async () => {
  const n = navigation();
  const playing = n.playLocalNative(n.items[0]);
  assert.equal(n.state.view.embedded, true);
  n.render();
  assert.equal(n.stops.length, 0);
  const requestId = n.calls[0].args[5];
  n.emit({ type: 'loaded', requestId });
  n.emit({ type: 'duration', value: 500, requestId });
  n.emit({ type: 'time', value: 125, requestId });
  n.calls[0].resolve({ ok: true });
  await playing;
  assert.equal(n.current().ready, true);
  assert.equal(n.current().pos, 125);
  assert.equal(n.current().dur, 500);
});

test('out-of-order responses and old IPC events cannot change the latest episode', async () => {
  const n = navigation();
  const first = n.playLocalNative(n.items[0]);
  const second = n.playLocalNative(n.items[1]);
  const old = n.calls[0].args[5], current = n.calls[1].args[5];
  n.emit({ type: 'loaded', requestId: current });
  n.emit({ type: 'duration', value: 60, requestId: current });
  n.emit({ type: 'time', value: 5, requestId: current });
  n.emit({ type: 'eof', requestId: old });
  n.emit({ type: 'duration', value: 900, requestId: old });
  n.emit({ type: 'error', requestId: old });
  n.calls[1].resolve({ ok: true });
  await second;
  n.calls[0].resolve({ ok: false });
  await first;
  assert.equal(n.current().id, 'b');
  assert.equal(n.current().dur, 60);
  assert.equal(n.state.view.id, 'b');
  assert.equal(n.fallback.length, 0);
  assert.equal(n.stops.length, 0);
});

test('Back cancels an in-flight load and its late success cannot reopen playback', async () => {
  const n = navigation();
  const playing = n.playLocalNative(n.items[0]);
  n.state.view = { name: 'home' };
  n.stopEmbedded(true);
  n.calls[0].resolve({ ok: true });
  await playing;
  assert.equal(n.state.view.name, 'home');
  assert.equal(n.current(), null);
  assert.deepEqual(n.stops, [true]);
  assert.equal(n.fallback.length, 0);
});

test('only the current request can enter the external-player fallback', async () => {
  const n = navigation();
  const playing = n.playLocalNative(n.items[0]);
  n.calls[0].resolve({ ok: false, error: 'unavailable' });
  await playing;
  assert.equal(n.fallback.length, 1);
  assert.equal(n.fallback[0][0], '/a.mkv');
  assert.deepEqual(n.stops, [true]);
});

test('the PiP Next button uses the playing show while browsing and keeps the new episode floating', async () => {
  const n = navigation();
  const item = n.items[0];
  Object.assign(item, { type: 'show', title: 'A — B', seasons: [{ episodes: [
    { localPath: '/one.mp4', title: 'First' }, { localPath: '/two.mp4', title: 'Second' }
  ] }] });
  // Browsing another view while PiP plays is independent of the playing title.
  n.state.view = { name: 'browse' };
  const playing = n.playLocalNative(item, 0, 0, true);
  n.emit({ type: 'pip', value: true, requestId: 1 });
  assert.deepEqual(n.calls[0].args.slice(0, 7), ['/one.mp4', 'A — B', 0, true, true, 1, 'S1 E1 First']);
  n.calls[0].resolve({ ok: true });
  await playing;
  n.emit({ type: 'next', requestId: 1 });
  assert.deepEqual(n.calls[1].args.slice(0, 7), ['/two.mp4', 'A — B', 0, true, false, 2, 'S1 E2 Second']);
  assert.equal(n.state.view.name, 'browse');
  n.calls[1].resolve({ ok: true });
});

test('the episode menu keeps the playing show in PiP, rechecks availability, and ignores stale selections', async () => {
  const n = navigation();
  const item = twoEpisodes(n);
  item.seasons.push({ name: 'Specials', episodes: [
    { title: 'Missing' }, { localPath: '/extra.mp4', title: 'Extra', season: 0, number: 7 },
    { link: 'https://drive.google.com/file/d/example/view', title: 'Bonus', season: 0, number: 9 }
  ] });
  n.state.view = { name: 'browse' };
  const first = n.playLocalNative(item, 0, 1, true);
  const series = n.calls[0].args[7];
  assert.deepEqual([series.s, series.e, series.seasons[1].name], [0, 1, 'Specials']);
  assert.deepEqual(Array.from(series.seasons[1].episodes), [null, 'S0 E7 Extra', 'S0 E9 Bonus']);
  assert.doesNotMatch(JSON.stringify(series), /\.mp4|drive\.google/);
  n.calls[0].resolve({ ok: true }); await first;
  for (const [s, e] of [[0, 1], [1, 0], [9, 0], [-1, 0], [1, 0.1]]) n.emit({ type: 'episode', requestId: 1, s, e });
  assert.equal(n.calls.length, 1);
  n.emit({ type: 'episode', requestId: 1, s: 1, e: 1 });
  assert.deepEqual(n.calls[1].args.slice(0, 4), ['/extra.mp4', item.title, 0, true]);
  assert.equal(n.state.view.name, 'browse');
  n.calls[1].resolve({ ok: true });
  n.emit({ type: 'episode', requestId: 1, s: 0, e: 0 });
  delete item.seasons[0].episodes[0].localPath;
  n.emit({ type: 'episode', requestId: 2, s: 0, e: 0 });
  assert.equal(n.calls.length, 2);
});

test('a slow open stays live and can recover without a second launch', async t => {
  const n = navigation();
  const playing = n.playLocalNative(n.items[0]);
  t.mock.timers.tick(PLAYBACK_STALL_MS - 1);
  assert.equal(n.current().problem, undefined);
  t.mock.timers.tick(1);
  assert.match(n.main.innerHTML, /<wait opening>$/);
  n.emit({ requestId: 1, type: 'opening', got: 4, need: 12, asking: 8 });
  assert.match(n.main.innerHTML, /<wait start>$/, 'a piece arrived: no longer stuck');
  t.mock.timers.tick(PLAYBACK_STALL_MS - 1);
  assert.equal(n.current().problem, null);
  t.mock.timers.tick(1);
  n.render();
  assert.equal(n.main.innerHTML, '<div class="player"></div><wait opening>');
  n.emit({ requestId: 1, type: 'loaded' });
  n.render();
  assert.doesNotMatch(n.main.innerHTML, /<wait/);
  n.calls[0].resolve({ ok: true });
  await playing;
  assert.equal(n.calls.length, 1);
  assert.deepEqual(n.stops, []);
});

test('a failed attempt retries at its last playhead and ignores its late events and reply', async () => {
  const n = navigation();
  const first = n.playLocalNative(n.items[0]);
  n.emit({ requestId: 1, type: 'loaded' });
  n.emit({ requestId: 1, type: 'time', value: 17 });
  n.emit({ requestId: 1, type: 'error' });
  assert.match(n.main.innerHTML, /<wait failed>$/);
  n.emit({ requestId: 1, type: 'loaded' });
  n.recoverPlayback('retry');
  assert.equal(n.calls[1].args[0], '/a.mkv');
  assert.equal(n.calls[1].args[2], 17);
  n.calls[0].resolve({ ok: false });
  await first;
  assert.equal(n.current().requestId, 2);
  assert.deepEqual(n.fallback, []);
  n.calls[1].resolve({ ok: true });
});

test('a file Drive cannot send says why and can be tried again or downloaded, without another player', async () => {
  const n = navigation();
  const first = n.playLocalNative(n.items[0]);
  n.calls[0].resolve({ ok: false, drive: true, error: 'Google Drive stopped responding.' });
  await first;
  assert.deepEqual([n.current().problem, n.current().message], ['failed', 'Google Drive stopped responding.']);
  assert.deepEqual(n.fallback, []);
  n.recoverPlayback('retry');
  assert.equal(n.calls.length, 2);
  n.recoverPlayback('download');
  assert.deepEqual(n.downloads, ['/a.mkv']);
  assert.equal(n.state.view.name, 'detail');
  assert.equal(n.current(), null);
});

test('a title page has the start of its film fetched once, after a moment', t => {
  const n = navigation();
  n.render();
  t.mock.timers.tick(799);
  assert.equal(n.warmed.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(n.warmed, [['/a.mkv', 0, undefined]]);
  n.render();
  t.mock.timers.tick(5000);
  n.state.view = { name: 'detail', id: 'b' };
  n.render();
  n.state.view = { name: 'browse' };
  n.render();
  t.mock.timers.tick(5000);
  assert.equal(n.warmed.length, 1, 'neither twice nor for a page already left');
});

test('dismissing a stalled PiP cancels it and leaves the library where it was', async t => {
  const n = navigation();
  n.state.view = { name: 'browse' };
  const playing = n.playLocalNative(n.items[0], 0, 0, true);
  t.mock.timers.tick(PLAYBACK_STALL_MS);
  assert.match(n.main.innerHTML, /<wait opening floating>/);
  assert.equal(n.dismissPlayerOverlay(), true);
  n.calls[0].resolve({ ok: false });
  await playing;
  assert.equal(n.current(), null);
  assert.equal(n.state.view.name, 'browse');
  assert.deepEqual(n.stops, [true]);
  assert.deepEqual(n.fallback, []);
});

function twoEpisodes(n) {
  return Object.assign(n.items[0], { type: 'show', seasons: [{ episodes: [
    { title: 'First', localPath: '/one.mp4' }, { title: 'Second', localPath: '/two.mp4' }
  ] }] });
}

for (const seconds of [5, 8, 15]) {
  test('Up Next advances exactly once after ' + seconds + ' seconds across a re-render', async t => {
    const n = navigation();
    n.state.settings.upNextSeconds = seconds;
    const playing = n.playLocalNative(twoEpisodes(n));
    n.calls[0].resolve({ ok: true });
    await playing;
    n.emit({ requestId: 1, type: 'eof' });
    assert.match(n.main.innerHTML, /Second/);
    t.mock.timers.tick(2000);
    n.render();
    assert.ok(n.main.innerHTML.includes(`max="${seconds}" value="${seconds - 2}"`));
    t.mock.timers.tick((seconds - 2) * 1000 - 1);
    assert.equal(n.calls.length, 1);
    t.mock.timers.tick(1);
    assert.equal(n.calls[1].args[0], '/two.mp4');
    t.mock.timers.tick(16000);
    assert.equal(n.calls.length, 2);
    n.calls[1].resolve({ ok: true });
  });
}

test('manual Up Next stays available in PiP and Play now keeps the episode floating', async t => {
  const n = navigation();
  n.state.settings.upNextSeconds = 0;
  n.state.view = { name: 'browse' };
  const playing = n.playLocalNative(twoEpisodes(n), 0, 0, true);
  n.calls[0].resolve({ ok: true });
  await playing;
  n.emit({ requestId: 1, type: 'eof' });
  t.mock.timers.tick(60000);
  n.render();
  assert.equal(n.calls.length, 1);
  assert.doesNotMatch(n.main.innerHTML, /data-un-count/);
  assert.equal(n.playNextEpisode(), true);
  assert.equal(n.calls[1].args[0], '/two.mp4');
  assert.equal(n.calls[1].args[3], true);
  n.calls[1].resolve({ ok: true });
});

test('Cancel returns to episode details and discards the pending countdown', async t => {
  const n = navigation();
  const playing = n.playLocalNative(twoEpisodes(n));
  n.calls[0].resolve({ ok: true });
  await playing;
  n.emit({ requestId: 1, type: 'eof' });
  assert.equal(n.dismissPlayerOverlay(), true);
  assert.equal(n.state.view.name, 'detail');
  t.mock.timers.tick(16000);
  assert.equal(n.calls.length, 1);
});

test('choosing another player from recovery respects manual advance and invalidates the embedded attempt', async () => {
  const n = navigation();
  n.state.settings.upNextSeconds = 0;
  const playing = n.playLocalNative(twoEpisodes(n));
  n.emit({ type: 'error', requestId: 1 });
  n.recoverPlayback('external');
  n.calls[0].resolve({ ok: false });
  await playing;
  assert.equal(n.current(), null);
  assert.equal(n.state.view.name, 'detail');
  assert.equal(n.fallback.length, 1);
  assert.equal(n.fallback[0][0], '/one.mp4');
  assert.equal(n.fallback[0][2].length, 0);
});
