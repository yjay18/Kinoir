/* Preview clips live independently of the original media and watch history.
   The manifest is a quality index. A missing row never hides a playable clip. */
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const media = require('./media');

const PREVIEW_VERSION = 3;
const SEGMENTS = 4;
const SEG_SECONDS = 2.5;

function run(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(media.ffmpegPath(), ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 180000 });
    let err = '';
    proc.stderr.on('data', d => { err = (err + d).slice(-2000); });
    proc.on('error', reject);
    proc.on('close', code => code === 0 ? resolve()
      : reject(new Error(err.split('\n').filter(Boolean).pop() || 'Preview encoding failed')));
  });
}

async function encode(file, tmp) {
  const info = await media.probe(file);
  if (!info.ok || !info.width || !info.height) throw new Error('Cannot read preview source');
  if (info.duration < 30) throw new Error('Video too short for a preview');

  const inputs = [], filters = [], links = [];
  for (let i = 0; i < SEGMENTS; i++) {
    // Stay out of the ending and opening credits. Seek before decoding each excerpt.
    const start = info.duration * (.08 + .62 * (i + .2 + Math.random() * .6) / SEGMENTS);
    inputs.push('-ss', start.toFixed(2), '-t', String(SEG_SECONDS), '-threads', '2', '-i', file);
    filters.push(`[${i}:${info.videoIndex}]setpts=PTS-STARTPTS[v${i}]`);
    links.push(`[v${i}]`);
    if (info.acodec) {
      filters.push(`[${i}:a:0]aresample=48000,asetpts=PTS-STARTPTS[a${i}]`);
      links.push(`[a${i}]`);
    }
  }
  filters.push(`${links.join('')}concat=n=${SEGMENTS}:v=1:a=${info.acodec ? '1[v][a]' : '0[v]'}`);
  const scale = "scale=w='min(iw,1920)':h='min(ih,1080)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos";
  const tone = info.hdr ? 'zscale=t=linear:npl=100,format=gbrpf32,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,' : '';
  filters.push(`[v]fps=${Math.min(info.fps || 24,30)},${scale},${tone}format=yuv420p[vout]`);
  const args = [...inputs, '-filter_complex', filters.join(';'), '-map', '[vout]',
    ...(info.acodec ? ['-map', '[a]', '-c:a', 'aac', '-ac', '2', '-b:a', '160k'] : ['-an']),
    '-movflags', '+faststart', '-y'];
  const software = () => run([...args, '-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-threads', '4', tmp]);
  if (process.platform === 'darwin') {
    await run([...args, '-c:v', 'h264_videotoolbox', '-b:v', info.width > 1280 ? '8M' : '5M', tmp]).catch(software);
  } else await software();
  const result = await media.probe(tmp);
  if (!result.ok || result.duration < SEGMENTS * SEG_SECONDS - 1 || (info.acodec && !result.acodec))
    throw new Error('Incomplete preview, keeping previous clip');
  return result;
}

function createPreviewStore(dataRoot, folder) {
  const library = path.join(dataRoot, 'library');
  const dir = folder || path.join(library, 'previews');
  const manifest = path.join(folder || library, 'previews.jsonl');
  const pending = new Map();
  let tail = Promise.resolve();
  function clipPath(id) {
    if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw new Error('Invalid title id');
    return path.join(dir, id + '.mp4');
  }

  async function index() {
    const rows = new Map();
    const text = await fs.readFile(manifest, 'utf8').catch(err => {
      if (err.code !== 'ENOENT') throw err;
      return '';
    });
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const {id,version,width,height} = JSON.parse(line);
        if (typeof id === 'string' && /^[\w-]+$/.test(id))
          rows.set(id, {id, file:`previews/${id}.mp4`, version:Number(version) || 2, width, height});
      } catch { /* a single truncated line should not discard the rest */ }
    }
    return rows;
  }

  async function lookup(id, rows) {
    const st = await fs.lstat(clipPath(id)).catch(() => null);
    if (!st?.isFile() || !st.size) return null;
    rows ||= await index().catch(() => new Map());
    return rows.get(id) || {id, file:`previews/${id}.mp4`, version:2};
  }

  async function listAvailable() {
    const entries = await fs.readdir(dir, {withFileTypes:true}).catch(() => []);
    if (!entries.length) return [];
    const rows = await index().catch(() => new Map());
    const clips = entries.filter(e => e.isFile() && /^[\w-]+\.mp4$/.test(e.name));
    const available = await Promise.all(clips.map(e => lookup(e.name.slice(0,-4),rows)));
    return available.filter(Boolean).sort((a,b) => a.id.localeCompare(b.id));
  }

  // Serialise index changes and ffmpeg work. Two requests for the same file share one encode.
  function enqueue(key, work) {
    if (pending.has(key)) return pending.get(key);
    const job = tail.then(work).finally(() => pending.delete(key));
    pending.set(key,job);
    tail = job.catch(() => {});
    return job;
  }

  function build(id, file) {
    const out = clipPath(id);
    return enqueue(out, async () => {
      if (folder) await fs.access(dir); // never recreate a missing mount as a local directory
      else await fs.mkdir(dir, {recursive:true});
      const tmp = path.join(dir,`.${id}.${process.pid}.${Date.now()}.tmp.mp4`);
      const next = `${manifest}.${process.pid}.tmp`;
      try {
        const {width,height} = await encode(file,tmp);
        const rows = await index();
        const entry = {id, file:`previews/${id}.mp4`, version:PREVIEW_VERSION, width, height};
        rows.set(id,entry);
        await fs.writeFile(next, [...rows.values()].map(row => JSON.stringify(row)).join('\n') + '\n');
        await fs.rename(tmp,out);
        await fs.rename(next,manifest);
        return entry;
      } finally {
        await Promise.all([tmp,next].map(f => fs.rm(f,{force:true}).catch(() => {})));
      }
    });
  }

  // Stills only ever decode a saved clip. Browsing never pulls in the original movie.
  async function still(id) {
    const clip = clipPath(id);
    const target = clip + '.jpg';
    const source = await fs.lstat(clip);
    if (!source.isFile() || !source.size) throw new Error('Missing clip');
    const cached = await fs.lstat(target).catch(() => null);
    if (cached?.isFile() && cached.size && cached.mtimeMs >= source.mtimeMs) return target;
    return enqueue(target, async () => {
      const tmp = target + '.tmp.jpg';
      try {
        await run(['-i',clip,'-frames:v','1','-q:v','2','-y',tmp]);
        await fs.rename(tmp,target);
        return target;
      } finally {
        await fs.rm(tmp,{force:true}).catch(() => {});
      }
    });
  }

  return {dir, clipPath, listAvailable, lookup, build, still};
}

module.exports = { createPreviewStore, PREVIEW_VERSION };
