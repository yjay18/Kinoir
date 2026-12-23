'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { candidates, groundedScores, splitSystem } = require('../electron/ai');

const page = 'https://www.rottentomatoes.com/m/alien_romulus';

test('scores are accepted only when the page came back from the search', () => {
  const answer = { url: page, audienceScore: 85, tomatometer: 80 };
  assert.deepEqual(groundedScores(answer, [page + '?ref=x']), { audience: 85, critics: 80, url: page });
  assert.equal(groundedScores(answer, ['https://www.rottentomatoes.com/m/other']), null);
  assert.equal(groundedScores(answer, []), null);
});

test('scores reject other sites, bad numbers and empty answers', () => {
  assert.equal(groundedScores({ url: 'https://example.com/m/x', audienceScore: 50 }, ['https://example.com/m/x']), null);
  assert.deepEqual(groundedScores({ url: page, audienceScore: 140, tomatometer: 70 }, [page]),
    { audience: null, critics: 70, url: page });
  assert.equal(groundedScores({ url: page, audienceScore: null, tomatometer: null }, [page]), null);
  assert.equal(groundedScores({ url: null }, [page]), null);
  assert.equal(groundedScores(null, [page]), null);
});

test('Ollama-style messages split into system text and chat turns', () => {
  const { system, turns } = splitSystem([
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello' }
  ], 'json');
  assert.match(system, /^Be brief\.\n\nReply with only valid JSON/);
  assert.deepEqual(turns, [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }]);
});

test('the chosen provider answers first, others only stand in for a missing key', () => {
  const models = { gemini: 'gemini-helium', geminiQuick: 'gemini-small', anthropic: 'claude', openai: '' };
  const order = (provider, keys, task) => candidates({ provider, models }, name => keys.includes(name) && 'key', task)
    .map(entry => entry.model || entry.provider);
  assert.deepEqual(order('gemini', ['gemini', 'anthropic']), ['gemini-helium', 'claude', 'ollama']);
  assert.deepEqual(order('gemini', ['gemini'], 'quick'), ['gemini-small', 'ollama']);
  assert.deepEqual(order('gemini', ['anthropic', 'openai']), ['claude', 'ollama']);   // OpenAI has no model picked
  assert.deepEqual(order('auto', ['gemini', 'anthropic']), ['claude', 'gemini-helium', 'ollama']);
  assert.deepEqual(order('ollama', ['gemini', 'anthropic']), ['ollama']);             // local means local
});
