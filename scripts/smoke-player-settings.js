/* Exercise the AppKit controls and sample pixels from the same window a viewer sees.
   Loaded only by smoke-mpv-embed --check-ui. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { nativeImage, screen } = require('electron');
const { setTimeout: delay } = require('node:timers/promises');

function buildWindowHelper(tmp) {
  const headers = execFileSync('node', ['-p', "require('path').resolve(process.execPath, '../../include/node')"], { encoding: 'utf8' }).trim();
  const helper = path.join(tmp, 'player-ui-test.node');
  execFileSync('clang++', ['-std=c++17', '-fobjc-arc', '-bundle', '-undefined', 'dynamic_lookup', '-I' + headers,
    '-framework', 'AppKit', '-framework', 'ScreenCaptureKit', '-framework', 'MediaPlayer',
    path.join(__dirname, 'player-ui-test.mm'), '-o', helper]);
  const ui = require(helper);
  ui.nowPlaying = () => JSON.parse(ui.nowPlayingJSON());
  return ui;
}

function rgb(image, x, y) {
  const [blue, green, red] = image.crop({ x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 }).toBitmap();
  return [red, green, blue];
}

async function expectPicture(ui, label, check) {
  const deadline = Date.now() + 4500;
  let previous;
  do {
    try {
      const png = await ui.capture();
      const image = nativeImage.createFromBuffer(png);
      const result = check(image);
      if (result === true) return png;
      previous = result || 'unexpected pixels';
    } catch (error) { previous = error; }
    await delay(80);
  } while (Date.now() < deadline);
  throw new Error(label + ': ' + previous);
}

function checkEpisode(ui, index) {
  return expectPicture(ui, 'visible episode ' + index, image => {
    const { width, height } = image.getSize();
    const [r, g, b] = rgb(image, width / 2, height / 2);
    return g < 80 && (index ? b > 160 && r < 80 : r > 160 && b < 80);
  });
}

function makeChart(tmp) {
  const file = path.join(tmp, 'alignment.mkv');
  const subtitle = path.join(tmp, 'captions.srt');
  fs.writeFileSync(subtitle, '1\n00:00:20,000 --> 00:00:25,000\nAlignment check\n');
  const chapters = path.join(tmp, 'chapters.ffmeta');
  fs.writeFileSync(chapters, ';FFMETADATA1\n' + [[0, 7, 'Opening'], [7, 24, 'Alignment'], [24, 35, 'Credits']]
    .map(([start, end, title]) => '[CHAPTER]\nTIMEBASE=1/1\nSTART=' + start + '\nEND=' + end + '\ntitle=' + title + '\n').join(''));
  const video = ['color=0x45495f:s=640x360:r=10', 'drawgrid=w=32:h=36:t=1:c=0xcdd4df@0.18',
    ...[[0, 0, 'red'], [1, 0, 'lime'], [0, 1, 'blue'], [1, 1, 'yellow']].map(([x, y, color]) =>
      'drawbox=x=' + (120 + 320 * x) + ':y=' + (65 + 180 * y) + ':w=80:h=50:c=' + color + ':t=fill')].join(',');
  execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', video, '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-i', subtitle,
    '-f', 'ffmetadata', '-i', chapters, '-map_chapters', '3',
    '-map', '0:v', '-map', '1:a', '-map', '1:a', '-map', '2:s', '-t', '35', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-c:s', 'srt', '-metadata:s:a:0', 'title=Main mix', '-metadata:s:a:1', 'title=Commentary',
    '-metadata:s:s:0', 'title=Captions', '-metadata:s:s:0', 'language=eng', file]);
  return file;
}

function markers(image, portrait) {
  const { width, height } = image.getSize();
  const aspect = portrait ? 9 / 16 : 16 / 9;
  const w = Math.min(width, height * aspect), h = w / aspect;
  return [[-1,-1],[1,-1],[-1,1],[1,1]].map(([x, y]) => {
    const [r, g, b] = rgb(image, width / 2 + x * w / 4, height / 2 + y * h / 4);
    if (r > 140 && g < 90 && b < 90) return 'R';
    if (r < 90 && g > 140 && b < 90) return 'G';
    if (r < 90 && g < 90 && b > 140) return 'B';
    if (r > 140 && g > 140 && b < 90) return 'Y';
    return '?';
  }).join('');
}

async function checkSettings({ ui, player, win, tmp, onEvent, eventFor, attached, waitFor }) {
  const id = 16, file = makeChart(tmp);
  const output = process.env.KINOIR_SMOKE_CAPTURES;
  async function snapshot(name) {
    if (!output) return;
    fs.mkdirSync(output, { recursive: true });
    const file = path.join(output, name + '.png');
    try {
      const png = await expectPicture(ui, name, image => {
        const { width, height } = image.getSize();
        const [r, g, b] = rgb(image, Math.round(width * 0.045) + 49, height - 53);
        return r > 225 && g > 220 && b > 205 && markers(image, false).startsWith('RG');
      });
      fs.writeFileSync(file, png);
    } catch (error) {
      player.command(['__snapshot', file]);
      console.log(name + ' saved as controls only (window capture unavailable).');
    }
  }
  let query = 0;
  async function readProperty(name) {
    const prefix = 'check-' + ++query + '-';
    player.command(['expand-properties', 'script-message', 'kinoir', prefix + '${=' + name + '}']);
    return (await eventFor(id, new RegExp('^' + prefix))).type.slice(prefix.length);
  }
  async function property(name, expected) {
    assert.equal(await readProperty(name), expected, name);
  }
  function show() { player.command(['__snapshot', path.join(tmp, 'hud.png')]); }
  function openSettings() { show(); ui.control('Player settings', 'click'); }
  const close = () => ui.control('Close settings', 'click');
  const section = name => ui.control('Settings section', name);
  const rotation = value => ui.control('Clockwise rotation', value + '°');
  const picture = async (portrait, pattern) => {
    // Read the VO's rendered window frame, including rotation and letterboxing, even when macOS
    // starts a Space transition. Episode-switch checks separately sample the composited window.
    const shot = path.join(tmp, 'video-frame.png');
    const deadline = Date.now() + 5000;
    let actual;
    do {
      fs.rmSync(shot, { force: true });
      player.command(['screenshot-to-file', shot, 'window']);
      await waitFor(() => fs.existsSync(shot) && !nativeImage.createFromPath(shot).isEmpty(), 'mpv video frame');
      actual = markers(nativeImage.createFromPath(shot), portrait);
      if (actual === pattern) return;
      await delay(80);
    } while (Date.now() < deadline);
    throw new Error('Expected rendered corners ' + pattern + ', got ' + actual);
  };
  async function rotateMirrored(angle, shader, pattern) {
    openSettings(); rotation(angle); close();
    // Rotation changes the shader axis asynchronously. Wait for mpv's final list before sampling it.
    const deadline = Date.now() + 5000;
    let active;
    do {
      active = (await readProperty('glsl-shaders')).match(/flip-[xy]\.glsl/g);
      if (active?.length === 1 && active[0] === shader) return picture(angle === 90, pattern);
      await delay(80);
    } while (Date.now() < deadline);
    assert.deepEqual(active, [shader]);
  }

  const series = { s: 1, e: 0, seasons: [
    { name: 'Season 1', episodes: ['First light', null] },
    { name: 'Season 2', episodes: ['Four corners', 'Focus'] }
  ] };
  await player.play(win, file, { requestId: id, title: 'Alignment chart', episode: 'S2 · E1 — Four corners', hasNext: true, series }, '', onEvent);
  await eventFor(id, 'loaded');
  await attached();
  const { value: duration } = await eventFor(id, 'duration');
  await waitFor(() => {
    const info = ui.nowPlaying();
    return info.playing && info.rate === 1 && info.duration === duration;
  }, 'Now Playing registration');
  const nowPlaying = ui.nowPlaying();
  assert.equal(nowPlaying.title, 'Alignment chart');
  assert.equal(nowPlaying.episode, 'S2 · E1 — Four corners');
  assert.equal(nowPlaying.next, true);
  player.command(['set', 'pause', 'yes']);
  await waitFor(() => ui.nowPlaying().paused && ui.nowPlaying().rate === 0, 'Now Playing pauses with the player');
  // Only the corner colors are compared. Keep large Retina PNGs cheap to write on a busy Mac.
  player.command(['set', 'screenshot-high-bit-depth', 'no']);
  player.command(['set', 'screenshot-png-compression', '1']);
  await picture(true, 'BRYG');
  openSettings();
  assert.equal(ui.control('Clockwise rotation'), '90°');
  rotation(0);
  close();
  await picture(false, 'RGBY');
  show();
  await snapshot('hud');
  const position = await readProperty('time-pos');
  ui.hoverTimeline(0.5);
  assert.match(ui.control('Seek preview'), /^0:17\s+·\s+Alignment$/);
  await property('time-pos', position);
  await snapshot('timeline');
  ui.control('Episodes and chapters', ['Chapters', 'Alignment']);
  await waitFor(() => ui.control('Playback position') >= 7, 'seek to the second chapter');
  await property('chapter', '1');
  await waitFor(() => Math.abs(ui.nowPlaying().position - 7) < 0.2, 'Now Playing position reflects a paused seek');
  player.command(['keypress', 'PGDWN']);
  await waitFor(() => ui.control('Playback position') >= 24, 'Page Down seeks to the third chapter');
  player.command(['keypress', 'PGDWN']); // stays at the last chapter
  await property('chapter', '2');
  player.command(['keypress', 'PGUP']);
  await waitFor(() => ui.control('Playback position') < 24, 'Page Up returns to the previous chapter');
  await property('chapter', '1');

  for (const [angle, pattern] of [[180, 'YBGR'], [270, 'GYRB'], [90, 'BRYG']]) {
    openSettings(); rotation(angle); close();
    await picture(angle !== 180, pattern);
  }
  openSettings();
  ui.control('Horizontal', 'click');
  close();
  await picture(true, 'RBGY');
  await rotateMirrored(0, 'flip-x.glsl', 'GRYB');
  await rotateMirrored(90, 'flip-y.glsl', 'RBGY');
  openSettings();
  ui.control('Vertical', 'click');
  close();
  await picture(true, 'GYRB');
  openSettings();
  ui.control('Horizontal', 'click');
  ui.control('Vertical', 'click');
  rotation(0);
  ui.control('Picture size', 'Fill');
  await property('panscan', '1.000000');
  ui.control('Picture size', 'Fit');
  ui.control('Playback speed', '1.5×');
  await property('speed', '1.500000');
  await picture(false, 'RGBY');
  await snapshot('video-settings');
  section('Audio');
  ui.control('Audio track', 'Commentary');
  await property('aid', '2');
  assert.equal(ui.control('Audio output'), 'System default');
  const devices = Number(await readProperty('audio-device-list/count'));
  assert.ok(devices >= 1);
  if (devices > 1) {
    const name = await readProperty('audio-device-list/1/name');
    ui.control('Audio output', await readProperty('audio-device-list/1/description'));
    await property('audio-device', name);
    ui.control('Audio output', 'System default');
    await property('audio-device', 'auto');
    console.log('Selected a live audio output and restored the system default.');
  } else console.log('Only the system default audio output was available.');
  ui.control('Audio delay in seconds', '-0.05');
  await property('audio-delay', '-0.050000');
  ui.control('Audio delay in seconds', '0.10');
  await property('audio-delay', '0.100000');
  await snapshot('audio-settings');
  ui.control('Reset audio delay', 'click');
  await property('audio-delay', '0.000000');
  await property('aid', '2');
  section('Subtitles');
  ui.control('Subtitle track', 'Captions (eng)');
  await property('sid', '1');
  ui.control('Subtitle track', 'Off');
  await property('sid', 'no');
  ui.control('Subtitle size', '150%');
  await property('sub-scale', '1.500000');
  ui.control('Subtitle delay in seconds', '0.25');
  await property('sub-delay', '0.250000');
  await snapshot('subtitle-settings');
  close();

  show(); ui.control('Picture in picture', 'click');
  await attached(true);
  await waitFor(() => player.command(['__info']).includes('480, 270'), 'compact PiP size');
  show();
  const pip = await expectPicture(ui, 'compact PiP transport', image => {
    const { width, height } = image.getSize();
    if (width !== 480 || height !== 270) return false;
    const [r, g, b] = rgb(image, width / 2 - 11, height - 30);
    return r > 225 && g > 220 && b > 205;
  });
  if (output) fs.writeFileSync(path.join(output, 'pip.png'), pip);
  ui.control('Episodes and chapters', ['Previous episode']);
  const previous = await eventFor(id, 'episode');
  assert.deepEqual([previous.s, previous.e], [0, 0]);
  ui.control('Next episode', 'click');
  await eventFor(id, 'next');
  openSettings(); section('Subtitles');
  ui.control('Find subtitles online…', 'click');
  await eventFor(id, 'subs');
  await attached();
  assert.ok(win.isSimpleFullScreen());
  openSettings(); section('Video');
  rotation(90);
  ui.control('Horizontal', 'click');
  ui.control('Picture size', 'Fill');
  await player.stop();
  const reopened = id + 1;
  await player.play(win, file, { requestId: reopened }, '', onEvent);
  await eventFor(reopened, 'loaded');
  player.command(['set', 'pause', 'yes']);
  openSettings();
  assert.equal(ui.control('Clockwise rotation'), '90°');
  assert.equal(ui.control('Horizontal'), '1');
  assert.equal(ui.control('Picture size'), 'Fill');
  ui.control('Picture size', 'Fit');
  close();
  await picture(true, 'RBGY');
  openSettings(); ui.control('Horizontal', 'click'); close();
  await picture(true, 'BRYG');

  const home = screen.getDisplayMatching(win.getBounds());
  const other = screen.getAllDisplays().find(display => display.id !== home.id);
  if (other) {
    const expectProfile = (angle, size, vertical) => waitFor(() =>
      ui.control('Clockwise rotation') === angle + '°' && ui.control('Picture size') === size &&
      ui.control('Vertical') === String(vertical), 'display profile ' + [angle, size, vertical].join('/'));
    player.command(['script-message', 'kinoir', 'fullscreen']);
    await waitFor(() => !win.isSimpleFullScreen(), 'windowed playback for display move');
    const original = win.getBounds(), area = other.workArea;
    const width = Math.min(original.width, area.width), height = Math.min(original.height, area.height);
    openSettings();
    win.setBounds({ x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2), width, height });
    await expectProfile(0, 'Fit', 0);
    rotation(180); ui.control('Picture size', 'Fill'); ui.control('Vertical', 'click');
    await expectProfile(180, 'Fill', 1);
    win.setBounds(original);
    await expectProfile(90, 'Fit', 0);
    close();
    await picture(true, 'BRYG');
    player.setPip(true);
    await attached(true);
    ui.movePipToDisplay(other.id);
    openSettings();
    await expectProfile(180, 'Fill', 1);
    ui.control('Picture size', 'Fit'); close();
    await picture(false, 'GRYB');
    player.setPip(false);
    await attached();
    openSettings(); await expectProfile(90, 'Fit', 0); close();
    await picture(true, 'BRYG');
    console.log('Two-display test passed: attached window, independently moved PiP, and return to the original screen.');
  }
  await player.stop();
}

module.exports = { buildWindowHelper, checkEpisode, checkSettings };
