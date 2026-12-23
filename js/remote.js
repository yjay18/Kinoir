/* ================= The phone as the remote ================= */
import { $, $$, esc, icon } from './dom.js';
import { formatClock } from './watchpos.js';

let current = {};
let held;                        // the line under the thumb: what the Mac says must not move it
let latest = 0, waiting = false;

const say = text => { $('#status').textContent = text; };
const heading = text => {
  $('h1').textContent = text;
  $('h1').classList.toggle('long', text.length > 18);
};

async function send(action, value, question) {
  const response = await fetch('/api/remote', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, value, question, requestId: current.requestId }) });
  if (!response.ok) throw new Error('refused');
  return response.json();
}

// Counted on from what the phone shows, so that quick presses add up.
const step = (key, by, max) => current[key] = Math.max(0, Math.min(max, current[key] + by));
const own = {
  back: () => send('seek', step('position', -10, current.duration)),
  forward: () => send('seek', step('position', 10, current.duration)),
  quieter: () => send('volume', step('volume', -5, 100)),
  louder: () => send('volume', step('volume', 5, 100)),
  async replay({ at }) {
    await send('seek', +at);
    if (current.paused) await send('pause');
  }
};

document.onclick = async e => {
  const button = e.target.closest('button, .toggle');
  if (!button) return;
  const { cmd, at, open } = button.dataset;
  if (open) { $('#' + open).showModal(); return; }
  if ('close' in button.dataset) { button.closest('dialog').close(); return; }
  if (!cmd) return;
  if (button.closest('#ask')) $('#ask').close();
  try {
    await (own[cmd]?.(button.dataset) ?? send(cmd, at === undefined ? undefined : +at));
    await refresh(true);
  } catch { say('Could not reach the Mac.'); }
};

for (const [line, action] of [[$('#position'), 'seek'], [$('#volume'), 'volume']]) {
  line.oninput = () => {
    held = line;
    current[line.id] = +line.value;
    lines();
  };
  line.onchange = () => {
    held = null;
    send(action, +line.value).then(() => refresh(true)).catch(() => {});
  };
  line.onpointerup = line.onpointercancel = () => setTimeout(() => { held = null; });
}

$('#ask form').onsubmit = async e => {
  e.preventDefault();
  const input = $('#ask input'), question = input.value.trim(), id = current.requestId;
  if (!question || input.disabled) return;
  input.disabled = true;
  input.value = '';
  const answers = $('.answers');
  if (!$('article', answers)) answers.innerHTML = '';
  answers.insertAdjacentHTML('beforeend', `<article><h3>${esc(question)}</h3><p class="quiet">Looking back through the film</p></article>`);
  const row = answers.lastElementChild, reply = $('p', row);
  row.scrollIntoView({ block: 'start' });
  const { answer, error, citation } = await send('ask', null, question).catch(() => ({ error: 'Could not reach the Mac. Ask again.' }));
  input.disabled = false;
  if (current.requestId !== id) return;
  reply.className = error ? 'error' : '';
  reply.textContent = error || answer.replace(/\s*\[\d+(?::\d\d){1,2}\]/g, '');     // the time is on the button below
  if (error) input.value = question;
  else if (citation && current.can.control) row.insertAdjacentHTML('beforeend', `<button class="replay" data-cmd="replay" data-at="${Math.max(0, citation.start - .3)}">
    <q>${esc(citation.text)}</q><b>${formatClock(citation.start)}</b><span>${icon('play')}Watch it again</span></button>`);
  row.scrollIntoView({ block: 'start' });
};

/* Where the film is and how loud it is. */
function lines() {
  const { position, duration, volume, channel, times } = current;
  const next = times.find(t => t > position), left = Math.round((duration - position) / 60);
  $('#position').max = duration;
  for (const line of [$('#position'), $('#volume')]) if (line !== held) line.value = current[line.id];
  $('#volume').style.setProperty('--at', `${volume}%`);
  for (const film of $$('.film')) film.style.setProperty('--at', `${100 * position / (duration || 1)}%`);
  const soon = channel && next;
  $('#time').textContent = soon ? `Ad break in ${Math.max(1, Math.round((next - position) / 60))} min` : formatClock(position);
  $('#time').classList.toggle('soon', Boolean(soon));
  $('#left').textContent = channel ? `${channel.next} at ${channel.nextAt}` : `${left >= 60 ? `${Math.floor(left / 60)} h ` : ''}${left % 60} min left`;
}

const glyph = (button, name, label) => {
  $('.ic', button).className = `ic ic-${name}`;
  button.setAttribute('aria-label', label);
};

