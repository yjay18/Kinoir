/* Check library: duplicates, wrong matches and missing episodes. */

import { state, store, saveLibrary, isAirClient } from './state.js';
import { $, $$, choices, esc, toast } from './dom.js';
import { llmJson } from './ai.js';
import { lookupShow, tvmazeEpisodes, lookupMovie, withTimeout } from './metadata.js';
import { render } from './views.js';
import { isEpisodeAvailable } from './progress.js';
import { refreshLocalAvailability } from './local-media.js';
import { missingEpisodeSummary } from './health-format.js';
import { movieWarning, mediaTitleKey as norm } from './titlematch.js';
import { managedCover, titleYear } from './artwork.js';
import { coverSrc } from './covers.js';
import { formatShowDates, plural } from './format.js';
import { openAddModal } from './modals.js';

let currentDups = [];
let currentWrong = [];

/* ---------- 1. Duplicates ---------- */
function dupGroups(library) {
  const byKey = new Map();
  for (const item of library) {
    const key = item.type + '|' + norm(item.title);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(item);
  }
  const groups = [];
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    // Never let one undated entry join two different remakes.
    const distinctYears = new Set(list.map(titleYear).filter(Boolean));
    const used = new Set();
    list.forEach((item, i) => {
      if (used.has(i)) return;
      const cluster = [item];
      used.add(i);
      const y = titleYear(item);
      for (let j = i + 1; j < list.length; j++) {
        if (used.has(j)) continue;
        const y2 = titleYear(list[j]);
        const id = item.imdbId || item.tvmazeId;
        const other = list[j].imdbId || list[j].tvmazeId;
        if (id && other && String(id) !== String(other)) continue;
        if (y === y2 || distinctYears.size <= 1) { cluster.push(list[j]); used.add(j); }
      }
      if (cluster.length > 1) groups.push(cluster);
    });
  }
  return groups;
}

function dataScore(item) {
  let s = 0;
  for (const k of ['cover', 'subtitle', 'genre', 'dates', 'wikiTitle', 'tvmazeId', 'aiSummary', 'localPath', 'link'])
    if (item[k]) s += 1;
  if (item.rt) s += 1;
  if (item.ollamaTags?.length) s += 1;
  if (item.watched) s += 1;
  s += (item.seasons || []).reduce((n, se) => n + (se.episodes || []).length, 0);
  return s;
}

function seasonNum(season) {
  for (const ep of season?.episodes || [])
    if (ep.season !== undefined && ep.season !== '' && ep.season !== null) return +ep.season;
  const name = String(season?.name || '');
  if (/specials?/i.test(name)) return 0;
  const m = name.match(/\d+/);
  return m ? +m[0] : -1;
}

// carry episode files/links across from `other` onto `keep`, matched by season/number
function mergeSeasonFiles(keep, other) {
  keep.seasons = keep.seasons || [];
  for (const os of other.seasons || []) {
    const onum = seasonNum(os);
    let ks = keep.seasons.find(s => seasonNum(s) === onum);
    if (!ks) { ks = { name: os.name, episodes: [] }; keep.seasons.push(ks); }
    ks.episodes = ks.episodes || [];
    for (const oep of os.episodes || []) {
      let kep = ks.episodes.find(e => String(e.number) === String(oep.number));
      if (!kep) {
        kep = { season: oep.season, number: oep.number, title: oep.title || '',
          airdate: oep.airdate || '', subtitle: oep.subtitle || '', link: '', localPath: '' };
        ks.episodes.push(kep);
      }
      if (!kep.localPath) kep.localPath = oep.localPath;
      if (!kep.link) kep.link = oep.link;
      if (!kep.title) kep.title = oep.title;
      if (!kep.airdate) kep.airdate = oep.airdate;
      if (!kep.subtitle) kep.subtitle = oep.subtitle;
      if (!kep.tvmazeId) kep.tvmazeId = oep.tvmazeId;
    }
    ks.episodes.sort((a, b) => (+a.number) - (+b.number));
  }
}

