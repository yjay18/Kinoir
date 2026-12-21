'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const available = (item, s, e) => Boolean(item.seasons[s].episodes[e].available);
const season = (number, count, missing = []) => ({ episodes: Array.from({ length: count }, (_, i) => ({
  season: number, number: i + 1, available: !missing.includes(i + 1)
})) });

test('missing ranges compact consecutive real episode numbers and whole seasons', async () => {
  const { missingEpisodeSummary } = await import('../js/health-format.js');
  const item = { seasons: [season(1, 14, Array.from({ length: 13 }, (_, i) => i + 1)),
    season(2, 3, [1, 2, 3]), season(3, 10, [4, 9])] };
  const summary = missingEpisodeSummary(item, available);
  assert.equal(summary.label, 'S1 E1–E13 · S2 · S3 E4, E9');
  assert.equal(summary.available, 9);
  assert.equal(summary.total, 27);
  assert.equal(summary.missing, 18);
  assert.deepEqual(summary.seasons.map(s => s.label), ['S1 E1–E13', 'S2', 'S3 E4, E9']);
});

test('Specials and gapped seasons use metadata numbers, regardless of array positions', async () => {
  const { missingEpisodeSummary, compactEpisodes } = await import('../js/health-format.js');
  const item = { seasons: [season(0, 2, [1, 2]), { episodes: [
    { season: 27, number: 9 }, { season: 27, number: 4 },
    { season: 27, number: 5 }, { season: 27, number: 20, available: true }
  ] }] };
  assert.equal(missingEpisodeSummary(item, available).label, 'S0 · S27 E4–E5, E9');
  assert.equal(compactEpisodes([13, 1, 2, 2, 3, 9]), 'E1–E3, E9, E13');
  assert.equal(compactEpisodes([]), '');
});

test('availability alone controls missing episodes, including stale files and future dates', async () => {
  const { missingEpisodeSummary } = await import('../js/health-format.js');
  const item = { seasons: [{ episodes: [
    { season: 7, number: 1, localPath: '/gone.mkv', airdate: '2000-01-01' },
    { season: 7, number: 2, link: 'drive', available: true },
    { season: 7, number: 3, airdate: '2099-01-01' }
  ] }, { episodes: [] }] };
  assert.equal(missingEpisodeSummary(item, available).label, 'S7 E1, E3');
  assert.equal(missingEpisodeSummary({ seasons: [season(4, 2)] }, available).missing, 0);
  assert.deepEqual(missingEpisodeSummary({}, available), {
    total: 0, available: 0, missing: 0, seasons: [], label: ''
  });
});

async function runtimeWorker(harness) {
  const source = (await fs.readFile(path.join(__dirname, '../js/runtimes.js'), 'utf8'))
    .replace(/^import .*;$/gm, '').replace('export async function', 'async function');
  const delays = [];
  const context = { state: { library: [] }, saveLibrary() {}, isAirClient: false,
    refreshLocalAvailability: async () => {}, isMovieAvailable: () => true,
    hasMissingLocalMedia: () => false, AbortSignal: { timeout: () => undefined },
    setTimeout(resolve, ms) { delays.push(ms); queueMicrotask(resolve); }, ...harness };
  const start = vm.runInNewContext(`${source}\nstartRuntimeWorker;`, context);
  await start();
  await start(); // repeated boot calls must not start another pass
  return delays;
}

test('runtime worker caches TVMaze lookups, matches real numbers and batches saves', async () => {
  const library = Array.from({ length: 6 }, (_, i) => ({ id: `show-${i}`, type: 'show', tvmazeId: 42,
    seasons: [{ episodes: [{ season: 27, number: 4 }, { season: 27, number: 9, runtime: 51 }] }] }));
  let requests = 0, saves = 0, refreshed = false;
  const delays = await runtimeWorker({ state: { library }, saveLibrary: () => saves++,
    refreshLocalAvailability: async () => { refreshed = true; },
    fetch: async url => {
      assert.equal(refreshed, true);
      assert.equal(url, 'https://api.tvmaze.com/shows/42/episodes');
      requests++;
      return { ok: true, json: async () => [{ season: 27, number: 4, runtime: 44 },
        { season: 27, number: 9, runtime: 20 }] };
    } });
  assert.equal(requests, 1);
  assert.equal(saves, 2);
  for (const item of library) {
    assert.equal(item.seasons[0].episodes[0].runtime, 44);
    assert.equal(item.seasons[0].episodes[1].runtime, 51);
  }
  assert.equal(delays[0], 12000);
  assert.equal(delays.filter(ms => ms === 1500).length, 6);
});

