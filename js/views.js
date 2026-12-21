/* ================= Views & playback navigation ================= */
import { state, store, saveLibrary, sampleItems, isAirClient } from './state.js';
import { $, $$, esc, toast } from './dom.js';
import { coverSrc, gradientFor, coverHtml } from './covers.js';
import { episodeCode, formatDate, formatShowDates, episodeMeta } from './format.js';
import { itemText, itemCategories, CATEGORY_ORDER, playablePosition } from './taxonomy.js';
import { driveFileId, embedUrl } from './drive.js';
import { hidePop } from './hover.js';
import { DEFAULT_FILTER, SORTS, availableSorts, isFiltering, filterItems, sortItems } from './homefilter.js';
import { focusFirst } from './nav.js';
import { openAddModal, loadFromFolder, importLibraryFile } from './modals.js';
import { initLocalPlayer, destroyLocalPlayer } from './player.js';
import { openMoreMenu } from './subtitles.js';
import { hasPreview, invalidatePreview, previewUrl, requestPreview } from './previews.js';
import { enrichDetail, refreshScores, isScoring } from './ai.js';
import { pickerHtml, bindPicker } from './picker.js';
import { insightsHtml, bindInsights } from './insights.js';
import { smartRowsHtml, bindSmartRows } from './smartrows.js';
import { downloadButtonHtml, bindDownload } from './download.js';
import {
  isEpisodeAvailable, seasonAvailability, isEpisodeWatched, setEpisodeWatched,
  markWatchedThrough, setSeasonWatched, noteEpisodeStarted, formatRuntime, finishWatching,
  saveWatchPosition
} from './progress.js';
import { resumeSeconds, watchFraction, formatClock, timeLeftLabel, nextEpisode, PLAYBACK_STALL_MS } from './watchpos.js';
import {
  hasLocalDownload, hasMissingLocalFile, hasMissingLocalMedia,
  scheduleLocalAvailabilityRefresh, refreshLocalAvailability
} from './local-media.js';

function localPathFor(item, s = 0, e = 0) {
  if (!item) return '';
  if (item.type === 'movie' && hasMissingLocalMedia(item.id) && !hasLocalDownload(item.id)) return '';
  if (item.type === 'show' && hasMissingLocalFile(`${item.id}/${s}/${e}`)) return '';
  return item.type === 'movie'
    ? (item.localPath || (item.localAvailable ? '__kinoir_air__' : ''))
    : (item.seasons?.[s]?.episodes?.[e]?.localPath ||
      (item.seasons?.[s]?.episodes?.[e]?.localAvailable ? '__kinoir_air__' : ''));
}

function hasDriveSource(item) {
  return Boolean(driveFileId(item?.link) || (item?.seasons || []).some(season =>
    (season.episodes || []).some(episode => driveFileId(episode.link))));
}

function shelfMetrics(row) {
  const card = row.querySelector('.card');
  const gap = Number.parseFloat(getComputedStyle(row).gap) || 0;
  const cardStep = (card?.getBoundingClientRect().width || row.clientWidth) + gap;
  return { cardStep, cardsPerPage: Math.max(1, Math.floor((row.clientWidth + gap) / cardStep)) };
}

function alignShelf(row) {
  const maxLeft = Math.max(0, row.scrollWidth - row.clientWidth);
  if (!maxLeft) return;
  const { cardStep } = shelfMetrics(row);
  const target = row.scrollLeft > maxLeft - cardStep / 2
    ? maxLeft
    : Math.round(row.scrollLeft / cardStep) * cardStep;
  row.scrollTo({ left: Math.min(maxLeft, Math.max(0, target)), behavior: 'auto' });
}

let shelfResizeTimer = 0;
window.addEventListener('resize', () => {
  window.clearTimeout(shelfResizeTimer);
  shelfResizeTimer = window.setTimeout(() => $$('#view .row').forEach(alignShelf), 120);
});

export function render() {
  const main = $('#view');
  const viewKey = JSON.stringify([state.view.name, state.view.id]);
  const viewChanged = main.dataset.viewKey !== viewKey;
  const reduceMotion = state.settings.reduceEffects || document.body.classList.contains('reduce-effects') ||
    matchMedia('(prefers-reduced-motion: reduce)').matches;
  const playerChange = state.view.name === 'player' || main.dataset.viewName === 'player';
  const useViewTransition = viewChanged && main.hasChildNodes() && !reduceMotion && !playerChange &&
    Boolean(document.startViewTransition);
  const revision = main._renderRevision = (main._renderRevision || 0) + 1;
  main._viewTransition?.skipTransition();
  main._rowObserver?.disconnect();
  const update = () => {
    if (revision !== main._renderRevision) return;
    const focusedIndex = $$('.focusable', main).indexOf(document.activeElement);
    // The header search field survives a view render.  Keep its native focus
    // while filtering so the debounced keyword/semantic updates do not move the
    // caret to the first card (most noticeable when pressing Backspace).
    const activeElement = document.activeElement;
    const preserveTextFocus = activeElement?.isConnected && !main.contains(activeElement) &&
      activeElement.matches?.('input, textarea, select, [contenteditable="true"]');
    hidePop();
    if (upNext && !upNext.pip && upNext.view !== state.view) clearUpNext();
    if (!(state.view.name === 'player' && state.view.embedded) && !embedded?.pip) stopEmbedded(true);
    destroyLocalPlayer();
    if (state.view.name === 'home')   main.innerHTML = homeHtml();
    if (state.view.name === 'detail') main.innerHTML = detailHtml(state.view.id);
    if (state.view.name === 'picker') main.innerHTML = pickerHtml();
    if (state.view.name === 'player') {
      main.innerHTML = upNext && !upNext.pip ? '<div class="player"></div>' : playerHtml(state.view);
      const { id, s = 0, e = 0 } = state.view;
      if (!upNext && !state.view.embedded && localPathFor(state.library.find(i => i.id === id), s, e)) {
        initLocalPlayer(id, s, e);
        $('#local-video')?.addEventListener('ended', () => showUpNext(id, s, e));
      }
    }
    if (upNext) drawUpNext();
    if (embedded?.problem) drawRecovery();
    bindView();
    const viewItem = state.view.name === 'detail' ? state.library.find(i => i.id === state.view.id) : null;
    if (state.view.name === 'home') bindSmartRows(main);
    if (state.view.name === 'picker') bindPicker(main);
    if (viewItem) {
      bindInsights(main, viewItem); bindDownload(main, viewItem);
    }
    if (!preserveTextFocus) {
      const candidates = $$('.focusable', main);
      const sameControl = element => element && (activeElement.id
        ? element.id === activeElement.id
        : element.tagName === activeElement.tagName &&
          JSON.stringify(element.dataset) === JSON.stringify(activeElement.dataset));
      const replacement = !viewChanged && focusedIndex >= 0
        ? (sameControl(candidates[focusedIndex]) ? candidates[focusedIndex] : candidates.find(sameControl)) : null;
      if (replacement) replacement.focus({ preventScroll: true });
      else focusFirst();
    }
    void refreshLocalAvailability().then(() => {
      if (viewItem && state.view.name === 'detail' && state.view.id === viewItem.id)
        syncEpisodeAvailability(viewItem);
    });
    if (state.view.name === 'detail') {
      const id = state.view.id;
      const item = state.library.find(i => i.id === id);
      enrichDetail(item).then(changed => {
        if (changed && state.view.name === 'detail' && state.view.id === id) syncDetailMeta(item);
      });
    }
    if (state.view.name === 'detail' && !reduceMotion) {
      const item = state.library.find(i => i.id === state.view.id);
      const watchPreview = video => video.addEventListener('error', () => {
        if (main.dataset.viewKey !== viewKey) return;
        invalidatePreview(item.id);
        video.remove();
        $('.hero-backdrop', main)?.classList.remove('off');
        $('.hero-video-overlay', main)?.remove();
        requestPreview(item).then(ready => {
          if (ready && state.view.name === 'detail' && state.view.id === item.id) showPreview();
        });
      }, { once: true });
      const showPreview = () => {
        if (!main.isConnected || main.dataset.viewKey !== viewKey || $('.hero-video-bg', main) ||
            state.settings.reduceEffects || document.body.classList.contains('reduce-effects') ||
            matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const hero = $('.hero-detail', main);
        if (!hero) return;
        const video = document.createElement('video');
        watchPreview(video);
        video.className = 'hero-video-bg';
        video.src = previewUrl(item.id);
        video.autoplay = video.loop = video.playsInline = video.muted = true;
        video.setAttribute('data-preview-reveal', '');
        video.setAttribute('data-dim-next', '');
        video.setAttribute('data-remove-on-error', '');
        const overlay = document.createElement('div');
        overlay.className = 'hero-video-overlay';
        $('.hero-backdrop', hero)?.before(video);
        $('.hero-backdrop', hero)?.after(overlay);
      };
      if (item && !hasPreview(item.id)) {
        requestPreview(item).then(ready => {
          if (ready && state.view.name === 'detail' && state.view.id === item.id) showPreview();
        });
      }
      const video = $('.hero-video-bg', main);
      if (item && video) watchPreview(video);
    }
    main.classList.toggle('view-native', useViewTransition);
    main.dataset.viewKey = viewKey;
    main.dataset.viewName = state.view.name;
    main.classList.toggle('view-arriving', viewChanged && !reduceMotion);
    main.classList.toggle('view-fallback', viewChanged && !reduceMotion && !useViewTransition);
    main._enteredRows ||= new Set();
    if (!reduceMotion && typeof IntersectionObserver !== 'undefined') {
      main._rowObserver = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue;
          const key = $('.row-title', target)?.firstChild?.textContent.trim();
          if (!main._enteredRows.has(key)) {
            main._enteredRows.add(key);
            target.classList.add('row-enter');
          }
          main._rowObserver.unobserve(target);
        }
      });
      $$('.row-section', main).forEach(row => {
        if (!main._enteredRows.has($('.row-title', row)?.firstChild?.textContent.trim())) main._rowObserver.observe(row);
      });
    }
  };
  // Player updates stay synchronous to preserve autoplay and viewport-fixed controls.
  main.classList.toggle('view-native', useViewTransition);
  if (useViewTransition) {
    const transition = main._viewTransition = document.startViewTransition(update);
    transition.ready.catch(() => {
      if (revision === main._renderRevision) main.classList.add('view-fallback');
    });   // Chromium may skip a snapshot while the window is hidden.
    transition.finished.finally(() => {
      if (main._viewTransition === transition) {
        main._viewTransition = null;
        main.classList.remove('view-native');
      }
    }).catch(() => {});
  } else update();
}

