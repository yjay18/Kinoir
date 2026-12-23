/* Review local media candidates before merging files into the library. */

import { state, saveLibrary, uid } from './state.js';
import { $, $$, esc, toast } from './dom.js';
import { lookupShow, tvmazeEpisodes, lookupMovie, withTimeout } from './metadata.js';
import { isPlayable } from './taxonomy.js';
import { coverSrc } from './covers.js';
import { closeModal, openAddModal } from './modals.js';
import { render } from './views.js';
import { findEpisode, findLibraryTitleMatch, releaseYear, mediaTitleKey } from './titlematch.js';
import { llmComplete } from './ai.js';
import { formatShowDates, plural } from './format.js';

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

/* ---- one dialog from start to finish; closing it stops the scan ---- */
export async function openScanFlow() {
  $('#modal-root').innerHTML = `<div class="modal-overlay" data-overlay>
    <form class="modal" id="scan-form">
      <div class="modal-head"><h2>Scan folders</h2></div>
      <div class="modal-body"></div>
      <div class="modal-foot"><button type="button" class="btn" data-action="close-modal">Stop</button></div>
    </form></div>`;
  const form = $('#scan-form'), body = $('.modal-body', form), close = $('.btn', form);
  form.onsubmit = e => { e.preventDefault(); applyReview(form); };
  form.onclick = e => {
    const edit = e.target.closest('[data-review-edit]');
    if (edit) editCandidate(edit);
  };
  const say = (text, note = '') => {
    body.innerHTML = `<p role="status">${text}</p><p class="quiet">${note}</p>`;
    close.textContent = 'Close';
  };
  body.innerHTML = '<p role="status">Looking through your folders</p><progress></progress>';

  let data;
  try {
    const res = await fetch('/api/scan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roots: state.settings.mediaRoots })
    });
    data = await res.json();
    if (!data.ok) throw new Error(data.error);
  } catch {
    if (form.isConnected) say('The folders could not be read.', 'Is Google Drive running, and is the disk connected?');
    return;
  }

  const newMovies = data.movies.filter(m => m.isNew);
  const newShows = data.shows
    .map(s => ({ ...s, episodes: s.episodes.filter(e => e.isNew) }))
    .filter(s => s.episodes.length);
  const total = newMovies.length + newShows.length;
  if (!form.isConnected) return;
  if (!total) return say('Everything is in your library already.',
    `Kinoir looked at ${plural(data.counts.files, 'video')} in ${plural(data.roots.length, 'folder')}.`);

  body.innerHTML = `<p role="status">Looking up ${plural(total, 'new title')}</p><progress max="${total}" value="0"></progress><p class="quiet"></p>`;
  const tick = title => {
    $('.quiet', body).textContent = title;
    $('progress', body).value = movies.length + shows.length;
  };
  const movies = [], shows = [];
  for (const cand of newMovies) {
    tick(cand.title);
    const existing = findLibraryTitleMatch(state.library, 'movie', cand.title, cand.year);
    movies.push({ cand, existing, info: existing ? null : await identify(cand.title,cand.year,'movie') });
    if (!form.isConnected) return;
  }
  for (const group of newShows) {
    tick(group.show);
    const existing = !group.inferred && ((group.existingId && state.library.find(i => i.type === 'show' && i.id === group.existingId)) ||
      findLibraryTitleMatch(state.library, 'show', group.show, group.year));
    shows.push({ group, existing, enriched: existing ? null : await enrichShow(group) });
    if (!form.isConnected) return;
  }

  scanState = { movies, shows, sourceless: state.library.filter(i => !isPlayable(i)) };
  body.innerHTML = reviewHtml();
  close.textContent = 'Cancel';
  close.insertAdjacentHTML('afterend', '<button type="submit" class="btn primary">Add to library</button>');
}

/* ---- what was found ---- */
const thumb = image => `<span class="cover">${image ? `<img src="${esc(image)}" alt="" data-remove-on-error>` : ''}</span>`;

