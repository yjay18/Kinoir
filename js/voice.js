/* Speak instead of typing: a button that records a short clip, has it written down
   on this Mac and puts the words into its text field. */
import { icon, toast } from './dom.js';
import { isAirClient } from './state.js';

const MIME = 'audio/webm;codecs=opus';
const QUIET = 0.02;              // below this level nobody is speaking
const QUIET_MS = 1500;           // this much quiet ends the recording
const LIMIT_MS = 12000;          // never record longer than this

async function writeDown(clip) {
  const failed = { error: 'The recording could not be written down' };
  try {
    const reply = await fetch('/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': clip.type }, body: clip });
    const { ok, text = '', error } = await reply.json();
    if (!ok) return error ? { error } : failed;
    return text.trim() ? { text: text.trim() } : { error: 'Nothing was understood. Try again.' };
  } catch { return failed; }
}

export function voiceButton(input) {
  if (isAirClient || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return '';
  const button = document.createElement('button');
  Object.assign(button, { type: 'button', className: 'icon-btn voice', title: 'Speak', innerHTML: icon('microphone') });
  button.setAttribute('aria-label', 'Speak');
  const hint = input.placeholder;
  let stop;                      // set while recording; stop(true) throws the recording away

  async function record(stream) {
    const recorder = new MediaRecorder(stream, MediaRecorder.isTypeSupported(MIME) ? { mimeType: MIME } : undefined);
    const chunks = [], keys = new AbortController();
    const audio = new AudioContext(), analyser = audio.createAnalyser();
    analyser.fftSize = 512;
    audio.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    let keep = true, spoken = performance.now();
    stop = cancel => { keep = !cancel; stop = null; recorder.stop(); };
    const limit = setTimeout(() => stop?.(false), LIMIT_MS);
    const listen = now => {
      if (!stop) return;
      analyser.getByteTimeDomainData(samples);
      const level = Math.sqrt(samples.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / samples.length);
      button.style.setProperty('--level', Math.min(1, level * 3.5));
      if (level >= QUIET) spoken = now;
      if (!input.checkVisibility()) stop(true);
      else if (now - spoken > QUIET_MS) stop(false);
      else requestAnimationFrame(listen);
    };
    document.addEventListener('keydown', e => {      // before the page's own keys
      if (!stop || !['Enter', 'Escape'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      stop(e.key === 'Escape');
    }, { capture: true, signal: keys.signal });
    recorder.ondataavailable = e => chunks.push(e.data);
    const ended = new Promise(done => { recorder.onstop = done; });
    recorder.start();
    requestAnimationFrame(listen);
    button.setAttribute('aria-pressed', 'true');
    await ended;
    clearTimeout(limit);
    keys.abort();
    stream.getTracks().forEach(track => track.stop());
    void audio.close();
    button.setAttribute('aria-pressed', 'false');
    const clip = new Blob(chunks, { type: recorder.mimeType });
    return keep && clip.size ? clip : null;
  }

  button.onclick = async () => {
    if (stop) { stop(false); return; }
    button.disabled = true;
    input.focus();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
    button.disabled = false;
    if (!stream) { toast('Kinoir may not use the microphone. Allow it in System Settings, Privacy.'); return; }
    input.placeholder = 'Listening';
    const clip = await record(stream);
    button.disabled = true;
    input.placeholder = clip ? 'Writing it down' : hint;
    const { text, error } = clip ? await writeDown(clip) : {};
    input.placeholder = hint;
    button.disabled = false;
    if (!input.checkVisibility()) return;
    if (error) toast(error);
    if (!text) return;
    input.value = text;
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));    // runs the normal search
  };
  return button;
}
