/* ================= Posters ================= */
import { artworkFor, coverImage } from './artwork.js';

/* The small inline copy travels with exports even when the Mac cache is unavailable. */
function fileToDataUrl(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(file);
  });
}

// Covers display at roughly 176×264. Normalising large uploads prevents a few
// phone photos from bloating localStorage and every repeated card in the DOM.
export async function coverFromFile(file) {
  if (file.size <= 120 * 1024) return fileToDataUrl(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 600 / img.width);
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/webp', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(img.src); reject(new Error('bad image')); };
    img.src = URL.createObjectURL(file);
  });
}

export const coverSrc = (item, full = false) => coverImage(item, artworkFor(item), full);
