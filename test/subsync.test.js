'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { align, readCues, sampleWindows } = require('../electron/subsync');

test('only speech cues contribute, with overlapping lines counted once', () => {
  assert.deepEqual(readCues('1\r\n00:00:01,100 --> 00:00:04,000\r\n[Applause]\r\n\r\n' +
    '2\n00:00:07,500 --> 00:00:08,900\nHello\n\n3\n00:00:08,000 --> 00:00:10,300\n<i>Hi</i>\n' +
    '\n4\n00:00:21,100 --> 00:00:25,000\n♪ Vocal ♪\n'), [[7.5, 10.3]]);
});

function sample(offset, rate = 1, duration = 7200) {
  const cues = [];
  let seed = 1342;
  const rand = () => (seed = 16807 * seed % 2147483647) / 2147483647;
  for (let t = 4; t < duration; ) {
    const end = t + .7 + rand() * 3;
    cues.push([t, end]);
    t = end + .35 + rand() * 3;
  }
  const speech = cues.map(([a, b]) => {
    const d = typeof offset === 'function' ? offset(a) : offset;
    return [a * rate + d + rand() * .18, b * rate + d - rand() * .3];
  });
  const samples = sampleWindows(cues).map(({ start, duration }) => {
    const nearby = speech.filter(([a,b]) => a < start + duration && b > start);
    const frames = Float32Array.from({ length: Math.floor(duration / .032) }, (_, i) => {
      const t = start + i * .032;
      return .2 * rand() + (nearby.some(([a,b]) => t >= a && t < b) ? .8 : 0);
    });
    return { start, frames };
  });
  return { cues, samples };
}

for (const [offset, rate, duration] of [[1.45, 1, 120], [-2.7, 1, 6500], [-.65, 1.001, 6000], [.35, 1.0021, 4200], [1.1, 25/24, 4500], [-.5, 24/25, 3900]]) {
  test(`matches speech at both ends for offset ${offset} and rate ${rate}`, () => {
    const { cues, samples } = sample(offset, rate, duration);
    const result = align(cues, samples);
    assert.ok(result);
    assert.ok(Math.abs(result.delay - offset) < .16, JSON.stringify(result));
    assert.ok(Math.abs(result.delay - offset + duration * (result.speed - rate)) < .16, JSON.stringify(result));
    assert.ok(samples.reduce((sum, s) => sum + s.frames.length * .032, 0) <= 270);
  });
}

test('leaves silence, noise, different edits and ambiguous rhythms alone', () => {
  const { cues, samples } = sample(t => t < 3400 ? -1.2 : 3.2);
  assert.equal(align(cues, samples), null);
  assert.equal(align(cues, []), null);
  for (const { frames } of samples) frames.fill(0);
  assert.equal(align(cues, samples), null);
  for (const { frames } of samples) for (let i = 0; i < frames.length; ++i) frames[i] = Math.sin(i * 3.212);
  assert.equal(align(cues, samples), null);
  const repeated = Array.from({ length: 2200 }, (_, i) => [i * 4, i * 4 + 2]);
  for (const { start, frames } of samples) for (let i = 0; i < frames.length; ++i) frames[i] = (start + i * .032) % 4 < 2 ? 1 : 0;
  assert.equal(align(repeated, samples), null);
});
