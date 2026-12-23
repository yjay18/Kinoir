/* Parse release names and use existing local links to identify numbered siblings. */

const { mediaTitleKey, releaseYear } = require('../js/titlematch.js');
const fsp = require('fs/promises');
const path = require('path');

const VIDEO_EXT = new Set(['.mkv', '.mp4', '.m4v', '.mov', '.avi', '.webm', '.ts', '.wmv', '.flv', '.mpg', '.mpeg']);

// release/quality noise stripped from titles
const JUNK = new RegExp('\\b(' + [
  '1080p', '2160p', '720p', '480p', '4k', 'uhd', 'hdr', 'sdr', 'x264', 'x265', 'h264', 'h265',
  'hevc', 'avc', 'xvid', 'divx', 'aac', 'aac2', 'ac3', 'eac3', 'dts', 'dd5', 'ddp5', 'truehd',
  'atmos', '5 1', '7 1', 'bluray', 'blu ray', 'brrip', 'bdrip', 'bdremux', 'remux', 'webrip',
  'web dl', 'webdl', 'hdrip', 'dvdrip', 'dvd', 'hdtv', 'proper', 'repack', 'extended',
  'unrated', 'uncut', 'internal', 'limited', 'amzn', 'nf', 'hmax', 'dsnp', 'atvp', 'yts', 'yify',
  'rarbg', 'evo', 'ettv', 'ntb', 'tgx', 'multi', 'dual', 'dubbed', 'subbed'
].join('|') + ')\\b', 'i');

const SEASONISH = /^(?:specials?|(?:season|s)[\s._-]*(\d{1,2}))(?:$|[\s._-])/i;

function titleCase(s) {
  return s.split(' ').filter(Boolean).map(w =>
    /^[A-Z0-9]{2,4}$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
  ).join(' ');
}

function cleanTitle(value) {
  const clean = value.replace(/^\s*(?:\[[^\]]+\][ ._-]*)+(?=\p{L}|\d)/u, '')
    .replace(/\{(?:imdb|tmdb|tvdb)[^}]*\}/gi, '')
    .replace(/[._–—()[\]{}-]+/g, ' ').replace(/\s+/g,' ').trim();
  const noise = clean.match(JUNK);
  return noise && noise.index ? clean.slice(0,noise.index).trim() : clean;
}

function titleParts(value) {
  const text = cleanTitle(value);
  // A year must follow the title. Keep numeric titles and fictional dates.
  const date = text.match(/ (18[89]\d|19\d\d|20\d\d)$/);
  const dated = date && +date[1] <= new Date().getFullYear() + 1;
  return { title:titleCase(dated ? text.slice(0,date.index) : text), year:dated ? date[1] : '' };
}

function parseVideo(absPath, root, anchor) {
  const rawName = path.basename(absPath);
  const base = path.parse(absPath).name;
  const dir = path.dirname(absPath);
  const folder = path.basename(dir).match(SEASONISH);
  const season = folder ? +(folder[1] || 0) : anchor?.season;
  const marker = base.match(/(?:s(?:eason)?[ ._-]*(\d{1,2})[ ._-]*e(?:p(?:isode)?)?[ ._-]*(\d{1,3})(?!\d))/i) ||
    base.match(/(?<!\d)(\d{1,2})x(\d{1,3})(?!\d)/i);
  const bare = !marker && season != null && (base.match(/(?:^|[ ._-])e(?:p(?:isode)?)?[ ._-]*(\d{1,3})(?!\d)/i) ||
    base.match(/^(\d{1,3})(?=$|[\s._-])/));
  const tag = marker || bare;
  if (tag) {
    const prefix = titleParts(base.slice(0, tag.index));
    const parent = folder ? path.dirname(dir) : dir;
    const series = prefix.title ? prefix : titleParts(path.basename(parent));
    const useKnown = bare && !prefix.title && anchor && anchor.season === season;
    const tail = base.slice(tag.index + tag[0].length);
    const episode = +(marker ? marker[2] : bare[1]);
    const end = marker && tail.match(/^(?:[ ._-]*e|[-–])(\d{1,3})(?!\d)/i);
    const episodeEnd = end && +end[1] > episode ? +end[1] : undefined;
    return {
      kind:'episode', show:useKnown ? anchor.title : series.title || 'Unknown Show',
      year:useKnown ? anchor.year : series.year, existingId:useKnown ? anchor.id : undefined,
      season:marker ? +marker[1] : season, episode, episodeEnd,
      epTitle:titleCase(cleanTitle(episodeEnd ? tail.slice(end[0].length) : tail)), rawName, path:absPath
    };
  }
  const movie = titleParts(base);
  if (!movie.title) movie.title = dir !== root ? titleParts(path.basename(dir)).title : rawName;
  return { kind:'movie', ...movie, rawName, path:absPath };
}

