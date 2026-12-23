/* Google Drive for desktop files (Apple File Provider under ~/Library/CloudStorage).
   Online-only files are "dataless" placeholders: reads fetch bytes on demand, so
   they can be streamed straight from the mounted path. "Download" reads a file to
   the end once, which makes Drive keep it on disk in place (verified: the
   SF_DATALESS flag clears and the blocks stay allocated), so the same path then
   plays instantly with no second copy. */

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const timers = require('timers/promises');

const CLOUD_ROOT = path.join(os.homedir(), 'Library', 'CloudStorage');
const SF_DATALESS = 0x40000000;
const STATE_TTL = 30 * 1000;

function isDrivePath(p, root = CLOUD_ROOT) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return false;
  const rel = path.relative(root, path.resolve(p));
  return /^GoogleDrive-[^/]+\/./.test(rel);
}

// `stat -f '%Xf<TAB>%N'` lines -> { path: 'online' | 'local' }. Missing files print
// nothing on stdout, so they are simply absent from the result.
function parseFlags(stdout) {
  const out = {};
  for (const line of String(stdout || '').split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 1) continue;
    const flags = parseInt(line.slice(0, tab), 16);
    if (Number.isNaN(flags)) continue;
    out[line.slice(tab + 1)] = (flags & SF_DATALESS) ? 'online' : 'local';
  }
  return out;
}

const cache = new Map();         // path -> { state, at }

function statFlags(paths) {
  return new Promise(resolve => {
    // Node's fs.stat has no st_flags; BSD stat does, many paths per call.
    execFile('/usr/bin/stat', ['-f', '%Xf\t%N', ...paths], { maxBuffer: 8 << 20 },
      (_err, stdout) => resolve(parseFlags(stdout)));   // non-zero exit = some file missing
  });
}

async function driveState(paths, now = Date.now()) {
  const wanted = [...new Set((Array.isArray(paths) ? paths : []).filter(p => isDrivePath(p)))];
  const result = {};
  const stale = [];
  for (const p of wanted) {
    const hit = cache.get(p);
    if (hit && now - hit.at < STATE_TTL) result[p] = hit.state;
    else stale.push(p);
  }
  for (let i = 0; i < stale.length; i += 200) {
    const found = await statFlags(stale.slice(i, i + 200));
    for (const [p, state] of Object.entries(found)) {
      cache.set(p, { state, at: now });
      result[p] = state;
    }
  }
  return result;
}

/* ---- reading ahead ----
   Drive answers one request per file at a time, sends at least 4 MB, and takes seconds to
   start however little is asked for (2 s on an idle Mac, 9 s on a busy one). A player's own
   small reads pay that price every time, so everything here asks for few, large ranges. */

const MB = 1024 * 1024;
const FIRST = 4 * MB, LARGEST = 32 * MB, AHEAD = 512 * MB;

// An MP4 keeps its index in one piece, before or after the pictures. Its first bytes tell where: the end of an
// index at the front (0 when there is none), and the end of the pictures, behind which a player always looks.
function mp4Layout(head, size) {
  let front = 0;
  for (let at = 0; at + 16 <= head.length;) {
    const type = head.toString('latin1', at + 4, at + 8);
    let length = head.readUInt32BE(at);
    if (length === 1) length = Number(head.readBigUInt64BE(at + 8));
    if (type === 'mdat') return [front, length ? at + length : size];
    if (length < 8 || (!at && type !== 'ftyp')) return null;
    at += length;
    if (type === 'moov') front = at;
  }
  return front ? [front, size] : null;
}

// What a player still has to read before its first picture, given the start of the file: the index, then the scene.
// `at` is the byte to resume from, 0 for the beginning, null when only the time is known.
function openingRanges(head, size, at, ahead) {
  const [front, pictures] = mp4Layout(head, size) || [0, at === 0 ? size : size - FIRST];
  const start = at === 0 ? front + ahead / 2 : front;                                  // the rest arrives while it plays
  const scene = at ? [at - Math.min(size / 100, 12 * MB), at + ahead] : [0, 0];        // a keyframe can lie a while back
  return [[0, start], [pictures, size], scene]
    .map(([from, to]) => [Math.max(head.length, Math.floor(from)), Math.min(size, Math.ceil(to))])
    .filter(([from, to]) => to > from);
}

