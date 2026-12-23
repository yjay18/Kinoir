/* Play a generated movie through the same HTTP and HLS paths as an Air client.
   Only the local media server can be reached from this disposable window. */
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { saveLibrary, startServer } = require('../electron/server');
const media = require('../electron/media');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kinoir-air-'));
if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
app.setPath('userData', path.join(root, 'profile'));
app.on('quit', () => fs.rmSync(root, { recursive: true, force: true }));

app.whenReady().then(async () => {
  let win, server;
  try {
    const file = path.join(root, 'film.mkv'), lines = path.join(root, 'lines.srt'), languages = 8;
    const clock = s => `00:0${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    fs.writeFileSync(lines, Array.from({ length: 23 }, (_, i) =>
      `${i + 1}\n${clock(i * 4)},500 --> ${clock(i * 4 + 3)},500\nLine at ${i * 4}\n`).join('\n'));
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
      'color=0x465269:s=1920x1080:r=12', '-f', 'lavfi', '-i', 'anullsrc', '-i', lines, '-map', '0', '-map', '1',
      ...Array(languages).fill(['-map', '2']).flat(), '-t', '93', '-c:v', 'libx264',
      '-preset', 'ultrafast', '-g', '24', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-c:s', 'srt', file]);
    const movie = { id: 'test', type: 'movie', title: 'Air test', localPath: file };
    await saveLibrary(root, { library: [movie] });
    ({ server } = await startServer(path.join(__dirname, '..'), 0, root));
    const url = 'http://127.0.0.1:' + server.address().port;
    win = new BrowserWindow({ show: false, webPreferences: { autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false } });
    const page = win.webContents;
    page.setAudioMuted(true);
    const subtitles = [];
    page.session.webRequest.onBeforeRequest((req, cb) => {
      if (req.url.startsWith(url + '/subs/')) subtitles.push(req.url.slice(url.length + 6));
      cb({ cancel: !req.url.startsWith(url + '/') && !req.url.startsWith('blob:') });
    });
    if (process.env.KINOIR_AIR_DEBUG) {
      page.on('console-message', (_event, entry) => console.log(String(entry.message || entry).slice(0, 180)));
      page.session.webRequest.onCompleted(req => { if (req.url.includes('/hls/')) console.log(req.statusCode, req.method, req.url.slice(url.length)); });
      page.session.webRequest.onErrorOccurred(req => console.log('failed', req.url.slice(0,120), req.error));
    }
    const run = script => page.executeJavaScript(script);
    await win.loadURL(url + '/index.html');
    await run(`(async () => {
      const { state } = await import('./js/state.js');
      for (let i = 0; i < 80 && !state.library.some(m => m.id === 'test' && m.localPath); ++i)
        await new Promise(resolve => setTimeout(resolve, 50));
      if (!state.library.some(m => m.id === 'test' && m.localPath)) throw new Error('Temporary library unavailable');
      (await import('./js/views.js')).playItem('test');
    })()`);
    async function waitFor(height, time) {
      const before = Date.now();
      let state;
      do {
        state = await run(`(() => {
          const v = document.querySelector('#local-video');
          return [v.videoHeight, v.readyState, +document.querySelector('#air-position').value,
            document.querySelector('#player-status').textContent, v.paused, v.currentTime];
        })()`);
        if (state[0] === height && state[1] >= 2 && state[2] >= time && !state[4] && state[5] > .05) {
          console.log('Playing', state[0] + 'p at', state[2], 's after', Date.now() - before, 'ms');
          return;
        }
        await delay(50);
      } while (Date.now() - before < 15000);
      throw new Error('Expected ' + height + 'p at ' + time + 's, got ' + JSON.stringify(state));
    }
    await waitFor(1080, 0);
    // Reading a track means reading the whole film, and a browser has only six connections to spend.
    const shown = () => run(`(() => { const tracks = [...document.querySelector('#local-video').textTracks];
      return [tracks.length, ...tracks.filter(t => t.mode === 'showing').map(t => [...t.cues].slice(0, 2).map(c => c.startTime.toFixed(1) + ' ' + c.text).join())]; })()`);
    assert.deepEqual(subtitles, ['test/0/0/0/2.vtt']);
    assert.deepEqual(await shown(), [languages, '0.5 Line at 0,4.5 Line at 4']);
    const change = (id, value) => run(`{ const el = document.getElementById('${id}'); el.value = '${value}'; el.dispatchEvent(new Event('change')); }`);
    await change('air-position', 63);
    await waitFor(1080, 63);
    assert.deepEqual(await shown(), [languages, '0.0 Line at 60,1.5 Line at 64']);
    await change('air-quality', 720);
    await waitFor(720, 63);
    await change('air-quality', 0);
    await waitFor(1080, 63);
    await run("import('./js/views.js').then(m => m.goBack())");
    await delay(400);
    assert.equal(media.sessions.size, 0);
    console.log('PASS: source, one subtitle track of eight, seek, downscale, return at same position and teardown.');
  } catch (error) {
    console.error(error);
    for (const [key, stream] of media.sessions) console.log(key, stream.stderr, stream.error?.message, stream.done);
    process.exitCode = 1;
  } finally {
    win?.destroy();
    server?.close();
    media.killAllSessions();
    app.exit(process.exitCode || 0);
  }
});