/* ---------- Home ---------- */
function matches(item) {
  if (!state.searchQuery) return true;
  const q = state.searchQuery.toLowerCase();
  return (item.title + ' ' + (item.subtitle || '') + ' ' + (item.genre || '') + ' ' +
    formatShowDates(item) + ' ' + itemText(item))
    .toLowerCase().includes(q);
}

const progressBarHtml = (log, cls) => {
  const pct = Math.round(watchFraction(log) * 100);
  return pct ? `<span class="${cls}" role="progressbar" aria-label="Watched" aria-valuemin="0"
    aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></span>` : '';
};

// "Resume 41:07" when a position is saved for what Play would start, else the fallback.
function resumeLabel(item, fallback) {
  const log = state.watchLog.find(w => w.itemId === item.id);
  const pos = log && resumeSeconds(log, log.s ?? 0, log.e ?? 0);
  return pos ? `Resume ${formatClock(pos)}` : fallback;
}

export function cardHtml(item, sub, log) {
  return `<button class="card focusable" data-open="${item.id}">
    ${coverHtml(item)}${log ? progressBarHtml(log, 'card-progress') : ''}
    <div class="card-label">
      <div class="card-title">${esc(item.title)}</div>
      <div class="card-sub">${esc(sub ?? item.subtitle ?? (item.type === 'show'
        ? `${(item.seasons || []).length} season${(item.seasons || []).length === 1 ? '' : 's'}`
        : 'Movie'))}</div>
    </div>
  </button>`;
}

export function rowHtml(title, items, subFn, logFn) {
  if (!items.length) return '';
  const visibleItems = items.slice(0, 60);
  return `<section class="row-section">
    <div class="row-title">${esc(title)}<span class="count">${items.length}</span></div>
    <div class="row-wrap">
      <button class="row-arrow left" data-scroll="-1" title="Scroll left">‹</button>
      <div class="row" data-navrow>${visibleItems.map(i => cardHtml(i, subFn && subFn(i), logFn && logFn(i))).join('')}</div>
      <button class="row-arrow right" data-scroll="1" title="Scroll right">›</button>
    </div>
  </section>`;
}

function groupedRowsHtml(items) {
  const rows = new Map();
  for (const item of items) {
    for (const label of itemCategories(item)) {
      if (label === 'Movies' || label === 'TV Shows') continue;
      if (!rows.has(label)) rows.set(label, []);
      const bucket = rows.get(label);
      if (!bucket.some(i => i.id === item.id)) bucket.push(item);
    }
  }
  return [...rows.entries()]
    .map(([label, rowItems]) => ({
      label,
      items: rowItems,
      order: CATEGORY_ORDER.indexOf(label)
    }))
    .sort((a, b) =>
      (a.order < 0 ? 999 : a.order) - (b.order < 0 ? 999 : b.order) ||
      b.items.length - a.items.length ||
      a.label.localeCompare(b.label))
    .map(g => rowHtml(g.label, g.items))
    .join('');
}

/* ---------- Hero (rotates through your titles every so often) ---------- */
let heroPool = [], heroIndex = 0, heroTimer = null;

function heroHtml(item) {
  const resume = state.watchLog.some(w => w.itemId === item.id);
  const dates = formatShowDates(item);
  return `<section class="hero hero-featured glass">
    <div class="hero-backdrop" style="background:${coverSrc(item)
      ? `url('${esc(coverSrc(item))}') center/cover` : gradientFor(item.title)}"></div>
    <button class="hero-side hero-side-left focusable" data-hero-prev title="Previous featured title" aria-label="Previous featured title">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6.5 9 12l5.5 5.5"/></svg>
    </button>
    <button class="hero-side hero-side-right focusable" data-hero-next title="Next featured title" aria-label="Next featured title">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 6.5 5.5 5.5-5.5 5.5"/></svg>
    </button>
    <button class="hero-refresh focusable" data-hero-refresh title="Refresh featured picks" aria-label="Refresh featured picks">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.6 7.2A7.2 7.2 0 1 0 19 12"/><path d="M17.6 3.8v3.4H21"/></svg>
    </button>
    <div class="hero-cover card" style="cursor:default">${coverHtml(item)}</div>
    <div class="hero-info">
      <div class="badges">
        <span class="badge">${item.type === 'show' ? 'Series' : 'Film'}</span>
        ${item.genre ? `<span class="badge">${esc(item.genre)}</span>` : ''}
        ${dates ? `<span class="badge">${esc(dates)}</span>` : ''}
        ${item.type === 'show' ? `<span class="badge">${(item.seasons || []).length} seasons</span>` : ''}
      </div>
      <h1>${esc(item.title)}</h1>
      <p class="hero-sub">${esc(item.subtitle || 'From your personal collection.')}</p>
      <div class="hero-actions" data-navrow>
        <button class="pill-btn accent focusable" data-play-featured="${item.id}"
          ${item.type === 'movie' && item.localPath && !driveFileId(item.link)
            ? `data-local-play="${item.id}"` : ''}>${resumeLabel(item, resume ? 'Resume' : 'Play')}</button>
        <button class="pill-btn focusable" data-open="${item.id}">Details</button>
      </div>
    </div>
  </section>`;
}

