'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { network, isMesh } = require('../electron/network');
const { phones } = require('../electron/phones');

const v4 = address => [{ family: 'IPv4', internal: false, address }];
const cookieOf = header => header.match(/kinoir_air=([^;]+)/)[1];

test('with a VPN on, phones still get the Wi-Fi address, never the tunnel', () => {
  const wifi = { lo0: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }], en0: v4('10.0.4.20'),
    utun0: [{ family: 'IPv6', internal: false, address: 'fe80::1' }] };
  assert.deepEqual(network(wifi), { address: '10.0.4.20', vpn: false });
  assert.deepEqual(network({ utun4: v4('10.5.0.2'), ...wifi }), { address: '10.0.4.20', vpn: true });
  assert.deepEqual(network({ utun4: v4('100.69.1.1') }), { address: '', vpn: true });       // no Wi-Fi: say so
  assert.equal(network({ bridge100: v4('192.168.64.1'), en0: v4('192.168.1.8') }).address, '192.168.1.8');
  assert.equal(isMesh('100.64.0.1') && isMesh('100.127.9.9') && !isMesh('100.128.0.1') && !isMesh('100.6.0.1'), true);
});

test('a pairing link works once and the phone is remembered after a restart', () => {
  let stored;
  const first = phones({ enabled: true }, data => { stored = JSON.stringify(data); });
  const { link } = first.status();
  const token = cookieOf(first.pair(link, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0)'));
  assert.equal(first.pair(link, 'iPhone'), null);
  assert.equal(stored.includes(token), false);                       // only a fingerprint is saved
  const again = phones(JSON.parse(stored));
  assert.equal(again.find(token).name, 'iPhone');
  again.forget(again.status().devices[0].id);
  assert.equal(again.find(token), null);
});

test('typed codes stop working after five wrong tries', () => {
  let time = 0;
  const list = phones({ enabled: true, keep:'forever' }, undefined, () => time);
  const { code } = list.status();
  const bad = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) assert.equal(list.pair(bad), null);
  assert.equal(list.pair(code), null);
  assert.equal(list.pair(list.status().code), null);
  time += 31000;
  assert.match(list.pair(list.status().code), /Max-Age=34560000/);
});

test('phones expire, and switching the feature off locks them out', () => {
  let time = 1e12;
  const list = phones({ enabled: true, keep: 'day' }, () => {}, () => time);
  const token = cookieOf(list.pair(list.status().link));
  time += 20 * 3600e3; assert.ok(list.find(token));                  // each visit starts a new day
  time += 20 * 3600e3; assert.ok(list.find(token));
  time += 25 * 3600e3; assert.equal(list.find(token), null);
  list.set({ keep: 'month' }); assert.ok(list.find(token));
  list.set({ enabled: false }); assert.equal(list.find(token), null);
});
