/* ================= Dialogs: preview, welcome, add and edit; and reading a library file ================= */
import { state, isAirClient, store, saveLibrary, saveSettings, uid } from './state.js';
import { $, $$, choices, esc, icon, toast } from './dom.js';
import { managedCover } from './artwork.js';
import { movieWarning, exactTitleKey as titleKey, releaseYear, mediaTitleKey, splitTitle } from './titlematch.js';
import { coverFromFile } from './covers.js';
import { folderName, formatShowDates, plural } from './format.js';
import { lookupShow, tvmazeShow, tvmazeEpisodes, wikiSummary, lookupMovie, withTimeout } from './metadata.js';
import { render } from './views.js';
import { focusFirst } from './nav.js';
import { openSettings } from './settings.js';
import { loadPreviewManifest, previewUrl } from './previews.js';
import { scheduleLocalAvailabilityRefresh } from './local-media.js';

let onModalClose = null;
export function closeModal() {
  const cleanup = onModalClose;
  onModalClose = null;
  $('#modal-root').replaceChildren();
  cleanup?.();
  focusFirst();
}
export function modalOpen() { return !!$('#modal-root').firstElementChild; }

export async function openPreview(button) {
  const item = state.library.find(i => i.id === button.dataset.preview);
  if (!item || modalOpen()) return;
  $('#modal-root').innerHTML = `<div class="modal-overlay preview-overlay" data-overlay>
    <section class="preview-screen" role="dialog" aria-modal="true" aria-labelledby="preview-title">
      <header><h2 id="preview-title">${esc(item.title)}</h2>
        <button data-action="close-modal" aria-label="Close preview">${icon('x')}</button></header>
      <div class="preview-frame">
        <p role="status">Getting the preview ready</p>
        <video id="preview-player" controls playsinline hidden></video>
      </div>
    </section>
  </div>`;
  const video = $('#preview-player'), status = $('.preview-screen [role=status]');
  onModalClose = () => {
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (button.isConnected) requestAnimationFrame(() => button.focus({preventScroll:true}));
  };
  $('.preview-screen button').focus();
  video.onloadeddata = () => {
    status.hidden = true;
    video.hidden = false;
    if (!document.hidden) video.play().catch(() => {});
  };
  video.onerror = () => {
    video.hidden = true;
    status.hidden = false;
    status.textContent = 'This preview cannot be played. Is the preview folder reachable?';
  };
  try {
    const src = await previewUrl(item.id);
    if (video.isConnected) video.src = src;
  } catch {
    status.textContent = 'There is no preview yet. Kinoir could not reach the video or the preview folder.';
  }
}

/* ---------- First-run welcome ---------- */
export function openWelcome() {
  if (modalOpen()) return;
  $('#modal-root').innerHTML = `<div class="modal-overlay" data-overlay>
    <section class="modal" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
      <div class="modal-head"><h2 id="welcome-title">Welcome to Kinoir</h2></div>
      <div class="modal-body"><p>Choose the folders your films and shows are in. Kinoir finds the titles, the artwork and the episodes.
        The library itself stays on this Mac, and taking a title out never deletes your file.</p></div>
      <div class="modal-foot">
        <button class="btn" id="welcome-later">Look around first</button>
        <button class="btn primary" id="welcome-settings">Choose folders</button>
      </div>
    </section>
  </div>`;
  const finish = openSetup => {
    state.settings.onboardingVersion = 1;
    saveSettings();
    closeModal();
    if (openSetup) openSettings();
  };
  $('#welcome-later').addEventListener('click', () => finish(false));
  $('#welcome-settings').addEventListener('click', () => finish(true));
  $('#welcome-settings').focus();
}

