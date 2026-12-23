/* ================= Over the paused film: ad breaks and Ask the film ================= */
import { $, $$, esc, icon, toast } from './dom.js';
import { plural } from './format.js';
import { voiceButton } from './voice.js';
import { formatClock } from './watchpos.js';

let overlay;

export function clearIntermission() {
  overlay?.abort();
  overlay = null;
}

/* Clips in a row, each as wide as it is long. */
export const clipCells = clips => clips.map(({ id, name }) => `<div class="cell" style="--n:30">
  <span class="art"><video muted playsinline preload="metadata" data-i="${id}"></video></span><b>${esc(name)}</b><small></small></div>`).join('');

/* Clips can be on Google Drive, so only the ones in sight are opened, one after another. */
export async function showClips(strip) {
  if (strip.dataset.busy) return;
  strip.dataset.busy = 'true';
  for (const video of $$('video:not([src])', strip)) {
    if (video.getBoundingClientRect().left > innerWidth) break;
    video.src = `/api/ad/${video.dataset.i}#t=1`;
    await new Promise(done => { video.onloadeddata = video.onerror = done; });
    if (!strip.isConnected) return;
    const seconds = Math.round(video.duration) || 0, cell = video.closest('.cell');
    if (seconds) cell.style.setProperty('--n', seconds);
    if (!cell.matches('.current')) $('small', cell).textContent = !seconds ? 'Cannot be played'
      : seconds < 100 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
  }
  delete strip.dataset.busy;
}

export function intermission(event) {
  if (event.type === 'ad-audio') { overlay?.audio?.(event); return; }
  if (event.type === 'skip') { $('#intermission [data-return]')?.click(); return; }
  clearIntermission();
  const controller = overlay = new AbortController();
  const { signal } = controller;
  const { requestId, type, art } = event;
  const root = document.createElement('section');
  root.id = 'intermission';
  root.className = type;
  root.tabIndex = -1;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', type === 'ask' ? 'Ask the film' : 'Ad break');
  document.body.append(root);
  signal.addEventListener('abort', () => {
    for (const video of $$('video', root)) { video.pause(); video.removeAttribute('src'); video.load(); }
    root.remove();
  });
  const back = async seek => {
    if (signal.aborted) return;
    clearIntermission();
    await window.kinoir.uncover(requestId);
    if (seek != null) await window.kinoir.screenControl({ requestId, action: 'seek', value: seek });
  };
  window.addEventListener('keydown', e => {
    e.stopImmediatePropagation();
    if (e.key === 'Escape' || (type === 'ads' && e.key.toLowerCase() === 'b')) {
      e.preventDefault();
      void back();
    } else if (type === 'ads' && !e.repeat && e.key.toLowerCase() === 's') $('[data-skip]', root).click();
    else if (type === 'ads' && !e.repeat && e.key.toLowerCase() === 'm') $('[data-mute]', root).click();
  }, { capture: true, signal });

  // A film that is only on Google Drive has no frame to show, so its artwork stands in.
  const still = at => window.kinoir.filmFrame(requestId, at).then(frame => frame && `data:image/jpeg;base64,${frame}`);
  (type === 'ask' ? ask : ads)(root, event, controller, back, still);
  $('[data-return]', root).onclick = () => back();
  const pictures = $$('img', root);
  void still().then(frame => {
    if (signal.aborted) return;
    root.classList.toggle('no-frame', !frame);
    for (const img of pictures) if (frame || art) img.src = frame || art;
  });
}

function ask(root, { title, position, duration, captions, colors, art }, { signal }, back, still) {
  root.innerHTML = `<button type="button" data-return>${icon('caret-left')}<span>${esc(title)}</span></button>
    <figure><img alt=""><figcaption>${esc(captions.at(-1)?.text)}</figcaption></figure>
    <aside><div class="answers" aria-live="polite"></div>
      <form><input aria-label="Your question" maxlength="800" placeholder="Ask about anything so far" autocomplete="off" required>
        <button type="submit" class="icon-btn" title="Ask" aria-label="Ask">${icon('arrow-up')}</button></form></aside>
    <div class="film-strip" style="--at:${100 * position / (duration || 1)}%">
      <div style="${colors.length || !art ? '' : `background:url(${esc(art)}) 50% 30% / cover`}">${colors.map(color => `<i style="background:${color}"></i>`).join('')}</div>
      <p><b>Ask has read up to ${formatClock(position)}</b><span>Not read, so no spoilers</span></p></div>`;
  const input = $('input', root), answers = $('.answers', root);
  input.after(voiceButton(input));
  input.focus();
  let busy = false;
  $('form', root).onsubmit = async e => {
    e.preventDefault();
    const question = input.value.trim();
    if (!question || busy) return;
    busy = true;
    input.value = '';
    answers.insertAdjacentHTML('beforeend', `<article><h2>${esc(question)}</h2><p class="quiet">Looking back through the film</p></article>`);
    const row = answers.lastElementChild, reply = $('p', row);
    const show = () => row.scrollIntoView({ block: 'start' });
    show();
    const { answer, error, citation } = await window.kinoir.askFilm(question)
      .catch(() => ({ error: 'That was interrupted. Ask again.' }));
    if (signal.aborted) return;
    busy = false;
    reply.className = error ? 'error' : '';
    reply.textContent = error || answer.replace(/\s*\[\d+(?::\d\d){1,2}\]/g, '');     // the time is on the button below
    if (error) input.value ||= question;
    show();
    if (!citation) return;
    row.insertAdjacentHTML('beforeend', `<button type="button" class="watch-again"><span class="art"><img alt=""></span>
      <q>${esc(citation.text)}</q><b>${formatClock(citation.start)}</b><span>${icon('play')}Watch it again</span></button>`);
    const button = row.lastElementChild;
    button.onclick = () => back(Math.max(0, citation.start - .3));
    const frame = await still(citation.start + .5);
    if (frame) $('img', button).src = frame;
    show();
  };
}

