'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function ipc(drive = {}) {
  const handlers = {}, approvals = [], plays = [], sent = [];
  const source = fs.readFileSync(path.join(__dirname, '../electron/main.js'), 'utf8');
  vm.runInNewContext(source.slice(source.indexOf('let embeddedRequest ='), source.indexOf('// Online subtitle search')), {
    ipcMain: { handle(name, handler) { handlers[name] = handler; } },
    screen: {start() {}, stop() {}, event() {}},
    mainWindow: { webContents: { send(_channel, event) { sent.push(event); } } }, PACKS_ROOT: '/packs', path,
    process: { env: {} }, os: { loadavg: () => [40], cpus: () => Array(8) }, AbortController,
    drive: { driveState: async ([file]) => ({ [file]: 'local' }), isDrivePath: () => true, ...drive },
    isApprovedLibraryVideo: () => new Promise(resolve => approvals.push(resolve)),
    mpvembed: { prepareReplacement() {}, play: async (_win, file, { ready }) => { plays.push(file); await ready; return true; }, stop: async () => {}, isOpen: () => false }
  });
  return { handlers, approvals, plays, sent,
    play: (requestId, file, more) => handlers['play-embedded']({}, { requestId, path: file, ...more }) };
}

test('out-of-order file approval starts only the latest requested episode', async () => {
  const p = ipc();
  const old = p.play(1, '/old.mkv');
  const current = p.play(2, '/current.mkv');
  p.approvals[1](true);
  assert.equal((await current).ok, true);
  p.approvals[0](true);
  assert.equal((await old).cancelled, true);
  assert.deepEqual(p.plays, ['/current.mkv']);
});

test('stop invalidates file approval still in flight', async () => {
  const p = ipc();
  const opening = p.play(1, '/episode.mkv');
  await p.handlers['stop-embedded']({}, true);
  p.approvals[0](true);
  assert.equal((await opening).cancelled, true);
  assert.deepEqual(p.plays, []);
});

test('IPC rejects invalid request IDs and unapproved paths before playback', async () => {
  const p = ipc();
  assert.equal((await p.play({}, '/episode.mkv')).ok, false);
  assert.equal(p.approvals.length, 0);
  const opening = p.play(1, '/unapproved.mkv');
  p.approvals[0](false);
  assert.equal((await opening).ok, false);
  assert.deepEqual(p.plays, []);
});

function online() {
  const asked = [];
  return { asked, driveState: async ([file]) => ({ [file]: 'online' }), plainError: err => 'plain ' + err.message,
    prebuffer: (file, { at }, signal, progress) => new Promise((resolve, reject) => {
      asked.push({ file, at, signal, progress, resolve, reject });
      signal.addEventListener('abort', () => reject(signal.reason));
    }) };
}
const settle = () => new Promise(setImmediate);

test('a file that is still on Drive is fetched from its known place, with progress for the page', async () => {
  for (const [start, byte, at] of [[0, 7, 0], [90, 4096, 4096], [90, undefined, null], [90, 'x', null]]) {
    const drive = online(), p = ipc(drive);
    const opening = p.play(3, '/film.mkv', { start, station: { byte } });
    p.approvals[0](true);
    await settle();
    assert.equal(drive.asked[0].at, at);
    drive.asked[0].progress(4, 12, 8);
    assert.deepEqual({ ...p.sent[0] }, { type: 'opening', requestId: 3, got: 4, need: 12, asking: 8, busy: true });
    drive.asked[0].resolve();
    assert.equal((await opening).ok, true);
  }
});

test('when Drive fails the page hears why instead of another player opening', async () => {
  const drive = online(), p = ipc(drive);
  const opening = p.play(1, '/film.mkv');
  p.approvals[0](true);
  await settle();
  drive.asked[0].reject(new Error('timeout'));
  assert.deepEqual({ ...await opening }, { ok: false, cancelled: false, error: 'plain timeout', drive: true });
});

test('stopping, or playing something else, ends the fetch and any warm-up', async () => {
  const drive = online(), p = ipc(drive);
  void p.handlers['warm-video']({}, { path: '/likely.mkv', start: 0 });
  p.approvals[0](true);
  await settle();
  const opening = p.play(1, '/film.mkv');
  assert.equal(drive.asked[0].signal.aborted, true);
  p.approvals[1](true);
  await settle();
  await p.handlers['stop-embedded']({}, true);
  assert.equal(drive.asked[1].signal.aborted, true);
  assert.equal((await opening).cancelled, true);
});
