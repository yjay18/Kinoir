'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function navigation() {
  const calls = [], stops = [], fallback = [], saved = [];
  let listener;
  const items = ['a', 'b', 'c'].map(id => ({ id, title: id, type: 'movie', localPath: '/' + id + '.mkv' }));
  const state = { library: items, watchLog: [], view: { name: 'detail', id: 'a' }, settings: {} };
  const main = { dataset: {}, hasChildNodes: () => false, classList: { toggle() {} }, contains: () => false };
  const source = fs.readFileSync(path.join(__dirname, '../js/views.js'), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';$/gm, '').replace(/^export /gm, '');
  const context = {
    state, DEFAULT_FILTER: {}, store: { get: (_key, value) => value, set() {} },
    window: { addEventListener() {}, kinoir: {
      onEmbeddedEvent(fn) { listener = fn; },
      playEmbedded(...args) { const pending = Promise.withResolvers(); calls.push({ args, ...pending }); return pending.promise; },
      stopEmbedded(restore) { stops.push(restore); },
      playNative(...args) { fallback.push(args); return Promise.resolve({ ok: true }); },
      setEmbeddedRight() {}, hideEmbedded() {}
    } },
    document: { activeElement: null, body: { classList: { contains: () => false } } },
    matchMedia: () => ({ matches: true }),
    $: selector => selector === '#view' ? main : null, $$: () => [],
    hasMissingLocalMedia: () => false, hasMissingLocalFile: () => false, hasLocalDownload: () => false,
    esc: String, episodeCode: (_item, _s, e) => 'S1 · E' + (e + 1), formatDate: String,
    nextEpisode: (item, s, e) => item.seasons[s]?.episodes[e + 1] ? { s, e: e + 1 } : null,
    isEpisodeAvailable: () => true, noteEpisodeStarted() {},
    hidePop() {}, destroyLocalPlayer() {}, focusFirst() {}, saveLibrary() {},
    saveWatchPosition: (...args) => saved.push(args), resumeSeconds: () => 0,
    refreshLocalAvailability: () => Promise.resolve(), toast() {}, clearInterval,
    setTimeout, clearTimeout, setInterval, Date
  };
  const api = vm.runInNewContext(source + '\nbindView = () => {}; ({ playLocalNative, stopEmbedded, render, state, current: () => embedded });', context);
  return { ...api, items, calls, stops, fallback, saved, emit: event => listener(event) };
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
  assert.deepEqual(n.calls[0].args, ['/one.mp4', 'A — B', 0, true, true, 1, 'S1 · E1 — First']);
  n.calls[0].resolve({ ok: true });
  await playing;
  n.emit({ type: 'next', requestId: 1 });
  assert.deepEqual(n.calls[1].args, ['/two.mp4', 'A — B', 0, true, false, 2, 'S1 · E2 — Second']);
  assert.equal(n.state.view.name, 'browse');
  n.calls[1].resolve({ ok: true });
});
