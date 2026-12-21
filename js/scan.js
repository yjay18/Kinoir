/* Review local media candidates before merging files into the library. */

import { state, saveLibrary, uid } from './state.js';
import { $, $$, esc, toast } from './dom.js';
import { lookupShow, tvmazeEpisodes, lookupMovie, withTimeout } from './metadata.js';
import { isPlayable } from './taxonomy.js';
import { gradientFor, coverSrc } from './covers.js';
import { openAddModal } from './modals.js';
import { render } from './views.js';
import { findEpisode, findLibraryTitleMatch, releaseYear, mediaTitleKey } from './titlematch.js';
import { llmComplete } from './ai.js';
import { formatShowDates } from './format.js';

let scanState = null;

async function identify(name, year, type) {
  const lookup = type === 'show' ? lookupShow : lookupMovie;
  const search = title => withTimeout(lookup(title,year), 7500).catch(() => null);
  const info = await search(name);
  if (info) return info;
  // Expand compressed spellings only. A model suggestion must still agree
  // with the title and match a provider without a tie.
  const proposal = await llmComplete(
    `Restore the word breaks in this ${type} title. Return only the title. Keep all letters and numbers.\n${name}`
  ).catch(() => '');
  const title = proposal?.trim().slice(0,140);
  if (!title || title === name || mediaTitleKey(title).replaceAll(' ','') !== mediaTitleKey(name).replaceAll(' ','')) return null;
  return search(title);
}

async function enrichShow(cand) {
  const info = await identify(cand.show, cand.year, 'show');
  if (!info) return null;
  const seasons = await withTimeout(tvmazeEpisodes(info.id), 8000).catch(() => []);
  return { info, seasons };
}

/* ---- orchestration ---- */
export async function openScanFlow() {
  const roots = Array.isArray(state.settings.mediaRoots) ? state.settings.mediaRoots : [];
  scanModal(`<div class="scan-status"><div class="spinner"></div>Scanning media folders…</div>`);

  let data;
  try {
    const res = await fetch('/api/scan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roots })
    });
    data = await res.json();
    if (!data.ok) throw new Error(data.error || 'scan failed');
  } catch (e) {
    scanModal(`<div class="scan-status">⚠️ Couldn't scan: ${esc(String(e.message || e))}<br>
      <span class="hint">Local scanning needs the desktop app (Electron/server.py).</span></div>`,
      true);
    return;
  }

  const newMovies = data.movies.filter(m => m.isNew);
  const newShows = data.shows
    .map(s => ({ ...s, episodes: s.episodes.filter(e => e.isNew) }))
    .filter(s => s.episodes.length);

  if (!newMovies.length && !newShows.length) {
    scanModal(`<div class="scan-status">✓ No new video files found.<br>
      <span class="hint">Scanned ${data.counts.files} file(s) across ${data.roots.length} folder(s).
      Drop movies/shows in the app's <b>Media/</b> folder or add a folder below.</span></div>`, true);
    return;
  }

  const total = newMovies.length + newShows.length;
  let done = 0;
  const tick = label => scanModal(
    `<div class="scan-status"><div class="spinner"></div>Identifying ${done + 1}/${total}…<br>
     <span class="hint">${esc(label)}</span></div>`);

  const movies = [];
  for (const cand of newMovies) {
    tick(cand.title);
    const existing = findLibraryTitleMatch(state.library, 'movie', cand.title, cand.year);
    movies.push({ cand, existing, info: existing ? null : await identify(cand.title,cand.year,'movie') });
    done++;
  }
  const shows = [];
  for (const group of newShows) {
    tick(group.show);
    const existing = !group.inferred && ((group.existingId && state.library.find(i => i.type === 'show' && i.id === group.existingId)) ||
      findLibraryTitleMatch(state.library, 'show', group.show, group.year));
    shows.push({ group, existing, enriched: existing ? null : await enrichShow(group) });
    done++;
  }

  const sourceless = state.library.filter(i => !isPlayable(i));
  scanState = { movies, shows, sourceless };
  renderReview();
}

/* ---- review modal ---- */
function thumb(title, image, letter) {
  return image
    ? `<span class="scan-thumb" style="background-image:url('${esc(image)}')"></span>`
    : `<span class="scan-thumb" style="background:${gradientFor(title)}">${esc(letter)}</span>`;
}

