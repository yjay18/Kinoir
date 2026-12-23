'use strict';
const $$ = selector => [...document.querySelectorAll(selector)];

/* Scrolling past the stage picks the next file. Picking one by hand moves the page to match. */
const files = $$('.file input');
const steps = $$('.steps i');
const watcher = new IntersectionObserver(entries => entries.forEach(entry => {
  if (entry.isIntersecting) files[steps.indexOf(entry.target)].checked = true;
}), { rootMargin: '-2px 0px -98% 0px' });
steps.forEach(step => watcher.observe(step));
files.forEach((file, i) => file.addEventListener('change', () => steps[i].scrollIntoView({ behavior: 'instant' })));

/* The player clip runs while it is on screen, unless the visitor paused it or asked for less motion. */
const clip = document.querySelector('.player video');
if (matchMedia('(max-width: 47.99rem)').matches) clip.src = 'assets/player-small.mp4'; // Safari skips a <source> whose media asks for a width.
const clipButton = document.querySelector('.clip-button');
let wanted = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let onScreen = false;
function updateClip() {
  if (wanted && onScreen) clip.play().catch(() => {}); else clip.pause();
  clipButton.textContent = wanted ? 'Pause clip' : 'Play clip';
  clipButton.classList.toggle('playing', wanted);
}
for (const target of [clip, clipButton]) target.addEventListener('click', () => { wanted = !wanted; updateClip(); });
new IntersectionObserver(([entry]) => { onScreen = entry.isIntersecting; updateClip(); }, { threshold: .3 }).observe(clip);

const menu = document.querySelector('#menu');
menu.addEventListener('click', () => { if (menu.matches(':popover-open')) menu.hidePopover(); });

$$('.copy').forEach(button => button.addEventListener('click', async () => {
  const code = button.previousElementSibling;
  try { await navigator.clipboard.writeText(code.textContent); button.textContent = 'Copied'; }
  catch { getSelection().selectAllChildren(code); }
}));

/* Point the buttons at the newest installers. Without an answer they open the releases page. */
fetch('https://api.github.com/repos/yjay18/Kinoir/releases/latest')
  .then(response => response.ok ? response.json() : Promise.reject())
  .then(release => {
    for (const link of $$('[data-chip]')) {
      const file = release.assets.find(({ name }) => name.endsWith('.dmg') && name.includes(link.dataset.chip));
      if (!file) continue;
      link.href = file.browser_download_url;
      link.querySelector('small').append(`, ${Math.round(file.size / 1e6)} MB`);
    }
    if (release.published_at > '2026-12-24') document.querySelector('.older').remove();
  })
  .catch(() => {});
