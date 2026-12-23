// One director per embedded load. Only explicitly named actions cross the phone boundary.
const { scheduledBreaks, nextBreak, quietPoint } = require('../js/programme');
const { chapterSegments, matchThemes } = require('./segments');
const { isDrivePath, prebuffer, readAhead } = require('./drive');
const { linesFor, colorsFor, still, askFilm, local, loudness, adGain } = require('./film');
const { formatClock } = require('../js/watchpos.js');
const { TEXT_SUB_CODECS } = require('./media');
const path = require('node:path');
const fs = require('node:fs/promises');

const MB = 1024 * 1024;

async function adsIn(folder) {
  if (!folder) return [];
  const files = await fs.readdir(folder, {withFileTypes:true}).catch(() => []);
  return files.filter(f => f.isFile() && !f.name.startsWith('.') && /\.(mp4|m4v|mov|webm)$/i.test(f.name))
    .map(f => path.join(folder, f.name)).sort();
}

function screenPlayer(mpv, send, prefs, provider) {
  let screen, clips = [], deck = [], last, shuffled;
  const audio = {volume:100, muted:false};
  const noAds = 'No ads yet. Turn them on in Settings.';
  const config = () => prefs().ads || {};
  const notify = text => mpv.command(['show-text', text, '2500']);
  const emit = (type, extra) => send({requestId:screen.requestId, type, ...extra});
  function stop() {
    screen?.cancel.abort();
    screen = null;
  }
  async function refresh() {
    const folder = prefs().adsFolder;
    const files = await adsIn(folder);
    if (folder === prefs().adsFolder && screen?.overlay !== 'ads') {
      if (files.length !== clips.length || files.some((file,i)=>file !== clips[i]) || shuffled !== (config().shuffle !== false)) {
        deck = [];
        shuffled = config().shuffle !== false;
        last = undefined;
        if (screen) screen.warming = null;
      }
      clips = files;
      if (screen?.ready) { timeline(); prepareAd(); }
    }
    return {folder, clips:clips.map(file => path.basename(file))};
  }
  function start(info) {
    stop();
    screen = {...info, position:info.start || 0, paused:false, duration:0, lines:[], colors:[], chapters:[], markers:[], matches:[], skipped:new Set(),
      cancel:new AbortController(), times:[], past:new Set(), queue:0, speed:1, delay:0, ready:false, levels:new Map()};
    if (config().enabled) void refresh();
  }
  function timeline() {
    const s = screen;
    const cfg = config();
    s.times = clips.length ? scheduledBreaks(s.duration,s.show,cfg,s.plan,s.chapters,s.lines,s.channel) : [];
    if (s.queue) s.times = [...s.times.filter(t => Math.abs(t-s.queue)>90),s.queue];
    const past = [...s.past];
    s.times = s.times.filter(t => t===s.queue || (!past.some(p=>Math.abs(p-t)<=90) &&
      !s.markers.some(m=>t>=m.start && t<m.end))).sort((a,b) => a-b);
    mpv.command(['kinoir-strip', JSON.stringify({colors:s.colors, breaks:s.times, crt:Boolean(s.crt)})]);
  }
  // Peek without consuming. Leaving a looping break early keeps unseen clips in order.
  function upcoming(n) {
    while (deck.length < n) {
      const round = clips.map((_,i)=>i);
      if (shuffled && round.length>1) {
        for (let i=round.length-1;i>0;i--) {
          const j=Math.floor(Math.random()*(i+1));
          [round[i],round[j]]=[round[j],round[i]];
        }
        // Finish a partial round without repeating a clip in the same break.
        if (deck.length) {
          const pending = new Set(deck);
          round.sort((a,b)=>Number(pending.has(a))-Number(pending.has(b)));
        } else if (round[0]===last) [round[0],round[1]]=[round[1],round[0]];
      }
      deck.push(...round);
    }
    return deck.slice(0,n).map(id=>({id,name:path.parse(clips[id]).name}));
  }
  function prepareAd() {
    const s = screen;
    if (!config().enabled || !clips.length || !s?.ready) return;
    const file = clips[upcoming(1)[0].id];
    if (s.warming === file) return;
    s.warming = file;
    s.preparing?.abort();
    s.preparing = new AbortController();
    const signal = AbortSignal.any([s.cancel.signal,s.preparing.signal]);
    if (config().leveling !== false && !s.measuring) {
      s.measuring = true;
      local(s.file).then(ok=>ok && loudness(s.file,Math.floor(Math.max(s.position,Math.min(90,s.duration*.2))),s.cancel.signal))
        .then(level=>{ if (Number.isFinite(level)) s.level=level; }).catch(()=>{});
    }
    (async () => {
      const cloud = isDrivePath(file);
      const bytes = cloud ? await prebuffer(file,{ahead:16*MB},signal) : 0;
      if (config().leveling === false || s.levels.has(file)) return;
      if (cloud && bytes < (await fs.stat(file)).size && !await local(file)) return;
      const level = await loudness(file,0,signal);
      s.levels.set(file,level);
    })().catch(()=>{});
  }
  function adStarted(requestId,id) {
    const s=screen;
    if (!s || s.requestId !== requestId || s.overlay !== 'ads' || !s.remaining || deck[0] !== id) return;
    last = deck.shift();
    const gain = config().leveling === false ? 1 : adGain(s.level,s.levels.get(clips[id]));
    prepareAd();
    s.remaining--;
    if (!s.loop || s.remaining) return {gain};
    s.remaining=clips.length;
    return {gain,next:upcoming(s.remaining)};
  }
  function updateSegments() {
    const s=screen;
    if (!s.ready || !s.duration || s.skipMode==='off') { timeline(); return; }
    const named=chapterSegments(s.metadata || [],s.duration);
    s.markers = [...named,...s.matches.filter(m=>!named.some(c=>c.kind===m.kind))];
    updatePrompt();
    timeline();
  }
  function updatePrompt() {
    const s=screen;
    const marker=s.markers.find(m=>s.position>=m.start && s.position<m.end-.5);
    if (s.marker===marker) return;
    s.marker=marker;
    mpv.command(['kinoir-skip',marker ? 'Skip '+marker.kind : '']);
  }
  function skipSegment() {
    const s=screen, marker=s.marker;
    s.skipped.add(marker.kind);
    s.marker=null;
    mpv.command(['kinoir-skip','']);
    mpv.command(['seek',String(marker.end),'absolute+exact']);
  }
  function advance(value) {
    const s=screen;
    const point = nextBreak(s.times,s.position,value);
    s.position = value;
    updatePrompt();
    if (s.overlay || !s.ready || !s.duration) return;
    if (!s.bufferingNext && !s.paused && s.next && isDrivePath(s.next) && value>=s.duration-120 && value>0) {
      s.bufferingNext=true;
      const mb=[0,8,16,32,64].includes(s.prefetch) ? s.prefetch : 16;
      if (mb) void prebuffer(s.next,{ahead:mb*MB},s.cancel.signal).catch(()=>{});
    }
    if (s.marker && s.skipMode==='auto' && !s.paused && !s.skipped.has(s.marker.kind)) skipSegment();
    else if (point) {
      s.past.add(point);
      if (point === s.queue) s.queue = 0;
      timeline();
      cut(false);
    }
  }
  function readLines() {
    const s = screen, track = s.track;
    s.raw = [];
    s.lines = [];
    if (track && !TEXT_SUB_CODECS.test(track.codec)) return;
    linesFor(s.file, track, s.cancel.signal).then(lines => {
      if (s !== screen || s.track !== track) return;
      s.raw = lines;
      retime();
    }).catch(() => {});
  }
  function retime() {
    const s = screen;
    if (!s.raw?.length) return;
    s.lines = s.raw.map(l => ({text:l.text,start:l.start*s.speed+s.delay,end:l.end*s.speed+s.delay}));
    timeline();
  }
  function event(ev) {
    const s = screen;
    if (s?.requestId !== ev.requestId) return;
    const {type,value} = ev;
    if (type === 'loaded') {
      s.ready = true;
      local(s.file).then(ok => ok || readAhead(s.file, () => s.byte, s.cancel.signal)).catch(() => {});
      readLines();
      prepareAd();
      if (s.channel) notify(`${s.channel.number}  ${s.channel.name}\n${s.title}${s.episode ? ', ' + s.episode : ''}\nNext: ${s.channel.next}`);
    } else if (type === 'duration') s.duration = value;
    else if (type === 'tracks') {
      s.track = value.find(t => t.type === 'sub' && !t['main-selection']);
      if (s.ready) readLines();
      return;
    } else if (type === 'chapters') { s.metadata=value; s.chapters = value.map(c => +c.time); updateSegments(); return; }
    else if (type === 'sub-delay') { s.delay = value; retime(); return; }
    else if (type === 'sub-speed') { s.speed = value; retime(); return; }
    else if (type === 'volume' || type === 'mute') {
      if (type==='mute') audio.muted=Boolean(value);
      else audio.volume=value;
      if (s.overlay==='ads') emit('ad-audio',audio);
      return;
    }
    else if (type === 'caption') {
      const text = value.replace(/<[^>]*>/g, '').trim();
      if (text && !s.raw?.length && text !== s.lines.at(-1)?.text)
        s.lines.push({start:s.position, end:s.position+3, text});
      return;
    } else if (type === 'pause') { s.paused = Boolean(value); return; }
    else if (type === 'sub-visibility') { s.subs = Boolean(value); return; }
    else if (type === 'time') {
      s.byte = ev.byte;
      advance(value);
    } else if (['skip-segment','cut','ask','queue','again','guide','channel-up','channel-down','channel-last','restart'].includes(type) ||
      /^channel-[1-9]$/.test(type)) { control({action:type}); return; }
    else if (['error','closed','eof'].includes(type)) stop();
    if (s.ready && s.duration && !s.sampled && screen === s) {
      s.sampled = true;
      updateSegments();
      if (s.show && s.peer && s.skipMode!=='off') {
        matchThemes(s.file,s.peer,s.duration,s.markers,s.cancel.signal,marker=>{
          if (screen===s) { s.matches.push(marker); updateSegments(); }
        }).catch(()=>{});
      }
      colorsFor(s.file,s.duration,s.cancel.signal).then(colors => {
        if (s === screen) { s.colors = colors; timeline(); }
      }).catch(() => {});
    }
    send(ev);
  }
  function cover(kind) {
    const s = screen;
    s.overlay = kind;
    s.wasPaused = s.paused;
    mpv.command(['set','pause','yes']);
    s.frame = mpv.frame().catch(() => null);
    mpv.cover(true);
  }
  function uncover(requestId) {
    const s = screen;
    if (!s?.overlay || s.requestId !== requestId) return;
    if (s.overlay === 'ads' && !s.wasPaused) mpv.command(['seek',String(Math.max(0,s.position-3)),'absolute+exact']);
    s.overlay = '';
    mpv.cover(false);
    mpv.command(['set','pause',s.wasPaused ? 'yes' : 'no']);
  }
  function cut(manual) {
    const s = screen, cfg = config();
    if (!cfg.enabled || !clips.length) return notify(noAds);
    if (manual && cfg.quiet && !s.paused) {
      const target = s.lines.find((l,i) => l.end > s.position && l.end < s.position+30 && s.lines[i+1]?.start-l.end >= 3);
      if (target) { s.queue = target.end+1; timeline(); return notify('Ad break at ' + formatClock(s.queue)); }
    }
    if (manual) {
      s.past.add(s.position);
      if (Math.abs(s.queue-s.position)<=90) s.queue=0;
      timeline();
    }
    cover('ads');
    s.loop = manual && (cfg.loop ?? true);
    s.remaining = s.loop ? clips.length : Math.min(clips.length,cfg.count || 1);
    emit('ads', {list:upcoming(s.remaining), config:{skip:0, card:true,...cfg}, loop:s.loop, position:s.position, title:s.title, episode:s.episode, art:picture(), ...audio});
  }
  const picture = () => /^\/library\/artwork\/[\da-f]{24}\.(webp|jpg)$/.test(screen.art) ? screen.art : undefined;
  function snapshot() {
    if (!screen?.ready) return {playing:false};
    const s = screen;
    const {title,episode,position,duration,paused,overlay,channel,colors,times,queue,subs,requestId} = s;
    return {playing:true,art:picture(),title,episode,position,duration,paused,...audio,segment:s.marker?.kind,overlay,channel,colors,times,queue,subs,requestId,
      ads:Boolean(config().enabled && clips.length),
      captions:s.lines.filter(l => l.start <= position && l.end > position-45).slice(-5)};
  }
  async function ask(question) {
    if (!screen?.ready || screen.asking || typeof question !== 'string' || !question.trim()) return {error:'Play a title and ask one question at a time.'};
    const s = screen;
    s.asking = true;
    if (!s.overlay) s.frame = mpv.frame().catch(() => null);      // asked from a phone: the film is still running
    try {
      return await askFilm(s,question.trim().slice(0,800),provider(),AbortSignal.any([s.cancel.signal,AbortSignal.timeout(60000)]));
    } catch (e) { return {error:e.name === 'Error' ? e.message : 'Question cancelled or timed out.'}; }
    finally { s.asking = false; }
  }
  function control({action,value,requestId} = {}) {
    const s = screen;
    if (!s?.ready || (requestId !== undefined && s.requestId !== requestId)) return false;
    if (s.overlay === 'ads' && action === 'skip') { emit('skip'); return true; }
    if (s.overlay && !(s.overlay==='ads' && ['volume','mute'].includes(action))) return false;
    if (action==='skip-segment') {
      if (!s.marker) return false;
      skipSegment();
      return true;
    }
    const cfg = config();
    if (action === 'cut') cut(true);
    else if (action === 'ask') {
      cover('ask');
      emit('ask', { ...snapshot(), provider:prefs().ai?.askProvider || 'gemini' });
    } else if (action === 'queue') {
      if (!cfg.enabled || !clips.length) notify(noAds);
      else if (s.queue) { s.queue = 0; timeline(); notify('Queued break cancelled'); }
      else if (s.position+600 >= s.duration) notify('Less than ten minutes left');
      else { s.queue = quietPoint(s.position+600,s.chapters,s.lines,30); timeline(); notify('Ad break at ' + formatClock(s.queue)); }
    } else if (action === 'again') {
      const line = s.lines.filter(l => l.start <= s.position-.6).at(-1);
      mpv.command(['seek',String(Math.max(0,line ? line.start-.3 : s.position-10)),'absolute+exact']);
      mpv.command(['set','sub-visibility','yes']);
      mpv.command(['set','pause','no']);
    } else if (action === 'seek' && Number.isFinite(value)) {
      s.position = Math.min(s.duration,Math.max(0,value));        // known at once: a second press on the phone adds to it
      mpv.command(['seek',String(s.position),'absolute+exact']);
    } else if (action === 'volume' && Number.isFinite(value)) {
      audio.volume = Math.min(100,Math.max(0,value));
      mpv.command(['set','volume',String(audio.volume)]);
    } else if (['pause','mute','sub-visibility'].includes(action)) mpv.command(['cycle',action]);
    else if (action === 'restart') mpv.command(['seek','0','absolute']);
    else if (action === 'guide' || /^channel-(up|down|last|[1-9])$/.test(action)) emit(action);
    else return false;
    return true;
  }
  return { start, stop, refresh, control, adStarted, uncover, snapshot, event, ask,
    ad: index => config().enabled ? clips[index] : null,
    // The paused picture, or an earlier one. Never past the playhead: a later frame could give the story away.
    frame: (id, at) => screen?.requestId !== id ? null : at === undefined ? screen.frame
      : still(screen.file,Math.min(at,screen.position),screen.cancel.signal).catch(() => null) };
}
module.exports = {screenPlayer};