// Bring in what a player opens with. progress(got, need, asking) runs before each request and at the end.
async function prebuffer(file, { at = 0, ahead } = {}, signal, progress = () => {}) {
  signal.throwIfAborted();
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    ahead ||= Math.min(16 * MB, Math.max(FIRST, Math.ceil(size / 300)));               // about 20 seconds of a film
    const head = Buffer.allocUnsafe(Math.min(size, at === 0 ? ahead : FIRST));
    const scene = at === null ? FIRST : 0;                                             // the player finds this piece itself
    progress(0, at === 0 ? head.length : Math.min(size, 2 * FIRST + (scene || ahead)), head.length);
    let got = (await handle.read(head, 0, head.length, 0)).bytesRead;
    const ranges = openingRanges(head, size, at, ahead);
    const need = ranges.reduce((sum, [from, to]) => sum + to - from, got + scene);
    for (const [from, to] of ranges) {
      signal.throwIfAborted();
      progress(got, need, to - from);
      got += (await handle.read(Buffer.allocUnsafe(to - from), 0, to - from, from)).bytesRead;
    }
    signal.throwIfAborted();
    progress(got, need, scene);
    return got;
  } finally { await handle.close(); }
}

// While a film plays, stay ahead of it. position() is the byte on screen; a jump starts over from there.
// Requests stay at 16 MB or less, because a jump has to wait for the one under way.
async function readAhead(file, position, signal) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.allocUnsafe(LARGEST / 2);
    let from = Infinity, at = 0, length;
    while (!signal.aborted) {
      const now = position();
      if (now < from || now > at) { at = Math.floor(now); from = at - FIRST; length = FIRST; }
      if (!(at < size && at - now < AHEAD)) { await timers.setTimeout(1000, undefined, { signal }); continue; }
      const { bytesRead = 0 } = await handle.read(buffer, 0, Math.min(length, size - at), at).catch(() => ({}));
      if (!bytesRead) { await timers.setTimeout(5000, undefined, { signal }); continue; }           // offline for a moment
      at += bytesRead;
      length = Math.min(buffer.length, length * 2);
    }
  } finally { await handle.close(); }
}

/* ---- download manager: one at a time, FIFO queue ---- */

const jobs = new Map();          // path -> job
const queue = [];
let active = null;
const listeners = new Set();

function progressOf(done, total) {
  return total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
}

// Smoothed bytes/second; the first sample is taken as-is.
function nextSpeed(prevSpeed, bytes, ms) {
  if (ms <= 0) return prevSpeed;
  const sample = bytes / (ms / 1000);
  return prevSpeed > 0 ? prevSpeed * 0.7 + sample * 0.3 : sample;
}

const view = job => ({ path: job.path, state: job.state, done: job.done, total: job.total,
  pct: progressOf(job.done, job.total), speed: Math.round(job.speed), error: job.error || '' });

function emit(job) {
  for (const fn of listeners) { try { fn(view(job)); } catch { /* a closed window */ } }
}

