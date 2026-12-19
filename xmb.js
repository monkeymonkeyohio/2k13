// A PSP-style home menu (XMB) for the port, built from the PSP firmware's own files (firmware 6.60,
// unpacked from the update on the game disc): the power-on logos, glow textures and chime, the
// monthly background colours, the menu icons and sounds, and the PSP system font. The game's
// entry uses the disc's own ICON0.PNG / PIC1.PNG / PARAM.SFO. Archives (.zip / .7z / .rar) are
// listed with PPSSPP's archive icons. The layout and motion are recreated, not the firmware's code.
import { PGF, PGFText } from './pgf.js';
import { MsgDialog } from './msgdialog.js';
import { Wave, parseWave } from './xmbwave.js';
import { getUser, avatarUrl, plusUrl } from './user.js';

const A = new URL('./assets/', import.meta.url);
const X = (p) => new URL('xmb/' + p, A);
const RES = 3;                 // canvas pixels per PSP pixel
const B = { UP: 0x10, RIGHT: 0x20, DOWN: 0x40, LEFT: 0x80, TRIANGLE: 0x1000, CIRCLE: 0x2000, CROSS: 0x4000, START: 0x8 };
const CAT_Y = 52, CAT_X = 108, CAT_GAP = 74, ITEM_Y = 138, ITEM_GAP = 46;

