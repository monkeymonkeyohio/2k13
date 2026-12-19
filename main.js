// NBA 2K13 (PSP) in the browser: picks the ISO (remembered on this device), boots the
// recompiled game, draws with WebGPU, plays audio, and handles settings.
import { PSPRenderer } from './renderer.js';
import { un7z } from './un7z.js';
import { mountAssets, assetUrl } from './assets.js';
// Builds without the PSP home menu set <meta name="psp-menu" content="off"> in index.html.
const MENU_BUILD = document.querySelector('meta[name="psp-menu"]')?.content !== 'off';
const assetsMounted = mountAssets();   // assets.7z unpacks in the background from the first second
loadTrophies().catch((e) => console.warn('[trophies]', e.message));   // the list and progress for the home menu and popups
const logAssets = async (Lg) => {
  const t0 = performance.now(), n = await assetsMounted.catch((e) => { Lg.warn('Packed assets: ' + e.message); return 0; });
  if (n) Lg.log(`Assets (assets.7z): ${n} files ready in memory (${Math.round(performance.now() - t0)} ms wait).`, 'g');
};
import { TouchPad } from './touch.js';
import { loadShaderList, PostFX } from './postfx.js';
import { importPack, removePack, loadPack, registerPack, loadImage } from './texpack.js';
import { playIntro } from './intro.js';
import { XMB, describeDisc, archiveKind } from './xmb.js';
import * as Net from './netplay.js';
import { ICONS } from './icons.js';
import { loadTrophies, openTrophyList, progress as trophyProgress } from './trophies.js';
import { SystemUI, mountMemoryStick, exportSaves, importSaves, listSaves } from './sysui.js';
import { Input, PSP, ACTIONS, PRESETS, PAD_NAMES, PSP_NAMES, GROUP, keyName } from './input.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const params = new URLSearchParams(location.search);
const setStatus = (t, err) => { $('status').textContent = t || ''; $('status').classList.toggle('error', !!err); };
window.pspLog = [];

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
const input = new Input();
window.pspInput = input;
const settings = { xmb: true, intro: true, sharp: false, volume: 80, res: '1', resCustom: 1.75, tex: 'off', touch: 'auto', touchLeft: 'stick', cap: '0', capCustom: 30, autoskip: false, dbg: 0, gpuTierApplied: '', pacingFix: 1, fx: [], filter: 'auto', aniso: '1', msaa: '1', fit: 'aspect' };
try {
  const saved = JSON.parse(localStorage.getItem('nba2k13-settings') || '{}');
  // the previous version could turn on a 30 fps cap and auto frame skip by itself, which made
  // gameplay choppy: switch both off once (the user can turn them on again in Settings)
  if (!saved.pacingFix) { delete saved.cap; delete saved.autoskip; saved.pacingFix = 1; }
  Object.assign(settings, saved);
  localStorage.setItem('nba2k13-settings', JSON.stringify(settings));
} catch {}
const saveSettings = () => { try { localStorage.setItem('nba2k13-settings', JSON.stringify(settings)); } catch {} };
// Screen shaders (postfx.js): the list from shaders/defaultshaders.ini, and the WebGL2 stage
let fxList = [], postfx = null;
const fxChain = () => (settings.fx || []).filter(Boolean).map((e) => ({ def: fxList.find((d) => d.id === e.id), values: e.values || [] })).filter((c) => c.def);
const baseScale = () => settings.res === 'custom' ? Math.max(1, Math.min(5, +settings.resCustom || 1)) : (+settings.res || 1);
// As in PPSSPP: "Upscaling" shaders work from the native 1x picture; SSAA shaders need it drawn bigger
const renderScale = () => {
  const ch = fxChain();
  const S = ch.some((c) => c.def.upscaling) ? 1 : baseScale();
  return S * Math.max(1, ...ch.map((c) => c.def.ssaa || 1));
};
const touch = new TouchPad();
window.pspTouch = touch;
const isTouchDevice = () => matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
// with screen shaders the canvas has the screen's real pixel size (the shaders draw the final picture)
function sizeFx() {
  const sc = $('screen'), dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(sc.clientWidth * dpr)), h = Math.max(1, Math.round(sc.clientHeight * dpr));
  if (sc.width !== w || sc.height !== h) { sc.width = w; sc.height = h; }
}
async function applyFx() {
  const R = window.pspRenderer, ch = fxChain();
  if (!R) return;
  try {
    if (!postfx) { postfx = new PostFX(R.dev); window.pspPostFX = postfx; }
    await postfx.setChain(ch);
    R.fx = ch.length ? postfx : null;
  } catch (e) {
    R.fx = null;
    setStatus('Screen shader could not start: ' + e.message, true);
  }
  document.body.classList.toggle('fx', !!R.fx);
  if (R.fx) sizeFx(); else applySettings();   // back to render-resolution canvas
}
function renderFxUI() {
  for (let slot = 0; slot < 3; slot++) {
    const sel = $('opt-fx' + slot), box = $('fx-set' + slot);
    if (!sel) continue;
    if (sel.options.length <= 1) sel.innerHTML = '<option value="">Off</option>' + fxList.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}${d.upscaling ? ' (upscaler)' : ''}</option>`).join('');
    const e = (settings.fx || [])[slot];
    const def = e && fxList.find((d) => d.id === e.id);
    sel.value = def ? def.id : '';
    box.innerHTML = '';
    if (!def) continue;
    def.settings.forEach((st, i) => {
      const v = e.values[i] ?? st.def;
      const row = document.createElement('div'); row.className = 'setting';
      row.innerHTML = `<span>${esc(st.name)}</span><span><input type="range" min="${st.min}" max="${st.max}" step="${st.step || 0.01}" value="${v}"> <small class="hint">${(+v).toFixed(2)}</small></span>`;
      const input = row.querySelector('input'), out = row.querySelector('small');
      input.oninput = () => { e.values[i] = +input.value; out.textContent = (+input.value).toFixed(2); if (postfx) postfx.chain = fxChain(); saveSettings(); };
      box.appendChild(row);
    });
    if (def.upscaling) { const n = document.createElement('small'); n.className = 'hint'; n.textContent = 'Upscalers work from the native 480×272 picture, so the resolution setting is ignored while this is on.'; box.appendChild(n); }
  }
}
for (let slot = 0; slot < 3; slot++) {
  const sel = $('opt-fx' + slot);
  if (!sel) continue;
  sel.onchange = () => {
    settings.fx = settings.fx || [];
    const def = fxList.find((d) => d.id === sel.value);
    settings.fx[slot] = def ? { id: def.id, values: def.settings.map((x) => x.def) } : null;
    settings.fx = settings.fx.filter(Boolean);   // no gaps in the chain
    saveSettings(); renderFxUI(); applySettings(); applyFx();
  };
}
new ResizeObserver(() => { if (document.body.classList.contains('fx')) sizeFx(); }).observe($('screen'));
// Screen fit: keep aspect ratio (CSS default), stretch, or the largest whole multiple of 480x272
// (in device pixels) that fits
function applyFit() {
  const sc = $('screen'), fit = settings.fit || 'aspect';
  document.body.classList.toggle('fit-stretch', fit === 'stretch');
  document.body.classList.toggle('fit-integer', fit === 'integer');
  sc.style.width = '';
  if (fit === 'integer') {
    const full = !!document.fullscreenElement, dpr = window.devicePixelRatio || 1;
    const aw = (full ? innerWidth : innerWidth - 32) * dpr, ah = (full ? innerHeight : innerHeight - 140) * dpr;
    const n = Math.max(1, Math.floor(Math.min(aw / 480, ah / 272)));
    sc.style.width = (480 * n / dpr) + 'px';
  }
  if (document.body.classList.contains('fx')) sizeFx();
}
addEventListener('resize', applyFit);
document.addEventListener('fullscreenchange', applyFit);
// Texture replacement pack: parse the stored pack, register its keys, let the renderer load images
async function setupPack(log) {
  const M = window.pspModule, R = window.pspRenderer, info = $('pack-info');
  if (!M || !M._psp_repl_begin) return;
  let pack = null;
  try { pack = await loadPack(); } catch (e) { if (info) info.textContent = 'Texture pack could not be read: ' + e.message; return; }
  if (!pack) { M._psp_repl_end(0); if (R) R.replLoad = null; if (info) info.textContent = 'No texture pack loaded. Texture replacement packs (folder or .zip with textures.ini) made with hash = xxh32 or xxh64 work.'; return; }
  const list = registerPack(M, pack);
  if (!list) { if (info) info.textContent = `This pack uses the "quick" hash, which is not supported. Packs made with hash = xxh32 or xxh64 work.`; return; }
  if (R) { R.replLoad = (r) => loadImage(list[r]); R.replTex = new Map(); }
  M._psp_hw_reupload();   // textures already on screen are checked against the pack
  const msg = `Texture pack: ${pack.keys.length} replacements (${pack.hash}${pack.ignoreAddress ? ', ignoring addresses' : ''})` +
    (pack.missing ? `, ${pack.missing} missing files` : '') + (pack.unsupported ? `, ${pack.unsupported} in DDS/KTX2/ZIM (not supported)` : '');
  if (info) info.textContent = msg + '.';
  if (log) log(msg, 'g');
}
for (const [btn, input] of [['pack-folder', 'pack-folder-in'], ['pack-zip', 'pack-zip-in']]) {
  $(btn).onclick = () => $(input).click();
  $(input).onchange = async (e) => {
    const files = e.target.files; if (!files || !files.length) return;
    $('pack-info').textContent = 'Reading the pack…';
    try { const n = await importPack(files); $('pack-info').textContent = `Stored ${n} files.`; await setupPack(); }
    catch (err) { $('pack-info').textContent = 'Could not load the pack: ' + err.message; }
    e.target.value = '';
  };
}
$('pack-remove').onclick = async () => { await removePack(); await setupPack(); };
function applySettings() {
  applyFit();
  $('screen').style.imageRendering = settings.sharp ? 'pixelated' : 'auto';
  if (touch.leftKind !== settings.touchLeft) touch.setLeft(settings.touchLeft);
  touch.show(!!window.pspRunning && (settings.touch === 'on' || (settings.touch === 'auto' && isTouchDevice())));
  const R = window.pspRenderer;
  if (R) {
    const S = renderScale();
    R.renderScale = S;
    if (R.canvas && !(R.fx && R.fx.active)) { R.canvas.width = Math.round(480 * S); R.canvas.height = Math.round(272 * S); }
    const [method, f] = settings.tex === 'off' ? ['off', 1] : settings.tex.split(':');
    // texture filtering, anisotropic filtering (needs mipmaps: textures upload again), MSAA
    if (R.texFilter !== settings.filter) { R.texFilter = settings.filter; R.bindGroups.clear(); }
    const aniso = +settings.aniso || 1;
    if (R.aniso !== aniso) { const had = R.aniso !== undefined; R.aniso = aniso; R.samplers.clear(); R.bindGroups.clear(); if (had) window.pspModule?._psp_hw_reupload(); }
    R.msaa = +settings.msaa || 1;
    const ts = { method, factor: +f, depost: !!settings.depost };
    if (!R.texScale || R.texScale.method !== ts.method || R.texScale.factor !== ts.factor || R.texScale.depost !== ts.depost) {
      const had = !!R.texScale;
      R.texScale = ts;
      if (had) window.pspModule?._psp_hw_reupload();   // existing textures get scaled again
    }
  }
  window.pspAudioGain && (window.pspAudioGain.gain.value = settings.volume / 100);
  // frame cap, auto frame skip and debug switches live in the emulator
  const M = window.pspModule;
  if (M && M._psp_set_frame_cap) { M._psp_set_frame_cap(frameCap(), settings.autoskip ? 1 : 0); M._psp_set_dbg(settings.dbg >>> 0); }
}
function frameCap() {
  const v = settings.cap === 'custom' ? +settings.capCustom : +settings.cap;
  return Number.isFinite(v) && v > 0 ? Math.max(5, Math.min(60, Math.round(v))) : 0;
}
// Recommended settings for each kind of graphics card (see classifyGpu in renderer.js)
const GPU_PRESETS = {
  // (frame cap and frame skip are left to the user: skipping frames makes the picture uneven)
  software: { res: '1', tex: 'off', why: 'no hardware GPU: native resolution, no texture scaling' },
  low: { res: '1', tex: 'off', why: 'low-power GPU: native resolution, no texture scaling' },
  mid: { res: '2', tex: 'off', why: '2× resolution' },
  high: { res: '3', tex: 'xbrz:2', why: '3× resolution with xBRZ 2× textures' },
};
// detect-gpu (pmndrs, MIT) matches the graphics card against its benchmark list (kept in assets.7z)
// and gives a tier 0-3 from measured frame rates; it refines the WebGPU-based guess above
async function refineGpuTier(g, L) {
  try {
    await assetsMounted;
    const { getGPUTier } = await import(new URL(assetUrl('assets/gpu/detect-gpu.esm.js'), location.href).href);
    const r = await getGPUTier({ benchmarksURL: new URL('assets/gpu', location.href).href.replace(/\/$/, '') });
    g.detect = r;
    L?.log(`detect-gpu: ${r.gpu || 'unknown GPU'} · tier ${r.tier}${r.fps ? ` · about ${r.fps} fps in its benchmark` : ''} (${r.type})`, 'g');
    if (g.tier === 'software') return;
    if (r.type === 'BENCHMARK' || r.type === 'FALLBACK') g.tier = ['low', 'low', 'mid', 'high'][r.tier] || g.tier;
    else if (r.type === 'BLOCKLISTED' || r.type === 'WEBGL_UNSUPPORTED') g.tier = 'low';
  } catch (e) { L?.log(`detect-gpu unavailable (${e.message}); using the WebGPU adapter details`, 'w'); }
}
function applyGpuPreset(tier) {
  const p = GPU_PRESETS[tier]; if (!p) return;
  Object.assign(settings, { res: p.res, tex: p.tex, gpuTierApplied: tier });
  saveSettings(); applySettings(); if (typeof renderSettings === 'function') renderSettings();
}
function showGpuInfo() {
  const g = window.pspRenderer?.gpuInfo, el = $('gpu-info');
  if (!el) return;
  if (!g) { el.textContent = window.pspRenderer === undefined ? 'Detecting…' : 'No WebGPU: software drawing.'; return; }
  const p = GPU_PRESETS[g.tier];
  el.textContent = `${g.detect?.gpu ? g.detect.gpu + ' (detect-gpu tier ' + g.detect.tier + ')' : g.name} · ${{ software: 'software (no GPU)', low: 'low-power', mid: 'mid-range', high: 'high-end' }[g.tier]}. Recommended: ${p.why}.`;
}
applySettings();

// ---------------------------------------------------------------------------
// The ISO: a File (remembered as a file handle in IndexedDB where the browser allows it)
// ---------------------------------------------------------------------------
function idb() {
  return new Promise((res, rej) => { const r = indexedDB.open('nba2k13', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function idbGet(k) { try { const db = await idb(); return await new Promise((res) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); }); } catch { return null; } }
async function idbSet(k, v) { try { const db = await idb(); await new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = res; }); } catch {} }
async function idbDel(k) { try { const db = await idb(); await new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = res; t.onerror = res; }); } catch {} }

const fileSource = (file) => ({ size: file.size, name: file.name, file, read: async (off, len) => new Uint8Array(await file.slice(off, off + len).arrayBuffer()) });
async function urlSource(url) {
  const h = await fetch(url, { method: 'HEAD' });
  const size = +h.headers.get('content-length');
  return { size, url, read: async (off, len) => new Uint8Array(await (await fetch(url, { headers: { Range: `bytes=${off}-${off + len - 1}` } })).arrayBuffer()) };
}
// Check the disc is NBA 2K13 (USA): the game ID ULUS-10598 sits in UMD_DATA.BIN / PARAM.SFO; cheapest
// is the ISO's volume label plus a scan of the first sectors.
async function checkIso(src) {
  const head = await src.read(0x8000, 0x800);
  const label = new TextDecoder().decode(head.subarray(40, 72)).trim();
  return label;
}

async function chooseIso() {
  if (window.showOpenFilePicker) {
    try {
      const [h] = await showOpenFilePicker({ types: [{ description: 'PSP disc image', accept: { 'application/octet-stream': ['.iso', '.chd', '.zip', '.7z', '.rar'] } }] });
      await idbSet('iso', h);
      return fileSource(await h.getFile());
    } catch (e) { if (e.name === 'AbortError') return null; }
  }
  return new Promise((res) => {
    $('isofile').onchange = (e) => res(e.target.files[0] ? fileSource(e.target.files[0]) : null);
    $('isofile').click();
  });
}
async function rememberedIso() {
  const h = await idbGet('iso');
  if (!h) return null;
  return h;
}

// ---------------------------------------------------------------------------
// Loading screen: weighted steps, a progress bar, live details, a full log and help on failure
// ---------------------------------------------------------------------------
const MB = (n) => (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
const secs = (ms) => (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s';
const MENU_STEPS = [
  { id: 'fw', name: 'Reading the PSP firmware files (font, icons, backgrounds, logos)', w: 30 },
  { id: 'sound', name: 'Decoding the menu sounds and power-on chime', w: 20 },
  { id: 'wave', name: 'Building the background wave from its 3D model', w: 20 },
  { id: 'disc', name: "Reading the game's icon and picture from the disc", w: 15 },
  { id: 'verify', name: 'Checking the menu draws correctly', w: 15 },
];
const STEPS = [
  { id: 'check', name: 'Checking this browser', w: 2 },
  { id: 'disc', name: 'Opening the game disc', w: 3 },
  { id: 'fetch', name: 'Downloading the game code', w: 20 },
  { id: 'unpack', name: 'Unpacking the game code', w: 20 },
  { id: 'compile', name: 'Compiling the game and starting its threads', w: 22 },
  { id: 'gpu', name: 'Setting up graphics', w: 5 },
  { id: 'boot', name: 'Booting the game (until the first picture)', w: 28 },
];
class Loader {
  // steps: what this loader goes through (the game by default; the PSP menu uses its own list)
  constructor(steps = STEPS, title = 'Loading NBA 2K13') {
    this.steps = steps; this.title = title;
    this.t0 = performance.now(); this.cur = null; this.frac = 0; this.lines = window.pspLoader?.lines?.slice() || [];
    this.state = Object.fromEntries(steps.map((x) => [x.id, { s: 'pending', t: 0, note: '' }]));
    $('ld-copy').onclick = () => { navigator.clipboard?.writeText(this.lines.join('\n')).then(() => { $('ld-copy').textContent = 'Copied'; setTimeout(() => ($('ld-copy').textContent = 'Copy log'), 1500); }); };
    $('ld-retry').onclick = async () => { if (this.clearWasm) await idbDel('wasm'); location.reload(); };
    this.timer = setInterval(() => this.tick(), 250);
  }
  show() {
    clearTimeout(window.pspLoaderHide);
    $('loader').querySelector('h2').firstChild.nodeValue = this.title + ' ';
    $('ld-error').classList.remove('show'); $('ld-retry').classList.add('hide'); $('ld-bar').classList.add('busy');
    $('loader').classList.remove('hide'); this.renderSteps(); this.render(); this.log('Loading started on ' + new Date().toLocaleString(), 'g'); }
  stamp() { return ('+' + ((performance.now() - this.t0) / 1000).toFixed(2) + 's').padStart(8); }
  log(text, cls) {
    const el = $('ld-log');
    // identical game lines in a row (ignoring the game's own clock) collapse into one with a count
    const key = text.replace(/^\[game\] \[\s*[\d.]+ /, '[game] [');
    if (key === this.lastKey && el.lastChild) {
      this.repeat++;
      const line = this.lastLine + `  (×${this.repeat})`;
      this.lines[this.lines.length - 1] = line; el.lastChild.textContent = line;
      return;
    }
    this.lastKey = key; this.repeat = 1;
    const line = this.lastLine = this.stamp() + '  ' + text;
    this.lines.push(line);
    const div = document.createElement('div');
    if (cls) div.className = cls;
    div.textContent = line;
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    el.appendChild(div);
    while (el.childNodes.length > 600) el.removeChild(el.firstChild);
    if (atEnd) el.scrollTop = el.scrollHeight;
  }
  start(id, detail) {
    if (this.cur) this.done(this.cur);
    this.cur = id; this.frac = 0; this.stepT = performance.now(); this.state[id].s = 'active';
    const st = this.steps.find((x) => x.id === id);
    $('ld-now').textContent = st.name + '…';
    this.detail(detail || ''); this.hint('');
    this.log('▶ ' + st.name);
    this.renderSteps(); this.render();
  }
  detail(t) { $('ld-detail').textContent = t; }
  hint(t) { $('ld-hint').textContent = t; $('ld-hint').classList.toggle('hide', !t); }
  progress(f) { this.frac = Math.max(this.frac, Math.min(1, f)); this.render(); }
  done(id, note, cls) {
    const st = this.state[id]; if (!st || st.s !== 'active') return;
    st.s = cls || 'done'; st.t = performance.now() - this.stepT; st.note = note || '';
    this.log('✓ ' + this.steps.find((x) => x.id === id).name + (note ? ' — ' + note : '') + ' (' + secs(st.t) + ')', 'ok');
    if (this.cur === id) { this.cur = null; this.frac = 0; }
    this.renderSteps(); this.render();
  }
  skip(id, note) { this.state[id] = { s: 'skip', t: 0, note }; this.log('· ' + this.steps.find((x) => x.id === id).name + ' — ' + note, 'g'); this.renderSteps(); }
  warn(text) { this.log('⚠ ' + text, 'w'); }
  fail(message, tips, opts = {}) {
    const id = this.cur || this.steps[this.steps.length - 1].id;
    this.state[id].s = 'fail';
    this.log('✗ ' + message, 'e');
    for (const t of tips || []) this.log('   tip: ' + t, 'w');
    $('ld-error').innerHTML = `<b>${esc(message)}</b>` + (tips && tips.length ? '<span>How to fix it:</span><ul>' + tips.map((t) => `<li>${esc(t)}</li>`).join('') + '</ul>' : '');
    $('ld-error').classList.add('show');
    $('ld-now').textContent = 'Loading stopped.'; this.detail(''); this.hint('');
    $('ld-bar').classList.remove('busy');
    $('ld-retry').classList.remove('hide');
    this.clearWasm = !!opts.clearWasm;
    clearInterval(this.timer);
    this.renderSteps();
  }
  overall() {
    let total = 0, got = 0;
    for (const st of this.steps) { total += st.w; const s = this.state[st.id].s; if (s === 'done' || s === 'skip' || s === 'warn') got += st.w; else if (st.id === this.cur) got += st.w * this.frac; }
    return got / total;
  }
  render() {
    const p = Math.round(this.overall() * 100);
    $('ld-pct').textContent = p + '%';
    $('ld-bar').firstElementChild.style.width = p + '%';
    $('ld-bar').setAttribute('aria-valuenow', p);
  }
  renderSteps() {
    $('ld-steps').innerHTML = this.steps.map((x) => {
      const st = this.state[x.id];
      const right = st.s === 'done' || st.s === 'warn' ? secs(st.t) + (st.note ? ' · ' + st.note : '') : st.s === 'skip' ? st.note : '';
      return `<li class="${st.s}"><span class="ic"></span><span>${esc(x.name)}</span><small>${esc(right)}</small></li>`;
    }).join('');
  }
  tick() {
    if (!this.cur) return;
    const el = performance.now() - this.stepT;
    if (this.onTick) this.onTick(el);
    const li = $('ld-steps').querySelector('li.active small'); if (li) li.textContent = secs(el);
  }
  finish(msg = 'Have fun!') {
    this.done(this.cur);
    this.log('Ready after ' + secs(performance.now() - this.t0) + '. ' + msg, 'ok');
    clearInterval(this.timer);
    $('ld-now').textContent = 'Ready!';
    $('ld-bar').classList.remove('busy');
    this.render();
    window.pspLoaderHide = setTimeout(() => $('loader').classList.add('hide'), 600);
  }
}
let L = null;

// The game code ships as psp.wasm.7z (under 10 MB); it is unpacked once and kept on this device.
async function fetchWasm() {
  L.start('fetch', 'Contacting the server…');
  let r;
  try { r = await fetch('psp.wasm.7z', { cache: 'no-cache' }); }
  catch (e) { throw Object.assign(new Error('Could not reach the server for psp.wasm.7z (' + e.message + ').'), { tips: ['Check your internet connection, then press Try again.', 'If you host the page yourself, make sure the server is still running.'] }); }
  if (!r.ok) throw Object.assign(new Error(`The server answered ${r.status} for psp.wasm.7z.`), { tips: ['psp.wasm.7z must sit in the same folder as index.html on the server.', 'Re-upload the whole build folder, then reload.'] });
  const len = +(r.headers.get('content-length') || 0);
  const tag = (r.headers.get('etag') || '') + '|' + (r.headers.get('last-modified') || '') + '|' + (r.headers.get('content-length') || '');
  L.log(`psp.wasm.7z on the server: ${len ? MB(len) : 'size unknown'}, version tag "${tag}"`, 'g');
  const cached = await idbGet('wasm');
  if (cached && cached.tag === tag && tag !== '||') {
    r.body?.cancel();
    L.done('fetch', 'already on this device');
    L.skip('unpack', 'cached copy used (' + MB(cached.bytes.byteLength) + ')');
    L.log('Using the game code saved on this device from an earlier visit; nothing to download or unpack.', 'g');
    return { bytes: cached.bytes };
  }
  L.log(cached ? 'A newer version is on the server; replacing the saved copy.' : 'First visit (or cleared storage): downloading the game code once. Next time this step is skipped.', 'g');
  const reader = r.body.getReader(); const parts = []; let got = 0; const t = performance.now(); let lastLog = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    const el = (performance.now() - t) / 1000, rate = got / Math.max(el, 0.05);
    if (len) L.progress(got / len);
    L.detail(`${MB(got)}${len ? ' of ' + MB(len) : ''} · ${MB(rate)}/s` + (len && rate > 0 ? ` · about ${Math.max(0, Math.ceil((len - got) / rate))} s left` : ''));
    if (got - lastLog > 2097152) { lastLog = got; L.log(`downloaded ${MB(got)}${len ? ' / ' + MB(len) : ''}`, 'g'); }
  }
  const packed = new Uint8Array(got); let o = 0; for (const p of parts) { packed.set(p, o); o += p.length; }
  L.done('fetch', MB(got));
  return { packed, tag };
}
function unpackWasm(packed, tag) {
  L.start('unpack', 'Starting the unpacker…');
  L.log(`Unpacking ${MB(packed.length)} of LZMA-compressed code in a background worker (keeps this page responsive).`, 'g');
  return new Promise((res, rej) => {
    const w = new Worker('unpack-worker.js', { type: 'module' });
    const t = performance.now(); let lastLog = 0;
    w.onmessage = (e) => {
      const d = e.data;
      if (d.error) { w.terminate(); rej(Object.assign(new Error('Unpacking failed: ' + d.error), { tips: ['The download was probably cut off or corrupted. Press Try again to download it fresh.'], clearWasm: true })); return; }
      if (d.result) {
        w.terminate();
        const bytes = new Uint8Array(d.result);
        L.done('unpack', MB(bytes.length));
        L.log('Saving the unpacked code on this device so the next start skips downloading and unpacking.', 'g');
        idbSet('wasm', { tag, bytes });
        res(bytes); return;
      }
      L.progress(d.done / d.total);
      const el = (performance.now() - t) / 1000;
      L.detail(`${MB(d.done)} of ${MB(d.total)} unpacked · ${Math.round(d.done / d.total * 100)}%` + (d.done > 0 ? ` · about ${Math.max(0, Math.ceil(el / d.done * (d.total - d.done)))} s left` : ''));
      if (d.done - lastLog > 5 * 1048576) { lastLog = d.done; L.log(`unpacked ${MB(d.done)} / ${MB(d.total)}`, 'g'); }
    };
    w.onerror = (e) => { w.terminate(); rej(Object.assign(new Error('The unpacker could not start: ' + (e.message || 'worker error')), { tips: ['Update your browser; module workers need Chrome 80 or newer.'] })); };
    w.postMessage(packed.buffer, [packed.buffer]);
  });
}

async function checkBrowser() {
  L.start('check');
  const ua = navigator.userAgentData;
  const brand = ua?.brands?.filter((b) => !/Not/.test(b.brand)).map((b) => b.brand + ' ' + b.version).join(', ');
  L.log(`Browser: ${brand || navigator.userAgent}`, 'g');
  L.log(`Device: ${ua?.platform || navigator.platform}, ${navigator.hardwareConcurrency || '?'} CPU threads, ${navigator.deviceMemory ? '≈' + navigator.deviceMemory + ' GB memory' : 'memory size not reported'}`, 'g');
  if (navigator.storage?.estimate) { try { const e = await navigator.storage.estimate(); L.log(`Site storage: ${MB(e.usage || 0)} used of ${MB(e.quota || 0)} allowed`, 'g'); } catch {} }
  if (typeof SharedArrayBuffer === 'undefined' || !crossOriginIsolated) {
    throw Object.assign(new Error('This page is not cross-origin isolated, so the game\'s threads cannot run.'), { tips: [
      'Reload the page once: the helper (coi-sw.js) turns isolation on during the first visit.',
      'If it still fails, the server must send the headers Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp (serve.mjs does this).',
      'Private/guest windows can block the helper; try a normal window.'] });
  }
  L.log('Cross-origin isolation: on (threads available)', 'g');
  const warn = [];
  if (!navigator.gpu) warn.push('WebGPU is not available, so the game will draw in software and run slowly. Update Chrome/ChromeOS (WebGPU is built into Chrome 113+), and check chrome://gpu.');
  if (navigator.deviceMemory && navigator.deviceMemory < 4) warn.push('This device reports under 4 GB of memory. The game reserves about 640 MB; close other tabs and apps first.');
  for (const w of warn) L.warn(w);
  L.done('check', warn.length ? warn.length + ' warning' + (warn.length > 1 ? 's' : '') : 'all good', warn.length ? 'warn' : 'done');
}

async function openDisc(src) {
  L.start('disc', src.name || 'disc image');
  L.log(`Disc image: ${src.name || '(from URL)'}, ${MB(src.size)}`, 'g');
  let head;
  try { head = await src.read(0, 64); }
  catch (e) { throw Object.assign(new Error('Could not read the disc image: ' + e.message), { tips: ['The file may have been moved, renamed or deleted. Choose it again.', 'If it is on a USB drive or SD card, make sure it is still plugged in.'] }); }
  const magic = new TextDecoder().decode(head.subarray(0, 8));
  if (magic === 'MComprHD') {
    const dv = new DataView(head.buffer, head.byteOffset);
    const ver = dv.getUint32(12), logical = ver >= 5 ? Number(dv.getBigUint64(32)) : 0;
    L.log(`Format: CHD version ${ver} (compressed). ${logical ? 'Disc size inside: ' + MB(logical) + ' (' + Math.round(src.size / logical * 100) + '% of that on your device).' : ''}`, 'g');
    if (ver < 5) L.warn('Old CHD version; if the game fails to start, re-make it with a current chdman (createdvd).');
    L.log('CHD hunks are decompressed on the fly as the game reads them.', 'g');
    L.done('disc', 'CHD v' + ver);
  } else {
    let label = '';
    try { label = await checkIso(src); } catch {}
    const ok = /NBA|2K13|ULUS/i.test(label);
    L.log(`Format: ISO. Volume label: "${label || '(none)'}"`, 'g');
    if (src.size < 100 * 1048576) L.warn('This ISO is very small for NBA 2K13 (1.75 GB). It may be incomplete or a different game.');
    if (label && !ok) L.warn('The volume label does not look like NBA 2K13 (USA). Other games are not supported.');
    L.done('disc', 'ISO' + (label ? ' · ' + label : ''));
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
let running = false;
async function boot(src, opts = {}) {
  if (running) return;
  const srcRef = { cur: src };
  window.pspSetDisc = (s) => { srcRef.cur = s; L?.log(`Disc changed to ${s.name || 'another image'} (${MB(s.size)})`, 'g'); };
  running = true; window.pspRunning = true;
  $('picker').classList.add('hide');
  $('stage').style.display = 'block'; $('stage').classList.add('loading');
  setStatus('');
  L = new Loader(); window.pspLoader = L; L.show();
  { const fail = L.fail.bind(L); L.fail = (...a) => { window.pspXMB?.close(); return fail(...a); }; }   // problems show the detailed loader
  if (!opts.gate) await logAssets(L);
  let Module;
  try {
    await checkBrowser();
    await openDisc(src);
    const w = await fetchWasm();
    const wasmBinary = w.bytes || await unpackWasm(w.packed, w.tag);
    L.start('compile', `${MB(wasmBinary.length)} of WebAssembly`);
    L.log('Compiling the recompiled PSP code to native code for this CPU. On a slower Chromebook this can take 10–40 seconds; the page may feel busy meanwhile.', 'g');
    L.log('Then 16 worker threads start (one per game thread), and 640 MB of memory is reserved for the PSP.', 'g');
    L.onTick = (el) => { L.progress(1 - Math.exp(-el / 9000)); if (el > 45000) L.hint('Still compiling. This is the slowest step on low-power devices; it only gets faster on later starts if the browser caches the compiled code.'); };
    const url = URL.createObjectURL(new Blob([wasmBinary], { type: 'application/wasm' }));
    Module = await createPSP({
      locateFile: (path, dir) => path.endsWith('.wasm') ? url : dir + path,
      print: (t) => { pspLog.push(t); if (pspLog.length > 2000) pspLog.splice(0, 1000); if (L && L.cur) L.log('[game] ' + t, 'g'); if (params.has('verbose')) console.log(t); },
      printErr: (t) => { pspLog.push(t); if (pspLog.length > 2000) pspLog.splice(0, 1000); if (L && L.cur) L.log('[game] ' + t, /error|fail|abort/i.test(t) ? 'e' : 'g'); if (params.has('verbose')) console.warn(t); },
      onAbort: (what) => { L.fail('The game stopped with an internal error: ' + what, ['Press Copy log and send it to the developer.', 'Reload the page to try again.']); },
    });
    L.onTick = null;
    L.done('compile', 'threads running');
  } catch (e) {
    const oom = /memory|allocation|RangeError/i.test(e.message || '');
    L.fail(e.message || String(e), e.tips || (oom ? ['The browser could not reserve the ~640 MB the game needs. Close other tabs and apps, then press Try again.', 'Restarting the Chromebook frees the most memory.'] : ['Press Try again. If it keeps failing, press Copy log and send it to the developer.']), { clearWasm: e.clearWasm });
    running = false; return;
  }
  window.pspModule = Module;
  // Serve the game's disc reads from the chosen file.
  const req = Module._psp_iso_req() >> 2;
  const disc = { bytes: 0, reads: 0, ms: 0 }; window.pspDisc = disc;
  (async () => {
    for (;;) {
      const i32 = Module.HEAP32;
      const st = Atomics.load(i32, req);
      if (st !== 1) { const w = Atomics.waitAsync(i32, req, st); if (w.async) await w.value; continue; }   // wait on the value just seen (no lost wake-up)
      const u32 = Module.HEAPU32;
      const off = u32[req + 1] + u32[req + 2] * 4294967296, len = u32[req + 3], dst = u32[req + 4];
      let data; const rt = performance.now();
      try { data = await srcRef.cur.read(off, len); }
      catch (e) {
        data = new Uint8Array(0);
        if (L && L.cur) L.fail('Could not read the disc image: ' + e.message, ['The file may have been moved or the drive unplugged. Choose the game again.']);
        else setStatus('Could not read the disc image: ' + e.message, true);
      }
      disc.bytes += data.length; disc.reads++; disc.ms += performance.now() - rt;
      Module.HEAPU8.set(data.subarray(0, len), dst);
      if (data.length < len) Module.HEAPU8.fill(0, dst + data.length, dst + len);
      Atomics.store(Module.HEAP32, req, 2);
      Atomics.notify(Module.HEAP32, req);
    }
  })();
  const canvas = $('screen');
  let renderer = null, ctx2d = null, img = null;
  const wantGpu = params.get('gpu') !== '0';
  L.start('gpu', wantGpu ? 'Asking the browser for a WebGPU device…' : 'Software drawing (?gpu=0)');
  if (wantGpu) {
    try {
      renderer = await PSPRenderer.create(canvas, Module, { noCanvas: params.has('nocanvas') }); window.pspRenderer = renderer;
      const info = renderer.adapter?.info || {};
      L.log(`WebGPU device: ${[info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' / ') || 'details hidden by the browser'}`, 'g');
      const g = renderer.gpuInfo;
      await refineGpuTier(g, L);
      L.log(`GPU class: ${g.tier}${g.tiled ? ' (tile-based)' : ''} · GPU timing ${renderer.gpuTiming ? 'available' : 'not offered by this browser'}`, 'g');
      showGpuInfo();
      fxList = await loadShaderList().catch((e) => { L.warn('Screen shaders unavailable: ' + e.message); return []; });
      L.log(`${fxList.length} screen shaders available`, 'g');
      renderFxUI(); applySettings(); await applyFx();
      await setupPack((t, c) => L.log(t, c));
    } catch (e) {
      L.warn('WebGPU could not start (' + e.message + '). Falling back to software drawing, which is much slower.');
      L.warn('On a Chromebook: update ChromeOS, then check chrome://gpu shows "WebGPU: Hardware accelerated".');
    }
  }
  if (!renderer) { canvas.width = 480; canvas.height = 272; ctx2d = canvas.getContext('2d'); img = ctx2d.createImageData(480, 272); }
  applySettings();
  L.done('gpu', renderer ? 'WebGPU' : 'software (slow)', renderer ? 'done' : 'warn');
  if (renderer) L.log(`Resolution ${renderScale()}× · texture scaling ${settings.tex}`, 'g');
  L.start('boot', 'Starting the PSP kernel…');
  await mountMemoryStick(Module, (t, c) => L.log(t, c));
  const sysui = new SystemUI(Module, (open) => { if (open) input.down.clear(); });
  window.pspSysUI = sysui;
  L.log('Starting the game: PSP kernel, then the game\'s own startup code. It reads its files from the disc image as it goes.', 'g');
  const bootT = performance.now(); let shownFrames = 0;
  L.onTick = (el) => {
    const fc = Module._psp_frame_count();
    L.progress(Math.min(0.9, 1 - Math.exp(-el / 6000)));
    L.detail(`Game time ${secs(fc * 1000 / 60)} · read ${MB(disc.bytes)} from the disc in ${disc.reads} reads` + (disc.reads ? ` (${MB(disc.bytes / Math.max(disc.ms / 1000, 0.001))}/s)` : ''));
    if (el > 40000 && el < 90000) L.hint('Still booting. The first start on a slow device can take up to a minute. If the disc is on a USB drive or SD card, reads are slower.');
    else if (el >= 90000) L.hint('This is taking unusually long. If nothing changes, press Copy log and send it to the developer.');
  };
  // from the home menu: everything is ready; wait until the game is picked (the menu plays the intro)
  if (opts.gate) {
    const tick = L.onTick; L.onTick = null;
    $('ld-now').textContent = 'Ready. Select NBA 2K13 in the menu to start it.'; L.detail('Everything is loaded; the game starts when you pick it.');
    L.log('Ready to start; waiting for the game to be picked in the menu.', 'ok');
    opts.onReady?.(); await opts.gate;
    L.log('Starting NBA 2K13 from the menu.', 'g');
    $('ld-now').textContent = 'Booting the game (until the first picture)…'; L.stepT = performance.now(); L.onTick = tick;
  }
  // the PSP's game-start animation plays over the first seconds of booting (it doesn't delay the game)
  else if (settings.intro !== false && !params.has('nocanvas') && !params.has('nointro')) playIntro({ volume: settings.volume / 100, audioContext: window.pspAudio, container: $('stage') }).catch(() => {});
  Module.callMain([String(srcRef.cur.size % 4294967296), String(Math.floor(srcRef.cur.size / 4294967296)), params.get('log') || '1', renderer ? '1' : '0']);
  setStatus(renderer ? '' : 'Drawing in software (WebGPU is not available in this browser): it will be slow.');
  // "First picture": the first presented frame that is not (nearly) all black.
  let pictureSeen = false, checking = false;
  const notBlack = (px) => { let lit = 0; for (let i = 0; i < px.length; i += 4 * 37) if (px[i] + px[i + 1] + px[i + 2] > 60) lit++; return lit > px.length / (4 * 37) * 0.01; };
  const checkPicture = async () => {
    if (checking || pictureSeen) return;
    checking = true;
    try { const px = await Promise.race([renderer.capture(), new Promise((_, rej) => setTimeout(() => rej(new Error('readback timeout')), 2000))]); if (px && notBlack(px)) firstPicture(); }
    catch { firstPicture(); }   // cannot read the picture back: trust that drawing has started
    checking = false;
  };
  const firstPicture = () => {
    if (pictureSeen) return; pictureSeen = true;
    L.onTick = null;
    L.log(`First picture after ${secs(performance.now() - bootT)} of booting; ${MB(disc.bytes)} read from the disc so far.`, 'ok');
    L.finish();
    $('stage').classList.remove('loading');
  };

  window.pspScript = window.pspScript || null;   // tests: [[ms, buttons, duration], ...]
  window.pspStart = performance.now();
  let last = -1, frames = 0, t0 = performance.now(), lastBusy = 0, lastGe = 0, lastGpuNs = 0, lastDrawn = 0, lastSt = {}, lastGw = 0, lastPw = 0;
  const perfEl = document.getElementById('perf');
  function frame() {
    sysui.poll();
    const p = sysui.open ? { buttons: 0, lx: 128, ly: 128 } : input.read();   // a system screen has the controls
    let b = p.buttons;
    if (!sysui.open && touch.active) { b |= touch.buttons; if (touch.lx !== 128 || touch.ly !== 128) { p.lx = touch.lx; p.ly = touch.ly; } }
    if (window.pspScript) { const t = performance.now() - window.pspStart; for (const [ms, bt, dur] of window.pspScript) if (t >= ms && t < ms + (dur || 200)) b |= bt; }
    if (window.pspPress && performance.now() < window.pspPress.until) b |= window.pspPress.b;   // tests: remote control
    if (sysui.msg?.open) {   // the PSP's message dialog takes the game's controls (stick works as the d-pad)
      let mb = b; if (p.lx < 64) mb |= 0x80; if (p.lx > 192) mb |= 0x20; if (p.ly < 64) mb |= 0x10; if (p.ly > 192) mb |= 0x40;
      sysui.msg.input(mb); b = 0; p.lx = p.ly = 128;
    }
    Module._psp_set_input(b, p.lx, p.ly);
    if (renderer) {
      if (renderer.update()) { frames++; if (!pictureSeen && renderer.stats.draws > 0 && ++shownFrames % 15 === 0) checkPicture(); }
    }
    else {
      const fc = Module._psp_frame_count();
      if (fc !== last) {
        last = fc;
        const ptr = Module._psp_display_rgba();
        img.data.set(Module.HEAPU8.subarray(ptr, ptr + 480 * 272 * 4));
        ctx2d.putImageData(img, 0, 0);
        frames++; if (!pictureSeen && ++shownFrames % 15 === 0 && notBlack(img.data)) firstPicture();
      }
    }
    const now = performance.now();
    if (now - t0 > 1000) {
      const fp = Module._psp_fatal();
      if (fp && !window.pspFatalShown) {
        window.pspFatalShown = true;
        let msg = ''; for (let i = fp; Module.HEAPU8[i]; i++) msg += String.fromCharCode(Module.HEAPU8[i]);
        setStatus('The game stopped: ' + msg + ' Reload the page to start again (your saves are kept). If it repeats, use Copy log in the loading details and send it.', true);
      }
      // frames the game actually drew (skipped frames are not counted)
      const drawn = Module._psp_frames_drawn ? Module._psp_frames_drawn() : null;
      window.pspFps = renderer && drawn !== null ? (drawn - lastDrawn) * 1000 / (now - t0) : frames * 1000 / (now - t0);
      if (drawn !== null) lastDrawn = drawn;
      const busy = Module._psp_busy_ms(), gbusy = Module._psp_ge_busy_ms();
      window.pspLoad = Math.min(100, Math.round((busy - lastBusy) * 100 / (now - t0)));
      window.pspGeLoad = Math.min(100, Math.round((gbusy - lastGe) * 100 / (now - t0)));
      // real graphics-card time (WebGPU timestamps), when the browser offers them
      const gns = renderer && renderer.gpuTiming ? renderer.gpuNs : null;
      window.pspGpuLoad = gns === null ? null : Math.min(100, Math.round((gns - lastGpuNs) / 1e4 / (now - t0)));
      if (gns !== null) lastGpuNs = gns;
      // where the rest of the time goes: page main thread, threads waiting on each other, draw count
      const st = renderer ? renderer.stats : null, dt = now - t0;
      const gw = Module._psp_ge_wait_ms ? Module._psp_ge_wait_ms() : 0, pw = Module._psp_page_wait_ms ? Module._psp_page_wait_ms() : 0;
      window.pspDetail = st ? {
        page: Math.round((st.pageMs - (lastSt.pageMs || 0)) * 100 / dt),
        gameWaitsGe: Math.round((gw - lastGw) * 100 / dt),
        geWaitsPage: Math.round((pw - lastPw) * 100 / dt),
        gpuBlocked: st.gpuBlocked - (lastSt.gpuBlocked || 0),
        drawsPerFrame: Math.round((st.draws - (lastSt.draws || 0)) / Math.max(1, (st.chunks - (lastSt.chunks || 0)))),
        chunks: st.chunks - (lastSt.chunks || 0),
      } : null;
      if (st) lastSt = { pageMs: st.pageMs, gpuBlocked: st.gpuBlocked, draws: st.draws, chunks: st.chunks };
      lastGw = gw; lastPw = pw;
      lastBusy = busy; lastGe = gbusy; frames = 0; t0 = now;
      if (settings.perf !== false) {
        perfEl.classList.remove('hide');
        perfEl.textContent = `${Math.round(window.pspFps)} fps · CPU ${window.pspLoad}% · GE ${window.pspGeLoad}% · GPU ${window.pspGpuLoad === null ? 'n/a' : window.pspGpuLoad + '%'}`;
        perfEl.title = 'Frames drawn per second · game thread CPU load · graphics-command thread CPU load (PSP GE emulation) · graphics card busy time: every GPU job (drawing, blits, texture scaling, presenting) timed with WebGPU timestamps (n/a if the browser does not offer them)';
        const d = window.pspDetail;
        if (d && settings.perfDetail) perfEl.textContent += ` | page ${d.page}% · game waits GE ${d.gameWaitsGe}% · GE waits page ${d.geWaitsPage}% · GPU-blocked ${d.gpuBlocked} · ${d.drawsPerFrame} draws/chunk`;
        perfEl.classList.toggle('warn', window.pspLoad > 90 || window.pspGeLoad > 90);
      }
      else perfEl.classList.add('hide');
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Audio starts with the first click or key (browsers require a gesture).
  async function startAudio() {
    if (window.pspAudio) return;
    const ac = new AudioContext({ latencyHint: 'interactive' });
    window.pspAudio = ac;
    await ac.audioWorklet.addModule('audio-worklet.js');
    const node = new AudioWorkletNode(ac, 'psp-audio', { outputChannelCount: [2], processorOptions: { buffer: Module.HEAPU8.buffer, ring: Module._psp_audio_ring() } });
    const gain = ac.createGain(); gain.gain.value = settings.volume / 100;
    node.connect(gain).connect(ac.destination);
    window.pspAudioGain = gain;
  }
  addEventListener('pointerdown', startAudio); addEventListener('keydown', startAudio);
  addEventListener('gamepadconnected', startAudio);
}

// ---------------------------------------------------------------------------
// Picker
// ---------------------------------------------------------------------------
// The PSP home menu (XMB): power-on screen, then the menu with the game in it; the game gets ready
// in the background meanwhile and starts (with the game-start animation) when it is picked.
async function chooseGameFile() {
  if (window.showOpenFilePicker) {
    try {
      const [h] = await showOpenFilePicker({ types: [{ description: 'PSP game', accept: { 'application/octet-stream': ['.iso', '.chd', '.zip', '.7z', '.rar'] } }] });
      const f = await h.getFile();
      if (!archiveKind(f.name)) await idbSet('iso', h);
      return { src: fileSource(f), name: f.name };
    } catch { return null; }
  }
  return new Promise((res) => {
    const inp = $('isofile'); inp.accept = '.iso,.chd,.zip,.7z,.rar';
    inp.onchange = (e) => { const f = e.target.files[0]; res(f ? { src: fileSource(f), name: f.name } : null); };
    inp.click();
  });
}
async function startXMB(src, name) {
  $('picker').classList.add('hide');
  // 1. load the PSP menu itself, through the same detailed loader as the game
  const ML = new Loader(MENU_STEPS, 'Loading the PSP menu'); L = ML; window.pspLoader = ML; ML.show();
  ML.log('The PSP menu is built from the PSP firmware 6.60 files on the game disc (fonts, icons, sounds, the wave model).', 'g');
  await logAssets(ML);
  let readyNow, startGame, menuShown = false, pending = null, prepping = false;
  const ready = new Promise((r) => { readyNow = r; }), gate = new Promise((r) => { startGame = r; });
  let xmb = null;
  // 2. once the menu is up, NBA 2K13 gets ready behind it; its loader sits in a panel under the menu
  const prep = (s) => {
    if (prepping) return; prepping = true;
    boot(s, { gate, onReady: () => { readyNow(); xmb.setReady(true); } });
    if (menuShown) xmb.attachLog($('loader'));   // the loader's panel appears with the menu, not over the power-on screen
  };
  xmb = new XMB({
    mount: $('stage'),
    input: () => input.read().buttons,
    volume: settings.volume / 100,
    openSettings: (tab) => { window.pspSettingsTab?.(tab); openSettings(); },
    openTrophies: () => { const x = window.pspXMB; if (x) x.paused = true; openTrophyList($('stage'), () => { if (x) x.paused = false; }); },
    trophySub: () => { const p = trophyProgress(); return p.total ? `${p.pct}% · ${p.got}/${p.total}` : ''; },
    chooseFile: chooseGameFile,
    onMenu: () => { menuShown = true; if (pending) prep(pending); if (prepping) xmb.attachLog($('loader')); },
    onDisc: (s) => { if (running) window.pspSetDisc?.(s); else if (menuShown) prep(s); else pending = s; },
    onLaunch: async () => {
      xmb.setNote('Getting the game ready…');
      await ready;
      if (settings.intro !== false) await new Promise((res) => playIntro({ volume: settings.volume / 100, audioContext: window.pspAudio, onStart: res, container: $('stage') }).then(res, res));
      startGame();
    },
  });
  window.pspXMB = xmb;
  try {
    await xmb.init(null, ML, src ? () => describeDisc(src, name || src.name) : null);
  } catch (e) {
    ML.fail(e.message || String(e), e.tips || ['Press Try again. If it keeps failing, press Copy log and send it to the developer.']);
    const skip = $('ld-skipmenu');
    if (src && !archiveKind(name || src.name)) {
      skip.classList.remove('hide');
      skip.onclick = () => { skip.classList.add('hide'); xmb.close(); boot(src); };
    }
    return;
  }
  ML.finish('Starting the PSP.');
  $('stage').style.display = 'block';
  xmb.start({ coldboot: !params.has('nocoldboot') });
  if (xmb.game?.kind === 'game') prep(src);   // the game gets ready from the first second, behind the power-on screen
  else $('loader').classList.add('hide');
}
const startGame = (src) => {
  if (MENU_BUILD && settings.xmb !== false) return startXMB(src, src.name);
  if (archiveKind(src.name)) { setStatus('That is an archive (.zip / .7z / .rar). Extract the game\'s ISO or CHD from it, then choose that file.', true); return; }
  return boot(src);
};

(async () => {
  if (params.get('iso')) { const s = await urlSource(params.get('iso')); s.name = params.get('iso').split('/').pop(); if (params.has('xmb') && MENU_BUILD) startXMB(s, s.name); else boot(s); return; }
  const h = await rememberedIso();
  if (h) {
    $('play').classList.remove('hide'); $('forget').classList.remove('hide');
    $('choose').textContent = 'Choose a different game';
  }
})();
$('play').onclick = async () => {
  const h = await rememberedIso();
  if (!h) return;
  try {
    if ((await h.queryPermission({ mode: 'read' })) !== 'granted' && (await h.requestPermission({ mode: 'read' })) !== 'granted') { setStatus('Permission to read the ISO was not given.', true); return; }
    startGame(fileSource(await h.getFile()));
  } catch (e) { setStatus('Could not open the ISO again; choose it once more. (' + e.message + ')', true); }
};
$('choose').onclick = async () => { const src = await chooseIso(); if (src) startGame(src); };
$('forget').onclick = async () => { await idbDel('iso'); location.reload(); };
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else ($('stage').requestFullscreen || $('stage').webkitRequestFullscreen)?.call($('stage'), { navigationUI: 'hide' })?.catch?.(() => {});
}
$('fullscreen').onclick = toggleFullscreen;
$('fs-exit').onclick = (e) => { e.stopPropagation(); toggleFullscreen(); };
$('screen').addEventListener('dblclick', toggleFullscreen);
document.addEventListener('keydown', (e) => {   // F toggles fullscreen, unless typing or the settings are open
  if ((e.key !== 'f' && e.key !== 'F') || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  if (document.querySelector('dialog[open]')) return;
  const keys = input?.controls?.keys || {};
  if (Object.values(keys).some((codes) => (codes || []).includes(e.code))) return;   // F is a game button
  e.preventDefault(); toggleFullscreen();
}, true);

// ---------------------------------------------------------------------------
// Settings dialog: presets, rebinding, keyboard picture
// ---------------------------------------------------------------------------
const KB_ROWS = [
  [['Backquote', '`'], ['Digit1', '1'], ['Digit2', '2'], ['Digit3', '3'], ['Digit4', '4'], ['Digit5', '5'], ['Digit6', '6'], ['Digit7', '7'], ['Digit8', '8'], ['Digit9', '9'], ['Digit0', '0'], ['Minus', '-'], ['Equal', '='], ['Backspace', 'Backspace', 2]],
  [['Tab', 'Tab', 1.5], ['KeyQ', 'Q'], ['KeyW', 'W'], ['KeyE', 'E'], ['KeyR', 'R'], ['KeyT', 'T'], ['KeyY', 'Y'], ['KeyU', 'U'], ['KeyI', 'I'], ['KeyO', 'O'], ['KeyP', 'P'], ['BracketLeft', '['], ['BracketRight', ']'], ['Backslash', '\\', 1.5]],
  [['CapsLock', 'Caps', 1.75], ['KeyA', 'A'], ['KeyS', 'S'], ['KeyD', 'D'], ['KeyF', 'F'], ['KeyG', 'G'], ['KeyH', 'H'], ['KeyJ', 'J'], ['KeyK', 'K'], ['KeyL', 'L'], ['Semicolon', ';'], ['Quote', "'"], ['Enter', 'Enter', 2.25]],
  [['ShiftLeft', 'Shift', 2.25], ['KeyZ', 'Z'], ['KeyX', 'X'], ['KeyC', 'C'], ['KeyV', 'V'], ['KeyB', 'B'], ['KeyN', 'N'], ['KeyM', 'M'], ['Comma', ','], ['Period', '.'], ['Slash', '/'], ['ShiftRight', 'Shift', 2.75]],
  [['ControlLeft', 'Ctrl', 1.5], ['AltLeft', 'Alt', 1.5], ['Space', 'Space', 7], ['AltRight', 'Alt', 1.5], ['ControlRight', 'Ctrl', 1.5]],
];
const KB_ARROWS = [[['Escape', 'Esc']], [['ArrowUp', '↑']], [['ArrowLeft', '←'], ['ArrowDown', '↓'], ['ArrowRight', '→']]];
const BY_ID = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));
function pspName(a) { return a.stick ? 'Analog ' + (a.stick[1] < 0 ? '↑' : a.stick[1] > 0 ? '↓' : a.stick[0] < 0 ? '←' : '→') : PSP_NAMES[a.psp] || ''; }
const ICON_ID = { up: 'analog', down: 'analog', left: 'analog', right: 'analog' };
const BIT_ICON = [[PSP.L, 'l'], [PSP.R, 'r'], [PSP.CROSS, 'cross'], [PSP.CIRCLE, 'circle'], [PSP.SQUARE, 'square'], [PSP.TRIANGLE, 'triangle'],
  [PSP.START, 'start'], [PSP.SELECT, 'select'], [PSP.UP, 'dup'], [PSP.DOWN, 'ddown'], [PSP.LEFT, 'dleft'], [PSP.RIGHT, 'dright']];
