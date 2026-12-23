/* Cloud model providers (Gemini, Anthropic, OpenAI, Antigravity) behind one small
   interface. The server picks a provider per request; local Ollama keeps its own proxy
   in server.js. Keys never leave the main process: the renderer only sees text.
   Messages use Ollama's shape everywhere: role, content and, optionally, `images`
   (base64 JPEGs), which each provider below gets in its own format. */

const { Anthropic } = require('@anthropic-ai/sdk');
const { antigravity } = require('./antigravity');
const { geminiStream, geminiModels, geminiSearch } = require('./gemini');
const { OpenAI } = require('openai');

const DEFAULT_MODELS = { gemini: 'gemini-helium', anthropic: 'claude-opus-5-5', openai: '' };

const KEY_PROVIDERS = ['anthropic', 'openai', 'gemini'];

/* Who may answer, in order: the chosen provider, then any other with a saved key, then
   local Ollama. Choosing Ollama keeps everything on this Mac. "quick" jobs (tags, names)
   may have their own faster model. */
function candidates({ provider, models }, readKey, task = 'chat') {
  if (provider === 'ollama') return [{ provider }];
  const first = provider === 'antigravity' ? [{ provider, key: readKey(provider), model: models.antigravity }] : [];
  const keyed = [...KEY_PROVIDERS].sort((a, b) => (b === provider) - (a === provider)).map(name => ({
    provider: name, key: readKey(name), model: (task === 'quick' && models[`${name}Quick`]) || models[name]
  })).filter(({ key, model }) => key && model);
  return [...first, ...keyed, { provider: 'ollama' }];
}

function anthropicClient(key) { return new Anthropic({ apiKey: key }); }
function openaiClient(key) { return new OpenAI({ apiKey: key }); }

// Ollama-style messages -> system text + chat turns.
function splitSystem(messages, format) {
  const system = messages.filter(m => m.role === 'system').map(m => String(m.content || ''));
  if (format) system.push('Reply with only valid JSON. No markdown fences, no commentary.');
  const turns = messages.filter(m => m.role === 'user' || m.role === 'assistant')
    .map(m => ({ role: m.role, content: String(m.content || ''), ...(m.images && { images: m.images }) }));
  return { system: system.join('\n\n'), turns };
}

// Turns with pictures become lists of parts; plain ones stay plain text.
const withImages = (turns, image, text) => turns.map(({ role, content, images }) =>
  ({ role, content: images ? [...images.map(image), text(content)] : content }));

// Effort exists on the current Claude families; older ones reject it.
const supportsEffort = model =>
  /^claude-(fable|opus|sonnet|haiku|mythos)-5|^claude-opus-4-[678]|^claude-sonnet-4-6/.test(model);

function anthropicParams(model, system, turns, effort) {
  return {
    model,
    max_tokens: 16000,
    ...(system ? { system } : {}),
    ...(effort && supportsEffort(model) ? { output_config: { effort } } : {}),
    // on a safety decline, re-run on a fallback model; ignored by models without fallbacks
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: turns
  };
}

