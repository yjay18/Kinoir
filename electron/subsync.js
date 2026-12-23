/* Align the gaps between subtitle cues with speech detected on the selected
   soundtrack. The player applies t' = t * speed + delay, in seconds. */
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const { isDrivePath, driveState } = require('./drive');
const { TEXT_SUB_CODECS, ffmpegPath } = require('./media');
const run = promisify(execFile);

const STEP = 512 / 16000;
const LIMIT = Math.round(12 / STEP);
const RATES = [1, 1.001, 1/1.001, 25/24, 24/25, 25*1001/24000, 24000/(25*1001)];

function dialogue(text) {
  const seconds = stamp => stamp.replace(',', '.').split(':').reduce((n, v) => n * 60 + Number(v), 0);
  const lines = [];
  for (const block of text.replace(/\r/g, '').split(/\n\n+/)) {
    const match = block.match(/((?:\d+:)?\d\d:\d\d[.,]\d+)\s+-->\s+((?:\d+:)?\d\d:\d\d[.,]\d+)[^\n]*\n([\s\S]*)/);
    if (!match) continue;
    const start = seconds(match[1]), end = seconds(match[2]);
    const line = match[3].replace(/<[^>]*>|\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
    if (line && end > start) lines.push({ start, end, text: line });
  }
  return lines.sort((a,b) => a.start - b.start);
}

function readCues(text) {
  const spans = dialogue(text).filter(line => line.end - line.start <= 15 && !/[♪♫]/.test(line.text)
    && /[\p{L}\p{N}]/u.test(line.text.replace(/\[[^\]]*\]|\([^)]*\)/g, ''))).map(line => [line.start, line.end]);
  const cues = [];
  for (const [a,b] of spans) {
    const prev = cues.at(-1);
    if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b);
    else cues.push([a,b]);
  }
  return cues;
}

// Disjoint samples, centred on dialogue rather than intros or long credits.
function sampleWindows(cues) {
  if (cues.length < 10) return [];
  const begin = Math.max(0, cues[0][0] - 3);
  const span = cues.at(-1)[1] + 3 - begin;
  const count = Math.min(6, Math.floor(span / 18));
  const size = span / count;
  const duration = Math.min(size, 44);
  const windows = [];
  for (let i = 0; i < count; i++) {
    const from = begin + i * size;
    const inside = cues.filter(([a]) => a >= from && a < from + size);
    if (inside.length < 3) continue;
    const mid = inside[Math.floor(inside.length / 2)][0];
    const start = Math.max(from, Math.min(from + size - duration, mid - duration / 2));
    windows.push({ start, duration });
  }
  return windows;
}

function speechWindow({ start, frames }) {
  const n = frames.length;
  const sum = new Float64Array(n + 1);
  let squares = 0;
  for (let i = 0; i < n; i++) {
    sum[i + 1] = sum[i] + frames[i];
    squares += frames[i] ** 2;
  }
  const mean = sum[n] / n, variance = squares - n * mean ** 2;
  if (n < 400 || mean < .06 || mean > .94 || variance < .02 * n) return null;
  return { start, n, sum, mean, variance, mid: start + n * STEP / 2 };
}

// Pearson correlation against a binary subtitle mask. Prefix sums make the
// inner loop proportional to the number of lines, not the audio sample count.
function correlations({ start, n, sum, mean, variance }, cues, rate) {
  const spans = [];
  for (const [a,b] of cues) {
    if (b * rate < start - 12) continue;
    if (a * rate > start + n * STEP + 12) break;
    spans.push([Math.round((a * rate - start) / STEP), Math.round((b * rate - start) / STEP)]);
  }
  const scores = new Float64Array(2 * LIMIT + 1);
  for (let shift = -LIMIT; shift <= LIMIT; shift++) {
    let count = 0, speech = 0;
    for (const [a,b] of spans) {
      const l = Math.max(0, a + shift), r = Math.min(n, b + shift);
      if (r <= l) continue;
      speech += sum[r] - sum[l];
      count += r - l;
    }
    if (count > n * .07 && count < n * .93)
      scores[shift + LIMIT] = (speech - count * mean) / Math.sqrt(variance * count * (1 - count / n));
  }
  return scores;
}

function peak(scores) {
  const score = Math.max(...scores);
  return { score, delay: (scores.indexOf(score) - LIMIT) * STEP };
}

