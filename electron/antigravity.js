/* Keep the optional SDK and its Python dependencies outside the app bundle. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const python = () => process.env.KINOIR_ANTIGRAVITY_PYTHON ||
  path.join(os.homedir(), 'Library/Application Support/Kinoir/packs/antigravity/bin/python3');

function installed() {
  try { fs.accessSync(python(), fs.constants.X_OK); return true; }
  catch { return false; }
}

let active = 0;
async function* antigravity({ key, model, system, turns, signal }) {
  signal?.throwIfAborted();
  if (!key) throw new Error('Add a Gemini API key in Settings');
  if (!installed()) throw new Error('Install the Antigravity SDK pack first');
  if (active >= 2) throw new Error('Antigravity is busy. Try again shortly.');
  const script = fs.readFileSync(path.join(__dirname, 'antigravity.py'), 'utf8');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kinoir-antigravity-'));
  active++;
  try {
    const child = spawn(python(), ['-I', '-B', '-c', script], {
      detached: true, cwd, env: { HOME: cwd, TMPDIR: cwd, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
      stdio: ['pipe', 'pipe', 'ignore']
    });
    const close = new Promise(resolve => {
      child.once('error', () => resolve(-1));
      child.once('close', resolve);
    });
    const cancel = () => {
      if (!child.pid || child.exitCode !== null) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already stopped */ }
    };
    const timeout = setTimeout(cancel, 45000);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      child.stdin.on('error', () => {}); // an absent SDK can exit before reading the prompt
      child.stdin.end(JSON.stringify({ key, model, system, turns }));
      let received = false;
      for await (const line of readline.createInterface({ input: child.stdout })) {
        if (!line.startsWith('"')) continue;
        const text = JSON.parse(line);
        if (typeof text === 'string') { received = true; yield text; }
      }
      const code = await close;
      signal?.throwIfAborted();
      if (code !== 0 || !received) throw new Error('No response. Check the SDK pack, Gemini key, model and quota.');
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
      cancel();
      await close;
    }
  } finally {
    active--;
    await fs.promises.rm(cwd, { force: true, recursive: true }).catch(() => {});
  }
}

module.exports = { antigravity, installed };
