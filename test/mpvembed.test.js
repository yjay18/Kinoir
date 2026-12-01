'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { loadOptions } = require('../electron/mpvembed');

test('Drive load options quote the title, floor the start and read ahead', () => {
  const file = path.join(os.homedir(), 'Library', 'CloudStorage', 'GoogleDrive-a@b.c', 'My Drive', 'x.mkv');
  assert.equal(loadOptions(file, 'A, B', 12.7),
    'force-media-title=%4%A, B,start=12,cache=yes,demuxer-max-bytes=512MiB,demuxer-max-back-bytes=64MiB,cache-pause-wait=2');
});

test('non-Drive load options are empty without a title or start', () => {
  assert.equal(loadOptions('/Users/someone/Movies/x.mkv', '', 0), '');
});
