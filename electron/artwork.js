/* Save verified, original-resolution art separately from the editable library.
   Only provider IDs and clean title queries cross the network. */
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { bestMatch, mediaTitleKey, releaseYear, splitTitle } = require('../js/titlematch.js');
const { identity, episodeKey, managedCover } = require('../js/artwork.js');
const { parseVideo } = require('./scanner');

const directory = root => path.join(root, 'library', 'artwork');
const MAX_IMAGE = 16 * 1024 * 1024;
const MAX_PIXELS = 36000000;
const hosts = new Map([
  ['api.tvmaze.com', 650], ['static.tvmaze.com', 220], ['www.wikidata.org', 600],
  ['v3-cinemeta.strem.io', 480], ['images.metahub.space', 240], ['episodes.metahub.space', 280]
]);
const slots = new Map();
const mirrors = new Map([
  ['v3-cinemeta.strem.io','cinemeta-live.strem.io'],
  ['images.metahub.space','live.metahub.space']
]);

async function request(url, limit) {
  const host = new URL(url).hostname;
  if (!hosts.has(host)) throw new Error('Unsupported artwork host');
  const start = Math.max(Date.now(), slots.get(host) || 0);
  slots.set(host, start + hosts.get(host));
  if (start > Date.now()) await delay(start - Date.now());
  const options = {
    redirect: 'manual', signal: AbortSignal.timeout(18000),
    headers: { 'User-Agent': 'Kinoir/1.0 (https://github.com/yjay18/Kinoir)' }
  };
  let res = await fetch(url,options);
  const target = new URL(url);
  if (res.status === 307 && mirrors.has(host)) {
    target.hostname = mirrors.get(host);
    if (res.headers.get('location') === target.href) {
      await res.body?.cancel();
      res = await fetch(target,options);
    }
  }
  const location = res.headers.get('location');
  if (host === 'episodes.metahub.space' && res.status === 301 &&
      /^https:\/\/image\.tmdb\.org\/t\/p\/original\/[\w-]+\.jpg$/.test(location)) {
    await res.body?.cancel();
    res = await fetch(location,options);
  }
  if (res.status === 429) slots.set(host, Date.now() + Math.max(10000, Number(res.headers.get('retry-after')) * 1000 || 0));
  if (!res.ok || +res.headers.get('content-length') > limit) {
    await res.body?.cancel();
    throw Object.assign(new Error('Artwork provider returned ' + res.status), {status:res.status});
  }
  let size = 0;
  const parts = [];
  for await (const part of res.body) {
    size += part.length;
    if (size > limit) throw new Error('Artwork response is too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function json(url) {
  return JSON.parse((await request(url, 6 * 1024 * 1024)).toString());
}

async function atomicWrite(file, bytes) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp, bytes, { flag: 'wx' });
    await fs.rename(tmp, file);
  } finally { await fs.unlink(tmp).catch(() => {}); }
}

const validImage = /^https:\/\/(?:static\.tvmaze\.com\/uploads\/images\/original_untouched\/\d+\/\d+\.(?:jpg|png)|images\.metahub\.space\/(?:poster|background)\/(?:original|large|medium)\/tt\d{7,10}\/img|episodes\.metahub\.space\/tt\d{7,10}\/\d+\/\d+\/original\.jpg)$/;

async function saveImage(dir, url, kind, get = request) {
  if (!validImage.test(url)) throw new Error('Unsupported image URL');
  return storeImage(dir, url, kind, () => get(url, MAX_IMAGE));
}

async function saveUpload(root, bytes) {
  const dir = directory(root);
  await fs.mkdir(dir, {recursive:true});
  return storeImage(dir, bytes, 'upload', () => bytes);
}

async function storeImage(dir, source, kind, read) {
  const key = createHash('sha256').update(source).digest('hex').slice(0,24);
  const file = key + '.jpg', card = key + '.webp';
  const full = path.join(dir, file), small = path.join(dir, card);
  const existing = await fs.readFile(full).catch(() => null);
  const bytes = existing || await read();
  const sharp = require('sharp');
  const input = sharp(bytes, {limitInputPixels:MAX_PIXELS, failOn:'error'});
  const { width, height, format } = await input.metadata();
  const ok = kind === 'upload' || (kind === 'poster' ? width >= 440 && height > width :
    width >= (kind === 'episode' ? 300 : 960) && width > height);
  if (!ok || !['jpeg','png','webp'].includes(format)) throw new Error('Unexpected image dimensions or format');
  const cardWidth = kind === 'poster' || kind === 'upload' ? 640 : 960;
  if (!existing || !(await fs.stat(small).catch(() => null))?.size) {
    const preview = await input.clone().resize({width:cardWidth,withoutEnlargement:true}).webp({quality:89,effort:2}).toBuffer();
    if (!existing) await atomicWrite(full, format === 'jpeg' ? bytes : await input.jpeg({quality:96}).toBuffer());
    await atomicWrite(small, preview);
  }
  return { file, card, width, height };
}

