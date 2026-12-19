// Trophies: the list comes from the PS3 NBA 2K13 TROPHY.TRP (TROPCONF.SFM / TROP.SFM and its icons),
// trimmed to the trophies the PSP game can also earn. Earned trophies are kept in this browser.
import { assetUrl, assetsReady } from './assets.js';
import { userChip } from './user.js';

const KEY = 'nba2k13psp.trophies';
const GRADE_ORDER = ['platinum', 'gold', 'silver', 'bronze'];
const GRADE_COLOR = { platinum: '#cfe3ef', gold: '#e8c25a', silver: '#c8cdd2', bronze: '#c08457' };
const VITA_TEXT = 'You have earned a trophy!';   // the Vita's English notification text
let data = null, earned = {}, popupQ = [], popupBusy = false, sounds = {};

const load = () => { try { earned = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { earned = {}; } };
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(earned)); } catch {} };

export async function loadTrophies() {
  if (data) return data;
  await assetsReady();
  data = await (await fetch('assets/trophies/trophies.json')).json();
  load();
  sounds.unlock = assetUrl('assets/vita/trophy.flac');   // the Vita's trophy sound
  if (!document.getElementById('vita-font')) {   // the Vita's system font (SCE Rodin Cattleya)
    const st = document.createElement('style'); st.id = 'vita-font';
    st.textContent = `@font-face{font-family:VitaRodin;src:url(${assetUrl('assets/vita/ltn0.ttf')})}@font-face{font-family:VitaRodin;font-weight:bold;src:url(${assetUrl('assets/vita/ltn4.ttf')})}`;
    document.head.appendChild(st);
  }
  return data;
}

export const trophyIcon = (t) => assetUrl('assets/trophies/' + (t ? t.icon : 'ICON0.PNG'));
export const isEarned = (id) => !!earned[id];

export function progress() {
  if (!data) return { got: 0, total: 0, pct: 0, by: {} };
  const by = {}; let got = 0;
  for (const g of GRADE_ORDER) by[g] = 0;
  for (const t of data.trophies) if (earned[t.id]) { got++; by[t.grade]++; }
  // the PlayStation counts progress by points: bronze 15, silver 30, gold 90, platinum 180
  const pts = { platinum: 180, gold: 90, silver: 30, bronze: 15 };
  let have = 0, all = 0;
  for (const t of data.trophies) { all += pts[t.grade]; if (earned[t.id]) have += pts[t.grade]; }
  return { got, total: data.trophies.length, pct: all ? Math.floor(have * 100 / all) : 0, by };
}

// Earn a trophy (ignored if already earned). Earning every other trophy earns the platinum.
export function unlock(id) {
  if (!data || earned[id]) return false;
  const t = data.trophies.find((x) => x.id === id); if (!t) return false;
  earned[id] = Date.now(); save(); popup(t);
  const plat = data.trophies.find((x) => x.grade === 'platinum');
  if (plat && !earned[plat.id] && data.trophies.every((x) => x === plat || earned[x.id])) { earned[plat.id] = Date.now(); save(); popup(plat); }
  window.dispatchEvent(new CustomEvent('psp-trophy', { detail: t }));
  return true;
}

export function resetTrophies() { earned = {}; save(); }

