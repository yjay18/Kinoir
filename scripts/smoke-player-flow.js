// Run Kinoir's main process, preload, renderer and player together with a temporary library.
// It stays off the screen, except with --check-ui, which presses the player's own controls.
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kinoir-flow-'));
const root = process.env.KINOIR_SMOKE_APP
  ? path.join(path.resolve(process.env.KINOIR_SMOKE_APP), 'Contents/Resources/app.asar') : path.join(__dirname, '..');
app.setPath('userData', path.join(tmp, 'profile'));
app.setPath('logs', path.join(tmp, 'logs'));
process.env.KINOIR_DATA_ROOT = tmp;
process.env.KINOIR_PORT = '47382';
const checkUi = process.argv.includes('--check-ui');
if (!checkUi) require('./hidden')(root);

async function checkFlow() {
  const first = path.join(tmp, 'first.mp4'), second = path.join(tmp, 'second.mp4');
  fs.writeFileSync(first, 'Damaged video fixture');
  execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'color=0x5d6682:s=640x360:r=24', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', second]);
  fs.mkdirSync(path.join(tmp, 'library'));
  fs.writeFileSync(path.join(tmp, 'library/library.json'), JSON.stringify({ library: [{
    id: 'projection', title: 'Projection study', type: 'show', seasons: [{ episodes: [
      { title: 'Alignment', localPath: first }, { title: 'Focus', localPath: second }
    ] }]
  }] }));

  // Hold a real library lookup so the user can see slow-open recovery before the decoder reports the bad file.
  const server = require(path.join(root, 'electron/server'));
  const readLibrary = server.readLibrary;
  let gate;
  server.readLibrary = async (...args) => { if (gate) await gate.promise; return readLibrary(...args); };
  const created = once(app, 'browser-window-created');
  require(path.join(root, 'electron/main'));
  const [, win] = await created;
  await once(win.webContents, 'did-finish-load');
  const evaluate = expression => win.webContents.executeJavaScript(expression);
  const wait = async (condition, timeout = 10000) => {
    const check = typeof condition === 'function' ? condition : () => evaluate(condition);
    const deadline = Date.now() + timeout;
    do { if (await check()) return; await delay(80); } while (Date.now() < deadline);
    throw new Error('Timed out waiting for ' + condition);
  };
  const click = async selector => {
    const element = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await wait(element + ' !== null');
    await evaluate(element + '.click()');
  };
  const screenshot = async name => {
    const dir = process.env.KINOIR_SMOKE_CAPTURES;
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  const settings = async (seconds, previous) => {
    await click('#btn-settings');
    await click('.settings nav [data-page=playback]');
    await wait(`document.querySelector('[data-up-next-seconds="${previous}"]')?.getAttribute('aria-pressed') === 'true'`);
    await click(`[data-up-next-seconds="${seconds}"]`);
    await click('#btn-back');
  };
  const firstEpisode = '[data-play="projection"][data-e="0"]';
  const loaded = "window.flowEvents.filter(e => e.type === 'loaded').length";
  await click('#welcome-later');
  await evaluate("import('./js/state.js').then(({ state }) => { state.settings.reduceEffects = true; })");     // no previews of the damaged file
  await settings(0, 8);
  await evaluate("window.flowEvents = []; window.kinoir.onEmbeddedEvent(e => window.flowEvents.push(e)); true");
  await click('[data-open="projection"]');
  gate = Promise.withResolvers();
  await click(firstEpisode);
  await wait("document.querySelector('[data-player-recovery] h2')?.textContent === 'Still opening the video'", 27000);
  assert.equal(await evaluate("document.activeElement.dataset.recoveryAction"), 'retry');
  await screenshot('slow-open');
  gate.resolve(); gate = null;
  await wait("document.querySelector('[data-player-recovery] h2')?.textContent === 'Couldn’t play this file'");
  await screenshot('recovery');
  fs.copyFileSync(second, first);
  await click('[data-recovery-action="retry"]');
  await wait(loaded + ' === 1');
  await wait("Boolean(document.querySelector('.up-next'))");
  assert.equal(await evaluate("document.querySelector('.up-next [data-un-count]') === null"), true);
  await click('.up-next [data-next-episode]');
  await wait(loaded + ' === 2');
  await wait("Boolean(document.querySelector('.hero-detail'))");
  await settings(5, 0);
  await click(firstEpisode);
  await wait("Boolean(document.querySelector('.up-next [data-un-count]'))");
  assert.equal(await evaluate("document.querySelector('.un-bar').value > 0 && !document.querySelector('[data-embedded-opening]')"), true);
  await screenshot('up-next');
  await wait(loaded + ' === 4');
  await wait("Boolean(document.querySelector('.hero-detail'))");
  assert.equal(await evaluate("JSON.parse(localStorage.getItem('kinoir:settings')).upNextSeconds"), 5);
  console.log('Player flow passed: slow library lookup, decoder error, Retry, manual and five-second advance, return to episode details.');
  if (checkUi) {
    const ui = require('./smoke-player-settings').buildWindowHelper(tmp);
    const player = require(path.join(root, 'electron/mpvembed'));
    await click(firstEpisode);
    await wait(loaded + ' === 5');
    ui.mediaCommand('pause');
    await wait(() => ui.nowPlaying().paused);
    ui.control('Picture in picture', 'click');
    await wait("window.flowEvents.some(e => e.type === 'pip' && e.value)");
    ui.mediaCommand('play');
    await wait(() => ui.nowPlaying().playing);
    ui.mediaCommand('toggle');
    await wait(() => ui.nowPlaying().paused);
    ui.mediaCommand('next');
    await wait(loaded + ' === 6');
    player.command(['set', 'pause', 'yes']);
    assert.match(player.command(['__info']), /pip=1/);
    assert.equal(ui.nowPlaying().episode, 'S1 E2 Focus');
    assert.throws(() => ui.mediaCommand('next'), /unavailable/);
    ui.control('Episodes and chapters', ['Previous episode']);
    await wait(loaded + ' === 7');
    player.command(['set', 'pause', 'yes']);
    assert.match(player.command(['__info']), /pip=1/);
    assert.throws(() => ui.control('Episodes and chapters', ['Previous episode']), /disabled/);
    assert.throws(() => ui.control('Episodes and chapters', ['Chapters']), /Missing menu item/);
    ui.control('Episodes and chapters', ['Season 1', 'S1 E2 Focus']);
    await wait(loaded + ' === 8');
    player.command(['set', 'pause', 'yes']);
    assert.match(player.command(['__info']), /pip=1/);
    const selections = await evaluate("window.flowEvents.filter(e => e.type === 'episode').map(e => [e.s, e.e])");
    assert.deepEqual(selections, [[0, 0], [0, 1]]);
    ui.control('Back to Kinoir', 'click');
    await wait("window.flowEvents.some(e => e.type === 'back')");
    await wait(() => ui.nowPlaying().title === null);
    console.log('Native episode selection, play/pause and Now Playing Next worked in PiP.');
  }
}

app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));
checkFlow().catch(error => {
  console.error(error);
  app.once('will-quit', () => app.exit(1));
}).finally(() => app.quit());
