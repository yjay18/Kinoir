/* Google's Gemini models over plain HTTPS. The key travels in a header, never in a URL. */

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

async function request(route, key, { body, signal } = {}) {
  const response = await fetch(`${BASE}/${route}`, {
    method: body ? 'POST' : 'GET', signal,
    headers: { 'x-goog-api-key': key, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body)
  });
  if (response.ok) return response;
  const problem = await response.json().catch(() => null);
  throw Object.assign(new Error(problem?.error?.message || `HTTP ${response.status}`), { status: response.status });
}

const modelRoute = (model, action) => `models/${encodeURIComponent(model)}:${action}`;

const contents = turns => turns.map(({ role, content, images = [] }) => ({
  role: role === 'assistant' ? 'model' : 'user',
  parts: [...images.map(data => ({ inlineData: { mimeType: 'image/jpeg', data } })), { text: content }]
}));

/* Server-sent events: one JSON object per "data:" line, split anywhere by the network. */
async function* events(stream) {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const bytes of stream) {
    const lines = (rest + decoder.decode(bytes, { stream: true })).split('\n');
    rest = lines.pop();
    for (const line of lines) if (line.startsWith('data:')) yield JSON.parse(line.slice(5));
  }
  if (rest.startsWith('data:')) yield JSON.parse(rest.slice(5));
}

async function* geminiStream({ key, model, system, turns, format, effort, signal }) {
  const ask = thinking => request(modelRoute(model, 'streamGenerateContent') + '?alt=sse', key, { signal, body: {
    ...(system && { systemInstruction: { parts: [{ text: system }] } }),
    contents: contents(turns),
    generationConfig: { ...thinking, ...(format && { responseMimeType: 'application/json' }) }
  } });
  const response = await ask({ thinkingConfig: { thinkingLevel: effort.toUpperCase() } }).catch(error => {
    if (error.status === 400 && /thinking/i.test(error.message)) return ask({});   // older Gemini models have no levels
    throw error;
  });
  let answered = false, reason = '';
  for await (const chunk of events(response.body)) {
    if (chunk.error) throw new Error(chunk.error.message);
    const candidate = chunk.candidates?.[0];
    reason = chunk.promptFeedback?.blockReason || candidate?.finishReason || reason;
    for (const part of candidate?.content?.parts || [])
      if (part.text && !part.thought) { answered = true; yield part.text; }
  }
  if (!answered) throw new Error(`no answer came back${reason ? ` (${reason})` : ''}`);
}

async function geminiModels(key) {
  const { models = [] } = await (await request('models?pageSize=1000', key)).json();
  return models.filter(m => m.supportedGenerationMethods?.includes('generateContent')).map(m => m.name.replace('models/', ''))
    .filter(id => /^gemini-/.test(id) && !/audio|computer|embedding|image|live|robotics|tts/.test(id)).sort().reverse();
}

// Google lists its sources as redirect links; the real page is in the Location header.
async function finalUrl(link) {
  if (new URL(link).hostname !== 'vertexaisearch.cloud.google.com') return link;
  const response = await fetch(link, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) }).catch(() => null);
  return response?.headers.get('location') || '';
}

/* One answer grounded in Google Search, with the pages it came from. */
async function geminiSearch({ key, model, prompt }) {
  const response = await request(modelRoute(model, 'generateContent'), key, {
    body: { contents: contents([{ role: 'user', content: prompt }]), tools: [{ googleSearch: {} }] } });
  const candidate = (await response.json()).candidates?.[0];
  const links = (candidate?.groundingMetadata?.groundingChunks || []).map(chunk => chunk.web?.uri).filter(Boolean);
  return {
    text: (candidate?.content?.parts || []).filter(part => !part.thought).map(part => part.text || '').join(''),
    sources: await Promise.all(links.slice(0, 10).map(finalUrl))
  };
}

module.exports = { geminiStream, geminiModels, geminiSearch };