function align(cues, samples) {
  const windows = samples.map(speechWindow).filter(Boolean);
  if (windows.length < 3) return null;
  const rates = [...RATES];
  const candidates = [];
  for (const speed of rates) {
    const curves = windows.map(w => correlations(w, cues, speed));
    const peaks = curves.map(peak);
    if (speed === 1) {
      // A consistent slope across distant samples also catches small drift
      // that isn't one of the common film / broadcast rate conversions.
      const slopes = [];
      for (let i = 0; i < windows.length; i++) for (let j = i + 1; j < windows.length; j++) {
        const dt = windows[j].mid - windows[i].mid;
        if (dt > 120 && peaks[i].score > .4 && peaks[j].score > .4)
          slopes.push((peaks[j].delay - peaks[i].delay) / dt);
      }
      const slope = slopes.sort((a,b) => a - b)[Math.floor(slopes.length / 2)];
      if (slopes.length >= 3 && Math.abs(slope) < .008 && Math.abs(slope) * windows.at(-1).mid > .5)
        rates.push(1 / (1 - slope));
    }
    const scores = curves[0].map((_, i) => curves.reduce((s, row) => s + row[i], 0) / curves.length);
    candidates.push({ speed, scores, peaks, curves, ...peak(scores) });
  }
  const best = candidates.sort((a,b) => b.score - a.score)[0];
  const { delay, speed, score, curves, peaks } = best;
  if (score < .32 || Math.abs(delay) >= 11.95) return null;
  // Reject repeating patterns and plausible competing edits.
  for (const other of candidates) for (let i = 0; i < other.scores.length; i++) {
    if (other.scores[i] < score - .055) continue;
    const delta = (i - LIMIT) * STEP - delay;
    if (windows.some(w => Math.abs(delta + (other.speed - speed) * w.mid) > 1.35)) return null;
  }
  const index = Math.round(delay / STEP) + LIMIT;
  const matches = curves.filter((row, i) => row[index] >= .22 && row[index] >= peaks[i].score - .16);
  if (matches.length < Math.max(3, Math.ceil(windows.length * .75))) return null;
  return { delay, speed };
}

let detector;
async function detectSpeech(bytes, signal) {
  const ort = require('onnxruntime-node');
  detector ??= ort.InferenceSession.create(fs.readFileSync(path.join(__dirname, 'assets', 'silero-v6.2.onnx')),
    { intraOpNumThreads: 1, interOpNumThreads: 1, logSeverityLevel: 3 });
  const model = await detector;
  const sr = new ort.Tensor('int64', BigInt64Array.of(16000n), []);
  let state = new ort.Tensor('float32', new Float32Array(256), [2,1,128]);
  const input = new ort.Tensor('float32', new Float32Array(576), [1,576]);
  const audio = new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 4));
  const frames = new Float32Array(Math.floor(audio.length / 512));
  for (let i = 0; i < frames.length; i++) {
    // This runtime can queue an entire clip as microtasks. Keep the player responsive.
    if (i % 32 === 0) await new Promise(resolve => setImmediate(resolve));
    signal.throwIfAborted();
    input.data.copyWithin(0, 512); // Silero needs 64 samples of context before each 32 ms frame.
    input.data.set(audio.subarray(i * 512, (i + 1) * 512), 64);
    const result = await model.run({ input, sr, state });
    state = result.stateN;
    frames[i] = result.output.data[0];
  }
  return frames;
}

async function analyze(file, { audio, sub }, signal) {
  if (!audio || !sub) return { message: 'Select an audio and a subtitle track first' };
  if (!TEXT_SUB_CODECS.test(sub.codec)) return { message: 'Auto-sync needs text subtitles' };
  for (const track of [audio, sub]) {
    if (!Number.isInteger(track['ff-index']) || track['ff-index'] < 0 || (track.external && !path.isAbsolute(track['external-filename'] || '')))
      return { message: 'This track cannot be read locally' };
  }
  const source = track => track.external ? track['external-filename'] : file;
  const cloud = [...new Set([source(audio), source(sub)])].filter(p => isDrivePath(p));
  if (cloud.length) {
    const state = await driveState(cloud);
    if (cloud.some(p => state[p] !== 'local')) return { message: 'Download the Drive file before syncing' };
  }
  async function extract(track, format, start, duration) {
    const seek = !start ? [] : ['-ss', String(start)];
    const clip = duration ? ['-t', String(duration), '-af', 'aresample=16000:async=1:first_pts=0', '-ac', '1', '-ar', '16000'] : [];
    const { stdout } = await run(ffmpegPath(), ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe',
      ...seek, '-i', source(track), '-map', '0:' + track['ff-index'], ...clip, '-f', format, 'pipe:1'],
      { signal, timeout: 20000, maxBuffer: 6e6, encoding: 'buffer' });
    return stdout;
  }
  const cues = readCues((await extract(sub, 'srt')).toString('utf8'));
  const samples = [];
  const windows = sampleWindows(cues);
  if (windows.length < 3) return { message: 'Too little dialogue to sync reliably' };
  for (const { start, duration } of windows) {
    signal.throwIfAborted();
    const pcm = await extract(audio, 'f32le', start, duration);
    const frames = await detectSpeech(pcm, signal);
    samples.push({ start: start - .064, frames }); // compensate for the speech detector's look-ahead
  }
  return align(cues, samples) || { message: 'No reliable match, timing unchanged' };
}

module.exports = { dialogue, analyze, align, readCues, sampleWindows };