function mergeInto(keep, other) {
  if (!keep.cover && other.cover) {
    keep.cover = other.cover;
    keep.customCover = other.customCover;
    keep.hdCover = other.hdCover;
  }
  if (!keep.imdbId && other.imdbId) keep.imdbId = other.imdbId;
  if (!keep.subtitle && other.subtitle) keep.subtitle = other.subtitle;
  if (!keep.genre && other.genre) keep.genre = other.genre;
  if (!keep.dates && other.dates) keep.dates = other.dates;
  if (!keep.wikiTitle && other.wikiTitle) keep.wikiTitle = other.wikiTitle;
  if (!keep.tvmazeId && other.tvmazeId) keep.tvmazeId = other.tvmazeId;
  if (!keep.aiSummary && other.aiSummary) keep.aiSummary = other.aiSummary;
  if (!keep.rt && other.rt) keep.rt = other.rt;
  if ((!keep.ollamaTags || !keep.ollamaTags.length) && other.ollamaTags?.length) keep.ollamaTags = other.ollamaTags;
  if (!keep.localPath && other.localPath) keep.localPath = other.localPath;
  if (!keep.link && other.link) keep.link = other.link;
  if (!keep.watched && other.watched) keep.watched = true;
  if ((keep.seasons || []).length && (other.seasons || []).length) mergeSeasonFiles(keep, other);
  else if ((other.seasons || []).length) keep.seasons = other.seasons;
}

function dropItems(ids) {
  state.library = state.library.filter(i => !ids.has(i.id));
  state.watchLog = state.watchLog.filter(w => !ids.has(w.itemId));
  store.set('watchLog', state.watchLog);
  saveLibrary();
}

function mergeDuplicates(gi) {
  const group = currentDups[gi];
  if (!group) return;
  const sorted = [...group].sort((a, b) => dataScore(b) - dataScore(a));
  const keep = sorted[0];
  for (const other of sorted.slice(1)) mergeInto(keep, other);
  dropItems(new Set(sorted.slice(1).map(i => i.id)));
  fillDuplicates();
  render();
  toast(`${keep.title} is one title now`);
}

/* A tab with how many it found, and its list or a line when there is nothing. */
function fill(tab, rows, none, count = rows.length) {
  const pane = $(`[data-check-pane="${tab}"]`);
  if (!pane) return;
  $(`[data-check="${tab}"]`).dataset.count = count || '';
  pane.innerHTML = rows.join('') || `<p class="quiet">${none}</p>`;
}

function fillDuplicates() {
  currentDups = dupGroups(state.library);
  fill('duplicates', currentDups.map((group, gi) => {
    const [{ title, type }] = group, years = [...new Set(group.map(titleYear).filter(Boolean))];
    return `<div class="line"><b>${esc(title)}</b><small>${type === 'show' ? 'Show' : 'Film'}${years.length ? `, ${esc(years.join(' and '))}` : ''}, in your library ${group.length === 2 ? 'twice' : `${group.length} times`}</small>
      <button type="button" class="btn" data-dup-merge="${gi}">Merge</button></div>`;
  }), 'Every title is there only once.');
}

/* ---------- 2. Likely wrong matches ---------- */
const FILENAME_NOISE = new Set(['1080p', '2160p', '720p', '480p', '4k', 'uhd', 'bluray', 'blu', 'ray',
  'brrip', 'bdrip', 'webrip', 'webdl', 'web', 'dl', 'x264', 'x265', 'h264', 'h265', 'hevc', 'avc',
  'aac', 'ac3', 'eac3', 'dts', 'dd', 'ddp', 'truehd', 'atmos', 'remux', 'hdr', 'dv', 'dolby',
  'vision', 'mp4', 'mkv', 'avi', 'mov', 'yify', 'yts', 'proper', 'repack', 'extended', 'uncut',
  'directors', 'cut', 'imax', 'multi', 'subs', 'dual', 'audio', 'eng', 'hin', 'hindi', 'telugu', 'tamil']);
const WRONG_OVERLAP = 0.4;

function fileName(path) {
  if (!path) return '';
  const base = String(path).split(/[\\/]/).pop() || '';
  return base.replace(/\.[A-Za-z0-9]{1,5}$/, '');
}

function itemFileName(item) {
  const paths = item.type === 'movie'
    ? [item.localPath]
    : (item.seasons || []).flatMap(s => (s.episodes || []).map(ep => ep.localPath));
  return fileName(paths.find(Boolean));
}

const tokenize = s => (String(s || '').match(/[a-z0-9]+/gi) || []).map(w => w.toLowerCase());

