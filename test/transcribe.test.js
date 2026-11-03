'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { transcribe } = require('../electron/transcribe');

test('recordings over 10 MB are rejected before any backend runs', async () => {
  const big = Buffer.alloc(10 * 1024 * 1024 + 1);
  await assert.rejects(() => transcribe({ audio: big, mime: 'audio/webm' }), /too large/i);
});

test('empty recordings are rejected', async () => {
  await assert.rejects(() => transcribe({ audio: Buffer.alloc(0), mime: 'audio/webm' }), /empty/i);
});