function popup(t) { popupQ.push(t); if (!popupBusy) nextPopup(); }
function nextPopup() {
  const t = popupQ.shift(); if (!t) { popupBusy = false; return; }
  popupBusy = true;
  const host = document.getElementById('stage') || document.body;
  // the PS Vita's own notification bubble, grade icons, font and text (from its 3.60 system software),
  // sized as on the Vita's 960x544 screen
  const el = document.createElement('div');
  el.className = 'trophy-pop';
  el.style.setProperty('--vs', (host.clientWidth || 960) / 960);
  el.style.setProperty('--bubble', `url(${assetUrl('assets/vita/bubble.png')})`);
  el.innerHTML = `<div class="tp-bg"></div><img class="tp-icon" src="${trophyIcon(t)}" alt=""><div class="tp-text"><span>${esc(VITA_TEXT)}</span>
    <b><img src="${assetUrl('assets/vita/' + t.grade + '.png')}" alt="">${esc(t.name)}</b></div>`;
  host.appendChild(el);
  const s = sounds.unlock;
  if (s) { const a = new Audio(s); a.volume = 0.8; a.play().catch(() => {}); }
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
  setTimeout(() => el.classList.remove('in'), 5000);
  setTimeout(() => { el.remove(); nextPopup(); }, 5300);
}
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Counters kept between games (e.g. streaks), next to the earned list
const CKEY = 'nba2k13psp.trophyCounters';
const readC = () => { try { return JSON.parse(localStorage.getItem(CKEY) || '{}'); } catch { return {}; } };
const writeC = (c) => { try { localStorage.setItem(CKEY, JSON.stringify(c)); } catch {} };
export function bump(name, n = 1) { const c = readC(); c[name] = (c[name] || 0) + n; writeC(c); return c[name]; }
export function setCounter(name, value) { const c = readC(); c[name] = value; writeC(c); return value; }
export const counter = (name) => readC()[name] || 0;

// The trophy list opened from the home menu, laid out like the PS Vita's Trophies app
// (its background, grade icons, lock and hidden-trophy pictures, and font)
export async function openTrophyList(host, onClose) {
  await loadTrophies();
  const p = progress(), A = (f) => assetUrl('assets/vita/app/' + f);
  const el = document.createElement('div');
  el.className = 'trophy-list';
  el.style.setProperty('--vs', (host.clientWidth || 960) / 960);
  el.style.backgroundImage = `url(${A('bg.jpg')})`;
  const sorted = [...data.trophies].sort((a, b) => a.id - b.id);
  const gi = (g) => `<img class="tl-g" src="${A('g_' + g + '.png')}" alt="${g}">`;
  el.innerHTML = `<header><img class="tl-icon" src="${trophyIcon()}" alt=""><div class="tl-head"><h2>${esc(data.title)}</h2>
    <div class="tl-prog"><span>${p.pct}%</span><div class="tl-bar"><i style="width:${p.pct}%"></i></div></div>
    <div class="tl-counts">${GRADE_ORDER.map((g) => `<span>${gi(g)}${p.by[g]}</span>`).join('')}</div></div>${userChip('user-chip tl-user')}</header>
    <ul>${sorted.map((t) => { const got = earned[t.id], secret = t.hidden && !got;
      return `<li class="${got ? 'got' : 'locked'}" tabindex="0"><span class="tl-ti"><img src="${secret ? A('hidden.png') : trophyIcon(t)}" alt="">${got ? '' : `<img class="tl-lock" src="${A('lock.png')}" alt="">`}</span>
      <div><b>${secret ? 'Hidden Trophy' : esc(t.name)}</b><span>${secret ? '' : esc(t.detail)}</span>${got ? `<em>${new Date(got).toLocaleString()}</em>` : ''}</div>${secret ? gi('none') : gi(t.grade)}</li>`; }).join('')}</ul>`;
  host.appendChild(el);
  const items = [...el.querySelectorAll('li')]; let sel = 0;
  const focus = () => { items[sel]?.focus(); items[sel]?.scrollIntoView({ block: 'nearest' }); };
  focus();
  const close = () => { removeEventListener('keydown', key, true); el.remove(); onClose?.(); };
  const key = (e) => {
    const k = e.code; let used = true;
    if (['Escape', 'Backspace', 'KeyX', 'KeyO'].includes(k)) close();
    else if (k === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); focus(); }
    else if (k === 'ArrowUp') { sel = Math.max(0, sel - 1); focus(); }
    else used = false;
    if (used) { e.preventDefault(); e.stopPropagation(); }
  };
  addEventListener('keydown', key, true);
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); close(); });
  return { close };
}

window.pspTrophies = { unlock, reset: resetTrophies, progress, bump, setCounter, counter };
