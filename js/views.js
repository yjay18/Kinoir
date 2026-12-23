/* ================= Views & playback navigation ================= */
import { showBreaks, markEpisodes, adPlan } from './break-editor.js';
import { guideHtml, bindGuide, clearGuide, tune, channelCommand, searchMoments } from './guide.js';
import { intermission, clearIntermission } from './intermission.js';
import { state, store, saveLibrary, isAirClient } from './state.js';
import { $, $$, esc, toast, icon, choices, counterpart, fadeTo } from './dom.js';
import { artworkFor, blurb, episodeImage, synopsis, titleYear, wideImage } from './artwork.js';
import { coverSrc } from './covers.js';
import { episodeCode, formatDate, formatShowDates, fillEpisodeGaps, plural, reviewLink, titleSize, viewingMinutes, writtenDates } from './format.js';
import { itemText, itemCategories } from './taxonomy.js';
import { isMountedDrive, driveFileId, embedUrl, hasDriveSource } from './drive.js';
import { DEFAULT_FILTER, SORTS, availableSorts, filterItems, sortItems } from './homefilter.js';
import { genreShelf } from './genres.js';
import { focusFirst } from './nav.js';
import { openAddModal, openPreview, importLibraryFile } from './modals.js';
import { initLocalPlayer, destroyLocalPlayer } from './player.js';
import { waitScreen } from './opening.js';
import { openSubtitleCenter, choosePreviewSource } from './subtitles.js';
import { hydratePreviews } from './previews.js';
import { stripTags, tvmazeEpisodes } from './metadata.js';
import { enrichDetail, refreshScores, isScoring } from './ai.js';
import { pickerHtml, bindPicker } from './picker.js';
import { showRecap, showWhy } from './insights.js';
import { smartRowsHtml, groupClicks, createGroup } from './smartrows.js';
import { openSettings, settingsHtml, bindSettings } from './settings.js';
import { downloadHtml, showDownload, startDownload, cancelDownload } from './download.js';
import {
  playbackPosition, isEpisodeAvailable, seasonAvailability, isEpisodeWatched, setEpisodeWatched,
  markWatchedThrough, setSeasonWatched, formatRuntime, finishWatching,
  saveWatchPosition
} from './progress.js';
import { recapSources, resumeSeconds, watchFraction, nextEpisode, PLAYBACK_STALL_MS } from './watchpos.js';
import { hasLocalDownload, hasMissingLocalFile, hasMissingLocalMedia, refreshLocalAvailability } from './local-media.js';

function localPathFor(item, s = 0, e = 0) {
  if (!item) return '';
  if (item.type === 'movie' && hasMissingLocalMedia(item.id) && !hasLocalDownload(item.id)) return '';
  if (item.type === 'show' && hasMissingLocalFile(`${item.id}/${s}/${e}`)) return '';
  return item.type === 'movie'
    ? (item.localPath || (item.localAvailable ? '__kinoir_air__' : ''))
    : (item.seasons?.[s]?.episodes?.[e]?.localPath ||
      (item.seasons?.[s]?.episodes?.[e]?.localAvailable ? '__kinoir_air__' : ''));
}

const watchEntry = item => state.watchLog.find(w => w.itemId === item.id);
const calm = () => state.settings.reduceEffects || matchMedia('(prefers-reduced-motion: reduce)').matches;

const scrollers = () => $$('.row, .ep-list, .seasons, .programme-titles, .programme-genres', $('#view'));
const places = new Map();        // how far each screen was scrolled, for Back
const trail = [];                // the screens you came through, for Back
let returning = false;

export function render() {
  const main = $('#view');
  const { type, genre } = homeFilter;
  const viewKey = JSON.stringify(state.view.name === 'home' ? ['home', type, genre, Boolean(state.searchQuery)]
    : [state.view.name, state.view.id]);
  const viewChanged = main.dataset.viewKey !== viewKey;
  if (!viewChanged && state.view.name === 'settings' && state.view.id !== 'library') return;   // keep what is being typed
  const place = viewChanged && returning ? places.get(viewKey) : null;
  returning = false;
  const playerChange = state.view.name === 'player' || main.dataset.viewName === 'player';
  const useViewTransition = viewChanged && main.hasChildNodes() && !calm() && !playerChange &&
    Boolean(document.startViewTransition);
  const revision = main._renderRevision = (main._renderRevision || 0) + 1;
  main._viewTransition?.skipTransition();
  const update = () => {
    if (revision !== main._renderRevision) return;
    // The header search field survives a view render.  Keep its native focus
    // while filtering so the debounced keyword/semantic updates do not move the
    // caret to the first card (most noticeable when pressing Backspace).
    const activeElement = document.activeElement;
    const preserveTextFocus = activeElement?.isConnected && !main.contains(activeElement) &&
      activeElement.matches?.('input, textarea, select, [contenteditable="true"]');
    const hadFocus = main.contains(activeElement);
    const here = { top: window.scrollY, rows: scrollers().map(row => [row.scrollLeft, row.scrollTop]) };
    if (main.dataset.viewKey) places.set(main.dataset.viewKey, here);
    const left = JSON.parse(main.dataset.viewKey || '[]')[1];
    const activeTab = !viewChanged && $('.tabs [aria-pressed="true"]', main)?.dataset.tab;
    if (['home', 'channels'].includes(state.view.name)) trail.length = 0;
    if (upNext && !upNext.pip && upNext.view !== state.view) clearUpNext();
    if (!(state.view.name === 'player' && state.view.embedded) && !embedded?.pip) stopEmbedded(true);
    destroyLocalPlayer();
    clearGuide();
    if (main.querySelector?.('[data-pane=breaks][data-ready]')) void window.kinoir.planFilm(null);
    if (main.querySelector?.('.moments')) void window.kinoir.moments('');
    if (state.view.name === 'channels') main.innerHTML = guideHtml(localPathFor,art);
    if (state.view.name === 'home')   main.innerHTML = homeHtml();
    if (state.view.name === 'detail') main.innerHTML = detailHtml(state.view.id);
    if (state.view.name === 'picker') main.innerHTML = pickerHtml();
    if (state.view.name === 'settings') main.innerHTML = settingsHtml(state.view.id);
    if (state.view.name === 'player') {
      main.innerHTML = upNext && !upNext.pip ? '<div class="player"></div>' : playerHtml(state.view);
      const { id, s = 0, e = 0 } = state.view;
      if (!upNext && !state.view.embedded && localPathFor(state.library.find(i => i.id === id), s, e)) {
        initLocalPlayer(id, s, e);
        $('#local-video')?.addEventListener('ended', () => showUpNext(id, s, e));
      }
    }
    if (upNext) drawUpNext();
    if (embedded && (embedded.problem || !embedded.ready)) drawWait();
    bindView();
    if (state.view.name === 'channels') bindGuide(art,playLocalNative,render);
    if (state.view.name === 'home' && state.searchQuery && window.kinoir?.moments)
      searchMoments($('.search', main), state.searchQuery, art, playLocalNative);
    const viewItem = state.view.name === 'detail' ? state.library.find(i => i.id === state.view.id) : null;
    if (state.view.name === 'picker') bindPicker(main);
    if (state.view.name === 'settings') bindSettings(main, state.view.id);
    if (viewItem) {
      if (activeTab && activeTab !== 'similar') selectDetailTab(activeTab, viewItem);
      showDownload(viewItem);
    }
    if (!preserveTextFocus) {
      const candidates = $$('.focusable', main);
      const same = place ? candidates.find(element => element.dataset.open === left)
        : hadFocus && counterpart(activeElement, candidates);
      if (same) same.focus({ preventScroll: true });
      else focusFirst();
    }
    void refreshLocalAvailability().then(() => {
      if (viewItem && state.view.name === 'detail' && state.view.id === viewItem.id)
        syncEpisodes(viewItem);
    });
    if (state.view.name === 'detail') {
      const id = state.view.id;
      const item = state.library.find(i => i.id === id);
      enrichDetail(item).then(changed => {
        if (changed && state.view.name === 'detail' && state.view.id === id) syncDetailMeta(item);
      });
    }
    const section = state.view.name === 'home' ? homeFilter.type : viewItem?.type || state.view.name;
    $$('[data-collection]').forEach(btn => btn.setAttribute('aria-current',
      !state.searchQuery && btn.dataset.collection === section ? 'page' : 'false'));
    $('#btn-back').hidden = state.view.name === 'home' && !homeFilter.genre && !state.searchQuery;
    hydratePreviews(main);
    if (!playerChange) {
      const { top, rows } = place || (viewChanged ? { top: 0, rows: [] } : here);
      scrollers().forEach((row, i) => { [row.scrollLeft, row.scrollTop] = rows[i] || [0, 0]; });
      window.scrollTo({ top, behavior: 'instant' });
      if (viewChanged && !place) revealEpisode();
    }
    if (viewItem?.type === 'show') void loadEpisodeInfo(viewItem);
    main.classList.toggle('view-native', useViewTransition);
    main.dataset.viewKey = viewKey;
    main.dataset.viewName = state.view.name;
    warm();
  };
  // Player updates stay synchronous to preserve autoplay and viewport-fixed controls.
  main.classList.toggle('view-native', useViewTransition);
  if (useViewTransition) {
    const transition = main._viewTransition = document.startViewTransition(update);
    transition.ready.catch(() => {});   // Chromium may skip a snapshot while the window is hidden.
    transition.finished.finally(() => {
      if (main._viewTransition === transition) {
        main._viewTransition = null;
        main.classList.remove('view-native');
      }
    }).catch(() => {});
  } else update();
}

