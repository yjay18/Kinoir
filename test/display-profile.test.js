'use strict';

const test = require('node:test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('macOS display profiles migrate once and keep projector and laptop settings independent', {
  skip: process.platform !== 'darwin'
}, t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kinoir-profile-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const program = path.join(tmp, 'profile-test');
  execFileSync('clang++', ['-fobjc-arc', '-framework', 'AppKit', '-framework', 'CoreGraphics',
    'test/display-profile.mm', 'native/DisplayProfile.mm', '-o', program], { cwd: path.join(__dirname, '..') });
  execFileSync(program);
});