function ads(root, event, controller, back) {
  const { requestId, title, episode, position, config, loop } = event;
  const { signal } = controller;
  let { list } = event;
  // The action most wanted here gets the disc, the other stays plain text.
  const main = loop || config.skip < 0 ? 'return' : 'skip';
  const action = (name, glyph, text, key) => name === main
    ? `<button type="button" class="start-title" data-${name}><span class="play-disc">${icon(glyph)}</span><span><b>${text}</b><small>Press ${key}</small></span></button>`
    : `<button type="button" data-${name}${name === 'skip' && config.skip < 0 ? ' hidden' : ''}><b>${text}</b><small>Press ${key}</small></button>`;
  root.innerHTML = `<div class="screen"><video playsinline muted></video></div>
    <div class="break-card" ${config.card ? '' : 'hidden'}><img alt=""><h1>We’ll be<br>right back</h1></div>
    <header><b>${loop ? 'Ads keep playing until you come back' : ''}</b><span>${esc(title)} is paused at ${formatClock(position)}</span></header>
    <div class="break-actions"><button type="button" data-mute><b></b><small>Press M</small></button>
      ${action('skip', 'skip-forward', 'Skip this ad', 'S')}
      ${action('return', 'play', main === 'return' ? `Back to the ${episode ? 'episode' : 'film'}` : 'Skip the whole break', 'B')}</div>
    <div class="row strip clips"></div>`;
  root.focus();
  const video = $('video', root), strip = $('.clips', root), mute = $('[data-mute]', root), skip = $('[data-skip]', root);
  const film = loop ? '' : `<div class="cell film"><span class="art"><img alt=""></span><b>${esc(title)}</b><small></small></div>`;
  let index = 0, failed = 0, generation = 0, next, gain = 0, idle;
  let audio = event;
  controller.audio = state => {
    audio = state;
    video.volume = Math.max(0, Math.min(1, state.volume / 100 * gain));
    video.muted = state.muted;
    $('b', mute).textContent = state.muted ? 'Unmute' : 'Mute';
  };
  controller.audio(event);
  mute.onclick = () => window.kinoir.screenControl({ requestId, action: 'mute' });
  // The words leave the picture alone after a moment, and come back with the mouse.
  const wake = () => {
    root.classList.remove('idle');
    clearTimeout(idle);
    idle = setTimeout(() => root.classList.add('idle'), 4000);
  };
  root.onpointermove = wake;
  const lay = () => { strip.innerHTML = clipCells(list) + film; };
  const play = async () => {
    if (signal.aborted) return;
    if (index >= list.length) {
      if (!loop || !next || failed >= list.length) {
        if (failed >= list.length) toast('None of these clips can be played. MP4 (H.264) and WebM work best.');
        return back();
      }
      list = next;
      next = null;
      index = 0;
      lay();
    }
    if (!loop) $('header b', root).textContent = list.length > 1 ? `Ad ${index + 1} of ${list.length}` : 'Ad break';
    $('.current', strip)?.classList.replace('current', 'past');
    const cell = strip.children[index];
    cell.classList.add('current');
    strip.scrollTo({ left: cell.offsetLeft, behavior: 'smooth' });
    void showClips(strip);
    skip.disabled = true;
    const loadId = ++generation;
    video.pause();
    const url = '/api/ad/' + list[index].id;
    if (video.getAttribute('src') !== url) video.src = url;
    else video.currentTime = 0;
    try {
      const prepared = await window.kinoir.adStarted(requestId, list[index].id);
      if (signal.aborted || loadId !== generation) return;
      if (!prepared) return back();
      gain = prepared.gain;
      next = prepared.next;
      controller.audio(audio);
      skip.disabled = config.skip > 0;
      await video.play();
      if (loadId === generation) failed = 0;
    } catch {
      if (signal.aborted || loadId !== generation) return;
      failed++; index++; void play();
    }
  };
  video.onended = () => { index++; void play(); };
  skip.onclick = () => { if (!skip.hidden) video.onended(); };
  video.ontimeupdate = () => {
    if (!generation || !video.duration) return;
    const wait = Math.ceil(config.skip - video.currentTime);
    skip.disabled = wait > 0;
    $('small', skip).textContent = wait > 0 ? `In ${plural(wait, 'second')}` : 'Press S';
    const cell = strip.children[index], left = Math.ceil(video.duration - video.currentTime);
    cell.style.setProperty('--at', `${100 * video.currentTime / video.duration}%`);
    $('small', cell).textContent = `${plural(left, 'second')} left`;
    const later = $$('video', strip).slice(index + 1).map(clip => clip.duration);
    if (film) $('.film small', strip).textContent = later.every(Boolean)
      ? `Back in ${formatClock(later.reduce((sum, seconds) => sum + seconds, left))}` : 'Back after this';
  };
  lay();
  const card = $('.break-card', root);
  if (card.hidden) { wake(); void play(); return; }
  skip.disabled = true;
  video.src = '/api/ad/' + list[0].id;
  void showClips(strip);
  setTimeout(() => { card.hidden = true; wake(); void play(); }, 1800);
}
