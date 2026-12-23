/* Walks through Kinoir's real pages, player and phone remote with throwaway videos, ads and a private profile.
   --background          stay off the screen, the speakers and the internet
   KINOIR_SMOKE_LIBRARY  a library folder whose titles and artwork to borrow. It is only read.
   KINOIR_SMOKE_CAPTURES a folder for pictures of every page
   KINOIR_SMOKE_APP      a packaged Kinoir.app to test instead of the source */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const background = process.argv.includes('--background');
const { KINOIR_SMOKE_APP: packaged, KINOIR_SMOKE_LIBRARY: borrowed, KINOIR_SMOKE_CAPTURES: output } = process.env;
const root = packaged ? path.resolve(packaged, 'Contents/Resources/app.asar') : path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kinoir-moon-'));
const [profile, ads, data, previewFolder] = ['profile', 'ads', 'library', 'Previews'].map(name => path.join(tmp, name));
for (const folder of [profile, ads, data, previewFolder]) fs.mkdirSync(folder);
app.setPath('userData', profile);
app.setPath('logs', path.join(tmp, 'logs'));
process.env.KINOIR_DATA_ROOT = tmp;
process.env.KINOIR_PORT = '47389';
if (background) require('./hidden')(root);

const film = path.join(tmp, 'film.mp4');

