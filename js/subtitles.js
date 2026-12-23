/* Two jobs from the title menu that make something new from a video on this Mac:
   subtitles (offline Whisper on the server, saved beside the video) and the short preview. */

import { $, $$, esc, toast } from './dom.js';
import { render } from './views.js';
import { loadPreviewManifest, previewServiceReady } from './previews.js';

export async function choosePreviewSource(item) {
  if (!window.kinoir?.pickVideoFile || !window.kinoir?.buildPreviewFromFile) {
    toast('Previews can only be made in the Mac app');
    return;
  }
  if (!await previewServiceReady()) {
    toast('Restart Kinoir once, then try again');
    return;
  }
  const file = await window.kinoir.pickVideoFile('Choose a video for this preview');
  if (!file) return;
  toast(`Making a new preview for “${item.title}”`, true);
  const result = await window.kinoir.buildPreviewFromFile(item.id, file).catch(error =>
    ({ ok: false, error: String(error.message || error) }));
  if (!result?.ok) {
    toast(`Couldn’t make the preview. ${result?.error || ''}`);
    return;
  }
  await loadPreviewManifest();
  render();
  toast('The new preview is ready');
}

/* ---------- subtitles ---------- */
const STATE_LABEL = {
  'starting': 'Starting',
  'downloading-model': 'Downloading the speech model',
  'extracting-audio': 'Reading the sound',
  'transcribing': 'Listening'
};
const working = job => job && !['idle', 'done', 'error'].includes(job);

let pollTimer = null;

function stopPolling() { clearInterval(pollTimer); pollTimer = null; }

function rowHtml(row) {
  const key = `${row.s}-${row.e}`;
  return `<div class="line" data-sub-row="${key}"><b>${esc(row.title)}</b>${row.hasSubs ? '<small>Has subtitles</small>'
    : working(row.job) ? `<small data-sub-progress="${key}">${STATE_LABEL[row.job] || 'Working'}</small>`
      : `<button type="button" class="btn focusable" data-sub-gen="${key}">Generate</button>`}</div>`;
}

export function openSubtitleCenter(item) {
  stopPolling();
  $('#modal-root').innerHTML = `
  <div class="modal-overlay" data-overlay>
    <form class="modal" id="sub-form">
      <div class="modal-head"><h2>Generate subtitles</h2>
        <p>Kinoir listens to the video on this Mac and writes down what is said. The file is saved beside the video.</p></div>
      <div class="modal-body" id="sub-body" role="status"></div>
      <div class="modal-foot"><button type="button" class="btn focusable" data-action="close-modal">Close</button></div>
    </form>
  </div>`;
  const form = $('#sub-form');
  form.addEventListener('submit', e => e.preventDefault());
  form.addEventListener('click', async e => {
    const button = e.target.closest('[data-sub-gen]');
    if (!button) return;
    const [s, ep] = button.dataset.subGen.split('-').map(Number);
    button.outerHTML = `<small data-sub-progress="${s}-${ep}">Starting</small>`;
    try {
      const r = await fetch('/api/subtitles/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, s, e: ep })
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || 'Kinoir could not start this job');
      startPolling(item);
    } catch (err) {
      toast(String(err.message || err));
      renderBody(item);
    }
  });
  renderBody(item);
}

async function renderBody(item) {
  let html = '<p class="quiet">Couldn’t check the files of this title.</p>', rows = [];
  try {
    const r = await fetch(`/api/subtitles/list/${encodeURIComponent(item.id)}`);
    if (r.ok) {
      const d = await r.json();
      rows = d.rows;
      html = !rows.length ? '<p class="quiet">This title has no video file on this Mac.</p>'
        : d.whisper ? rows.map(rowHtml).join('') : '<p class="quiet">This needs the free Whisper program. Set it up under Settings, Subtitles.</p>';
    }
  } catch { /* the message above says so */ }
  const body = $('#sub-body');
  if (!body) return;
  body.innerHTML = html;
  if (rows.some(row => working(row.job))) startPolling(item);
}

function startPolling(item) {
  stopPolling();
  pollTimer = setInterval(async () => {
    const lines = $$('#sub-form [data-sub-progress]');
    if (!lines.length) { stopPolling(); return; }
    let anyDone = false;
    for (const line of lines) {
      const [s, ep] = line.dataset.subProgress.split('-').map(Number);
      try {
        const j = await fetch(`/api/subtitles/status/${encodeURIComponent(item.id)}/${s}/${ep}`).then(r => r.json());
        if (j.state === 'done') anyDone = true;
        else if (j.state === 'error') {
          line.textContent = j.error || 'Failed';
          line.removeAttribute('data-sub-progress');
        } else line.textContent = `${STATE_LABEL[j.state] || 'Working'}${j.pct ? ` ${j.pct}%` : ''}`;
      } catch { /* the next round asks again */ }
    }
    if (anyDone) { toast('Subtitles are ready'); renderBody(item); }
  }, 1500);
}
