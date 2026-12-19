// The PSP firmware's message dialog (sceUtilityMsgDialog), drawn over the game screen the way the
// PSP draws it: blue-grey veil, two white rules around the text, Yes / No (or OK) choices, and
// the ✕ / ○ hints at the bottom, in the PSP's own font (flash0/font/ltn0.pgf). Layout numbers
// follow PPSSPP's PSPMsgDialog / PSPDialog (480x272 screen coordinates).
import { PGF, PGFText } from './pgf.js';

import { assetUrl, assetsReady } from './assets.js';
const BASE = new URL('./assets/', import.meta.url);
// PSP button bits
const B_UP = 0x10, B_RIGHT = 0x20, B_DOWN = 0x40, B_LEFT = 0x80, B_CIRCLE = 0x2000, B_CROSS = 0x4000;
const RES = 3;              // canvas pixels per PSP pixel (text stays sharp when the screen is scaled up)
const TEXT_SCALE = 0.75;    // ltn0 is a 16 px font; the dialog text is smaller
const LINE = 16;            // line pitch
const WRAP = 340;
const FADE_MS = 160;

// The firmware's own dialog text (system_plugin.rco / msgdialog_plugin.rco, English) and button
// images with their shadows (system_plugin_fg.rco); built-in English if they're not installed.
let fwPromise = null;
function loadFirmware() {
  const img = (n) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = assetUrl(new URL('xmb/icons/' + n + '.png', BASE)); });
  fwPromise ||= assetsReady().then(() => Promise.all([
    fetch(new URL('xmb/dialog_text.json', BASE)).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    img('cross'), img('cross_shadow'), img('circle'), img('circle_shadow'),
  ])).then(([text, cross, crossShadow, circle, circleShadow]) => ({ text, cross, crossShadow, circle, circleShadow }));
  return fwPromise;
}
// error codes the game reports -> the firmware's message for them
const ERROR_TEXT = {
  0x80110301: 'msgshare_error_no_ms', 0x80110302: 'msgerror_sd_error_load_ms_removed', 0x80110305: 'msgerror_load_ms_no_access',
  0x80110306: 'msgshare_sd_error_load_data_corrupted', 0x80110307: 'msgshare_sd_error_load_no_data',
  0x80110381: 'msgshare_error_no_ms', 0x80110382: 'msgshare_error_save_ms_removed', 0x80110383: 'msgshare_error_save_msfull',
  0x80110384: 'msgshare_error_save_ms_locked', 0x80110385: 'msgshare_error_save_ms_no_access',
};

let fontPromise = null;
function loadFont() {
  fontPromise ||= assetsReady().then(() => fetch(new URL('font/ltn0.pgf', BASE))).then((r) => { if (!r.ok) throw new Error('font ' + r.status); return r.arrayBuffer(); })
    .then((b) => new PGF(b)).catch((e) => { console.warn('PSP font not available, using a system font', e); return null; });
  return fontPromise;
}

// Sounds: cursor, decide, back (played through the game's volume control)
export { sfx };
class Sfx {
  constructor() { this.buf = {}; this.loading = null; }
  load(ac) {
    if (this.loading || !ac) return this.loading;
    // the PSP's own system sounds when present, otherwise PPSSPP's menu sounds
    const files = { select: ['psp_cursor.flac', 'sfx_select.wav'], confirm: ['psp_confirm.flac', 'sfx_confirm.wav'], back: ['psp_cancel.flac', 'sfx_back.wav'] };
    this.loading = Promise.all(Object.entries(files).map(async ([n, list]) => {
      for (const f of list) {
        try { const r = await fetch(new URL('sfx/' + f, BASE)); if (!r.ok) continue; this.buf[n] = await ac.decodeAudioData(await r.arrayBuffer()); return; } catch {}
      }
      console.warn('no sound for', n);
    }));
    return this.loading;
  }
  play(name) {
    const ac = window.pspAudio || (this.own ||= new (window.AudioContext || window.webkitAudioContext)());
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    this.load(ac);
    const b = this.buf[name]; if (!b) return;
    const src = ac.createBufferSource(); src.buffer = b;
    src.connect(window.pspAudioGain || ac.destination); src.start();
  }
}
const sfx = new Sfx();