function buildHeroPool(items, force = false) {
  const ids = new Set(items.map(i => i.id));
  heroPool = heroPool.filter(id => ids.has(id));
  if (!force && heroPool.length) {
    heroIndex %= heroPool.length;
    return;
  }
  heroPool = sampleItems(items, 5).map(i => i.id);
  heroIndex = 0;
}

function currentHeroItem() {
  return state.library.find(i => i.id === heroPool[heroIndex]);
}

function updateHeroSlot() {
  const slot = $('#hero-slot');
  const item = currentHeroItem();
  if (!slot || !item) return;
  const focusedIndex = $$('.focusable', slot).indexOf(document.activeElement);
  slot.innerHTML = heroHtml(item);
  if (focusedIndex >= 0) $$('.focusable', slot)[focusedIndex]?.focus({ preventScroll: true });
}

function moveHero(delta) {
  if (!heroPool.length) return;
  heroIndex = (heroIndex + delta + heroPool.length) % heroPool.length;
  updateHeroSlot();
}

function refreshHeroPool(showToast = false) {
  const items = state.library.filter(matches);
  if (!items.length || state.searchQuery) return;
  buildHeroPool(items, true);
  updateHeroSlot();
  scheduleHeroRotation();
  if (showToast) toast(`Refreshed ${heroPool.length} featured pick${heroPool.length === 1 ? '' : 's'} ✓`);
}

function scheduleHeroRotation() {
  clearInterval(heroTimer);
  if (heroPool.length < 2) return;
  heroTimer = setInterval(() => {
    const slot = $('#hero-slot');
    if (!slot || state.view.name !== 'home') { clearInterval(heroTimer); return; }
    if (slot.matches(':hover') || document.hidden) return;   // paused while you're looking at it, or can't
    moveHero(1);
  }, 12000);
}

/* ---------- Filter / sort bar ---------- */
const homeFilter = { ...DEFAULT_FILTER, ...store.get('homeFilter', {}) };

function filterBarHtml() {
  const f = homeFilter;
  const chip = (attr, value, label, on) => `<button type="button" class="chip focusable ${on ? 'on' : ''}"
    data-hf-${attr}="${value}" aria-pressed="${on}">${label}</button>`;
  const gridNow = f.grid || f.sort !== 'default';       // a sorted list is always shown as a grid
  const view = (grid, label, path) => `<button type="button" class="chip icon focusable ${gridNow === grid ? 'on' : ''}"
    data-hf-grid="${grid}" aria-pressed="${gridNow === grid}" title="${label}" aria-label="${label}">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg></button>`;
  return `<div class="home-filter glass" data-navrow role="toolbar" aria-label="Filter and sort your library">
    ${chip('type', 'all', 'All', f.type === 'all')}
    ${chip('type', 'movie', 'Movies', f.type === 'movie')}
    ${chip('type', 'show', 'TV Shows', f.type === 'show')}
    <span class="hf-sep" aria-hidden="true"></span>
    ${chip('toggle', 'unwatched', 'Unwatched', f.unwatched)}
    <span class="hf-space"></span>
    <label class="hf-sort">Sort
      <select id="hf-sort" class="focusable">
        <option value="default">Shelves</option>
        ${availableSorts(state.library).map(key =>
          `<option value="${key}" ${f.sort === key ? 'selected' : ''}>${SORTS[key][0]}</option>`).join('')}
      </select>
    </label>
    ${view(false, 'Shelf view', 'M4 6h16M4 12h16M4 18h16')}
    ${view(true, 'Grid view', 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z')}
  </div>`;
}

function homeHtml() {
  let items = state.library.filter(matches);
  const sort = SORTS[homeFilter.sort] && availableSorts(state.library).includes(homeFilter.sort)
    ? homeFilter.sort : 'default';
  if (!state.searchQuery) items = filterItems(items, homeFilter);
  const shown = new Set(items.map(i => i.id));
  if (!state.library.length) {
    return `<div class="empty glass">
      <div class="big">🎬</div>
      <h2>Welcome to Kinoir</h2>
      <p>Your personal cinema. Add a movie or show with a Drive link —
         or load a shared library.</p>
      <div class="hero-actions" data-navrow>
        <button class="pill-btn accent focusable" data-action="add">Add your first title <kbd>A</kbd></button>
        <button class="pill-btn focusable" data-action="scan">Scan library folder</button>
        <button class="pill-btn focusable" data-action="import">Import JSON</button>
      </div>
    </div>`;
  }

  const continueItems = [];
  for (const log of state.watchLog) {
    const item = state.library.find(i => i.id === log.itemId);
    if (item && matches(item) && shown.has(item.id) && !continueItems.some(c => c.item.id === item.id))
      continueItems.push({ item, log });
  }

  let hero = '';
  if (items.length && !state.searchQuery) {
    buildHeroPool(items);
    const featured = currentHeroItem() || items[0];
    hero = `<div id="hero-slot">${heroHtml(featured)}</div>`;
    scheduleHeroRotation();
  } else clearInterval(heroTimer);

  const cw = rowHtml('Continue Watching', continueItems.map(c => c.item), item => {
    const log = continueItems.find(c => c.item.id === item.id).log;
    const left = timeLeftLabel(log);
    return item.type === 'show' ? [episodeCode(item, log.s, log.e), left].filter(Boolean).join(' · ')
      : left || 'Resume';
  }, item => continueItems.find(c => c.item.id === item.id).log);

  let genreRows = '';
  if (state.settings.groupByGenre) genreRows = groupedRowsHtml(items);

  const watchedRow = rowHtml('Watched', items.filter(i => i.watched));

  if (state.searchQuery) {
    const isSemantic = state.semanticResults && state.semanticResults.length > 0;
    if (isSemantic) {
      const exactIds = new Set(items.map(i => i.id));
      const semanticExtra = state.semanticResults.filter(i => !exactIds.has(i.id));
      items = [...items, ...semanticExtra];
    }
    if (!items.length) {
      return `<div class="empty glass"><div class="big">⌕</div>
        <h2>No matches for “${esc(state.searchQuery)}”</h2><p>Try a different search.</p></div>`;
    }
    return `<section class="row-section">
      <div class="row-title">Search Results 
        ${isSemantic ? '<span class="badge accent" style="margin-left:8px; font-size:11px">✨ AI Semantic Match</span>' : ''}
      </div>
      <div class="row-wrap">
         <div class="row card-grid" data-navrow>
           ${items.map(i => cardHtml(i)).join('')}
         </div>
      </div>
    </section>`;
  }

  if (!items.length) {
    return filterBarHtml() + `<div class="empty glass"><div class="big">⌕</div>
      <h2>Nothing matches these filters</h2><p>Try a broader combination.</p>
      <div class="hero-actions" data-navrow>
        <button class="pill-btn accent focusable" data-hf-clear>Clear filters</button>
      </div></div>`;
  }
  if (homeFilter.grid || sort !== 'default') {
    const title = sort === 'default' ? (isFiltering(homeFilter) ? 'Filtered library' : 'Your library') : SORTS[sort][0];
    return hero + filterBarHtml() + `<section class="row-section grid-section">
      <div class="row-title">${esc(title)}<span class="count">${items.length}</span></div>
      <div class="row card-grid" data-navrow>${sortItems(items, sort).map(i => cardHtml(i)).join('')}</div>
    </section>`;
  }

  const body =
    hero + filterBarHtml() + cw + (isFiltering(homeFilter) ? '' : smartRowsHtml()) + watchedRow + genreRows +
    rowHtml('Movies', items.filter(i => i.type === 'movie')) +
    rowHtml('TV Shows', items.filter(i => i.type === 'show'));

  return body;
}

