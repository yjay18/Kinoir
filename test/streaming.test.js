'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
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
