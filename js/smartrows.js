/* Smart home-page rows built from a sentence ("rainy Sunday comfort films").
   Saved per device via store so rows follow the browser, not library.json. */

import { state, store, uid, isAirClient } from './state.js';
import { $, $$, esc, toast } from './dom.js';
import { llmJson, yearOf } from './ai.js';
import { render, rowHtml } from './views.js';

const EXAMPLE_PROMPTS = [
  'rainy Sunday comfort films',
  'under 100 minutes and tense',
  'shows to binge with friends'
];

const getRows = () => (Array.isArray(store.get('smartRows', [])) ? store.get('smartRows', []) : []);
const setRows = rows => store.set('smartRows', rows);

// rows being rebuilt in place (↻) and a brand-new row being created
const working = new Set();
let creating = null;

const oneLine = s => String(s ?? '').replace(/\s+/g, ' ').trim();

function buildCatalog() {
  return state.library.map(item => [
    item.id, item.title, item.type, yearOf(item), item.genre || '',
    (item.ollamaTags || []).join(', '),
    oneLine(item.aiSummary || item.subtitle || '').slice(0, 120)
  ].map(oneLine).join(' | ')).join('\n');
}

/* Ask the model for a row title and the best-matching library ids. */
async function buildSmartRow(prompt) {
  const json = await llmJson(
    'You are choosing titles from a personal media library for a home-screen row.\n' +
    'Pick the titles that best match the request, ordered best first (at most 30).\n' +
    'Respond with ONLY JSON: {"title": "a short row title", "ids": ["id", ...]}.\n' +
    'Use the exact ids from the catalog; never invent titles or ids.\n\n' +
    `Request: ${prompt}\n\n` +
    'Catalog — one per line (id | title | type | year | genre | tags | summary):\n' +
    buildCatalog());
  if (!json) return null;
  const ids = (Array.isArray(json.ids) ? json.ids : []).map(String);
  const valid = new Set(state.library.map(i => i.id));
  const kept = ids.filter(id => valid.has(id)).slice(0, 30);
  const title = oneLine(json.title || '').slice(0, 60) || prompt.slice(0, 60);
  return { title, ids: kept };
}

function shimmerRow() {
  const cards = Array.from({ length: 6 }, () =>
    '<div class="shimmer-card"><div class="shimmer-cover"></div></div>').join('');
  return `<section class="row-section smart-row shimmer" aria-hidden="true">
    <div class="row-title shimmer-title"></div>
    <div class="row shimmer-row">${cards}</div>
  </section>`;
}

function newRowHtml() {
  return `<div class="smart-new">
    <button type="button" class="smart-new-chip pill-btn small focusable" data-smart-new-toggle
      title="Create a home row from a sentence" aria-label="Create a new row">＋ New row</button>
    <div class="smart-new-form" data-smart-new-form hidden>
      <div class="smart-new-inputrow">
        <input type="text" class="smart-new-input" data-smart-new-input
          placeholder="Describe a row — e.g. rainy Sunday comfort films"
          aria-label="Describe a new row">
        <button type="button" class="pill-btn accent small focusable" data-smart-new-submit
          aria-label="Create row">Create</button>
      </div>
      <div class="smart-new-examples">
        ${EXAMPLE_PROMPTS.map(p =>
          `<button type="button" class="smart-example focusable" data-smart-example="${esc(p)}">${esc(p)}</button>`).join('')}
      </div>
    </div>
  </div>`;
}

export function smartRowsHtml() {
  const rows = getRows();
  const byId = new Map(state.library.map(i => [i.id, i]));
  let html = '';
  for (const row of rows) {
    if (working.has(row.id)) { html += shimmerRow(); continue; }
    const items = row.ids.map(id => byId.get(id)).filter(Boolean);
    html += `<div class="smart-row" data-smart-row="${esc(row.id)}">${
      items.length
        ? rowHtml(row.title, items)
        : `<section class="row-section"><div class="row-title">${esc(row.title)}<span class="count">0</span></div>
           <div class="smart-row-empty">No matching titles — re-run or remove this row.</div></section>`
    }</div>`;
  }
  if (creating) html += shimmerRow();
  if (!isAirClient) html += newRowHtml();
  return html;
}