const imdb = value => /^tt\d{7,10}$/.test(value) ? value : '';
const publicName = title => typeof title === 'string' && title.trim() && title.length <= 180 &&
  !/[/\\\x00-\x1f]|\.(?:mkv|avi|mp4|mov|m4v|webm)$/i.test(title);

async function movieInfo(title, year, get = json, runtime) {
  if (!publicName(title)) return null;
  const data = await get('https://v3-cinemeta.strem.io/catalog/movie/top/search=' + encodeURIComponent(title) + '.json');
  const movies = (data?.metas || []).filter(r => r.type === 'movie' && imdb(r.id))
    .map(r => ({ title: r.name, year: String(r.releaseInfo || '').slice(0,4), imdbId: r.id,
      summary: r.description || '', genres: r.genres || [], image: `https://images.metahub.space/poster/original/${r.id}/img` }));
  const exact = bestMatch(title, movies, year, 'movie');
  // The movie search endpoint normally returns names and artwork only.
  async function details(movie) {
    const {meta} = await get(`https://v3-cinemeta.strem.io/meta/movie/${movie.imdbId}.json`);
    if (meta?.id !== movie.imdbId) return movie;
    return { ...movie, summary:meta.description || movie.summary, genres:meta.genres || movie.genres,
      runtime:parseInt(meta.runtime,10) || undefined };
  }
  if (exact) {
    const match = await details(exact).catch(() => exact);
    if (runtime && match.runtime && Math.abs(match.runtime - runtime) > 10) return null;
    return match;
  }
  if (year || !(runtime > 0)) return null;
  // A duration only distinguishes versions with the same main title.
  const key = mediaTitleKey(title);
  const versions = movies.filter(m => mediaTitleKey(m.title.split(':')[0]) === key);
  if (!versions.length || versions.length > 4) return null;
  const matches = [];
  for (const version of versions) {
    const candidate = await details(version);
    if (Math.abs(candidate.runtime - runtime) <= 2) matches.push(candidate);
  }
  return matches.length === 1 ? matches[0] : null;
}

async function movieId(item, get) {
  if (imdb(item.imdbId)) return item.imdbId;
  // Resolve the saved article itself. This separates remakes, translations
  // and releases whose IMDb listing differs from the display title.
  if (publicName(item.wikiTitle) && mediaTitleKey(item.wikiTitle) === mediaTitleKey(item.title)) {
    const data = await get('https://www.wikidata.org/w/api.php?action=wbgetentities&sites=enwiki&titles=' +
      encodeURIComponent(item.wikiTitle) + '&props=claims&format=json').catch(() => null);
    const claims = Object.values(data?.entities || {})[0]?.claims;
    const ids = (claims?.P345 || []).map(c => imdb(c.mainsnak?.datavalue?.value)).filter(Boolean);
    if (ids.length === 1) return ids[0];
  }
  const year = releaseYear(item) || (item.localPath && parseVideo(item.localPath, path.dirname(item.localPath)).year);
  if (!year && !item.wikiTitle) return '';
  const info = await movieInfo(splitTitle(item.title).title, year, get, item.runtime);
  return info?.imdbId || '';
}

function showImages(item, show) {
  const episodes = show._embedded?.episodeswithspecials || [];
  const byId = new Map(episodes.map(e => [String(e.id), e]));
  const byNumber = new Map(episodes.filter(e => Number.isInteger(e.number)).map(e => [`${e.season}:${e.number}`, e]));
  const stills = {}, reference = {};
  for (const season of item.seasons || []) for (const ep of season.episodes || []) {
    const key = episodeKey(ep);
    const match = ep.tvmazeId ? byId.get(String(ep.tvmazeId)) : byNumber.get(`${ep.season}:${ep.number}`);
    if (!key || !match) continue;
    if (match.image?.original) stills[key] = match.image.original;
    if (match.name && Number.isInteger(match.number)) reference[key] = match;
  }
  const backgrounds = (show._embedded?.images || []).filter(i => i.type === 'background')
    .map(i => i.resolutions?.original).filter(i => i?.width > i?.height)
    .sort((a,b) => b.width - a.width);
  return { imdbId: imdb(show.externals?.imdb), poster:show.image?.original, backdrop:backgrounds[0]?.url, stills, reference };
}

