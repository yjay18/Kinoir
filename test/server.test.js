'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {
  isLoopbackAddress,
  localAvailability,
  readLibrary,
  sameOrigin,
  sanitizeLibrary,
  saveLibrary,
  startServer,
  trustedHost
} = require('../electron/server');
const media = require('../electron/media');

test('server skips ports occupied on IPv4 loopback', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-server-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'index.html'), 'Kinoir server fixture');
  const occupied = http.createServer((req, res) => res.end('Other server'));
  await new Promise((resolve, reject) => {
    occupied.once('error', reject);
    occupied.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => occupied.close(resolve)));
  const preferredPort = occupied.address().port;
  const { server, port } = await startServer(root, preferredPort);
  t.after(() => new Promise(resolve => server.close(resolve)));
  assert.notEqual(port, preferredPort);
  const response = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'Kinoir server fixture');
});

test('loopback detection accepts local addresses only', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.20'), false);
});

test('same-origin POST validation rejects an unrelated website', () => {
  const request = (origin, address = '127.0.0.1') => ({
    headers: { origin, host: '127.0.0.1:4174' },
    socket: { remoteAddress: address }
  });
  assert.equal(sameOrigin(request('http://127.0.0.1:4174')), true);
  assert.equal(sameOrigin(request('https://example.com')), false);
  assert.equal(sameOrigin(request(undefined)), true);
  assert.equal(sameOrigin(request(undefined, '192.168.1.20')), false);
});

test('server host validation blocks DNS rebinding hostnames', () => {
  const request = host => ({ headers: { host } });
  assert.equal(trustedHost(request('127.0.0.1:4174')), true);
  assert.equal(trustedHost(request('192.168.1.8:4174')), true);
  assert.equal(trustedHost(request('localhost:4174')), true);
  assert.equal(trustedHost(request('attacker.example:4174')), false);
});

test('Air library payloads remove paths but preserve availability', () => {
  const result = sanitizeLibrary({ library: [{
    id: 'movie', localPath: '/Users/example/Movie.mkv',
    seasons: [{ episodes: [{ localPath: '/private/episode.mkv' }] }]
  }] });
  assert.equal(JSON.stringify(result).includes('/Users/'), false);
  assert.equal(result.library[0].localAvailable, true);
  assert.equal(result.library[0].seasons[0].episodes[0].localAvailable, true);
});

test('library saves atomically and availability distinguishes stale files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const media = path.join(root, 'movie.mp4');
  await fs.writeFile(media, 'fixture');
  await saveLibrary(root, { library: [
    { id: 'ready', type: 'movie', localPath: media },
    { id: 'missing', type: 'movie', localPath: path.join(root, 'gone.mp4') }
  ] });
  const saved = JSON.parse(await fs.readFile(path.join(root, 'library', 'library.json'), 'utf8'));
  assert.equal(saved.library.length, 2);
  const cached = await readLibrary(root);
  assert.equal(cached.length, 2);
  assert.equal(await readLibrary(root), cached); // returns cached reference when file is unchanged
  const status = await localAvailability(root);
  assert.deepEqual(status.ids, ['ready']);
  assert.deepEqual(status.missingIds, ['missing']);
  assert.deepEqual(status.availableKeys, ['ready/0/0']);
  assert.deepEqual(status.missingKeys, ['missing/0/0']);
});

test('malformed URI and malformed cookies do not crash static handler', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-uri-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { server } = await startServer(root, 0, root, { air: { enabled: true, token: 'secret-token-1234567890' } });
  t.after(() => new Promise(resolve => server.close(resolve)));

  let status = 0, body = '';
  server.emit('request', {
    method: 'GET',
    url: '/%E0%A4%A',
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:4174', cookie: 'bad=%E0%A4%A' }
  }, {
    writeHead(s) { status = s; },
    end(b) { body = String(b || ''); }
  });
  assert.equal(status, 400);
  assert.equal(body, 'Bad request');
});

test('static and preview routes support HTTP byte-range requests (206 and 416)', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-range-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const previewsDir = path.join(root, 'library', 'previews');
  await fs.mkdir(previewsDir, { recursive: true });
  await fs.writeFile(path.join(previewsDir, 'clip1.mp4'), '0123456789abcdef');
  const { server } = await startServer(root, 0, root);
  t.after(() => new Promise(resolve => server.close(resolve)));

  const requestRange = (url, range) => new Promise(resolve => {
    let status = 0, headers = {};
    const chunks = [];
    const res = new (require('node:stream').Writable)({
      write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); }
    });
    res.writeHead = (s, h) => { status = s; headers = h || {}; };
    const origEnd = res.end.bind(res);
    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.from(chunk));
      origEnd();
      resolve({ status, headers, body: Buffer.concat(chunks).toString('utf8') });
    };
    server.emit('request', {
      method: 'GET',
      url,
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:4174', ...(range ? { range } : {}) }
    }, res);
  });

  const partial = await requestRange('/library/previews/clip1.mp4', 'bytes=2-5');
  assert.equal(partial.status, 206);
  assert.equal(partial.headers['Content-Range'], 'bytes 2-5/16');
  assert.equal(partial.headers['Accept-Ranges'], 'bytes');
  assert.equal(partial.body, '2345');

  const legacyPartial = await requestRange('/preview/clip1.mp4', 'bytes=10-');
  assert.equal(legacyPartial.status, 206);
  assert.equal(legacyPartial.headers['Content-Range'], 'bytes 10-15/16');
  assert.equal(legacyPartial.body, 'abcdef');

  const invalid = await requestRange('/preview/clip1.mp4', 'bytes=50-60');
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers['Content-Range'], 'bytes */16');
});

test('DELETE /hls/:id/:s/:e terminates an active HLS session', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-hls-'));
  const hlsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-hls-sess-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(hlsDir, { recursive: true, force: true });
  });
  let killed = false;
  media.sessions.set('movie1/0/0', {
    dir: hlsDir,
    proc: { kill() { killed = true; } },
    done: false,
    created: Date.now()
  });

  const { server } = await startServer(root, 0, root);
  t.after(() => new Promise(resolve => server.close(resolve)));

  let status = 0;
  await new Promise(resolve => {
    server.emit('request', {
      method: 'DELETE',
      url: '/hls/movie1/0/0',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:4174', origin: 'http://127.0.0.1:4174' }
    }, {
      writeHead(s) { status = s; },
      end() { resolve(); }
    });
  });
  assert.equal(status, 200);
  assert.equal(killed, true);
  assert.equal(media.sessions.has('movie1/0/0'), false);
});
