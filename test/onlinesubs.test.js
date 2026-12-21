'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { movieHash, searchUrl, shapeResults, download } = require('../electron/onlinesubs.js');

test('file fingerprint is size plus the first and last 64 KB', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-subs-'));
  const file = path.join(dir, 'a.mkv');
  const data = Buffer.alloc(200000);
  data.writeBigUInt64LE(5n, 0);                    // first chunk
  data.writeBigUInt64LE(7n, 200000 - 8);           // last chunk
  await fs.writeFile(file, data);
  assert.deepEqual(await movieHash(file), { hash: (200000n + 12n).toString(16).padStart(16, '0'), size: 200000 });
  await fs.writeFile(file, Buffer.alloc(100));
  assert.equal(await movieHash(file), null);       // too small to fingerprint
  await fs.rm(dir, { recursive: true });
});

test('search url orders its parts and skips empty ones', () => {
  assert.equal(searchUrl({ sublanguageid: 'eng', query: 'The Walking Dead', season: 1, episode: 2 }),
    'https://rest.opensubtitles.org/search/episode-2/query-the%20walking%20dead/season-1/sublanguageid-eng');
  assert.equal(searchUrl({ query: 'Dune', season: '', episode: undefined, sublanguageid: 'all' }),
    'https://rest.opensubtitles.org/search/query-dune/sublanguageid-all');
});

test('results: exact matches first, duplicates and non-srt dropped', () => {
  const row = (id, extra) => ({ IDSubtitleFile: id, SubDownloadLink: 'https://dl.opensubtitles.org/x.gz',
    SubFormat: 'srt', SubDownloadsCnt: '10', MatchedBy: 'fulltext', ...extra });
  const out = shapeResults([row('1', { SubDownloadsCnt: '500' }), row('2', { MatchedBy: 'moviehash' }),
    row('2'), row('3', { SubFormat: 'sub' }), row('4', { SubHearingImpaired: '1' })]);
  assert.deepEqual(out.map(r => [r.exact, r.downloads, r.hearingImpaired]),
    [[true, 10, false], [false, 500, false], [false, 10, true]]);
  assert.deepEqual(shapeResults({ error: 'nope' }), []);
});

test('download refuses links to other hosts', async () => {
  await assert.rejects(download({ file: '/tmp/a.mkv', link: 'https://evil.example/x.gz' }), /unexpected subtitle host/);
  await assert.rejects(download({ file: '/tmp/a.mkv', link: 'http://dl.opensubtitles.org/x.gz' }), /unexpected subtitle host/);
});

test('downloading another translation preserves existing files and reuses identical results', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-subs-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  t.mock.method(global, 'fetch', async () => new Response('new subtitles'));
  const options = { file: path.join(dir,'movie.mkv'), link: 'https://dl.opensubtitles.org/test.gz', lang: 'en' };
  const existing = path.join(dir, 'movie.en.srt');
  await fs.writeFile(existing, 'original');
  const saved = await download(options);
  assert.equal(await fs.readFile(existing, 'utf8'), 'original');
  assert.equal(await fs.readFile(saved, 'utf8'), 'new subtitles');
  assert.equal(await download(options), saved);
});
