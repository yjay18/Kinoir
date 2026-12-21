/* Internal HTTP server for the Electron shell.
   Mirrors server.py: serves the static frontend and handles the atomic
   POST /api/save-library autosave. This is the backend that later phases
   (Ollama proxy, ffmpeg/HLS streaming, folder scanning) extend. */

const http = require('http');
const net = require('net');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const media = require('./media');
const scanner = require('./scanner');
const artwork = require('./artwork');
const { artworkFor } = require('../js/artwork.js');
const previews = require('./previews');
const subtitles = require('./subtitles');
const ai = require('./ai');
const { transcribe, MAX_BYTES: MAX_VOICE_BYTES } = require('./transcribe');
const drive = require('./drive');

const MEDIA_MIME = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.m4s': 'video/mp4',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8'
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

const STATIC_PREFIXES = ['/css/', '/js/', '/models/'];
const REMOTE_POST_ROUTES = new Set(['/api/concierge']);
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: http:; media-src 'self' blob: https: http:; frame-src https://drive.google.com https://docs.google.com; connect-src 'self' https://api.tvmaze.com https://en.wikipedia.org https://api.search.brave.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY'
};

const OLLAMA = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function isLoopbackAddress(address = '') {
  return address === '127.0.0.1' || address === '::1' ||
    address === '::ffff:127.0.0.1' || address.startsWith('127.');
}

function isLocalRequest(req) {
  return isLoopbackAddress(req.socket?.remoteAddress || '');
}

function parseCookies(header = '') {
  return Object.fromEntries(String(header).split(';').map(part => {
    const at = part.indexOf('=');
    if (at < 0) return ['', ''];
    const raw = part.slice(at + 1).trim();
    try { return [part.slice(0, at).trim(), decodeURIComponent(raw)]; }
    catch { return [part.slice(0, at).trim(), raw]; }
  }).filter(([key]) => key));
}

function constantTimeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && require('crypto').timingSafeEqual(left, right);
}

function hasAirSession(req, runtime) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies.kinoir_air || cookies.linkflix_air;
  return Boolean(runtime.air?.enabled && token && constantTimeEqual(token, runtime.air.token));
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return isLocalRequest(req);
  try {
    const parsed = new URL(origin);
    return parsed.protocol === 'http:' && parsed.host === req.headers.host;
  } catch { return false; }
}

function trustedHost(req) {
  const raw = String(req.headers.host || '');
  const hostname = raw.startsWith('[') ? raw.slice(1, raw.indexOf(']')) : raw.split(':')[0];
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (!net.isIP(hostname)) return false;
  return isLoopbackAddress(hostname) || /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
    /^fe80:/i.test(hostname) || /^fd/i.test(hostname);
}

function sanitizeLibrary(value) {
  if (Array.isArray(value)) return value.map(sanitizeLibrary);
  if (!value || typeof value !== 'object') return value;
  const sanitized = Object.fromEntries(Object.entries(value)
    .filter(([key]) => key !== 'localPath')
    .map(([key, child]) => [key, sanitizeLibrary(child)]));
  if (typeof value.localPath === 'string' && value.localPath) sanitized.localAvailable = true;
  return sanitized;
}

function reject(res, status, message, pathname = '') {
  const api = pathname.startsWith('/api/') || pathname.startsWith('/probe/') ||
    pathname.startsWith('/hls/') || pathname.startsWith('/subs/');
  const body = api
    ? JSON.stringify({ ok: false, error: message })
    : `<!doctype html><meta charset="utf-8"><title>Kinoir Air</title><style>body{font:16px system-ui;background:#080912;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:34rem;padding:2rem;text-align:center}p{color:#aeb3c2}</style><main><h1>Kinoir Air is locked</h1><p>${message}</p></main>`;
  send(res, status, body, { 'Content-Type': api ? 'application/json' : 'text/html; charset=utf-8' });
}