// Episode numbering varies between providers. Require an exact episode
// title and position in the same IMDb series before using the alternate still.
async function improveStills(row, reference, getJson, getImage, dir) {
  const candidates = Object.entries(reference).filter(([key]) => (row.episodes[key]?.height || 0) < 720);
  if (!candidates.length) return;
  const result = await getJson(`https://v3-cinemeta.strem.io/meta/series/${row.imdbId}.json`).catch(() => null);
  if (result?.meta?.id !== row.imdbId) return;
  const videos = new Map((result.meta.videos || []).map(v => [`${v.season}:${v.episode}`,v]));
  for (const [key,ep] of candidates) {
    const video = videos.get(`${ep.season}:${ep.number}`);
    if (!video?.name || mediaTitleKey(video.name) !== mediaTitleKey(ep.name)) continue;
    const url = `https://episodes.metahub.space/${row.imdbId}/${ep.season}/${ep.number}/original.jpg`;
    const asset = await saveImage(dir,url,'episode',getImage).catch(() => null);
    if (asset && asset.width > (row.episodes[key]?.width || 0)) row.episodes[key] = asset;
  }
}

async function sources(item, get) {
  if (item.type === 'movie') return { imdbId: await movieId(item,get) };
  if (!/^\d+$/.test(item.tvmazeId)) return {};
  const data = await get(`https://api.tvmaze.com/shows/${item.tvmazeId}?embed[]=images&embed[]=episodeswithspecials`);
  if (String(data.id) !== String(item.tvmazeId)) return {};
  return showImages(item,data);
}

// The library often has no genre, year or director. Keep the catalogue's own answer beside the artwork.
async function facts(item, imdbId, get) {
  const show = item.type === 'show';
  const [data, maze] = await Promise.all([
    get(`https://v3-cinemeta.strem.io/meta/${show ? 'series' : 'movie'}/${imdbId}.json`),
    show && /^\d+$/.test(item.tvmazeId) ? get('https://api.tvmaze.com/shows/' + item.tvmazeId) : {}
  ]);
  const meta = data?.meta?.id === imdbId ? data.meta : {};
  const text = list => (Array.isArray(list) ? list : []).filter(v => typeof v === 'string' && v.length < 80);
  return {
    // TVmaze files sitcoms about a family under Family, which reads as suitable for children.
    genres: [...new Set([...text(meta.genres), ...text(maze?.genres).filter(g => g !== 'Family')])],
    director: show ? '' : text(meta.director).slice(0,2).join(' and '),
    year: String(meta.releaseInfo || meta.year || '').match(/^\d{4}/)?.[0] || '',
    // Long entries arrive cut off, so end them at the last complete sentence, or else the last complete word.
    about: String(meta.description || '').replace(/(?<=[.!?])\s[^.!?]*\.{3}$/, '').replace(/\s\S*\.{3}$/, '…').slice(0,600)
  };
}

