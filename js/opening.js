/* What the player shows while there is no picture: opening, held up, or failed.
   One screen for all three, so the film's art stays put and only the words change. */
import { $, esc, icon } from './dom.js';

const megabytes = bytes => Math.round(bytes / 1024 / 1024);

function words({ problem, message, progress }) {
  if (problem === 'failed') return ['Couldn’t play this file', message || 'It may be damaged, or in a format Kinoir cannot read.'];
  if (problem === 'buffering') return ['Waiting for more video', 'It carries on when the next part arrives.'];
  if (!problem) return [!progress ? '' : progress.asking ? 'Loading from Google Drive' : 'Starting', ''];
  if (!progress?.asking) return ['Still opening the video', 'It starts as soon as the file is ready.'];
  return ['Google Drive has sent nothing for 20 seconds',
    progress.busy ? 'Your Mac is very busy, and that slows Google Drive down.' : 'It starts as soon as the file arrives.'];
}

// film: { title, label, art }. load: the page's record of this playback, with { problem, message, progress, pip }.
export function waitScreen(host, { title, label, art }, load) {
  const { problem, progress, pip } = load;
  let screen = $('.wait', host);
  if (!screen) {
    host.insertAdjacentHTML('beforeend', `<section class="wait${pip ? ' floating' : ''}" aria-label="${esc(title)}">
      ${pip ? '' : `${art ? `<img src="${esc(art)}" alt="">` : ''}
      <button class="wait-back focusable" data-recovery-action="back" aria-label="Back" title="Back (Esc)">${icon('caret-left')}</button>`}
      <div class="wait-foot">
        <h1>${esc(title)}</h1>
        <p>${esc(label)}</p>
        <div class="wait-bar" role="progressbar" aria-label="Loaded" aria-valuemin="0" aria-valuemax="100"></div>
        <div class="wait-line"><div role="status"></div><b></b></div>
        <div class="wait-actions" data-navrow></div>
      </div></section>`);
    screen = $('.wait', host);
  }
  screen.dataset.problem = problem || '';
  screen.toggleAttribute('data-embedded-opening', !problem);
  screen.toggleAttribute('data-player-recovery', Boolean(problem));

  const bar = $('.wait-bar', screen);
  if (progress) {
    const { got, need, asking } = progress;
    // Drive reports nothing until a piece is complete: solid is what has arrived, faint is the piece on its way.
    bar.style.cssText = `--got:${got / need};--next:${Math.min(1, (got + asking * .9) / need)}`;
    bar.setAttribute('aria-valuenow', Math.round(100 * got / need));
    $('.wait-line b', screen).textContent = `${megabytes(got)} of ${megabytes(need)} MB`;
  }
  const [heading, detail] = words(load);
  const status = $('[role="status"]', screen), text = `<h2>${heading}</h2><p>${esc(detail)}</p>`;
  if (status.innerHTML !== text) status.innerHTML = text;           // unchanged words are not read out again

  const actions = $('.wait-actions', screen);
  if (actions.dataset.for === (problem || '')) return;
  actions.dataset.for = problem || '';
  const other = progress && problem !== 'failed' ? ['download', 'Download it first'] : ['external', 'Open in another player'];
  actions.innerHTML = !problem ? '' : [['retry', 'Try again'], other, pip && ['back', 'Dismiss']].filter(Boolean).map(([action, name]) =>
    `<button class="btn${action === 'retry' ? ' primary' : ''} focusable" data-recovery-action="${action}">${name}</button>`).join('');
}