function fileTitleOverlap(item) {
  const name = itemFileName(item);
  if (!name) return 1;
  const titleTokens = tokenize(item.title);
  const nameTokens = tokenize(name)
    .filter(t => !FILENAME_NOISE.has(t) && !/^(19|20)\d{2}$/.test(t));
  if (!titleTokens.length || !nameTokens.length) return 0;
  const titleSet = new Set(titleTokens);
  const hit = nameTokens.filter(t => titleSet.has(t)).length;
  return hit / Math.max(titleTokens.length, nameTokens.length);
}

async function llmWrongMatches(candidates) {
  const list = candidates.map((c, i) =>
    `${i} | title="${c.item.title}" | type=${c.item.type} | file="${c.name}"`).join('\n');
  return llmJson(
    'You are auditing a personal media library. Each row pairs a stored title with the name of the ' +
    'local media file it is linked to. The file name should refer to the same movie or show as the ' +
    'title. Decide which rows are genuinely mis-titled: the file clearly refers to a DIFFERENT ' +
    'movie or show than the title. An abbreviated, compressed or differently-spelled version of the ' +
    'SAME title is NOT a mismatch — skip those.\n\n' +
    'Respond with ONLY a JSON array of objects: {"index": <number>, "correctTitle": "<official title>"}. ' +
    'Include only rows that are genuinely wrong. If none are wrong, respond with [].\n\nRows:\n' + list);
}

function renderWrongList(more = '') {
  fill('wrong', [...currentWrong.map((w, wi) => `<div class="line"><b>${esc(w.item.title)}</b>
    <small>${esc(w.warning || `The file is called “${w.fileName}”. That looks like ${w.correctTitle}.`)}</small>
    <button type="button" class="btn" data-wrong-fix="${wi}">${w.warning ? 'Look at it' : 'Correct it'}</button>
    <button type="button" class="btn" data-wrong-ignore="${wi}">It is right</button></div>`), more].filter(Boolean),
  'Every file name fits its title.', currentWrong.length);
}

async function fillWrong() {
  const pane = $('[data-check-pane="wrong"]');
  const ignored = new Set(store.get('cleanupIgnored', []));
  const items = state.library.filter(i => !ignored.has(i.id));
  currentWrong = items.map(item => ({item, warning:movieWarning(item)})).filter(w => w.warning);
  const candidates = items
    .filter(i => !movieWarning(i))
    .map(item => ({ item, name: itemFileName(item), overlap: fileTitleOverlap(item) }))
    .filter(c => c.name && c.overlap < WRONG_OVERLAP)
    .slice(0, 60);
  if (!candidates.length) return renderWrongList();
  renderWrongList('<p class="quiet">Comparing file names with titles</p>');
  const verdicts = await llmWrongMatches(candidates);
  if (!pane.isConnected) return;
  if (!verdicts) return renderWrongList(`<div class="line"><small>${plural(candidates.length, 'file name')} could not be compared, because no AI service answered.</small>
    <button type="button" class="btn" data-wrong-retry>Try again</button></div>`);
  for (const v of (Array.isArray(verdicts) ? verdicts : [])) {
    const cand = candidates[+v?.index];
    const correct = String(v?.correctTitle || '').trim();
    if (!cand || !correct || norm(correct) === norm(cand.item.title)) continue;
    currentWrong.push({ item: cand.item, correctTitle: correct, fileName: cand.name });
  }
  renderWrongList();
}

async function fixWrongMatch(item, correctTitle) {
  if (item.type === 'movie') {
    const info = await withTimeout(lookupMovie(correctTitle), 7500).catch(() => null);
    if (!info) return false;
    item.title = info.title || correctTitle;
    item.subtitle = info.summary || '';
    if (!item.customCover && managedCover(item.cover)) item.cover = info.image || '';
    item.wikiTitle = info.wikiTitle || '';
    item.imdbId = info.imdbId || '';
    item.dates = info.year || '';
    return true;
  }
  const info = await withTimeout(lookupShow(correctTitle), 6000).catch(() => null);
  if (!info) return false;
  const seasons = await withTimeout(tvmazeEpisodes(info.id), 8000).catch(() => []);
  // keep existing local files, mapped onto the new episodes by season/episode number
  const files = new Map();
  for (const se of item.seasons || [])
    for (const ep of se.episodes || [])
      if (ep.localPath || ep.link)
        files.set(`${ep.season}:${ep.number}`, { localPath: ep.localPath || '', link: ep.link || '' });
  item.title = info.title || correctTitle;
  item.tvmazeId = String(info.id);
  if (info.genres?.length) item.genre = info.genres.slice(0, 2).join(', ');
  if (info.summary) item.subtitle = info.summary;
  if (!item.customCover && managedCover(item.cover)) item.cover = info.image || '';
  item.dates = formatShowDates(info);
  if (seasons.length) {
    item.seasons = seasons;
    for (const se of item.seasons)
      for (const ep of se.episodes || []) {
        const f = files.get(`${ep.season}:${ep.number}`);
        if (f) { ep.localPath = f.localPath; ep.link = f.link; }
      }
  }
  return true;
}

