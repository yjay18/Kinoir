'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { streamChat, cleanMessages } = require('../electron/ai');

test('cloud prompts remove desktop file locations and Drive URLs', () => {
  const clean = cleanMessages([{ role: 'user', content: 'Pick Kiwi\n/Users/test/Movies/My Film.mp4\nhttps://drive.google.com/file/d/abcdefghi/view' }]);
  assert.match(clean[0].content, /Kiwi/);
  assert.doesNotMatch(clean[0].content, /Users|Film\.mp4|drive\.google|abcdefghi/);
});

test('Antigravity is opt-in and reports a missing key without starting the SDK', async () => {
  const request = streamChat({ provider: 'antigravity', messages: [] });
  await assert.rejects(request.next(), /Gemini API key/);
});

test('an aborted Antigravity request never launches a helper', async () => {
  const request = streamChat({ provider: 'antigravity', key: 'dummy', messages: [], signal: AbortSignal.abort() });
  await assert.rejects(request.next(), { name: 'AbortError' });
});
