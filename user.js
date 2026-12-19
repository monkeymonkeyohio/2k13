// The player's profile: a name, a picture and the PlayStation Plus icon (from the Vita's system
// software). Shown in the home menu's corner and on the trophy screen; the name is also the
// console nickname the game reads (and shows to the other player in ad hoc play).
import { assetUrl } from './assets.js';

const KEY = 'nba2k13psp.user';
export function getUser() {
  let u = {}; try { u = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch {}
  return { name: u.name || 'Player', avatar: u.avatar || null, plus: u.plus !== false };
}
export function setUser(patch) {
  const u = { ...getUser(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(u)); } catch { throw new Error('That picture is too large to keep.'); }
  pushNickname(); window.dispatchEvent(new CustomEvent('psp-user', { detail: u }));
  return u;
}
export const avatarUrl = (u = getUser()) => u.avatar || assetUrl('assets/vita/user/avatar_default.png');
export const plusUrl = () => assetUrl('assets/vita/user/psplus.png');

// a picture file -> a 128x128 square (cropped from the middle), small enough to keep in the browser
export async function pictureToAvatar(file) {
  const im = await createImageBitmap(file), c = document.createElement('canvas'); c.width = c.height = 128;
  const s = Math.min(im.width, im.height);
  c.getContext('2d').drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, 128, 128);
  return c.toDataURL('image/jpeg', 0.9);
}

// the game's nickname (sceUtilityGetSystemParamString): ASCII, up to 127 bytes
export function pushNickname() {
  const m = window.pspModule, p = m?._psp_nickname_buf?.(); if (!p) return;
  const b = new TextEncoder().encode(getUser().name.replace(/[^\x20-\x7e]/g, '?')).slice(0, 127);
  m.HEAPU8.fill(0, p, p + 128); m.HEAPU8.set(b, p);
}

// a small HTML chip (picture, name, PS Plus icon) for the trophy screen and settings
export function userChip(cls = 'user-chip') {
  const u = getUser();
  const esc = (s) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  return `<span class="${cls}"><img class="uc-av" src="${avatarUrl(u)}" alt=""><span class="uc-name">${esc(u.name)}</span>${u.plus ? `<img class="uc-plus" src="${plusUrl()}" alt="PlayStation Plus">` : ''}</span>`;
}
