/* Native playback for local files. Prefer an optional managed IINA pack or the
   user's installed IINA instead of making the core application carry a second app. */

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

function firstExisting(paths) {
  for (const p of paths) { try { if (p && fs.existsSync(p)) return p; } catch { /* skip */ } }
  return null;
}

function resolvePlayer(resourcesDir, packsRoot) {
  const iina = firstExisting([
    packsRoot && path.join(packsRoot, 'iina', 'current', 'IINA.app', 'Contents', 'MacOS', 'iina-cli'),
    '/Applications/IINA.app/Contents/MacOS/iina-cli',
    resourcesDir && path.join(resourcesDir, 'iina', 'IINA.app', 'Contents', 'MacOS', 'iina-cli'),
    path.join(__dirname, '..', 'build', 'iina', 'IINA.app', 'Contents', 'MacOS', 'iina-cli')
  ]);
  if (iina) return { kind: 'iina', bin: iina };
  return null;
}

function launch(bin, args) {
  const child = spawn(bin, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => { /* surfaced to caller via existence checks */ });
  child.unref();
}

// Play in IINA. Returns the player kind used.
// playlist: optional array of additional file paths
function playNative(filePath, resourcesDir, packsRoot, title, playlist, pip) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('file not found');
  const player = resolvePlayer(resourcesDir, packsRoot);
  if (!player) throw new Error('IINA is not installed');
  const files = [filePath, ...(Array.isArray(playlist) ? playlist.filter(p => p && fs.existsSync(p)) : [])];
  if (pip) {
    launch(player.bin, ['--no-stdin', '--pip', ...(title ? [`--mpv-force-media-title=${title}`] : []), ...files]);
  } else {
    const appPath = player.bin.replace('/Contents/MacOS/iina-cli', '');
    launch('open', ['-a', appPath, ...files]);
  }
  return player.kind;
}

// Compatibility route for the old "open externally" button. It deliberately uses
// the same IINA-only path now, never Finder's/LaunchServices' default application.
function openExternal(filePath, resourcesDir = process.resourcesPath, packsRoot) {
  return playNative(filePath, resourcesDir, packsRoot);
}

// mpv/IINA "watch later" file text -> resume seconds, or null.
function parseWatchLater(text) {
  const m = String(text || '').match(/^start=([\d.]+)/m);
  const pos = m ? Number(m[1]) : NaN;
  return Number.isFinite(pos) && pos > 0 ? pos : null;
}

// Where IINA left off in a file: it keeps one small text file per video, named by
// the MD5 of the path. Missing file = never paused mid-way, or played to the end.
function watchLaterPosition(filePath, home = os.homedir()) {
  const name = crypto.createHash('md5').update(filePath).digest('hex').toUpperCase();
  const dir = path.join(home, 'Library', 'Application Support', 'com.colliderli.iina', 'watch_later');
  try { return parseWatchLater(fs.readFileSync(path.join(dir, name), 'utf8')); }
  catch { return null; }
}

module.exports = { resolvePlayer, playNative, openExternal, parseWatchLater, watchLaterPosition };
