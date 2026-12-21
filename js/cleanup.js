/* Library cleanup: duplicates, wrong matches and missing episodes.
   Runs inside a modal opened from Settings → Library health. */

import { state, store, saveLibrary, isAirClient } from './state.js';
import { $, esc, toast } from './dom.js';
import { llmJson, yearOf } from './ai.js';
import { lookupShow, tvmazeEpisodes, lookupMovie, withTimeout } from './metadata.js';
import { render } from './views.js';
import { isEpisodeAvailable } from './progress.js';
import { refreshLocalAvailability } from './local-media.js';
import { missingEpisodeSummary } from './health-format.js';
import { movieWarning, mediaTitleKey as norm } from './titlematch.js';
import { managedCover } from './artwork.js';
import { coverSrc } from './covers.js';
import { formatShowDates } from './format.js';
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
    const distinctYears = new Set(list.map(yearOf).filter(Boolean));
    const used = new Set();
    list.forEach((item, i) => {
      if (used.has(i)) return;
      const cluster = [item];
      used.add(i);
      const y = yearOf(item);
      for (let j = i + 1; j < list.length; j++) {
        if (used.has(j)) continue;
        const y2 = yearOf(list[j]);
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
  toast(`Merged ${group.length - 1} into “${keep.title}” ✓`);
}

function removeDuplicates(gi) {
  const group = currentDups[gi];
  if (!group) return;
  const sorted = [...group].sort((a, b) => dataScore(b) - dataScore(a));
  dropItems(new Set(sorted.slice(1).map(i => i.id)));
  fillDuplicates();
  render();
  toast(`Removed ${sorted.length - 1} duplicate${sorted.length - 1 === 1 ? '' : 's'} ✓`);
}

function fillDuplicates() {
  const box = $('[data-cleanup-body="duplicates"]');
  if (!box) return;
  const groups = dupGroups(state.library);
  currentDups = groups;
  if (!groups.length) { box.innerHTML = '<div class="cleanup-empty">No duplicate titles found ✓</div>'; return; }
  box.innerHTML = groups.map((group, gi) => {
    const sorted = [...group].sort((a, b) => dataScore(b) - dataScore(a));
    const names = group.map(i => `<b>${esc(i.title)}</b>${yearOf(i) ? ` (${esc(yearOf(i))})` : ''}`).join(', ');
    return `<div class="cleanup-row">
      <div class="cleanup-copy">
        <div>${names}</div>
        <small>${group.length} entries · ${group[0].type === 'show' ? 'Series' : 'Film'}</small>
      </div>
      <div class="cleanup-actions">
        <button type="button" class="pill-btn small accent focusable" data-dup-merge="${gi}">Merge</button>
        <button type="button" class="pill-btn small focusable" data-dup-remove="${gi}">Remove</button>
      </div>
    </div>`;
  }).join('');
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

function wrongRowHtml(w, wi) {
  return `<div class="cleanup-row">
    <div class="cleanup-copy">
      <div><b>${esc(w.item.title)}</b>${w.correctTitle ? ` → <b>${esc(w.correctTitle)}</b>` : ''}</div>
      <small>${esc(w.warning || `File “${w.fileName}” doesn't match the title`)}</small>
    </div>
    <div class="cleanup-actions">
      <button type="button" class="pill-btn small accent focusable" data-wrong-fix="${wi}">${w.warning ? 'Review' : 'Fix'}</button>
      <button type="button" class="pill-btn small focusable" data-wrong-ignore="${wi}">Ignore</button>
    </div>
  </div>`;
}

function renderWrongList() {
  const box = $('[data-cleanup-body="wrong"]');
  if (!box) return;
  box.innerHTML = currentWrong.length
    ? currentWrong.map(wrongRowHtml).join('')
    : '<div class="cleanup-empty">No genuinely wrong matches found ✓</div>';
}

async function fillWrong() {
  const box = $('[data-cleanup-body="wrong"]');
  if (!box) return;
  const ignored = new Set(store.get('cleanupIgnored', []));
  const items = state.library.filter(i => !ignored.has(i.id));
  currentWrong = items.map(item => ({item, warning:movieWarning(item)})).filter(w => w.warning);
  if (currentWrong.length) renderWrongList();
  const candidates = items
    .filter(i => !movieWarning(i))
    .map(item => ({ item, name: itemFileName(item), overlap: fileTitleOverlap(item) }))
    .filter(c => c.name && c.overlap < WRONG_OVERLAP)
    .slice(0, 60);
  if (!candidates.length) {
    if (currentWrong.length) return;
    box.innerHTML = '<div class="cleanup-empty">No likely wrong matches found ✓</div>';
    return;
  }
  const verdicts = await llmWrongMatches(candidates);
  if (!box.isConnected) return;
  if (!verdicts) {
    box.innerHTML += `<div class="cleanup-empty">Couldn't reach the AI provider to review ${candidates.length} candidate${candidates.length === 1 ? '' : 's'}.</div>
      <button type="button" class="pill-btn small focusable" data-wrong-retry>Try again</button>`;
    return;
  }
  for (const v of (Array.isArray(verdicts) ? verdicts : [])) {
    const idx = +v?.index;
    const cand = candidates[idx];
    if (!cand || idx < 0 || idx >= candidates.length) continue;
    const correct = String(v?.correctTitle || '').trim();
    if (!correct || norm(correct) === norm(cand.item.title)) continue;
    currentWrong.push({ item: cand.item, correctTitle: correct, fileName: cand.name });
  }
  renderWrongList();
}

async function fixWrongMatch(item, correctTitle) {
  if (item.type === 'movie') {
    const info = await withTimeout(lookupMovie(correctTitle), 7500).catch(() => null);
    if (!info) return false;
    item.title = info.title || correctTitle;
    item.subtitle = info.summary?.slice(0, 180) || '';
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
  if (info.genres?.length) item.genre = info.genres.slice(0, 2).join(' · ');
  if (info.summary) item.subtitle = info.summary.slice(0, 180);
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
  if (btn) { btn.disabled = true; btn.textContent = 'Fixing…'; }
  if (!await fixWrongMatch(w.item, w.correctTitle)) {
    if (btn) { btn.disabled = false; btn.textContent = 'Fix'; }
    toast('No clear match. Edit the title and specify its release year or exact page.');
    return;
  }
  saveLibrary();
  currentWrong.splice(wi, 1);
  renderWrongList();
  render();
  toast(`Fixed “${w.correctTitle}” ✓`);
}

function ignoreWrong(wi) {
  const w = currentWrong[wi];
  if (!w) return;
  const ignored = store.get('cleanupIgnored', []);
  if (!ignored.includes(w.item.id)) ignored.push(w.item.id);
  store.set('cleanupIgnored', ignored);
  currentWrong.splice(wi, 1);
  renderWrongList();
  toast('Ignored — won\'t suggest this again');
}

/* ---------- 3. Missing episodes ---------- */
async function fillMissing() {
  const box = $('[data-cleanup-body="missing"]');
  if (!box) return;
  await refreshLocalAvailability({ force: true });
  if (!box.isConnected) return;
  const rows = state.library.filter(item => item.type === 'show')
    .map(item => ({ item, summary: missingEpisodeSummary(item, isEpisodeAvailable) }))
    .filter(row => row.summary.missing)
    .sort((a, b) => b.summary.missing - a.summary.missing ||
      String(a.item.title || '').localeCompare(String(b.item.title || '')));
  if (!rows.length) { box.innerHTML = '<div class="cleanup-empty">No missing episodes found ✓</div>'; return; }
  box.innerHTML = rows.map(({ item, summary }, i) => {
    const cover = coverSrc(item);
    return `<div class="cleanup-missing-show">
      <button type="button" class="cleanup-missing-toggle focusable" data-missing-toggle
        aria-expanded="false" aria-controls="cleanup-seasons-${i}">
        <span class="cleanup-thumb" aria-hidden="true">${cover
          ? `<img src="${esc(cover)}" alt="" loading="lazy" data-remove-on-error>` : ''}</span>
        <b class="cleanup-missing-title">${esc(item.title)}</b>
        <span class="cleanup-missing-count">${summary.available} of ${summary.total} episodes available</span>
        <span class="cleanup-missing-range" title="${esc(summary.label)}">${esc(summary.label)}</span>
        <span class="cleanup-chevron" aria-hidden="true">›</span>
      </button>
      <ul class="cleanup-season-lines" id="cleanup-seasons-${i}" hidden>
        ${summary.seasons.map(season => `<li>${esc(season.label)}</li>`).join('')}
      </ul>
    </div>`;
  }).join('');
}

/* ---------- modal ---------- */
function selectCleanupTab(button) {
  const modal = button.closest('.cleanup-modal');
  modal.querySelectorAll('[data-cleanup-tab]').forEach(tab => {
    const selected = tab === button;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    modal.querySelector(`#${tab.getAttribute('aria-controls')}`).hidden = !selected;
  });
  if (button.dataset.cleanupTab === 'missing') void fillMissing();
}

function onCleanupClick(e) {
  const tab = e.target.closest('[data-cleanup-tab]');
  if (tab) { selectCleanupTab(tab); return; }
  const toggle = e.target.closest('[data-missing-toggle]');
  if (toggle) {
    const expanded = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(expanded));
    document.getElementById(toggle.getAttribute('aria-controls')).hidden = !expanded;
    return;
  }
  const merge = e.target.closest('[data-dup-merge]');
  if (merge) { mergeDuplicates(+merge.dataset.dupMerge); return; }
  const remove = e.target.closest('[data-dup-remove]');
  if (remove) { removeDuplicates(+remove.dataset.dupRemove); return; }
  const fix = e.target.closest('[data-wrong-fix]');
  if (fix) { fixWrong(+fix.dataset.wrongFix); return; }
  const ignore = e.target.closest('[data-wrong-ignore]');
  if (ignore) { ignoreWrong(+ignore.dataset.wrongIgnore); return; }
  if (e.target.closest('[data-wrong-retry]')) { fillWrong(); return; }
}