/* ---------- Detail ---------- */
function seasonLabel(item, s) {
  const season = item.seasons[s];
  let code = episodeCode(item, s, 0).split(' · ')[0];
  if (!season.episodes?.length) {
    if (/specials/i.test(season.name || '')) code = 'S0';
    else if (season.name?.match(/\d+/)) code = `S${season.name.match(/\d+/)[0]}`;
  }
  return code === 'S0' ? 'Specials' : code;
}

function seasonWatchButton(item, s) {
  const episodes = item.seasons[s]?.episodes || [];
  if (!episodes.length) return '';
  const watched = episodes.every(ep => ep.watched);
  return `<button type="button" class="season-mark focusable ${watched ? 'on' : ''}"
    data-season-watched="${esc(item.id)}" data-s="${s}" aria-pressed="${watched}"
    aria-label="${watched ? 'Unmark' : 'Mark'} ${esc(seasonLabel(item, s))} as watched"
    title="Mark or unmark the whole season"><span aria-hidden="true">✓</span> season</button>`;
}

function syncEpisodeWatched(item) {
  for (const row of $$('#view [data-episode-row]')) {
    const play = $('.ep-btn', row), tick = $('[data-episode-watched]', row);
    if (play.dataset.play !== String(item.id)) continue;
    const s = +play.dataset.s, e = +play.dataset.e, watched = isEpisodeWatched(item, s, e);
    row.classList.toggle('is-watched', watched);
    tick.classList.toggle('on', watched);
    tick.setAttribute('aria-pressed', String(watched));
    tick.setAttribute('aria-label', `${watched ? 'Unmark' : 'Mark'} ${episodeCode(item, s, e)} as watched`);
  }
  for (const button of $$('#view [data-season-watched]')) {
    if (button.dataset.seasonWatched !== String(item.id)) continue;
    const s = +button.dataset.s, watched = item.seasons[s].episodes.every(ep => ep.watched);
    button.classList.toggle('on', watched);
    button.setAttribute('aria-pressed', String(watched));
    button.setAttribute('aria-label', `${watched ? 'Unmark' : 'Mark'} ${seasonLabel(item, s)} as watched`);
  }
}

function syncEpisodeAvailability(item) {
  for (const row of $$('#view [data-episode-row]')) {
    const play = $('.ep-btn', row);
    if (play.dataset.play !== String(item.id)) continue;
    const available = isEpisodeAvailable(item, +play.dataset.s, +play.dataset.e);
    row.classList.toggle('is-missing', !available);
    $('.ep-missing', row).hidden = available;
    $('.ep-play', row).hidden = !available;
  }
  for (const tab of $$('#view [data-season-tab]')) {
    const { available, total } = seasonAvailability(item, +tab.dataset.seasonTab);
    tab.classList.toggle('is-empty', !available);
    $('.season-count', tab).textContent = available < total ? `${available}/${total}` : '';
  }
}

function scoresHtml(item) {
  const rt = item.rt;
  const has = rt?.url && (rt.audience != null || rt.critics != null);
  const part = (v, label) => v == null ? '' : `<span class="rt-score"><b>${v}%</b> ${label}</span>`;
  const refresh = isAirClient ? '' : `<button type="button" class="rt-refresh focusable ${isScoring(item.id) ? 'spinning' : ''}"
    data-refresh-scores="${item.id}" title="${has ? 'Check Rotten Tomatoes again' : 'Look up Rotten Tomatoes scores'}"
    aria-label="Refresh Rotten Tomatoes scores">↻</button>`;
  if (!has) return refresh ? `<div class="rt-scores muted">${rt?.checked ? 'No Rotten Tomatoes scores found' : 'Rotten Tomatoes scores'}${refresh}</div>` : '';
  return `<div class="rt-scores"><a class="rt-link" href="${esc(rt.url)}" target="_blank" rel="noopener"
    title="From Rotten Tomatoes, checked ${esc(new Date(rt.checked).toLocaleDateString())}">
    ${part(rt.audience, 'Popcornmeter')}${part(rt.critics, 'Tomatometer')}</a>${refresh}</div>`;
}

function syncDetailMeta(item) {
  if (!item) return;
  const info = $('#view .hero-detail .hero-info');
  if (!info) return;
  const sub = $('.hero-sub', info);
  if (sub) sub.textContent = item.aiSummary || item.subtitle || '';
  const scores = $('.rt-scores', info);
  const nextScores = scoresHtml(item);
  if (scores && nextScores) scores.outerHTML = nextScores;
  else if (scores && !nextScores) scores.remove();
  else if (!scores && nextScores) $('h1', info)?.insertAdjacentHTML('afterend', nextScores);
}

function scrollActiveSeasonTab() {
  const activeTab = $('#view .season-tab.active');
  if (!activeTab) return;
  const tabs = activeTab.closest('.season-tabs');
  if (!tabs) return;
  const active = activeTab.getBoundingClientRect(), row = tabs.getBoundingClientRect();
  const left = active.left < row.left ? active.left - row.left : Math.max(0, active.right - row.right);
  if (left) tabs.scrollBy({ left, behavior: 'auto' });
}

