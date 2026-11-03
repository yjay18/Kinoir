'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { isDrivePath, parseFlags, progressOf, nextSpeed, driveState } = require('../electron/drive');

const cloud = path.join(os.homedir(), 'Library', 'CloudStorage');

test('Drive path detection only accepts Google Drive File Provider files', () => {
  assert.equal(isDrivePath(path.join(cloud, 'GoogleDrive-me@example.com', 'My Drive', 'a.mkv')), true);
  assert.equal(isDrivePath(path.join(cloud, 'GoogleDrive-me@example.com')), false);
  assert.equal(isDrivePath(path.join(cloud, 'Dropbox', 'a.mkv')), false);
  assert.equal(isDrivePath(path.join(cloud, 'GoogleDrive-x', '..', '..', 'evil.mkv')), false);
  assert.equal(isDrivePath('/Users/someone/Movies/a.mkv'), false);
  assert.equal(isDrivePath('relative/GoogleDrive-x/a.mkv'), false);
  assert.equal(isDrivePath(null), false);
});

test('flag parsing marks SF_DATALESS files online and skips junk lines', () => {
  const out = parseFlags('40000060\t/a b.mkv\n40\t/c.mp4\n0\t/d.mp4\nstat: /missing: No such file\n\n');
  assert.deepEqual(out, { '/a b.mkv': 'online', '/c.mp4': 'local', '/d.mp4': 'local' });
});

test('progress maths clamps and smooths speed', () => {
  assert.equal(progressOf(0, 0), 0);
  assert.equal(progressOf(50, 200), 0.25);
  assert.equal(progressOf(300, 200), 1);
  assert.equal(nextSpeed(0, 1_000_000, 500), 2_000_000);       // first sample as-is
  assert.equal(nextSpeed(1_000_000, 2_000_000, 1000), 1_300_000);
  assert.equal(nextSpeed(5, 100, 0), 5);                       // no elapsed time, keep
});

test('driveState ignores paths outside Google Drive without running stat', async () => {
  assert.deepEqual(await driveState(['/etc/hosts', 'nope']), {});
});

test('Drive id tags map ids to paths, including a single-file batch', () => {
  const { parseIds } = require('../electron/drive');
  const two = parseIds('/a/Movie: One.mp4: 1AbC\n/b/x.mkv: 2DeF\n', ['/a/Movie: One.mp4', '/b/x.mkv']);
  assert.equal(two.get('1AbC'), '/a/Movie: One.mp4');
  assert.equal(two.get('2DeF'), '/b/x.mkv');
  assert.equal(parseIds('3GhI\n', ['/c/y.mp4']).get('3GhI'), '/c/y.mp4');
  assert.equal(parseIds('', ['/c/y.mp4']).size, 0);
});