function renderReview() {
  const { movies, shows, sourceless } = scanState;
  const matched = [];
  const review = [];

  movies.forEach((m, i) => {
    const row = { kind: 'movie', i, title: m.existing?.title || m.info?.title || m.cand.title,
      image: (m.existing && coverSrc(m.existing)) || m.info?.image || '',
      sub: [m.existing ? 'Existing film' : 'Film', m.cand.year || m.info?.year, m.cand.rawName].filter(Boolean).join(' · '),
      matched: !!(m.existing || m.info) };
    (row.matched ? matched : review).push(row);
  });
  shows.forEach((s, i) => {
    const n = s.group.episodes.length;
    const row = { kind: 'show', i, title: s.existing?.title || s.enriched?.info?.title || s.group.show,
      image: (s.existing && coverSrc(s.existing)) || s.enriched?.info?.image || '',
      sub: `${s.existing ? 'Existing series' : (s.enriched ? 'Series' : 'Series · ' + s.group.episodes[0].rawName)} · ${n} episode${n === 1 ? '' : 's'}`,
      matched: !s.group.inferred && !!(s.existing || s.enriched) };
    if (s.group.inferred) row.sub = `Confirm Season 1 · ${n} numbered files`;
    for (const file of s.group.episodes) {
      if (file.episodeEnd) row.sub += ` · E${file.episode}–E${file.episodeEnd} in one file, linked at E${file.episode}`;
    }
    (row.matched ? matched : review).push(row);
  });

  const rowHtml = r => `<label class="scan-row">
    <input type="checkbox" checked data-kind="${r.kind}" data-i="${r.i}">
    ${thumb(r.title, r.image, (r.title[0] || '?').toUpperCase())}
    <span class="scan-info">
      ${r.matched
        ? `<b>${esc(r.title)}</b>`
        : `<input class="scan-title-edit" data-kind="${r.kind}" data-i="${r.i}" value="${esc(r.title)}" placeholder="Type the correct title">`}
      <small>${esc(r.sub)}</small>
    </span>
    ${r.matched ? '' : '<button type="button" class="pill-btn small" data-review-edit>Edit details</button>'}
  </label>`;

  const cleanupHtml = sourceless.map((it, i) => `<label class="scan-row cleanup">
    <input type="checkbox" data-cleanup="${i}">
    ${thumb(it.title, '', (it.title[0] || '?').toUpperCase())}
    <span class="scan-info"><b>${esc(it.title)}</b><small>${it.type === 'show' ? 'Series' : 'Film'} · no Drive link or local file</small></span>
  </label>`).join('');

  scanModal(`
    ${matched.length ? `<div class="scan-section">
      <div class="scan-h">✓ Ready to add (${matched.length})</div>
      ${matched.map(rowHtml).join('')}</div>` : ''}
    ${review.length ? `<div class="scan-section">
      <div class="scan-h">Couldn't identify — confirm or fix the title (${review.length})</div>
      ${review.map(rowHtml).join('')}</div>` : ''}
    ${sourceless.length ? `<div class="scan-section">
      <div class="scan-h">Titles with no link or file (${sourceless.length}) — tick any to delete</div>
      ${cleanupHtml}</div>` : ''}
  `, false, true);
}

/* ---- apply ---- */
function placeEpisode(show, file) {
  const match = findEpisode(show.seasons, file);
  if (match) { match.localPath = file.path; return; }
  // no metadata episode matched — add a bare one under the right season
  show.seasons = show.seasons || [];
  let sb = show.seasons.find(se => new RegExp(`(^|\\D)0*${file.season}(\\D|$)`).test(se.name)
    || (se.episodes || []).some(e => +e.season === file.season));
  if (!sb) { sb = { name: file.season === 0 ? 'Specials' : `Season ${file.season}`, episodes: [] }; show.seasons.push(sb); }
  sb.episodes.push({ season: file.season, number: file.episode,
    title: file.epTitle || `Episode ${file.episode}`, airdate: '', subtitle: '', link: '', localPath: file.path });
  sb.episodes.sort((a, b) => (+a.number) - (+b.number));
}

function applyMovie(m, title) {
  const info = m.info;
  const finalTitle = title || info?.title || m.cand.title;
  const existing = (m.existing && state.library.find(i => i.id === m.existing.id)) ||
    findLibraryTitleMatch(state.library, 'movie', finalTitle, m.cand.year || info?.year);
  if (existing) {
    existing.localPath = m.cand.path;
    if (info?.image && !existing.cover) existing.cover = info.image;
    if (info?.summary && !existing.subtitle) existing.subtitle = info.summary.slice(0, 180);
    if (info?.genres?.length && !existing.genre) existing.genre = info.genres.slice(0, 2).join(' · ');
    return;
  }
  state.library.unshift({
    id: uid(), type: 'movie', title: finalTitle, dates: info?.year || m.cand.year || '', imdbId: info?.imdbId || '',
    genre: (info?.genres || []).slice(0, 2).join(' · '),
    subtitle: info?.summary ? info.summary.slice(0, 180) : '', cover: info?.image || '',
    wikiTitle: info?.wikiTitle || '', localPath: m.cand.path, added: Date.now()
  });
}

