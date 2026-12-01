import { pipeline, env } from './vendor/transformers.mjs';
import { state } from './state.js';
import { itemRecommendationProfile } from './taxonomy.js';

let embedder = null;

// Fully offline: the model is served from /models/ and ONNX's WASM from js/vendor/
// (both put there by scripts/bundle-model.sh); remote fetches are blocked by the CSP.
export function initSemanticSearch() {
  env.allowLocalModels = true;
  env.localModelPath = '/models/';
  env.allowRemoteModels = false;
  env.backends.onnx.wasm.wasmPaths = '/js/vendor/';
  embedder ||= pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2')
    .catch(error => { embedder = null; throw error; });
  return embedder;
}

// IndexedDB setup for embeddings cache
const DB_NAME = 'lf-embeddings';
let dbPromise = new Promise((resolve, reject) => {
  const req = indexedDB.open(DB_NAME, 1);
  req.onupgradeneeded = e => {
    e.target.result.createObjectStore('embeddings');
  };
  req.onsuccess = e => resolve(e.target.result);
  req.onerror = () => reject('IDB Error');
});

// Embeddings never change once saved, so search reads them from memory after the first lookup.
const cache = new Map();
let cacheLoaded = null;

async function ensureCacheLoaded() {
  if (cacheLoaded) return cacheLoaded;
  cacheLoaded = (async () => {
    try {
      const db = await dbPromise;
      await new Promise(resolve => {
        const tx = db.transaction('embeddings', 'readonly');
        const store = tx.objectStore('embeddings');
        const keysReq = store.getAllKeys();
        const valsReq = store.getAll();
        tx.oncomplete = () => {
          const keys = keysReq.result || [];
          const vals = valsReq.result || [];
          for (let i = 0; i < keys.length; i++) {
            if (!cache.has(keys[i]) && vals[i]) cache.set(keys[i], vals[i]);
          }
          resolve();
        };
        tx.onerror = () => resolve();
      });
    } catch { /* ignore IDB unavailability */ }
  })();
  return cacheLoaded;
}

export async function getEmbedding(id) {
  if (cache.has(id)) return cache.get(id);
  await ensureCacheLoaded();
  return cache.get(id) ?? null;
}

export async function saveEmbedding(id, array) {
  cache.set(id, array);
  const db = await dbPromise;
  return new Promise(resolve => {
    const tx = db.transaction('embeddings', 'readwrite');
    tx.objectStore('embeddings').put(array, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

const getExtractor = initSemanticSearch;

export async function embedText(text) {
  const ex = await getExtractor();
  const output = await ex(text, { pooling: 'mean', normalize: true });
  return Array.from(output.data);
}

export function cosineSimilarity(a, b) {
  let dot = 0, nA = 0, nB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    nA += a[i] * a[i];
    nB += b[i] * b[i];
  }
  if (nA === 0 || nB === 0) return 0;
  return dot / (Math.sqrt(nA) * Math.sqrt(nB));
}

// Background worker: embed every title once (title, genre, summary, and tags when present)
export async function startSemanticWorker() {
  // Wait a moment so we don't block immediate startup
  await new Promise(r => setTimeout(r, 2000));
  for (const item of state.library) {
    const existing = await getEmbedding(item.id);
    if (!existing) {
      // Inference runs on the main thread: never during playback or while hidden
      // (a movie in IINA), and only in an idle slot so browsing stays smooth.
      while (state.view.name === 'player' || document.hidden) await new Promise(r => setTimeout(r, 5000));
      await new Promise(r => 'requestIdleCallback' in window
        ? requestIdleCallback(() => r(), { timeout: 5000 }) : setTimeout(r, 200));
      const profile = itemRecommendationProfile(item);
      try {
        const emb = await embedText([profile.text, item.aiSummary, profile.tags.join(' ')].filter(Boolean).join(' '));
        await saveEmbedding(item.id, emb);
      } catch (e) {
        console.error('Failed to embed', item.id, e);
      }
    }
  }
}

export async function rankLibrary(query) {
  try {
    const qEmb = await embedText(query);
    const scored = [];
    for (const item of state.library) {
      const emb = await getEmbedding(item.id);
      if (emb) {
        const score = cosineSimilarity(qEmb, emb);
        // Only return strong semantic matches
        if (score > 0.2) scored.push({ item, score });
      }
    }
    return scored.sort((a, b) => b.score - a.score).map(s => s.item);
  } catch (e) {
    console.error('Semantic search failed', e);
    return [];
  }
}
