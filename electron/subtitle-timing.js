/* One per mpv load. Never keep a correction across a track or file change. */
class SubtitleTiming {
  constructor(file, command, auto, analyze = require('./subsync').analyze) {
    this.file = file;
    this.command = command;
    this.auto = auto;
    this.analyze = analyze;
    this.timing = { 'sub-speed': 1, 'sub-delay': 0, 'audio-delay': 0 };
    this.tracks = {};
  }

  status() {
    this.command(['kinoir-sync-state', this.work ? 'busy' : this.previous ? 'applied' : 'idle']);
  }

  observe(name, value) {
    if (this.timing[name] !== value && this.initialized?.has(name)) this.cancel();
    (this.initialized ??= new Set()).add(name);
    this.timing[name] = value;
  }

  select(list) {
    const primary = type => list.find(t => t.type === type && t.selected && !t['main-selection']);
    const audio = primary('audio'), sub = primary('sub');
    const changed = audio?.id !== this.tracks.audio?.id || sub?.id !== this.tracks.sub?.id ||
      sub?.['external-filename'] !== this.tracks.sub?.['external-filename'];
    if (!changed) return;
    this.undo(false);
    this.tracks = { audio, sub };
    if (!audio || !sub) return;
    const downloaded = this.pending?.file === sub['external-filename'] && this.pending;
    if (downloaded) this.pending = null;
    if (downloaded ? downloaded.auto : this.auto)
      this.timer = setTimeout(() => this.start(), 450);
  }

  add(file, auto) {
    this.cancel();
    if (this.tracks.sub?.['external-filename'] === file) {
      if (auto) this.start();
      return;
    }
    this.pending = { file, auto };
    this.command(['sub-add', file, 'select']);
  }

  cancel() {
    clearTimeout(this.timer);
    if (!this.work) return;
    this.work.abort();
    this.work = null;
    this.status();
  }

  apply(speed, delay) {
    this.timing['sub-speed'] = speed;
    this.timing['sub-delay'] = delay;
    this.command(['set', 'sub-speed', String(speed)]);
    this.command(['set', 'sub-delay', String(delay)]);
  }

  undo(notify = true) {
    if (this.work) {
      this.cancel();
      if (notify) { this.show('Sync cancelled'); return; }
    }
    this.cancel();
    if (!this.previous) return;
    this.apply(this.previous.speed, this.previous.delay);
    this.previous = null;
    this.status();
    if (notify) this.show('Previous subtitle timing restored');
  }

  reset() {
    this.cancel();
    this.previous = null;
    this.status();
    this.apply(1, 0);
  }

  close() {
    this.undo(false);
    this.pending = null;
  }

  show(text) { this.command(['show-text', text, '3600']); }

  async start() {
    this.cancel();
    const controller = this.work = new AbortController();
    this.status();
    this.show('Matching subtitles to speech…');
    try {
      const match = await this.analyze(this.file, this.tracks, controller.signal);
      if (controller.signal.aborted) return;
      if (match.message) return this.show(match.message);
      const delay = Math.round((match.delay + this.timing['audio-delay']) * 1000) / 1000;
      const speed = match.speed;
      if (Math.abs(this.timing['sub-delay'] - delay) < .1 && Math.abs(this.timing['sub-speed'] - speed) < .000001)
        return this.show('Subtitles already in sync');
      this.previous = { delay: this.timing['sub-delay'], speed: this.timing['sub-speed'] };
      this.apply(speed, delay);
      this.show(`Subtitles synced   ${delay >= 0 ? '+' : ''}${delay.toFixed(2)} s${speed === 1 ? '' : '   ·   drift corrected'}`);
    } catch {
      if (!controller.signal.aborted) this.show('Couldn’t analyse this track · timing unchanged');
    } finally {
      if (this.work === controller) { this.work = null; this.status(); }
    }
  }
}

module.exports = { SubtitleTiming };