function detailSeasonsHtml(item) {
  if (item?.type !== 'show') return '';
  const seasons = item.seasons || [];
  const remembered = store.get('lastSeason', {});
  const lastWatched = state.watchLog.find(w => w.itemId === item.id);
  const savedSeason = remembered[item.id];
  const fallback = Number.isInteger(savedSeason) && seasons[savedSeason] ? savedSeason
    : Math.max(0, seasons.findIndex((_, s) => seasonAvailability(item, s).available));
  const defaultSeason = state.view.season ?? lastWatched?.s ?? fallback;
  const selectedSeason = Number.isInteger(+defaultSeason)
    ? Math.min(Math.max(+defaultSeason, 0), Math.max(0, seasons.length - 1)) : fallback;
  const season = seasons[selectedSeason];
  state.view.season = selectedSeason;
  if (seasons.length && remembered[item.id] !== selectedSeason)
    store.set('lastSeason', { ...remembered, [item.id]: selectedSeason });
  return `<div class="detail-body">
    ${seasons.length > 1 ? `<div class="season-tabs" data-navrow role="group" aria-label="Seasons">
      ${seasons.map((_, s) => {
        const { available, total } = seasonAvailability(item, s);
        return `<button type="button" class="season-tab focusable ${s === selectedSeason ? 'active' : ''} ${available ? '' : 'is-empty'}"
          data-season-tab="${s}" aria-pressed="${s === selectedSeason}">
          ${esc(seasonLabel(item, s))}<span class="season-count">${available < total ? `${available}/${total}` : ''}</span>
        </button>`;
      }).join('')}
      ${seasonWatchButton(item, selectedSeason)}
    </div>` : ''}
    <div class="season-block">
      <div class="season-heading" ${seasons.length === 1 ? 'data-navrow' : ''}>
        <div class="season-title">${esc(season?.name || (season ? seasonLabel(item, selectedSeason) : 'Episodes'))}</div>
        ${seasons.length === 1 ? seasonWatchButton(item, selectedSeason) : ''}
      </div>
      <div class="ep-list" data-navrow>
        ${(season?.episodes || []).map((ep, ei) => {
          const available = isEpisodeAvailable(item, selectedSeason, ei);
          const code = episodeCode(item, selectedSeason, ei);
          const meta = [episodeMeta(ep), formatRuntime(ep.runtime)].filter(Boolean).join(' · ');
          return `<div class="ep-row ${available ? '' : 'is-missing'} ${ep.watched ? 'is-watched' : ''}" data-episode-row>
            <button type="button" class="ep-btn focusable" data-play="${esc(item.id)}" data-s="${selectedSeason}" data-e="${ei}">
              <span class="ep-num">${esc(code.split(' · ')[1])}</span>
              <span class="ep-info">
                <div class="ep-title">${esc(ep.title || code)}</div>
                ${meta ? `<div class="ep-sub">${esc(meta)}</div>` : ''}
                <div class="ep-sub ep-missing" ${available ? 'hidden' : ''}>Not in your folders</div>
              </span>
              <span class="ep-play" ${available ? '' : 'hidden'}></span>
              ${lastWatched?.s === selectedSeason && lastWatched?.e === ei ? progressBarHtml(lastWatched, 'ep-progress') : ''}
            </button>
            <button type="button" class="hero-mark ep-mark focusable ${ep.watched ? 'on' : ''}"
              data-episode-watched="${esc(item.id)}" data-s="${selectedSeason}" data-e="${ei}"
              title="Mark watched · Shift-click to mark everything up to here"
              aria-label="${ep.watched ? 'Unmark' : 'Mark'} ${esc(code)} as watched" aria-pressed="${Boolean(ep.watched)}">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12.5l5 5 10-11"/></svg>
            </button>
          </div>`;
        }).join('')}
      </div>
    </div>
  </div>`;
}

function detailHtml(id) {
  const item = state.library.find(i => i.id === id);
  if (!item) { state.view = { name: 'home' }; return homeHtml(); }
  const dates = formatShowDates(item);
  const inContinueWatching = state.watchLog.some(w => w.itemId === item.id);
  const previewEnabled = !state.settings.reduceEffects && hasPreview(item.id);
  const hasDrive = hasDriveSource(item);

  const head = `<section class="hero hero-detail glass">
    <button class="detail-back focusable" data-action="back" title="Back" aria-label="Back">Back <kbd>⎋</kbd></button>
    ${previewEnabled ? `<video class="hero-video-bg" src="${previewUrl(item.id)}"
      autoplay loop muted playsinline data-preview-reveal data-dim-next data-remove-on-error></video>` : ''}
    <div class="hero-backdrop" style="background:${coverSrc(item)
      ? `url('${esc(coverSrc(item))}') center/cover` : gradientFor(item.title)}"></div>
    ${previewEnabled ? `<div class="hero-video-overlay"></div>` : ''}
    <button class="hero-mark ${item.watched ? 'on' : ''} focusable" data-toggle-watched="${item.id}"
      title="${item.watched ? 'Watched — click to unmark' : 'Mark as watched'}"
      aria-label="${item.watched ? 'Watched — click to unmark' : 'Mark as watched'}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12.5l5 5 10-11"/></svg>
    </button>
    <div class="hero-cover card" style="cursor:default">${coverHtml(item)}</div>
    <div class="hero-info">
      <div class="badges">
        <span class="badge">${item.type === 'show' ? 'Series' : 'Film'}</span>
        ${item.genre ? `<span class="badge">${esc(item.genre)}</span>` : ''}
        ${dates ? `<span class="badge">${esc(dates)}</span>` : ''}
        ${item.runtime ? `<span class="badge">${esc(formatRuntime(item.runtime))}</span>` : ''}
        ${item.watched ? '<span class="badge watched">Watched</span>' : ''}
        <span class="badge media-missing" data-missing-local="${esc(item.id)}"
          data-has-drive="${hasDrive}" hidden>File unavailable</span>
      </div>
      <h1>${esc(item.title)}</h1>
      ${scoresHtml(item)}
      <p class="hero-sub">${esc(item.aiSummary || item.subtitle || '')}</p>
      <div class="hero-actions" data-navrow>
        ${item.type === 'movie'
          ? `<button class="pill-btn accent focusable" data-play="${item.id}"
              ${item.localPath && !driveFileId(item.link) ? `data-local-play="${item.id}"` : ''}>${resumeLabel(item, 'Play')}</button>` : ''}
        ${item.type === 'movie' && item.localPath && window.kinoir?.openExternalFile
          ? `<button class="pill-btn focusable" data-open-external="${item.id}">Open in IINA</button>` : ''}
        ${downloadButtonHtml(item)}
        ${inContinueWatching
          ? `<button class="pill-btn focusable" data-clear-watch="${item.id}">Remove from Continue Watching</button>` : ''}
        ${isAirClient ? '' : `<button class="pill-btn focusable" data-relink="${item.id}"
          data-missing-local="${item.id}" data-has-drive="${hasDrive}" hidden>
          ${item.type === 'show' ? 'Review local files' : 'Relink file'}</button>`}
        ${isAirClient ? '' : `<button class="pill-btn focusable" data-more="${item.id}" title="More actions"
          aria-label="More actions">⋯</button>`}
      </div>
    </div>
  </section>`;

  return head + insightsHtml(item) + detailSeasonsHtml(item);
}

/* ---------- Player ---------- */
function episodeLabel(item, s, e) {
  const title = item.seasons?.[s]?.episodes?.[e]?.title;
  return title ? `${episodeCode(item, s, e)} — ${title}` : episodeCode(item, s, e);
}

