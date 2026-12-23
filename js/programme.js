// Slots are anchored to the clock so tuning away and back doesn't restart a film.
export function channels(library, available, categories, custom = []) {
  const groups = new Map();
  for (const item of library) {
    const titles = [];
    function add(source, s, e) {
      if (!source?.localPath || !available(source.localPath, item, s, e)) return;
      const valid = Number.isFinite(+source.runtime) && +source.runtime > 0;
      const minutes = valid ? +source.runtime : item.type === 'show' ? 24 : 100;
      titles.push({ id: item.id, s, e, duration: Math.max(60, Math.round(minutes * 60)), estimated: !valid });
    }
    if (item.type === 'show') item.seasons?.forEach((season, s) => season.episodes?.forEach((ep, e) => add(ep, s, e)));
    else add(item, 0, 0);
    if (!titles.length) continue;
    const genres = categories ? categories(item) : [item.genre];
    for (const name of new Set(['Kinoir', item.type === 'show' ? 'Shows' : 'Movies', ...genres])) {
      if (!name) continue;
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(...titles);
    }
  }
  const handpicked = custom.map(({name,ids}, index) => ({name, custom:index,
    titles:(groups.get('Kinoir') || []).filter(t => ids.includes(t.id))})).filter(c => c.titles.length);
  const automatic = [...groups].map(([name,titles]) => ({name,titles}));
  return [...handpicked,...automatic].map((channel,index) => ({...channel, number:index+1,
    period:channel.titles.reduce((sum,t) => sum + t.duration,0)}));
}

export function schedule(channel, now, horizon = 10800) {
  const slots = [];
  let start = now - (now + (channel.number - 1) * 973) % channel.period;
  for (let i = 0; start < now + horizon || slots.length < 2; i++) {
    const title = channel.titles[i % channel.titles.length];
    const end = start + title.duration;
    if (end > now) slots.push({ ...title, start, end });
    start = end;
  }
  return slots;
}

export function quietPoint(target, chapters, cues, range) {
  const clear = t => !cues.some(l => l.start < t + .75 && l.end > t - .75);
  const chapter = chapters.filter(t => Math.abs(t - target) < range && clear(t))
    .sort((a,b) => Math.abs(a - target) - Math.abs(b - target))[0];
  if (chapter) return chapter;
  let best = target, distance = range;
  let end = -Infinity;
  for (let i = 0; i < cues.length; i++) {
    end = Math.max(end, cues[i].end);
    const next = cues[i+1]?.start ?? Infinity;
    if (next - end < 3) continue;
    const t = Math.min(next - 1, Math.max(end + 1, target));
    if (Math.abs(t - target) < distance) { best = t; distance = Math.abs(t - target); }
  }
  return best;
}

// No break comes closer than this to the start or the end, in seconds.
export const adEdge = show => (show ? 4 : 15) * 60;

// Minutes between breaks as set in Settings. 0 means one break, half way.
export const adInterval = (cfg, show) => show ? cfg.showEvery ?? 10 : cfg.filmEvery || 45;

// Turning ads on for Channels must not turn them on everywhere else.
export const channelAds = (cfg, on) => ({ ...cfg, channels: on, enabled: cfg.enabled || on,
  ...(on && !cfg.enabled && { films: false, shows: false }) });

export function breakTimes(duration, minutes, show, chapters = [], cues = []) {
  const step = minutes ? minutes * 60 : Math.round(duration / 2);
  const buffer = adEdge(show);
  const times = [];
  if (!Number.isFinite(duration) || !(step > 0)) return times;
  for (let t = step; t < duration - buffer; t += step) {
    const point = quietPoint(t, chapters, cues, show ? 35 : 100);
    if (point > buffer && point < duration - buffer) times.push(point);
  }
  return times;
}

// An explicit edit wins over a fresh analysis. Episode intervals follow a show across seasons.
export function scheduledBreaks(duration, show, cfg, plan, chapters, lines, channel) {
  const enabled = channel ? cfg.channels : plan?.enabled ?? (show ? cfg.shows : cfg.films);
  if (!cfg.enabled || !enabled) return [];
  if (!channel && !show && Array.isArray(plan?.times))
    return plan.times.filter(t => t > adEdge(show) && t < duration - adEdge(show)).sort((a,b) => a-b);
  const step = (!channel && plan?.every != null) ? plan.every : adInterval(cfg,show);
  return breakTimes(duration,step,show,chapters,lines);
}

export function nextBreak(times, previous, position) {
  if (position - previous <= 4) return times.find(t => t > previous && t <= position);
}