async function fixWrong(wi) {
  const w = currentWrong[wi];
  if (!w) return;
  if (w.warning) { openAddModal(w.item.id); return; }
  const btn = $(`[data-wrong-fix="${wi}"]`);
  if (btn) { btn.disabled = true; btn.textContent = 'Looking it up'; }
  if (!await fixWrongMatch(w.item, w.correctTitle)) {
    if (btn) { btn.disabled = false; btn.textContent = 'Correct it'; }
    toast('No clear match. Open the title and choose Edit title and files.');
    return;
  }
  saveLibrary();
  currentWrong.splice(wi, 1);
  renderWrongList();
  render();
  toast(`That is ${w.correctTitle} now`);
}

function ignoreWrong(wi) {
  const w = currentWrong[wi];
  if (!w) return;
  const ignored = store.get('cleanupIgnored', []);
  if (!ignored.includes(w.item.id)) ignored.push(w.item.id);
  store.set('cleanupIgnored', ignored);
  currentWrong.splice(wi, 1);
  renderWrongList();
}

/* ---------- 3. Missing episodes ---------- */
async function fillMissing() {
  await refreshLocalAvailability({ force: true });
  const rows = state.library.filter(item => item.type === 'show')
    .map(item => ({ item, ...missingEpisodeSummary(item, isEpisodeAvailable) }))
    .filter(row => row.missing)
    .sort((a, b) => b.missing - a.missing || a.item.title.localeCompare(b.item.title));
  fill('missing', rows.map(({ item, total, missing, lines }) => {
    const cover = coverSrc(item);
    return `<details><summary class="line"><span class="cover">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" data-remove-on-error>` : ''}</span>
      <b>${esc(item.title)}</b><small>${total - missing} of ${plural(total, 'episode')}</small></summary>
      <ul>${lines.map(text => `<li>${esc(text)}</li>`).join('')}</ul></details>`;
  }), 'No episode is missing.');
}

/* ---------- dialog ---------- */
export function openCleanup() {
  if (isAirClient) return;
  const tabs = [['duplicates', 'Duplicates'], ['wrong', 'Wrong titles'], ['missing', 'Missing episodes']];
  $('#modal-root').innerHTML = `<div class="modal-overlay" data-overlay>
    <section class="modal" role="dialog" aria-modal="true" aria-labelledby="cleanup-title">
      <div class="modal-head"><h2 id="cleanup-title">Check library</h2>${choices('check', 'What to check', tabs, 'duplicates')}</div>
      <div class="modal-body">${tabs.map(([id], i) =>
        `<div class="lines" data-check-pane="${id}" aria-live="polite" ${i ? 'hidden' : ''}><p class="quiet">Looking through your library</p></div>`).join('')}</div>
      <div class="modal-foot"><button type="button" class="btn primary" data-action="close-modal">Done</button></div>
    </section>
  </div>`;
  const dialog = $('#modal-root .modal');
  dialog.onclick = e => {
    const { check, dupMerge, wrongFix, wrongIgnore, wrongRetry } = e.target.dataset;
    if (check) {
      $$('[data-check]', dialog).forEach(tab => tab.setAttribute('aria-pressed', tab === e.target));
      $$('[data-check-pane]', dialog).forEach(pane => { pane.hidden = pane.dataset.checkPane !== check; });
    }
    if (dupMerge) mergeDuplicates(+dupMerge);
    if (wrongFix) void fixWrong(+wrongFix);
    if (wrongIgnore) ignoreWrong(+wrongIgnore);
    if (wrongRetry !== undefined) void fillWrong();
  };
  $('[data-check]', dialog).focus();
  fillDuplicates();
  void fillMissing();
  void fillWrong();
}