function iconIds(a) {
  if (ICON_ID[a.id]) return [ICON_ID[a.id]];
  return BIT_ICON.filter(([bit]) => (a.psp & bit) === bit && (a.combo || a.psp === bit)).map(([, n]) => n);
}
const iconHtml = (a) => `<span class="ics">${iconIds(a).map((n) => `<img class="ic" src="${ICONS[n]}" alt="">`).join('')}</span>`;
// Keyboard picture: drawn by keyboard-layout-editor's own code (kle/render.js, kle/serial.js) on any of its preset layouts.
const GROUP_COLOR = { move: '#ff8a80', ball: '#b9f6ca', moves: '#b39ddb', turbo: '#ffd54f', combo: '#f48fb1', direct: '#82b1ff', menu: '#d7b88a' };
const KB_DEFAULTS = { layout: 'ANSI 104', profile: '', plate: '#eeeeee', zoom: 100, color: true, icons: true, glyphs: true };
const kbs = () => Object.assign({}, KB_DEFAULTS, settings.kb);
const KB_GLYPH = { ArrowUp: 'Arrows-Up', ArrowDown: 'Arrows-Down', ArrowLeft: 'Arrows-Left', ArrowRight: 'Arrows-Right', Tab: 'Tab-1', Backspace: 'Unicode-BackSpace-DeleteLeft-Small',
  MetaLeft: 'logo-windows-8', MetaRight: 'logo-windows-8', Enter: 'Return-1', Escape: 'Unicode-Escape-1', PrintScreen: 'Unicode-PrintScreen-1', Pause: 'Unicode-Pause-1',
  PageUp: 'Unicode-Page-Up-1', PageDown: 'Unicode-Page-Down-1', Home: 'Line-Start', End: 'Line-End', ContextMenu: 'Hamburger-Menu', Delete: 'Unicode-DeleteRight-Small' };