import { assetUrl, assetsReady } from './assets.js';
// menu theme (Settings > Display): a month's colour or the user's own colour
export function menuTheme() { try { return JSON.parse(localStorage.getItem('nba2k13.menutheme') || '{}'); } catch { return {}; } }
function shade(hex, k) { const n = parseInt(hex.slice(1), 16), f = (v) => Math.max(0, Math.min(255, Math.round(v * k))); return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`; }
const loadImg = (url) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = assetUrl(url); });
const ease = (cur, target, k) => cur + (target - cur) * k;

// ---------------------------------------------------------------------------
// Reading ICON0 / PIC1 / PARAM.SFO straight from an ISO (ISO 9660)
// ---------------------------------------------------------------------------
async function isoFile(src, path) {
  const pvd = await src.read(0x8000, 2048);
  if (String.fromCharCode(...pvd.subarray(1, 6)) !== 'CD001') return null;
  let dv = new DataView(pvd.buffer, pvd.byteOffset);
  let lba = dv.getUint32(156 + 2, true), size = dv.getUint32(156 + 10, true);
  for (const part of path.split('/')) {
    const dir = await src.read(lba * 2048, size);
    const d = new DataView(dir.buffer, dir.byteOffset);
    let found = null;
    for (let o = 0; o < dir.length;) {
      const len = dir[o];
      if (!len) { o = (Math.floor(o / 2048) + 1) * 2048; continue; }
      const nl = dir[o + 32], name = String.fromCharCode(...dir.subarray(o + 33, o + 33 + nl)).replace(/;1$/, '');
      if (name.toUpperCase() === part.toUpperCase()) { found = { lba: d.getUint32(o + 2, true), size: d.getUint32(o + 10, true) }; break; }
      o += len;
    }
    if (!found) return null;
    lba = found.lba; size = found.size;
  }
  return src.read(lba * 2048, size);
}
function readSfo(b) {
  const out = {};
  if (!b || b.length < 20 || b[1] !== 0x50) return out;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ko = dv.getUint32(8, true), dof = dv.getUint32(12, true), n = dv.getUint32(16, true);
  for (let i = 0; i < n; i++) {
    const e = 20 + i * 16, k = dv.getUint16(e, true), fmt = dv.getUint16(e + 2, true), len = dv.getUint32(e + 4, true), off = dv.getUint32(e + 12, true);
    let key = ''; for (let j = ko + k; b[j]; j++) key += String.fromCharCode(b[j]);
    out[key] = fmt === 0x404 ? dv.getUint32(dof + off, true) : new TextDecoder().decode(b.subarray(dof + off, dof + off + len)).replace(/\0+$/, '');
  }
  return out;
}
const blobImg = async (bytes) => bytes ? loadImg(URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))) : null;
export function archiveKind(name, head) {
  const n = (name || '').toLowerCase();
  if (head && head[0] === 0x50 && head[1] === 0x4B) return 'zip';
  if (head && head[0] === 0x37 && head[1] === 0x7A && head[2] === 0xBC) return '7z';
  if (head && head[0] === 0x52 && head[1] === 0x61 && head[2] === 0x72 && head[3] === 0x21) return 'rar';
  return n.endsWith('.zip') ? 'zip' : n.endsWith('.7z') ? '7z' : n.endsWith('.rar') ? 'rar' : null;
}
// A CHD's 2048-byte-sector view, read through a small libchdr build in a worker (chdpeek-worker.js).
function chdSectors(src) {
  return new Promise((resolve, reject) => {
    if (!src.file && !src.url) { reject(new Error('no file to read')); return; }
    const w = new Worker(new URL('./chdpeek-worker.js', import.meta.url));
    let n = 0; const waiting = new Map();
    w.onmessage = (e) => { const f = waiting.get(e.data.id); waiting.delete(e.data.id); f?.(e.data); };
    w.onerror = (e) => reject(new Error(e.message));
    const call = (msg) => new Promise((res) => { const id = ++n; waiting.set(id, res); w.postMessage({ ...msg, id }); });
    call({ type: 'open', file: src.file, url: src.url && new URL(src.url, location.href).href, size: src.size }).then((r) => {
      if (r.error || !(r.size > 0)) { w.terminate(); reject(new Error(r.error || 'not a readable CHD')); return; }
      const reader = { size: r.size, read: async (off, len) => { const x = await call({ type: 'read', off, len }); if (!x.data) throw new Error('CHD read failed'); return x.data; }, close: () => w.terminate() };
      setTimeout(() => w.terminate(), 60000);   // only needed while the menu reads the icons
      resolve(reader);
    });
  });
}
// What the menu shows for a chosen file: the disc's own icon, title and background for an ISO,
// the archive icon for an archive, otherwise a generic UMD entry.
export async function describeDisc(src, name) {
  const head = await src.read(0, 16).catch(() => null);
  const arc = archiveKind(name, head);
  if (arc) return { kind: 'archive', arc, title: name || 'Archive', sub: arc.toUpperCase() + ' archive' };
  const g = { kind: 'game', title: 'NBA 2K13', sub: name || '', icon0: null, pic1: null };
  if (head && String.fromCharCode(...head.subarray(0, 8)) === 'MComprHD') {   // CHD: decompress its sectors in a worker
    try { src = await chdSectors(src); } catch (e) { console.warn('CHD icon reader', e); return g; }
  }
  try {
    const sfo = readSfo(await isoFile(src, 'PSP_GAME/PARAM.SFO'));
    if (sfo.TITLE) g.title = sfo.TITLE;
    g.icon0 = await blobImg(await isoFile(src, 'PSP_GAME/ICON0.PNG'));
    g.pic1 = await blobImg(await isoFile(src, 'PSP_GAME/PIC1.PNG'));
  } catch (e) { console.warn('could not read the disc icons', e); }
  return g;
}

// ---------------------------------------------------------------------------
// Sounds (lossless, from the firmware) through Web Audio
// ---------------------------------------------------------------------------
class Sounds {
  constructor() { this.buf = {}; }
  ctx() {
    if (!this.ac) this.ac = new (window.AudioContext || window.webkitAudioContext)();
    if (this.ac.state === 'suspended') this.ac.resume().catch(() => {});
    return this.ac;
  }
  async load(names) {
    const ac = this.ctx();
    await Promise.all(names.map(async ([key, url]) => { try { this.buf[key] = await ac.decodeAudioData(await (await fetch(url)).arrayBuffer()); } catch (e) { console.warn('sound', key, e); } }));
  }
  play(key, vol = 1) {
    const b = this.buf[key]; if (!b) return null;
    const ac = this.ctx(), s = ac.createBufferSource(), g = ac.createGain();
    g.gain.value = vol * (this.volume ?? 1); s.buffer = b; s.connect(g).connect(ac.destination); s.start();
    return s;
  }
}

// ---------------------------------------------------------------------------
export class XMB {
  // opts: { input() -> PSP buttons, volume, openSettings(tab), chooseFile() -> {src, name} | null,
  //         onDisc(src, name), onLaunch() -> Promise (resolves when the game may start), playIntro() }
  constructor(opts) {
    this.o = opts; this.snd = new Sounds(); this.snd.volume = opts.volume ?? 1;
    this.ready = false; this.busy = false; this.closed = false;
    const wrap = this.wrap = document.createElement('div');
    wrap.id = 'xmb';
    // sits in the page's game screen area (opts.mount = #stage), not over the whole window
    Object.assign(wrap.style, { position: 'absolute', inset: '0', zIndex: 4, background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', userSelect: 'none', touchAction: 'none', borderRadius: 'inherit', overflow: 'hidden' });
    const box = this.box = document.createElement('div');
    Object.assign(box.style, { position: 'relative', width: '100%', aspectRatio: '480 / 272', flex: 'none' });
    const c = this.canvas = document.createElement('canvas');
    c.width = 480 * RES; c.height = 272 * RES;
    Object.assign(c.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
    box.appendChild(c); wrap.appendChild(box);
    this.g = c.getContext('2d');
    this.dialog = new MsgDialog(box, c);
    this.cat = 4; this.catX = this.cat; this.t0 = performance.now(); this.fade = 0; this.phase = 'load';
    this.prev = 0; this.rep = { b: 0, t: 0 };
    this.pic1A = 0; this.focusT = 0; this.waveT0 = performance.now();
  }

  // Loads everything the menu needs, reporting each file to the loader (R: start/log/progress/done/warn).
  // Any missing or broken file stops here with an error: the menu is never shown half-drawn.
  async init(game, R = null, describe = null) {
    const log = (t, c) => R?.log(t, c), kb = (n) => (n / 1024).toFixed(1) + ' KB';
    await assetsReady();
    const missing = [];
    const get = async (url, what) => {
      try {
        const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status);
        const b = await r.arrayBuffer(); log(`  ${what} (${kb(b.byteLength)})`, 'g'); return b;
      } catch (e) { missing.push(`${what}: ${e.message}`); log(`  ✗ ${what}: ${e.message}`, 'e'); return null; }
    };
    const img = async (url, what) => {
      const b = await get(url, what); if (!b) return null;
      const im = await loadImg(URL.createObjectURL(new Blob([b], { type: 'image/png' })));
      if (!im || !im.naturalWidth) { missing.push(what + ': not a valid image'); return null; }
      try { await im.decode(); } catch {}
      return im;
    };
    // 1. firmware files
    R?.start('fw', 'flash0:/font/ltn0.pgf, topmenu_icon.rco, system_plugin_fg.rco, 01-12_03g.bmp, opening_plugin.rco');
    const iconNames = ['AJ', 'AL', 'AM', 'AN', 'AO', 'AP', 'AQ', 'BH', 'BI', 'BJ', 'BK', 'BP', 'BQ', 'BR', 'BS', 'BV', 'BW', 'BX', 'BY', 'CB', 'CF',
      'CX', 'CY', 'CZ', 'DA', 'DD', 'DH', 'busy', 'battery', 'zip', '7z', 'rargray'];
    const fontBuf = await get(new URL('font/ltn0.pgf', A), 'PSP system font ltn0.pgf');
    try { this.font = fontBuf ? new PGF(fontBuf) : null; } catch (e) { missing.push('PSP font: ' + e.message); }
    { const t = await loadImg('assets/trophies/ICON0.PNG');   // drawn at the size of a game's ICON0 (144x80)
      if (t) { const c = document.createElement('canvas'); c.width = 144; c.height = 80; c.getContext('2d').drawImage(t, 0, 0, 144, 80); this.trophyIcon = c; } }
    await this.loadUser(); addEventListener('psp-user', () => this.loadUser());
    this.icons = {}; let n = 0;
    for (const name of iconNames) { this.icons[name] = await img(X('icons/' + name + '.png'), `icon ${name}`); R?.progress(++n / (iconNames.length + 9)); }
    const theme = menuTheme();
    const month = theme.month && theme.month !== 'auto' ? theme.month : String(new Date().getMonth() + 1).padStart(2, '0');
    this.bg = await img(X(`bg/${month}.png`), `background for month ${+month}`);
    if (theme.color) { const c = document.createElement('canvas'); c.width = 480; c.height = 272; const g2 = c.getContext('2d');   // the user's own colour, shaded like the PSP's backgrounds
      const gr = g2.createLinearGradient(0, 0, 0, 272); gr.addColorStop(0, shade(theme.color, 1.25)); gr.addColorStop(0.55, theme.color); gr.addColorStop(1, shade(theme.color, 0.45));
      g2.fillStyle = gr; g2.fillRect(0, 0, 480, 272); this.bg = c; }
    { let u = null; try { u = localStorage.getItem('nba2k13.menubg'); } catch {} if (u) { const c = await loadImg(u); if (c) { this.bg = c; this.customBg = true; } } }   // the user's own menu picture
    this.tex = {};
    for (const f of ['tex_logo', 'tex_psp_logo', 'tex_glow', 'tex_glow_A', 'tex_glow_B_top', 'tex_glow_B_mid', 'tex_glow_B_buttom']) {
      this.tex[f] = await img(X(f + '.png'), `power-on texture ${f}`); R?.progress(++n / (iconNames.length + 9));
    }
    const cbJson = await get(X('coldboot.json'), 'power-on script (opening_plugin.rco: objects, anim_logo, anim_month_01–12)');
    try { this.cb = cbJson ? JSON.parse(new TextDecoder().decode(cbJson)) : null; } catch (e) { missing.push('power-on script: ' + e.message); }
    if (missing.length) throw this.missingError(missing);
    R?.done('fw', `${iconNames.length} icons, ${Object.keys(this.tex).length} power-on textures, font`);
    // 2. sounds
    R?.start('sound', 'Cursor, Cancel, System OK / NG and the power-on chime (lossless FLAC)');
    const sounds = [['cursor', X('sfx/cursor.flac'), 'menu cursor'], ['cancel', X('sfx/cancel.flac'), 'menu cancel'], ['chime', X('coldboot.flac'), 'power-on chime'],
      ['ok', new URL('sfx/psp_confirm.flac', A), 'System OK'], ['ng', new URL('sfx/psp_cancel.flac', A), 'System NG']];
    const ac = this.snd.ctx(); n = 0;
    for (const [key, url, what] of sounds) {
      const b = await get(url, what);
      if (b) { try { this.snd.buf[key] = await ac.decodeAudioData(b); log(`    decoded: ${this.snd.buf[key].duration.toFixed(2)} s, ${this.snd.buf[key].numberOfChannels} ch`, 'g'); } catch (e) { missing.push(`${what}: could not decode (${e.message})`); } }
      R?.progress(++n / sounds.length);
    }
    if (missing.length) throw this.missingError(missing);
    R?.done('sound', `${sounds.length} sounds`);
    // 3. wave
    if (this.o.wave !== false) {
      R?.start('wave', 'system_plugin_bg.rco: mdl_bg (B-spline surface, 1500-frame loop) and its reflection map');
      const gmo = await get(X('mdl_bg.gmo'), 'wave model mdl_bg.gmo');
      const gmo0 = await get(X('mdl_00.gmo'), 'power-on model mdl_00.gmo (psp_cold_boot_06)');
      const wtex = await img(X('wave_tex.png'), 'wave reflection map');
      if (missing.length) throw this.missingError(missing);
      try {
        const model = parseWave(gmo);
        log(`  surface: ${model.nu} x ${model.nv} control points, knots ${model.knotsU.length} + ${model.knotsV.length}, curves: ${model.matrix.n} rotation keys, ${model.weights.n} morph keys`, 'g');
        this.wave = new Wave(model, wtex, 960, 544);
        const m0 = parseWave(gmo0);
        log(`  power-on model: ${m0.nmorph} morph shapes, ${m0.frames} frames at ${m0.fps} fps`, 'g');
        this.cbWave = new Wave(m0, wtex, 960, 544);
        const t0 = performance.now(); for (let i = 0; i < 10; i++) this.wave.render(i * 0.5);
        this.waveMs = (performance.now() - t0) / 10;
        log(`  WebGL ready; one frame takes ${this.waveMs.toFixed(2)} ms`, 'g');
      } catch (e) { throw Object.assign(new Error('The background wave could not be set up: ' + e.message), { tips: ['Turn off "Home menu background wave" in Display settings and press Try again.', 'Make sure WebGL is enabled in this browser.'] }); }
      R?.done('wave', this.waveMs.toFixed(1) + ' ms per frame');
    } else {
      R?.skip?.('wave', 'turned off in settings');
      try { const [g0, wt] = await Promise.all([get(X('mdl_00.gmo'), 'power-on model mdl_00.gmo'), img(X('wave_tex.png'), 'wave reflection map')]); this.cbWave = new Wave(parseWave(g0), wt, 960, 544); } catch (e) { log('  power-on model unavailable: ' + e.message, 'w'); }
    }
    this.cbScript = this.compileColdboot();
    // 4. the game's own icon and picture
    R?.start('disc', game ? 'PSP_GAME/PARAM.SFO, ICON0.PNG, PIC1.PNG' : 'no game chosen yet');
    if (describe) game = await describe();
    if (game?.kind === 'game') log(`  title "${game.title}" · icon ${game.icon0 ? game.icon0.naturalWidth + '×' + game.icon0.naturalHeight : 'not on this disc image (CHD: shown as UMD)'} · picture ${game.pic1 ? game.pic1.naturalWidth + '×' + game.pic1.naturalHeight : 'none'}`, 'g');
    else if (game?.kind === 'archive') log(`  "${game.title}" is a .${game.arc} archive: listed with the ${game.arc} icon`, 'w');
    R?.done('disc', game?.kind === 'game' ? game.title : game ? game.arc + ' archive' : 'none');
    this.T = this.font ? new PGFText(this.font, 0.75) : null;
    this.Ts = this.font ? new PGFText(this.font, 0.62) : null;
    this.buildMenu(game?.kind === 'game' ? game : null);
    if (game?.kind === 'archive') { this.archives = [this.archiveItem(game)]; this.setGame(null); }
    // 5. verify: every label has its glyphs, every item its icon, and a test frame really draws
    R?.start('verify', 'labels, icons, a test frame of the menu and of the power-on screen');
    const problems = [];
    for (const c of this.cats) {
      if (!c.icon) problems.push(`category "${c.label}" has no icon`);
      for (const it of c.items) {
        if (!it.icon) problems.push(`"${it.label}" has no icon`);
        for (const ch of it.label + (it.sub || '')) if (this.font && !this.font.glyph(ch.codePointAt(0))) problems.push(`the PSP font has no "${ch}" (in "${it.label}")`);
      }
    }
    this.phase = 'menu'; this.focusT = performance.now(); this.drawOnce(5000);
    const px = this.g.getImageData(0, 0, this.canvas.width, this.canvas.height).data;
    let lit = 0; for (let i = 0; i < px.length; i += 4 * 97) if (px[i] + px[i + 1] + px[i + 2] > 30) lit++;
    if (lit < px.length / (4 * 97) * 0.5) problems.push('the test frame came out blank');
    this.phase = 'coldboot'; this.t0 = performance.now(); this.drawOnce(1600);
    if (problems.length) throw Object.assign(new Error('The PSP menu would not draw correctly: ' + problems.slice(0, 4).join('; ')), { tips: ['Use the complete web zip (the assets/xmb folder must be next to index.html).', 'Press Copy log and send it to the developer.'] });
    R?.done('verify', 'all icons, labels and the test frames are fine');
    this.g.clearRect(0, 0, 480, 272);
  }
  missingError(list) {
    return Object.assign(new Error(`${list.length} PSP menu file${list.length > 1 ? 's are' : ' is'} missing or broken (${list.slice(0, 3).join('; ')}${list.length > 3 ? '…' : ''})`),
      { tips: ['Use the complete web zip: the assets/xmb, assets/font and assets/sfx folders must be next to index.html.', 'If you serve the files yourself, check the server can send .flac, .pgf and .gmo files.'] });
  }
  drawOnce(t) { const keep = this.t0; if (t != null) this.t0 = performance.now() - t; this.frame(true); this.t0 = keep; }

  buildMenu(game) {
    const I = this.icons;
    const notice = (text) => () => this.notice(text);
    // firmware icons: normal, and the glowing version shown when focused
    const set = (tab, label, icon, glow) => ({ label, icon: I[icon], iconF: I[glow], act: () => this.o.openSettings(tab) });
    const ms = (text) => ({ label: 'Memory Stick™', icon: I.BI, iconF: I.BQ, act: notice(text) });
    this.cats = [
      { label: 'Settings', icon: I.AJ, items: [set('controls', 'Controls', 'BK', 'BS'), set('display', 'Display Settings', 'CF', 'DH'), set('textures', 'Texture Settings', 'BV', 'CX'),
        set('shaders', 'Screen Shaders', 'BW', 'CY'), set('perf', 'Performance Settings', 'BX', 'CZ'), set('system', 'Sound & Saved Data', 'CB', 'DD'), set('debug', 'Debug Settings', 'BY', 'DA')], focus: 0 },
      { label: 'Photo', icon: I.AL, items: [ms('There are no images.')], focus: 0 },
      { label: 'Music', icon: I.AM, items: [ms('There is no music.')], focus: 0 },
      { label: 'Video', icon: I.AN, items: [ms('There are no videos.')], focus: 0 },
      { label: 'Game', icon: I.AO, items: [], focus: 0 },
      { label: 'Network', icon: I.AP, items: [{ ...set('', 'Online Instruction Manuals', 'CF', 'DH'), act: notice('Network features are not available.') }], focus: 0 },
      { label: 'PlayStation®Network', icon: I.AQ, items: [{ ...set('', 'Sign Up', 'CF', 'DH'), act: notice('Network features are not available.') }], focus: 0 },
    ];
    for (const c of this.cats) for (const it of c.items) it.y = 0;
    this.setGame(game);
  }
  // the Game column: the disc (or archive), Saved Data Utility, Memory Stick (choose a game file)
  setGame(game, extra) {
    const I = this.icons, col = this.cats[4];
    const items = [];
    if (game && game.kind === 'game') items.push({ label: game.title, sub: game.sub, icon: game.icon0 || I.BH, iconF: game.icon0 || I.BP, wide: !!game.icon0, pic1: game.pic1, game: true, act: () => this.launch() });
    if (game && game.kind === 'game' && this.trophyIcon) items.push({ label: 'Trophy Collection', sub: this.o.trophySub?.() || '', icon: this.trophyIcon, iconF: this.trophyIcon, wide: true, act: () => this.o.openTrophies?.() });
    for (const a of extra || this.archives || []) items.push(a);
    items.push({ label: 'Saved Data Utility', icon: I.BJ, iconF: I.BR, act: () => this.o.openSettings('system') });
    items.push({ label: 'Memory Stick™', sub: 'Choose a game file', icon: I.BI, iconF: I.BQ, act: () => this.choose() });
    for (const it of items) it.y = 0;
    col.items = items; col.focus = 0;
    this.game = game;
  }
  archiveItem(d) {
    const icon = { zip: this.icons.zip, '7z': this.icons['7z'], rar: this.icons.rargray }[d.arc];
    return { label: d.title, sub: d.sub, icon, archive: true,
      act: () => this.notice(`"${d.title}" is a .${d.arc} archive. It can't be started directly: extract the game's ISO (or CHD) from it, then choose that file from Memory Stick™.`) };
  }

  // ---------------------------------------------------------------------------
  start({ coldboot = true } = {}) {
    const m = this.o.mount || document.body;
    m.classList.add('xmb-on'); m.appendChild(this.wrap);
    this.phase = coldboot ? 'coldboot' : 'menu';
    this.t0 = performance.now();
    if (coldboot) {   // anim_sound: the chime starts 51 ms in
      const ac = this.snd.ctx(), b = this.snd.buf.chime;
      if (b && ac.state === 'running') {
        const s = ac.createBufferSource(), gn = ac.createGain(); gn.gain.value = this.snd.volume ?? 1;
        s.buffer = b; s.connect(gn).connect(ac.destination); s.start(ac.currentTime + 0.051);
        this.chime = s; this.chimeAt = ac.currentTime;
      } else this.snd.play('chime');
    }
    else this.o.onMenu?.();
    this.bindInput();
    const tick = () => { if (this.closed) return; this.frame(); this.raf = requestAnimationFrame(tick); };
    tick();
  }
  setReady(on, note) { this.ready = on; this.readyNote = note || ''; }
  setNote(note) { this.readyNote = note || ''; }
  close() {
    if (this.closed) return;
    this.closed = true; cancelAnimationFrame(this.raf); this.unbind?.(); this.dialog.hide();
    this.detachLog();
    this.wrap.remove(); (this.o.mount || document.body).classList.remove('xmb-on');
  }
  // The game's loader (steps, progress, detailed log) shown in a panel under the menu while the game
  // gets ready; it can be hidden (remembered) and goes back to the page when the menu closes.
  attachLog(el) {
    if (this.logPanel || !el) return;
    const panel = this.logPanel = document.createElement('div');
    Object.assign(panel.style, { width: 'min(100%, max(560px, var(--xmb-w, 100%)))', boxSizing: 'border-box', background: '#111418', color: '#ddd',
      userSelect: 'text', borderRadius: '12px', overflow: 'hidden', border: '1px solid #2a2f36' });
    const head = document.createElement('div');
    Object.assign(head.style, { display: 'flex', alignItems: 'center', gap: '10px', padding: '6px 12px', font: '500 13px system-ui, sans-serif' });
    const status = this.logStatus = document.createElement('span'); status.style.flex = '1'; status.style.overflow = 'hidden'; status.style.whiteSpace = 'nowrap'; status.style.textOverflow = 'ellipsis';
    const btn = document.createElement('button');
    Object.assign(btn.style, { font: '500 13px system-ui, sans-serif', padding: '4px 12px', borderRadius: '14px', border: '1px solid #556', background: '#1d2229', color: '#dde', cursor: 'pointer' });
    head.append(status, btn);
    const body = document.createElement('div');
    Object.assign(body.style, { maxHeight: '22vh', overflow: 'auto' });
    this.logHome = { parent: el.parentNode, next: el.nextSibling, style: el.getAttribute('style') || '' };
    this.logEl = el;
    Object.assign(el.style, { width: '100%', margin: '0', boxShadow: 'none', borderRadius: '0' });
    body.appendChild(el); panel.append(head, body);
    const m = this.o.mount;
    if (m?.parentNode) m.parentNode.insertBefore(panel, m.nextSibling); else this.wrap.appendChild(panel);
    let shown = true; try { shown = localStorage.getItem('nba2k13-xmb-log') !== 'hidden'; } catch {}
    const apply = () => {
      body.style.display = shown ? '' : 'none'; btn.textContent = shown ? 'Hide log' : 'Show log';
      btn.setAttribute('aria-expanded', String(shown));
      try { localStorage.setItem('nba2k13-xmb-log', shown ? 'shown' : 'hidden'); } catch {}
    };
    btn.onclick = (e) => { e.stopPropagation(); shown = !shown; apply(); btn.blur(); };
    apply();
  }
  detachLog() {
    if (!this.logPanel) return;
    const h = this.logHome, el = this.logEl;
    el.setAttribute('style', h.style);
    if (h.parent) h.parent.insertBefore(el, h.next && h.next.parentNode === h.parent ? h.next : null);
    this.logPanel.remove(); this.logPanel = null;
    document.documentElement.style.removeProperty('--logh');
  }

  // ---------------------------------------------------------------------------
  // input: the game's controls (keyboard bindings, gamepad), plus Enter / Esc, taps and swipes
  bindInput() {
    const key = (e) => {
      if (this.closed || document.querySelector('dialog[open]')) return;
      const map = { Enter: B.CROSS, Escape: B.CIRCLE, Backspace: B.CIRCLE };
      if (map[e.code]) { e.preventDefault(); this.extra = (this.extra || 0) | map[e.code]; this.latched = (this.latched || 0) | map[e.code]; }
    };
    const keyUp = (e) => { const map = { Enter: B.CROSS, Escape: B.CIRCLE, Backspace: B.CIRCLE }; if (map[e.code]) this.extra &= ~map[e.code]; };
    let down = null;
    const pd = (e) => { this.snd.ctx(); down = { x: e.clientX, y: e.clientY, t: performance.now() }; };
    const pu = (e) => {
      if (!down || this.dialog.open || this.phase !== 'menu') { down = null; return; }
      const dx = e.clientX - down.x, dy = e.clientY - down.y, r = this.canvas.getBoundingClientRect(), k = 480 / r.width;
      if (Math.hypot(dx, dy) > 24) {   // swipe
        if (Math.abs(dx) > Math.abs(dy)) this.press(dx < 0 ? B.RIGHT : B.LEFT); else this.press(dy < 0 ? B.DOWN : B.UP);
      } else this.tap((e.clientX - r.left) * k, (e.clientY - r.top) * k);
      down = null;
    };
    const hover = (e) => {
      if (e.pointerType !== 'mouse' || this.phase !== 'menu' || this.dialog.open || this.busy || document.querySelector('dialog[open]')) return;
      const r = this.canvas.getBoundingClientRect(), k = 480 / r.width, x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k;
      for (const h of this.hits || []) if (h.hover && x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1) { h.hover(); return; }
    };
    addEventListener('keydown', key, true); addEventListener('keyup', keyUp, true);
    this.canvas.addEventListener('pointerdown', (e) => {   // the player's corner opens the profile settings
      const r = this.canvas.getBoundingClientRect(), x = (e.clientX - r.left) * 480 / r.width, y = (e.clientY - r.top) * 272 / r.height, b = this.userBox;
      if (b && x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3]) { e.stopImmediatePropagation(); this.o.openSettings?.('display'); }
    }, true);
    this.canvas.addEventListener('pointerdown', pd); addEventListener('pointerup', pu); this.canvas.addEventListener('pointermove', hover);
    this.unbind = () => { removeEventListener('keydown', key, true); removeEventListener('keyup', keyUp, true); removeEventListener('pointerup', pu); };
  }
  tap(x, y) {
    for (const h of this.hits || []) if (x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1) { h.fn(); return; }
  }
  pollInput(now) {
    let b = (this.o.input?.() || 0) | (this.extra || 0) | (this.latched || 0);   // a quick tap still counts once
    this.latched = 0;
    if (document.querySelector('dialog[open]')) b = 0;
    if (this.paused) { this.prev = b; this.latched = 0; return; }
    if (this.dialog.open) { this.dialog.input(b); this.prev = b; return; }
    const edge = b & ~this.prev; this.prev = b;
    const dirs = b & (B.UP | B.DOWN | B.LEFT | B.RIGHT);
    if (edge & dirs) { this.rep = { b: edge & dirs, t: now + 380 }; this.press(edge & dirs); }
    else if (dirs && dirs === this.rep.b && now >= this.rep.t) { this.rep.t = now + 110; this.press(dirs); }
    else if (!dirs) this.rep.b = 0;
    if (edge & B.CROSS) this.press(B.CROSS);
    if (edge & B.CIRCLE) this.press(B.CIRCLE);
  }
  press(b) {
    if (this.phase === 'coldboot') return;   // like the PSP: the power-on screen plays through
    if (this.phase !== 'menu' || this.busy) return;
    const col = this.cats[this.cat];
    if (b & B.LEFT && this.cat > 0) { this.cat--; this.snd.play('cursor'); this.focusT = performance.now(); }
    else if (b & B.RIGHT && this.cat < this.cats.length - 1) { this.cat++; this.snd.play('cursor'); this.focusT = performance.now(); }
    else if (b & B.UP && col.focus > 0) { col.focus--; this.snd.play('cursor'); this.focusT = performance.now(); }
    else if (b & B.DOWN && col.focus < col.items.length - 1) { col.focus++; this.snd.play('cursor'); this.focusT = performance.now(); }
    else if (b & B.CROSS) { const it = col.items[col.focus]; if (it?.act) { if (!it.game) this.snd.play('cursor'); it.act(); } }
  }
  coldbootTime(t) {   // follow the chime's own clock while it plays, so a busy moment can't skip part of the animation
    if (this.chime && this.snd.ac?.state === 'running' && this.chimeAt != null) return Math.max(0, (this.snd.ac.currentTime - this.chimeAt) * 1000);
    return t;
  }
  notice(text) { this.dialog.show({ text, cancel: true, ok: false, yesno: false, swap: 1, sound: true }, () => {}); }

  async choose() {
    const f = await this.o.chooseFile?.();
    if (!f) return;
    const d = await describeDisc(f.src, f.name);
    if (d.kind === 'archive') {
      this.archives = [...(this.archives || []).filter((a) => a.label !== d.title), this.archiveItem(d)];
      this.setGame(this.game);
      this.cats[4].focus = this.cats[4].items.findIndex((i) => i.label === d.title);
    } else {
      this.o.onDisc?.(f.src, f.name);
      this.setGame(d);
    }
    this.focusT = performance.now(); this.pic1A = 0;
  }
  async launch() {
    if (this.busy) return;
    this.busy = true;
    await this.o.onLaunch();   // waits until the game is ready to start; shows the spinner meanwhile
    this.close();
  }

  // ---------------------------------------------------------------------------
  frame(noInput) {
    const now = performance.now();
    if (this.logPanel && !noInput) {
      // the game screen shrinks so the menu and the panel both fit in the window
      const h = Math.min(this.logPanel.offsetHeight + 16, innerHeight * 0.3) + 'px', root = document.documentElement.style;
      if (root.getPropertyValue('--logh') !== h) root.setProperty('--logh', h);
      const w = this.wrap.getBoundingClientRect().width + 'px';
      if (root.getPropertyValue('--xmb-w') !== w) root.setProperty('--xmb-w', w);
      if (!(this.statusAt > now - 250)) {
        this.statusAt = now;
        const pct = document.getElementById('ld-pct')?.textContent || '', nowT = document.getElementById('ld-now')?.textContent || '';
        this.logStatus.textContent = `Loading NBA 2K13 · ${pct} · ${nowT}`;
      }
    }
    if (!noInput) this.pollInput(now);
    const g = this.g;
    g.setTransform(RES, 0, 0, RES, 0, 0);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#000'; g.fillRect(0, 0, 480, 272);
    this.hits = [];
    const t = now - this.t0;
    if (this.phase === 'coldboot') { this.drawColdboot(this.coldbootTime(t)); if (!noInput && this.coldbootTime(t) > Math.max(this.cbScript?.end || 0, 3500) + 500) { this.phase = 'menu'; this.t0 = now; this.focusT = now; this.o.onMenu?.(); } return; }
    const fadeIn = Math.min(1, t / 600);
    g.globalAlpha = fadeIn;
    this.drawBackground(now);
    this.drawMenu(now);
    this.drawStatus();
    g.globalAlpha = 1;
  }

  // The power-on screen, played from the firmware's own script (opening_plugin.rco: anim_logo plus
  // this month's anim_month_NN tint, objects back / glow / glow_A / glow_B_* / model / logo).
  compileColdboot() {
    const cb = this.cb; if (!cb) return null;
    const tm = menuTheme().month, month = 'anim_month_' + (tm && tm !== 'auto' ? tm : String(new Date().getMonth() + 1).padStart(2, '0'));
    const props = {};   // "obj.prop" -> [{start, dur, accel, from, to}]
    const init = (o, prop) => { const ob = cb.objects[o]; if (!ob) return null; return { fade: [1], color: ob.color.slice(), scale: ob.scale.slice(), pos: ob.pos.slice() }[prop]; };
    let end = 0;
    for (const name of ['anim_logo', month]) {
      let T = 0;
      for (const a of cb.anims[name] || []) {
        if (a.op === 'delay') { T += a.ms; continue; }
        const prop = { fade: 'fade', recolour: 'color', resize: 'scale', move: 'pos' }[a.op];
        if (!prop || !cb.objects[a.obj]) continue;
        const key = a.obj + '.' + prop, list = props[key] ||= [];
        const prev = list[list.length - 1];
        const from = prev ? this.cbValue(prev, T) : init(a.obj, prop);
        list.push({ start: T, dur: a.ms, accel: a.accel, from, to: a.v });
        end = Math.max(end, T + a.ms);
      }
      end = Math.max(end, T);
    }
    return { props, end };
  }
  cbValue(a, t) {
    let k = a.dur > 0 ? Math.min(1, Math.max(0, (t - a.start) / a.dur)) : 1;
    if (a.accel === 1) k = k * k; else if (a.accel === 2) k = 1 - (1 - k) * (1 - k); else if (a.accel === 3) k = k * k * (3 - 2 * k);
    return a.to.map((v, i) => a.from[i] + (v - a.from[i]) * k);
  }
  cbGet(obj, prop, t) {
    const list = this.cbScript.props[obj + '.' + prop];
    const ob = this.cb.objects[obj];
    const base = { fade: [1], color: ob.color, scale: ob.scale, pos: ob.pos }[prop];
    if (!list) return base;
    let cur = null; for (const a of list) { if (a.start <= t) cur = a; else break; }
    return cur ? this.cbValue(cur, t) : list[0].from;
  }
  tinted(img, c) {   // the image multiplied by an RGB colour (cached per colour step)
    if (c[0] > 0.995 && c[1] > 0.995 && c[2] > 0.995) return img;
    const key = img.src + '|' + c.slice(0, 3).map((v) => Math.round(v * 48)).join(',');
    this.tintCache ||= new Map();
    let cv = this.tintCache.get(key);
    if (!cv) {
      cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
      const x = cv.getContext('2d');
      x.drawImage(img, 0, 0); x.globalCompositeOperation = 'multiply';
      x.fillStyle = `rgb(${c[0] * 255},${c[1] * 255},${c[2] * 255})`; x.fillRect(0, 0, cv.width, cv.height);
      x.globalCompositeOperation = 'destination-in'; x.drawImage(img, 0, 0);
      if (this.tintCache.size > 400) this.tintCache.clear();
      this.tintCache.set(key, cv);
    }
    return cv;
  }
  drawColdboot(t) {
    const g = this.g, cb = this.cb;
    if (!cb || !this.cbScript) return;
    for (const name of cb.order) {
      const ob = cb.objects[name]; if (!ob) continue;
      const fade = this.cbGet(name, 'fade', t)[0], col = this.cbGet(name, 'color', t);
      const alpha = fade * col[3];
      if (alpha <= 0.002) continue;
      if (ob.kind === 'model') {
        if (!this.cbWave) continue;
        g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1;
        g.drawImage(this.cbWave.render(t / 1000, alpha), 0, 0, 480, 272);
        g.globalCompositeOperation = 'source-over';
        continue;
      }
      const sc = this.cbGet(name, 'scale', t), pos = this.cbGet(name, 'pos', t);
      const im = ob.image ? this.tex[ob.image] : null;
      const w = (ob.size[0] || im?.width || 0) * sc[0], h = (ob.size[1] || im?.height || 0) * sc[1];
      const x = 240 + pos[0] - w / 2, y = 136 - pos[1] - h / 2;   // PSP UI space: centre origin, y up
      g.globalAlpha = Math.min(1, alpha);
      if (im) g.drawImage(this.tinted(im, col), x, y, w, h);
      else { g.fillStyle = `rgb(${col[0] * 255},${col[1] * 255},${col[2] * 255})`; g.fillRect(x, y, w, h); }
    }
    g.globalAlpha = 1;
  }

  drawBackground(now) {
    const g = this.g, col = this.cats[this.cat], it = col.items[col.focus];
    if (this.bg) g.drawImage(this.bg, 0, 0, 480, 272); else { g.fillStyle = '#556'; g.fillRect(0, 0, 480, 272); }
    // PIC1: the focused game's background picture fades in after a moment
    const want = it && it.pic1 && now - this.focusT > 900 ? 1 : 0;
    this.pic1A = ease(this.pic1A, want, want ? 0.06 : 0.2);
    if (this.pic1A > 0.01) { this.lastPic1 = it?.pic1 || this.lastPic1; }
    // the wave: the firmware's model, drawn additively; hidden behind a game's PIC1
    const base = g.globalAlpha;
    if (this.wave && this.pic1A < 0.99) {
      g.globalCompositeOperation = 'lighter'; g.globalAlpha = base * (1 - this.pic1A);
      g.drawImage(this.wave.render((now - this.waveT0) / 1000), 0, 0, 480, 272);
    }
    g.globalCompositeOperation = 'source-over';
    if (this.pic1A > 0.01 && this.lastPic1) { g.globalAlpha = base * this.pic1A; g.drawImage(this.lastPic1, 0, 0, 480, 272); }
    g.globalAlpha = base;
  }

  text(s, x, y, { small = false, alpha = 1, align = 'left' } = {}) {
    const g = this.g, T = small ? this.Ts : this.T;
    if (!T) { g.font = (small ? 9 : 11) + 'px sans-serif'; g.fillStyle = `rgba(255,255,255,${alpha})`; g.textAlign = align; g.fillText(s, x, y); return; }
    const w = T.measure(s), x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    const base = g.globalAlpha;
    g.globalAlpha = base * alpha * 0.4; T.draw(g, s, x0 + 0.7, y + 0.7, 0x203040);
    g.globalAlpha = base * alpha; T.draw(g, s, x0, y, 0xFFFFFF);
    g.globalAlpha = base;
    return w;
  }
  icon(img, cx, cy, scale, alpha, glow) {
    if (!img) return;
    const g = this.g, w = img.width * scale, h = img.height * scale, base = g.globalAlpha;
    g.globalAlpha = base * alpha;
    if (glow) { g.shadowColor = 'rgba(255,255,255,0.75)'; g.shadowBlur = 6 * RES; }
    g.drawImage(img, cx - w / 2, cy - h / 2, w, h);
    g.shadowBlur = 0; g.globalAlpha = base;
  }

  drawMenu(now) {
    const g = this.g;
    this.catX = ease(this.catX, this.cat, 0.22);
    // categories
    this.cats.forEach((c, i) => {
      const x = CAT_X + (i - this.catX) * CAT_GAP;
      if (x < -40 || x > 520) return;
      const sel = i === this.cat;
      const k = Math.max(0, 1 - Math.abs(i - this.catX));
      this.icon(c.icon, x, CAT_Y, 0.78 + 0.22 * k, 0.55 + 0.45 * k, sel);
      if (sel) this.text(c.label, x, CAT_Y + 34, { small: true, align: 'center' });
      const pick = () => { if (this.cat !== i) { this.cat = i; this.snd.play('cursor'); this.focusT = performance.now(); } };
      this.hits.push({ x0: x - 30, x1: x + 30, y0: CAT_Y - 30, y1: CAT_Y + 30, fn: pick, hover: pick });
    });
    // items of the selected category
    const col = this.cats[this.cat];
    col.items.forEach((it, i) => {
      const d = i - col.focus;
      const target = d === 0 ? ITEM_Y : d > 0 ? ITEM_Y + 22 + d * ITEM_GAP : CAT_Y - 52 + (d + 1) * ITEM_GAP;
      it.y = it.y ? ease(it.y, target, 0.25) : target;
      if (it.y < -40 || it.y > 300) return;
      const focus = d === 0;
      const sc = it.wide ? (focus ? 1 : 0.55) : (focus ? 1 : 0.72);
      const iw = (it.icon?.width || 40) * sc;
      this.icon(focus && it.iconF ? it.iconF : it.icon, CAT_X, it.y, sc, focus ? 1 : 0.75, false);
      const tx = CAT_X + Math.max(iw, 40) / 2 + 10;
      this.text(it.label, tx, it.y + (it.sub && focus ? -1 : 4), { alpha: focus ? 1 : 0.7 });
      if (it.sub && focus) this.text(it.sub, tx, it.y + 12, { small: true, alpha: 0.85 });
      if (focus && it.game && !this.ready && !this.busy) {   // still getting ready: say so, with the loader's percentage
        const pct = document.getElementById('ld-pct')?.textContent || '';
        this.text(`Getting the game ready… ${pct}`, tx, it.y + 26, { small: true, alpha: 0.75 });
      }
      if (focus && it.game && this.busy) {   // waiting for the game: the firmware's busy spinner
        const f = Math.floor(now / 70) % 15, bz = this.icons.busy;
        if (bz) g.drawImage(bz, 0, f * 34, 34, 34, CAT_X + iw / 2 - 30, it.y - 17, 34, 34);
        if (this.readyNote) this.text(this.readyNote, tx, it.y + 26, { small: true, alpha: 0.85 });
      }
      const focusIt = () => { if (col.focus !== i) { col.focus = i; this.snd.play('cursor'); this.focusT = performance.now(); } };
      this.hits.push({ x0: CAT_X - 75, x1: 470, y0: it.y - (focus ? 26 : 18), y1: it.y + (focus ? 26 : 18), hover: focusIt, fn: () => {
        if (col.focus !== i) focusIt(); else this.press(B.CROSS);
      } });
    });
  }

  // the player's corner: picture, name and the PlayStation Plus icon (click to change them)
  async loadUser() {
    const u = getUser(), load = (src) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = src; });
    this.user = { name: u.name, av: await load(avatarUrl(u)), plus: u.plus ? await load(plusUrl()) : null };
  }
  drawUser(right) {   // ends at x = right, next to the clock
    const u = this.user; if (!u) return;
    const g = this.g, s = 16, y = 4, w = s + 8 + Math.min(110, this.measureSmall(u.name)) + (u.plus ? 16 : 0) + 6, x = right - w + 3;
    g.save(); g.fillStyle = 'rgba(0,0,0,0.25)';
    g.beginPath(); g.roundRect?.(x - 3, y - 3, w, s + 6, 4); g.fill();
    if (u.av) { g.beginPath(); g.roundRect?.(x, y, s, s, 3); g.clip(); g.drawImage(u.av, x, y, s, s); g.restore(); g.save(); }
    this.text(u.name, x + s + 6, y + 12, { small: true });
    if (u.plus) g.drawImage(u.plus, x + w - 21, y + 2, 12, 12);
    g.restore();
    this.userBox = [x - 3, y - 3, w, s + 6];
  }
  measureSmall(t) { try { return this.Ts ? this.Ts.measure(t) : t.length * 6; } catch { return t.length * 6; } }
  drawStatus() {
    const d = new Date();
    const time = `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    this.drawUser(440 - this.measureSmall(time) - 12);
    this.text(time, 440, 18, { small: true, align: 'right' });
    const bt = this.icons.battery;
    if (bt) this.g.drawImage(bt, 0, 0, 44, 16, 446, 8, 26, 9.5);
  }
}