/* ---------- Add / Edit ---------- */
function epEditorHtml(ep = {}, seasonNum = '', epNum = '') {
  const number = ep.number ?? epNum;
  return `<fieldset class="ep-editor fields" data-tvmaze-id="${esc(ep.tvmazeId || '')}"
    data-season="${esc(ep.season ?? seasonNum)}" data-number="${esc(number)}"
    data-image="${esc(ep.image || '')}" data-runtime="${esc(ep.runtime || '')}"
    data-local-path="${esc(ep.localPath || '')}">
    <legend>Episode ${esc(number)}</legend>
    <button type="button" class="icon-btn" data-remove-ep aria-label="Remove episode ${esc(number)}">${icon('x')}</button>
    <label>Title <input class="f-ep-title" value="${esc(ep.title || '')}"></label>
    <label>First shown <input type="date" class="f-ep-airdate" value="${esc(ep.airdate || '')}"></label>
    <label class="wide">Story <textarea rows="2" class="f-ep-sub">${esc(ep.subtitle || '')}</textarea></label>
    <label class="wide">Google Drive link <input class="f-ep-link" value="${esc(ep.link || '')}"></label>
  </fieldset>`;
}
function seasonEditorHtml(season = {}, idx = 0, open = false) {
  const episodes = season.episodes?.length ? season.episodes : [{}], name = season.name || `Season ${idx + 1}`;
  return `<details class="season-editor" ${open ? 'open' : ''}>
    <summary><b>${esc(name)}</b><small>${plural(episodes.length, 'episode')}</small></summary>
    <div class="fields"><label>Season name <input class="f-season-name" value="${esc(name)}"></label></div>
    <div class="ep-editors">${episodes.map((ep, ei) => epEditorHtml(ep, idx + 1, ei + 1)).join('')}</div>
    <div class="actions"><button type="button" class="btn" data-add-ep>Add an episode</button>
      <button type="button" class="btn" data-remove-season>Remove this season</button></div>
  </details>`;
}

function episodeKey(ep, fallbackSeason, fallbackNumber) {
  const season = ep.season ?? fallbackSeason;
  const number = ep.number ?? fallbackNumber;
  return `${season}:${number}`;
}

function tvmazeShowRef(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const fromUrl = raw.match(/tvmaze\.com\/shows\/(\d+)/i) ||
    raw.match(/api\.tvmaze\.com\/shows\/(\d+)/i);
  if (fromUrl) return fromUrl[1];
  return /^\d+$/.test(raw) ? raw : '';
}