// No file fields belong in a provider request, including paths accidentally pasted into chat.
function cleanMessages(messages) {
  return messages.map(({ role, content, images }) => ({
    role, content: String(content || '')
      .replace(/https?:\/\/(?:drive|docs)\.google\.com\/[^\s"'<>]+/gi, '[Drive link]')
      .replace(/(?:file:\/\/)?\/(?:Users|Volumes|private|home|tmp)\/[^\n"<>]*/g, '[local file]'),
    ...(Array.isArray(images) && images.length && { images })
  }));
}

/* Stream text deltas from the chosen cloud provider. */
async function* streamChat({ provider, model, key, messages, format, effort = 'medium', signal }) {
  const { system, turns } = splitSystem(cleanMessages(messages), format);
  if (provider === 'antigravity') {
    const textOnly = turns.map(({ role, content }) => ({ role, content }));
    yield* antigravity({ key, model, system, turns: textOnly, signal });
    return;
  }
  if (provider === 'gemini') {
    yield* geminiStream({ key, model, system, turns, format, effort, signal });
    return;
  }
  if (provider === 'anthropic') {
    const stream = anthropicClient(key).beta.messages.stream(anthropicParams(model, system, withImages(turns,
      data => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }),
      text => ({ type: 'text', text })), effort), { signal });
    for await (const ev of stream) {
      if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') yield ev.delta.text;
    }
    return;
  }
  if (provider === 'openai') {
    const stream = await openaiClient(key).responses.create({
      model,
      ...(system ? { instructions: system } : {}),
      input: withImages(turns, data => ({ type: 'input_image', detail: 'auto', image_url: `data:image/jpeg;base64,${data}` }),
        text => ({ type: 'input_text', text })),
      ...(format ? { text: { format: { type: 'json_object' } } } : {}),
      stream: true
    }, { signal });
    for await (const ev of stream) {
      if (ev.type === 'response.output_text.delta') yield ev.delta;
    }
    return;
  }
  throw new Error(`Unknown provider: ${provider}`);
}

async function listModels(provider, key) {
  if (provider === 'gemini') return geminiModels(key);
  const ids = [];
  if (provider === 'anthropic') for await (const m of anthropicClient(key).models.list()) ids.push(m.id);
  else if (provider === 'openai') {
    for await (const m of openaiClient(key).models.list())
      if (/^(gpt|o\d)/.test(m.id) && !/audio|realtime|image|transcribe|tts|search/.test(m.id)) ids.push(m.id);
    ids.sort().reverse();
  }
  return ids;
}

/* ---- Rotten Tomatoes scores, grounded in live web search ---- */

const normUrl = u => String(u || '').toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '')
  .replace(/^https?:\/\/(www\.)?/, '');
const score = v => (Number.isInteger(v) && v >= 0 && v <= 100 ? v : null);

function parseJsonObject(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

/* Accept the model's answer only if the URL it names came back from the search
   itself, so a score can't be made up from memory. */
function groundedScores(answer, sourceUrls) {
  if (!answer || typeof answer !== 'object') return null;
  const url = String(answer.url || '');
  if (!/^https:\/\/(www\.)?rottentomatoes\.com\/(m|tv)\//.test(url)) return null;
  if (!sourceUrls.some(s => normUrl(s) === normUrl(url))) return null;
  const audience = score(answer.audienceScore);
  const critics = score(answer.tomatometer);
  if (audience == null && critics == null) return null;
  return { audience, critics, url };
}

function scorePrompt({ title, year, type }) {
  const what = type === 'show' ? 'TV series' : 'film';
  return `Find the Rotten Tomatoes page for the ${what} "${title}"${year ? ` (${year})` : ''}. ` +
    'Read the Popcornmeter (audience score) and the Tomatometer (critics score) from that page. ' +
    'Reply with only JSON: {"url": "<the rottentomatoes.com page URL>", "audienceScore": <0-100 or null>, ' +
    '"tomatometer": <0-100 or null>}. Use null for any score the page does not show. ' +
    'If you cannot find the right page, reply {"url": null}. Never estimate a score.';
}

async function anthropicScores({ model, key, ...item }) {
  const client = anthropicClient(key);
  // older and Haiku models only take the basic search tool
  const tool = /^claude-(fable|opus|sonnet|mythos)-5|^claude-opus-4-[678]|^claude-sonnet-4-6/.test(model)
    ? 'web_search_20260209' : 'web_search_20250305';
  const messages = [{ role: 'user', content: scorePrompt(item) }];
  const sources = [];
  let response;
  for (let turn = 0; turn < 3; turn++) {            // server tools may pause a long turn
    response = await client.beta.messages.create({
      ...anthropicParams(model, '', messages, 'low'),
      tools: [{ type: tool, name: 'web_search', max_uses: 3, allowed_domains: ['rottentomatoes.com'] }]
    });
    for (const block of response.content) {
      if (block.type === 'web_search_tool_result' && Array.isArray(block.content))
        for (const r of block.content) if (r.url) sources.push(r.url);
    }
    if (response.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: response.content });
  }
  const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
  return groundedScores(parseJsonObject(text), sources);
}

async function openaiScores({ model, key, ...item }) {
  const response = await openaiClient(key).responses.create({
    model,
    tools: [{ type: 'web_search', filters: { allowed_domains: ['rottentomatoes.com'] } }],
    include: ['web_search_call.action.sources'],
    input: scorePrompt(item)
  });
  const sources = [];
  for (const out of response.output || []) {
    for (const s of out.action?.sources || []) if (s.url) sources.push(s.url);
    for (const c of out.content || [])
      for (const a of c.annotations || []) if (a.type === 'url_citation') sources.push(a.url);
  }
  return groundedScores(parseJsonObject(response.output_text), sources);
}

async function geminiScores({ model, key, ...item }) {
  const { text, sources } = await geminiSearch({ model, key, prompt: scorePrompt(item) });
  return groundedScores(parseJsonObject(text), sources);
}

async function audienceScores({ provider, ...rest }) {
  if (provider === 'gemini') return geminiScores(rest);
  if (provider === 'anthropic') return anthropicScores(rest);
  if (provider === 'openai') return openaiScores(rest);
  throw new Error('Rotten Tomatoes scores need a Gemini, Anthropic or OpenAI key');
}

module.exports = { candidates, cleanMessages, DEFAULT_MODELS, KEY_PROVIDERS, streamChat, listModels, audienceScores, groundedScores, splitSystem };
