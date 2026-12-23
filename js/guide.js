/* Channels: what is on now, tuning in, and searching what people say in films. */
import { state, store } from './state.js';
import { $, $$, esc, fadeTo, icon, toast } from './dom.js';
import { adInterval, channelAds, channels, schedule } from './programme.js';
import { cutMarks } from './break-editor.js';
import { itemCategories } from './taxonomy.js';
import { episodeCode, plural, titleSize } from './format.js';
import { formatClock } from './watchpos.js';
import { formatRuntime } from './progress.js';
import { openSettings } from './settings.js';

const PAST = 11, SPAN = 480;      // minutes in the guide: left of the white line, and in all
const now = () => Math.floor(Date.now() / 1000);
const wall = t => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const title = id => state.library.find(i => i.id === id);
let selected = store.get('channel', 1), last = 1;
let guide = [], ads = {};
let drawn = 0;                    // when the guide was laid out; --shift moves it along from there
let timer, heroTimer;
export function clearGuide() { clearInterval(timer); clearTimeout(heroTimer); }

const minute = t => ((t - drawn) / 60 + PAST).toFixed(2);

function laneHtml(ch, art) {
  const time = now();
  return schedule(ch, time - PAST * 60, SPAN * 60).map(slot => {
    const item = title(slot.id), show = item.type === 'show', minutes = slot.duration / 60;
    const live = slot.start <= time && slot.end > time;
    const name = [item.title, show && episodeCode(item, slot.s, slot.e)].filter(Boolean).join(' ');
    return `<button class="slot${live ? ' live' : ''}" tabindex="-1" ${live ? `data-tune="${ch.number}"` : `data-open="${esc(slot.id)}"`}
      data-end="${slot.end}" style="--s:${minute(slot.start)};--n:${minutes.toFixed(2)}" title="${wall(slot.start)} ${esc(name)}">${
      art(item, slot)}${cutMarks(slot.duration, adInterval(ads, show), show)}${minutes >= 40 ? `<b><span>${esc(item.title)}</span></b>` : ''}</button>`;
  }).join('');
}

function axisHtml() {
  const from = drawn - PAST * 60, first = Math.ceil(from / 1800) * 1800;
  return Array.from({ length: SPAN / 30 }, (_, i) => first + i * 1800)
    .map(t => `<span data-at="${t}" style="--s:${minute(t)}">${wall(t)}</span>`).join('');
}

export function guideHtml(localPath, art) {
  guide = channels(state.library, (_, item, s, e) => Boolean(localPath(item, s, e)), itemCategories, store.get('channels', []));
  if (!guide.length) return `<div class="empty"><h2>Nothing on yet</h2>
    <p>Channels play the films and episodes on this Mac and on your Google Drive. Add some and they start here.</p></div>`;
  if (!guide[selected - 1]) selected = 1;
  drawn = now();
  return `<section class="hero guide"><div id="on-air">${onAir(art)}</div>
    <div class="guide-options" data-navrow>
      <label class="switch">Ad breaks <input type="checkbox" class="toggle focusable" id="channel-ads"></label>
      <label class="switch">Old TV look <input type="checkbox" class="toggle focusable" id="channel-crt" ${store.get('crt', false) ? 'checked' : ''}></label>
      <button class="focusable" id="manage-channels">Edit channels</button>
    </div>
    <div class="guide-grid" style="--now:${PAST}">
      <div class="guide-axis" aria-hidden="true"><b>${wall(drawn)}</b>${axisHtml()}</div>
      ${guide.map(ch => `<div class="station" data-navrow>
        <button class="focusable" data-tune="${ch.number}" aria-pressed="${ch.number === selected}"><em>${ch.number}</em>${esc(ch.name)}</button>
        <div class="lane">${laneHtml(ch, art)}</div></div>`).join('')}
    </div></section>`;
}

function sinceText(slot, item) {
  const minutes = Math.floor((now() - slot.start) / 60);
  const since = minutes ? `started ${slot.estimated ? 'about ' : ''}${formatRuntime(minutes)} ago` : 'just started';
  return item.type === 'show' ? `${episodeCode(item, slot.s, slot.e)}, ${since}` : since[0].toUpperCase() + since.slice(1);
}

function onAir(art) {
  const slot = schedule(guide[selected - 1], now())[0], item = title(slot.id);
  return `<div data-end="${slot.end}">${art(item, slot, true)}<div class="hero-info">
    <h1 class="${titleSize(item.title)}">${esc(item.title)}</h1>
    <div class="hero-actions" data-navrow>
      <button class="start-title focusable" data-tune="${selected}"><span class="play-disc">${icon('play')}</span>
        <span><b>Join now</b><small>${esc(sinceText(slot, item))}</small></span></button>
      <button class="focusable" data-tune="${selected}" data-start>From the start</button></div></div></div>`;
}