function applyShow(s, title) {
  // Editing a proposed name invalidates the old show's metadata.
  if (title && s.enriched && mediaTitleKey(title) !== mediaTitleKey(s.enriched.info.title)) s.enriched = null;
  const info = s.enriched?.info;
  const finalTitle = title || info?.title || s.group.show;
  let show = (s.existing && state.library.find(i => i.id === s.existing.id)) ||
    state.library.find(i => i.type === 'show' && info && String(i.tvmazeId) === String(info.id)) ||
    findLibraryTitleMatch(state.library, 'show', finalTitle, s.group.year || info?.year);
  if (!show) {
    show = {
      id: uid(), type: 'show', title: finalTitle,
      genre: (info?.genres || []).slice(0, 2).join(' · '),
      subtitle: info?.summary ? info.summary.slice(0, 180) : '', cover: info?.image || '',
      tvmazeId: info ? String(info.id) : '', dates: formatShowDates(info) || s.group.year || '', added: Date.now(),
      seasons: s.enriched ? s.enriched.seasons : []
    };
    state.library.unshift(show);
  } else if (!(show.seasons || []).length && s.enriched) {
    show.seasons = s.enriched.seasons;
  }
  for (const file of s.group.episodes) placeEpisode(show, file);
}

// Keep the detached form so checkboxes, cleanup selections and pending names survive a round trip.
function editCandidate(button) {
  const row = button.closest('.scan-row');
  const input = $('.scan-title-edit', row);
  const { kind, i } = input.dataset;
  const entry = kind === 'show' ? scanState.shows[i] : scanState.movies[i];
  const draft = { ...entry.draft, type: kind, title: input.value.trim() };
  if (!entry.draft) {
    draft.dates = entry.cand?.year || entry.group?.year || '';
    if (kind === 'movie') draft.localPath = entry.cand.path;
    else for (const file of entry.group.episodes) placeEpisode(draft, file);
  }
  const overlay = row.closest('[data-overlay]');
  openAddModal(null, {
    draft,
    save(data) {
      entry.draft = data;
      input.value = data.title;
      $('.scan-thumb', row).outerHTML = thumb(data.title, data.cover, data.title[0]);
    },
    restore() {
      $('#modal-root').replaceChildren(overlay);
      button.focus({ preventScroll: true });
    }
  });
}

function applyReview() {
  const edits = {};
  $$('.scan-title-edit').forEach(inp => { edits[`${inp.dataset.kind}:${inp.dataset.i}`] = inp.value.trim(); });

  let added = 0;
  $$('#scan-form input[type="checkbox"][data-kind]').forEach(cb => {
    if (!cb.checked) return;
    const i = +cb.dataset.i;
    const title = edits[`${cb.dataset.kind}:${i}`];
    const entry = cb.dataset.kind === 'movie' ? scanState.movies[i] : scanState.shows[i];
    if (entry.draft && !findLibraryTitleMatch(state.library, cb.dataset.kind, title || entry.draft.title, releaseYear(entry.draft))) {
      state.library.unshift({ ...entry.draft, title: title || entry.draft.title });
    } else if (cb.dataset.kind === 'movie') applyMovie(entry, title);
    else applyShow(scanState.shows[i], title);
    added++;
  });

  // deletions — only titles that are STILL sourceless after the additions above
  let deleted = 0;
  const toDelete = new Set();
  $$('#scan-form input[type="checkbox"][data-cleanup]').forEach(cb => {
    if (cb.checked) toDelete.add(scanState.sourceless[+cb.dataset.cleanup].id);
  });
  if (toDelete.size) {
    state.library = state.library.filter(i => {
      if (toDelete.has(i.id) && !isPlayable(i)) { deleted++; return false; }
      return true;
    });
  }

  saveLibrary();
  closeScanModal();
  render();
  toast(`Scan complete — added ${added}${deleted ? `, removed ${deleted}` : ''} ✓`);
}

/* ---- modal shell ---- */
function scanModal(inner, dismissable = false, review = false) {
  $('#modal-root').innerHTML = `
  <div class="modal-overlay" data-overlay>
    <form class="modal glass scan-modal" id="scan-form">
      <div class="modal-head"><h2>${review ? 'Scan results' : 'Scan media'}</h2></div>
      <div class="modal-body">${inner}</div>
      <div class="modal-foot">
        <button type="button" class="pill-btn" data-action="close-modal">${review || dismissable ? 'Cancel' : 'Close'}</button>
        ${review ? '<button type="submit" class="pill-btn accent">Apply</button>' : ''}
      </div>
    </form>
  </div>`;
  const form = $('#scan-form');
  form.addEventListener('submit', e => { e.preventDefault(); if (review) applyReview(); });
  form.addEventListener('click', e => {
    const edit = e.target.closest('[data-review-edit]');
    if (edit) { e.preventDefault(); editCandidate(edit); return; }
    if (e.target.closest('[data-action="close-modal"]')) closeScanModal();
  });
}

function closeScanModal() { $('#modal-root').innerHTML = ''; scanState = null; }