function onProgress(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function list() { return [...jobs.values()].map(view); }

function start(p) {
  if (!isDrivePath(p)) throw new Error('not a Google Drive file');
  const existing = jobs.get(p);
  if (existing && (existing.state === 'queued' || existing.state === 'downloading')) return view(existing);
  const job = { path: p, state: 'queued', done: 0, total: 0, speed: 0, error: '' };
  jobs.set(p, job);
  queue.push(job);
  emit(job);
  pump();
  return view(job);
}

function cancel(p) {
  const job = jobs.get(p);
  if (!job || (job.state !== 'queued' && job.state !== 'downloading')) return false;
  const i = queue.indexOf(job);
  if (i >= 0) queue.splice(i, 1);
  job.state = 'cancelled';
  emit(job);
  return true;
}

function finish(job, state, error = '') {
  if (job.state === 'cancelled') { active = null; return pump(); }
  job.state = state;
  job.error = error;
  cache.delete(job.path);
  emit(job);
  active = null;
  pump();
}

async function pump() {
  if (active || !queue.length) return;
  const job = active = queue.shift();
  try {
    job.total = (await fs.promises.stat(job.path)).size;
    // Already on disk: nothing to fetch, and no reason to read gigabytes locally.
    cache.delete(job.path);
    if ((await driveState([job.path]))[job.path] === 'local') {
      job.done = job.total;
      return finish(job, 'done');
    }
  } catch (err) {
    return finish(job, 'error', plainError(err));
  }
  if (job.state === 'cancelled') { active = null; return pump(); }
  job.state = 'downloading';
  emit(job);
  let handle;
  try {
    handle = await fs.promises.open(job.path, 'r');
    const buffer = Buffer.allocUnsafe(LARGEST);
    for (let length = FIRST; job.done < job.total; length = Math.min(LARGEST, length * 2)) {
      const started = Date.now();
      const { bytesRead } = await handle.read(buffer, 0, Math.min(length, job.total - job.done), job.done);
      if (job.state === 'cancelled' || !bytesRead) break;
      job.done += bytesRead;
      job.speed = nextSpeed(job.speed, bytesRead, Date.now() - started);
      emit(job);
    }
    finish(job, 'done');
  } catch (err) { finish(job, 'error', plainError(err)); }
  finally { await handle?.close(); }
}

function plainError(err) {
  if (err.code === 'ENOENT') return 'File is no longer in Google Drive';
  if (err.code === 'ETIMEDOUT' || err.code === 'EIO') return 'Google Drive stopped responding. Check the connection and try again.';
  if (err.code === 'ENOSPC') return 'Not enough disk space';
  return String(err.message || err);
}

/* ---- Drive links -> files on this Mac ----
   Drive for desktop tags every synced file with its Drive file id (xattr below),
   so a drive.google.com link can play from the mounted copy instead of Google's
   web player, which asks for a sign-in inside the app. */

const ID_ATTR = 'com.google.drivefs.item-id#S';
const VIDEO_EXT = /\.(mkv|mp4|m4v|mov|avi|webm|ts|wmv|flv|mpe?g)$/i;
const INDEX_TTL = 5 * 60 * 1000;
let idIndex = null;              // { at, map: id -> path }

async function walkVideos(dir, out, depth = 0) {
  if (depth > 10) return;
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walkVideos(full, out, depth + 1);
    else if (VIDEO_EXT.test(ent.name)) out.push(full);
  }
}

// `xattr -p NAME a b` prints "a: value" per file (a bare value when given one file).
function parseIds(stdout, files) {
  const out = new Map();
  const lines = String(stdout || '').split('\n').filter(Boolean);
  if (files.length === 1 && lines.length === 1 && !lines[0].startsWith(files[0] + ': '))
    out.set(lines[0].trim(), files[0]);
  else for (const line of lines) {
    const at = line.lastIndexOf(': ');
    if (at > 0) out.set(line.slice(at + 2).trim(), line.slice(0, at));
  }
  return out;
}

function readIds(files) {
  return new Promise(resolve => execFile('/usr/bin/xattr', ['-p', ID_ATTR, ...files], { maxBuffer: 8 << 20 },
    (_err, stdout) => resolve(parseIds(stdout, files))));   // files without the tag are skipped
}

async function driveIdIndex(now = Date.now()) {
  if (idIndex && now - idIndex.at < INDEX_TTL) return idIndex.map;
  const files = [];
  let roots = [];
  try { roots = (await fs.promises.readdir(CLOUD_ROOT)).filter(n => n.startsWith('GoogleDrive-')); } catch { /* no Drive */ }
  for (const r of roots) await walkVideos(path.join(CLOUD_ROOT, r), files);
  const map = new Map();
  for (let i = 0; i < files.length; i += 200)
    for (const [id, p] of await readIds(files.slice(i, i + 200))) map.set(id, p);
  idIndex = { at: now, map };
  return map;
}

/* ids -> { id: absolute path } for the ones synced to this Mac. */
async function resolveDriveIds(ids) {
  const map = await driveIdIndex();
  const out = {};
  for (const id of Array.isArray(ids) ? ids : [])
    if (typeof id === 'string' && map.has(id)) out[id] = map.get(id);
  return out;
}

function cancelAll() { for (const job of [...queue, active].filter(Boolean)) cancel(job.path); }

module.exports = { prebuffer, openingRanges, readAhead, plainError, isDrivePath, parseFlags, driveState, progressOf, nextSpeed,
  start, cancel, cancelAll, list, onProgress, SF_DATALESS, resolveDriveIds, parseIds };
