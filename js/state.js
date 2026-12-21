/* ================= App state & persistence ================= */
import { refreshArtwork } from './artwork.js';
import { toast } from './dom.js';

export const store = {
  get(k, d) {
    try {
      const current = localStorage.getItem('kinoir:' + k);
      const legacy = localStorage.getItem('lf:' + k);
      const value = JSON.parse(current ?? legacy);
      if (current === null && legacy !== null) localStorage.setItem('kinoir:' + k, legacy);
      return value ?? d;
    } catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem('kinoir:' + k, JSON.stringify(v)); }
    catch { toast('Browser storage is full — change not saved. Try smaller cover images.'); }
  }
};

/* All mutable state that crosses module boundaries lives on this object, so
   modules can reassign properties (imported bindings can't be reassigned). */
export const UP_NEXT_DELAYS = [0, 5, 8, 15];
const DEFAULT_UP_NEXT_DELAY = 8;

export const state = {
  library: store.get('library', []),
  watchLog: store.get('watchLog', []),          // [{itemId, s, e, ts}]
  settings: Object.assign(
    {
      model: 'llama3.2',
      braveKey: '',
      braveKeyConfigured: false,
      allowOutsideSuggestions: false,
      useBraveSearch: false,
      groupByGenre: true,
      groundToLibrary: true,
      alwaysPip: false,
      upNextSeconds: DEFAULT_UP_NEXT_DELAY,
      reduceEffects: false,
      theme: 'nocturne',
      mediaRoots: [],
      spoilerMode: 'strict'
    },
    store.get('settings', {})),
  view: { name: 'home' },
  searchQuery: '',
  conciergeContext: null
};

// migrate / normalise settings: old WebLLM (MLC) model ids -> local Ollama model
if (!state.settings.model || String(state.settings.model).includes('MLC'))
  state.settings.model = 'llama3.2';
state.settings.groundToLibrary = true;            // legacy flag; top scope controls outside suggestions
state.settings.allowOutsideSuggestions = Boolean(state.settings.allowOutsideSuggestions);
if (!UP_NEXT_DELAYS.includes(state.settings.upNextSeconds)) state.settings.upNextSeconds = DEFAULT_UP_NEXT_DELAY;
state.settings.useBraveSearch = Boolean(state.settings.useBraveSearch &&
  (state.settings.braveKeyConfigured || state.settings.braveKey));
state.settings.theme = ['nocturne', 'aurora', 'ember', 'ocean', 'graphite', 'daylight', 'system']
  .includes(state.settings.theme) ? state.settings.theme : 'nocturne';

export const uid = () => Math.random().toString(36).slice(2, 10);

export function sampleItems(items, limit) {
  const pool = [...items];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, limit);
}

/* ---- persistence ---- */

/* A Kinoir Air client — a phone/tablet browsing over the LAN rather than the Mac
   itself. Air clients are viewers: they never write library.json back to disk,
   because a device holding a stale localStorage copy would clobber the Mac's
   current library on boot. */
export const isAirClient =
  !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);

let diskSaveTimer = null;
let diskSaveWarned = false;
let artworkTimer;

async function saveLibraryToDisk() {
  try {
    const r = await fetch('/api/save-library', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ library: state.library })
    });
    if (!r.ok) throw new Error('autosave failed');
    clearTimeout(artworkTimer);
    artworkTimer = setTimeout(() => refreshArtwork().catch(() => {}), 1000);
  } catch {
    if (!diskSaveWarned && location.protocol !== 'file:') {
      diskSaveWarned = true;
      toast('Disk autosave is unavailable — reopen Kinoir to restore library saving');
    }
  }
}

// Both writes serialise the whole library, so bursts of edits (episode ticks,
// chat actions, background metadata) share one write after they settle.
function flushLibrary() {
  clearTimeout(diskSaveTimer);
  diskSaveTimer = null;
  store.set('library', state.library);
  if (!isAirClient) void saveLibraryToDisk();     // Air viewers never write the Mac's disk
}

export function saveLibrary() {
  state.conciergeContext = null;                  // invalidate cached Concierge snapshot
  clearTimeout(diskSaveTimer);
  diskSaveTimer = setTimeout(flushLibrary, 300);
}

// Never lose a pending edit on close/reload: localStorage is written synchronously
// here, and boot re-saves it to library.json.
addEventListener('pagehide', () => { if (diskSaveTimer) store.set('library', state.library); });

export const saveSettings = () => store.set('settings', state.settings);

saveSettings();