const kleDir = { up: '↑', down: '↓', left: '←', right: '→' };
// KLE paints the key body in the cap colour and the top face 1.2x lighter (in Lab). So that the top shows the group colour
// while the edges stay a shade darker (the depth), the body gets the group colour made 1.2x darker.
function capColor(hex) { const c = $color.hex(hex).Lab(); c.l = c.l / 1.2; return c.sRGB8().hex(); }
const fixText = (s) => { if (!/[^\x00-\x7f]/.test(s)) return s; try { return decodeURIComponent(escape(s)); } catch { return s; } };   // some presets are stored double-encoded
const CH = { ',': 'Comma', '.': 'Period', '/': 'Slash', ';': 'Semicolon', "'": 'Quote', '[': 'BracketLeft', ']': 'BracketRight', '`': 'Backquote', '-': 'Minus', '=': 'Equal' };
const WORD = { esc: 'Escape', escape: 'Escape', tab: 'Tab', 'caps lock': 'CapsLock', capslock: 'CapsLock', backspace: 'Backspace', 'back space': 'Backspace', bksp: 'Backspace',
  menu: 'ContextMenu', insert: 'Insert', delete: 'Delete', home: 'Home', end: 'End', pgup: 'PageUp', 'page up': 'PageUp', pgdn: 'PageDown', 'page down': 'PageDown',
  prtsc: 'PrintScreen', 'scroll lock': 'ScrollLock', pause: 'Pause', 'num lock': 'NumLock', '↑': 'ArrowUp', '↓': 'ArrowDown', '←': 'ArrowLeft', '→': 'ArrowRight', space: 'Space' };