function playerHtml({ id, s, e, embedded: inWindow }) {
  const item = state.library.find(i => i.id === id);
  if (!item) { state.view = { name: 'home' }; return homeHtml(); }
  let link = item.link, localPath = localPathFor(item, s, e), sub = 'Movie';
  if (item.type === 'show') {
    const ep = item.seasons?.[s]?.episodes?.[e];
    link = ep?.link;
    sub = `${episodeLabel(item, s, e)}${ep?.airdate ? ` · ${formatDate(ep.airdate)}` : ''}`;
  }
  if (!inWindow) {
    if (item.type === 'show') {
      noteEpisodeStarted(item, s ?? 0, e ?? 0);
      saveLibrary();
    }
    rememberWatchPosition(id, s ?? 0, e ?? 0);
  }

  const next = item.type === 'show' && nextEpisode(item, s ?? 0, e ?? 0, isEpisodeAvailable);
  const top = `<div class="player-top glass">
      <button class="pill-btn small focusable" data-action="back">Back <kbd>⎋</kbd></button>
      <span class="pt-title">${esc(item.title)}</span>
      <span class="pt-sub">${esc(sub)}</span>
      ${next ? `<button class="pill-btn small focusable" data-next-episode
        title="Next episode: ${esc(episodeCode(item, next.s, next.e))}" aria-label="Next episode">Next
        <svg class="pt-next" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5l9 7-9 7zM17 5v14"/></svg> <kbd>N</kbd></button>` : ''}
    </div>`;

  if (inWindow) return `<div class="player">${embedded?.ready || embedded?.problem ? '' :
    `<div data-embedded-opening>${top}<div class="player-status" role="status">Opening video…</div></div>`}</div>`;
  if (localPath) {
    return `<div class="player">
      ${top}
      <video id="local-video" class="local-video" controls autoplay playsinline crossorigin="anonymous"></video>
      <div id="player-status" class="player-status"></div>
    </div>`;
  }

  const src = embedUrl(link);
  const valid = driveFileId(link);
  // In the desktop app Google's embedded player asks for a sign-in, so open the
  // file in the browser where the user is already signed in.
  if (valid && window.kinoir?.isElectron) {
    return `<div class="player">
      ${top}
      <div class="empty" style="margin:auto"><div class="big">☁</div>
        <h2>This file isn't on your Mac</h2>
        <p>Google Drive for desktop doesn't have it in a synced folder, so it plays in your browser.</p>
        <div class="hero-actions" style="justify-content:center">
          <a class="pill-btn accent focusable" href="https://drive.google.com/file/d/${esc(valid)}/view"
            target="_blank" rel="noopener">Open in Google Drive</a>
        </div></div>
    </div>`;
  }
  return `<div class="player">
    ${top}
    ${valid
      ? `<iframe src="${esc(src)}" allow="autoplay; fullscreen" allowfullscreen></iframe>`
      : `<div class="empty" style="margin:auto"><div class="big"></div>
          <h2>Nothing to play yet</h2>
          <p>Add a Drive link or a local file for this title.</p></div>`}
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
  host?.insertAdjacentHTML('beforeend', `<div class="up-next glass ${placement}" role="region" aria-label="Up next">
    <div class="un-kicker">Up next${seconds ? ` in <span data-un-count>${Math.ceil(left)}</span>s` : ''}</div>
    <div><div class="un-title">${esc(item.title)}</div><div class="un-episode">${esc(episodeLabel(item, next.s, next.e))}</div></div>
    ${seconds ? `<progress class="un-bar" max="${seconds}" value="${left}" aria-hidden="true"></progress>` : ''}
    <div class="hero-actions" data-navrow>
      <button class="pill-btn small accent focusable" data-next-episode>Play now</button>
      <button class="pill-btn small focusable" data-up-next-cancel>Cancel <kbd>⎋</kbd></button>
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
  if (embedded?.pos > 0) saveWatchPosition(embedded.id, embedded.s, embedded.e, embedded.pos, embedded.dur);
}

let embeddedScreen = false;      // the window went fullscreen for playback and is still on the player

// restore: also leave the fullscreen that playback opened (only when leaving the player).
function stopEmbedded(restore = false) {
  if (!embedded && !(restore && embeddedScreen)) return;
  embeddedRequest++;
  clearTimeout(embedded?.openingTimer);
  $('#view [data-player-recovery]')?.remove();
  flushEmbedded();
  embedded = null;
  if (restore) embeddedScreen = false;
  window.kinoir.stopEmbedded(restore);
}

function drawRecovery(focusRetry = false) {
  const { id, s, e, pip, problem } = embedded;
  const item = state.library.find(i => i.id === id);
  if (!item) return;
  $('#view [data-player-recovery]')?.remove();
  $('#view [data-embedded-opening]')?.remove();
  const title = { opening: 'Still opening the video', buffering: 'Waiting for more video', failed: 'Couldn’t play this file' }[problem];
  const label = item.type === 'show' ? `${item.title} · ${episodeLabel(item, s, e)}` : item.title;
  const host = $(pip ? '#view' : '#view .player');
  host?.insertAdjacentHTML('beforeend', `<section class="player-recovery glass${pip ? ' player-notice-floating' : ''}" data-player-recovery aria-label="Playback recovery">
    <div role="status"><h2>${title}</h2><p>${esc(label)}</p></div>
    ${problem === 'opening' ? '<p>Playback will start when the file is ready.</p>' : ''}
    ${problem === 'buffering' ? '<p>Playback will resume when more data arrives.</p>' : ''}
    <div class="hero-actions" data-navrow>
      <button class="pill-btn small accent focusable" data-recovery-action="retry">Retry</button>
      <button class="pill-btn small focusable" data-recovery-action="external">Open in another player</button>
      <button class="pill-btn small focusable" data-recovery-action="back">${pip ? 'Dismiss' : 'Back'}</button>
    </div></section>`);
  if (focusRetry && !pip && !$('#modal-root .modal'))
    $('#view [data-recovery-action="retry"]')?.focus({ preventScroll: true });
}

function recoverPlayback(action) {
  if (!embedded?.problem) return;
  const { id, s, e, pip, pos } = embedded;
  const item = state.library.find(i => i.id === id);
  if (action === 'retry' && item) { playLocalNative(item, s, e, pip, pos); return; }
  stopEmbedded(true);
  if (!pip) goBack();
  if (action === 'external' && item) playInIina(item, s, e, pip);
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
  player.insertAdjacentHTML('beforeend', `<aside class="sub-panel glass" aria-label="Find subtitles">
    <div class="sp-head"><strong>Find subtitles</strong>
      <button class="pill-btn small focusable" data-sub-close aria-label="Close subtitle search">Close</button></div>
    <form class="sp-form" data-sub-form>
      <input id="sub-query" class="focusable" value="${esc(item.title)}" aria-label="Title to search for" autocomplete="off">
      <select id="sub-lang" class="focusable" aria-label="Subtitle language">
        ${SUB_LANGS.map(([code, name]) => `<option value="${code}" ${code === lang ? 'selected' : ''}>${name}</option>`).join('')}
      </select>
      <button class="pill-btn small accent focusable" type="submit">Search</button>
    </form>
    <div class="sp-status" role="status"></div>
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
  const status = text => { const el = $('#view .sp-status'); if (el) el.textContent = text; };
  status('Searching…');
  $('.sp-results', panel).innerHTML = '';
  const r = await window.kinoir.searchSubtitles({ path: localPathFor(item, s, e), query: $('#sub-query', panel).value.trim(),
    season: ep ? (ep.season ?? s + 1) : '', episode: ep ? (ep.number ?? e + 1) : '', lang }).catch(() => null);
  const list = $('#view .sp-results');
  if (!list) return;                              // panel closed meanwhile
  if (!r?.ok) { status(r?.error || 'Search failed — check your connection.'); return; }
  status(r.results.length ? `${r.results.length} found — pick one to load it` : 'Nothing found. Try a shorter title or another language.');
  list._results = r.results;
  list.innerHTML = r.results.map((sub, i) => `<button class="sp-result focusable" data-sub-pick="${i}">
    <span class="sp-name">${esc(sub.name)}</span>
    <span class="sp-meta">${sub.exact ? '<b class="sp-exact">Exact match</b> · ' : ''}${esc(sub.language)} ·
      ${sub.downloads.toLocaleString()} downloads${sub.hearingImpaired ? ' · SDH' : ''}</span>
  </button>`).join('');
}

async function pickSubtitle(index) {
  const sub = $('#view .sp-results')?._results?.[index];
  if (!sub || !embedded) return;
  const item = state.library.find(i => i.id === embedded.id);
  const status = $('#view .sp-status');
  status.textContent = 'Downloading…';
  const r = await window.kinoir.loadSubtitle({ path: localPathFor(item, embedded.s, embedded.e),
    link: sub.link, encoding: sub.encoding, lang: sub.lang }).catch(() => null);
  if (r?.ok) { closeSubPanel(); toast('Subtitles loaded'); }
  else if ($('#view .sp-status')) $('#view .sp-status').textContent = r?.error || 'Download failed.';
}

window.kinoir?.onEmbeddedEvent?.(ev => {
  if (!embedded || ev.requestId !== embedded.requestId || embedded.problem === 'failed') return;
  const { id, s, e, pip } = embedded;
  if (ev.type === 'loaded' || ev.type === 'resumed') {
    clearTimeout(embedded.openingTimer);
    embedded.ready = true;
    embedded.problem = null;
    $('#view [data-player-recovery]')?.remove();
    $('#view [data-embedded-opening]')?.remove();
    return;
  }
  if (ev.type === 'stalled' || ev.type === 'error') {
    closeSubPanel();
    clearTimeout(embedded.openingTimer);
    embedded.problem = ev.type === 'error' ? 'failed' : 'buffering';
    if (ev.type === 'error') { flushEmbedded(); window.kinoir.stopEmbedded(false); }
    drawRecovery(true);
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
    if (Date.now() - embedded.saved > 5000) { embedded.saved = Date.now(); flushEmbedded(); }
  } else if (ev.type === 'duration') embedded.dur = ev.value;
  else if (ev.type === 'back' || ev.type === 'closed') goBack();
  else if (ev.type === 'next') playNextEpisode(embedded);
  else if (ev.type === 'episode' && Number.isSafeInteger(ev.s) && Number.isSafeInteger(ev.e)
    && ev.s >= 0 && ev.e >= 0 && (ev.s !== s || ev.e !== e)) playEpisode(id, ev.s, ev.e, pip);
  else if (ev.type === 'eof') {                 // hide the video, then offer the next episode
    embedded.pos = 0;
    clearTimeout(embedded.openingTimer);
    $('#view [data-player-recovery]')?.remove();
    if (pip) stopEmbedded(true);
    else { embedded = null; window.kinoir.hideEmbedded(); }
    showUpNext(id, s, e, pip);
    if (!upNext && !pip) goBack();
  }
});

// Local files in the desktop app: mpv inside the window, else IINA, else the in-app player.
async function playLocalNative(item, s = 0, e = 0, pip = Boolean(state.settings.alwaysPip), retryFrom) {
  const requestId = ++embeddedRequest;
  clearUpNext();
  clearTimeout(embedded?.openingTimer);
  flushEmbedded();
  embedded = null;                 // ignore the old video's events while the new one starts
  const p = localPathFor(item, s, e);
  if (item.type === 'show') {
    noteEpisodeStarted(item, s, e);
    saveLibrary();
    syncEpisodeWatched(item);
  }
  rememberWatchPosition(item.id, s, e);
  if (window.kinoir.playEmbedded) {
    const start = retryFrom ?? resumeSeconds(state.watchLog.find(w => w.itemId === item.id), s, e);
    const hasNext = item.type === 'show' && Boolean(nextEpisode(item, s, e, isEpisodeAvailable));
    const pending = embedded = { id: item.id, s, e, pos: start, dur: 0, saved: Date.now(), pip, requestId, ready: false };
    pending.openingTimer = setTimeout(() => {
      if (embedded !== pending || pending.ready || pending.problem) return;
      pending.problem = 'opening';
      drawRecovery(true);
    }, PLAYBACK_STALL_MS);
    embeddedScreen = true;
    if (!pip) state.view = { name: 'player', id: item.id, s, e, embedded: true };
    render();
    const episode = item.type === 'show' ? episodeLabel(item, s, e) : '';
    const series = item.type === 'show' ? { s, e, seasons: (item.seasons || []).map((season, si) => ({
      name: season.name || `Season ${si + 1}`,
      episodes: (season.episodes || []).map((_, ei) => isEpisodeAvailable(item, si, ei) ? episodeLabel(item, si, ei) : null)
    })) } : null;
    const r = await window.kinoir.playEmbedded(p, item.title, start, pip, hasNext, requestId, episode, series).catch(() => null);
    if (requestId !== embeddedRequest || embedded !== pending || pending.problem === 'failed' || r?.ok) return;
    stopEmbedded(true);        // don't leave the old video orphaned
    if (r?.cancelled) return;
  }
  playInIina(item, s, e, pip);
}

const nativeLabel = (item, s, e) =>
  item.type === 'show' ? `${item.title} — ${episodeCode(item, s, e, '')}` : item.title;

function playInIina(item, s = 0, e = 0, pip = Boolean(state.settings.alwaysPip)) {
  const request = embeddedRequest;
  const origin = state.view;
  const p = localPathFor(item, s, e);
  const label = nativeLabel(item, s, e);
  // Collect remaining episode paths in the season for auto-advance (⏭ in mpv)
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
      toast('Native player unavailable — playing in-app');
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
    toast('Not in your folders — add the file or a Drive link');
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
  const fallback = playablePosition(item) || { s: 0, e: 0 };
  const log = state.watchLog.find(w => w.itemId === id);
  if (item.type === 'show') {
    const canResume = log && isEpisodeAvailable(item, log.s, log.e);
    playEpisode(id, canResume ? log.s : fallback.s, canResume ? log.e : fallback.e);
    return;
  }
  if (!localPathFor(item, 0, 0) && !driveFileId(item.link)) {
    toast('That movie file is unavailable — relink it to play.');
    return;
  }
  clearUpNext();
  if (useNativePlayer(item, 0, 0)) { playLocalNative(item, 0, 0); return; }
  state.view = { name: 'player', id, s: 0, e: 0 };
  render();
}

export function goBack() {
  state.view = state.view.name === 'player'
    ? { name: 'detail', id: state.view.id }
    : { name: 'home' };
  render();
}

/* ---------- Event wiring for the current view ---------- */
function bindView() {
  $('#view').onsubmit = e => {
    if (!e.target.matches('[data-sub-form]')) return;
    e.preventDefault();
    searchSubtitles();
  };
  $('#view').onchange = e => {
    if (e.target.id !== 'hf-sort') return;
    homeFilter.sort = e.target.value;
    store.set('homeFilter', homeFilter);
    render();
  };
  $('#view').onclick = e => {
    const open = e.target.closest('[data-open]');
    if (open) { state.view = { name: 'detail', id: open.dataset.open }; render(); return; }

    const seasonTab = e.target.closest('[data-season-tab]');
    if (seasonTab) {
      state.view.season = +seasonTab.dataset.seasonTab;
      const item = state.library.find(i => i.id === state.view.id);
      const body = $('#view .detail-body');
      if (item && body) {
        body.outerHTML = detailSeasonsHtml(item);
        scrollActiveSeasonTab();
        $('#view .season-tab.active')?.focus({ preventScroll: true });
      } else render();
      return;
    }
    const episodeTick = e.target.closest('[data-episode-watched]');
    if (episodeTick) {
      const item = state.library.find(i => i.id === episodeTick.dataset.episodeWatched);
      if (item) {
        const s = +episodeTick.dataset.s, ep = +episodeTick.dataset.e;
        if (e.shiftKey || e.altKey) markWatchedThrough(item, s, ep);
        else setEpisodeWatched(item, s, ep, !isEpisodeWatched(item, s, ep));
        syncEpisodeWatched(item);
      }
      return;
    }
    const seasonTick = e.target.closest('[data-season-watched]');
    if (seasonTick) {
      const item = state.library.find(i => i.id === seasonTick.dataset.seasonWatched);
      if (item) {
        const s = +seasonTick.dataset.s;
        setSeasonWatched(item, s, !item.seasons[s].episodes.every(ep => ep.watched));
        syncEpisodeWatched(item);
      }
      return;
    }

    const play = e.target.closest('[data-play]');
    if (play) {
      const item = state.library.find(i => i.id === play.dataset.play);
      if (item?.type === 'show') {
        playEpisode(item.id, +(play.dataset.s ?? 0), +(play.dataset.e ?? 0));
        return;
      }
      if (useNativePlayer(item, 0, 0)) { playLocalNative(item, 0, 0); return; }
      state.view = { name: 'player', id: play.dataset.play,
        s: +(play.dataset.s ?? 0), e: +(play.dataset.e ?? 0) };
      render(); return;
    }
    const openExt = e.target.closest('[data-open-external]');
    if (openExt) {
      const item = state.library.find(i => i.id === openExt.dataset.openExternal);
      const p = localPathFor(item, 0, 0);
      if (p && window.kinoir?.openExternalFile) {
        window.kinoir.openExternalFile(p);
        toast('Opening in IINA…');
      }
      return;
    }
    const rescore = e.target.closest('[data-refresh-scores]');
    if (rescore) {
      const item = state.library.find(i => i.id === rescore.dataset.refreshScores);
      rescore.classList.add('spinning');
      refreshScores(item).then(changed => {
        rescore.classList.remove('spinning');
        if (state.view.name === 'detail' && state.view.id === item?.id) syncDetailMeta(item);
        if (!changed) toast('Could not reach Rotten Tomatoes — check the AI provider in Settings');
      });
      return;
    }
    const featured = e.target.closest('[data-play-featured]');
    if (featured) { playItem(featured.dataset.playFeatured); return; }
    if (e.target.closest('[data-hero-prev]')) { moveHero(-1); return; }
    if (e.target.closest('[data-hero-next]')) { moveHero(1); return; }
    if (e.target.closest('[data-hero-refresh]')) { refreshHeroPool(true); return; }
    const hf = e.target.closest('[data-hf-type], [data-hf-toggle], [data-hf-grid], [data-hf-clear]');
    if (hf) {
      const d = hf.dataset;
      if (d.hfType) homeFilter.type = d.hfType;
      if (d.hfToggle) homeFilter[d.hfToggle] = !homeFilter[d.hfToggle];
      if (d.hfGrid) homeFilter.grid = d.hfGrid === 'true';
      if (d.hfGrid === 'false') homeFilter.sort = 'default';     // back to shelves
      if ('hfClear' in d) Object.assign(homeFilter, { type: 'all', unwatched: false });
      store.set('homeFilter', homeFilter);
      render();
      return;
    }
    if (e.target.closest('[data-sub-close]')) { closeSubPanel(); return; }
    const subPick = e.target.closest('[data-sub-pick]');
    if (subPick) { pickSubtitle(+subPick.dataset.subPick); return; }
    if (e.target.closest('[data-next-episode]')) { playNextEpisode(); return; }
    if (e.target.closest('[data-up-next-cancel]')) { dismissPlayerOverlay(); return; }
    const recovery = e.target.closest('[data-recovery-action]');
    if (recovery) { recoverPlayback(recovery.dataset.recoveryAction); return; }
    const clearWatch = e.target.closest('[data-clear-watch]');
    if (clearWatch) {
      const item = state.library.find(i => i.id === clearWatch.dataset.clearWatch);
      if (removeFromContinueWatching(clearWatch.dataset.clearWatch)) {
        render();
        toast(`Removed “${item?.title || 'title'}” from Continue Watching`);
      }
      return;
    }
    const markWatched = e.target.closest('[data-toggle-watched]');
    if (markWatched) {
      const item = state.library.find(i => i.id === markWatched.dataset.toggleWatched);
      if (item) {
        item.watched = !item.watched;
        const clearedCw = item.type === 'movie' && item.watched && removeFromContinueWatching(item.id);
        saveLibrary();
        if (state.view.name === 'detail' && state.view.id === item.id && !clearedCw) {
          markWatched.classList.toggle('on', item.watched);
          const label = item.watched ? 'Watched — click to unmark' : 'Mark as watched';
          markWatched.title = label;
          markWatched.setAttribute('aria-label', label);
          const badges = $('#view .hero-info .badges');
          const existingBadge = badges?.querySelector('.badge.watched');
          if (item.watched && badges && !existingBadge) {
            const missingBadge = badges.querySelector('[data-missing-local]');
            const span = document.createElement('span');
            span.className = 'badge watched';
            span.textContent = 'Watched';
            if (missingBadge) missingBadge.before(span);
            else badges.appendChild(span);
          } else if (!item.watched && existingBadge) {
            existingBadge.remove();
          }
        } else render();
        toast(item.watched ? `Marked “${item.title}” as watched ✓` : `Removed “${item.title}” from watched`);
      }
      return;
    }
    const more = e.target.closest('[data-more]');
    if (more) {
      openMoreMenu(more, state.library.find(i => i.id === more.dataset.more));
      return;
    }
    const edit = e.target.closest('[data-edit]');
    if (edit) { openAddModal(edit.dataset.edit); return; }

    const del = e.target.closest('[data-delete]');
    if (del) {
      const item = state.library.find(i => i.id === del.dataset.delete);
      if (confirm(`Delete “${item.title}” from your library?`)) {
        state.library = state.library.filter(i => i.id !== item.id);
        state.watchLog = state.watchLog.filter(w => w.itemId !== item.id);
        saveLibrary(); store.set('watchLog', state.watchLog);
        state.view = { name: 'home' }; render(); toast('Deleted');
      }
      return;
    }
    const relink = e.target.closest('[data-relink]');
    if (relink) { openAddModal(relink.dataset.relink); return; }
    const scroll = e.target.closest('[data-scroll]');
    if (scroll) {
      const row = $('.row', scroll.closest('.row-wrap'));
      const { cardStep, cardsPerPage } = shelfMetrics(row);
      const direction = Math.sign(+scroll.dataset.scroll);
      const maxLeft = Math.max(0, row.scrollWidth - row.clientWidth);
      if (!maxLeft) return;
      const behavior = state.settings.reduceEffects ||
        matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';

      // Wrap at either edge so the controls never lead to a dead end.
      if (direction < 0 && row.scrollLeft <= cardStep / 2) {
        row.scrollTo({ left: maxLeft, behavior });
        return;
      }
      if (direction > 0 && row.scrollLeft >= maxLeft - cardStep / 2) {
        row.scrollTo({ left: 0, behavior });
        return;
      }

      row.scrollBy({
        left: direction * cardStep * (cardsPerPage + 1),
        behavior
      });
      return;
    }
    const action = e.target.closest('[data-action]');
    if (action) {
      const a = action.dataset.action;
      if (a === 'back') goBack();
      if (a === 'add') openAddModal();
      if (a === 'scan') loadFromFolder(false);
      if (a === 'import') importLibraryFile();
    }
  };

  scrollActiveSeasonTab();
}
