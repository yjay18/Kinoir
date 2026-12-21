/* ================= Keyboard navigation ================= */
import { $, $$ } from './dom.js';
import { state, isAirClient } from './state.js';
import { render, goBack, playNextEpisode, dismissPlayerOverlay } from './views.js';
import { openAddModal, openSettings, modalOpen, closeModal } from './modals.js';
import { toggleChat } from './concierge.js';

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

document.addEventListener('keydown', () => document.body.classList.add('keyboard-nav'), true);
document.addEventListener('pointerdown', () => document.body.classList.remove('keyboard-nav'), true);

function focusAndReveal(target) {
  const reduced = reducedMotion.matches || document.body.classList.contains('reduce-effects');
  const behavior = reduced ? 'instant' : 'smooth';
  target.focus({ preventScroll: true });
  const row = target.closest('.row');
  if (!row || !target.matches('.card')) {
    target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior });
    return;
  }

  const card = target.getBoundingClientRect();
  const shelf = row.getBoundingClientRect();
  // Include the final focus scale even while its transition is still starting.
  const halfWidth = Math.max(card.width, target.offsetWidth * (reduced ? 1 : 1.045)) / 2;
  const center = card.left + card.width / 2;
  const left = center - halfWidth - 8;
  const right = center + halfWidth + 8;
  const scrollX = left < shelf.left ? left - shelf.left : Math.max(0, right - shelf.right);
  if (scrollX) row.scrollBy({ left: scrollX, behavior });

  const label = target.querySelector('.card-label');
  const expanded = label ? Math.max(0, label.scrollHeight - label.clientHeight) : 0;
  const top = card.top - (reduced ? 4 : 20);
  const bottom = card.bottom + expanded + 12;
  const headerBottom = document.querySelector('.topbar')?.getBoundingClientRect().bottom || 0;
  const visibleTop = headerBottom + 12;
  const scrollY = top < visibleTop ? top - visibleTop : Math.max(0, bottom - innerHeight);
  if (scrollY) window.scrollBy({ top: scrollY, behavior });
}

export function focusFirst() {
  if ($('#modal-root').firstElementChild || !$('#chat-panel').hidden) return;
  const el = $('#view .focusable');
  if (el) focusAndReveal(el);
}

function moveFocus(dx, dy) {
  const rows = $$('#view [data-navrow]')
    .filter(r => !r.closest('[hidden]'))
    .map(r => $$('.focusable', r).filter(el => !el.disabled && !el.closest('[hidden]'))).filter(r => r.length);
  if (!rows.length) return;
  let ri = rows.findIndex(r => r.includes(document.activeElement));
  let ci = ri >= 0 ? rows[ri].indexOf(document.activeElement) : 0;
  if (ri < 0) { focusAndReveal(rows[0][0]); return; }
  if (dy && document.activeElement.closest('.card-grid')) {      // wrapped grid: step to the card above/below
    const here = document.activeElement.getBoundingClientRect();
    const target = rows[ri].map(el => [el, el.getBoundingClientRect()])
      .filter(([, r]) => Math.abs(r.left - here.left) < 8 && (r.top - here.top) * dy > 8)
      .sort(([, a], [, b]) => (a.top - b.top) * dy)[0];
    if (target) { focusAndReveal(target[0]); return; }
  }
  if (dy) ri = Math.min(rows.length - 1, Math.max(0, ri + dy));
  if (dx) ci = Math.min(rows[ri].length - 1, Math.max(0, ci + dx));
  ci = Math.min(ci, rows[ri].length - 1);
  const target = rows[ri][ci];
  focusAndReveal(target);
}

function isTyping(e) {
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
}

document.addEventListener('keydown', e => {
  if ($('#library-menu')?.matches(':popover-open')) return;
  // Escape works everywhere
  if (e.key === 'Escape') {
    if (modalOpen()) { closeModal(); return; }
    if (!$('#chat-panel').hidden) { toggleChat(false); return; }
    if (isTyping(e)) { e.target.blur(); focusFirst(); return; }
    if (dismissPlayerOverlay()) return;
    if (state.view.name !== 'home') { goBack(); return; }
    return;
  }
  if (modalOpen()) return;                    // native Tab/Enter inside modals
  if (isTyping(e)) return;                    // don't hijack typing
  if (state.view.name === 'picker' && e.key.startsWith('Arrow')) return;   // the picker swipes with arrows

  switch (e.key) {
    case 'ArrowLeft':  e.preventDefault(); moveFocus(-1, 0); break;
    case 'ArrowRight': e.preventDefault(); moveFocus(1, 0);  break;
    case 'ArrowUp':    e.preventDefault(); moveFocus(0, -1); break;
    case 'ArrowDown':  e.preventDefault(); moveFocus(0, 1);  break;
    case 'Backspace':  if (state.view.name !== 'home') goBack(); break;
    case '/': e.preventDefault(); $('#search-input').focus(); break;
    case 'a': case 'A': if (!isAirClient) openAddModal(); break;
    case 'c': case 'C': toggleChat(); break;
    case 's': case 'S': if (!isAirClient) openSettings(); break;
    case 'p': case 'P': state.view = { name: 'picker' }; render(); break;
    case 'n': case 'N': playNextEpisode(); break;
    case 'h': case 'H': $('#brand').click(); break;
    case 'e': case 'E': if (!isAirClient && state.view.name === 'detail') openAddModal(state.view.id); break;
  }
});
