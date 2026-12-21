/* ================= Hover preview (Netflix-style expand) ================= */
import { $, esc } from './dom.js';
import { state } from './state.js';
import { coverSrc, gradientFor } from './covers.js';
import { formatDate } from './format.js';
import { playItem, playEpisode, render } from './views.js';
import { hasPreview, invalidatePreview, previewUrl, requestPreview } from './previews.js';

const pop = document.createElement('div');
pop.id = 'hover-pop';
pop.className = 'glass';
pop.hidden = true;
document.body.appendChild(pop);
let popCardId = null, popShowTimer = null, popHideTimer = null;
let popRevision = 0;
let heroTeaser;
function stopHero() {
  if (!heroTeaser) return;
  heroTeaser.pause();
  heroTeaser.removeAttribute('src');
  heroTeaser.load();
  heroTeaser.remove();
  heroTeaser = null;
}
let popSourceCard = null;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const previewsEnabled = () => !state.settings.reduceEffects &&
  !document.body.classList.contains('reduce-effects') && !reducedMotion.matches;

function stopTeaser() {
  const teaser = $('.pop-teaser', pop);
  if (teaser) { teaser.pause(); teaser.removeAttribute('src'); teaser.load(); teaser.remove(); }
}

function attachTeaser(item, revision) {
  if (revision !== popRevision || pop.hidden || !previewsEnabled() || $('.pop-teaser', pop)) return;
  if (!hasPreview(item.id)) {
    requestPreview(item, { opportunistic: true }).then(ok => { if (ok) attachTeaser(item, revision); });
    return;
  }
  const teaser = document.createElement('video');
  teaser.className = 'pop-teaser';
  teaser.src = previewUrl(item.id);
  teaser.autoplay = teaser.loop = teaser.playsInline = teaser.muted = true;
  teaser.setAttribute('data-preview-reveal', '');
  teaser.addEventListener('error', () => {
    if (revision !== popRevision) return;
    invalidatePreview(item.id);
    stopTeaser();
    requestPreview(item, { opportunistic: true }).then(ok => { if (ok) attachTeaser(item, revision); });
  }, { once: true });
  $('.pop-cover', pop).appendChild(teaser);
}

function popEpisodeList(item) {
  if (item.type !== 'show') return '';
  const eps = [];
  (item.seasons || []).forEach((se, si) => (se.episodes || []).forEach((ep, ei) =>
    eps.push({
      si,
      ei,
      label: `S${si + 1} E${ei + 1}`,
      title: ep.title || `Episode ${ei + 1}`,
      airdate: ep.airdate || ''
    })));
  if (!eps.length) return '';
  return `<div class="pop-eps">${eps.map(e =>
    `<button class="pop-ep focusable" data-pop-ep data-s="${e.si}" data-e="${e.ei}">
      <span class="pop-ep-num">${e.label}</span>${esc(e.title)}
      ${e.airdate ? `<span class="pop-ep-date">${esc(formatDate(e.airdate))}</span>` : ''}</button>`).join('')}</div>`;
}

function showPop(card) {
  if (!card?.isConnected || state.view.name !== 'home') return;
  const id = card.dataset.open;
  const item = state.library.find(i => i.id === id);
  if (!item) return;
  if (popCardId === id && !pop.hidden) return;
  const revision = ++popRevision;
  stopTeaser();
  popCardId = id;
  popSourceCard = card;
  const src = coverSrc(item);
  const resume = state.watchLog.some(w => w.itemId === id);
  pop.innerHTML = `
    <div class="pop-cover" style="background:${gradientFor(item.title)}">
      ${src ? `<img src="${esc(src)}" alt="" data-remove-on-error>` : ''}
      <div class="cover-fallback">${esc((item.title || '?')[0].toUpperCase())}</div>
    </div>
    <div class="pop-body">
      <div class="pop-title">${esc(item.title)}</div>
      ${item.subtitle ? `<div class="pop-sub">${esc(item.subtitle)}</div>` : ''}
      <div class="pop-actions">
        <button class="pill-btn accent small focusable" data-pop-play>${resume ? 'Resume' : 'Play'}</button>
        <button class="pill-btn small focusable" data-pop-details>Details</button>
      </div>
      ${popEpisodeList(item)}
    </div>`;
  const r = card.getBoundingClientRect();
  const w = Math.min(320, innerWidth - 24);
  pop.style.width = w + 'px';
  pop.style.maxHeight = Math.max(120, innerHeight - 24) + 'px';
  pop.style.left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 12)) + 'px';
  pop.style.visibility = 'hidden';
  pop.hidden = false;
  pop.inert = false;
  // Measure before revealing so the first frame is already inside the viewport.
  pop.style.top = Math.max(12, Math.min(Math.max(84, r.top - 46), innerHeight - 12 - pop.offsetHeight)) + 'px';
  pop.style.visibility = '';
  if (previewsEnabled()) attachTeaser(item, revision);
}

