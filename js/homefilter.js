/* Pure filter/sort logic for the home view; no app state or side effects. */

import { hasDriveSource } from './drive.js';

export const DEFAULT_FILTER = { drive: false, genre: '', type: 'all', unwatched: false, sort: 'default', grid: false };

const yearOf = item => +(`${item.premiered || ''} ${item.dates || ''} ${item.subtitle || ''}`
  .match(/\b(19|20)\d{2}\b/)?.[0] || 0);

// key -> [label, value getter (falsy = unknown, sorts last), direction]
export const SORTS = {
  added: ['Recently added', item => +item.added || 0, -1],
  year: ['Year, newest first', yearOf, -1],
  rating: ['Rating, highest first', item => item.rt?.critics ?? item.rt?.audience ?? 0, -1],
  runtime: ['Runtime, shortest first', item => +item.runtime || 0, 1],
  title: ['Title, A to Z', item => String(item.title || '').replace(/^(the|an?)\s+/i, '').toLowerCase(), 1]
};

// Only offer a sort when at least two titles have the data for it.
export const availableSorts = items =>
  Object.keys(SORTS).filter(key => items.filter(item => SORTS[key][1](item)).length > 1);

export const isFiltering = f => Boolean(f.type !== 'all' || f.unwatched || f.drive || f.genre);

export function filterItems(items, f) {
  return items.filter(item =>
    (f.type === 'all' || item.type === f.type) &&
    (!f.drive || hasDriveSource(item)) &&
    (!f.unwatched || !item.watched));
}

export function sortItems(items, sort) {
  if (!SORTS[sort]) return items;
  const [, value, dir] = SORTS[sort];
  return items.map(item => [value(item), item]).sort(([a], [b]) =>
    (!a) - (!b) || (a < b ? -dir : a > b ? dir : 0)).map(([, item]) => item);
}