function render(s) {
  const old = current, { can, channel } = s;
  const changed = s.requestId !== old.requestId, drawn = changed || String(s.times) !== String(old.times) || s.colors?.length !== old.colors?.length;
  current = s;
  document.body.classList.toggle('on-channel', Boolean(channel));
  $('footer a').hidden = !can.watch;
  $('#playing').hidden = !s.playing;
  $('#number').textContent = channel?.number ?? '';
  $('#number').style.setProperty('--digits', String(channel?.number ?? '').length || 1);
  const art = can.watch && /^\/library\/artwork\/[\da-f]{24}\.(jpg|webp)$/.test(s.art) ? `url(${s.art})` : 'none';
  if (changed) {
    document.documentElement.style.setProperty('--art', art);
    for (const dialog of $$('dialog[open]')) dialog.close();
    $$('.answers article').forEach(article => article.remove());
  }
  if (!s.playing) {
    heading('Nothing is playing');
    say('');
    $('#episode').textContent = can.control || can.ask ? 'Start something on your Mac, and this becomes its remote.' : 'This phone may not control your Mac.';
    return;
  }
  heading(s.title);
  $('#episode').textContent = s.episode || '';
  const ads = s.overlay === 'ads';
  say(ads ? 'Ad break' : s.overlay ? 'Ask is open on the Mac' : '');
  lines();

  $('#keys').hidden = !can.control;
  for (const button of $$('[data-cmd]')) button.disabled = Boolean(s.overlay) && !(ads && ['skip', 'cut', 'mute', 'quieter', 'louder'].includes(button.dataset.cmd));
  $('#position').disabled = !can.control || Boolean(s.overlay);
  $('#volume').disabled = Boolean(s.overlay) && !ads;
  glyph($('.transport [data-cmd=pause]'), s.paused ? 'play' : 'pause', s.paused ? 'Play' : 'Pause');
  glyph($('.volume button'), s.muted ? 'speaker-slash' : 'speaker-low', s.muted ? 'Unmute' : 'Mute');
  $('.tv-keys [data-cmd=mute]').textContent = s.muted ? 'Unmute' : 'Mute';
  $('.tv-keys [data-cmd=pause]').textContent = s.paused ? 'Play' : 'Pause';
  const cut = $('.gold'), back = `Back to the ${s.episode ? 'episode' : 'film'}`;
  cut.hidden = !s.ads;
  cut.dataset.cmd = ads ? 'skip' : 'cut';
  $('.ic', cut).className = `ic ic-${ads ? 'play' : 'television-simple'}`;
  $('small', cut).textContent = ads ? back : 'Cut to ads';
  const skip = $('.times button');
  skip.hidden = !can.control || !(ads ? channel : s.segment && !s.overlay);
  skip.dataset.cmd = ads ? 'skip' : 'skip-segment';
  skip.textContent = ads ? back : `Skip ${s.segment}`;
  const queue = $('[data-cmd=queue]');
  $('b', queue).textContent = s.queue ? 'Cancel the break' : 'Ad break';
  $('small', queue).textContent = s.queue ? `At ${formatClock(s.queue)}` : 'In 10 minutes';
  const later = s.ads && !channel && (s.queue || s.position + 600 < s.duration);
  for (const [name, on] of [['again', true], ['queue', later], ['restart', !later]])
    $(`.more-keys [data-cmd=${name}]`).hidden = !can.control || !on;
  $('[data-open=ask]').hidden = !can.ask;

  if (changed) $('.dial').innerHTML = channel ? Array.from({ length: 9 }, (_, i) =>
    `<button ${channel.dial[i] ? `data-cmd="channel-${i + 1}"` : 'disabled'}><b>${i + 1}</b><small>${esc(channel.dial[i])}</small></button>`).join('') : '';
  if (drawn) for (const film of $$('.film')) {
    $('div', film).innerHTML = s.colors.map(color => `<i style="background:${esc(color)}"></i>`).join('');
    $$('.cut', film).forEach(bar => bar.remove());
    film.insertAdjacentHTML('beforeend', s.times.map(t => `<i class="cut" style="--at:${100 * t / s.duration}%"></i>`).join(''));
  }

  const spoken = s.captions, last = spoken.at(-1);
  if (changed || JSON.stringify(spoken) !== JSON.stringify(old.captions))
    $('.lines').innerHTML = spoken.map(line => `<button ${can.control ? `data-cmd="seek" data-at="${line.start}"` : 'disabled'}>${esc(line.text)}</button>`).join('')
      || '<p class="quiet">What people say appears here. It needs text subtitles in the film or beside it.</p>';
  $('.toggle').checked = s.subs;
  $('.switch').hidden = !can.control;
  const replay = $('#subtitles .start-title');
  replay.hidden = !last || !can.control;
  if (last) {
    replay.dataset.at = Math.max(0, last.start - .3);
    $('small', replay).textContent = `From ${formatClock(last.start)}`;
  }
}

// `now` follows a command: an answer that is still on its way would show the state before it.
async function refresh(now) {
  if (document.hidden || (waiting && !now)) return;
  const id = ++latest;
  waiting = true;
  try {
    const response = await fetch('/api/remote', { cache: 'no-store', signal: AbortSignal.timeout(4500) });
    const state = response.status === 403 ? null : await response.json();
    if (id !== latest) return;
    if (state) { render(state); return; }
    render({ can: {} });
    heading('Pair again');
    $('#episode').textContent = 'On your Mac, open Settings, then Phone, and scan the code.';
  } catch {
    if (id === latest) say('Reconnecting. Use the same Wi-Fi as the Mac. A VPN has to allow local devices.');
  } finally { if (id === latest) waiting = false; }
}
void refresh();
setInterval(refresh, 1100);
document.addEventListener('visibilitychange', () => refresh());
