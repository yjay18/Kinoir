'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function ipc() {
  const handlers = {}, approvals = [], plays = [];
  const source = fs.readFileSync(path.join(__dirname, '../electron/main.js'), 'utf8');
  vm.runInNewContext(source.slice(source.indexOf('let embeddedRequest ='), source.indexOf('// Online subtitle search')), {
    ipcMain: { handle(name, handler) { handlers[name] = handler; } },
    mainWindow: { webContents: { send() {} } }, PACKS_ROOT: '/packs', path,
    process: { env: {} },
    isApprovedLibraryVideo: () => new Promise(resolve => approvals.push(resolve)),
    mpvembed: { prepareReplacement() {}, play: async (_win, file) => { plays.push(file); return true; }, stop: async () => {} }
  });
  return { handlers, approvals, plays,
    play: (requestId, file) => handlers['play-embedded']({}, { requestId, path: file }) };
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
