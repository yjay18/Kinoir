const { Worker } = require('node:worker_threads');
const fs = require('node:fs/promises');
const { local, extract } = require('./film');

// Renderer supplies availability, paths come only from the saved show.
function neighbours(library, file, {s,e,seasons}) {
  const item=library.find(i=>i.type==='show' && i.seasons?.[s]?.episodes?.[e]?.localPath===file);
  if (!item) return {};
  let next, peer;
  for (let si=s;si<item.seasons.length && !next;si++) {
    const episodes=item.seasons[si].episodes || [];
    for (let ei=si===s ? e+1 : 0;ei<episodes.length;ei++) {
      if (!seasons?.[si]?.episodes?.[ei]) continue;
      next=episodes[ei].localPath;
      if (si===s) peer=next;
      break;
    }
  }
  for (let ei=e-1;ei>=0;ei--) {
    const previous=item.seasons[s].episodes[ei].localPath;
    if (previous && seasons?.[s]?.episodes?.[ei]) { peer=previous; break; }
  }
  return {next,peer};
}

function chapterSegments(chapters, duration) {
  const segments = [];
  for (const [i,chapter] of chapters.entries()) {
    const title = String(chapter.title || '').trim().toLowerCase().replace(/^\d+\s*[-.:]\s*/, '');
    const start = +chapter.time, end = +(chapters[i+1]?.time ?? duration);
    if (!(start >= 0 && end <= duration+.5 && end-start >= 5)) continue;
    if (/^(?:op\d*|intro|introduction|opening(?: credits| sequence| theme)?|title sequence|main titles|オープニング)(?:$|\s+[-:/])/.test(title)
        && start < Math.min(600,duration*.4) && end-start < 240)
      segments.push({kind:'intro',start,end});
    if (/^(?:ed\d*|outro|credits|(?:ending|end|closing)(?: credits| sequence| theme)?|エンディング)(?:$|\s+[-:/])/.test(title)
        && start > duration*.55 && duration-start < 900)
      segments.push({kind:'credits',start,end:Math.min(end,duration)});
  }
  return segments;
}

// Compare changes in level and treble over time, independent of absolute volume.
// 25 ms samples let a shared theme move around behind different cold opens.
const HZ = 40;
function fingerprint(pcm) {
  const n = Math.max(0, Math.floor(pcm.length / 200)-2);
  const energy = new Float32Array(n), tilt = new Float32Array(n), change = new Float32Array(n);
  for (let i=0;i<n;i++) {
    let power = 0, high = 0, previous = 0;
    for (let j=i*200;j<(i+3)*200;j+=2) {
      const sample = pcm.readInt16LE(j);
      power += sample*sample;
      high += (sample-previous)**2;
      previous = sample;
    }
    energy[i] = 10*Math.log10(1+power);
    tilt[i] = 10*Math.log10(1+high) - energy[i];
    change[i] = energy[i] - energy[Math.max(0,i-HZ)];
  }
  return {energy,tilt,change};
}

function compare(a,b,signal) {
  return new Promise((resolve,reject) => {
    const worker = new Worker(require.resolve('./theme-match'), {workerData:{theme:[a,b,HZ]}});
    const abort = () => { void worker.terminate(); reject(signal.reason); };
    signal.addEventListener('abort',abort,{once:true});
    worker.once('message',resolve);
    worker.once('error',reject);
    worker.once('exit',() => {
      signal.removeEventListener('abort',abort);
      reject(new Error('Theme comparison stopped'));
    });
  });
}

const cache = new Map();
async function sample(file,kind,signal) {
  const stat = await fs.stat(file);
  const key = [file,stat.size,stat.mtimeMs,kind].join(':');
  if (cache.has(key)) return cache.get(key);
  const before = kind==='intro' ? [] : ['-sseof','-210'];
  const pcm = await extract(file,['-threads','1',...before],['-map','0:a:0','-vn','-sn',
    '-t','270','-ac','1','-ar','4000','-f','s16le'],signal);
  const data = fingerprint(pcm);
  if (cache.size>=24) cache.delete(cache.keys().next().value);
  cache.set(key,data);
  return data;
}

async function matchThemes(file,peer,duration,chapters,signal,found) {
  if (!peer || peer===file || duration<480 || !await local(file) || !await local(peer)) return;
  for (const kind of ['intro','credits']) {
    if (chapters.some(c=>c.kind===kind)) continue;
    signal.throwIfAborted();
    const a=await sample(file,kind,signal), b=await sample(peer,kind,signal);
    signal.throwIfAborted();
    const match=await compare(a,b,signal);
    if (!match || match.end-match.start>180) continue;
    const base=kind==='intro' ? 0 : duration-a.energy.length/HZ;
    const end=base+match.end;
    if (kind==='intro' && end>duration*.45) continue;
    found({kind,start:base+match.start,end});
  }
}

module.exports={neighbours,chapterSegments,fingerprint,compare,matchThemes};