const EXCLUDE_PATTERN = /\b(extras?|bonus|featurettes?|behind the scenes|deleted scenes|interviews?|trailers?|sample|bloopers?|making of|torrents?)\b/i;

async function walk(dir, out, excluded, depth = 0) {
  if (depth > 8 || excluded.some(root => dir === root || dir.startsWith(root + path.sep))) return;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); }
  catch { return; }
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    if (EXCLUDE_PATTERN.test(ent.name)) continue;

    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(full, out, excluded, depth + 1);
    else if (VIDEO_EXT.has(path.extname(ent.name).toLowerCase())) out.push(full);
  }
}

async function scanRoots(roots, library = [], excluded = []) {
  const knownPaths = new Set(), anchors = new Map();
  for (const item of library) {
    if (item.localPath) knownPaths.add(item.localPath);
    for (const se of item.seasons || []) for (const ep of se.episodes || []) {
      if (!ep.localPath) continue;
      knownPaths.add(ep.localPath);
      const dir = path.dirname(ep.localPath);
      const old = anchors.get(dir);
      const season = /^\d+$/.test(ep.season) ? Number(ep.season) : null;
      // A folder containing multiple seasons or shows is ambiguous.
      const agrees = !anchors.has(dir) || (old?.id === item.id && old?.season === season);
      anchors.set(dir, agrees && season != null ?
        {id:item.id,title:item.title,year:releaseYear(item),season} : null);
    }
  }
  const flat = [];
  for (const root of roots) await walk(root, flat, excluded);
  const files = new Set(flat);
  // Some one-season series have only 1.mp4, 2.mp4 … in a named folder.
  // Flag the inference for review and never override conflicting existing links.
  const numbers = new Map();
  for (const abs of files) {
    const dir = path.dirname(abs);
    const name = path.basename(dir);
    if (anchors.has(dir) || SEASONISH.test(name) || /^(media|movies?|films?|videos?|downloads?|tv|shows?|series)$/i.test(name)) continue;
    const stem = path.parse(abs).name;
    if (!/^\d{1,3}$/.test(stem)) continue;
    if (!numbers.has(dir)) numbers.set(dir,new Set());
    numbers.get(dir).add(+stem);
  }
  for (const [dir, set] of numbers) {
    if ([1,2,3].every(n => set.has(n))) {
      const series = titleParts(path.basename(dir));
      anchors.set(dir,{...series,season:1,inferred:true});
    }
  }
  const movies = [];
  const showsMap = new Map();
  let newFiles = 0;
  for (const abs of files) {
    const root = roots.find(r => abs.startsWith(r + path.sep)) || roots[0];
    const anchor = anchors.get(path.dirname(abs));
    const c = parseVideo(abs, root, anchor);
    c.isNew = !knownPaths.has(abs);
    if (c.isNew) newFiles++;
    if (c.kind === 'movie') movies.push(c);
    else {
      const key = c.existingId ? 'id:' + c.existingId : mediaTitleKey(c.show) + ':' + c.year;
      if (!showsMap.has(key)) showsMap.set(key, {
        show:c.show, year:c.year, existingId:c.existingId, inferred:!!anchor?.inferred, episodes:[]
      });
      showsMap.get(key).episodes.push(c);
    }
  }
  for (const s of showsMap.values())
    s.episodes.sort((a, b) => (a.season - b.season) || (a.episode - b.episode));
  return { movies, shows:[...showsMap.values()], counts:{files:files.size,newFiles} };
}

module.exports = { scanRoots, parseVideo };
