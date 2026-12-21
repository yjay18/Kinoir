'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SubtitleTiming } = require('../electron/subtitle-timing');

const audio = { type: 'audio', id: 2, selected: true };
const sub = { type: 'sub', id: 1, selected: true };
function player() {
  const commands = [];
  const task = Promise.withResolvers();
  let signal;
  const sync = new SubtitleTiming('/film.mkv', c => commands.push(c), false, (_, tracks, abort) => {
    assert.equal(tracks.audio.id, 2);
    signal = abort;
    return task.promise;
  });
  sync.observe('sub-delay', 0);
  sync.select([audio, sub]);
  return { sync, task, commands, get signal() { return signal; }, sets: () => commands.filter(c => c[0] === 'set') };
}

test('sync honors audio delay, is reversible and does not compound the manual delay', async () => {
  const p = player();
  p.sync.observe('audio-delay', .2);
  p.sync.observe('sub-delay', .5);
  p.task.resolve({ delay: 1.3, speed: 1.001 });
  await p.sync.start();
  assert.deepEqual(p.sets(), [['set','sub-speed','1.001'], ['set','sub-delay','1.5']]);
  p.sync.undo();
  assert.deepEqual(p.sets().slice(-2), [['set','sub-speed','1'], ['set','sub-delay','0.5']]);
});

test('manual adjustments, track changes, cancellation and episode changes supersede a pending match', async () => {
  for (const change of [s => s.observe('sub-delay', .2), s => s.select([audio]), s => s.select([{...audio, id:3}, sub]),
    s => s.undo(), s => s.close()]) {
    const p = player();
    const pending = p.sync.start();
    change(p.sync);
    assert.ok(p.signal.aborted);
    p.task.resolve({ delay: 1.3, speed: 1 });
    await pending;
    assert.deepEqual(p.sets(), []);
  }
});

test('only the downloaded primary track triggers automatic sync and switching tracks restores timing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = player();
  p.sync.add('/film.en.srt', true);
  const external = { ...sub, id: 3, external: true, 'external-filename': '/film.en.srt' };
  p.sync.select([audio, sub, {...external, 'main-selection': 1}]);
  t.mock.timers.tick(1000);
  assert.equal(p.signal, undefined);
  p.sync.select([audio,external]);
  t.mock.timers.tick(1000);
  assert.ok(p.signal);
  p.task.resolve({delay: -2, speed: 1});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(p.sets().at(-1), ['set','sub-delay','-2']);
  p.sync.select([audio, sub]);
  assert.deepEqual(p.sets().at(-1), ['set','sub-delay','0']);
});

test('automatic local checks wait for the primary tracks, respect download opt-out and keep low-confidence timing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const commands = [];
  let runs = 0;
  const sync = new SubtitleTiming('/film.mkv', c => commands.push(c), true, async () => {
    runs++;
    return { message: 'No reliable match' };
  });
  sync.select([audio]);
  t.mock.timers.tick(1000);
  assert.equal(runs, 0);
  sync.select([audio, sub]);
  t.mock.timers.tick(1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs, 1);
  sync.add('/download.srt', false);
  sync.select([audio, { ...sub, id: 2, 'external-filename': '/download.srt' }]);
  t.mock.timers.tick(1000);
  assert.equal(runs, 1);
  assert.equal(commands.some(c => c[0] === 'set'), false);
});
