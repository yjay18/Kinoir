/* ================= Settings =================
   One page per subject. Every change is saved at once, so there is nothing to confirm. */
import { $, $$, choices, counterpart, esc, icon, toast } from './dom.js';
import { state, saveSettings, UP_NEXT_DELAYS } from './state.js';
import { refreshArtwork } from './artwork.js';
import { EVERY } from './break-editor.js';
import { openCleanup } from './cleanup.js';
import { folderName, plural } from './format.js';
import { clipCells, showClips } from './intermission.js';
import { importLibraryFile, loadFromFolder } from './modals.js';
import { startPreviewWorker } from './previews.js';
import { adEdge, adInterval } from './programme.js';
import { openScanFlow } from './scan.js';
import { openView, removeFromContinueWatching, render } from './views.js';

const PAGES = {
  library: ['Library', library],
  playback: ['Playback', playback],
  subtitles: ['Subtitles', subtitles],
  ads: ['Ads', ads],
  phone: ['Phone', phone],
  concierge: ['Concierge', concierge]
};

/* Moving between the pages is not a new screen for Back. */
export function openSettings(id = 'library') {
  const view = { name: 'settings', id };
  if (state.view.name !== 'settings') return openView(view);
  state.view = view;
  render();
}

export const settingsHtml = id => `<section class="settings" data-page="${id}">
  <nav aria-label="Settings">${Object.entries(PAGES).map(([key, [name]]) =>
    `<div data-navrow><button class="focusable" data-page="${key}" ${key === id ? 'aria-current="page"' : ''}>${name}</button></div>`).join('')}</nav>
  <div class="settings-page"><header data-navrow><h1>${PAGES[id][0]}</h1></header><div class="settings-body"></div></div>
</section>`;

