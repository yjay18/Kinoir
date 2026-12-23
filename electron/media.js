/* ffmpeg-backed local playback: probe files and transcode/remux to HLS on the fly,
   plus extract embedded text subtitles to WebVTT. Chromium (Electron) can't play MKV
   or HLS natively, so the frontend plays the HLS we produce here via hls.js. */

const { spawn } = require('child_process');
const { createInterface } = require('readline');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');

// The bundled binary is resolved during Electron startup, after this module is
// loaded. Read the environment at execution time so previews and playback use it.
const ffmpegPath = () => process.env.FFMPEG_PATH || 'ffmpeg';
const TEXT_SUB_CODECS = /^(subrip|srt|ass|ssa|mov_text|webvtt|text)$/i;

// key ("id/s/e/quality/start-token") -> { dir, proc, done, created }
const sessions = new Map();
const SESSION_TTL = 30 * 60 * 1000;

function killSession(key) {
  const s = sessions.get(key);
  if (!s) return;
  sessions.delete(key);
  try { s.proc?.kill('SIGKILL'); } catch { /* gone */ }
  if (s.dir) fsp.rm(s.dir, { recursive: true, force: true }).catch(() => {});
}

function sweep() {
  const now = Date.now();
  for (const [key, s] of sessions) {
    if (now - s.created > SESSION_TTL) killSession(key);
  }
}

setInterval(sweep, 5 * 60 * 1000).unref();

function killAllSessions() {
  for (const [, s] of sessions) {
    try { s.proc?.kill('SIGKILL'); } catch { /* gone */ }
    try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch { /* gone */ }
  }
  sessions.clear();
}