function sampleLibrary() {
  const own = [
    ...['Passing Trains', 'The Night Porter', 'Low Tide', 'Paper Lanterns'].map((title, i) =>
      ({ id: `film${i}`, type: 'movie', title, genre: 'Mystery', runtime: 95 + i })),
    { id: 'show', type: 'show', title: 'Projection Study', genre: 'Drama', seasons: [{ name: 'Season 1',
      episodes: ['Station', 'Platform', 'Signal', 'Junction', 'Terminus', 'Depot'].map((title, i) =>
        ({ title, season: 1, number: i + 1, runtime: 42, subtitle: `The crew reaches the ${title.toLowerCase()}.` })) }] }
  ];
  const library = borrowed ? JSON.parse(fs.readFileSync(path.join(borrowed, 'library.json'))).library : own;
  if (borrowed) fs.cpSync(path.join(borrowed, 'artwork'), path.join(data, 'artwork'), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  const show = library.find(item => item.title === 'The Witcher') || library.find(item => item.type === 'show');
  for (const item of library) {
    const files = item.type === 'show' ? item.seasons.flatMap(season => season.episodes) : [item];
    for (const file of files) Object.assign(file, { localPath: film, link: '' });
  }
  show.seasons[0].episodes.slice(0, 4).forEach(episode => { episode.watched = true; });
  fs.writeFileSync(path.join(data, 'library.json'), JSON.stringify({ library }));
  return { library, show, movie: library.find(item => item.type === 'movie') };
}

async function walk() {
  const video = (file, seconds) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi',
    '-i', 'testsrc2=s=480x270:r=12', '-t', String(seconds), '-g', '12', '-c:v', 'libx264', '-preset', 'ultrafast', file]);
  video(film, 65);
  video(path.join(ads, 'Intermission.mp4'), 12);
  fs.copyFileSync(path.join(ads, 'Intermission.mp4'), path.join(ads, 'Next break.mp4'));
  fs.writeFileSync(path.join(tmp, 'film.srt'), '1\n00:00:00,000 --> 00:00:01,000\nA passing train\n\n2\n00:00:02,000 --> 00:00:06,000\nMeet me at the station.\n');
  const { library, show, movie } = sampleLibrary();
  fs.writeFileSync(path.join(profile, 'preferences.json'), JSON.stringify({ previewFolder, adsFolder: ads, ads: { enabled: true, count: 1, skip: 0 } }));

  const created = once(app, 'browser-window-created');
  require(path.join(root, 'electron/main'));
  const player = require(path.join(root, 'electron/mpvembed'));
  const [, win] = await created;
  const errors = [];
  win.webContents.on('console-message', (_event, { level, message }) => { if (level === 'error') errors.push(message.slice(0, 200)); });
  await once(win.webContents, 'did-finish-load');

  const run = (code, surface = win) => surface.webContents.executeJavaScript(code);
  const wait = async (condition, surface = win) => {
    for (const end = Date.now() + 12000; Date.now() < end; await delay(80)) if (await run(`Boolean(${condition})`, surface)) return;
    throw new Error('Timed out waiting for ' + condition);
  };
  const $ = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = async (selector, surface) => { await wait($(selector), surface); await run($(selector) + '.click()', surface); };
  const capture = async (name, surface = win) => {
    if (!output) return;
    await run(`Promise.race([Promise.all([...document.images].filter(image => image.getBoundingClientRect().top < innerHeight)
      .map(image => image.decode().catch(() => {}))).then(() => document.fonts.ready), new Promise(done => setTimeout(done, 1500))]).then(() => true)`, surface);
    surface.webContents.invalidate();
    await delay(400);
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, name + '.png'), (await surface.webContents.capturePage()).toPNG());
  };
  const state = code => run(`import('./js/state.js').then(({ state, store }) => { ${code} })`);
  const page = async name => { await click(`[data-collection="${name}"]`); await wait($('#view') + '.children.length'); };
  const opened = n => wait(`flowEvents.filter(event => event.type === 'loaded').length >= ${n}`);

  win.setContentSize(1430, 880);
  await click('#welcome-later');
  await state(`state.watchLog = state.library.slice(0, 8).filter(item => item.id !== ${JSON.stringify(show.id)})
      .map((item, i) => ({ itemId: item.id, pos: item.id === ${JSON.stringify(movie.id)} ? 0 : 1100 + i * 30, dur: 3600, s: 0, e: 0 }));
    state.watchLog.push({ itemId: ${JSON.stringify(show.id)}, pos: 1200, dur: 2520, s: 0, e: 5 });
    window.flowEvents = [];
    window.kinoir.onEmbeddedEvent(event => flowEvents.push(event));`);
  await run("import('./js/views.js').then(views => views.render())");

  // Pointing at a title plays nothing. Only the Preview button does, and it leaves the watch history alone.
  await wait($('.hero-featured [data-preview]:not([hidden])'));
  for (const place of ['.card[data-open]', '.hero-featured']) await run($(place) + ".dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))");
  await delay(1100);
  assert.equal(await run($('#view video, #preview-player')), null);
  await capture('home');
  const history = await state('return JSON.stringify(state.watchLog)');
  const featured = await run($('[data-preview]') + '.dataset.preview');
  await click('.hero-featured [data-preview]');
  await wait($('#preview-player') + '?.readyState >= 2');
  assert.equal(await run($('#preview-player') + '.videoWidth'), 480);
  assert.ok(fs.statSync(path.join(previewFolder, featured + '.mp4')).size > 0);
  await run($('#preview-player') + '.play()');
  await wait($('#preview-player') + '.currentTime > .1');
  await capture('preview');
  await click('.preview-screen [data-action=close-modal]');
  await wait('!' + $('#preview-player'));
  assert.equal(await state('return JSON.stringify(state.watchLog)'), history);
  console.log('PASS Home and an asked-for preview');

  await page('movie');
  await wait($('.programme-titles .chosen'));
  await capture('movies');
  await run(`(() => {
    const original = window.fetch;
    window.fetch = (url, options) => {
      if (url !== '/api/concierge' || !options?.body.includes('Curate 2 to 4')) return original(url, options);
      window.fetch = original;
      const content = JSON.stringify({ groups: [{ title: 'After Dark', picks: [0, 1, 2, 3] }] });
      return Promise.resolve(new Response(JSON.stringify({ message: { content }, done: true }) + '\\n'));
    };
  })()`);
  await click('[data-groups="movie"]');
  await wait($('[data-suggestion] .row-title') + "?.textContent.includes('After Dark')");
  assert.equal(await run("document.querySelectorAll('[data-suggestion] [data-open]').length"), 4);
  await run($('[data-suggestion]') + ".scrollIntoView({ block: 'start' })");
  await wait($('.topbar') + ".classList.contains('scrolled')");
  await capture('groups');
  await click('[data-groups="movie"]');
  await wait('!' + $('[data-suggestion]'));
  console.log('PASS Movies, suggested groups and taking them away');

  await page('channels');
  await wait("document.querySelectorAll('.station').length >= 2");
  await click('#manage-channels');
  await run($('.channel-editor input[required]') + ".value = 'Double bill'");
  await click('.channel-editor [type=checkbox]');
  await capture('channel-editor');
  // However many titles there are, the list scrolls down to them, never sideways.
  assert(await run(`(list => { for (let i = 0; i < 40; i++) list.append(list.lastElementChild.cloneNode(true));
    return list.scrollWidth <= list.clientWidth && list.scrollHeight > list.clientHeight; })(${$('.channel-editor fieldset')})`));
  await click('.channel-editor [type=submit]');
  await wait($('.station button') + "?.textContent.includes('Double bill')");
  await capture('channels');
  console.log('PASS Channels and a channel of your own');

  await run(`import('./js/views.js').then(views => views.openView({ name: 'detail', id: ${JSON.stringify(movie.id)} }))`);
  await click('[data-tab="breaks"]');
  await wait($('[data-pane="breaks"] .toggle'));
  await click('[data-find]');
  await wait($('[data-find]') + '.disabled === false && ' + $('.edit-strip') + '.hidden');       // the test film is too short for a break
  await run(`import('./js/views.js').then(views => views.openView({ name: 'detail', id: ${JSON.stringify(show.id)} }))`);
  await wait($('.hero-detail [data-preview]:not([hidden])'));
  await wait($('.ep-row.current'));
  await capture('episodes');
  await click('[data-tab="recap"]');
  await wait($('.recap-status') + "?.textContent === 'The last episodes you watched'");
  assert.equal(await run("document.querySelectorAll('.recap-notes li').length"), 3);
  await capture('recap');
  await click('[data-tab="breaks"]');
  await click('[data-pane="breaks"] .toggle');
  await click('[data-pane="breaks"] [data-every="15"]');
  await wait($('.ep-btn .cut'));
  assert.equal(await state(`return store.get('breaks')[${JSON.stringify(show.id)}].every`), 15);
  await capture('breaks');
  console.log('PASS title pages, the recap and ad breaks');

  await click('#btn-settings');
  for (const [name, shown] of [['library', '[data-do=scan]'], ['subtitles', '.toggle[name=autoSync]'], ['concierge', 'select, .field'],
    ['playback', '[data-skip-mode=ask][aria-pressed=true]'], ['phone', '.toggle[name=enabled]'], ['ads', '.toggle[name=enabled]:checked']]) {
    await click(`.settings nav [data-page=${name}]`);
    await wait($(`.settings[data-page=${name}] ${shown}`));
    if (name === 'playback') await wait($('[data-prefetch="16"][aria-pressed=true]') + ` && [...document.querySelectorAll('.field')].some(field => field.textContent.includes('Previews, '))`);
    if (name === 'ads') await wait($('[data-leveling=true][aria-pressed=true]') + ' && ' + $('[data-shuffle=true][aria-pressed=true]'));
    await capture('settings-' + name);
  }
  console.log('PASS every Settings page');

  await run(`(() => { const input = ${$('#search-input')}; input.value = 'passing train'; input.dispatchEvent(new Event('input')); })()`);
  await click('.search header .toggle');
  await wait($('.moments [data-hit] img') + "?.src.startsWith('data:image/jpeg')");
  await capture('moments');
  console.log('PASS finding a line and its picture');

  const status = await run('window.kinoir.setAir({ enabled: true })');
  await run(`import('./js/views.js').then(views => views.playItem(${JSON.stringify(movie.id)}))`);
  await opened(1);
  if (output && !background) { await delay(1800); player.command(['__snapshot', path.join(output, 'controls.png')]); }
  let phone;
  if (status.pairUrl) {
    phone = new BrowserWindow({ width: 393, height: 852, show: false, webPreferences: { backgroundThrottling: false, partition: 'moon-phone' } });
    await phone.loadURL(status.pairUrl);
    await wait($('#playing') + '?.hidden === false', phone);
    await capture('phone', phone);
    for (const next of ['Play', 'Pause']) {
      await click('.transport [data-cmd=pause]', phone);
      await wait($('.transport [data-cmd=pause]') + `.getAttribute('aria-label') === '${next}'`, phone);
    }
    console.log('PASS a paired phone pauses and resumes');
  } else console.log('SKIPPED the phone: this Mac is on no network');

  const ad = $('#intermission .screen video');
  player.command(['script-message', 'kinoir', 'cut']);
  await wait(ad + '?.currentTime > .1');
  await capture('ad');
  const first = await run(ad + '.src'), muted = await run(ad + '.muted');
  await click('#intermission [data-mute]');
  await wait(ad + '.muted === ' + !muted);
  await wait($('#intermission [data-skip]') + '.disabled === false');
  await click('#intermission [data-skip]');
  await wait(ad + `.src !== ${JSON.stringify(first)} && ` + ad + '.currentTime > .1');
  await click('#intermission [data-return]');
  await wait('!' + $('#intermission'));
  console.log('PASS an ad break: mute, skip and back to the film');

  await delay(1100);
  player.command(['script-message', 'kinoir', 'ask']);
  await wait($('.ask figure img') + "?.src.startsWith('data:image/jpeg')");
  assert.ok(await run("flowEvents.find(event => event.type === 'ask').colors.length > 10"));
  await capture('ask');
  await click('#intermission [data-return]');
  await wait('!' + $('#intermission'));
  console.log('PASS Ask shows the paused picture');

  if (phone) {
    await run('window.kinoir.getAirStatus().then(({ devices }) => window.kinoir.setAir({ forget: devices[0].id }))');
    await wait($('h1') + "?.textContent === 'Pair again'", phone);
    phone.destroy();
  }
  const control = action => run(`window.kinoir.screenControl({ action: '${action}' })`);
  // The film is shorter than its programme, so a channel may be between two of them when the button is pressed. Then press again.
  const toGuide = async () => { while (!await run(`Boolean(${$('.guide')})`)) { await control('guide'); await delay(100); } };
  await toGuide();
  await click('[data-start]');
  await opened(2);
  await control('channel-up');
  await opened(3);
  await toGuide();
  console.log('PASS changing channels and back to the guide');

  if (background) assert.equal(win.isVisible(), false);
  assert.deepEqual(errors.filter(message => !/ERR_BLOCKED_BY_CLIENT/.test(message)), []);
  assert.equal(library.length, await state('return state.library.length'));
}

setTimeout(() => { console.error('The walk took too long'); app.exit(1); }, 120000).unref();
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));
walk().catch(error => { console.error(error); app.once('will-quit', () => app.exit(1)); }).finally(() => app.quit());