export function bindGuide(art, play, render) {
  const grid = $('.guide-grid'), hero = $('#on-air');
  if (!grid) return;
  const lanes = () => $$('.lane', grid);
  const showHero = () => { if (hero.isConnected) fadeTo(hero, onAir(art)); };
  const choose = e => {
    const n = +e.target.closest('.station')?.firstElementChild.dataset.tune;
    if (!n || n === selected) return;
    selected = n;
    $$('[aria-pressed]', grid).forEach(b => b.setAttribute('aria-pressed', +b.dataset.tune === selected));
    clearTimeout(heroTimer);
    heroTimer = setTimeout(showHero, 80);
  };
  grid.addEventListener('pointerover', choose);
  grid.addEventListener('focusin', choose);
  grid.onclick = hero.onclick = e => {
    const button = e.target.closest('[data-tune]');
    if (button) tune(+button.dataset.tune, play, button.hasAttribute('data-start'));
  };
  $('#manage-channels').onclick = () => editChannels(render);
  $('#channel-crt').onchange = e => store.set('crt', e.target.checked);

  const toggle = $('#channel-ads');
  window.kinoir.adSettings().then(({ ads: cfg, clips }) => {
    const moved = [false, true].some(show => adInterval(cfg, show) !== adInterval(ads, show));
    ads = cfg;
    if (moved) lanes().forEach((lane, i) => { lane.innerHTML = laneHtml(guide[i], art); });
    const sync = () => {
      toggle.checked = Boolean(clips.length && ads.enabled && ads.channels);
      grid.classList.toggle('with-ads', toggle.checked);
    };
    sync();
    toggle.onchange = async () => {
      if (!clips.length) {
        sync();
        toast('Choose a folder of ad clips first');
        openSettings('ads');
        return;
      }
      ads = channelAds(ads, toggle.checked);
      sync();
      await window.kinoir.adSettings({ ads });
    };
  });

  // The guide slides left with the clock. A row is only laid out again when its programme ends.
  timer = setInterval(() => {
    const time = now();
    grid.style.setProperty('--shift', ((time - drawn) / 60).toFixed(2));
    $('.guide-axis b', grid).textContent = wall(time);
    markHalfHours(time);
    lanes().forEach((lane, i) => { if (+$('.live', lane)?.dataset.end <= time) lane.innerHTML = laneHtml(guide[i], art); });
    if (+hero.lastElementChild.dataset.end <= time) showHero();
    else {
      const slot = schedule(guide[selected - 1], time)[0];
      $('.start-title small', hero.lastElementChild).textContent = sinceText(slot, title(slot.id));
    }
  }, 20000);
  const markHalfHours = time => $$('.guide-axis span', grid).forEach(span => { span.hidden = span.dataset.at - time < 600; });
  markHalfHours(now());
}

export function tune(number, play, fromStart = false, after) {
  const ch = guide[number - 1];
  if (!ch) return;
  const previous = store.get('channel', 1);
  if (previous !== number) last = previous;
  selected = number;
  store.set('channel', number);
  const time = now();
  const [slot, next] = schedule(ch, after || time), upcoming = title(next.id);
  const nextTitle = [upcoming.title, upcoming.type === 'show' && episodeCode(upcoming, next.s, next.e)].filter(Boolean).join(' ');
  play(title(slot.id), slot.s, slot.e, false, fromStart || after ? 0 : time - slot.start,
    { channel: { number, name: ch.name, next: nextTitle, nextAt: wall(next.start), dial: guide.slice(0, 9).map(c => c.name) }, end: slot.end, estimated: slot.estimated ? slot.duration : 0, crt: store.get('crt', false) });
}

