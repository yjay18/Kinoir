'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const media = require('../electron/media');

test('only lower renditions are offered and HDR is based on transfer, not resolution', () => {
  const info = media.parseProbe('Duration: 01:02:03.88\n  Stream #0:0[0x1](eng): Video: hevc (Main 10), yuv420p10le(tv, bt2020nc/bt2020/smpte2084), 3840x2160 [SAR 1:1], 24 fps\n  Stream #0:1: Audio: aac');
  assert.equal(info.height, 2160);
  assert.equal(info.width, 3840);
  assert.equal(info.hdr, 'PQ');
  assert.deepEqual(info.qualities, [1080, 720]);
  assert.equal(info.duration, 3723.88);
  assert.equal(info.acodec, 'aac');
  const film = media.parseProbe('Stream #0:0: Video: mjpeg, 500x500 (attached pic)\nStream #0:1: Video: h264, yuv420p, 1920x804');
  assert.deepEqual(film.qualities, [720]);
  assert.equal(film.videoIndex, 1);
  assert.equal(film.hdr, undefined);
  for (const tail of ['1280x720', 'unknown']) assert.deepEqual(media.parseProbe('Stream #0:0: Video: h264, ' + tail).qualities, []);
});

test('stream command yields an event playlist early and rejects fake qualities and out-of-range resume', () => {
  const info = media.parseProbe('Duration: 00:45:00.00\nStream #0:0: Video: h264, 1920x1080');
  const args = media.hlsArgs('file.mkv', info, '/out', 720, 880);
  assert.ok(args.includes('event') && !args.includes('vod'));
  assert.ok(args.indexOf('-ss') < args.indexOf('-i'));
  assert.ok(args.includes('scale=-2:720'));
  assert.throws(() => media.hlsArgs('test', info, '/out', 1080), /quality/);
  assert.throws(() => media.hlsArgs('test', info, '/out', 0, 2800), /position/);
  assert.ok(media.hlsArgs('test', info, '/out').includes('copy'));
});

test('subtitles reach the page while the film is still being read, and leaving stops the reading', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kinoir-subs-'));
  const slow = path.join(dir, 'ffmpeg');       // stands in for ffmpeg on a film that takes a minute to read
  await fs.writeFile(slow, `#!/bin/sh
echo $$ > "${dir}/pid"
printf 'WEBVTT\\n\\n00:00.-477 --> 00:02.523\\nOut there\\n\\n'
exec sleep 60
`, { mode: 0o755 });
  const before = process.env.FFMPEG_PATH;
  process.env.FFMPEG_PATH = slow;
  const server = http.createServer((_req, res) => media.streamSubtitles('film.mkv', 2, 61, res)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    if (before === undefined) delete process.env.FFMPEG_PATH; else process.env.FFMPEG_PATH = before;
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const leaving = new AbortController();
  const response = await fetch(`http://127.0.0.1:${server.address().port}`, { signal: leaving.signal });
  let text = '';
  for await (const part of response.body) {
    text += Buffer.from(part);
    if (text.includes('Out there')) break;
  }
  assert.match(text, /^WEBVTT\n\n00:00\.000 --> 00:02\.523\nOut there/, 'a line already on screen starts at zero');
  leaving.abort();
  const pid = Number(await fs.readFile(path.join(dir, 'pid'), 'utf8'));
  const running = () => { try { return process.kill(pid, 0); } catch { return false; } };
  for (let i = 0; i < 100 && running(); i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(running(), false);
});
