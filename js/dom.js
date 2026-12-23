/* ================= DOM utilities ================= */

export const $  = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export const esc = s => String(s ?? '').replace(/[&<>"']/g,
  c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));

export const icon = name => `<i class="ic ic-${name}" aria-hidden="true"></i>`;

/* A short list of options set out as words. The chosen one carries the gold line. */
export const choices = (name, label, options, value) => `<span class="options" role="group" aria-label="${label}">${options.map(([key, text]) =>
  `<button type="button" class="focusable" data-${name}="${key}" aria-pressed="${key === value}">${text}</button>`).join('')}</span>`;

/* The control that took the place of `old` when its part of the screen was drawn again. */
export const counterpart = (old, among) => among.find(el => old.id ? el.id === old.id
  : el.tagName === old.tagName && JSON.stringify(el.dataset) === JSON.stringify(old.dataset));

/* Cross-fade: the new picture goes on top once it is ready, then the old one is taken away. */
export function fadeTo(holder, html) {
  holder.insertAdjacentHTML('beforeend', html);
  const next = holder.lastElementChild;
  next.classList.add('waiting');
  const show = () => {
    next.classList.remove('waiting');
    setTimeout(() => { while (next.isConnected && next.previousElementSibling) next.previousElementSibling.remove(); }, 260);
  };
  ($('img', next)?.decode() || Promise.resolve()).then(show, show);
}

/* A short notice. With `keep` it stays until the next one takes its place. */
export function toast(msg, keep = false) {
  $$('.toast').forEach(t => t.remove());
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.setAttribute('aria-live', 'polite');
  t.textContent = msg;
  document.body.appendChild(t);
  if (!keep) setTimeout(() => t.remove(), 2600);
}