/* ---------- Home ---------- */
const matches = item => itemText(item).toLowerCase().includes(state.searchQuery.toLowerCase());

function art(item, log, large = false) {
  const entry = artworkFor(item);
  const frame = episodeImage(item.seasons?.[log?.s ?? 0]?.episodes?.[log?.e ?? 0], entry, large);
  const backdrop = wideImage(item, entry, large);
  const wide = large || !log ? backdrop || frame : frame || backdrop;
  const src = wide || coverSrc(item, large);
  return `<span class="art${wide ? '' : ' poster-art'}">
    ${src ? `<img src="${esc(src)}" alt="" ${large ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" data-remove-on-error>` : ''}
    ${!wide ? `<span data-still="${esc(item.id)}"></span>` : ''}
  </span>`;
}

/* A poster with two lines of text below it, nothing on top of the picture. */
export function cardHtml(item) {
  const src = coverSrc(item);
  const line = [titleYear(item), item.type === 'show' ? plural(item.seasons?.length || 0, 'season') : formatRuntime(item.runtime),
    item.watched && 'watched'].filter(Boolean).join(', ');
  return `<button class="card focusable" data-open="${esc(item.id)}">
    <span class="cover">${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" data-remove-on-error>` : ''}</span>
    <b>${esc(item.title)}</b>
    <small>${esc(line)}<em data-missing-local="${esc(item.id)}" data-has-drive="${hasDriveSource(item)}" hidden>, file missing</em></small>
  </button>`;
}

const shelf = (cls, cells) => `<div class="row-wrap">
    <div class="row ${cls}" data-navrow>${cells.join('')}</div>
    <button class="row-arrow left" data-scroll="-1" tabindex="-1" aria-label="Scroll left">${icon('caret-left')}</button>
    <button class="row-arrow right" data-scroll="1" tabindex="-1" aria-label="Scroll right">${icon('caret-right')}</button>
  </div>`;

export function rowHtml(title, items, controls = '') {
  return items.length ? `<section class="row-section"><header data-navrow><h2 class="row-title">${esc(title)}</h2>${controls}</header>
    ${shelf('posters', items.slice(0, 60).map(cardHtml))}</section>` : '';
}

/* In a strip, width carries meaning: --n is the minutes left or the number of titles. */
function continueStrip(items, heroId) {
  const cells = state.watchLog.flatMap(log => {
    const item = items.find(i => i.id === log.itemId);
    if (!item || item.id === heroId) return [];
    const media = item.type === 'show' ? item.seasons?.[log.s]?.episodes?.[log.e] : item;
    const minutes = viewingMinutes(media, log);
    const left = minutes ? formatRuntime(minutes) + ' left' : 'Resume';
    return `<button class="cell focusable" data-open="${esc(item.id)}" style="--n:${minutes || 40}"
      aria-label="${esc([item.title, item.type === 'show' && episodeName(item, log.s, log.e), left].filter(Boolean).join(', '))}">
      ${art(item, log)}<b>${esc(item.title)}</b><small>${left}</small></button>`;
  });
  return cells.length ? `<section class="row-section"><h2 class="row-title">Continue watching</h2>${shelf('strip', cells)}</section>` : '';
}

function genreStrip(items, heroId) {
  // Newest first, but a genre never gets a cropped poster when it has a wide picture to show.
  const pictured = sortItems(items, 'added').sort((a, b) =>
    !wideImage(a, artworkFor(a)) - !wideImage(b, artworkFor(b)));
  const cells = genreShelf(pictured, itemCategories, [heroId, ...state.watchLog.map(w => w.itemId)])
    .map(({ name, count: n, face }) => `<button class="cell focusable" data-genre="${esc(name)}" style="--n:${n}"
      aria-label="${esc(name)}, ${plural(n, 'title')}">${art(face)}<span>${esc(name)}</span></button>`);
  return cells.length > 1 ? `<section class="row-section genres">${shelf('strip', cells)}</section>` : '';
}

const previewButton = item =>
  `<button type="button" class="focusable" data-preview="${esc(item.id)}" hidden>Preview</button>`;

function seasonName(item, s) {
  const { name = '', episodes } = item.seasons[s];
  const number = episodes?.[0]?.season ?? name.match(/\d+/)?.[0] ?? s + 1;
  return +number === 0 || /specials/i.test(name) ? 'Specials' : `Season ${number}`;
}

const episodeNumber = (item, s, e) => item.seasons[s].episodes[e].number || e + 1;
const episodeName = (item, s, e) => `${seasonName(item, s)}, episode ${episodeNumber(item, s, e)}`;

/* The round play button. Its first line says what it does, its second what you are getting into. */
function actionHtml(item) {
  const log = watchEntry(item), show = item.type === 'show';
  const position = playbackPosition(item, log);
  if (!position) return '<span class="unavailable">No playable file</span>';
  const { s, e } = position;
  const media = show ? item.seasons[s].episodes[e] : item;
  const started = resumeSeconds(log, s, e) > 0;
  const minutes = viewingMinutes(media, started ? log : null);
  const verb = !localPathFor(item, s, e) && driveFileId(media.link) && window.kinoir?.isElectron ? 'Open in Google Drive'
    : (started ? 'Resume' : 'Play') + (show ? ` episode ${episodeNumber(item, s, e)}` : '');
  const line = [show ? seasonName(item, s) : !started && (item.director || artworkFor(item)?.director),
    !show && !started && titleYear(item), minutes && formatRuntime(minutes) + (started ? ' left' : '')];
  return `<button class="start-title focusable" data-play-featured="${esc(item.id)}"
      ${!show && item.localPath && !driveFileId(item.link) ? `data-local-play="${esc(item.id)}"` : ''}>
    <span class="play-disc">${icon('play')}</span>
    <span><b>${verb}</b><small>${esc(line.filter(Boolean).join(', '))}</small></span></button>`;
}

const titleBlock = item =>
  `<h1 class="${titleSize(item.title)}">${esc(item.title)}</h1><p class="blurb">${esc(blurb(item))}</p>`;

function heroHtml(item) {
  return `<section class="hero hero-featured">${art(item, watchEntry(item), true)}
    <div class="hero-info">${titleBlock(item)}
      <div class="hero-actions" data-navrow>${actionHtml(item)}${previewButton(item)}
        <button class="focusable" data-open="${esc(item.id)}">Details</button></div>
    </div></section>`;
}

/* ---------- Movies, Shows and one genre: pick by name ---------- */
const homeFilter = { ...DEFAULT_FILTER };
const savedSort = store.get('homeFilter', {}).sort;
if (SORTS[savedSort]) homeFilter.sort = savedSort;
let chosenId = '', artTimer;

export function selectCollection(type) {
  Object.assign(homeFilter, DEFAULT_FILTER, { type, sort: homeFilter.sort });
  chosenId = '';
}

function programmeHtml(scope, items) {
  const genres = ['', ...genreShelf(scope, itemCategories).map(genre => genre.name)];
  const sorted = sortItems(items, 'added');
  const chosen = items.find(item => item.id === chosenId) || sorted[0];
  return `<section class="hero programme">
    <div class="programme-art">${art(chosen, null, true)}</div>
    <div class="programme-genres" data-navrow role="group" aria-label="Genres">${genres.map(name =>
      `<button class="focusable" data-genre="${esc(name)}" aria-pressed="${name === homeFilter.genre}">${esc(name || 'All')}</button>`).join('')}</div>
    <div class="programme-titles">${sorted.map(item => `<div data-navrow class="${item === chosen ? 'chosen' : ''}">
      <button class="focusable" data-open="${esc(item.id)}">${esc(item.title)}</button>${item === chosen ? actionHtml(item) : ''}</div>`).join('')}</div>
  </section>`;
}

/* Pointing at a title brings up its picture and moves the play button next to it. */
function chooseTitle(row) {
  const old = $('.programme-titles .chosen');
  const item = row && row !== old && state.library.find(i => i.id === row.firstElementChild.dataset.open);
  if (!item) return;
  chosenId = item.id;
  old?.classList.remove('chosen');
  old?.lastElementChild.remove();
  row.classList.add('chosen');
  row.insertAdjacentHTML('beforeend', actionHtml(item));
  clearTimeout(artTimer);
  artTimer = setTimeout(() => {
    const holder = $('.programme-art');
    if (!holder) return;
    fadeTo(holder, art(item, null, true));
    hydratePreviews(holder);
  }, 80);      // sweeping down the list does not load every picture on the way
}

function libraryHtml(items) {
  const { type, genre, seen, sort } = homeFilter;
  const kind = { all: '', movie: 'movies', show: 'shows' }[type];
  const shown = sortItems(filterItems(items, homeFilter), sort);
  return `<section class="library">
    <header data-navrow><h2 class="row-title">${esc(genre ? `${genre} ${kind}` : kind ? `All ${kind}` : 'Library')}</h2>
      ${choices('seen', 'Show', [['all', 'All'], ['unwatched', 'Unwatched'], ['watched', 'Watched']], seen)}
      ${choices('sort', 'Order', availableSorts(state.library).map(key => [key, SORTS[key][0]]), sort)}</header>
    ${shown.length ? `<div class="row card-grid" data-navrow>${shown.map(cardHtml).join('')}</div>`
      : `<p class="quiet">${seen === 'watched' ? 'Nothing here has been marked as watched yet.' : 'Everything here has been watched.'}</p>`}
  </section>`;
}

function homeHtml() {
  if (!state.library.length) return `<div class="empty">
      <h2>Your library is empty</h2>
      <p>${isAirClient ? 'Add films and shows in Kinoir on your Mac and they appear here.'
        : 'Point Kinoir at the folders your films and shows are in, or add one title by hand.'}</p>
      ${isAirClient ? '' : `<div class="hero-actions" data-navrow>
        <button class="btn primary focusable" data-action="folders">Choose folders</button>
        <button class="btn focusable" data-action="add">Add a title</button>
        <button class="btn focusable" data-action="import">Import a library file</button></div>`}
    </div>`;

  if (state.searchQuery) {
    const exact = state.library.filter(matches), ids = new Set(exact.map(i => i.id));
    const found = [...exact, ...(state.semanticResults || []).filter(i => !ids.has(i.id))];
    return `<section class="search"><header data-navrow><h1>${esc(state.searchQuery)}</h1></header>
      <p class="quiet">${found.length ? plural(found.length, 'title') : 'No title matches. Try fewer words, or search moments instead.'}</p>
      <div class="row card-grid" data-navrow>${found.map(cardHtml).join('')}</div></section>`;
  }

  const { type, genre } = homeFilter;
  const scope = state.library.filter(item => type === 'all' || item.type === type);
  const items = genre ? scope.filter(item => itemCategories(item).includes(genre)) : scope;
  if (type === 'all' && !genre) {
    const hero = state.library.find(i => i.id === state.watchLog[0]?.itemId) || sortItems(items, 'added')[0];
    return heroHtml(hero) + continueStrip(items, hero.id) + genreStrip(items, hero.id) + smartRowsHtml(items, type) + libraryHtml(items);
  }
  if (!items.length) return `<div class="empty"><h2>No ${type === 'show' ? 'shows' : 'movies'} yet</h2>
    <p>Scan a folder or add a title and it appears here.</p></div>`;
  return programmeHtml(scope, items) + continueStrip(items) + (genre ? '' : smartRowsHtml(items, type)) + libraryHtml(items);
}

/* ---------- Title page ---------- */
/* Rotten Tomatoes, set like the lines beside the play button. */
function scoresHtml(item) {
  const scores = [['audience', 'Audience'], ['critics', 'Critics']].filter(([key]) =>
    item.rt?.url && Number.isInteger(item.rt[key]) && item.rt[key] >= 0 && item.rt[key] <= 100);
  return `<button class="scores focusable" data-tab="reviews" title="Rotten Tomatoes" ${scores.length ? '' : 'hidden'}>${scores.map(([key, label]) =>
    `<span><b>${item.rt[key]}%</b><small>${label}</small></span>`).join('')}</button>`;
}

function reviewsHtml(item) {
  const show = item.type === 'show';
  const season = show ? item.seasons?.[state.view.season]?.episodes?.[0]?.season : null;
  const link = reviewLink(item, season);
  const read = link.includes('/search?') ? 'Find it on Rotten Tomatoes'
    : show ? `Read what the audience said about season ${season}` : 'Read what the audience said';
  return `<p>${item.rt?.checked ? `Scores looked up on ${writtenDates(new Date(item.rt.checked).toLocaleDateString('en-GB'))}${item.rt.url ? '' : ', none found yet'}.`
    : 'No scores yet.'}</p>
    <div class="links" data-navrow>
      <a class="focusable" href="${esc(link)}" target="_blank" rel="noopener">${read}</a>
      ${window.kinoir?.openEpochReviews ? `<button class="focusable" data-epoch="${esc(link)}">Open in Epoch</button>` : ''}
      ${isAirClient ? '' : `<button class="focusable" data-refresh-scores="${esc(item.id)}">${isScoring(item.id) ? 'Looking up…' : 'Look up again'}</button>`}
    </div>`;
}

function syncDetailMeta(item) {
  if (!item || !$('#view .hero-detail')) return;
  $('#view .blurb').textContent = blurb(item);
  $('#view .scores').outerHTML = scoresHtml(item);
  $('#view [data-pane="reviews"]').innerHTML = reviewsHtml(item);
}

const seasonWatched = (item, s) => item.seasons[s].episodes.every(ep => ep.watched);

/* Everything you only need now and then. */
function titleMenu(item) {
  const s = state.view.season ?? 0, season = item.seasons?.[s];
  const file = item.type === 'movie' && localPathFor(item);
  return [
    ['toggle-watched', item.watched ? 'Mark as unwatched' : 'Mark as watched'],
    season?.episodes?.length && ['season-watched', `Mark ${seasonName(item, s).toLowerCase()} as ${seasonWatched(item, s) ? 'unwatched' : 'watched'}`],
    ['clear-watch', 'Remove from Continue watching', !watchEntry(item)],
    ['drive-start', season ? `Download ${seasonName(item, s).toLowerCase()}` : 'Download', true],
    file && window.kinoir?.openExternalFile && ['open-external', 'Open in IINA'],
    ...(isAirClient ? [] : [['make-subs', 'Generate subtitles'], ['make-preview', 'Make a new preview'],
      ['edit', 'Edit title and files'], ['delete', 'Delete from library']])
  ].filter(Boolean).map(([name, label, hidden]) =>
    `<button data-${name}="${esc(item.id)}" ${hidden ? 'hidden' : ''}>${label}</button>`).join('');
}

function syncMenu(item) {
  $('#title-menu').innerHTML = titleMenu(item);
  showDownload(item);
}

/* Ticks and missing files change on the page as it stands, so no picture loads twice. */
function syncEpisodes(item) {
  const recap = $('#view [data-tab="recap"]');
  if (recap) recap.hidden = !recapSources(item, watchEntry(item)).length;
  for (const row of $$('#view [data-episode-row]')) {
    const { s, e } = $('.ep-btn', row).dataset;
    row.classList.toggle('is-missing', !isEpisodeAvailable(item, s, e));
    $('[data-episode-watched]', row).setAttribute('aria-pressed', isEpisodeWatched(item, s, e));
  }
  for (const tab of $$('#view [data-season-tab]'))
    tab.classList.toggle('is-empty', !seasonAvailability(item, tab.dataset.seasonTab).available);
}

/* One cell of the season strip: as wide as the episode is long, its story underneath. */
function episodeHtml(item, s, e, log) {
  const ep = item.seasons[s].episodes[e], number = episodeNumber(item, s, e);
  const here = log?.s === s && log.e === e, at = here ? watchFraction(log) : 0;
  return `<div class="ep-row${here ? ' current' : log?.s === s && log.e < e ? ' ahead' : ''}${isEpisodeAvailable(item, s, e) ? '' : ' is-missing'}"
      data-episode-row style="--n:${+ep.runtime || 30};--at:${(at * 100).toFixed(1)}%">
    <button class="ep-btn focusable" data-play="${esc(item.id)}" data-s="${s}" data-e="${e}">
      ${art(item, { s, e })}${here ? `<span class="here${at > .5 ? ' late' : ''}">${at ? 'You stopped here' : 'Next up'}</span>` : ''}
      <i>${number}</i><b>${esc(ep.title || `Episode ${number}`)}</b></button>
    <button class="tick" data-episode-watched="${esc(item.id)}" data-s="${s}" data-e="${e}" aria-pressed="${Boolean(ep.watched)}"
      aria-label="Episode ${number} watched" title="Watched. Shift-click ticks every episode up to here.">${icon('check')}</button>
    ${ep.subtitle ? `<button class="story" data-story aria-expanded="false">${esc(stripTags(ep.subtitle))}</button>` : ''}
  </div>`;
}

function seasonsHtml(item) {
  const seasons = item.seasons || [], log = watchEntry(item), remembered = store.get('lastSeason', {});
  const s = [state.view.season, log?.s, remembered[item.id],
    seasons.findIndex((_, i) => seasonAvailability(item, i).available), 0].find(i => seasons[i]);
  if (s === undefined) return '';
  const lead = seasons.findIndex((_, i) => seasonName(item, i) !== 'Specials');
  state.view.season = s;
  if (remembered[item.id] !== s) store.set('lastSeason', { ...remembered, [item.id]: s });
  return `<section class="episodes">
    <div class="seasons" data-navrow role="group" aria-label="Seasons">
      ${seasons.length > 1 ? seasons.map((_, i) => `<button class="focusable${seasonAvailability(item, i).available ? '' : ' is-empty'}"
        data-season-tab="${i}" aria-pressed="${i === s}">${seasonName(item, i).replace('Season ', i === lead ? '$&' : '<span class="sr-only">$&</span>')}</button>`).join('') : ''}</div>
    ${shelf('ep-list', (seasons[s].episodes || []).map((_, e) => episodeHtml(item, s, e, log)))}
  </section>`;
}

/* Bring the chosen season and the episode you are on into sight. */
function revealEpisode() {
  $('#view .seasons [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  const active = $('#view .ep-row.current'), list = active?.parentElement;
  if (list && active.offsetLeft + active.offsetWidth > list.clientWidth) list.scrollLeft = active.offsetLeft - list.clientWidth / 3;
}

const fetchedShows = new WeakSet();

async function loadEpisodeInfo(item) {
  if (isAirClient || !/^\d+$/.test(item.tvmazeId) || fetchedShows.has(item) ||
      !item.seasons?.some(se => se.episodes?.some(ep => !ep.image || !ep.subtitle || !ep.runtime))) return;
  fetchedShows.add(item);
  try {
    const source = await tvmazeEpisodes(item.tvmazeId);
    if (!state.library.includes(item) || !fillEpisodeGaps(item.seasons, source)) return;
    saveLibrary();
    if (state.view.name === 'detail' && state.view.id === item.id) render();
  } catch { fetchedShows.delete(item); }
}

function factsHtml(item) {
  const show = item.type === 'show', position = playbackPosition(item, watchEntry(item));
  const file = position && localPathFor(item, position.s, position.e);
  const facts = [
    [show ? 'Created by' : 'Directed by', show ? item.creator : item.director || artworkFor(item)?.director],
    ['Starring', [].concat(item.cast || []).join(', ')],
    ['Genre', itemCategories(item).join(', ')],
    ['First shown', writtenDates(formatShowDates(item) || titleYear(item))],
    ['Plays from', !position ? 'No file found' : !file ? 'Google Drive, in the browser'
      : isAirClient ? 'Your Mac' : isMountedDrive(file) ? 'Google Drive' : 'This Mac']
  ].filter(([, value]) => value);
  const story = item.aiSummary || synopsis(item);
  return `${story !== blurb(item) ? `<p>${esc(story)}</p>` : ''}
    <dl>${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
    <div data-why></div>
    ${item.tvmazeId ? `<a class="quiet" href="https://www.tvmaze.com/shows/${encodeURIComponent(item.tvmazeId)}" target="_blank" rel="noopener">Episode information from TVmaze</a>` : ''}`;
}

function relatedHtml(item) {
  const genres = new Set(itemCategories(item));
  const shared = other => itemCategories(other).filter(genre => genres.has(genre)).length;
  const related = state.library.filter(other => other !== item && shared(other))
    .sort((a, b) => shared(b) - shared(a)).slice(0, 24);
  return related.length ? shelf('posters', related.map(cardHtml)) : '<p>Nothing else in your library is in this genre yet.</p>';
}

function detailHtml(id) {
  const item = state.library.find(i => i.id === id);
  if (!item) { state.view = { name: 'home' }; return homeHtml(); }
  const log = watchEntry(item), position = playbackPosition(item, log);
  const episodes = item.type === 'show' ? seasonsHtml(item) : '';     // also settles which season is open
  const panes = [['similar', 'More like this'], ['reviews', 'Reviews'],
    item.type === 'show' && ['recap', 'Previously on', !recapSources(item, log).length],
    window.kinoir?.adSettings && position && localPathFor(item, position.s, position.e) && ['breaks', 'Ad breaks'],
    ['details', 'Details']].filter(Boolean);
  return `<section class="hero hero-detail">${art(item, log, true)}
    <div class="hero-info">${titleBlock(item)}
      <div class="hero-actions" data-navrow>${actionHtml(item)}${scoresHtml(item)}${downloadHtml(item)}${previewButton(item)}
        <button class="focusable" popovertarget="title-menu" aria-label="More actions" title="More actions">${icon('dots-three')}</button>
        <div id="title-menu" class="menu" popover>${titleMenu(item)}</div>
      </div>
    </div></section>
  ${episodes}
  <section class="more">
    <div class="options tabs" data-navrow role="group" aria-label="More about this title">${panes.map(([name, label, hidden]) =>
      `<button class="focusable" data-tab="${name}" aria-pressed="${name === 'similar'}" ${hidden ? 'hidden' : ''}>${label}</button>`).join('')}</div>
    ${panes.map(([name]) => `<div class="pane ${name}" data-pane="${name}" ${name === 'similar' ? '' : 'hidden'}>${
      { similar: relatedHtml, reviews: reviewsHtml, details: factsHtml }[name]?.(item) || ''}</div>`).join('')}
  </section>`;
}

function selectDetailTab(tab, item) {
  $$('#view .tabs [data-tab]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.tab === tab)));
  $$('#view [data-pane]').forEach(pane => { pane.hidden = pane.dataset.pane !== tab; });
  const pane = $(`#view [data-pane="${tab}"]`);
  if (tab === 'recap') void showRecap(item, pane);
  if (tab === 'details') void showWhy(item, $('[data-why]', pane));
  if (tab === 'breaks') void showBreaks(item, art(item));
}

/* ---------- Player ---------- */
function episodeLabel(item, s, e) {
  return [episodeCode(item, s, e), item.seasons?.[s]?.episodes?.[e]?.title].filter(Boolean).join(' ');
}

function playerHtml({ id, s, e, embedded: inWindow }) {
  const item = state.library.find(i => i.id === id);
  if (!item) { state.view = { name: 'home' }; return homeHtml(); }
  if (inWindow) return '<div class="player"></div>';          // the wait screen follows, see drawWait
  let link = item.link, localPath = localPathFor(item, s, e), sub = '';
  if (item.type === 'show') {
    const ep = item.seasons?.[s]?.episodes?.[e];
    link = ep?.link;
    sub = `${episodeLabel(item, s, e)}${ep?.airdate ? `, ${writtenDates(formatDate(ep.airdate))}` : ''}`;
  }
  rememberWatchPosition(id, s ?? 0, e ?? 0);

  const next = item.type === 'show' && nextEpisode(item, s ?? 0, e ?? 0, isEpisodeAvailable);
  const top = `<div class="player-top">
      <button class="focusable" data-action="back" aria-label="Back" title="Back (Esc)">${icon('caret-left')}</button>
      <h1>${esc(item.title)}</h1><p>${esc(sub)}</p>
      ${next ? `<button class="focusable" data-next-episode title="${esc(episodeLabel(item, next.s, next.e))} (N)">Next episode</button>` : ''}
    </div>`;

  if (localPath) {
    return `<div class="player">
      ${top}
      <video id="local-video" class="local-video" controls autoplay playsinline crossorigin="anonymous"></video>
      <div class="air-controls" hidden>
        <span id="air-source"></span>
        <select id="air-quality" aria-label="Quality"></select>
        <input id="air-position" type="range" min="0" step="1" aria-label="Seek entire film">
        <output id="air-clock"></output>
      </div>
      <div class="air-feedback"><span id="player-status" role="status"></span>
        <button id="air-retry" class="btn" hidden>Try again</button></div>
    </div>`;
  }

  const src = embedUrl(link);
  const valid = driveFileId(link);
  // In the desktop app Google's embedded player asks for a sign-in, so open the
  // file in the browser where the user is already signed in.
  if (valid && window.kinoir?.isElectron) {
    return `<div class="player">
      ${top}
      <div class="empty">
        <h2>This file is not on your Mac</h2>
        <p>Google Drive for desktop has no copy of it, so it plays in your browser instead.</p>
        <a class="btn primary focusable" href="https://drive.google.com/file/d/${esc(valid)}/view"
          target="_blank" rel="noopener">Open in Google Drive</a></div>
    </div>`;
  }
  return `<div class="player">
    ${top}
    ${valid
      ? `<iframe src="${esc(src)}" allow="autoplay; fullscreen" allowfullscreen></iframe>`
      : `<div class="empty"><h2>Nothing to play yet</h2>
          <p>Add a file or a Drive link to this title.</p></div>`}
  </div>`;
}

/* ---- next episode + "Up next" countdown ---- */
let upNext = null;

function clearUpNext() {
  if (!upNext) return;
  clearInterval(upNext.timer);
  upNext = null;
  $('#view .up-next')?.remove();
}

export function playNextEpisode(source = state.view) {
  if (upNext) {
    const { id, next, pip } = upNext;
    clearUpNext();
    const started = playEpisode(id, next.s, next.e, pip);
    if (!started && !pip) goBack();
    return started;
  }
  if (source.name !== 'player' && source !== embedded) return false;
  const { id, s = 0, e = 0 } = source;
  const item = state.library.find(i => i.id === id);
  const next = item?.type === 'show' && nextEpisode(item, s, e, isEpisodeAvailable);
  if (!next) return false;
  return playEpisode(id, next.s, next.e, source.pip);      // same player chain; starting it ticks the one before
}

// Escape dismisses the active player overlay before navigating away.
export function dismissPlayerOverlay() {
  if (closeSubPanel()) return true;
  if (embedded?.problem) { recoverPlayback('back'); return true; }
  if (!upNext) return false;
  const pip = upNext.pip;
  clearUpNext();
  if (!pip) goBack();
  return true;
}

// The video ended: tick it, then offer the next episode with a short countdown.
function showUpNext(id, s, e, pip = false) {
  if (upNext) return;
  closeSubPanel();
  const next = finishWatching(id, s, e);
  if (!next || (!pip && state.view.name !== 'player')) {
    if (pip) render();
    return;
  }
  const seconds = state.settings.upNextSeconds;
  const prompt = upNext = { id, next, pip, view: state.view, seconds, deadline: Date.now() + seconds * 1000 };
  if (pip) render();
  else {
    drawUpNext();
    $('#view .up-next [data-next-episode]')?.focus({ preventScroll: true });
  }
  if (seconds) prompt.timer = setInterval(() => {
    if (upNext !== prompt) return;
    const left = (prompt.deadline - Date.now()) / 1000;
    if (left <= 0) { playNextEpisode(); return; }
    const count = $('#view [data-un-count]');
    if (count) count.textContent = Math.ceil(left);
    const bar = $('#view .un-bar');
    if (bar) bar.value = left;
  }, 250);
}

function drawUpNext() {
  const { id, next, pip, seconds, deadline } = upNext;
  const item = state.library.find(i => i.id === id);
  if (!item) { clearUpNext(); return; }
  const left = Math.max(0, (deadline - Date.now()) / 1000);
  const host = $(pip ? '#view' : '#view .player');
  const placement = pip ? 'player-notice-floating' : (state.view.embedded ? 'player-notice-centered' : '');
  const art = placement === 'player-notice-centered' && playerArt(item, next.s, next.e);      // the page is empty behind it
  host?.insertAdjacentHTML('beforeend', `<div class="notice up-next ${placement}" role="region" aria-label="Up next">
    ${art ? `<img src="${esc(art)}" alt="">` : ''}
    <h2>${esc(item.title)}</h2>
    <p>${esc(episodeLabel(item, next.s, next.e))}</p>
    ${seconds ? `<progress class="un-bar" max="${seconds}" value="${left}" aria-hidden="true"></progress>
    <small>Starts in <span data-un-count>${Math.ceil(left)}</span> s</small>` : ''}
    <div class="hero-actions" data-navrow>
      <button class="btn primary focusable" data-next-episode>Play now</button>
      <button class="btn focusable" data-up-next-cancel>Cancel</button>
    </div>
  </div>`);
}

export function rememberWatchPosition(id, s = 0, e = 0) {
  const prev = state.watchLog.find(w => w.itemId === id);
  const same = prev && (prev.s ?? 0) === s && (prev.e ?? 0) === e;      // keep its saved position
  state.watchLog = [{ ...(same ? prev : {}), itemId: id, s, e, ts: Date.now() },
    ...state.watchLog.filter(w => w.itemId !== id)].slice(0, 20);
  store.set('watchLog', state.watchLog);
}

export function removeFromContinueWatching(id) {
  const before = state.watchLog.length;
  state.watchLog = id ? state.watchLog.filter(w => w.itemId !== id) : [];
  store.set('watchLog', state.watchLog);
  return state.watchLog.length !== before;
}

// Every local file in the desktop app uses the native player chain, including MP4/MOV.
function useNativePlayer(item, s = 0, e = 0) {
  const p = localPathFor(item, s, e);
  return Boolean(p && window.kinoir?.playNative);
}

/* ---- mpv inside the Kinoir window (desktop app) ---- */
let embedded = null;             // { id, s, e, pos, dur, saved } while mpv is playing in the window
let embeddedRequest = 0;

function flushEmbedded() {
  if (embedded?.pos > 0 && !embedded.station) saveWatchPosition(embedded.id, embedded.s, embedded.e, embedded.pos, embedded.dur, embedded.byte);
}

let embeddedScreen = false;      // the window went fullscreen for playback and is still on the player

// restore: also leave the fullscreen that playback opened (only when leaving the player).
function stopEmbedded(restore = false) {
  if (!embedded && !(restore && embeddedScreen)) return;
  embeddedRequest++;
  clearIntermission();
  clearTimeout(embedded?.openingTimer);
  $('#view .wait')?.remove();
  flushEmbedded();
  embedded = null;
  if (restore) embeddedScreen = false;
  window.kinoir.stopEmbedded(restore);
}

/* ---- no picture yet, or no longer: see opening.js ---- */
const playerArt = (item, s, e) =>
  wideImage(item, artworkFor(item)) || episodeImage(item.seasons?.[s]?.episodes?.[e], artworkFor(item));

function drawWait(focusRetry = false) {
  const { id, s, e, pip, problem } = embedded;
  const item = state.library.find(i => i.id === id);
  const host = $(pip ? '#view' : '#view .player');
  if (!item || !host || (pip && !problem)) return;
  waitScreen(host, { title: item.title, label: item.type === 'show' ? episodeLabel(item, s, e) : '', art: playerArt(item, s, e) }, embedded);
  if (focusRetry && !pip && !$('#modal-root .modal'))
    $('[data-recovery-action="retry"]', host)?.focus({ preventScroll: true });
}

// Nothing for a while: say so and offer a way out. Each piece that arrives starts the clock again.
function watchOpening(load) {
  clearTimeout(load.openingTimer);
  load.openingTimer = setTimeout(() => {
    if (embedded !== load || load.ready || load.problem) return;
    load.problem = 'opening';
    drawWait(true);
  }, PLAYBACK_STALL_MS);
}

function recoverPlayback(action) {
  if (!embedded) return;
  const { id, s, e, pip, pos } = embedded;
  const item = state.library.find(i => i.id === id);
  if (action === 'retry' && item) { playLocalNative(item, s, e, pip, pos); return; }
  stopEmbedded(true);
  if (action === 'download' && item) {
    void window.kinoir.driveDownload([localPathFor(item, s, e)]);
    toast('Downloading. It plays without waiting once it is on this Mac.');
    state.view = { name: 'detail', id };
    render();
    return;
  }
  if (!pip) goBack();
  if (action === 'external' && item) playInIina(item, s, e, pip);
}

/* Have the start of the likely next film here before Play is pressed. The main process ignores files that are not on Drive. */
let warmTimer, warmed = '';
function warm() {
  clearTimeout(warmTimer);
  const home = state.view.name === 'home';
  const id = home ? state.watchLog[0]?.itemId : state.view.name === 'detail' && state.view.id;
  const item = id && state.library.find(i => i.id === id);
  const at = item && playbackPosition(item);
  const file = at && localPathFor(item, at.s, at.e);
  if (!file || file === warmed || state.settings.prefetch === 0 || !window.kinoir?.warmVideo) return;
  warmTimer = setTimeout(() => {
    const log = state.watchLog.find(w => w.itemId === id);
    warmed = file;
    void window.kinoir.warmVideo(file, resumeSeconds(log, at.s, at.e), log?.byte);
  }, home ? 2500 : 800);
}

/* ---- online subtitle search (side panel beside the embedded video) ---- */
const SUB_LANGS = [['eng', 'English'], ['spa', 'Spanish'], ['fre', 'French'], ['ger', 'German'], ['ita', 'Italian'],
  ['por', 'Portuguese'], ['hin', 'Hindi'], ['jpn', 'Japanese'], ['kor', 'Korean'], ['ara', 'Arabic'], ['all', 'Any language']];

function closeSubPanel() {
  const panel = $('#view .sub-panel');
  if (!panel) return false;
  panel.remove();
  window.kinoir.setEmbeddedRight(0);
  return true;
}

function openSubPanel() {
  const player = $('#view .player');
  if (!embedded || embedded.pip || !player || closeSubPanel()) return;
  const item = state.library.find(i => i.id === embedded.id);
  if (!item) return;
  const lang = store.get('subLang', 'eng');
  player.insertAdjacentHTML('beforeend', `<aside class="sub-panel" aria-label="Find subtitles">
    <header><h2>Find subtitles</h2>
      <button class="focusable" data-sub-close aria-label="Close" title="Close (Esc)">${icon('x')}</button></header>
    <form data-sub-form>
      <label>Title <input id="sub-query" class="focusable" value="${esc(item.title)}" autocomplete="off"></label>
      <label>Language <select id="sub-lang" class="focusable">
        ${SUB_LANGS.map(([code, name]) => `<option value="${code}" ${code === lang ? 'selected' : ''}>${name}</option>`).join('')}
      </select></label>
      <label class="switch">Match them to the speech <input type="checkbox" class="toggle focusable" id="sub-sync" ${store.get('syncDownloads', true) ? 'checked' : ''}></label>
      <button class="btn primary focusable" type="submit">Search</button>
    </form>
    <p class="sp-status" role="status"></p>
    <div class="sp-results"></div>
  </aside>`);
  window.kinoir.setEmbeddedRight(380);
  searchSubtitles();
}

async function searchSubtitles() {
  const panel = $('#view .sub-panel');
  if (!panel || !embedded) return;
  const { id, s, e } = embedded;
  const item = state.library.find(i => i.id === id);
  const ep = item.type === 'show' ? item.seasons?.[s]?.episodes?.[e] : null;
  const lang = $('#sub-lang', panel).value;
  store.set('subLang', lang);
  const list = $('.sp-results', panel);
  const request = list._request = Symbol();
  const status = text => { $('.sp-status', panel).textContent = text; };
  status('Searching…');
  list.replaceChildren();
  const r = await window.kinoir.searchSubtitles({ path: localPathFor(item, s, e), query: $('#sub-query', panel).value.trim(),
    season: ep ? (ep.season ?? s + 1) : '', episode: ep ? (ep.number ?? e + 1) : '', lang }).catch(() => null);
  if (!panel.isConnected || list._request !== request) return;
  if (!r?.ok) { status(r?.error || 'Search failed. Check your connection.'); return; }
  status(r.results.length ? `${r.results.length} found. Choose one to load it.` : 'Nothing found. Try a shorter title or another language.');
  list._results = r.results;
  list.innerHTML = r.results.map((sub, i) => `<button class="focusable" data-sub-pick="${i}">
    <b>${esc(sub.name)}</b>
    <small>${esc([sub.exact && 'Exact match', sub.language, `${sub.downloads.toLocaleString()} downloads`,
      sub.hearingImpaired && 'with sound descriptions'].filter(Boolean).join(', '))}</small></button>`).join('');
}

async function pickSubtitle(index) {
  const sub = $('#view .sp-results')?._results?.[index];
  if (!sub || !embedded) return;
  const item = state.library.find(i => i.id === embedded.id);
  const status = $('#view .sp-status');
  if (status.dataset.busy) return;
  status.dataset.busy = 'true';
  const { requestId } = embedded;
  const autoSync = $('#sub-sync').checked;
  store.set('syncDownloads', autoSync);
  status.textContent = 'Downloading…';
  const r = await window.kinoir.loadSubtitle({ path: localPathFor(item, embedded.s, embedded.e),
    link: sub.link, encoding: sub.encoding, lang: sub.lang, requestId, autoSync }).catch(() => null);
  if (!status.isConnected || embedded?.requestId !== requestId) return;
  delete status.dataset.busy;
  if (r?.ok) { closeSubPanel(); toast('Subtitles loaded'); }
  else if ($('#view .sp-status')) $('#view .sp-status').textContent = r?.error || 'Download failed.';
}

window.kinoir?.onEmbeddedEvent?.(ev => {
  if (!embedded || ev.requestId !== embedded.requestId || embedded.problem === 'failed') return;
  const { id, s, e, pip, station } = embedded;
  if (['ask','ads','skip','ad-audio'].includes(ev.type)) { intermission(ev); return; }
  if (ev.type === 'guide' || (station && ev.type === 'back')) {
    stopEmbedded(true);
    state.view = {name:'channels'};
    render();
    return;
  }
  if (ev.type.startsWith('channel-')) {
    if (station) channelCommand(ev.type.slice(8),station.channel.number,playLocalNative);
    return;
  }
  if (ev.type === 'eof' && station) {
    tune(station.channel.number,playLocalNative,false,station.end);
    return;
  }
  if (ev.type === 'opening') {                  // another piece of the file has arrived
    embedded.progress = ev;
    embedded.problem = null;
    watchOpening(embedded);
    drawWait();
    return;
  }
  if (ev.type === 'loaded' || ev.type === 'resumed') {
    clearTimeout(embedded.openingTimer);
    embedded.ready = true;
    embedded.problem = null;
    $('#view .wait')?.remove();
    return;
  }
  if (ev.type === 'stalled' || ev.type === 'error') {
    closeSubPanel();
    clearTimeout(embedded.openingTimer);
    embedded.problem = ev.type === 'error' ? 'failed' : 'buffering';
    if (ev.type === 'error') { flushEmbedded(); window.kinoir.stopEmbedded(false); }
    drawWait(true);
    return;
  }
  if (ev.type === 'pip') {                      // mini-player on: browse freely; off: back to the player
    embedded.pip = ev.value;
    if (!ev.value || state.view.name === 'player') {
      state.view = ev.value ? { name: 'detail', id } : { name: 'player', id, s, e, embedded: true };
      render();
    }
    return;
  }
  if (ev.type === 'subs') { openSubPanel(); return; }
  if (pip && ['back', 'closed'].includes(ev.type)) {
    stopEmbedded(true);
    if (state.view.name !== 'player') render();
    return;
  }
  if (ev.type === 'time') {
    embedded.pos = ev.value;
    embedded.byte = ev.byte;
    if (Date.now() - embedded.saved > 5000) { embedded.saved = Date.now(); flushEmbedded(); }
  } else if (ev.type === 'duration') embedded.dur = ev.value;
  else if (ev.type === 'back' || ev.type === 'closed') goBack();
  else if (ev.type === 'next') playNextEpisode(embedded);
  else if (ev.type === 'episode' && Number.isSafeInteger(ev.s) && Number.isSafeInteger(ev.e)
    && ev.s >= 0 && ev.e >= 0 && (ev.s !== s || ev.e !== e)) playEpisode(id, ev.s, ev.e, pip);
  else if (ev.type === 'eof') {                 // hide the video, then offer the next episode
    embedded.pos = 0;
    clearTimeout(embedded.openingTimer);
    $('#view .wait')?.remove();
    if (pip) stopEmbedded(true);
    else { embedded = null; window.kinoir.hideEmbedded(); }
    showUpNext(id, s, e, pip);
    if (!upNext && !pip) goBack();
  }
});

// Local files in the desktop app: mpv inside the window, else IINA, else the in-app player.
async function playLocalNative(item, s = 0, e = 0, pip = Boolean(state.settings.alwaysPip), retryFrom, station) {
  clearIntermission();
  const requestId = ++embeddedRequest;
  clearUpNext();
  clearTimeout(embedded?.openingTimer);
  flushEmbedded();
  embedded = null;                 // ignore the old video's events while the new one starts
  const p = localPathFor(item, s, e);
  if (!station) rememberWatchPosition(item.id, s, e);
  if (window.kinoir.playEmbedded) {
    const log = state.watchLog.find(w => w.itemId === item.id);
    const start = retryFrom ?? resumeSeconds(log, s, e);
    const hasNext = item.type === 'show' && Boolean(nextEpisode(item, s, e, isEpisodeAvailable));
    const pending = embedded = { id: item.id, s, e, pos: start, dur: 0, saved: Date.now(), pip, requestId, station, ready: false };
    watchOpening(pending);
    embeddedScreen = true;
    if (!pip) state.view = { name: 'player', id: item.id, s, e, embedded: true };
    render();
    const episode = item.type === 'show' ? episodeLabel(item, s, e) : '';
    const series = item.type === 'show' ? { s, e, seasons: (item.seasons || []).map((season, si) => ({
      name: season.name || `Season ${si + 1}`,
      episodes: (season.episodes || []).map((_, ei) => isEpisodeAvailable(item, si, ei) ? episodeLabel(item, si, ei) : null)
    })) } : null;
    const r = await window.kinoir.playEmbedded(p, item.title, start, pip, hasNext, requestId, episode, series, state.settings.autoSync === true,
      {...station, skipMode:state.settings.skipMode, prefetch:state.settings.prefetch, plan:adPlan(item.id), cast:item.cast, art:playerArt(item, s, e), byte:station ? undefined : log?.byte}).catch(() => null);
    if (requestId !== embeddedRequest || embedded !== pending || pending.problem === 'failed' || r?.ok) return;
    if (r?.drive) {              // no other player could read it either
      clearTimeout(pending.openingTimer);
      Object.assign(pending, { problem: 'failed', message: r.error });
      drawWait(true);
      return;
    }
    stopEmbedded(true);        // don't leave the old video orphaned
    if (r?.cancelled) return;
  }
  playInIina(item, s, e, pip);
}

const nativeLabel = (item, s, e) =>
  item.type === 'show' ? `${item.title} ${episodeCode(item, s, e)}` : item.title;

function playInIina(item, s = 0, e = 0, pip = Boolean(state.settings.alwaysPip)) {
  const request = embeddedRequest;
  const origin = state.view;
  const p = localPathFor(item, s, e);
  const label = nativeLabel(item, s, e);
  // Collect remaining episode paths in the season for auto-advance
  let playlist = [];
  if (item.type === 'show' && state.settings.upNextSeconds !== 0) {
    const eps = item.seasons?.[s]?.episodes || [];
    playlist = eps.slice(e + 1).map(ep => ep.localPath).filter(Boolean);
  }
  window.kinoir.playNative(p, label, playlist, pip).then(r => {
    if (request !== embeddedRequest || state.view !== origin) return;
    if (r?.ok) {
      if (state.view.name === 'player' && state.view.embedded) goBack();
      const name = { mpv: 'mpv', iina: 'IINA', vlc: 'VLC', system: 'your player' }[r.player] || 'your player';
      toast(`Playing in ${name}`);
    } else {                                   // fall back to the in-app HLS player
      toast('The other player is unavailable. Playing here instead.');
      state.view = { name: 'player', id: item.id, s, e }; render();
    }
  }).catch(() => {
    if (request !== embeddedRequest || state.view !== origin) return;
    state.view = { name: 'player', id: item.id, s, e }; render();
  });
}

export function playEpisode(id, s = 0, e = 0, pip) {
  const item = state.library.find(i => i.id === id);
  if (!item || item.type !== 'show') return false;
  if (!isEpisodeAvailable(item, s, e)) {
    toast('This episode is not in your folders yet');
    return false;
  }
  clearUpNext();
  if (useNativePlayer(item, s, e)) { playLocalNative(item, s, e, pip); return true; }
  if (embedded?.pip) stopEmbedded(true);
  state.view = { name: 'player', id, s, e };   // playerHtml logs Continue Watching
  render();
  return true;
}

export function playItem(id) {                 // resume where you left off, else first playable
  const item = state.library.find(i => i.id === id);
  if (!item) return;
  if (item.type === 'show') {
    const position = playbackPosition(item);
    if (!position) { toast('None of its episodes can be found. Check your library to relink them.'); return; }
    playEpisode(id, position.s, position.e);
    return;
  }
  if (!localPathFor(item, 0, 0) && !driveFileId(item.link)) {
    toast('The film file cannot be found. Edit the title to relink it.');
    return;
  }
  clearUpNext();
  if (useNativePlayer(item, 0, 0)) { playLocalNative(item, 0, 0); return; }
  state.view = { name: 'player', id, s: 0, e: 0 };
  render();
}

/* Another screen, with this one remembered for Back. */
export function openView(view) {
  if (state.view.name !== 'player') trail.push(state.view);
  state.view = view;
  render();
}
export const openTitle = (id, season) => openView({ name: 'detail', id, season });

export function goBack() {
  returning = true;
  if (state.view.name === 'player') state.view = { name: 'detail', id: state.view.id };
  else if (state.view.name !== 'home') state.view = trail.pop() || { name: 'home' };
  else if (state.searchQuery) {
    state.searchQuery = '';
    state.semanticResults = null;
    $('#search-input').value = '';
  } else homeFilter.genre = '';
  render();
}

/* ---------- Event wiring for the current view ---------- */
const currentItem = () => state.library.find(i => i.id === state.view.id);

/* What a click on [data-<name>] does. Each gets the attribute's value, the element and the event. */
const clicks = {
  preview: (_, button) => openPreview(button),
  open: id => openTitle(id),
  play(id, el) {
    if (currentItem()?.type === 'show') playEpisode(id, +el.dataset.s, +el.dataset.e);
    else playItem(id);
  },
  'play-featured': id => playItem(id),
  scroll(direction, el) {                    // wraps round, so neither arrow leads to a dead end
    const row = el.parentElement.firstElementChild, step = direction * row.clientWidth * .8;
    const at = row.scrollLeft, end = row.scrollWidth - row.clientWidth;
    const left = step < 0 ? (at < 8 ? end : at + step) : at > end - 8 ? 0 : at + step;
    row.scrollTo({ left, behavior: calm() ? 'auto' : 'smooth' });
  },
  genre(name) {
    homeFilter.genre = name;
    chosenId = '';
    render();
  },
  seen(value) { homeFilter.seen = value; render(); },
  sort(value) { homeFilter.sort = value; store.set('homeFilter', { sort: value }); render(); },
  tab(name, el) {
    selectDetailTab(name, currentItem());
    if (!el.closest('.tabs')) $('#view .more').scrollIntoView({ behavior: calm() ? 'auto' : 'smooth' });
  },
  story: (_, el) => el.setAttribute('aria-expanded', el.getAttribute('aria-expanded') !== 'true'),
  'season-tab'(s) {
    const item = currentItem();
    state.view.season = +s;
    $('#view .episodes').outerHTML = seasonsHtml(item);
    syncMenu(item);
    syncDetailMeta(item);
    markEpisodes(item);
    revealEpisode();
    $('#view .seasons [aria-pressed="true"]').focus({ preventScroll: true });
  },
  'episode-watched'(_, el, event) {
    const item = currentItem(), s = +el.dataset.s, e = +el.dataset.e;
    if (event.shiftKey || event.altKey) markWatchedThrough(item, s, e);
    else setEpisodeWatched(item, s, e, !isEpisodeWatched(item, s, e));
    syncEpisodes(item);
    syncMenu(item);
  },
  'season-watched'() {
    const item = currentItem(), s = state.view.season;
    setSeasonWatched(item, s, !seasonWatched(item, s));
    syncEpisodes(item);
    syncMenu(item);
  },
  'toggle-watched'(id) {
    const item = currentItem(), play = $('#view .start-title');
    item.watched = !item.watched;
    if (item.type === 'movie' && item.watched) removeFromContinueWatching(id);
    saveLibrary();
    syncMenu(item);
    if (play) play.outerHTML = actionHtml(item);
    toast(`“${item.title}” is marked as ${item.watched ? 'watched' : 'not watched'}`);
  },
  'clear-watch'(id) {
    const item = currentItem();
    if (!removeFromContinueWatching(id)) return;
    render();
    toast(`Removed “${item.title}” from Continue watching`);
  },
  'open-external'() {
    window.kinoir.openExternalFile(localPathFor(currentItem()));
    toast('Opening in IINA…');
  },
  'drive-start': () => startDownload(currentItem()),
  'drive-cancel': () => cancelDownload(currentItem()),
  'make-subs': () => openSubtitleCenter(currentItem()),
  'make-preview': () => choosePreviewSource(currentItem()),
  edit: id => openAddModal(id),
  delete(id) {
    const item = currentItem();
    if (!confirm(`Delete “${item.title}” from your library? The video file stays where it is.`)) return;
    state.library = state.library.filter(other => other !== item);
    removeFromContinueWatching(id);
    saveLibrary();
    goBack();
    toast(`Deleted “${item.title}”`);
  },
  epoch(link) {
    window.kinoir.openEpochReviews(link).then(ok => { if (!ok) toast('Epoch is not available. Opening your browser instead.'); });
  },
  'refresh-scores'(id, el) {
    const item = currentItem();
    el.textContent = 'Looking up…';
    refreshScores(item).then(changed => {
      if (state.view.id === id) syncDetailMeta(item);
      if (!changed) toast('Could not reach Rotten Tomatoes. Check the AI provider in Settings.');
    });
  },
  'next-episode': () => playNextEpisode(),
  'up-next-cancel': () => dismissPlayerOverlay(),
  'recovery-action': action => recoverPlayback(action),
  'sub-close': () => closeSubPanel(),
  'sub-pick': index => pickSubtitle(+index),
  action: name => ({ back: goBack, add: () => openAddModal(), folders: () => openSettings('library'), import: importLibraryFile })[name]?.()
};

function bindView() {
  const view = $('#view');
  for (const type of ['pointerover', 'focusin'])       // there is no onfocusin property to set
    $('.programme-titles')?.addEventListener(type, e => chooseTitle(e.target.closest('.programme-titles > div')));
  view.onpointerover = e => {
    const wrap = e.target.closest('.row-wrap'), row = wrap?.firstElementChild;
    wrap?.classList.toggle('more', row.scrollWidth > row.clientWidth + 1);
  };
  view.onsubmit = e => {
    e.preventDefault();
    if (e.target.matches('[data-sub-form]')) searchSubtitles();
    if (e.target.matches('[data-smart-new-form]')) createGroup();
  };
  const actions = { ...clicks, ...groupClicks };
  view.onclick = e => {
    e.target.closest('[popover]')?.hidePopover();
    for (const name in actions) {
      const el = e.target.closest(`[data-${name}]`);
      if (el) { actions[name](el.getAttribute('data-' + name), el, e); return; }
    }
  };
}
