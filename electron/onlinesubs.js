/* Online subtitle search (OpenSubtitles' keyless REST service, the same catalogue
   IINA searches). Finds exact matches by the video file's fingerprint first, then by
   title, and saves the chosen subtitle next to the video as "<name>.<lang>.srt" so
   every player (embedded mpv, IINA, in-app) picks it up from then on. */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const zlib = require('zlib');

const API = 'https://rest.opensubtitles.org/search';
const HEADERS = { 'User-Agent': 'TemporaryUserAgent', 'X-User-Agent': 'TemporaryUserAgent' };
const CHUNK = 65536;

// OpenSubtitles file fingerprint: file size + 64-bit sums of the first and last 64 KB.
async function movieHash(file) {
  const handle = await fsp.open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (size < CHUNK * 2) return null;
    let sum = BigInt(size);
    for (const offset of [0, size - CHUNK]) {
      const { buffer } = await handle.read(Buffer.alloc(CHUNK), 0, CHUNK, offset);
      for (let i = 0; i < CHUNK; i += 8) sum = (sum + buffer.readBigUInt64LE(i)) & 0xffffffffffffffffn;
    }
    return { hash: sum.toString(16).padStart(16, '0'), size };
  } finally { await handle.close(); }
}

// The service wants "name-value" path segments in alphabetical order.
function searchUrl(params) {
  return API + Object.keys(params).filter(k => params[k] !== '' && params[k] != null).sort()
    .map(k => `/${k}-${encodeURIComponent(String(params[k]).toLowerCase())}`).join('');
}

// Raw service rows -> what the panel shows, exact file matches first, then most downloaded.
function shapeResults(rows) {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : [])
    .filter(r => r && r.SubDownloadLink && r.SubFormat === 'srt' && !seen.has(r.IDSubtitleFile) && seen.add(r.IDSubtitleFile))
    .map(r => ({
      name: r.MovieReleaseName || r.SubFileName || 'Subtitle',
      language: r.LanguageName || '', lang: r.ISO639 || '',
      downloads: +r.SubDownloadsCnt || 0,
      hearingImpaired: r.SubHearingImpaired === '1',
      exact: r.MatchedBy === 'moviehash',
      link: r.SubDownloadLink, encoding: r.SubEncoding || 'utf-8'
    }))
    .sort((a, b) => b.exact - a.exact || b.downloads - a.downloads)
    .slice(0, 40);
}

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`subtitle search failed: HTTP ${res.status}`);
  return res.json();
}

async function search({ file, query, season, episode, lang = 'eng' } = {}) {
  const sublanguageid = lang || 'all';
  const fingerprint = file ? await movieHash(file).catch(() => null) : null;
  const lookups = [];
  if (fingerprint)
    lookups.push(getJson(searchUrl({ moviebytesize: fingerprint.size, moviehash: fingerprint.hash, sublanguageid })));
  if (query) lookups.push(getJson(searchUrl({ query, season, episode, sublanguageid })));
  const settled = await Promise.allSettled(lookups);
  if (settled.length && settled.every(r => r.status === 'rejected')) throw settled[0].reason;
  return shapeResults(settled.flatMap(r => r.status === 'fulfilled' ? r.value : []));
}

// Download one result and save it beside the video. Returns the saved path.
async function download({ file, link, encoding, lang } = {}) {
  const url = new URL(link);
  if (url.protocol !== 'https:' || url.hostname !== 'dl.opensubtitles.org') throw new Error('unexpected subtitle host');
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`subtitle download failed: HTTP ${res.status}`);
  let bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > 5e6) throw new Error('subtitle file is too large');
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = zlib.gunzipSync(bytes, { maxOutputLength: 5e6 });
  let text;
  try { text = new TextDecoder(String(encoding || 'utf-8').toLowerCase()).decode(bytes); }
  catch { text = bytes.toString('utf8'); }
  const tag = /^[a-z]{2,3}$/.test(lang || '') ? lang : 'en';
  const base = path.join(path.dirname(file), path.parse(file).name);
  text = text.replace(/^\uFEFF/, '');
  for (let i = 1; i <= 100; i++) {
    const out = `${base}${i === 1 ? '' : '.' + i}.${tag}.srt`;
    try {
      await fsp.writeFile(out, text, { flag: 'wx' });
      return out;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = await fsp.lstat(out);
      if (existing.isFile() && existing.size === Buffer.byteLength(text) && await fsp.readFile(out, 'utf8') === text)
        return out;
    }
  }
  throw new Error('Too many subtitle versions for this language');
}

module.exports = { search, download, movieHash, searchUrl, shapeResults };