/* GET /api/models — the Ollama models the user has pulled (for the Settings picker). */
async function ollamaModels(res) {
  try {
    const r = await fetch(`${OLLAMA}/api/tags`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    send(res, 200, JSON.stringify({ models: (d.models || []).map(m => m.name) }),
      { 'Content-Type': 'application/json' });
  } catch (e) {
    send(res, 502, JSON.stringify({ models: [], error: `Ollama not reachable: ${e.message || e}` }),
      { 'Content-Type': 'application/json' });
  }
}

/* POST /api/concierge — proxy a chat to Ollama and stream the NDJSON reply back.
   Keeps everything same-origin (no CORS) and lets us manage the local model. */
async function ollamaConcierge(res, body) {
  let payload;
  try { payload = JSON.parse(body || '{}'); }
  catch { return send(res, 400, JSON.stringify({ error: 'bad JSON' }), { 'Content-Type': 'application/json' }); }
  const model = payload.model || 'llama3.2';
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const temperature = typeof payload.temperature === 'number' ? payload.temperature : 0.4;

  const ac = new AbortController();
  res.on('close', () => ac.abort());

  let upstream;
  try {
    upstream = await fetch(`${OLLAMA}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, stream: true, format: payload.format, options: { temperature } }),
      signal: ac.signal
    });
  } catch (e) {
    return send(res, 502, JSON.stringify({ error: `Ollama not reachable at ${OLLAMA}. Is it running? (${e.message || e})` }),
      { 'Content-Type': 'application/json' });
  }
  if (!upstream.ok) {
    const t = await upstream.text().catch(() => '');
    return send(res, 502, JSON.stringify({ error: `Ollama error ${upstream.status}: ${t.slice(0, 200)}` }),
      { 'Content-Type': 'application/json' });
  }
  res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/x-ndjson; charset=utf-8' });
  try {
    const reader = upstream.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(dec.decode(value, { stream: true }));
    }
  } catch { /* aborted or client disconnected */ }
  res.end();
}

/* POST /api/concierge on a cloud provider: same request shape as Ollama, and the
   reply is re-emitted as Ollama-style NDJSON so every caller works unchanged. */
async function cloudConcierge(res, body, chosen) {
  let payload;
  try { payload = JSON.parse(body || '{}'); }
  catch { return send(res, 400, JSON.stringify({ error: 'bad JSON' }), { 'Content-Type': 'application/json' }); }
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const line = obj => res.write(JSON.stringify(obj) + '\n');
  let started = false;
  try {
    for await (const delta of ai.streamChat({
      ...chosen,
      messages: Array.isArray(payload.messages) ? payload.messages : [],
      format: payload.format,
      // JSON and low-temperature jobs (tags, title fixes) are quick lookups
      effort: payload.format || payload.temperature === 0 ? 'low' : 'medium',
      signal: ac.signal
    })) {
      if (!started) {
        res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/x-ndjson; charset=utf-8' });
        started = true;
      }
      line({ message: { role: 'assistant', content: delta }, done: false });
    }
    if (!started) res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/x-ndjson; charset=utf-8' });
    line({ message: { role: 'assistant', content: '' }, done: true });
    res.end();
  } catch (e) {
    const error = `${chosen.provider} error: ${String(e.message || e).slice(0, 300)}`;
    if (!started) return send(res, 502, JSON.stringify({ error }), { 'Content-Type': 'application/json' });
    line({ error, done: true });
    res.end();
  }
}

/* POST /api/ai/scores { title, year, type } — Rotten Tomatoes scores found by the
   provider's web search; null when nothing grounded was found. */
async function handleScores(res, body, chosen) {
  const json = (status, obj) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json' });
  if (!['anthropic', 'openai'].includes(chosen?.provider))
    return json(501, { ok: false, error: 'Scores need an Anthropic or OpenAI key in Settings' });
  let item;
  try { item = JSON.parse(body || '{}'); } catch { return json(400, { ok: false, error: 'bad JSON' }); }
  const title = String(item.title || '').trim().slice(0, 200);
  if (!title) return json(400, { ok: false, error: 'title required' });
  try {
    const scores = await ai.audienceScores({ ...chosen, title,
      year: String(item.year || '').slice(0, 4), type: item.type === 'show' ? 'show' : 'movie' });
    json(200, { ok: true, scores });
  } catch (e) {
    json(502, { ok: false, error: String(e.message || e).slice(0, 300) });
  }
}

const libraryCache = new Map();   // targetPath -> { mtimeMs, size, library }

async function readLibrary(rootDir) {
  const target = path.join(rootDir, 'library', 'library.json');
  try {
    const st = await fsp.stat(target);
    const cached = libraryCache.get(target);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.library;
    const parsed = JSON.parse(await fsp.readFile(target, 'utf8'));
    const library = Array.isArray(parsed?.library) ? parsed.library : [];
    libraryCache.set(target, { mtimeMs: st.mtimeMs, size: st.size, library });
    return library;
  } catch {
    libraryCache.delete(target);
    return [];
  }
}

/* Atomic write of library/library.json — identical semantics to server.py:
   write a temp file on the same filesystem, then rename over the target. */
async function saveLibrary(rootDir, payload) {
  const library = payload && payload.library;
  if (!Array.isArray(library)) throw new Error('Expected a library array');
  const dir = path.join(rootDir, 'library');
  await fsp.mkdir(dir, { recursive: true });
  const target = path.join(dir, 'library.json');
  const tmp = path.join(dir, `.library.${process.pid}.${Date.now()}.tmp`);
  const data = JSON.stringify({ library }, null, 2) + '\n';
  await fsp.writeFile(tmp, data, 'utf8');
  await fsp.rename(tmp, target);
  try {
    const st = await fsp.stat(target);
    libraryCache.set(target, { mtimeMs: st.mtimeMs, size: st.size, library });
  } catch { libraryCache.delete(target); }
  return path.relative(rootDir, target);
}

function streamFile(req, res, filePath, stat, contentType, extraHeaders = {}) {
  const baseHeaders = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Type': contentType,
    ...extraHeaders
  };
  const range = req.headers?.range;
  if (range && stat.size > 0) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!m || (!m[1] && !m[2])) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    const start = m[1] ? Number(m[1]) : Math.max(0, stat.size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(stat.size - 1, Number(m[2])) : stat.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...baseHeaders, 'Content-Length': stat.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

function serveStatic(staticRoot, dataRoot, req, res, remote = false) {
  let urlPath;
  try { urlPath = decodeURIComponent(req.url.split('?')[0]); }
  catch { return send(res, 400, 'Bad request'); }
  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';
  const artFile = /^\/library\/artwork\/[a-f0-9]{24}\.(?:jpg|webp)$/.test(urlPath);
  if (urlPath.startsWith('/library/artwork/') && !artFile) return send(res, 404, 'Not found');
  const allowed = urlPath === '/index.html' || urlPath.startsWith('/library/') ||
    STATIC_PREFIXES.some(prefix => urlPath.startsWith(prefix));
  if (!allowed) return send(res, 404, 'Not found');
  // library.json / watch.json live in the writable data root; everything else is app code
  const base = urlPath.startsWith('/library/') ? dataRoot : staticRoot;
  const filePath = path.normalize(path.join(base, urlPath));
  // path-traversal guard: never serve outside the root
  if (filePath !== base && !filePath.startsWith(base + path.sep))
    return send(res, 403, 'Forbidden');
  fs.stat(filePath, async (err, stat) => {
    if (err || !stat.isFile()) return send(res, 404, 'Not found');
    if (remote && urlPath === '/library/library.json') {
      try {
        const payload = JSON.parse(await fsp.readFile(filePath, 'utf8'));
        return send(res, 200, JSON.stringify(sanitizeLibrary(payload)),
          { 'Content-Type': 'application/json; charset=utf-8' });
      } catch { return send(res, 500, JSON.stringify({ error: 'Could not read library' }),
        { 'Content-Type': 'application/json; charset=utf-8' }); }
    }
    streamFile(
      req,
      res,
      filePath,
      stat,
      MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      artFile ? { ...SECURITY_HEADERS, 'Cache-Control':'private, max-age=31536000, immutable' } : SECURITY_HEADERS
    );
  });
}

async function localAvailability(rootDir) {
  const library = await readLibrary(rootDir);
  if (!library.length) return { ids: [], missingIds: [], availableKeys: [], missingKeys: [] };
  const results = await Promise.all(library.map(async item => {
    const id = String(item.id || '');
    const candidates = item.type === 'movie'
      ? [{ file: item.localPath, key: `${id}/0/0` }]
      : (item.seasons || []).flatMap((season, si) =>
        (season.episodes || []).map((episode, ei) =>
          ({ file: episode.localPath, key: `${id}/${si}/${ei}` })));
    const linked = candidates.filter(candidate => candidate.file);
    const availableKeys = (await Promise.all(linked.map(async candidate => {
      try {
        const stat = await fsp.stat(candidate.file);
        return stat.isFile() && stat.size > 0 ? candidate.key : null;
      } catch { return null; }
    }))).filter(Boolean);
    const availableSet = new Set(availableKeys);
    return { id, available: availableKeys.length, linked: linked.length, availableKeys,
      missingKeys: linked.filter(candidate => !availableSet.has(candidate.key))
        .map(candidate => candidate.key) };
  }));
  const valid = results.filter(entry => /^[\w-]+$/.test(entry.id));
  return {
    ids: valid.filter(entry => entry.available > 0).map(entry => entry.id),
    missingIds: valid.filter(entry => entry.linked > 0 && entry.available < entry.linked)
      .map(entry => entry.id),
    availableKeys: valid.flatMap(entry => entry.availableKeys),
    missingKeys: valid.flatMap(entry => entry.missingKeys)
  };
}

/* POST /api/scan { roots:[abs...] } — walk the default Media/ folder plus any
   user folders, return parsed movie/show candidates. */
async function handleScan(rootDir, res, body) {
  let payload = {};
  try { payload = JSON.parse(body || '{}'); } catch { /* defaults */ }
  const roots = [path.join(rootDir, 'Media'), ...(Array.isArray(payload.roots) ? payload.roots : [])]
    .filter(Boolean);
  const uniq = [...new Set(roots.map(r => path.resolve(r)))];
  const result = await scanner.scanRoots(uniq, await readLibrary(rootDir));
  send(res, 200, JSON.stringify({ ok: true, roots: uniq, ...result }), { 'Content-Type': 'application/json' });
}

/* First local file for an item: the movie's own file, else the first episode
   that has one (context.md: teasers use the first episode of a series). */
async function firstLocalFile(rootDir, id) {
  const lib = await readLibrary(rootDir);
  const item = lib.find(i => i.id === id);
  if (!item) return null;
  const candidates = [item.localPath,
    ...(item.seasons || []).flatMap(s => (s.episodes || []).map(ep => ep.localPath))];
  for (const p of candidates) {
    if (!p) continue;
    try { if ((await fsp.stat(p)).isFile()) return p; } catch { /* moved/unmounted */ }
  }
  return null;
}

/* Resolve a playable local path from the SAVED library (never from the URL) —
   the path comes from library.json, which the user populated via the picker/scanner. */
async function resolveLocalPath(rootDir, id, s, e) {
  const lib = await readLibrary(rootDir);
  const item = lib.find(i => i.id === id);
  if (!item) return null;
  const p = item.type === 'movie'
    ? item.localPath
    : item.seasons?.[s]?.episodes?.[e]?.localPath;
  if (!p) return null;
  try { if (!(await fsp.stat(p)).isFile()) return null; } catch { return null; }
  return p;
}

function serveSessionFile(sess, name, req, res) {
  const file = path.join(sess.dir, path.basename(name));   // basename blocks traversal
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found');
    streamFile(req, res, file, st, MEDIA_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
  });
}

/* Local-playback routes. Returns true if the request was a media route. */
async function handleMedia(rootDir, req, res, pathname) {
  let m = pathname.match(/^\/hls\/([^/]+)\/(\d+)\/(\d+)(?:\/(0|720|1080)\/(\d{1,7})-([\w-]{1,48}))?$/);
  if (m && req.method === 'DELETE') {
    media.killSession(pathname.slice(5));
    send(res, 200, JSON.stringify({ ok: true }), { 'Content-Type': 'application/json' });
    return true;
  }
  if (req.method !== 'GET') return false;
  m = pathname.match(/^\/probe\/([^/]+)\/(\d+)\/(\d+)$/);
  if (m) {
    const [, id, s, e] = m;
    const file = await resolveLocalPath(rootDir, id, +s, +e);
    if (!file) { send(res, 404, JSON.stringify({ ok: false, error: 'no local file' }), { 'Content-Type': 'application/json' }); return true; }
    const original = await media.probe(file);
    const info = { ...original, subs: [...(original.subs || [])] };
    if (info && info.ok && subtitles.sidecarFor(file))     // generated/downloaded sidecar subs
      (info.subs = info.subs || []).push({ index: -1, lang: 'External subtitles', codec: 'sidecar' });
    send(res, 200, JSON.stringify(info), { 'Content-Type': 'application/json' });
    return true;
  }
  m = pathname.match(/^\/hls\/([^/]+)\/(\d+)\/(\d+)(?:\/(0|720|1080)\/(\d{1,7})-([\w-]{1,48}))?\/(index\.m3u8|init\.mp4|seg_\d+\.m4s)$/);
  if (m) {
    const [, id, s, e, quality, start, , name] = m;
    const key = pathname.slice(5, -(name.length + 1));
    let sess = media.sessions.get(key);
    if (!sess) {
      if (name !== 'index.m3u8') { send(res, 404, 'Stream ended'); return true; }
      const file = await resolveLocalPath(rootDir, id, +s, +e);
      if (!file) { send(res, 404, 'no local file'); return true; }
      const info = await media.probe(file);
      if (res.destroyed) return true;
      if (!info.ok || (+quality && !info.qualities.includes(+quality)) || (+start && !(+start < info.duration))) {
        send(res, 400, 'Unsupported stream'); return true;
      }
      if (media.sessions.size >= 6) { send(res, 503, 'All encoders busy'); return true; }
      sess = await media.ensureHls(key, file, info, +quality || 0, +start || 0);
    } else {
      sess.created = Date.now();
      await sess.ready;
    }
    if (sess.error) { send(res, 502, 'Stream interrupted'); return true; }
    serveSessionFile(sess, name, req, res);
    return true;
  }
  m = pathname.match(/^\/subs\/([^/]+)\/(\d+)\/(\d+)\/(-?\d+)\.vtt$/);
  if (m) {
    const [, id, s, e, idx] = m;
    const file = await resolveLocalPath(rootDir, id, +s, +e);
    if (!file) { send(res, 404, 'no local file'); return true; }
    const vtt = +idx < 0
      ? await subtitles.sidecarVtt(file)                   // generated/external sidecar
      : await media.subtitleVtt(`${id}/${s}/${e}`, file, +idx);
    if (!vtt) { send(res, 404, 'no sidecar'); return true; }
    const buf = await fsp.readFile(vtt);
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/vtt; charset=utf-8', 'Content-Length': buf.length });
    res.end(buf);
    return true;
  }
  return false;
}

// Coalesce saves during a long download. Always re-read the most recent
// library before starting another pass, and never write two indexes at once.
function updateArtwork(root, runtime, force) {
  runtime.checkArt = true;
  runtime.forceArt ||= force;
  if (!runtime.artJob) {
    runtime.artJob = (async () => {
      let updated = false;
      while (runtime.checkArt) {
        runtime.checkArt = false;
        const force = runtime.forceArt;
        runtime.forceArt = false;
        const library = await readLibrary(root);
        await artwork.refresh(root, library.filter(i => i.tvmazeId || i.wikiTitle || i.imdbId ||
          (i.type === 'movie' && (i.dates || i.localPath))), {force, progress:() => { updated = true; }});
      }
      return {updated};
    })().finally(() => { runtime.artJob = null; });
  }
  return runtime.artJob;
}

async function handleArtwork(root, runtime, req, res, pathname) {
  const reply = (data, status=200) => send(res,status,JSON.stringify(data),{'Content-Type':'application/json'});
  if (req.method === 'GET' && pathname === '/api/artwork') {
    const [library,index] = await Promise.all([readLibrary(root),artwork.loadIndex(root)]);
    return reply(Object.fromEntries(library.map(i => [i.id,artworkFor(i,index)])));
  }
  if (req.method !== 'POST') return reply({},405);
  if (pathname === '/api/artwork/refresh') {
    const force = new URL(req.url,'http://localhost').searchParams.get('force') === '1';
    return reply(await updateArtwork(root,runtime,force));
  }
  const upload = pathname === '/api/artwork/upload';
  const limit = upload ? artwork.MAX_IMAGE : 4096;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return reply({},413);
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (upload) return reply(await artwork.saveUpload(root,bytes));
  if (pathname === '/api/artwork/movie') {
    const {title,year,runtime:minutes} = JSON.parse(bytes.toString());
    return reply(await artwork.movieInfo(title,year,undefined,minutes));
  }
  reply({},404);
}

function handle(staticRoot, dataRoot, runtime, req, res) {
  const pathname = req.url.split('?')[0];
  if (!trustedHost(req)) return reject(res, 421, 'This hostname is not allowed.', pathname);
  const local = isLocalRequest(req);
  const pair = pathname.match(/^\/pair\/([A-Za-z0-9_-]{20,128})$/);
  if (!local && req.method === 'GET' && pair) {
    if (!runtime.air?.enabled || !constantTimeEqual(pair[1], runtime.air.token))
      return reject(res, 403, 'Pairing is disabled or this code has expired.', pathname);
    res.writeHead(302, {
      ...SECURITY_HEADERS,
      'Cache-Control': 'no-store',
      'Set-Cookie': `kinoir_air=${encodeURIComponent(runtime.air.token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`,
      Location: '/index.html'
    });
    res.end();
    return;
  }
  const remote = !local;
  if (remote && !hasAirSession(req, runtime))
    return reject(res, 403, 'Enable Kinoir Air in Settings, then scan the current pairing code.', pathname);
  if ((req.method === 'POST' || req.method === 'DELETE') && !sameOrigin(req))
    return reject(res, 403, 'Cross-site requests are not allowed.', pathname);
  if (remote && req.method === 'POST' && !REMOTE_POST_ROUTES.has(pathname))
    return reject(res, 403, 'Kinoir Air devices are read-only.', pathname);
  if ((req.method === 'GET' || req.method === 'DELETE') &&
      (pathname.startsWith('/probe/') || pathname.startsWith('/hls/') || pathname.startsWith('/subs/'))) {
    handleMedia(dataRoot, req, res, pathname)
      .then(done => { if (!done) send(res, 404, 'Not found'); })
      .catch(err => send(res, 500, JSON.stringify({ error: String(err.message || err) }), { 'Content-Type': 'application/json' }));
    return;
  }
  if (pathname === '/api/artwork' || pathname.startsWith('/api/artwork/')) {
    handleArtwork(dataRoot,runtime,req,res,pathname)
      .catch(() => reject(res,400,'Artwork unavailable.',pathname));
    return;
  }
  if (req.method === 'POST' && pathname === '/api/runtime') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 64 * 1024) req.destroy(); });
    req.on('end', async () => {
      let timer;
      try {
        const { id } = JSON.parse(body || '{}');
        if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw new Error('invalid id');
        const library = await readLibrary(dataRoot);
        const movie = library.find(item => item.id === id && item.type === 'movie');
        if (!movie?.localPath) throw new Error('no local movie');
        const info = await Promise.race([
          media.probe(movie.localPath),
          new Promise(resolve => { timer = setTimeout(() => resolve(null), 5000); })
        ]);
        const minutes = Math.round(info?.duration / 60);
        send(res, 200, JSON.stringify(info?.ok && Number.isFinite(minutes) && minutes > 0
          ? { ok: true, minutes } : { ok: false }), { 'Content-Type': 'application/json' });
      } catch {
        send(res, 200, JSON.stringify({ ok: false }), { 'Content-Type': 'application/json' });
      } finally { clearTimeout(timer); }
    });
    return;
  }
  // ---- AI subtitle generation (offline Whisper) ----
  if (req.method === 'POST' && pathname === '/api/subtitles/generate') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 64 * 1024) req.destroy(); });
    req.on('end', async () => {
      try {
        const { id, s = 0, e = 0 } = JSON.parse(body || '{}');
        if (!id) throw new Error('no id');
        const file = await resolveLocalPath(dataRoot, id, +s, +e);
        if (!file) return send(res, 404, JSON.stringify({ ok: false, error: 'no local file' }),
          { 'Content-Type': 'application/json' });
        const job = subtitles.generate(
          runtime.packsRoot || dataRoot,
          runtime.resourcesDir || process.resourcesPath,
          `${id}/${s}/${e}`,
          file
        );
        send(res, 200, JSON.stringify({ ok: true, job: { state: job.state, pct: job.pct } }),
          { 'Content-Type': 'application/json' });
      } catch (err) {
        send(res, 500, JSON.stringify({ ok: false, error: String(err.message || err) }),
          { 'Content-Type': 'application/json' });
      }
    });
    return;
  }
  if (req.method === 'GET') {
    const sm = pathname.match(/^\/api\/subtitles\/status\/([^/]+)\/(\d+)\/(\d+)$/);
    if (sm) {
      const j = subtitles.status(`${sm[1]}/${sm[2]}/${sm[3]}`);
      send(res, 200, JSON.stringify(j), { 'Content-Type': 'application/json' });
      return;
    }
    const lm = pathname.match(/^\/api\/subtitles\/list\/([^/]+)$/);
    if (lm) {
      (async () => {
        const lib = await readLibrary(dataRoot);
        const item = lib.find(i => i.id === lm[1]);
        if (!item) return send(res, 404, JSON.stringify({ ok: false }), { 'Content-Type': 'application/json' });
        const rows = [];
        if (item.type === 'movie') {
          if (item.localPath) rows.push({ s: 0, e: 0, title: item.title,
            hasSubs: !!subtitles.sidecarFor(item.localPath),
            job: subtitles.status(`${item.id}/0/0`).state });
        } else {
          (item.seasons || []).forEach((se, si) => (se.episodes || []).forEach((ep, ei) => {
            if (ep.localPath) rows.push({ s: si, e: ei,
              title: `S${si + 1} E${ei + 1} — ${ep.title || 'Episode ' + (ei + 1)}`,
              hasSubs: !!subtitles.sidecarFor(ep.localPath),
              job: subtitles.status(`${item.id}/${si}/${ei}`).state });
          }));
        }
        send(res, 200, JSON.stringify({ ok: true, rows,
          whisper: !!subtitles.resolveWhisper(
            runtime.resourcesDir || process.resourcesPath,
            runtime.packsRoot || dataRoot
          ) }),
          { 'Content-Type': 'application/json' });
      })().catch(err => send(res, 500, JSON.stringify({ ok: false, error: String(err.message || err) }),
        { 'Content-Type': 'application/json' }));
      return;
    }
  }
  if (req.method === 'GET' && pathname === '/api/preview/status') {
    send(res, 200, JSON.stringify({ ok: true, version: 2 }),
      { 'Content-Type': 'application/json' });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/preview/list') {
    previews.listAvailable(dataRoot).then(entries =>
      send(res, 200, JSON.stringify({ ok: true, entries }),
        { 'Content-Type': 'application/json' })
    ).catch(error => send(res, 500, JSON.stringify({ ok: false, entries: [],
      error: String(error.message || error) }), { 'Content-Type': 'application/json' }));
    return;
  }
  const still = pathname.match(/^\/api\/preview\/still\/([\w-]+)$/);
  if (req.method === 'GET' && still) {
    previews.previewStill(dataRoot, still[1]).then(async file => {
      const stat = await fs.promises.stat(file);
      if (!res.destroyed) streamFile(req, res, file, stat, 'image/jpeg', { 'Cache-Control': 'private, max-age=3600' });
    }).catch(() => send(res, 404, 'No cached preview'));
    return;
  }
  // Legacy preview URL. New previews live in the shareable library folder.
  if (req.method === 'GET' || req.method === 'HEAD') {
    const pm = pathname.match(/^\/preview\/([\w-]+)\.mp4$/);
    if (pm) {
      const file = previews.previewPath(dataRoot, pm[1]);
      fs.stat(file, (err, st) => {
        if (err || !st.isFile()) return send(res, 404, 'no preview');
        streamFile(req, res, file, st, 'video/mp4');
      });
      return;
    }
  }
  if (req.method === 'POST' && pathname === '/api/preview/build') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 64 * 1024) req.destroy(); });
    req.on('end', async () => {
      try {
        const { id, allowCloud } = JSON.parse(body || '{}');
        if (!/^[\w-]+$/.test(String(id || ''))) throw new Error('invalid id');
        if (await previews.reusePreview(dataRoot, id))
          return send(res, 200, JSON.stringify({ ok: true, ready: true, cached: true,
            preview: previews.previewKey(id) }), { 'Content-Type': 'application/json' });
        const file = await firstLocalFile(dataRoot, id);
        if (!file) return send(res, 404, JSON.stringify({ ok: false, error: 'no local file' }),
          { 'Content-Type': 'application/json' });
        // Seeking into an online-only Drive file pulls it over the network; only do
        // that when the user opened the title, never for background/hover warming.
        if (!allowCloud && (await drive.driveState([file]))[file] === 'online')
          return send(res, 409, JSON.stringify({ ok: false, online: true,
            error: 'streams from Google Drive; open the title or download it for a preview' }),
          { 'Content-Type': 'application/json' });
        await previews.buildPreview(dataRoot, id, file);
        send(res, 200, JSON.stringify({ ok: true, ready: true, preview: previews.previewKey(id) }), { 'Content-Type': 'application/json' });
      } catch (e) {
        send(res, 500, JSON.stringify({ ok: false, error: String(e.message || e) }),
          { 'Content-Type': 'application/json' });
      }
    });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/ip') {
    const os = require('os');
    const candidates = [];
    for (const [name, list] of Object.entries(os.networkInterfaces()))
      for (const iface of list || [])
        if (iface.family === 'IPv4' && !iface.internal)
          candidates.push({ name, address: iface.address });
    // prefer real LAN (private-range) addresses on en* over VPN/bridge adapters
    const isPrivate = a => /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(a);
    candidates.sort((a, b) =>
      (isPrivate(b.address) - isPrivate(a.address)) ||
      (/^en/.test(b.name) - /^en/.test(a.name)));
    const ip = candidates[0]?.address || '127.0.0.1';
    send(res, 200, JSON.stringify({ ip, port: req.socket.localPort }), { 'Content-Type': 'application/json' });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/local-availability') {
    localAvailability(dataRoot).then(status =>
      send(res, 200, JSON.stringify({ ok: true, ...status }), { 'Content-Type': 'application/json' })
    ).catch(error => send(res, 500, JSON.stringify({ ok: false, ids: [], missingIds: [],
      availableKeys: [], missingKeys: [],
      error: String(error.message || error) }), { 'Content-Type': 'application/json' }));
    return;
  }
  if (req.method === 'GET' && pathname === '/api/qr') {
    const url = new URL('http://localhost' + req.url);
    const text = url.searchParams.get('text');
    if (!text) return send(res, 400, 'no text');
    try {
      const qrcode = require('qrcode');
      qrcode.toString(text, { type: 'svg' }, (err, svg) => {
        if (err) return send(res, 500, 'error');
        send(res, 200, svg, { 'Content-Type': 'image/svg+xml' });
      });
    } catch (e) {
      send(res, 500, 'error');
    }
    return;
  }
  if (req.method === 'GET' && pathname === '/api/models') return ollamaModels(res);
  if (req.method === 'POST' && pathname === '/api/concierge') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 8 * 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      // JSON and zero-temperature calls are background jobs (tags, titles, summaries)
      let quick = false;
      try { const p = JSON.parse(body || '{}'); quick = Boolean(p.format) || p.temperature === 0; } catch { /* bad JSON is reported below */ }
      const chosen = runtime.ai?.resolve?.(quick ? 'quick' : 'chat');
      return chosen && chosen.provider !== 'ollama' ? cloudConcierge(res, body, chosen) : ollamaConcierge(res, body);
    });
    return;
  }
  if (req.method === 'POST' && pathname === '/api/voice/transcribe') {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > MAX_VOICE_BYTES) req.destroy(); else chunks.push(c); });
    req.on('end', async () => {
      const json = (status, obj) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json' });
      try {
        const text = await transcribe({ audio: Buffer.concat(chunks), mime: String(req.headers['content-type'] || ''),
          openaiKey: runtime.ai?.openaiKey?.() || '', packsRoot: runtime.packsRoot, resourcesDir: runtime.resourcesDir });
        json(200, { ok: true, text: String(text || '').trim().slice(0, 500) });
      } catch (e) {
        json(502, { ok: false, error: String(e.message || e).slice(0, 300) });
      }
    });
    return;
  }
  if (req.method === 'POST' && pathname === '/api/ai/scores') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 64 * 1024) req.destroy(); });
    req.on('end', () => handleScores(res, body, runtime.ai?.resolve?.('quick')));
    return;
  }
  if (req.method === 'POST' && pathname === '/api/scan') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1 * 1024 * 1024) req.destroy(); });
    req.on('end', () => handleScan(dataRoot, res, body)
      .catch(e => send(res, 500, JSON.stringify({ ok: false, error: String(e.message || e) }), { 'Content-Type': 'application/json' })));
    return;
  }
  if (req.method === 'POST' && pathname === '/api/save-library') {
    let body = '';
    req.on('data', c => {
      body += c;
      if (body.length > 200 * 1024 * 1024) req.destroy();   // 200 MB guard
    });
    req.on('end', async () => {
      try {
        const rel = await saveLibrary(dataRoot, JSON.parse(body || '{}'));
        send(res, 200, JSON.stringify({ ok: true, path: rel }),
          { 'Content-Type': 'application/json' });
      } catch (e) {
        send(res, 400, JSON.stringify({ ok: false, error: String(e.message || e) }),
          { 'Content-Type': 'application/json' });
      }
    });
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD')
    return serveStatic(staticRoot, dataRoot, req, res, remote);
  send(res, 405, 'Method not allowed');
}

/* Start on preferredPort, walking forward a few ports if it's taken.
   `dataRoot` (writable: library/, Media/) defaults to staticRoot for dev.
   Resolves { server, port }. */
function startServer(staticRoot, preferredPort = 4174, dataRoot = staticRoot, runtime = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => handle(staticRoot, dataRoot, runtime, req, res));
    let port = preferredPort;
    const maxPort = preferredPort + 25;
    let settled = false;
    const onError = err => {
      if (err.code === 'EADDRINUSE' && port < maxPort) {
        port += 1;
        listen();
      } else if (!settled) {
        settled = true;
        reject(err);
      }
    };
    function listen() {
      // macOS can allow a wildcard bind even when another server owns loopback.
      // shortcut: a process grabbing loopback between probe close and listen still wins; re-check after listen if it ever bites.
      const probe = net.createServer();
      probe.once('error', onError);
      probe.listen(port, '127.0.0.1', () => {
        probe.close(err => {
          if (err) return onError(err);
          server.listen(port, '0.0.0.0');
        });
      });
    }
    server.on('error', onError);
    server.once('listening', () => {
      settled = true;
      resolve({ server, port });
    });
    listen();
  });
}

module.exports = {
  startServer,
  readLibrary,
  saveLibrary,
  isLoopbackAddress,
  localAvailability,
  sanitizeLibrary,
  sameOrigin,
  trustedHost
};