function reviewHtml() {
  const { movies, shows, sourceless } = scanState;
  const rows = [
    ...movies.map(({ cand, existing, info }, i) => ({ kind: 'movie', i, title: existing?.title || info?.title || cand.title,
      image: (existing && coverSrc(existing)) || info?.image, sure: existing || info,
      about: existing ? 'In your library already, now with this file' : [`Film${cand.year || info?.year ? `, ${cand.year || info.year}` : ''}`, info ? '' : cand.rawName] })),
    ...shows.map(({ group, existing, enriched }, i) => {
      const { episodes, inferred } = group;
      return { kind: 'show', i, title: existing?.title || enriched?.info?.title || group.show,
        image: (existing && coverSrc(existing)) || enriched?.info?.image, sure: !inferred && (existing || enriched),
        about: [inferred ? `${plural(episodes.length, 'numbered file')}, taken as season 1`
          : `${plural(episodes.length, 'episode')}${existing ? ' for a show you have' : ''}`,
        existing || enriched || inferred ? '' : episodes[0].rawName,
        ...episodes.filter(file => file.episodeEnd).map(file => `Episodes ${file.episode} to ${file.episodeEnd} are one file, kept at ${file.episode}`)] };
    })
  ].map(row => ({ ...row, about: [row.about].flat().filter(Boolean).join('. ') }));

  const tickBox = ({ kind, i, title }) => `<input type="checkbox" checked data-kind="${kind}" data-i="${i}" aria-label="Add ${esc(title)}">`;
  const known = row => `<label class="line pick">${tickBox(row)}${thumb(row.image)}<b>${esc(row.title)}</b><small>${esc(row.about)}</small></label>`;
  const unsure = row => `<div class="line pick">${tickBox(row)}${thumb(row.image)}
    <input class="scan-title-edit" data-kind="${row.kind}" data-i="${row.i}" value="${esc(row.title)}" aria-label="Title">
    <small>${esc(row.about)}</small><button type="button" class="btn" data-review-edit>Details</button></div>`;
  const sure = rows.filter(row => row.sure), check = rows.filter(row => !row.sure);

  return `${check.length ? `<h3>Check these titles</h3><p class="quiet">Kinoir is not certain about them. Correct the name where it is wrong.</p>
      <div class="lines">${check.map(unsure).join('')}</div>` : ''}
    ${sure.length ? `<h3>Ready to add</h3><div class="lines">${sure.map(known).join('')}</div>` : ''}
    ${sourceless.length ? `<details><summary>${plural(sourceless.length, 'title')} without a file</summary>
      <p class="quiet">Tick the ones to take out of your library.</p>
      <div class="lines">${sourceless.map((item, i) => `<label class="line pick"><input type="checkbox" data-cleanup="${i}">
        ${thumb(coverSrc(item))}<b>${esc(item.title)}</b><small>${item.type === 'show' ? 'Show' : 'Film'}</small></label>`).join('')}</div></details>` : ''}`;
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
    if (info?.summary && !existing.subtitle) existing.subtitle = info.summary;
    if (info?.genres?.length && !existing.genre) existing.genre = info.genres.slice(0, 2).join(', ');
    return;
  }
  state.library.unshift({
    id: uid(), type: 'movie', title: finalTitle, dates: info?.year || m.cand.year || '', imdbId: info?.imdbId || '',
    genre: (info?.genres || []).slice(0, 2).join(', '),
    subtitle: info?.summary || '', cover: info?.image || '',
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
      genre: (info?.genres || []).slice(0, 2).join(', '),
      subtitle: info?.summary || '', cover: info?.image || '',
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
  const row = button.closest('.line');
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
      $('.cover', row).outerHTML = thumb(data.cover);
    },
    restore() {
      $('#modal-root').replaceChildren(overlay);
      button.focus({ preventScroll: true });
    }
  });
}

function applyReview(form) {
  const edits = {};
  $$('.scan-title-edit', form).forEach(inp => { edits[`${inp.dataset.kind}:${inp.dataset.i}`] = inp.value.trim(); });

  let added = 0;
  $$('[type="checkbox"][data-kind]', form).forEach(cb => {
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
  $$('[data-cleanup]', form).forEach(cb => {
    if (cb.checked) toDelete.add(scanState.sourceless[+cb.dataset.cleanup].id);
  });
  if (toDelete.size) {
    state.library = state.library.filter(i => {
      if (toDelete.has(i.id) && !isPlayable(i)) { deleted++; return false; }
      return true;
    });
  }

  saveLibrary();
  closeModal();
  render();
  toast(`${plural(added, 'title')} added${deleted ? `, ${deleted} taken out` : ''}`);
}
