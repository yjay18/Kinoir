/* Native macOS regression: generated clips only, with disposable app data.
   Run after build:mpv-embed; requires ffmpeg and an installed libmpv. */
const { app, BrowserWindow, powerSaveBlocker, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const player = process.env.KINOIR_SMOKE_APP
  ? require(path.join(path.resolve(process.env.KINOIR_SMOKE_APP), 'Contents/Resources/app.asar/electron/mpvembed'))
  : require('../electron/mpvembed');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kinoir-player-smoke-'));
app.setPath('userData', path.join(tmp, 'user-data'));
const events = [], signal = new EventEmitter(), blockers = new Set();
const startBlocker = powerSaveBlocker.start.bind(powerSaveBlocker);
const stopBlocker = powerSaveBlocker.stop.bind(powerSaveBlocker);
powerSaveBlocker.start = type => { const id = startBlocker(type); blockers.add(id); return id; };
powerSaveBlocker.stop = id => { blockers.delete(id); stopBlocker(id); };
const onEvent = event => { events.push(event); signal.emit('event'); };

function waitFor(check, label) {
  return new Promise((resolve, reject) => {
    const done = () => {
      try {
        const value = check();
        if (!value) return;
        clearInterval(interval); clearTimeout(timeout);
        signal.removeListener('event', done);
        resolve(value);
      } catch (error) {
        clearInterval(interval); clearTimeout(timeout);
        signal.removeListener('event', done);
        reject(error);
      }
    };
    const interval = setInterval(done, 50);
    const timeout = setTimeout(() => {
      clearInterval(interval); signal.removeListener('event', done);
      reject(new Error('Timed out: ' + label + ' | ' + player.command(['__info'])));
    }, 10000);
    signal.on('event', done);
    done();
  });
}

function eventFor(id, type) {
  return waitFor(() => {
    assert.ok(!events.some(e => e.requestId === id && e.type === 'error'), 'native playback error for ' + id);
    return events.find(e => e.requestId === id && (typeof type === 'string' ? e.type === type : type.test(e.type)));
  }, type + ' for ' + id);
}

function attached(pip = false) {
  return waitFor(() => {
    const info = player.command(['__info']);
    return info.includes('attached=' + (pip ? '0' : '1')) && info.includes('pip=' + Number(pip)) && info;
  }, 'video window attachment');
}

app.whenReady().then(async () => {
  let win, ui, expectedRotation;
  try {
    const settings = process.argv.includes('--check-ui') && require('./smoke-player-settings');
    if (settings) {
      ui = settings.buildWindowHelper(tmp);
      ui.setupPictureDefaults();
      assert.equal(ui.prefersTabsAlways, true, 'AppKit Prefer tabs is Always in the smoke process');
    }
    const clips = ['640x360', '320x480'].map((size, i) => {
      const file = path.join(tmp, 'episode-' + i + '.mp4');
      execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
        '-i', 'color=c=' + (i ? 'blue' : 'red') + ':s=' + size + ':r=24',
        '-t', String(i ? 4 : 3), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
      return file;
    });
    win = new BrowserWindow({ width: 900, height: 600, fullscreenable: false, backgroundColor: '#000000' });
    await win.loadURL('data:text/html,<title>Kinoir player regression</title>');
    if (ui) {
      app.focus({ steal: true });
      console.log('Attached displays for profile checks:', screen.getAllDisplays().length);
      await settings.checkSettings({ ui, player, win, tmp, onEvent, eventFor, attached, waitFor });
      expectedRotation = 'rotation-90';
      console.log('Player settings passed, including chapter jumps, seek preview, episode navigation, audio output and delay.');
    }
    const play = async (id, index) => {
      assert.equal(await player.play(win, clips[index], { requestId: id, title: 'Test ' + id }, '', onEvent), true);
      await eventFor(id, 'loaded');
      player.command(['expand-properties', 'script-message', 'kinoir', 'rotation-${video-rotate}']);
      const rotation = await waitFor(() => events.find(e => e.requestId === id && /^rotation-(0|90|180|270)$/.test(e.type)), 'rotation');
      expectedRotation ??= rotation.type;
      assert.equal(rotation.type, expectedRotation);
      const duration = await eventFor(id, 'duration');
      assert.ok(Math.abs(duration.value - (index ? 4 : 3)) < 0.1, 'duration belongs to incoming episode');
      await eventFor(id, 'time');
      const info = await attached();
      for (const field of ['childTabs', 'parentTabs']) {
        assert.ok(Number(info.match(new RegExp(field + '=(\\d+)'))[1]) <= 1, 'no merged window tabs');
      }
      assert.equal(win.isSimpleFullScreen(), true);
      assert.equal(win.isFullScreen(), false);
      await waitFor(() => player.command(['__info']).includes('frameMatchesParent=1'),
        'fullscreen video exactly covers its parent');
      await waitFor(() => blockers.size === 1, 'playing sleep prevention');
      if (ui) {
        try { await settings.checkEpisode(ui, index); }
        catch (error) { throw new Error('Episode ' + id + ' | ' + player.command(['__info']), { cause: error }); }
      }
      return info;
    };
    for (let id = 1; id <= 8; id++) await play(id, (id - 1) % 2);
    player.command(['set', 'pause', 'yes']);
    await waitFor(() => blockers.size === 0, 'pause releases sleep prevention');
    player.command(['set', 'pause', 'no']);
    await waitFor(() => blockers.size === 1, 'resume sleep prevention');
    player.setPip(true);
    await attached(true);
    assert.equal(win.isSimpleFullScreen(), false);
    player.setPip(false);
    await attached();
    assert.equal(win.isSimpleFullScreen(), true);
    player.command(['seek', '3.8', 'absolute']);
    await eventFor(8, 'eof');
    assert.equal(blockers.size, 0);
    if (ui) assert.equal(ui.nowPlaying().title, null, 'EOF clears Now Playing');
    player.hide();
    await play(9, 0);                         // same engine after EOF/hide
    const teardown = player.stop();
    const reopen = player.play(win, clips[1], { requestId: 10 }, '', onEvent);
    await teardown;
    assert.equal(await reopen, true);
    await eventFor(10, 'loaded');
    await attached();
    await player.stop();
    // Replace two requests while the engine is still opening its first file.
    await player.play(win, clips[0], { requestId: 11 }, '', onEvent);
    const second = player.play(win, clips[1], { requestId: 12 }, '', onEvent);
    const latest = player.play(win, clips[0], { requestId: 13 }, '', onEvent);
    assert.equal(await second, false);
    assert.equal(await latest, true);
    await eventFor(13, 'loaded');
    await attached();
    await player.stop();
    await player.play(win, clips[0], { requestId: 14, pip: true }, '', onEvent);
    const pipReplacement = player.play(win, clips[1], { requestId: 15, pip: true }, '', onEvent);
    assert.equal(await pipReplacement, true);
    await eventFor(15, 'loaded');
    await attached(true);
    assert.equal(win.isSimpleFullScreen(), false);
    await player.stop();
    assert.equal(blockers.size, 0);
    assert.equal(win.isSimpleFullScreen(), false);
    if (ui) {
      assert.equal(ui.nowPlaying().title, null, 'stopping clears Now Playing');
      assert.throws(() => ui.mediaCommand('toggle'), /unavailable/);
    }
    if (ui) console.log('Composited window showed the correct video after each episode switch.');
    console.log('Native smoke passed: 8 successive loads, fullscreen frame alignment, EOF/hide, pause/resume, PiP, stop/reopen, rapid cancellation and PiP replacement.');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await player.stop();
    ui?.restorePictureDefaults();
    win?.destroy();
    fs.rmSync(tmp, { recursive: true, force: true });
    app.exit(process.exitCode || 0);
  }
});
