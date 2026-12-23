'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { streamChat, listModels, audienceScores } = require('../electron/ai');

/* Answers each request in turn and keeps what was sent. */
function fakeGoogle(t, ...replies) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    sent.push({ url, ...options, body: options.body && JSON.parse(options.body) });
    return replies[sent.length - 1];
  });
  return sent;
}
const problem = (status, message) => Response.json({ error: { message } }, { status });
const stream = (...chunks) => {
  const bytes = Buffer.from(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join(''));
  return new Response(new ReadableStream({ start(controller) {   // seven bytes at a time, so letters and lines split
    for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.subarray(i, i + 7));
    controller.close();
  } }));
};
const says = (text, extra) => ({ candidates: [{ content: { parts: [{ text, ...extra }] } }] });
const read = async request => { let out = ''; for await (const text of request) out += text; return out; };
const chat = extra => streamChat({ provider: 'gemini', model: 'gemini-helium', key: 'secret', effort: 'low',
  messages: [{ role: 'system', content: 'Be brief.' }, { role: 'assistant', content: 'Hello' },
    { role: 'user', content: 'Who is she?', images: ['anBlZw=='] }], ...extra });

test('Gemini gets the picture, the roles and the key in its own format', async t => {
  const sent = fakeGoogle(t, stream(says('Thinking', { thought: true }), says('Amélie’s '), says('sister.')));
  assert.equal(await read(chat({ format: 'json' })), 'Amélie’s sister.');
  assert.equal(sent[0].url.includes('secret'), false);
  assert.equal(sent[0].headers['x-goog-api-key'], 'secret');
  assert.match(sent[0].body.systemInstruction.parts[0].text, /^Be brief\./);
  assert.deepEqual(sent[0].body.contents, [{ role: 'model', parts: [{ text: 'Hello' }] },
    { role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: 'anBlZw==' } }, { text: 'Who is she?' }] }]);
  assert.deepEqual(sent[0].body.generationConfig, { thinkingConfig: { thinkingLevel: 'LOW' }, responseMimeType: 'application/json' });
});

test('Gemini models without thinking levels are asked again without one', async t => {
  const sent = fakeGoogle(t, problem(400, 'Thinking level is not supported for this model.'), stream(says('Yes')));
  assert.equal(await read(chat()), 'Yes');
  assert.deepEqual(sent[1].body.generationConfig, {});
});

test('a refused or failed Gemini request is an error, not an empty answer', async t => {
  fakeGoogle(t, stream({ promptFeedback: { blockReason: 'SAFETY' } }), problem(429, 'Quota exceeded'));
  await assert.rejects(read(chat()), /SAFETY/);
  await assert.rejects(read(chat()), /Quota exceeded/);
});

test('only Gemini models that can chat are offered', async t => {
  const model = (name, method = 'generateContent') => ({ name: `models/${name}`, supportedGenerationMethods: [method] });
  fakeGoogle(t, Response.json({ models: [model('gemini-2'), model('gemini-helium'), model('gemini-tts'),
    model('gemini-embedding', 'embedContent'), model('gemma')] }));
  assert.deepEqual(await listModels('gemini', 'secret'), ['gemini-helium', 'gemini-2']);
});

test('Gemini scores count only when Google really found the page', async t => {
  const page = 'https://www.rottentomatoes.com/m/alien';
  const answer = uri => Response.json({ candidates: [{ content: { parts: [{ text: `{"url":"${page}","audienceScore":94,"tomatometer":93}` }] },
    groundingMetadata: { groundingChunks: [{ web: { uri } }] } }] });
  const redirect = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc';
  fakeGoogle(t, answer(redirect), new Response(null, { status: 302, headers: { location: page } }), answer('https://example.com/alien'));
  const ask = () => audienceScores({ provider: 'gemini', model: 'gemini-helium', key: 'secret', title: 'Alien', type: 'movie' });
  assert.deepEqual(await ask(), { audience: 94, critics: 93, url: page });
  assert.equal(await ask(), null);
});