export function hidePop() {
  clearTimeout(popShowTimer);
  clearTimeout(popHideTimer);
  popShowTimer = null;
  popHideTimer = null;
  stopHero();
  ++popRevision;
  if (pop.hidden) return;            // scroll calls this every frame; nothing left to undo
  stopTeaser();
  pop.hidden = true;
  pop.inert = true;
  popCardId = null;
}

pop.addEventListener('transitionend', event => {
  if (event.target === pop && event.propertyName === 'display' && pop.hidden) {
    stopTeaser();
    pop.replaceChildren();
  }
});
reducedMotion.addEventListener('change', () => { if (reducedMotion.matches) stopTeaser(); });
new MutationObserver(() => { if (!previewsEnabled()) stopTeaser(); })
  .observe(document.body, { attributes: true, attributeFilter: ['class'] });

function previewAfterDwell(e) {
  if (!previewsEnabled()) return;
  const hero = e.target.closest('[data-preview-title]');
  if (hero) {
    if (hero.contains(e.relatedTarget)) return;
    hidePop();
    const id = hero.dataset.previewTitle;
    const revision = ++popRevision;
    popShowTimer = setTimeout(async () => {
      const item = state.library.find(i => i.id === id);
      if (!hasPreview(id) && !await requestPreview(item, { opportunistic: true })) return;
      if (!hero.isConnected || revision !== popRevision || !previewsEnabled() || document.hidden) return;
      const video = heroTeaser = document.createElement('video');
      video.className = 'hero-teaser';
      video.dataset.previewReveal = '';
      video.autoplay = video.loop = video.playsInline = video.muted = true;
      video.src = previewUrl(id);
      video.onerror = () => { if (video === heroTeaser) stopHero(); };
      $('.art', hero).append(video);
    }, 850);
    return;
  }
  const card = e.target.closest('.card[data-open]');
  if (!card || (e.relatedTarget && card.contains(e.relatedTarget))) return;
  clearTimeout(popHideTimer);
  if (card.dataset.open === popCardId && !pop.hidden) return;
  clearTimeout(popShowTimer);
  popShowTimer = setTimeout(() => showPop(card), 750);   // dwell before the preview opens
}
function leavePreview(e) {
  const hero = e.target.closest('[data-preview-title]');
  if (hero && !hero.contains(e.relatedTarget)) { hidePop(); return; }
  const card = e.target.closest('.card[data-open]');
  if (!card) return;
  if (e.relatedTarget && (pop.contains(e.relatedTarget) || card.contains(e.relatedTarget))) return;
  clearTimeout(popShowTimer);
  popHideTimer = setTimeout(hidePop, 200);
}
for (const name of ['mouseover', 'focusin']) $('#view').addEventListener(name, previewAfterDwell);
for (const name of ['mouseout', 'focusout']) $('#view').addEventListener(name, leavePreview);
window.addEventListener('blur', hidePop);
reducedMotion.addEventListener('change', hidePop);
pop.addEventListener('mouseenter', () => clearTimeout(popHideTimer));
pop.addEventListener('mouseleave', () => { if (!pop.contains(document.activeElement)) popHideTimer = setTimeout(hidePop, 200); });
pop.addEventListener('focusin', () => clearTimeout(popHideTimer));
pop.addEventListener('focusout', e => { if (!pop.contains(e.relatedTarget)) popHideTimer = setTimeout(hidePop, 200); });
$('#view').addEventListener('pointerdown', e => {
  if (e.target.closest('[data-scroll]')) hidePop();
}, { passive: true });
pop.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  hidePop();
  if (popSourceCard?.isConnected) popSourceCard.focus({ preventScroll: true });
});
pop.addEventListener('click', e => {
  const id = popCardId;
  if (!id) return;
  const ep = e.target.closest('[data-pop-ep]');
  if (e.target.closest('[data-pop-play]')) { hidePop(); playItem(id); }
  else if (e.target.closest('[data-pop-details]')) { hidePop(); state.view = { name: 'detail', id }; render(); }
  else if (ep) { hidePop(); playEpisode(id, +ep.dataset.s, +ep.dataset.e); }
});
window.addEventListener('scroll', hidePop, { passive: true });
$('#view').addEventListener('scroll', hidePop, { capture: true, passive: true });
window.addEventListener('resize', hidePop, { passive: true });
window.addEventListener('blur', hidePop);
document.addEventListener('visibilitychange', () => { if (document.hidden) hidePop(); });
