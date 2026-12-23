/* Pure filter/sort logic for the home view; no app state or side effects. */

import { titleYear } from './artwork.js';

export const DEFAULT_FILTER = { type: 'all', genre: '', seen: 'all', sort: 'added' };

const yearOf = item => +titleYear(item);

// key -> [label, value getter (falsy = unknown, sorts last), direction]
export const SORTS = {
  added: ['Newest', item => +item.added || 0, -1],
  title: ['A to Z', item => String(item.title || '').replace(/^(the|an?)\s+/i, '').toLowerCase(), 1],
  year: ['Year', yearOf, -1],
  rating: ['Rating', item => item.rt?.critics ?? item.rt?.audience ?? 0, -1],
  runtime: ['Shortest', item => +item.runtime || 0, 1]
};

// Only offer a sort when at least two titles have the data for it.
export const availableSorts = items =>
  Object.keys(SORTS).filter(key => items.filter(item => SORTS[key][1](item)).length > 1);

export function filterItems(items, f) {
  return items.filter(item =>
    (f.type === 'all' || item.type === f.type) &&
    (f.seen === 'all' || Boolean(item.watched) === (f.seen === 'watched')));
}

export function sortItems(items, sort) {
  if (!SORTS[sort]) return items;
  const [, value, dir] = SORTS[sort];
  return items.map(item => [value(item), item]).sort(([a], [b]) =>
    (!a) - (!b) || (a < b ? -dir : a > b ? dir : 0)).map(([, item]) => item);
}

// Model picks are positions in the exact catalogue sent for this section.
export function curateGroups(groups,items) {
  const rows = [], used = new Set(), labels = new Set();
  for (const group of Array.isArray(groups) ? groups : []) {
    const title = typeof group?.title === 'string' ? group.title.replace(/\s+/g,' ').trim() : '';
    if (!title || title.length > 22 || title.split(' ').length > 3 || labels.has(title.toLowerCase()) ||
        !Array.isArray(group.picks)) continue;
    const ids = [...new Set(group.picks.filter(i=>Number.isSafeInteger(i) && items[i])
      .map(i=>items[i].id).filter(id=>!used.has(id)))].slice(0,12);
    if (ids.length < 3) continue;
    ids.forEach(id=>used.add(id));
    labels.add(title.toLowerCase());
    rows.push({title,ids});
    if (rows.length === 4) break;
  }
  return rows;
}

export function localGroups(items) {
  const buckets = new Map();
  function add(name,i) {
    if (!buckets.has(name)) buckets.set(name,[]);
    buckets.get(name).push(i);
  }
  items.forEach((item,i)=>{
    if (item.type==='movie') {
      if (item.runtime>0 && item.runtime<90) add('Under 90 min',i);
      if (item.runtime>=150) add('Long films',i);
    } else {
      const times = (item.seasons || []).flatMap(s=>(s.episodes || []).map(ep=>+ep.runtime)).filter(t=>t>0);
      if (times.length && Math.max(...times)<=30) add('Short episodes',i);
      if (item.seasons?.length===1) add('One season',i);
    }
    const year = yearOf(item);
    if (year) add('The '+(year-year%10)+'s',i);
  });
  return curateGroups([...buckets].map(([title,picks])=>({title,picks})),items);
}
