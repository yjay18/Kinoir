const test = require('node:test');
const assert = require('node:assert/strict');
const { channels, schedule, breakTimes, nextBreak, scheduledBreaks, channelAds } = require('../js/programme');

test('clock channels rotate across midnight, excluding links and missing episodes', () => {
  const film = { id: 'm', localPath: '/film', runtime: 90, title: 'Film', genre: 'Adventure' };
  const show = { id: 's', type: 'show', genre: 'Drama', seasons: [{ episodes: [{link: 'web'}, {localPath: '/ep', runtime: 22}] }] };
  const list = channels([show, film, {link: 'web'}], path => path !== '/missing');
  const all = list[0];
  assert.equal(all.titles.length, 2);
  assert.equal(all.titles.find(x => x.id === 's').e, 1);
  assert.ok(list.some(c => c.name === 'Adventure'));
  const slots = schedule(all, 86400 - 1);
  assert.ok(slots[0].start <= 86399 && slots[0].end > 86399);
  assert.equal(schedule(all, slots[0].end)[0].id, slots[1].id);
  assert.equal(schedule(all, slots[0].end)[0].start, slots[0].end);
  assert.deepEqual(channels([film], () => false), []);
});
test('anime ten-minute breaks respect the credits and snap to dialogue gaps and chapters', () => {
  assert.deepEqual(breakTimes(23 * 60, 10, true, [], [{end: 598}, {start: 612}]), [600]);
  assert.deepEqual(breakTimes(24 * 60, 10, true, [590]), [590]);
  assert.deepEqual(breakTimes(20 * 60, 0, true), [600]);
  assert.deepEqual(breakTimes(88 * 60, 30, false, [1810]), [1810, 3600]);
  assert.deepEqual(breakTimes(25 * 60, 10, false), []);
  assert.equal(nextBreak([600, 1200], 599, 601), 600);
  assert.equal(nextBreak([600, 1200], 580, 621), undefined);
  assert.equal(nextBreak([600, 1200], 610, 593), undefined);
});

test('custom stations filter by ID', () => {
  const library = ['film','show'].map(id=>({id,localPath:'/'+id}));
  const list = channels(library,()=>true,()=>[],[{name:'Sunday',ids:['film']}]);
  assert.equal(list[0].name,'Sunday');
  assert.deepEqual(list[0].titles.map(t=>t.id),['film']);
});

test('custom film markers, show intervals and the master switch take precedence', () => {
  const prefs = {enabled:true,films:true,shows:false};
  const film = {enabled:true,times:[5,1000,3200,3550]};
  assert.deepEqual(scheduledBreaks(3600,false,prefs,film),[1000]);
  assert.deepEqual(scheduledBreaks(3600,false,prefs,{...film,times:[]}),[]);
  assert.deepEqual(scheduledBreaks(1440,true,prefs,{enabled:true,every:0}),[720]);
  assert.deepEqual(scheduledBreaks(3600,false,{...prefs,enabled:false},film),[]);
});

test('switching ads on for Channels leaves films and shows as they were', () => {
  const off = channelAds({enabled:false,films:true,shows:true},true);
  assert.deepEqual(scheduledBreaks(7200,false,off),[]);
  assert.deepEqual(scheduledBreaks(7200,false,off,null,[],[],true),[2700,5400]);
  const on = channelAds({enabled:true,films:true,shows:true},true);
  assert.deepEqual(scheduledBreaks(7200,false,on),[2700,5400]);
  assert.deepEqual(scheduledBreaks(7200,false,channelAds(on,false),null,[],[],true),[]);
});