/* Probe with `ffmpeg -i` (ffprobe may be absent) and scrape stderr. */
function parseProbe(stderr) {
  const info = { ok: true, vcodec: '', acodec: '', duration: 0, subs: [], qualities: [] };
  const chapters = [...stderr.matchAll(/Chapter #\d+:\d+: start ([\d.]+)/g)].map(m => Number(m[1]));
  if (chapters.length) info.chapters = chapters;
  const dm = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (dm) info.duration = Number(dm[1]) * 3600 + Number(dm[2]) * 60 + Number(dm[3]);
  for (const line of stderr.split('\n')) {
    const m = line.match(/Stream #\d+:(\d+)(?:\[[^\]]+\])?(?:\((\w+)\))?[^:]*: (Video|Audio|Subtitle): (\w+)/);
    if (!m) continue;
    const [, idx, lang, kind, codec] = m;
    if (kind === 'Video' && !info.vcodec && !line.includes('attached pic')) {
      info.videoIndex = +idx;
      info.vcodec = codec;
      const rate = line.match(/,\s*(\d+(?:\.\d+)?) fps\b/);
      if (rate) info.fps = +rate[1];
      const dimensions = line.match(/,\s*(\d{2,5})x(\d{2,5})\b/);
      if (dimensions) {
        info.width = +dimensions[1];
        info.height = +dimensions[2];
        info.qualities = [1080, 720].filter(h => h < info.height);
      }
      if (/smpte2084/i.test(line)) info.hdr = 'PQ';
      if (/arib-std-b67/i.test(line)) info.hdr = 'HLG';
    } else if (kind === 'Audio' && !info.acodec) info.acodec = codec;
    else if (kind === 'Subtitle' && TEXT_SUB_CODECS.test(codec))
      info.subs.push({ index: +idx, lang: lang || `track ${idx}`, codec });
  }
  info.ok = Boolean(info.vcodec);
  return info;
}

const probes = new Map();
async function probe(file) {
  // A probe and the first manifest request usually arrive back to back.
  const stat = await fsp.stat(file).catch(() => null);
  const known = probes.get(file);
  if (stat && known && known.size === stat.size && known.mtime === stat.mtimeMs) return known.result;
  const result = new Promise(resolve => {
    const proc = spawn(ffmpegPath(), ['-hide_banner', '-i', file], { timeout: 15000 });
    let err = '';
    proc.stderr.on('data', d => { if (err.length < 512 * 1024) err += d; });
    proc.on('error', () => resolve({ ok: false, error: 'ffmpeg not found' }));
    proc.on('close', () => resolve(parseProbe(err)));
  });
  if (stat) {
    if (probes.size >= 64) probes.delete(probes.keys().next().value);
    probes.set(file, { size: stat.size, mtime: stat.mtimeMs, result });
    result.then(info => { if (!info.ok && probes.get(file)?.result === result) probes.delete(file); });
  }
  return result;
}

function hlsArgs(file, info, dir, quality = 0, start = 0) {
  if (quality !== 0 && !info.qualities?.includes(quality)) throw new Error('Unsupported quality');
  if (!Number.isFinite(start) || start < 0 || (start && !(start < info.duration))) throw new Error('Invalid start position');
  const copy = !quality && !start && info.vcodec === 'h264';
  const video = copy ? ['-c:v', 'copy'] : [
    ...(quality ? ['-vf', `scale=-2:${quality}`] : []),
    '-c:v', process.platform === 'darwin' ? 'h264_videotoolbox' : 'libx264',
    '-b:v', quality === 720 ? '2500k' : quality === 1080 ? '5M' : '8M', '-pix_fmt', 'yuv420p',
    '-force_key_frames', 'expr:gte(t,n_forced*2)', '-tag:v', 'avc1'
  ];
  return ['-nostdin', '-hide_banner', '-loglevel', 'error',
    ...(start ? ['-ss', String(start)] : []), '-i', file,
    '-map', info.videoIndex != null ? `0:${info.videoIndex}` : '0:v:0', '-map', '0:a:0?', ...video,
    '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
    '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'event',
    '-hls_flags', 'independent_segments+temp_file', '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', path.join(dir, 'seg_%04d.m4s'),
    path.join(dir, 'index.m3u8')];
}

// Publish the session before yielding. Concurrent playlist reloads share the same first segment.
async function ensureHls(key, file, info, quality = 0, start = 0) {
  sweep();
  const existing = sessions.get(key);
  if (existing) { existing.created = Date.now(); return existing.ready; }
  const sess = { dir: null, proc: null, done: false, created: Date.now(), stderr: '' };
  sessions.set(key, sess);
  sess.ready = (async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kinoir-hls-'));
    if (sessions.get(key) !== sess) {
      await fsp.rm(dir, { recursive: true, force: true });
      throw new Error('Playback cancelled');
    }
    sess.dir = dir;
    const proc = sess.proc = spawn(ffmpegPath(), hlsArgs(file, info, dir, quality, start), { stdio: ['ignore', 'ignore', 'pipe'] });
    proc.stderr.on('data', d => { sess.stderr = (sess.stderr + d).slice(-2000); });
    proc.on('error', err => { sess.error = err; });
    proc.on('close', code => {
      sess.done = true;
      if (code !== 0) sess.error ||= new Error('Encoder failed');
    });
    const deadline = Date.now() + 20000;
    while (sessions.get(key) === sess && Date.now() < deadline) {
      if (sess.error) throw sess.error;
      if ((await fsp.stat(path.join(dir, 'index.m3u8')).catch(() => null))?.size) return sess;
      await new Promise(resolve => setTimeout(resolve, 70));
    }
    throw new Error('No playable segment');
  })().catch(error => {
    if (sessions.get(key) === sess) killSession(key);
    throw error;
  });
  return sess.ready;
}

/* One text subtitle track as WebVTT, timed from `start`. The lines go out while the file is being read:
   reading a whole film from Google Drive takes minutes. */
function streamSubtitles(file, stream, start, res) {
  const early = Math.min(start, 10);         // a line that began before `start` can still be on screen
  const proc = spawn(ffmpegPath(), ['-nostdin', '-v', 'error', '-ss', String(start - early), '-i', file, '-map', `0:${stream}`,
    '-output_ts_offset', String(-early), '-avoid_negative_ts', 'disabled', '-flush_packets', '1', '-f', 'webvtt', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  // That line gets a negative time, which browsers would skip.
  createInterface({ input: proc.stdout }).on('line', line => res.write(line.replace(/^.*-.* --> (?=\d)/, '00:00.000 --> ') + '\n'))
    .on('close', () => res.end());
  proc.on('error', () => res.destroy());
  res.on('close', () => proc.kill('SIGKILL'));
}

module.exports = { TEXT_SUB_CODECS, ffmpegPath, parseProbe, hlsArgs, probe, ensureHls, streamSubtitles, killSession, killAllSessions, sessions };