function wikiPageRef(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const fromUrl = raw.match(/wikipedia\.org\/wiki\/([^?#]+)/i);
  if (fromUrl) return decodeURIComponent(fromUrl[1]).replace(/_/g, ' ');
  if (/^https?:\/\//i.test(raw)) return '';
  return raw;
}

function seasonNumberFromEditor(se, fallback) {
  const name = $('.f-season-name', se)?.value.trim() || '';
  if (/specials?/i.test(name)) return 0;
  const m = name.match(/\d+/);
  return m ? +m[0] : fallback;
}

function currentEpisodeLookups(form) {
  const byId = new Map(), byNumber = new Map(), byTitle = new Map();
  $$('.season-editor', form).forEach((se, si) => {
    const fallbackSeason = seasonNumberFromEditor(se, si + 1);
    $$('.ep-editor', se).forEach((ee, ei) => {
      const ep = {
        localPath: ee.dataset.localPath || '',
        tvmazeId: ee.dataset.tvmazeId || '',
        season: ee.dataset.season || fallbackSeason,
        number: ee.dataset.number || (ei + 1),
        title: $('.f-ep-title', ee).value.trim(),
        airdate: $('.f-ep-airdate', ee).value.trim(),
        subtitle: $('.f-ep-sub', ee).value.trim(),
        link: $('.f-ep-link', ee).value.trim()
      };
      if (ep.tvmazeId) byId.set(String(ep.tvmazeId), ep);
      byNumber.set(episodeKey(ep, si + 1, ei + 1), ep);
      const tk = titleKey(ep.title);
      if (tk) byTitle.set(tk, ep);
    });
  });
  return { byId, byNumber, byTitle };
}

function mergeEpisodeLinks(seasons, lookups) {
  let keptLinks = 0;
  for (const season of seasons) {
    for (const ep of season.episodes || []) {
      const match = (ep.tvmazeId && lookups.byId.get(String(ep.tvmazeId))) ||
        lookups.byNumber.get(episodeKey(ep, ep.season, ep.number)) ||
        lookups.byTitle.get(titleKey(ep.title));
      if (!match || (match.tvmazeId && ep.tvmazeId && String(match.tvmazeId) !== String(ep.tvmazeId))) continue;
      for (const field of ['title', 'subtitle', 'airdate', 'localPath']) {
        if (match[field]) ep[field] = match[field];
      }
      if (match.link) {
        ep.link = match.link;
        keptLinks++;
      }
    }
  }
  return keptLinks;
}

export function openAddModal(editId = null, review = null) {
  const item = editId ? state.library.find(i => i.id === editId) : review?.draft;
  if (review) onModalClose = review.restore;
  const type = item?.type || 'movie';
  const currentTvmazeId = item?.tvmazeId || '';
  const currentWikiTitle = item?.wikiTitle || '';
  const warning = item && movieWarning(item);
  let matchedMovie;
  let automaticCover = !item?.customCover && managedCover(item?.cover) ? item?.cover : '';
  const fileLabel = path => {
    const { name, place } = folderName(path || '');
    return path ? `${name}, ${place}` : 'None yet';
  };
  const text = (id, label, value, more = '') => `<label ${more}><span id="${id}-label">${label}</span> <input id="${id}" value="${esc(value || '')}"></label>`;
  $('#modal-root').innerHTML = `<div class="modal-overlay" data-overlay>
    <form class="modal" id="add-form">
      <div class="modal-head"><h2>${review ? 'Check this title' : item ? 'Edit' : 'Add a title'}</h2>
        ${review ? '' : choices('type', 'Kind', [['movie', 'Film'], ['show', 'Show']], type)}</div>
      <div class="modal-body">
        <div class="fields">
          <label>Title <input id="f-title" required value="${esc(item?.title || '')}"></label>
          ${text('f-dates', type === 'show' ? 'Years' : 'Year', formatShowDates(item) || item?.year)}
          <div class="actions wide"><button type="button" class="btn" id="btn-autofill">Fill in from the web</button></div>
          ${text('f-genre', 'Genre', item?.genre)}
          ${text('f-by', type === 'show' ? 'Created by' : 'Directed by', type === 'show' ? item?.creator : item?.director)}
          ${text('f-cast', 'Starring', Array.isArray(item?.cast) ? item.cast.join(', ') : item?.cast, 'class="wide"')}
          <label class="wide">Description <textarea id="f-subtitle" rows="3">${esc(item?.subtitle || '')}</textarea></label>
          ${text('f-cover', 'Poster, as a web address', item?.cover?.startsWith('data:') ? '' : item?.cover)}
          <div><span>Or from this Mac</span><div class="actions"><button type="button" class="btn" id="btn-upload-cover">Choose a picture</button>
            <small id="cover-status">${item?.cover?.startsWith('data:') ? 'Your own picture is in use' : ''}</small></div>
            <input type="file" id="f-cover-file" accept="image/*" hidden></div>
          ${text('f-backdrop', 'Wide picture, as a web address', item?.backdrop, 'class="wide"')}
        </div>
        <div id="movie-fields" class="fields" ${type === 'show' ? 'hidden' : ''}>
          <div class="wide"><span>Video file</span><div class="actions"><button type="button" class="btn" id="btn-pick-local">Choose a file</button>
            <small id="local-status">${esc(fileLabel(item?.localPath))}</small>
            ${item?.localPath ? '<button type="button" class="btn" id="btn-clear-local">Remove</button>' : ''}</div></div>
          ${text('f-link', 'Google Drive link', item?.link, 'class="wide"')}
          <label class="wide">Wikipedia page <input id="f-wiki" value="${esc(currentWikiTitle)}">
            <small>For when the web search finds the wrong film. Paste the address of the right page, then fill in again.</small></label>
        </div>
        <div id="show-fields" ${type === 'movie' ? 'hidden' : ''}>
          <div class="fields"><label class="wide">TVmaze page <input id="f-tvmaze" value="${esc(currentTvmazeId)}">
            <small>For when the web search finds the wrong show. Paste the address of the right page on tvmaze.com, then fill in again.</small></label></div>
          <div id="season-editors">${(item?.seasons?.length ? item.seasons : [{}])
            .map((s, i) => seasonEditorHtml(s, i, !item?.seasons?.length)).join('')}</div>
          <button type="button" class="btn" id="add-season">Add a season</button>
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-action="close-modal">Cancel</button>
        <button type="submit" class="btn primary">${review ? 'Use this' : item ? 'Save' : 'Add'}</button>
      </div>
    </form>
  </div>`;

  const form = $('#add-form');
  let curType = type;

  form.addEventListener('click', e => {
    const t = e.target.closest('[data-type]');
    if (t) {
      curType = t.dataset.type;
      $('#f-by-label').textContent = curType === 'show' ? 'Created by' : 'Directed by';
      $('#f-dates-label').textContent = curType === 'show' ? 'Years' : 'Year';
      $$('[data-type]', form).forEach(b => b.setAttribute('aria-pressed', b === t));
      $('#movie-fields').hidden = curType === 'show';
      $('#show-fields').hidden = curType === 'movie';
    }
    if (e.target.closest('#add-season')) {
      const wrap = $('#season-editors');
      wrap.insertAdjacentHTML('beforeend', seasonEditorHtml({}, wrap.children.length, true));
    }
    if (e.target.closest('[data-add-ep]')) {
      const se = e.target.closest('.season-editor');
      const wrap = se.querySelector('.ep-editors');
      const si = $$('.season-editor', form).indexOf(se);
      const seasonNum = seasonNumberFromEditor(se, si + 1);
      wrap.insertAdjacentHTML('beforeend', epEditorHtml({}, seasonNum, wrap.children.length + 1));
    }
    if (e.target.closest('[data-remove-ep]')) e.target.closest('.ep-editor').remove();
    if (e.target.closest('[data-remove-season]')) e.target.closest('.season-editor').remove();
  });

  let pendingCover, pendingOriginal;
  const keepUploaded = item?.cover?.startsWith('data:') ? item.cover : null;

  let localPath = item?.localPath || '';
  $('#btn-pick-local').addEventListener('click', async () => {
    const picked = await window.kinoir.pickVideoFile();
    if (picked) { localPath = picked; $('#local-status').textContent = fileLabel(picked); }
  });
  $('#btn-clear-local')?.addEventListener('click', e => {
    localPath = '';
    $('#local-status').textContent = fileLabel('');
    e.target.remove();
  });

  $('#btn-upload-cover').addEventListener('click', () => $('#f-cover-file').click());
  $('#f-cover-file').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      pendingCover = await coverFromFile(file);
      pendingOriginal = null;
      if (!isAirClient && file.size <= 16 * 1024 * 1024) {
        const res = await fetch('/api/artwork/upload',{method:'POST',body:file}).catch(() => null);
        if (res?.ok) pendingOriginal = await res.json();
      }
      if (!form.isConnected) return;
      $('#cover-status').textContent = pendingOriginal
        ? `${file.name}, ${pendingOriginal.width} by ${pendingOriginal.height}` : `${file.name}, a small copy`;
    } catch { toast('That picture could not be read'); }
  });

  $('#btn-autofill').addEventListener('click', async () => {
    const q = $('#f-title').value.trim();
    const tvmazeInput = curType === 'show' ? $('#f-tvmaze').value.trim() : '';
    const exactTvmazeId = curType === 'show' ? tvmazeShowRef(tvmazeInput) : '';
    const wikiInput = curType === 'movie' ? $('#f-wiki').value.trim() : '';
    const exactWikiTitle = curType === 'movie' ? wikiPageRef(wikiInput) : '';
    if (curType === 'show' && tvmazeInput && !exactTvmazeId) {
      toast('That is not the address of a show on tvmaze.com');
      $('#f-tvmaze').focus();
      return;
    }
    if (curType === 'movie' && wikiInput && !exactWikiTitle) {
      toast('That is not the address of a Wikipedia page');
      $('#f-wiki').focus();
      return;
    }
    if (!q && !exactTvmazeId && !exactWikiTitle) {
      toast('Type a title first');
      $('#f-title').focus();
      return;
    }
    const btn = $('#btn-autofill');
    btn.disabled = true;
    btn.textContent = 'Searching the web';
    try {
      const year = splitTitle(q).year || releaseYear({dates:$('#f-dates').value});
      const usePage = exactWikiTitle && !(warning && exactWikiTitle === currentWikiTitle && q);
      const lookup = curType === 'show'
        ? (exactTvmazeId ? tvmazeShow(exactTvmazeId) : lookupShow(q,year))
        : (usePage ? wikiSummary(exactWikiTitle) : lookupMovie(q,year,item?.runtime));
      const info = await withTimeout(lookup, 8000);
      if (!form.isConnected) return;
      if (!info) throw new Error('No clear match');
      if (curType === 'show') $('#f-tvmaze').value = String(info.id);
      else {
        matchedMovie = info;
        $('#f-wiki').value = info.wikiTitle || '';
        if (info.year) $('#f-dates').value = info.year;
      }
      if (info.title && (!q || warning || mediaTitleKey(q) === mediaTitleKey(info.title)))
        $('#f-title').value = info.title;
      if (info.genres?.length && (!$('#f-genre').value || (warning && $('#f-genre').value === item.genre)))
        $('#f-genre').value = info.genres.slice(0, 2).join(', ');
      if (info.summary && (!$('#f-subtitle').value || (warning && $('#f-subtitle').value === item.subtitle)))
        $('#f-subtitle').value = info.summary;
      if (curType === 'show' && formatShowDates(info))
        $('#f-dates').value = formatShowDates(info);
      const previous = $('#f-cover').value.trim();
      if (info.image && (!previous || previous === automaticCover) && !pendingCover && !keepUploaded) {
        automaticCover = info.image;
        $('#f-cover').value = info.image;
      }

      let epCount = 0;
      if (curType === 'show' && info.id) {           // fill every episode title too
        const seasons = await withTimeout(tvmazeEpisodes(info.id), 8000);
        if (!form.isConnected) return;
        if (seasons.length) {
          const oldCount = $$('.ep-editor', form).length;
          const keptLinks = mergeEpisodeLinks(seasons, currentEpisodeLookups(form));
          seasons.forEach(s => s.episodes.forEach(() => epCount++));
          $('#season-editors').innerHTML =
            seasons.map((s, i) => seasonEditorHtml(s, i)).join('');
          const addedCount = Math.max(0, epCount - oldCount);
          toast(`Filled in ${plural(epCount, 'episode')}${addedCount ? `, ${addedCount} of them new` : ''}${keptLinks ? `. ${plural(keptLinks, 'Drive link')} kept` : ''}`);
        } else {
          toast('The show is filled in. Its episodes are not listed yet.');
        }
      } else {
        toast('Filled in');
      }
    } catch { toast('No clear match. Add the year, or paste the exact page below.'); }
    btn.disabled = false;
    btn.textContent = 'Fill in from the web';
  });

  form.addEventListener('submit', e => {
    e.preventDefault();
    const coverUrl = $('#f-cover').value.trim();
    const data = {
      id: item?.id || uid(),
      type: curType,
      title: $('#f-title').value.trim(),
      genre: $('#f-genre').value.trim(),
      subtitle: $('#f-subtitle').value.trim(),
      dates: $('#f-dates').value.trim(),
      backdrop: $('#f-backdrop').value.trim(),
      [curType === 'show' ? 'creator' : 'director']: $('#f-by').value.trim(),
      cast: $('#f-cast').value.split(',').map(name => name.trim()).filter(Boolean),
      cover: pendingCover || coverUrl || keepUploaded || '',
      customCover: Boolean(pendingCover || (coverUrl ? coverUrl !== automaticCover : keepUploaded)),
      hdCover: pendingCover ? pendingOriginal : (keepUploaded && !coverUrl ? item.hdCover : undefined),
      added: item?.added || Date.now()
    };
    if (!data.title) return;
    if (curType === 'movie') {
      data.wikiTitle = wikiPageRef($('#f-wiki').value) || '';
      const film = matchedMovie || item;
      data.imdbId = film?.imdbId && !data.wikiTitle && mediaTitleKey(data.title) === mediaTitleKey(film.title)
        && (!releaseYear(film) || !data.dates || releaseYear(film) === releaseYear(data)) ? film.imdbId : '';
      data.link = $('#f-link').value.trim();
      if (localPath) data.localPath = localPath;
    } else {
      data.tvmazeId = tvmazeShowRef($('#f-tvmaze').value) || '';
      data.seasons = $$('.season-editor', form).map((se, si) => {
        const fallbackSeason = seasonNumberFromEditor(se, si + 1);
        return {
          name: $('.f-season-name', se).value.trim(),
          episodes: $$('.ep-editor', se).map((ee, ei) => {
            const sNum = ee.dataset.season !== '' ? Number(ee.dataset.season) : fallbackSeason;
            const eNum = ee.dataset.number !== '' ? Number(ee.dataset.number) : (ei + 1);
            return {
              tvmazeId: ee.dataset.tvmazeId || '',
              ...(ee.dataset.image ? { image: ee.dataset.image } : {}),
              ...(ee.dataset.runtime ? { runtime: +ee.dataset.runtime } : {}),
              season: Number.isFinite(sNum) ? sNum : fallbackSeason,
              number: Number.isFinite(eNum) ? eNum : (ei + 1),
              title: $('.f-ep-title', ee).value.trim(),
              airdate: $('.f-ep-airdate', ee).value.trim(),
              subtitle: $('.f-ep-sub', ee).value.trim(),
              link: $('.f-ep-link', ee).value.trim(),
              localPath: ee.dataset.localPath || ''
            };
          }).filter(ep => ep.title || ep.link || ep.localPath)
        };
      }).filter(s => s.episodes.length);
    }
    // keep fields the form doesn't edit (AI summary, scores, watched ticks, runtimes…)
    if (item) {
      const { seasons: _, ...extras } = item;
      Object.assign(data, { ...extras, ...data });
      const oldById = new Map(), oldByNum = new Map(), oldByPath = new Map(), oldByTitle = new Map();
      (item.seasons || []).forEach((se, si) => (se.episodes || []).forEach((ep, ei) => {
        if (ep.tvmazeId) oldById.set(String(ep.tvmazeId), ep);
        oldByNum.set(`${ep.season ?? (si + 1)}:${ep.number ?? (ei + 1)}`, ep);
        if (ep.localPath) oldByPath.set(ep.localPath, ep);
        if (ep.title) oldByTitle.set(ep.title, ep);
      }));
      for (const se of data.seasons || []) se.episodes = se.episodes.map(ep => {
        const old = (ep.tvmazeId && oldById.get(String(ep.tvmazeId))) ||
          oldByNum.get(`${ep.season}:${ep.number}`) ||
          (ep.localPath && oldByPath.get(ep.localPath)) ||
          oldByTitle.get(ep.title);
        return old ? { ...old, ...ep } : ep;
      });
    }
    if (matchedMovie && data.imdbId && data.imdbId !== item?.imdbId) {
      delete data.aiSummary;
      delete data.rt;
      delete data.ollamaTags;
    }
    if (curType === 'movie') delete data.tvmazeId;
    else { delete data.imdbId; delete data.wikiTitle; }
    if (review) {
      review.save(data);
      closeModal();
      return;
    }
    if (item) state.library = state.library.map(i => i.id === item.id ? data : i);
    else state.library.unshift(data);

    saveLibrary();
    scheduleLocalAvailabilityRefresh();
    closeModal();
    toast(item ? 'Saved' : `${data.title} is in your library`);
    render();
  });

  $('#f-title').focus();
}

/* ---------- The library file, for sharing or moving to another Mac ---------- */
export async function loadFromFolder(silent) {
  try {
    const r = await fetch('library/library.json', { cache: 'no-store' });
    if (!r.ok) throw 0;
    const data = await r.json();
    if (!Array.isArray(data.library)) throw 0;
    state.library = data.library;
    saveLibrary();
    await loadPreviewManifest();
    try {   // watch history is a separate, optional file — personal by default
      const w = await fetch('library/watch.json', { cache: 'no-store' });
      if (w.ok) {
        const wd = await w.json();
        if (Array.isArray(wd.watchLog)) { state.watchLog = wd.watchLog; store.set('watchLog', state.watchLog); }
      }
    } catch { /* no watch.json — keep local history */ }
    render();
    if (!silent) toast(`${plural(state.library.length, 'title')} loaded`);
    return true;
  } catch {
    if (!silent) toast('There is no library.json in the library folder');
    return false;
  }
}

export function importLibraryFile() {
  const inp = Object.assign(document.createElement('input'),
    { type: 'file', accept: '.json' });
  inp.onchange = async () => {
    try {
      const data = JSON.parse(await inp.files[0].text());
      let got = false;
      if (Array.isArray(data.library)) { state.library = data.library; saveLibrary(); got = true; }
      if (Array.isArray(data.watchLog)) { state.watchLog = data.watchLog; store.set('watchLog', state.watchLog); got = true; }
      if (!got) throw 0;
      render();
      toast('Imported');
    } catch { toast('That file is not a Kinoir library'); }
  };
  inp.click();
}
