/* Model-backed extras: completions, AI summaries and Rotten Tomatoes scores.
   The server decides which provider runs (API key first, else Ollama). */

import { state, saveLibrary, isAirClient } from './state.js';
import { generateOllamaTags } from './taxonomy.js';

/* Stream a chat through /api/concierge (Ollama-style NDJSON), calling onToken per
   text delta. `messages` are {role: 'system'|'user'|'assistant', content}. Throws
   with the server's message on failure. */
export async function llmStream(messages, onToken = () => {}, { format, temperature = 0.4, signal } = {}) {
  const res = await fetch('/api/concierge', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ model: state.settings.model || 'llama3.2', temperature, format, messages })
  });
  if (!res.ok || !res.body) {
    let msg = `HTTP ${res.status}`;
    try { const j = await res.json(); if (j.error) msg = j.error; } catch { /* keep status */ }
    throw new Error(msg);
  }
  const reader = res.body.getReader(); const dec = new TextDecoder();
  let buf = '', out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (o.error) throw new Error(o.error);
      const delta = o.message?.content || '';
      if (delta) { out += delta; onToken(delta); }
      if (o.done) return out.trim();
    }
  }
  return out.trim();
}

/* One-shot completion; resolves '' on any failure. */
export async function llmComplete(prompt, { format } = {}) {
  try { return await llmStream([{ role: 'user', content: prompt }], undefined, { format, temperature: 0 }); }
  catch { return ''; }
}

/* One-shot JSON answer (object or array); resolves null on failure or bad JSON. */
export async function llmJson(prompt) {
  const text = await llmComplete(prompt, { format: 'json' });
  const m = text.match(/[[{][\s\S]*[\]}]/);
  try { return m ? JSON.parse(m[0]) : null; } catch { return null; }
}

export const yearOf = item => (String(item.dates || '') + ' ' + String(item.subtitle || ''))
  .match(/\b(19|20)\d{2}\b/)?.[0] || '';

async function summarize(item) {
  const text = await llmComplete(
    `Write a spoiler-free summary of the ${item.type === 'show' ? 'TV series' : 'film'} ` +
    `"${item.title}"${yearOf(item) ? ` (${yearOf(item)})` : ''} in 2 or 3 sentences: the premise, ` +
    'the tone, and who it suits. Plain text only. If you do not know this exact title, reply UNKNOWN.' +
    (item.subtitle ? `\n\nReference description: ${item.subtitle}` : ''));
  return /^unknown\b/i.test(text) ? '' : text.slice(0, 700);
}

async function fetchScores(item) {
  const r = await fetch('/api/ai/scores', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: item.wikiTitle || item.title, year: yearOf(item), type: item.type })
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 501) return undefined;          // no API key: try again once one is added
  return j.ok ? j.scores : undefined;
}

const SCORE_TTL = 30 * 24 * 3600 * 1000;
const tried = new Set();                           // one automatic attempt per title per session
const scoring = new Set();

export const isScoring = id => scoring.has(id);

/* Look scores up again (the detail page's ↻ button, or a stale/missing entry on open). */
export async function refreshScores(item) {
  if (!item || isAirClient || scoring.has(item.id)) return false;
  scoring.add(item.id);
  try {
    const scores = await fetchScores(item);
    if (scores === undefined) return false;
    item.rt = { ...(scores || {}), checked: Date.now() };   // remember misses too, so we don't re-pay
    saveLibrary();
    return true;
  } finally { scoring.delete(item.id); }
}

/* Runs only when a title's page is opened: fill a missing summary, and look up
   scores when there are none yet or they are over 30 days old.
   Resolves true when something changed and the view should re-render. */
export async function enrichDetail(item) {
  if (!item || isAirClient || tried.has(item.id)) return false;
  tried.add(item.id);
  const jobs = [];
  if (!item.aiSummary) jobs.push(summarize(item).then(s => {
    if (s) { item.aiSummary = s; saveLibrary(); }
    return Boolean(s);
  }));
  if (!item.ollamaTags?.length) {
    void generateOllamaTags(item).then(tags => {
      if (tags?.length) { item.ollamaTags = tags; saveLibrary(); }
    });
  }
  if (!item.rt || Date.now() - (item.rt.checked || 0) > SCORE_TTL) jobs.push(refreshScores(item));
  return (await Promise.all(jobs)).some(Boolean);
}
