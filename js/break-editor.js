/* Where the ad breaks fall: gold bars across a film, or an interval for a whole show. */
import { $, $$, choices, esc } from './dom.js';
import { state, store } from './state.js';
import { formatClock } from './watchpos.js';
import { adEdge, adInterval, breakTimes } from './programme.js';
import { openSettings } from './settings.js';

export const adPlan = id => store.get('breaks', {})[id];

/* The choices for how often a break can come, here and in Settings. */
export const EVERY = {
  movie: [[30, 'Every 30 min'], [45, 'Every 45 min'], [60, 'Every hour']],
  show: [[10, 'Every 10 min'], [15, 'Every 15 min'], [0, 'Half way']]
};

/* Gold bars for any strip that is `seconds` long from edge to edge. */
export const cutMarks = (seconds, every, show) => breakTimes(seconds, every, show).map((t, i) =>
  `<span class="cut" style="--at:${(100 * t / seconds).toFixed(2)}%"><b>${Math.round(t / 60)}${i ? '' : ' min'}</b></span>`).join('');

/* The same bars on the episode strip. The stylesheet shows them while the Ad breaks tab is open. */
export function markEpisodes(item) {
  $$('#view .ep-btn .cut').forEach(cut => cut.remove());
  const pane = $('#view [data-pane="breaks"]'), every = pane && $('[data-every][aria-pressed="true"]', pane);
  if (!every || !$('.toggle', pane).checked) return;
  for (const button of $$('#view .ep-btn')) {
    const { runtime } = item.seasons[button.dataset.s].episodes[button.dataset.e];
    if (runtime) $('.art', button).insertAdjacentHTML('afterend', cutMarks(runtime * 60, +every.dataset.every, true));
  }
}

export async function showBreaks(item, picture) {
  const pane = $('#view [data-pane="breaks"]');
  if (pane.dataset.ready) return;
  pane.dataset.ready = 'true';
  const { ads, clips } = await window.kinoir.adSettings();
  if (!pane.isConnected) return;
  const show = item.type === 'show', kind = show ? 'show' : 'film', edge = adEdge(show), saved = adPlan(item.id) || {};
  let { every = adInterval(ads, show), colors, times: placed } = saved;     // placed: by hand or by "Find natural breaks"
  let duration = saved.duration || state.watchLog.find(log => log.itemId === item.id)?.dur || item.runtime * 60 || 0;

  pane.innerHTML = `<div class="ad-options" data-navrow>
      <label class="switch">In this ${kind} <input type="checkbox" class="toggle focusable" ${saved.enabled ?? (show ? ads.shows : ads.films) ? 'checked' : ''}></label>
      ${choices('every', 'How often', EVERY[item.type], every)}
      ${show ? '' : '<button class="focusable" data-find>Find natural breaks</button>'}
    </div>
    ${ads.enabled && clips.length ? '' : `<p>${clips.length ? 'Ads are switched off for now.' : 'There are no ad clips to play yet.'}
      <button class="link focusable" data-setup>${clips.length ? 'Turn them on in Settings' : 'Choose a folder of clips'}</button></p>`}
    ${show ? '' : '<div class="edit-strip"></div><div class="edit-times"></div>'}
    <p class="quiet" role="status"></p>`;
  const on = $('.toggle', pane), status = $('[role="status"]', pane), strip = $('.edit-strip', pane), labels = $('.edit-times', pane);

  function save() {
    store.set('breaks', { ...store.get('breaks', {}), [item.id]: { enabled: on.checked, every, duration, colors,
      times: placed && [...placed].sort((a, b) => a - b) } });
    markEpisodes(item);
  }
  function draw() {
    const long = duration > 2 * edge;
    status.textContent = show ? 'The same in every season. A break waits for a quiet moment, so it can come a little earlier or later.'
      : long ? 'Drag a bar along the strip to move it, or off the strip to remove it. Click the strip to add one.'
        : duration ? 'Films under half an hour play without a break.' : 'The strip appears once Kinoir knows how long the film is. Play it for a moment first.';
    if (show) return;
    const times = placed || breakTimes(duration, every, show);
    strip.hidden = labels.hidden = !long;
    strip.innerHTML = `<div>${colors?.length ? colors.map(c => `<i style="background:${esc(c)}"></i>`).join('') : picture}</div>${times.map((t, i) =>
      `<input type="range" class="focusable" min="0" max="${duration}" step="1" value="${t}" data-i="${i}" aria-label="Ad break" aria-valuetext="${formatClock(t)}">`).join('')}`;
    labels.innerHTML = times.map((t, i) => `<button class="focusable" data-i="${i}" style="--at:${(100 * t / duration).toFixed(2)}%"
      aria-label="Remove the break at ${formatClock(t)}" title="Remove this break">${formatClock(t)}</button>`).join('');
  }
  const edit = change => {
    placed ||= breakTimes(duration, every, show);
    change(placed);
    save();
  };
  const remove = i => { edit(times => times.splice(i, 1)); draw(); };

  draw();
  markEpisodes(item);
  on.onchange = save;
  pane.onclick = e => {
    const button = e.target.closest('button');
    if (button?.dataset.every) {
      every = +button.dataset.every;
      placed = undefined;
      $$('[data-every]', pane).forEach(b => b.setAttribute('aria-pressed', b === button));
      draw();
      save();
    } else if (button?.hasAttribute('data-setup')) openSettings('ads');
    else if (button?.dataset.i) remove(+button.dataset.i);
    else if (button?.hasAttribute('data-find')) void find(button);
    else if (strip?.contains(e.target) && !e.target.matches('input')) {
      const box = strip.getBoundingClientRect(), t = Math.round((e.clientX - box.left) / box.width * duration);
      if (t <= edge || t >= duration - edge) return;
      edit(times => { if (times.every(other => Math.abs(other - t) > 60)) times.push(t); });
      draw();
    }
  };
  if (show) return;

  strip.oninput = ({ target }) => {
    target.value = Math.max(edge + 1, Math.min(duration - edge - 1, target.value));
    const label = labels.children[target.dataset.i], time = formatClock(target.value);
    label.style.setProperty('--at', (100 * target.value / duration).toFixed(2) + '%');
    label.textContent = time;
    target.setAttribute('aria-valuetext', time);
  };
  strip.onpointermove = ({ target, buttons, clientY }) => {
    const box = strip.getBoundingClientRect();
    if (buttons && target.matches('input')) target.classList.toggle('off', clientY < box.top - 50 || clientY > box.bottom + 50);
  };
  strip.onchange = ({ target }) => {
    const i = +target.dataset.i;
    if (target.classList.contains('off')) remove(i);
    else edit(times => { times[i] = +target.value; });
  };
  strip.onkeydown = e => { if (['Delete', 'Backspace'].includes(e.key) && e.target.matches('input')) remove(+e.target.dataset.i); };

  async function find(button) {
    const interval = every;
    button.disabled = true;
    status.textContent = 'Looking for chapters, silences and fades to black…';
    const plan = await window.kinoir.planFilm(item.id, interval);
    button.disabled = false;
    if (!pane.isConnected || interval !== every) return;
    if (!plan) { status.textContent = 'This needs the whole film on your Mac. Download it first, from More actions above.'; return; }
    ({ duration, times: placed, colors } = plan);
    draw();
    save();
  }
}
