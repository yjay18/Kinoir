/* macOS. Speech is generated offline and saved in the disposable test profile. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';

function fixture(tmp) {
  const lines = [
    'The last boat will be here soon.', 'When?', 'I can see the lights on the other side of the water.',
    'We have time.', 'Are you sure you have the right schedule?', 'Please wait just a minute.',
    'What did you say?', 'The captain said he would come back before the storm.',
    'Listen to that wind.', 'Do you see the island?', 'Turn the lamp towards the shore.', 'It is getting late.'
  ];
  const voice = path.join(tmp, 'speech.aiff');
  const words = lines.map(line => {
    execFileSync('/usr/bin/say', ['-v', 'Samantha', '-o', voice, line]);
    return execFileSync(ffmpeg, ['-v', 'error', '-i', voice, '-ar', '16000', '-ac', '1', '-f', 's16le', 'pipe:1']);
  });
  const stamp = sec => new Date(Math.round(sec * 1000)).toISOString().slice(11,23).replace('.', ',');
  const pcm = [], cues = [];
  let seconds = 0;
  for (let i = 0; i < 48; i++) {
    const gap = i ? .45 + (i*i*31 + i*7) % 29 / 11 : 4;
    pcm.push(Buffer.alloc(Math.round(gap * 16000) * 2));
    seconds += gap;
    const index = (i * 7 + Math.floor(i / 12)) % lines.length;
    pcm.push(words[index]);
    const end = seconds + words[index].length / 32000;
    cues.push([seconds, end, lines[index]]);
    seconds = end;
  }
  function srt(offset, speed) {
    return cues.map(([a,b,text], i) => `${i+1}\n${stamp((a-offset)/speed)} --> ${stamp((b-offset)/speed)}\n${text}\n\n`).join('');
  }
  const file = path.join(tmp, 'film.mkv'), sidecar = path.join(tmp, 'download.srt');
  const audio = path.join(tmp, 'speech.pcm'), embedded = path.join(tmp, 'embedded.srt');
  fs.writeFileSync(audio, Buffer.concat(pcm));
  fs.writeFileSync(embedded, srt(1.45, 1));
  fs.writeFileSync(sidecar, srt(-.7, 25/24));
  const image = process.env.KINOIR_FIXTURE_STILL;
  const picture = image ? ['-loop', '1', '-framerate', '2', '-i', image] : ['-f', 'lavfi', '-i', 'color=0x203040:s=640x360:r=2'];
  const chapters = path.join(tmp, 'chapters.txt');
  fs.writeFileSync(chapters, ';FFMETADATA1\n' + ['Arrival','First watch','The storm','Daybreak'].map((title,i) =>
    `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.floor(i*seconds*250)}\nEND=${Math.floor((i+1)*seconds*250)}\ntitle=${title}\n`).join(''));
  execFileSync(ffmpeg, ['-v','error',...picture, '-f','s16le','-ar','16000','-ac','1','-i',audio,'-i',embedded,'-i',chapters,
    '-map','0:v','-map','1:a','-map','2:s','-map_chapters','3','-metadata:s:s:0','language=eng','-disposition:s:0','default',
    '-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-c:a','pcm_s16le','-c:s','srt','-t',String(seconds),file]);
  return { file, sidecar, cues };
}

const { app, BrowserWindow } = require('electron');
const { buildWindowHelper } = require('./smoke-player-settings');
const player = process.env.KINOIR_SMOKE_APP
  ? require(path.join(path.resolve(process.env.KINOIR_SMOKE_APP), 'Contents/Resources/app.asar/electron/mpvembed'))
  : require('../electron/mpvembed');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kinoir-sub-sync-'));
app.setPath('userData', path.join(tmp, 'user-data'));

app.whenReady().then(async () => {
  let win;
  try {
    const { file, sidecar, cues } = fixture(tmp);
    const original = fs.readFileSync(sidecar);
    const ui = buildWindowHelper(tmp);
    const events = [];
    let query = 0;
    async function until(fn, label) {
      const end = Date.now() + 12000;
      do {
        const value = await fn();
        if (value) return value;
        await delay(80);
      } while (Date.now() < end);
      throw new Error('Timed out waiting for ' + label + ' | ' + JSON.stringify(events.slice(-3)));
    }
    async function read(name) {
      const prefix = 'property-' + ++query + '-';
      player.command(['expand-properties', 'script-message', 'kinoir', prefix + '${=' + name + '}']);
      const event = await until(() => events.find(e => e.type.startsWith(prefix)), name);
      return event.type.slice(prefix.length);
    }
    const near = (name, value, tolerance = .00001) => until(async () =>
      Math.abs(Number(await read(name)) - value) < tolerance, name + ' near ' + value);
    async function capture(name) {
      const dir = process.env.KINOIR_SMOKE_CAPTURES;
      if (!dir) return;
      fs.mkdirSync(dir, { recursive: true });
      await delay(350);
      fs.writeFileSync(path.join(dir, 'Build-' + name + '.png'), await ui.capture());
    }
    win = new BrowserWindow({ width: 1100, height: 680, fullscreenable: false, backgroundColor: '#000000' });
    await win.loadURL('data:text/html,<title>Speech alignment test</title>');
    app.focus({ steal: true });
    const title = process.env.KINOIR_FIXTURE_TITLE || 'First watch';
    await player.play(win, file, { requestId: 1, title }, '', e => events.push(e));
    await until(() => events.some(e => e.type === 'loaded'), 'playback');
    player.command(['set','pause','yes']);
    player.command(['set','mute','yes']);
    player.command(['set','sid','1']);
    player.command(['seek','48','absolute+exact']);
    await near('sid', 1);
    await delay(400);
    player.command(['__snapshot', path.join(tmp, 'hud.png')]);
    await capture('Lamp');
    ui.control('Player settings','click');
    ui.control('Settings section','Subtitles');
    ui.control('Subtitle delay in seconds','0.25');
    await near('sub-delay', .25);
    ui.control('Auto-sync subtitles','click');
    await near('sub-delay', 1.45, .16);
    await near('sub-speed', 1);
    console.log('Embedded delay', await read('sub-delay'));
    await delay(3700);
    await capture('Subtitles');
    ui.control('Undo subtitle sync','click');
    await near('sub-delay', .25);
    ui.control('Reset subtitle delay','click');
    await near('sub-delay', 0);
    ui.control('Close settings','click');
    player.addSubtitle(sidecar, true);
    await near('sub-speed', 25/24);
    await near('sub-delay', -.7, .16);
    console.log('External delay and rate', await read('sub-delay'), await read('sub-speed'));
    for (const [a,b,text] of [cues[3], cues.at(-3)]) {
      player.command(['seek', String((a + b) / 2), 'absolute+exact']);
      await until(async () => await read('sub-text') === text, 'correct visible dialogue at ' + a);
    }
    assert.deepEqual(fs.readFileSync(sidecar), original);
    player.command(['set','sid','1']);
    await near('sub-speed', 1);
    await near('sub-delay', 0);
    console.log('PASS: embedded speech sync, undo, download auto-sync, drift, file integrity and track switch.');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await player.stop();
    win?.destroy();
    fs.rmSync(tmp, { recursive: true, force: true });
    app.exit(process.exitCode || 0);
  }
});