export function openCleanup() {
  if (isAirClient) return;
  currentDups = [];
  currentWrong = [];
  $('#modal-root').innerHTML = `
  <div class="modal-overlay" data-overlay>
    <div class="modal glass cleanup-modal" role="dialog" aria-modal="true" aria-labelledby="cleanup-title">
      <div class="modal-head"><h2 id="cleanup-title">Library health</h2></div>
      <div class="modal-body">
        <div class="cleanup-tabs" role="tablist" aria-label="Library health">
          <button type="button" class="pill-btn small focusable" role="tab" id="cleanup-tab-matches"
            data-cleanup-tab="matches" aria-selected="true" aria-controls="cleanup-matches">Duplicates &amp; matches</button>
          <button type="button" class="pill-btn small focusable" role="tab" id="cleanup-tab-missing"
            data-cleanup-tab="missing" aria-selected="false" aria-controls="cleanup-missing" tabindex="-1">Missing episodes</button>
        </div>
        <div id="cleanup-matches" role="tabpanel" aria-labelledby="cleanup-tab-matches">
        <div class="cleanup-section">
          <div class="cleanup-h"><span class="cleanup-spinner"></span> Duplicates</div>
          <div data-cleanup-body="duplicates"></div>
        </div>
        <div class="cleanup-section">
          <div class="cleanup-h"><span class="cleanup-spinner"></span> Likely wrong matches</div>
          <div data-cleanup-body="wrong"></div>
        </div>
        </div>
        <div id="cleanup-missing" role="tabpanel" aria-labelledby="cleanup-tab-missing" hidden>
          <div data-cleanup-body="missing" aria-live="polite"><div class="cleanup-empty">Checking availability…</div></div>
          <p class="cleanup-missing-note">Add files to a scan folder or paste Drive links, then press Scan.</p>
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="pill-btn" data-action="close-modal">Done</button>
      </div>
    </div>
  </div>`;
  $('.cleanup-modal .modal-body').addEventListener('click', onCleanupClick);
  $('.cleanup-tabs').addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const tabs = [...e.currentTarget.querySelectorAll('[role="tab"]')];
    const index = tabs.indexOf(e.target);
    if (index < 0) return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1
      : (index + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    selectCleanupTab(tabs[next]);
    tabs[next].focus();
  });
  fillDuplicates();
  fillMissing();
  fillWrong();
}
