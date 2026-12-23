/* ================= Keyboard navigation ================= */
import { $, $$ } from './dom.js';
import { state, isAirClient } from './state.js';
import { goBack, openView, playNextEpisode, dismissPlayerOverlay } from './views.js';
import { openAddModal, modalOpen, closeModal } from './modals.js';
import { openSettings } from './settings.js';
import { toggleChat } from './concierge.js';

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

document.addEventListener('keydown', () => document.body.classList.add('keyboard-nav'), true);
document.addEventListener('pointerdown', () => document.body.classList.remove('keyboard-nav'), true);

// CSS scroll-padding on the page and margins on the cells keep the target clear of the bar and the edges.
function focusAndReveal(target) {
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'nearest', inline: 'nearest',
    behavior: reducedMotion.matches || state.settings.reduceEffects ? 'instant' : 'smooth' });
}

export function focusFirst() {
  if ($('#modal-root').firstElementChild || !$('#chat-panel').hidden) return;
  $('#view .focusable')?.focus({ preventScroll: true });
}

function moveFocus(dx, dy) {
  const rows = $$('#view [data-navrow]')
    .map(row => $$('.focusable', row).filter(el => !el.disabled && el.closest('[data-navrow]') === row && el.checkVisibility()))
    .filter(row => row.length);
  if (!rows.length) return;
  const at = document.activeElement;
  const row = rows.findIndex(cells => cells.includes(at));
  if (row < 0) { focusAndReveal(rows[0][0]); return; }
  const col = rows[row].indexOf(at);
  if (dy && at.closest('.card-grid')) {          // a wrapped grid: the card above or below
    const here = at.getBoundingClientRect();
    const target = rows[row].map(el => [el, el.getBoundingClientRect()])
      .filter(([, r]) => Math.abs(r.left - here.left) < 8 && (r.top - here.top) * dy > 8)
      .sort(([, a], [, b]) => (a.top - b.top) * dy)[0];
    if (target) { focusAndReveal(target[0]); return; }
  }
  const cells = rows[Math.min(rows.length - 1, Math.max(0, row + dy))];
  focusAndReveal(cells[Math.min(cells.length - 1, Math.max(0, col + dx))]);
}

const isTyping = el => el.matches('textarea, select, input:not([type=checkbox])');

document.addEventListener('keydown', e => {
  if ($(':popover-open')) return;                 // an open menu closes itself on Escape
  if (e.key === 'Escape') {
    if (modalOpen()) closeModal();
    else if (!$('#chat-panel').hidden) toggleChat(false);
    else if (isTyping(e.target) && e.target.type !== 'range') { e.target.blur(); focusFirst(); }
    else if (!dismissPlayerOverlay() && !$('#btn-back').hidden) goBack();
    return;
  }
  if (modalOpen() || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (state.view.name === 'picker' && e.key.startsWith('Arrow')) return;   // the picker swipes with arrows

  switch (e.key) {
    case 'ArrowLeft':  e.preventDefault(); moveFocus(-1, 0); break;
    case 'ArrowRight': e.preventDefault(); moveFocus(1, 0);  break;
    case 'ArrowUp':    e.preventDefault(); moveFocus(0, -1); break;
    case 'ArrowDown':  e.preventDefault(); moveFocus(0, 1);  break;
    case 'Enter':      if (e.target.matches('[type=checkbox]')) e.target.click(); break;
    case 'Backspace':  if (!$('#btn-back').hidden) goBack(); break;
    case '/': e.preventDefault(); $('#search-input').focus(); break;
    case 'a': case 'A': if (!isAirClient) openAddModal(); break;
    case 'c': case 'C': toggleChat(); break;
    case 's': case 'S': if (!isAirClient) openSettings(); break;
    case 'p': case 'P': openView({ name: 'picker' }); break;
    case 'n': case 'N': playNextEpisode(); break;
    case 'v': case 'V': $('.topbar .voice')?.click(); break;
    case 'h': case 'H': $('#brand').click(); break;
    case 'e': case 'E': if (!isAirClient && state.view.name === 'detail') openAddModal(state.view.id); break;
  }
});