export class MsgDialog {
  // stage: the element holding the game canvas; screen: the game canvas (the dialog covers it exactly)
  constructor(stage, screen) {
    this.stage = stage; this.screen = screen;
    const c = this.canvas = document.createElement('canvas');
    c.id = 'msgdlg'; c.width = 480 * RES; c.height = 272 * RES;
    Object.assign(c.style, { position: 'absolute', display: 'none', zIndex: 5, touchAction: 'none', cursor: 'default' });
    stage.appendChild(c);
    this.ctx = c.getContext('2d');
    this.req = null; this.text = null;
    loadFont().then((f) => { this.text = f ? new PGFText(f, TEXT_SCALE) : null; this.small = f ? new PGFText(f, 0.62) : null; if (this.req) this.layout(); });
    loadFirmware().then((fw) => { this.fw = fw; if (this.req) this.layout(); });
    c.addEventListener('pointerdown', (e) => this.onPointer(e));
    this.onKey = (e) => {
      if (!this.req || this.closing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.cancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); this.confirm(); }
    };
  }
  get open() { return !!this.req; }

  // req: {text, error, yesno, ok, defno, cancel, sound, okLabel, cancelLabel, swap}; done(result): 1 yes/OK, 2 no, 3 back
  show(req, done) {
    this.req = req; this.done = done; this.closing = false; this.result = 0;
    this.choice = req.defno ? 0 : 1;
    this.prev = -1;   // buttons held when the dialog opened are ignored until released
    this.scroll = 0; this.t0 = performance.now(); this.alpha = 0; this.opened = performance.now();
    this.canvas.style.display = 'block';
    addEventListener('keydown', this.onKey, true);
    sfx.load(window.pspAudio || (sfx.own ||= new (window.AudioContext || window.webkitAudioContext)()));
    this.layout();
    this.loop();
  }
  // the game closed it (or it was answered): take it away
  hide() {
    if (!this.req) return;
    this.req = null; this.canvas.style.display = 'none';
    removeEventListener('keydown', this.onKey, true);
    cancelAnimationFrame(this.raf);
  }

  str(key, fallback) { return this.fw?.text?.[key] || fallback; }
  layout() {
    const r = this.req, T = this.text, ctx = this.ctx;
    if (r.error && r.code && !r.fwText) {
      const key = ERROR_TEXT[r.code >>> 0];
      r.fwText = key ? this.str(key, '') : '';
      if (!r.fwText && this.fw?.text?.msgshare_error) r.fwText = `${this.fw.text.msgshare_error} (${(r.code >>> 0).toString(16).toUpperCase().padStart(8, '0')})`;
      if (r.fwText) r.text = r.fwText;
    }
    const measure = (s) => T ? T.measure(s) : (ctx.font = '11px sans-serif', ctx.measureText(s).width);
    // word wrap
    const lines = [];
    for (const para of String(r.text || '').replace(/\r\n?/g, '\n').split('\n')) {
      let line = '';
      for (const word of para.split(/(\s+)/)) {
        if (!word) continue;
        const next = line + word;
        if (line.trim() && /\S/.test(word) && measure(next.trimEnd()) > WRAP) { lines.push(line.trimEnd()); line = word.replace(/^\s+/, ''); }
        else line = next;
      }
      lines.push(line.trimEnd());
    }
    this.lines = lines; this.measure = measure;
    this.total = lines.length * LINE;
  }

  // PSP buttons from the game's controls (keyboard bindings, gamepad, touch), once per frame
  input(buttons) {
    if (!this.req || this.closing) return;
    if (this.prev < 0) { this.prev = buttons; return; }
    const edge = buttons & ~this.prev; this.prev = buttons;
    const okBtn = this.req.swap === 0 ? B_CIRCLE : B_CROSS, backBtn = okBtn === B_CROSS ? B_CIRCLE : B_CROSS;
    if (this.req.yesno && (edge & B_LEFT) && this.choice === 0) { this.choice = 1; this.sound('select'); }
    else if (this.req.yesno && (edge & B_RIGHT) && this.choice === 1) { this.choice = 0; this.sound('select'); }
    if (this.scrollMax > 0) {
      if (buttons & B_DOWN) this.scroll = Math.min(this.scrollMax, this.scroll + 2.5);
      if (buttons & B_UP) this.scroll = Math.max(0, this.scroll - 2.5);
    }
    if (edge & okBtn) this.confirm();
    else if (edge & backBtn) this.cancel();
  }
  confirm() {
    const r = this.req;
    if (!(r.yesno || r.ok)) return;   // a plain message only closes with Back, as on the PSP
    this.finish(r.yesno && this.choice === 0 ? 2 : 1, 'confirm');
  }
  cancel() { if (this.req.cancel) this.finish(3, 'back'); }
  finish(result, snd) {
    this.sound(snd);
    this.closing = true; this.result = result; this.t0 = performance.now();
  }
  sound(n) { if (this.req && this.req.sound !== false) sfx.play(n); }

  onPointer(e) {
    if (!this.req || this.closing) return;
    e.preventDefault();
    const rc = this.canvas.getBoundingClientRect();
    const x = (e.clientX - rc.left) / rc.width * 480, y = (e.clientY - rc.top) / rc.height * 272;
    for (const h of this.hits || []) {
      if (x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1) {
        if (h.what === 'yes' || h.what === 'no') {
          const c = h.what === 'yes' ? 1 : 0;
          if (this.choice !== c) { this.choice = c; this.sound('select'); } else this.confirm();
        } else if (h.what === 'ok') this.confirm();
        else if (h.what === 'back') this.cancel();
        return;
      }
    }
  }

  // keep the dialog exactly over the game picture (fit mode, fullscreen and window size can change)
  place() {
    const s = this.screen, st = this.stage;
    const a = s.getBoundingClientRect(), b = st.getBoundingClientRect();
    const style = this.canvas.style;
    const l = a.left - b.left + 'px', t = a.top - b.top + 'px', w = a.width + 'px', h = a.height + 'px';
    if (style.left !== l) style.left = l; if (style.top !== t) style.top = t;
    if (style.width !== w) style.width = w; if (style.height !== h) style.height = h;
  }

  loop() {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      if (!this.req) return;
      const k = Math.min(1, (performance.now() - this.t0) / FADE_MS);
      this.alpha = this.closing ? 1 - k : k;
      this.place();
      this.draw();
      if (this.closing && k >= 1) { const done = this.done, res = this.result; this.hide(); done?.(res); return; }
      this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  draw() {
    const ctx = this.ctx, r = this.req, T = this.text, A = this.alpha;
    ctx.setTransform(RES, 0, 0, RES, 0, 0);
    ctx.clearRect(0, 0, 480, 272);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.globalAlpha = A;
    ctx.fillStyle = 'rgba(172,178,200,0.753)';   // the PSP's veil (PPSSPP: 0xC0C8B2AC)
    ctx.fillRect(0, 0, 480, 272);
    const hits = this.hits = [];
    const drawText = (s, x, base, align = 'left') => {
      const w = this.measure(s);
      const x0 = align === 'center' ? x - w / 2 : x;
      if (T) {
        ctx.globalAlpha = A * 0.35; T.draw(ctx, s, x0 + 0.6, base + 0.6, 0x404858);   // soft shadow
        ctx.globalAlpha = A; T.draw(ctx, s, x0, base, 0xFFFFFF);
      } else {
        ctx.font = '11px sans-serif'; ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.fillText(s, x0, base);
      }
      return w;
    };
    const cap = T ? T.font.ascent * TEXT_SCALE : 9;
    // text block, choices and rules (PPSSPP PSPMsgDialog::DisplayMessage)
    const visible = Math.min(this.total, 175), h2 = visible / 2;
    this.scrollMax = Math.max(0, this.total - visible);
    let centerY = 135, sy = centerY - h2 - 15, ey = centerY + h2 + 20, buttonY = centerY + h2 + 5;
    const box = (x) => {
      ctx.fillStyle = 'rgba(207,207,207,0.43)'; ctx.fillRect(x - 15, buttonY - 8, 30, 16);
      centerY -= 13; sy -= 13; ey = buttonY + 16 + 5;
    };
    if (r.yesno) {
      box(this.choice === 1 ? 204 : 273);
      drawText(this.str('msgsystem_yes', 'Yes'), 203, buttonY - 1 + cap / 2 - 0.5, 'center');
      drawText(this.str('msgsystem_no', 'No'), 272, buttonY - 1 + cap / 2 - 0.5, 'center');
      hits.push({ what: 'yes', x0: 184, x1: 224, y0: buttonY - 10, y1: buttonY + 10 }, { what: 'no', x0: 253, x1: 293, y0: buttonY - 10, y1: buttonY + 10 });
      buttonY += 13;
    }
    if (r.ok) {
      box(240);
      drawText(this.str('msgsystem_ok', 'OK'), 239, buttonY - 1 + cap / 2 - 0.5, 'center');
      hits.push({ what: 'ok', x0: 220, x1: 260, y0: buttonY - 10, y1: buttonY + 10 });
    }
    ctx.save();
    ctx.beginPath(); ctx.rect(0, centerY - h2 - 2, 480, visible + 4); ctx.clip();
    let y = centerY - h2 - this.scroll + cap;
    for (const line of this.lines) { drawText(line, 240, y, 'center'); y += LINE; }
    ctx.restore();
    if (this.scrollMax > 0) {
      const bob = visible / this.total * visible, off = this.scroll / this.scrollMax * (visible - bob);
      ctx.fillStyle = 'rgba(204,204,204,1)'; ctx.fillRect(435, centerY - h2 + off, 5, bob);
    }
    ctx.fillStyle = '#fff';
    ctx.fillRect(40, sy, 400, 1); ctx.fillRect(40, ey, 400, 1);
    // the firmware's button bar (system_plugin_fg.rco page_btnnavi): ✕ at x -49 and ○ at x 29, 127 below the
    // centre (UI space: centre origin, y up); icon 2 left / 2 up of its shadow, label 7 to the right; 100 ms fades
    const okIsCross = r.swap !== 0, fw = this.fw;
    const navA = A * Math.min(1, (performance.now() - this.opened) / 100);
    const hint = (button, label, what) => {
      const sx = 240 + (button === 'cross' ? -49 : 29), sy = 136 + 127;
      const sh = fw?.[button + 'Shadow'], ic = fw?.[button];
      ctx.globalAlpha = navA;
      if (sh && ic) {
        ctx.drawImage(sh, sx - sh.width / 2, sy - sh.height / 2);
        ctx.drawImage(ic, sx - 2 - ic.width / 2, sy - 2 - ic.height / 2);
      } else {   // firmware images not installed: plain symbols
        ctx.save(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4; ctx.lineCap = 'round'; ctx.beginPath();
        if (button === 'cross') { ctx.moveTo(sx - 6, sy - 6); ctx.lineTo(sx + 2, sy + 2); ctx.moveTo(sx + 2, sy - 6); ctx.lineTo(sx - 6, sy + 2); }
        else ctx.arc(sx - 2, sy - 2, 4.5, 0, Math.PI * 2);
        ctx.stroke(); ctx.restore();
      }
      const S = this.small, tx = sx + 7, ty = sy - 1;
      let w = 0;
      if (S) {
        const base = ty + S.font.ascent * 0.62 / 2 - 0.5;
        ctx.globalAlpha = navA * 0.35; S.draw(ctx, label, tx + 0.6, base + 0.6, 0x404858);
        ctx.globalAlpha = navA; S.draw(ctx, label, tx, base, 0xFFFFFF); w = S.measure(label);
      } else { ctx.font = '9px sans-serif'; ctx.fillStyle = '#fff'; ctx.fillText(label, tx, ty + 3); w = ctx.measureText(label).width; }
      hits.push({ what, x0: sx - 12, x1: tx + w + 4, y0: 250, y1: 272 });
    };
    const enter = r.okLabel || this.str('msgsystem_enter', 'Enter'), back = r.cancelLabel || this.str('msgsystem_back', 'Back');
    if (r.yesno || r.ok) hint(okIsCross ? 'cross' : 'circle', enter, 'ok');
    if (r.cancel) hint(okIsCross ? 'circle' : 'cross', back, 'back');
    ctx.globalAlpha = 1;
  }
}