function editChannels(render) {
  const list = store.get('channels', []);
  const ids = new Set(guide.find(c => c.name === 'Kinoir' && c.custom == null).titles.map(t => t.id));
  const titles = state.library.filter(item => ids.has(item.id)).sort((a, b) => a.title.localeCompare(b.title));
  const dialog = document.createElement('dialog');
  dialog.className = 'channel-editor';
  dialog.innerHTML = `<form><header><h2>Your channels</h2><button type="button" data-close aria-label="Close" title="Close">${icon('x')}</button></header>
    <div class="fields">
      <label ${list.length ? '' : 'hidden'}>Channel <select><option value="-1">New channel</option>${list.map((c, i) =>
        `<option value="${i}">${esc(c.name)}</option>`).join('')}</select></label>
      <label>Name <input required maxlength="35" autocomplete="off"></label>
    </div>
    <fieldset><legend>What it plays</legend>${titles.map(item =>
      `<label class="pick"><input type="checkbox" value="${esc(item.id)}"><span>${esc(item.title)}</span></label>`).join('')}</fieldset>
    <footer><button type="button" class="btn" data-remove hidden>Delete channel</button><button type="submit" class="btn primary">Save channel</button></footer></form>`;
  document.body.append(dialog);
  const select = $('select', dialog), input = $('input[required]', dialog), remove = $('[data-remove]', dialog);
  const checks = $$('input[type=checkbox]', dialog);
  $('[data-close]', dialog).onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.onkeydown = e => e.stopPropagation();
  select.onchange = () => {
    const channel = list[+select.value];
    remove.hidden = !channel;
    input.value = channel?.name || '';
    checks.forEach(el => { el.checked = Boolean(channel?.ids.includes(el.value)); });
  };
  input.oninput = dialog.onchange = () => input.setCustomValidity('');
  function save() {
    store.set('channels', list);
    dialog.close();
    render();
  }
  remove.onclick = () => { list.splice(+select.value, 1); selected = 1; save(); };
  $('form', dialog).onsubmit = e => {
    e.preventDefault();
    const chosen = checks.filter(c => c.checked).map(c => c.value), name = input.value.trim();
    if (!name || !chosen.length) {
      input.setCustomValidity(name ? 'Choose at least one title.' : 'Give the channel a name.');
      input.reportValidity();
      return;
    }
    const index = +select.value < 0 ? list.length : +select.value;
    list[index] = { name, ids: chosen };
    selected = index + 1;
    save();
  };
  dialog.showModal();
  input.focus();
}

export function channelCommand(action, number, play) {
  const n = action === 'up' ? number + 1 : action === 'down' ? number - 1 : action === 'last' ? last : +action;
  if (guide.length && !Number.isNaN(n)) tune((n - 1 + guide.length) % guide.length + 1, play);
}

/* ---------- Moments: lines from subtitles, each with its picture ---------- */
export function searchMoments(section, query, art, play) {
  if (!section) return;
  $('header', section).insertAdjacentHTML('beforeend', `<label class="switch">Search moments
    <input type="checkbox" class="toggle focusable" ${store.get('moments', false) ? 'checked' : ''}></label>`);
  $('header', section).insertAdjacentHTML('afterend', '<div class="moments" aria-live="polite"></div>');
  const toggle = $('.toggle', section), results = $('.moments', section);
  let generation = 0;
  const search = async () => {
    const id = ++generation;
    store.set('moments', toggle.checked);
    results.innerHTML = '';
    if (!toggle.checked || query.length < 2) { void window.kinoir.moments(''); return; }
    results.innerHTML = '<p class="quiet">Searching what people say…</p>';
    const hits = await window.kinoir.moments(query);
    if (generation !== id || !results.isConnected) return;
    const groups = Map.groupBy(hits.map((hit, i) => ({ ...hit, i })).filter(hit => title(hit.id)), hit => hit.id);
    const line = (item, hit) => `<b>${item.type === 'show' ? esc(episodeCode(item, hit.s, hit.e)) + ' ' : ''}${formatClock(hit.start)}</b> ${esc(hit.text)}`;
    results.innerHTML = [...groups].map(([key, lines]) => {
      const item = title(key), rest = lines.slice(4);
      return `<article><header><h2>${esc(item.title)}</h2><small>${plural(lines.length, 'moment')}</small></header>
        <div class="frames" data-navrow>${lines.slice(0, 4).map(hit =>
          `<button class="focusable" data-hit="${hit.i}">${art(item, hit)}<span>${line(item, hit)}</span></button>`).join('')}</div>
        ${item.type === 'movie' ? `<div class="when" aria-hidden="true">${lines.map(hit => `<i style="left:${100 * hit.start / hit.length}%"></i>`).join('')}</div>` : ''}
        ${rest.length ? `<details><summary class="focusable">${rest.length} more</summary>${rest.map(hit =>
          `<button class="focusable" data-hit="${hit.i}">${line(item, hit)}</button>`).join('')}</details>` : ''}</article>`;
    }).join('') || `<p class="quiet">Nobody says that. This looks through subtitle files on your Mac and the subtitles you have watched since opening Kinoir.</p>`;
    results.onclick = e => {
      const hit = hits[e.target.closest('[data-hit]')?.dataset.hit];
      if (hit) play(title(hit.id), hit.s, hit.e, false, Math.max(0, hit.start - .35));
    };
    for (const button of $$('.frames [data-hit]', results).slice(0, 12)) {
      const frame = await window.kinoir.momentFrame(+button.dataset.hit);
      if (generation !== id || !results.isConnected) return;
      if (frame) $('.art', button).innerHTML = `<img alt="" src="data:image/jpeg;base64,${frame}">`;
    }
  };
  toggle.onchange = search;
  void search();
}