test('runtime worker skips Air and unavailable local files, remembers failures and probes serially', async () => {
  assert.deepEqual(await runtimeWorker({ isAirClient: true, fetch: () => assert.fail('Air request') }), []);
  const movie = (id, extra = {}) => ({ id, type: 'movie', localPath: `/${id}.mkv`, ...extra });
  const library = [movie('ready'), movie('stale', { link: 'drive' }), movie('known', { runtime: 90 }),
    { id: 'link-only', type: 'movie', link: 'drive' }, movie('failure'), movie('failure'),
    { id: 'bad-show', type: 'show', tvmazeId: 99, seasons: [{ episodes: [{}] }] },
    { id: 'bad-show-copy', type: 'show', tvmazeId: 99, seasons: [{ episodes: [{}] }] }];
  const calls = [];
  let active = 0;
  await runtimeWorker({ state: { library }, hasMissingLocalMedia: id => id === 'stale',
    fetch: async (url, options) => {
      assert.equal(active++, 0);
      const id = options.body ? JSON.parse(options.body).id : 'tvmaze';
      calls.push(id);
      await Promise.resolve();
      active--;
      if (id !== 'ready') throw new Error('offline');
      assert.equal(options.body, '{"id":"ready"}');
      return { ok: true, json: async () => ({ ok: true, minutes: 103 }) };
    } });
  assert.deepEqual(calls, ['ready', 'failure', 'tvmaze']);
  assert.equal(library[0].runtime, 103);
  assert.equal(library[1].runtime, undefined);
});

test('runtime route uses only saved movie paths and returns quietly on failure or timeout', async t => {
  const { startServer } = require('../electron/server');
  const media = require('../electron/media');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-runtime-'));
  const original = media.probe;
  t.after(async () => { media.probe = original; await fs.rm(root, { recursive: true, force: true }); });
  await fs.mkdir(path.join(root, 'library'));
  await fs.writeFile(path.join(root, 'library/library.json'), JSON.stringify({ library: [
    { id: 'movie', type: 'movie', localPath: '/saved/movie.mkv' },
    { id: 'show', type: 'show', localPath: '/saved/show.mkv' }
  ] }));
  const { server } = await startServer(root, 0, root, { air: { enabled: true, token: 'test-token' } });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = body => fetch(`http://127.0.0.1:${server.address().port}/api/runtime`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }).then(response => response.json());
  const files = [];
  media.probe = async file => { files.push(file); return { ok: true, duration: 6320 }; };
  assert.deepEqual(await post({ id: 'movie', localPath: '/untrusted/file.mkv' }), { ok: true, minutes: 105 });
  for (const body of [{ localPath: '/raw.mkv' }, { id: 'show' }, { id: 'unknown' }, { id: '../movie' }])
    assert.deepEqual(await post(body), { ok: false });
  assert.deepEqual(files, ['/saved/movie.mkv']);
  let airStatus, airBody;
  server.emit('request', {
    method: 'POST', url: '/api/runtime', socket: { remoteAddress: '192.168.1.20' },
    headers: { host: '192.168.1.10:4174', origin: 'http://192.168.1.10:4174',
      cookie: 'kinoir_air=test-token' }
  }, { writeHead(status) { airStatus = status; }, end(body) { airBody = body; } });
  assert.equal(airStatus, 403);
  assert.match(airBody, /read-only/);
  assert.deepEqual(files, ['/saved/movie.mkv']);
  media.probe = async () => ({ ok: true, duration: 0 });
  assert.deepEqual(await post({ id: 'movie' }), { ok: false });
  media.probe = async () => { throw new Error('probe failure'); };
  assert.deepEqual(await post({ id: 'movie' }), { ok: false });
  media.probe = () => new Promise(() => {});
  const startedAt = Date.now();
  assert.deepEqual(await post({ id: 'movie' }), { ok: false });
  assert.ok(Date.now() - startedAt < 6000, 'hung probes should return after five seconds');
});