const controlsHtml = id => `<span class="smart-controls">
    <button type="button" class="smart-btn focusable" data-smart-rerun="${esc(id)}"
      title="Re-run this prompt" aria-label="Re-run this prompt">↻</button>
    <button type="button" class="smart-btn focusable" data-smart-rename="${esc(id)}"
      title="Rename row" aria-label="Rename row">✎</button>
    <button type="button" class="smart-btn focusable" data-smart-remove="${esc(id)}"
      title="Remove row" aria-label="Remove row">✕</button>
  </span>`;

async function submitNewRow(prompt) {
  if (isAirClient || !prompt) return;
  const id = uid();
  creating = { id, prompt };
  render();
  const result = await buildSmartRow(prompt);
  creating = null;
  if (!result || !result.ids.length) {
    render();
    toast(result ? 'No matching titles found for that' : 'Could not build the row — check the AI provider');
    return;
  }
  setRows([...getRows(), { id, prompt, title: result.title, ids: result.ids, created: Date.now() }]);
  render();
  toast(`Added “${result.title}” row ✓`);
  return id;
}

export async function createSmartRow(prompt) {
  if (isAirClient) return null;
  return (await submitNewRow(prompt)) || null;
}

export function removeSmartRow(id) {
  if (isAirClient) return;
  setRows(getRows().filter(row => row.id !== id));
  if (state.view.name === 'home' || state.view.name === 'detail') render();
}

async function rerunRow(id) {
  if (isAirClient) return;
  const row = getRows().find(r => r.id === id);
  if (!row) return;
  working.add(id);
  render();
  const result = await buildSmartRow(row.prompt);
  working.delete(id);
  if (!result || !result.ids.length) {
    render();
    toast(result ? 'No matching titles found for that' : 'Could not re-run the prompt');
    return;
  }
  setRows(getRows().map(r => r.id === id ? { ...r, title: result.title, ids: result.ids } : r));
  render();
  toast(`Refreshed “${result.title}” ✓`);
}

// Electron has no window.prompt, so rename happens inline in the row title.
function renameRow(id, wrap) {
  const row = getRows().find(r => r.id === id);
  const bar = wrap && $('.row-title', wrap);
  if (!row || !bar) return;
  bar.innerHTML = `<input type="text" class="smart-rename-input" value="${esc(row.title)}"
    maxlength="60" aria-label="Row name">`;
  const input = $('input', bar);
  input.focus(); input.select();
  let done = false;
  const finish = save => {
    if (done) return;
    done = true;
    const name = input.value.trim().slice(0, 60);
    if (save && name) setRows(getRows().map(r => r.id === id ? { ...r, title: name } : r));
    render();
  };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

function removeRow(id) {
  const rows = getRows();
  const row = rows.find(r => r.id === id);
  if (!row) return;
  if (!confirm(`Remove the “${row.title}” row?`)) return;
  setRows(rows.filter(r => r.id !== id));
  render();
}

function expandNewRow() {
  const form = $('[data-smart-new-form]');
  if (!form) return;
  form.hidden = false;
  $('[data-smart-new-input]')?.focus();
}

function onSmartClick(e) {
  if (e.target.closest('[data-smart-new-toggle]')) { expandNewRow(); return; }
  if (e.target.closest('[data-smart-new-submit]')) {
    submitNewRow($('[data-smart-new-input]')?.value.trim() || '');
    return;
  }
  const example = e.target.closest('[data-smart-example]');
  if (example) { submitNewRow(example.dataset.smartExample); return; }
  const rerun = e.target.closest('[data-smart-rerun]');
  if (rerun) { rerunRow(rerun.dataset.smartRerun); return; }
  const rename = e.target.closest('[data-smart-rename]');
  if (rename) { renameRow(rename.dataset.smartRename, rename.closest('[data-smart-row]')); return; }
  const remove = e.target.closest('[data-smart-remove]');
  if (remove) { removeRow(remove.dataset.smartRemove); return; }
}

let smartRowsBound = false;

export function bindSmartRows(root) {
  if (!isAirClient) $$('[data-smart-row]', root).forEach(wrap => {
    const bar = $('.row-title', wrap);
    if (bar && !bar.querySelector('.smart-controls'))
      bar.insertAdjacentHTML('beforeend', controlsHtml(wrap.dataset.smartRow));
  });
  const input = $('[data-smart-new-input]', root);
  if (input) input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); submitNewRow(input.value.trim()); }
  });
  if (smartRowsBound) return;
  smartRowsBound = true;
  document.addEventListener('click', onSmartClick);
}