async function loadIndex(root) {
  try {
    const data = JSON.parse(await fs.readFile(path.join(directory(root),'index.json'),'utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return {};
}

async function batch(list, work) {
  const jobs = list.values();
  await Promise.all(Array.from({length:3},async () => {
    for (const job of jobs) await work(job);
  }));
}

async function refreshPictures(root, library, {getJson=json, getImage=request, force=false, progress=()=>{}}) {
  const dir = directory(root);
  await fs.mkdir(dir, {recursive:true});
  const index = await loadIndex(root);
  const files = new Set(await fs.readdir(dir));
  const usable = asset => asset && files.has(asset.file) && files.has(asset.card);
  const pending = library.filter(item => {
    if (!/^[\w-]{1,128}$/.test(item.id) || Object.hasOwn(Object.prototype,item.id)) return false;
    const old = index[item.id];
    if (force || old?.identity !== identity(item)) return true;
    if (old.poster && !usable(old.poster) || old.backdrop && !usable(old.backdrop)) return true;
    if (Object.values(old.episodes || {}).some(art => !usable(art))) return true;
    if (item.type === 'show' && old.episodeSet !== episodeSet(item)) return true;
    return Date.now() - old.checked > (old.incomplete ? 86400000 : 30 * 86400000);
  });
  if (!pending.length) return index;
  const frames = [], alternates = [];
  let writing = Promise.resolve(), complete = 0;
  const save = () => {
    writing = writing.then(() => atomicWrite(path.join(dir,'index.json'),JSON.stringify(index)));
    return writing;
  };
  await batch(pending, async item => {
    const old = index[item.id];
    const row = old?.identity === identity(item) ? {...old} : {identity:identity(item)};
    for (const kind of ['poster','backdrop']) if (!usable(row[kind])) delete row[kind];
    const source = await sources(item,getJson).catch(() => ({}));
    if (source.imdbId && row.imdbId && source.imdbId !== row.imdbId) {
      delete row.poster;
      delete row.backdrop;
      delete row.genres;
    }
    if (source.imdbId) row.imdbId = source.imdbId;
    for (const kind of ['poster','backdrop']) {
      if (kind === 'poster' && (item.customCover || !managedCover(item.cover))) continue;
      if (kind === 'backdrop' && item.backdrop) continue;
      const urls = [source[kind]];
      if (source.imdbId) {
        const name = kind === 'poster' ? 'poster' : 'background';
        for (const size of ['original','large','medium'])
          urls.push(`https://images.metahub.space/${name}/${size}/${source.imdbId}/img`);
      }
      for (const src of urls) {
        if (!src) continue;
        const asset = await saveImage(dir,src,kind,getImage).catch(() => null);
        if (!asset) continue;
        if (!usable(row[kind]) || asset.width >= row[kind].width) row[kind] = asset;
        if (src !== source[kind] || asset.width >= (kind === 'poster' ? 1080 : 1920)) break;
      }
    }
    row.incomplete = (!row.poster && !item.customCover && managedCover(item.cover)) || (!row.backdrop && !item.backdrop);
    row.checked = Date.now();
    if (item.type === 'show') {
      row.episodes = Object.fromEntries(Object.entries(row.episodes || {}).filter(([,a]) => usable(a)));
      row.episodeSet = episodeSet(item);
      const start = frames.length;
      for (const [key,url] of Object.entries(source.stills || {})) {
        if (force || !usable(row.episodes[key])) frames.push({row, key, url});
      }
      if (source.reference && source.imdbId) alternates.push({row,reference:source.reference});
      if (frames.length !== start || source.reference) row.episodeSet = null;
      if (!source.stills) row.incomplete = true;
    }
    index[item.id] = row;
    progress({stage:'titles',done:++complete,total:pending.length});
    if (complete === 1 || complete % 5 === 0) await save();
  });
  await save();
  complete = 0;
  await batch(frames,async ({row,key,url}) => {
    const still = await saveImage(dir,url,'episode',getImage).catch(() => null);
    if (still && still.width >= (row.episodes[key]?.width || 0)) row.episodes[key] = still;
    if (!row.episodes[key]) row.incomplete = true;
    progress({stage:'episodes',done:++complete,total:frames.length});
    if (complete % 40 === 0) await save();
  });
  await batch(alternates,async ({row,reference}) => {
    await improveStills(row,reference,getJson,getImage,dir);
    await save();
  });
  for (const item of pending) {
    if (item.type === 'show') index[item.id].episodeSet = episodeSet(item);
  }
  await save();
  return index;
}

async function addFacts(index, library, {getJson=json, progress=()=>{}}) {
  const unknown = library.filter(item => Object.hasOwn(index,item.id) && index[item.id].imdbId && !index[item.id].genres);
  let added = 0, failed = 0;
  await batch(unknown, async item => {
    if (failed > 4) return;                      // offline: try again on the next refresh
    const row = index[item.id];
    const info = await facts(item,row.imdbId,getJson).catch(error => error.status === 404 ? {genres:[]} : null);
    if (!info) { failed++; return; }
    Object.assign(row,info);
    progress({stage:'facts',done:++added,total:unknown.length});
  });
  return added;
}

async function refresh(root, library, options = {}) {
  const index = await refreshPictures(root,library,options);
  if (await addFacts(index,library,options)) await atomicWrite(path.join(directory(root),'index.json'),JSON.stringify(index));
  return index;
}

function episodeSet(item) {
  const keys = (item.seasons || []).flatMap(s => (s.episodes || []).map(episodeKey));
  return createHash('sha256').update(JSON.stringify(keys)).digest('hex');
}

module.exports = { refresh, loadIndex, movieInfo, saveImage, saveUpload, MAX_IMAGE };
