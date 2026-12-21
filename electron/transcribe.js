/* Voice-search transcription. Uses OpenAI when the user has a key configured,
   otherwise falls back to local whisper.cpp (same binary + model the subtitle
   generator uses). */

const { spawn } = require('child_process');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { resolveWhisper, resolveModelPath } = require('./subtitles.js');

const ffmpegPath = () => process.env.FFMPEG_PATH || 'ffmpeg';
const MAX_BYTES = 10 * 1024 * 1024;
const NEEDS_SETUP = 'Voice search needs an OpenAI key in Settings, or local Whisper ' +
  '(brew install whisper-cpp) with a generated subtitle model.';

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    proc.stdout.on('data', d => { out += d; });
    proc.stderr.on('data', d => { err += d; });
    proc.on('error', reject);
    proc.on('close', code => code === 0 ? resolve(out)
      : reject(new Error(err.split('\n').filter(Boolean).pop() || `${path.basename(bin)} exit ${code}`)));
  });
}

async function transcribeOpenAI(audio, mime, openaiKey) {
  const { OpenAI, toFile } = require('openai');
  const client = new OpenAI({ apiKey: openaiKey });
  try {
    const res = await client.audio.transcriptions.create({
      file: await toFile(audio, 'speech.webm', { type: mime }),
      model: 'gpt-4o-mini-transcribe'
    });
    return res.text;
  } catch (e) {
    // gpt-4o-mini-transcribe is new; older accounts only have whisper-1.
    const rejected = e.status === 400 || e.status === 404 || /model|does not exist/i.test(String(e.message));
    if (!rejected) throw e;
    const res = await client.audio.transcriptions.create({
      file: await toFile(audio, 'speech.webm', { type: mime }),
      model: 'whisper-1'
    });
    return res.text;
  }
}

async function transcribeLocal(audio, mime, packsRoot, resourcesDir) {
  const whisper = resolveWhisper(resourcesDir, packsRoot);
  const model = resolveModelPath(packsRoot);
  if (!whisper || !model) throw new Error(NEEDS_SETUP);

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kinoir-voice-'));
  try {
    const src = path.join(dir, 'clip' + (mime.includes('mp4') ? '.m4a' : '.webm'));
    const wav = path.join(dir, 'clip.wav');
    await fsp.writeFile(src, audio);
    // whisper.cpp wants 16 kHz mono WAV.
    await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', src,
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-y', wav]);
    // -nt: plain text, no timestamps, straight to stdout.
    const out = await run(whisper, ['-m', model, '-f', wav, '-l', 'auto', '-nt', '-np']);
    return out.trim();
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(NEEDS_SETUP);   // ffmpeg missing
    throw e;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

async function transcribe({ audio, mime, openaiKey, packsRoot, resourcesDir }) {
  const buf = Buffer.isBuffer(audio) ? audio : Buffer.from(audio || []);
  if (!buf.length) throw new Error('Voice recording is empty.');
  if (buf.length > MAX_BYTES) throw new Error('Voice recording is too large (max 10 MB).');
  const type = mime || 'audio/webm';
  if (openaiKey) return transcribeOpenAI(buf, type, openaiKey);
  return transcribeLocal(buf, type, packsRoot, resourcesDir);
}

module.exports = { transcribe, MAX_BYTES };