const PAIR = { shift: ['ShiftLeft', 'ShiftRight'], ctrl: ['ControlLeft', 'ControlRight'], control: ['ControlLeft', 'ControlRight'], alt: ['AltLeft', 'AltRight'],
  win: ['MetaLeft', 'MetaRight'], super: ['MetaLeft', 'MetaRight'], meta: ['MetaLeft', 'MetaRight'], cmd: ['MetaLeft', 'MetaRight'] };
// Work out which keyboard event code a key of a KLE layout is, from its legend (and how many of its kind came before).
function codeOf(raw, w, st) {
  const lines = fixText(raw).replace(/<br\s*\/?>/gi, '\n').split('\n').map((x) => x.trim()), one = lines.join(' ').trim(), low = one.toLowerCase();
  if (!one) return w >= 2 && !st.space++ ? 'Space' : null;
  if (/^f([1-9]|1\d|2[0-4])$/i.test(one)) return 'F' + one.slice(1);
  if (low.startsWith('pause')) return 'Pause';
  if (low.startsWith('prtsc')) return 'PrintScreen';
  if (low.startsWith('delete')) return 'Delete';
  if (low === 'altgr') return 'AltRight';
  if (PAIR[low]) return PAIR[low][st[low]++ ? 1 : 0] || PAIR[low][1];
  if (low === 'enter' || low === 'return') return st.enter++ ? 'NumpadEnter' : 'Enter';
  if (WORD[low]) return WORD[low];
  const first = lines[0], last = lines[lines.length - 1];
  if (lines.length > 1 && /^[0-9.]$/.test(first) && (last.length > 1 || /[↑↓←→]/.test(last))) return first === '.' ? 'NumpadDecimal' : 'Numpad' + first;     // 7 / Home
  if (lines.length === 1) {
    if (/^[0-9]$/.test(one)) return 'Numpad' + one;
    if (st.numpad && { '/': 1, '*': 1, '-': 1, '+': 1 }[one]) return { '/': 'NumpadDivide', '*': 'NumpadMultiply', '-': 'NumpadSubtract', '+': 'NumpadAdd' }[one];
  }
  if (/^[a-z]$/i.test(last)) return 'Key' + last.toUpperCase();
  if (/^[0-9]$/.test(last)) return 'Digit' + last;
  if (last === '\\') return st.iso ? 'IntlBackslash' : 'Backslash';
  if (last === '#') return 'Backslash';
  return CH[last] || null;
}
function kbBuild() {   // rows for $serial.deserialize + the event code of every key, in key order
  const opt = kbs(), preset = window.KLE_PRESETS.find((p) => p.name === opt.layout) || window.KLE_PRESETS[0];
  const byKey = new Map();
  for (const [a, codes] of Object.entries(input.controls.keys)) for (const c of codes || []) byKey.set(c, a);
  const st = { enter: 0, shift: 0, ctrl: 0, control: 0, alt: 0, win: 0, super: 0, meta: 0, cmd: 0, space: 0, iso: /ISO/.test(preset.name),
    numpad: JSON.stringify(preset.data).includes('Num Lock') };
  const codes = []; let w = 1;
  const rows = preset.data.map((row) => !Array.isArray(row) ? row : row.flatMap((it) => {
    if (typeof it !== 'string') { if (it.w) w = it.w; return [it]; }
    const code = codeOf(it, w, st); w = 1; codes.push(code);
    const a = code && byKey.get(code), A = a && BY_ID[a], lines = fixText(it).split('\n');
    let legend = code && opt.glyphs && KB_GLYPH[code] ? `<i class="kb kb-${KB_GLYPH[code]}"></i>` : lines.join('\n');
    if (A && opt.icons) { const act = A.combo ? A.short : `<img class="kic" src="${ICONS[iconIds(A)[0]]}" alt="">${kleDir[a] || ''}`;
      legend = legend.split('\n').slice(0, 2).join('\n') + '\n'.repeat(Math.max(0, 8 - legend.split('\n').slice(0, 2).length)) + act; }   // 8th label slot = centre-right
    return [{ c: A && opt.color ? capColor(GROUP_COLOR[GROUP[a]]) : '#cccccc', p: opt.profile }, legend];
  }));
  return { rows, codes, byKey, opt };
}
function renderKeyboard() {
  const host = $('kbd-map');
  if (typeof $renderKey === 'undefined' || !window.KLE_PRESETS) { host.textContent = 'Keyboard picture unavailable.'; return; }
  const { rows, codes, byKey, opt } = kbBuild();
  const kb = $serial.deserialize(rows);
  const prof = (k) => (/\b(SA|DSA|DCS|OEM|CHICKLET|FLAT)\b/.exec(k.profile) || [''])[0];
  const parts = kb.keys.map((k, n) => { const c = codes[n], a = c && byKey.get(c);
    return $renderKey.html(k, (s) => s).replace(/^\s*<div/, `<div${c ? ` data-code="${c}"` : ''} title="${esc(a ? BY_ID[a].label : '')}"`).replace("keycap'", `keycap ${prof(k)}'`); });
  const x0 = Math.min(...kb.keys.map((k) => k.bbox.x)), y0 = Math.min(...kb.keys.map((k) => k.bbox.y));
  const W = Math.max(...kb.keys.map((k) => k.bbox.x2)) - x0, H = Math.max(...kb.keys.map((k) => k.bbox.y2)) - y0;
  host.innerHTML = `<div class="kb-sizer"><div id="keyboard"><div id="keyboard-bg" style="width:${W}px;height:${H}px;background-color:${opt.plate}">` +
    `<div style="left:${-x0}px;top:${-y0}px">${parts.join('')}</div></div></div></div>`;
  const sizer = host.firstChild, inner = sizer.firstChild;
  host._fit = () => {   // scale to the dialog's width (times the size setting); skipped while the dialog is closed (width 0)
    const cw = host.clientWidth; if (cw < 100) return;
    const s = Math.min(1.5, (cw - 16) / W) * opt.zoom / 100;
    inner.style.transform = `translate(8px,8px) scale(${s})`; sizer.style.width = Math.ceil(W * s + 16) + 'px'; sizer.style.height = Math.ceil(H * s + 16) + 'px';
  };
  host.style.background = opt.plate;
  host._fit();
  if (!host._ro && window.ResizeObserver) { host._ro = new ResizeObserver(() => host._fit?.()); host._ro.observe(host); }
  const known = new Set(codes), lost = [...byKey.keys()].filter((c) => !known.has(c));
  $('kb-missing').textContent = lost.length ? `This layout has no key for: ${lost.map(keyName).join(', ')} (still bound).` : '';
}
{ // layout and look settings
  const sel = $('kb-layout'); sel.innerHTML = window.KLE_PRESETS.map((p) => `<option>${esc(p.name)}</option>`).join('');
  const sync = () => { const o = kbs(); sel.value = o.layout; $('kb-profile').value = o.profile; $('kb-plate').value = o.plate; $('kb-zoom').value = o.zoom;
    $('kb-color').checked = o.color; $('kb-icons').checked = o.icons; $('kb-glyphs').checked = o.glyphs; };
  const set = (k, v) => { settings.kb = Object.assign(kbs(), { [k]: v }); saveSettings(); renderKeyboard(); };
  sel.onchange = () => set('layout', sel.value); $('kb-profile').onchange = (e) => set('profile', e.target.value);
  $('kb-plate').oninput = (e) => set('plate', e.target.value); $('kb-zoom').oninput = (e) => set('zoom', +e.target.value);
  for (const [id, k] of [['kb-color', 'color'], ['kb-icons', 'icons'], ['kb-glyphs', 'glyphs']]) $(id).onchange = (e) => set(k, e.target.checked);
  $('kb-reset').onclick = () => { settings.kb = { ...KB_DEFAULTS }; saveSettings(); sync(); renderKeyboard(); };
  window.kbSync = sync; sync();
}
const pop = () => $('kb-pop');
function closePop() { pop().classList.add('hide'); document.querySelectorAll('.keycap.sel').forEach((k) => k.classList.remove('sel')); }
$('kbd-map').addEventListener('click', (e) => {
  const k = e.target.closest('.keycap'); if (!k) return;
  stopListening(); closePop(); k.classList.add('sel');
  const code = k.dataset.code, cur = Object.entries(input.controls.keys).find(([, cs]) => (cs || []).includes(code))?.[0];
  const p = pop();
  p.innerHTML = `<h4>${esc(keyName(code) || code)} key does…</h4>` + ACTIONS.map((a) =>
    `<button type="button" data-a="${a.id}" class="${a.id === cur ? 'cur' : ''}">${iconHtml(a)}<span>${esc(a.label)}</span></button>`).join('') +
    (cur ? '<button type="button" data-a="">✕ Nothing (clear)</button>' : '');
  p.classList.remove('hide');
  const r = (k.querySelector('.keytop') || k).getBoundingClientRect(), ph = Math.min(p.offsetHeight, innerHeight * 0.7);
  p.style.left = Math.max(8, Math.min(innerWidth - 308, r.left)) + 'px';
  p.style.top = Math.max(8, Math.min(innerHeight - ph - 8, r.bottom + 6)) + 'px';
  p.onclick = (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    const c = input.controls;
    if (b.dataset.a) c.bindKey(b.dataset.a, code);
    else { for (const a of Object.keys(c.keys)) c.keys[a] = (c.keys[a] || []).filter((x) => x !== code); c.preset = 'custom'; c.save(); }
    closePop(); renderSettings();
  };
});
$('kbd-map').addEventListener('contextmenu', (e) => {
  const k = e.target.closest('.keycap'); if (!k) return; e.preventDefault(); closePop();
  const c = input.controls, code = k.dataset.code;
  for (const a of Object.keys(c.keys)) c.keys[a] = (c.keys[a] || []).filter((x) => x !== code);
  c.preset = 'custom'; c.save(); renderSettings();
});
$('controls').addEventListener('mousedown', (e) => { if (!e.target.closest('#kb-pop') && !e.target.closest('.keycap')) closePop(); });
$('controls').addEventListener('close', closePop);
const QUICK = [['Movement', ['up', 'down', 'left', 'right']], ['Buttons', ['cross', 'square', 'circle', 'triangle', 'l', 'r']],
  ['D-pad & menu', ['dup', 'ddown', 'dleft', 'dright', 'start', 'select']], ['Move shortcuts', ['ohpass', 'bounce', 'behind', 'halfspin', 'putback', 'dunk']]];