export function bindSettings(main, id) {
  const nav = $('.settings > nav', main), page = $('.settings-page', main);
  nav.onclick = e => { if (e.target.dataset.page) openSettings(e.target.dataset.page); };
  nav.onkeydown = e => {
    if (e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    $('.focusable', page)?.focus();
  };
  void PAGES[id][1](page, $('.settings-body', page));
}

/* ---------- the parts every page is made of ---------- */
const button = (task, text, kind = '') => `<button type="button" class="btn focusable ${kind}" data-do="${task}">${text}</button>`;
const toggle = (name, label, on) =>
  `<input type="checkbox" class="toggle focusable" name="${name}" aria-label="${label}" ${on ? 'checked' : ''}>`;
/* Words that can be on together. */
const several = (label, options) => `<span class="options" role="group" aria-label="${label}">${options.map(([name, text, on]) =>
  `<button type="button" class="focusable" data-toggle="${name}" aria-pressed="${on}">${text}</button>`).join('')}</span>`;
const field = (label, control, hint = '') =>
  `<div class="field" data-navrow><b>${label}</b><div>${control}</div>${hint && `<p>${hint}</p>`}</div>`;
const line = (picture, name, note, action) =>
  `<div class="line" data-navrow>${icon(picture)}<b>${esc(name)}</b><small>${esc(note)}</small>${action}</div>`;

/* The new version of a part, with the keyboard left where it was. */
function redraw(holder, html) {
  const held = holder.contains(document.activeElement) && document.activeElement;
  holder.innerHTML = html;
  if (held) counterpart(held, $$('.focusable', holder))?.focus({ preventScroll: true });
}

/* save(name, value) hears every choice, typed(input) every other field, and tasks has one function per button. */
function listen(page, save, tasks = {}, typed) {
  page.onclick = e => {
    const pressed = e.target.closest('button');
    if (!pressed) return;
    const { do: task, toggle: name } = pressed.dataset;
    if (task) return void tasks[task](pressed);
    if (name) {
      const on = pressed.getAttribute('aria-pressed') !== 'true';
      pressed.setAttribute('aria-pressed', on);
      return void save(name, on);
    }
    const group = pressed.closest('.options');
    if (!group) return;
    $$('button', group).forEach(other => other.setAttribute('aria-pressed', other === pressed));
    const [[key, value]] = Object.entries(pressed.dataset);
    void save(key, value === '' || isNaN(value) ? value : +value);
  };
  page.onchange = e => void (e.target.matches('.toggle') ? save(e.target.name, e.target.checked) : typed(e.target));
}

function keep(name, value) {
  state.settings[name] = value;
  saveSettings();
}

/* Programs Kinoir can use when they are on this Mac. */
const program = name => window.kinoir.getComponentStatus().then(all => all[name], () => ({ state: 'missing' }));

/* ---------- Library ---------- */
function library(page, body) {
  const roots = state.settings.mediaRoots;
  const titlesIn = root => state.library.filter(item => [item, ...(item.seasons || []).flatMap(season => season.episodes || [])]
    .some(source => source.localPath?.startsWith(root + '/'))).length;
  redraw(body, `
    <div class="lines">${roots.map((root, i) => {
      const { name, place } = folderName(root);
      return line('folder-simple', name, `${place}, ${plural(titlesIn(root), 'title')}`,
        `<button type="button" class="btn focusable" data-do="remove" data-i="${i}">Remove</button>`);
    }).join('') || '<p class="quiet">Add the folders your films and shows are in, on this Mac or on Google Drive.</p>'}</div>
    <div class="actions" data-navrow>${button('scan', 'Scan folders', 'primary')}${button('add', 'Add a folder')}${
      button('check', 'Check library')}${button('artwork', 'Refresh artwork')}</div>
    <div class="fields">
      ${field('Library file', button('titles', 'Export titles') + button('history', 'Export history') + button('import', 'Import') + button('reload', 'Reload'),
        'Reload reads the file in the library folder again.')}
      ${field('Continue watching', state.watchLog.length ? `<span>${plural(state.watchLog.length, 'title')}</span>${button('clear', 'Clear')}` : '<span>Nothing yet</span>')}
      ${field('Updates', `<span role="status">Kinoir looks only when you ask.</span>${button('update', 'Check now')}`)}
      ${field('Run lighter', toggle('reduceEffects', 'Run lighter', state.settings.reduceEffects), 'Less animation, and no new previews made in the background.')}
    </div>`);

  function download(name, content) {
    const link = Object.assign(document.createElement('a'), { download: name,
      href: URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' })) });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  let release;
  listen(page, (name, on) => {
    keep(name, on);
    document.body.classList.toggle('reduce-effects', on);
    if (!on) void startPreviewWorker();
  }, {
    scan: () => openScanFlow(),
    check: () => openCleanup(),
    remove(pressed) {
      roots.splice(+pressed.dataset.i, 1);
      saveSettings();
      render();
    },
    async add() {
      const folder = await window.kinoir.pickFolder();
      if (!folder || roots.includes(folder)) return;
      roots.push(folder);
      saveSettings();
      render();
      toast('Folder added. Scan to find its titles.');
    },
    async artwork(pressed) {
      pressed.disabled = true;
      toast('Looking for better artwork', true);
      const done = await refreshArtwork(true).then(() => 'The artwork is up to date', () => 'The artwork could not be refreshed');
      pressed.disabled = false;
      toast(done);
    },
    titles: () => download('library.json', { library: state.library }),
    history: () => download('watch.json', { watchLog: state.watchLog }),
    import: () => importLibraryFile(),
    reload: () => loadFromFolder(false),
    clear() {
      if (!confirm('Clear Continue watching? Your place in every title is forgotten. The titles stay.')) return;
      removeFromContinueWatching();
      render();
    },
    async update(pressed) {
      if (release) return window.kinoir.openReleasePage(release);
      const status = pressed.previousElementSibling;
      pressed.disabled = true;
      status.textContent = 'Checking';
      const found = await window.kinoir.checkForUpdates();
      pressed.disabled = false;
      status.textContent = !found.ok ? 'Could not check. Try again later.'
        : found.updateAvailable ? `Version ${found.latestVersion} is out. You have ${found.currentVersion}.`
          : `Version ${found.currentVersion} is the newest.`;
      if (!found.ok || !found.updateAvailable) return;
      release = found.url;
      pressed.textContent = 'Download';
    }
  });
}

/* ---------- Playback ---------- */
async function playback(page, body) {
  const { upNextSeconds, skipMode, prefetch, alwaysPip } = state.settings;
  body.innerHTML = `<div class="fields">
    ${field('Next episode', choices('up-next-seconds', 'Next episode',
      UP_NEXT_DELAYS.map(n => [n, n ? `After ${n} s` : 'Wait for me']), upNextSeconds))}
    ${field('Intros and credits', choices('skip-mode', 'Intros and credits',
      [['ask', 'Show a skip button'], ['auto', 'Skip them'], ['off', 'Leave them in']], skipMode))}
    ${field('Load the next episode early', choices('prefetch', 'Load the next episode early',
      [0, 8, 16, 32, 64].map(n => [n, n ? `${n} MB` : 'Off']), prefetch), 'From Google Drive, in the last two minutes of an episode.')}
    ${field('Small window', toggle('alwaysPip', 'Small window', alwaysPip), 'Opens every video in a window that floats above the others.')}
    ${field('Preview clips', '<span data-previews></span>', 'Kinoir makes one per title and plays it when you choose Preview.')}
    ${field('Second player', '<span data-iina></span>', 'IINA steps in when Kinoir cannot open a file itself.')}
  </div>`;
  listen(page, keep, {
    previews: () => window.kinoir.previewFolder(true),
    iina: () => window.kinoir.openComponentPage('iina')
  });
  window.kinoir.previewFolder().then(({ folder, available }) => {
    const { name, place } = folderName(folder);
    $('[data-previews]', body).outerHTML = `<span>${esc(name)}, ${esc(place)}</span>${
      available ? button('previews', 'Open folder') : '<span class="error">Not reachable right now</span>'}`;
  });
  program('iina').then(({ state: found }) => {
    $('[data-iina]', body).outerHTML = found === 'ready' ? '<span>IINA is installed</span>' : `<span>Not installed</span>${button('iina', 'Get IINA')}`;
  });
}

/* ---------- Subtitles ---------- */
async function subtitles(page, body) {
  body.innerHTML = `<div class="fields">
    ${field('Match subtitles to the speech', toggle('autoSync', 'Match subtitles to the speech', state.settings.autoSync),
      'When a film opens, Kinoir listens along and moves the subtitles into place. You can undo it in the player.')}
    ${field('Make subtitles from the speech', '<span data-whisper></span>', 'Everything is done on this Mac.')}
  </div>`;
  listen(page, keep, { whisper: () => window.kinoir.openComponentPage('whisper') });
  const { state: found, detail } = await program('whisper');
  $('[data-whisper]', body).outerHTML = found === 'ready'
    ? `<span>${/download/i.test(detail) ? 'Ready. The speech model is fetched the first time.' : 'Ready'}</span>`
    : `<span>Needs the free Whisper program</span>${button('whisper', 'Set it up')}`;
}

/* ---------- Ads ---------- */
async function ads(page, body) {
  let saved = await window.kinoir.adSettings();
  const config = () => ({ count: 1, skip: 0, card: true, loop: true, shuffle: true, leveling: true, quiet: false,
    filmEvery: adInterval({}, false), showEvery: adInterval({}, true), ...saved.ads });
  $('header', page).insertAdjacentHTML('beforeend', toggle('enabled', 'Ads', saved.ads.enabled));

  function draw() {
    if (!page.isConnected) return;
    const { folder, clips } = saved, now = config(), found = folder && folderName(folder);
    redraw(body, `
      <div class="lines">${found
        ? line('folder-simple', found.name, `${found.place}, ${clips.length ? plural(clips.length, 'clip') : 'no clips yet'}`, button('folder', 'Change folder'))
        : line('folder-simple', 'No folder yet', 'MP4, M4V, MOV and WebM clips work', button('folder', 'Choose a folder', 'primary'))}</div>
      ${now.enabled && clips.length ? `<div class="row strip clips">${
        clipCells(clips.map((clip, id) => ({ id, name: clip.replace(/\.\w+$/, '') })))}</div>` : ''}
      <div class="fields">
        ${field('Show ads in', several('Show ads in', [['channels', 'Channels', Boolean(now.channels)], ['films', 'Films', Boolean(now.films)], ['shows', 'Shows', Boolean(now.shows)]]))}
        ${field('Ads in each break', choices('count', 'Ads in each break', [[1, '1'], [2, '2'], [3, '3']], now.count))}
        ${field('A break in films', choices('film-every', 'A break in films', EVERY.movie, now.filmEvery))}
        ${field('A break in episodes', choices('show-every', 'A break in episodes', EVERY.show, now.showEvery))}
        ${field('Skipping', choices('skip', 'Skipping', [[0, 'Right away'], [5, 'After 5 seconds'], [-1, 'Never']], now.skip))}
        ${field('“We’ll be right back” card', toggle('card', '“We’ll be right back” card', now.card))}
        ${field('The ads button in the player', choices('quiet', 'The ads button in the player', [[false, 'Cuts at once'], [true, 'Waits for a quiet moment']], now.quiet))}
        ${field('After the ads button', choices('loop', 'After the ads button', [[false, 'One break'], [true, 'Ads until I come back']], now.loop))}
        ${field('Order', choices('shuffle', 'Order', [[true, 'Shuffled'], [false, 'By name']], now.shuffle))}
        ${field('Volume', choices('leveling', 'Volume', [[true, 'As loud as the film'], [false, 'As recorded']], now.leveling))}
      </div>
      <p class="quiet">There is never a break in the first or last ${adEdge(false) / 60} minutes of a film, or ${adEdge(true) / 60} minutes of an episode.</p>`);
    const strip = $('.clips', body);
    if (strip) strip.onscroll = () => showClips(strip);
    if (strip) void showClips(strip);
  }
  listen(page, async (name, value) => {
    const before = saved.ads;
    const words = { true: true, false: false };               // data attributes only hold text
    const ads = { ...config(), [name]: words[value] ?? value };
    // The first time ads go on they show everywhere, with the choice in plain sight.
    if (name === 'enabled' && value && !['channels', 'films', 'shows'].some(place => place in before))
      Object.assign(ads, { channels: true, films: true, shows: true });
    saved = await window.kinoir.adSettings({ ads });
    if (name === 'enabled') draw();
  }, {
    async folder() {
      saved = await window.kinoir.adSettings({ choose: true });
      draw();
    }
  });
  draw();
}

/* ---------- Phone ---------- */
async function phone(page, body) {
  let shown;
  function draw(status) {
    const { enabled, available, vpn, url, pairUrl, code, locked, devices, can, keep: days } = status;
    if (!page.isConnected || JSON.stringify(status) === shown) return;
    shown = JSON.stringify(status);
    if (!$('header .toggle', page)) $('header', page).insertAdjacentHTML('beforeend', toggle('enabled', 'Phone', enabled));
    if (!enabled) {
      body.innerHTML = '<p class="quiet">Use a phone as the remote, watch on it, or ask about the film. It works over your own Wi-Fi, and there is no app to install.</p>';
      return;
    }
    const lastUsed = seen => {
      const day = new Date(seen), ago = (Date.now() - seen) / 864e5;
      return day.toDateString() === new Date().toDateString() ? 'today'
        : 'on ' + day.toLocaleDateString('en-GB', ago < 6 ? { weekday: 'long' } : { day: 'numeric', month: 'long' });
    };
    redraw(body, `
      ${available ? `<div class="pairing">
        <img src="/api/qr?text=${encodeURIComponent(pairUrl)}" alt="Code to scan with the phone">
        <div data-navrow><h2>Point the phone’s camera at this code</h2>
          <p>Kinoir opens in the phone’s browser. There is no app to install.</p>
          <p>Both have to be on the same Wi-Fi.</p>
          <p>${locked ? 'Too many wrong codes were typed. Wait half a minute, or scan the code.'
            : `No camera? Open <b>${esc(url.replace('http://', ''))}</b> and type <b>${code.slice(0, 3)} ${code.slice(3)}</b>`}</p>
          ${button('copy', 'Copy the link')}</div>
      </div>` : '<p class="quiet">This Mac is not on a network. Join your Wi-Fi first.</p>'}
      ${vpn ? '<p class="quiet">A VPN is on. If the phone cannot connect, allow local network access in the VPN app on both, and make sure the VPN does not hide this Mac on the network.</p>' : ''}
      ${devices.length ? `<h2>Phones and tablets</h2><div class="lines">${devices.map(({ id, name, seen, connected }) =>
        line(/iPad|tablet/.test(name) ? 'device-tablet' : 'device-mobile', name, connected ? 'Connected now' : `Last used ${lastUsed(seen)}`,
          `<button type="button" class="btn focusable" data-do="forget" data-id="${esc(id)}">Forget</button>`)).join('')}</div>` : ''}
      <div class="fields">
        ${field('A phone can', several('A phone can', [['control', 'Control'], ['watch', 'Watch'], ['ask', 'Ask']].map(([name, text]) => [name, text, can[name]])))}
        ${field('Stay connected', choices('keep', 'Stay connected', [['day', 'For a day'], ['month', 'For a month'], ['forever', 'Until I forget it']], days))}
      </div>`);
  }
  const set = async change => draw(await window.kinoir.setAir(change));
  listen(page, (name, value) => set(name === 'enabled' || name === 'keep' ? { [name]: value } : { can: { [name]: value } }), {
    forget: pressed => set({ forget: pressed.dataset.id }),
    async copy() {
      await navigator.clipboard.writeText(JSON.parse(shown).pairUrl);
      toast('Link copied');
    }
  });
  draw(await window.kinoir.getAirStatus());
  const poll = setInterval(async () => {
    if (!page.isConnected) return clearInterval(poll);
    if (!document.hidden) draw(await window.kinoir.getAirStatus());
  }, 3500);
}

/* ---------- Concierge ---------- */
const SERVICES = { gemini: 'Gemini', anthropic: 'Claude', openai: 'GPT', antigravity: 'Antigravity', ollama: 'Ollama' };
const KEYS = { gemini: 'Gemini', anthropic: 'Anthropic', openai: 'OpenAI', antigravity: 'Gemini', brave: 'Brave' };
const pickList = (name, ids, value, first = '') => `<select class="focusable" data-model="${name}">${first}${
  [...new Set([value, ...ids].filter(Boolean))].map(id => `<option ${id === value ? 'selected' : ''}>${esc(id)}</option>`).join('')}</select>`;

async function concierge(page, body) {
  const { kinoir } = window;
  let ai = await kinoir.getAiSettings(), { braveKey } = await kinoir.getSecretStatus();
  if (!page.isConnected) return;
  body.innerHTML = `<div class="fields wide">
      ${field('Who answers', choices('provider', 'Who answers', [['auto', 'Automatic'], ...Object.entries(SERVICES)], ai.provider),
        'Automatic takes the first service with a key, or Ollama when there is none. <span data-answering></span>')}
      ${field('Who answers Ask the Film', choices('ask-provider', 'Who answers Ask the Film', [['auto', 'Same as the Concierge'], ...Object.entries(SERVICES)], ai.askProvider),
        'It gets your question, the title, the cast and what was said so far. Gemini, Claude and GPT can also see the picture you stopped at.')}
    </div>
    <h2>Services</h2>
    <div class="services">${[...Object.entries(SERVICES), ['brave', 'Brave Search']].map(([name, title]) => `<details name="service" data-service="${name}" data-navrow>
      <summary class="focusable"><b>${title}</b><small></small></summary><div class="fields"></div></details>`).join('')}</div>
    <p class="quiet">Keys are kept encrypted on this Mac and never reach a phone. Each service bills your own account.</p>`;

  const at = name => $(`[data-service="${name}"]`, body);
  const note = (name, text) => { $('summary small', at(name)).textContent = text; };
  const keyField = (name, on) => field(`${KEYS[name]} key`,
    `<input type="password" class="focusable" data-key="${name}" aria-label="${KEYS[name]} key" autocomplete="off">${
      on ? `<button type="button" class="btn focusable" data-do="drop" data-name="${name}">Remove</button>` : ''}`,
    on ? 'One is saved. Paste another to replace it.' : 'Paste it here.');

  async function drawService(name) {
    const holder = $('.fields', at(name));
    if (name === 'brave') {
      note(name, braveKey ? 'Key saved' : 'No key');
      return redraw(holder, keyField(name, braveKey) + (braveKey ? field('Search the web', toggle('useBraveSearch', 'Search the web', state.settings.useBraveSearch),
        'Only when you ask the Concierge for something from the web.') : ''));
    }
    if (name === 'ollama') return drawOllama(holder);
    const on = ai.keys[name], quick = `${name}Quick`;
    note(name, on ? 'Key saved' : 'No key');
    const models = ids => name === 'antigravity'
      ? field('Model', `<input class="focusable" data-model="antigravity" aria-label="Model" value="${esc(ai.models.antigravity || '')}">`,
        ai.antigravityInstalled ? 'Leave it empty for the usual one.' : 'This one also needs its Python pack. The README shows how to add it.')
      : field('Model for talking', pickList(name, ids, ai.models[name]), 'The Concierge and the picker.') +
        field('Model for small jobs', pickList(quick, ids, ai.models[quick], '<option value="">The same one</option>'), 'File names, summaries, groups and scores.');
    redraw(holder, keyField(name, on) + `<div class="models">${on ? models([]) : ''}</div>`);
    if (!on || name === 'antigravity' || !at(name).open) return;
    const { models: ids = [] } = await kinoir.listAiModels(name).catch(() => ({})), list = $('.models', holder);
    if (ids.length && list?.isConnected) redraw(list, models(ids));
  }

  async function drawOllama(holder) {
    const { state: found } = await program('ollama');
    note('ollama', { ready: 'Running', starting: 'Starting', installed: 'Not running' }[found] || 'Not installed');
    if (found !== 'ready') return redraw(holder, field('On this Mac', found === 'missing'
      ? `<span>A free program that answers without the internet.</span>${button('get', 'Set it up')}` : button('start', 'Start it')));
    const { models: ids = [] } = await fetch('/api/models').then(reply => reply.json(), () => ({}));
    const plain = id => String(id).replace(/:latest$/, ''), { model } = state.settings;
    const have = ids.find(id => plain(id) === plain(model));
    redraw(holder, field('Model', pickList('ollama', ids, have || model) + (have ? '' : button('pull', 'Download it')),
      have ? '' : 'Not on this Mac yet. It can be several gigabytes.'));
  }

  const refresh = async (...changed) => {
    ai = await kinoir.getAiSettings();
    if (!page.isConnected) return;
    $('[data-answering]', body).textContent = `Right now that is ${SERVICES[ai.active]}.`;
    await Promise.all(changed.map(drawService));
  };

  listen(page, async (name, value) => {
    if (name === 'useBraveSearch') return keep(name, value);
    if (value === 'antigravity' && !(ai.antigravityInstalled && ai.keys.antigravity)) {
      const group = name === 'provider' ? 'provider' : 'ask-provider';
      $$(`[data-${group}]`, body).forEach(option => option.setAttribute('aria-pressed', option.dataset[name] === ai[name]));
      return toast('Antigravity needs a Gemini key and its Python pack first');
    }
    await kinoir.setAiSettings({ [name]: value });
    await refresh();
  }, {
    async drop({ dataset: { name } }) {
      const done = await (name === 'brave' ? kinoir.setBraveKey('') : kinoir.setAiKey(name, ''));
      if (!done.ok) return toast('The key could not be removed');
      if (name === 'brave') { braveKey = false; keep('braveKeyConfigured', false); keep('useBraveSearch', false); }
      await refresh(name);
    },
    get: () => kinoir.openComponentPage('ollama'),
    async start(pressed) {
      pressed.disabled = true;
      note('ollama', 'Starting');
      if (!(await kinoir.startOllama()).ok) toast('Ollama did not start');
      await refresh('ollama');
    },
    async pull(pressed) {
      pressed.disabled = true;
      pressed.textContent = 'Downloading';
      const done = await kinoir.pullOllamaModel(state.settings.model).catch(() => ({}));
      toast(done.ok ? `${state.settings.model} is ready` : 'The download did not finish');
      await refresh('ollama');
    }
  }, async input => {
    const { key: name, model } = input.dataset, value = input.value.trim();
    if (model === 'ollama') keep('model', value);
    if (model) {
      await kinoir.setAiSettings({ models: { [model]: value } });
      return refresh(...(model === 'ollama' ? [model] : []));
    }
    if (!value) return;
    input.disabled = true;
    const done = await (name === 'brave' ? kinoir.setBraveKey(value) : kinoir.setAiKey(name, value));
    if (!done.ok) {
      input.disabled = false;
      return toast(done.error || 'The key could not be saved');
    }
    if (name === 'brave') { braveKey = true; keep('braveKeyConfigured', true); keep('useBraveSearch', true); }
    toast('Key saved');
    await refresh(name);
  });

  // Lists of models are fetched when a service is opened, not before.
  $('.services', body).addEventListener('toggle', e => { if (e.target.open) void drawService(e.target.dataset.service); }, true);
  await refresh(...Object.keys(SERVICES), 'brave');
}
