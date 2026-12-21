/* Spoken search: a mic button in the header search bar. Records a short clip,
   posts it to the server's transcription route, then feeds the text into the
   existing search input so keyword + AI semantic search just run. */

import { $, toast } from './dom.js';
import { isAirClient } from './state.js';

const MIME = 'audio/webm;codecs=opus';
const SILENCE_RMS = 0.02;        // below this we count the mic as quiet
const SILENCE_MS = 1500;         // this much quiet ends the recording
const HARD_LIMIT_MS = 12000;     // never record longer than this

export function initVoiceSearch() {
  const slot = $('#voice-slot');
  let input = $('#search-input');
  // Air clients and browsers without mic support get no button at all.
  if (!slot || !input || isAirClient || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'voice-btn';
  btn.className = 'voice-mic focusable';
  btn.title = 'Voice search (V)';
  btn.setAttribute('aria-label', 'Voice search (V)');
  btn.setAttribute('aria-pressed', 'false');
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/>' +
    '<line x1="12" y1="17" x2="12" y2="22"/></svg>';

  const meter = document.createElement('span');
  meter.className = 'voice-meter';
  meter.hidden = true;
  meter.setAttribute('aria-hidden', 'true');
  const fill = document.createElement('span');
  fill.className = 'voice-meter-fill';
  meter.appendChild(fill);
  slot.append(btn, meter);

  let originalPlaceholder = input.placeholder;
  const panel = $('#chat-panel');
  new MutationObserver(() => {
    cancelled = true;
    stop(true);
    const composer = $('#chat-form');
    if (panel.hidden) slot.append(btn, meter);
    else { composer.insertBefore(btn, $('#chat-stop')); composer.insertBefore(meter, btn); }
    btn.title = panel.hidden ? 'Voice search (V)' : 'Dictate a question';
    btn.setAttribute('aria-label', btn.title);
  }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  let phase = 'idle';            // idle | listening | transcribing
  let rec = null;
  let stream = null;
  let audioCtx = null;
  let chunks = [];
  let cancelled = false;
  let rafId = 0;
  let hardTimer = 0;
  let silenceStart = 0;

  function releaseMic() {
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
    if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  }

  function stop(cancel) {
    if (phase !== 'listening') return;
    cancelled = cancel;
    clearTimeout(hardTimer);
    cancelAnimationFrame(rafId);
    btn.classList.remove('listening');
    btn.setAttribute('aria-pressed', 'false');
    meter.hidden = true;
    phase = 'stopping';
    try { rec.stop(); } catch { finish(null); }
  }

  async function finish(blob) {
    releaseMic();
    if (cancelled || !blob || !blob.size) {
      input.placeholder = originalPlaceholder;
      phase = 'idle';
      return;
    }
    phase = 'transcribing';
    input.placeholder = 'Transcribing…';
    try {
      const res = await fetch('/api/voice/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': blob.type },
        body: blob
      });
      const data = await res.json().catch(() => ({}));
      if (cancelled) { phase = 'idle'; return; }
      if (!res.ok || !data.ok) {
        toast(data.error || `Voice search failed (HTTP ${res.status})`);
      } else if (!data.text || !data.text.trim()) {
        toast("Didn't catch that — try again");
      } else {
        input.value = data.text.trim();
        input.focus();
        input.dispatchEvent(new Event('input', { bubbles: true }));   // runs the normal search path
      }
    } catch {
      toast('Voice search failed — is the Kinoir server running?');
    }
    input.placeholder = originalPlaceholder;
    phase = 'idle';
  }

  async function start() {
    if (phase !== 'idle') return;
    input = $(panel.hidden ? '#search-input' : '#chat-input');
    originalPlaceholder = input.placeholder;
    cancelled = false;
    phase = 'requesting';
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch { phase = 'idle'; toast('Microphone unavailable — check permissions'); return; }

    if (cancelled) { releaseMic(); phase = 'idle'; return; }
    chunks = [];
    const mimeType = MediaRecorder.isTypeSupported(MIME) ? MIME : '';
    rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = () => finish(chunks.length ? new Blob(chunks, { type: rec.mimeType || MIME }) : null);

    // Live level meter + silence detection via an analyser on the mic stream.
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) {
      audioCtx = new AC();
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      audioCtx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      silenceStart = 0;
      const tick = now => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) { const d = (v - 128) / 128; sum += d * d; }
        const rms = Math.sqrt(sum / buf.length);
        fill.style.width = Math.min(100, Math.round(rms * 350)) + '%';
        if (rms < SILENCE_RMS) {
          if (!silenceStart) silenceStart = now;
          else if (now - silenceStart >= SILENCE_MS) { stop(false); return; }
        } else silenceStart = 0;
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    }

    rec.start();
    phase = 'listening';
    btn.classList.add('listening');
    btn.setAttribute('aria-pressed', 'true');
    meter.hidden = false;
    input.placeholder = 'Listening…';
    hardTimer = setTimeout(() => stop(false), HARD_LIMIT_MS);
  }

  btn.addEventListener('click', () => (phase === 'listening' ? stop(false) : start()));

  // Capture phase so Enter/Escape while listening don't fall through to global nav.
  document.addEventListener('keydown', e => {
    if (phase === 'listening') {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); stop(false); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stop(true); }
      return;
    }
    if (phase !== 'idle' || (e.key !== 'v' && e.key !== 'V') || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable) return;
    if ($('#modal-root')?.firstElementChild) return;
    e.preventDefault();
    start();
  }, true);
}
