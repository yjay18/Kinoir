/* ================= Library intelligence (genres, categories, tags) ================= */
import { driveFileId } from './drive.js';
import { formatShowDates } from './format.js';
import { state } from './state.js';
import { artworkFor } from './artwork.js';
import { genresOf } from './genres.js';

function episodeCount(item) {
  return (item.seasons || []).reduce((n, s) => n + (s.episodes || []).length, 0);
}

export function itemText(item) {
  const episodes = (item.seasons || []).flatMap(s => (s.episodes || [])
    .flatMap(ep => [ep.title, ep.subtitle, ep.airdate])).filter(Boolean).slice(0, 30).join(' ');
  return [item.title, ...itemCategories(item), item.subtitle, formatShowDates(item), item.type, episodes]
    .filter(Boolean).join(' ');
}

export const itemCategories = item => genresOf(item, artworkFor(item));

export function itemRecommendationProfile(item) {
  const categories = itemCategories(item);
  const topText = [item.title, categories.join(' '), item.subtitle, formatShowDates(item), item.type]
    .filter(Boolean).join(' ');
  if (item.type === 'show') {
    const eps = episodeCount(item);
    if (eps && eps <= 10) categories.push('Limited Series');
    if (eps >= 30) categories.push('Long-Run Shows');
  }
  const tags = [...new Set([
    ...(item.ollamaTags || []),
    ...categories.map(c => c.toLowerCase().replace(/&/g, '').replace(/\s+/g, '-'))
  ])];
  return { text: topText, categories, tags };
}

export async function generateOllamaTags(item) {
  const prompt = `You are a film and TV expert. Generate an array of exactly 5 descriptive, one-word conceptual tags (like "superhero", "gritty", "heist", "romance") for the following ${item.type}:
Title: ${item.title}
Genre: ${item.genre || ''}
Synopsis: ${item.subtitle || ''}

Respond with only a JSON array of strings. Do not include markdown formatting or explanations.`;

  try {
    const r = await fetch('/api/concierge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: state.settings.model || 'llama3.2',
        format: 'json',
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    
    if (!r.ok) return [];
    
    const text = await r.text();
    let fullText = '';
    for (const line of text.trim().split('\n')) {
      try { fullText += JSON.parse(line).message.content; } catch {}
    }
    
    const tags = JSON.parse(fullText);
    if (Array.isArray(tags)) return tags.slice(0, 5).map(t => String(t).toLowerCase());
  } catch (e) {
    console.warn('Ollama tagging failed', e);
  }
  return [];
}

// a title/episode is playable if it has a valid Drive link OR a local file path
function playablePosition(item) {
  if (!item) return null;
  if (item.type === 'movie')
    return (driveFileId(item.link) || item.localPath || item.localAvailable) ? { s: 0, e: 0 } : null;
  for (let s = 0; s < (item.seasons || []).length; s++) {
    const episodes = item.seasons[s].episodes || [];
    for (let e = 0; e < episodes.length; e++)
      if (driveFileId(episodes[e].link) || episodes[e].localPath || episodes[e].localAvailable)
        return { s, e };
  }
  return null;
}

export function isPlayable(item) {
  return Boolean(playablePosition(item));
}