function renderQuick() {
  const c = input.controls;
  $('quick-body').innerHTML = QUICK.map(([t, ids]) => `<div class="qgroup"><h3>${t}</h3>` + ids.map((id) => {
    const a = BY_ID[id], k = (c.keys[id] || []).map(keyName), p = a.stick ? [] : (c.pad[id] || []).map((i) => PAD_NAMES[i] || 'B' + i);
    return `<div class="qrow">${iconHtml(a)}<div class="qn">${esc(a.label)}<small>${esc(a.uses)}</small></div><div class="qkeys">` +
      (k.length ? k : ['—']).map((x) => `<span class="qkey">${esc(x)}</span>`).join('') + p.map((x) => `<span class="qkey pad">${esc(x)}</span>`).join('') + '</div></div>';
  }).join('') + '</div>').join('');
}
function renderSettings() {
  window.kbSync?.(); renderKeyboard(); renderQuick();
  const c = input.controls;
  $('opt-sprint').value = c.sprintToggle ? 'toggle' : 'hold';
  $('opt-sharp').checked = settings.sharp;
  $('opt-touch').value = settings.touch; $('opt-touch-left').value = settings.touchLeft;
  $('opt-res').value = settings.res; $('opt-res-custom').value = settings.resCustom; $('opt-tex').value = settings.tex; $('opt-depost').checked = !!settings.depost;
  $('opt-fit').value = settings.fit || 'aspect';
  $('opt-filter').value = settings.filter || 'auto'; $('opt-aniso').value = settings.aniso || '1'; $('opt-msaa').value = settings.msaa || '1';
  updateResUI();
  $('opt-perf').checked = settings.perf !== false;
  $('opt-intro').checked = settings.intro !== false;
  $('opt-perf-detail').checked = !!settings.perfDetail;
  $('opt-cap').value = settings.cap; $('opt-cap-custom').value = settings.capCustom;
  $('cap-custom-row').classList.toggle('hide', settings.cap !== 'custom');
  $('opt-autoskip').checked = !!settings.autoskip;
  for (const el of document.querySelectorAll('.dbg-flag')) el.checked = !!(settings.dbg & +el.dataset.bit);
  showGpuInfo();
  $('opt-volume').value = settings.volume;
  $('opt-preset').innerHTML = Object.entries(PRESETS).map(([id, p]) => `<option value="${id}">${esc(p.name)}</option>`).join('') +
    (c.preset === 'custom' ? '<option value="custom">Custom</option>' : '');
  $('opt-preset').value = c.preset;
  $('bindings').tBodies[0].innerHTML = ACTIONS.map((a) => {
    const k = (c.keys[a.id] || []).map(keyName).join(' / ') || '—';
    const p = a.stick ? 'Left stick' : (c.pad[a.id] || []).map((i) => PAD_NAMES[i] || 'Button ' + i).join(' / ') || '—';
    const head = a.id === 'ohpass' ? '<tr><th colspan="3" style="padding-top:14px">Move shortcuts: one key presses the whole combination (no key set by default; right-click a key to clear it)</th></tr>' : '';
    const name = iconHtml(a) + (a.combo ? `${esc(a.label)} <span class="hint">(${esc(a.uses)})</span>` : `${esc(a.label)} <span class="hint">(${esc(pspName(a))})</span><br><span class="hint">${esc(a.uses)}</span>`);
    return head + `<tr><td>${name}</td><td><button class="bind" data-kind="key" data-action="${a.id}">${esc(k)}</button></td>` +
      `<td>${a.stick ? `<span class="hint">${p}</span>` : `<button class="bind" data-kind="pad" data-action="${a.id}">${esc(p)}</button>`}</td></tr>`;
  }).join('');
}
let listening = null;
function stopListening() {
  if (!listening) return;
  listening.el.classList.remove('listening'); listening = null; input.capture = null;
  $('bind-hint').textContent = 'Click a key or button to change it; right-click to clear it. The left stick of a gamepad always moves.';
}
$('bindings').addEventListener('contextmenu', (e) => {
  const b = e.target.closest('.bind'); if (!b) return;
  e.preventDefault(); stopListening(); input.controls.clear(b.dataset.kind, b.dataset.action); renderSettings();
});
$('bindings').addEventListener('click', (e) => {
  const b = e.target.closest('.bind'); if (!b) return;
  stopListening();
  listening = { el: b, kind: b.dataset.kind, action: b.dataset.action };
  b.classList.add('listening');
  b.textContent = b.dataset.kind === 'key' ? 'Press a key…' : 'Press a button…';
  $('bind-hint').textContent = 'Press the new key or gamepad button. Esc cancels.';
  if (listening.kind === 'pad') {
    const before = new Set();
    for (const gp of navigator.getGamepads?.() || []) if (gp) gp.buttons.forEach((x, i) => { if (x.pressed) before.add(gp.index + ':' + i); });
    const poll = () => {
      if (!listening || listening.el !== b) return;
      for (const gp of navigator.getGamepads?.() || []) {
        if (!gp) continue;
        for (let i = 0; i < gp.buttons.length; i++) if (gp.buttons[i].pressed && !before.has(gp.index + ':' + i)) {
          input.controls.bindPad(b.dataset.action, i); stopListening(); renderSettings(); return;
        }
      }
      requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  }
});
addEventListener('keydown', (e) => {
  if (!listening || listening.kind !== 'key') return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (e.code !== 'Escape') input.controls.bindKey(listening.action, e.code);
  stopListening(); renderSettings();
}, true);
$('opt-preset').onchange = (e) => { if (PRESETS[e.target.value]) input.controls.usePreset(e.target.value); renderSettings(); };
$('opt-sprint').onchange = (e) => { input.controls.sprintToggle = e.target.value === 'toggle'; input.controls.save(); };
$('opt-perf').onchange = (e) => { settings.perf = e.target.checked; saveSettings(); };
$('opt-intro').onchange = (e) => { settings.intro = e.target.checked; saveSettings(); };
$('opt-perf-detail').onchange = (e) => { settings.perfDetail = e.target.checked; saveSettings(); };
$('opt-cap').onchange = (e) => { settings.cap = e.target.value; $('cap-custom-row').classList.toggle('hide', settings.cap !== 'custom'); saveSettings(); applySettings(); };
$('opt-cap-custom').onchange = (e) => { settings.capCustom = Math.max(5, Math.min(60, Math.round(+e.target.value || 30))); e.target.value = settings.capCustom; saveSettings(); applySettings(); };
$('opt-autoskip').onchange = (e) => { settings.autoskip = e.target.checked; saveSettings(); applySettings(); };
for (const el of document.querySelectorAll('.dbg-flag')) el.onchange = () => {
  const bit = +el.dataset.bit;
  settings.dbg = el.checked ? (settings.dbg | bit) : (settings.dbg & ~bit);
  saveSettings(); applySettings();
};
$('dbg-reset').onclick = () => { settings.dbg = 0; saveSettings(); applySettings(); renderSettings(); };
$('gpu-apply').onclick = () => { const g = window.pspRenderer?.gpuInfo; if (g) applyGpuPreset(g.tier); };
$('saves-export').onclick = () => {
  const M = window.pspModule;
  if (!M) { $('saves-info').textContent = 'Start the game first; saves are read from its Memory Stick.'; return; }
  const blob = exportSaves(M);
  if (!blob) { $('saves-info').textContent = 'No saves yet.'; return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `NBA2K13-saves-${new Date().toISOString().slice(0, 10)}.zip`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  $('saves-info').textContent = `Backed up ${listSaves(M).length} save(s).`;
};
$('saves-import').onclick = () => {
  if (!window.pspModule) { $('saves-info').textContent = 'Start the game first, then restore (before loading in the game).'; return; }
  $('saves-file').click();
};
$('saves-file').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { const n = await importSaves(window.pspModule, f); $('saves-info').textContent = `Restored ${n} file(s). Load them from the game's menu.`; }
  catch (err) { $('saves-info').textContent = 'Could not restore: ' + err.message; }
};
function updateResUI() {
  $('res-custom-row').classList.toggle('hide', settings.res !== 'custom');
  const S = renderScale();
  $('res-custom-hint').textContent = `${S.toFixed(2)}× · ${Math.round(480 * S)}×${Math.round(272 * S)} (keeps the original shape)`;
}
$('opt-touch').onchange = (e) => { settings.touch = e.target.value; saveSettings(); applySettings(); };
$('opt-touch-left').onchange = (e) => { settings.touchLeft = e.target.value; saveSettings(); applySettings(); };
$('opt-res').onchange = (e) => { settings.res = e.target.value; saveSettings(); updateResUI(); applySettings(); };
$('opt-res-custom').oninput = (e) => { settings.resCustom = +e.target.value; saveSettings(); updateResUI(); applySettings(); };
$('opt-tex').onchange = (e) => { settings.tex = e.target.value; saveSettings(); applySettings(); };
$('opt-depost').onchange = (e) => { settings.depost = e.target.checked; saveSettings(); applySettings(); };
for (const [id, key] of [['opt-fit', 'fit'], ['opt-filter', 'filter'], ['opt-aniso', 'aniso'], ['opt-msaa', 'msaa']]) $(id).onchange = (e) => { settings[key] = e.target.value; saveSettings(); applySettings(); };
$('opt-sharp').onchange = (e) => { settings.sharp = e.target.checked; saveSettings(); applySettings(); };
$('opt-volume').oninput = (e) => { settings.volume = +e.target.value; saveSettings(); applySettings(); };
renderQuick();
const openSettings = () => { renderSettings(); $('controls').showModal(); };
$('controls-btn').onclick = openSettings; $('settings-btn').onclick = openSettings;
$('controls-close').onclick = () => { stopListening(); $('controls').close(); };
$('controls').addEventListener('close', stopListening);

// Settings tabs (remembers the last one; arrow keys / Home / End move between tabs)
{
  const tabs = [...document.querySelectorAll('#controls .tab')];
  const show = (key, focus) => {
    for (const t of tabs) {
      const on = t.dataset.tab === key;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    }
    const dlg = $('controls'); dlg.classList.add('notrans');   // no switch/fade animations while a tab appears
    for (const p of document.querySelectorAll('#controls .tab-panel')) p.classList.toggle('active', p.dataset.tab === key);
    requestAnimationFrame(() => requestAnimationFrame(() => dlg.classList.remove('notrans')));
    try { localStorage.setItem('nba2k13-settings-tab', key); } catch {}
  };
  for (const t of tabs) {
    t.onclick = () => show(t.dataset.tab);
    t.onkeydown = (e) => {
      const i = tabs.indexOf(t);
      const j = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
      if (j >= 0) { e.preventDefault(); show(tabs[j].dataset.tab, true); }
    };
  }
  let first = 'controls';
  try { first = localStorage.getItem('nba2k13-settings-tab') || first; } catch {}
  show(tabs.some((t) => t.dataset.tab === first) ? first : 'controls');
  window.pspSettingsTab = (k) => show(k);
}
// keep the Trophy Collection entry's progress up to date
addEventListener('psp-trophy', () => { const it = window.pspXMB?.cats?.[4]?.items.find((i) => i.label === 'Trophy Collection'); if (it) { const p = trophyProgress(); it.sub = `${p.pct}% · ${p.got}/${p.total}`; } });
// ad hoc play (Settings > Network)
{ const st = (t) => { $('net-status').textContent = t; }; Net.onStatus(st);
  let hosting = false;
  $('net-host').onclick = async () => { st('Making your code…'); hosting = true;
    try { const c = await Net.hostRoom(); $('net-code').value = c; st('Your code is ' + c + '. Tell your friend to type it under Join. This links up by itself.'); }
    catch (e) { st('Could not start: ' + e.message); } };
  $('net-join').onclick = async () => { const code = $('net-code').value.trim(); if (!code) { st('Type the 6-character code first.'); return; }
    try {
      if (Net.isRoomCode(code) && !hosting) { st('Looking for the game…'); await Net.joinRoom(code); st('Connecting…'); }
      else if (hosting) { await Net.finish(code); st('Connecting…'); }     // long reply code pasted by hand
      else { st('Making your reply code…'); $('net-code').value = await Net.join(code); st('Send this reply code back to the host.'); }
    } catch (e) { st('That code did not work: ' + e.message); } };
  $('net-copy').onclick = () => { navigator.clipboard?.writeText($('net-code').value).then(() => st('Copied.'), () => { $('net-code').select(); document.execCommand('copy'); }); };
  $('net-leave').onclick = () => { hosting = false; Net.leave(); $('net-code').value = ''; };
}

// Manual: manual.pdf.7z is unpacked (in a worker) the first time, then shown in an overlay like settings
{ let manualUrl = null;
  const btn = $('manual-btn'), dlg = $('manual-dlg'), frame = $('manual-frame');
  $('manual-close').onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  const show = () => { if (frame.src !== manualUrl) frame.src = manualUrl; $('manual-dl').href = manualUrl; if (!dlg.open) dlg.showModal(); };
  btn.onclick = () => {
    if (manualUrl) return show();
    btn.disabled = true; const old = btn.title; btn.title = 'Unpacking the manual…';
    fetch('manual.pdf.7z').then((r) => { if (!r.ok) throw new Error('manual.pdf.7z not found (' + r.status + ')'); return r.arrayBuffer(); }).then((buf) => new Promise((res, rej) => {
      const wk = new Worker('unpack-worker.js', { type: 'module' });
      wk.onmessage = (e) => { if (e.data.error) { wk.terminate(); rej(new Error(e.data.error)); } else if (e.data.result) { wk.terminate(); res(e.data.result); } };
      wk.onerror = (e) => rej(new Error(e.message || 'unpack failed'));
      wk.postMessage(buf, [buf]);
    })).then((pdf) => { manualUrl = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' })); show(); })
      .catch((err) => { alert('Could not open the manual: ' + err.message); })
      .finally(() => { btn.disabled = false; btn.title = old; });
  };
}
