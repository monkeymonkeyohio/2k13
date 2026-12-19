// On-screen touch controls, laid out and styled like EmulatorJS's virtual gamepad:
// a 125px stick/d-pad area on the left, four 50px round face buttons in a 130px diamond on the
// right, Select/Start blocks at the bottom centre, and L/R blocks above each side.
import { PSP as BTN } from './input.js';

const CSS = `
.vgp { position: fixed; inset: 0; pointer-events: none; z-index: 50; touch-action: none; user-select: none; -webkit-user-select: none; }
.vgp.hide { display: none; }
.vgp-left { position: absolute; width: 125px; height: 125px; left: 10px; bottom: 50px; pointer-events: auto; touch-action: none; }
.vgp-right { position: absolute; width: 130px; height: 130px; right: 10px; bottom: 50px; pointer-events: auto; }
.vgp-bottom { position: absolute; width: 124px; height: 30px; left: 50%; margin-left: -62px; bottom: 10px; pointer-events: auto; }
.vgp-btn { position: absolute; width: 50px; height: 50px; border: 1px solid #ccc; border-radius: 50%; box-sizing: border-box; text-align: center;
  line-height: 48px; font: bold 30px/48px sans-serif; color: #fff; background: rgba(255,255,255,.15); transition: background .2s; touch-action: none; }
.vgp-btn.block { height: 31px; width: 60px; border-radius: 5px; line-height: 31px; font-size: 15px; }
.vgp-btn.down { background: #000000ad; }
.vgp-shoulder { position: absolute; bottom: 190px; pointer-events: auto; }
.vgp-shoulder .vgp-btn { position: static; width: 70px; height: 31px; border-radius: 5px; font-size: 17px; line-height: 31px; }
.vgp-stick { position: absolute; left: 12.5px; top: 12.5px; width: 100px; height: 100px; border-radius: 50%; background: red; opacity: .5; }
.vgp-knob { position: absolute; left: 37.5px; top: 37.5px; width: 50px; height: 50px; border-radius: 50%; background: red; opacity: .5; }
.vgp-dpad { position: absolute; inset: 0; opacity: .7; }
.vgp-dpad .h, .vgp-dpad .v { position: absolute; background: #787878; border-radius: 5px; overflow: hidden; }
.vgp-dpad .h { left: 0; right: 0; top: 50%; height: 36px; margin-top: -18px; }
.vgp-dpad .v { top: 0; bottom: 0; left: 50%; width: 36px; margin-left: -18px; }
.vgp-dpad .a { position: absolute; width: 0; height: 0; border: 8px solid transparent; }
.vgp-dpad .a.u { top: 6px; left: 50%; margin-left: -8px; border-bottom-color: #333; border-top-width: 0; }
.vgp-dpad .a.d { bottom: 6px; left: 50%; margin-left: -8px; border-top-color: #333; border-bottom-width: 0; }
.vgp-dpad .a.l { left: 6px; top: 50%; margin-top: -8px; border-right-color: #333; border-left-width: 0; }
.vgp-dpad .a.r { right: 6px; top: 50%; margin-top: -8px; border-left-color: #333; border-right-width: 0; }
.vgp-dpad .a.u.on { border-bottom-color: #fff; } .vgp-dpad .a.d.on { border-top-color: #fff; }
.vgp-dpad .a.l.on { border-right-color: #fff; } .vgp-dpad .a.r.on { border-left-color: #fff; }
`;

export class TouchPad {
  constructor() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.el = document.createElement('div'); this.el.className = 'vgp hide';
    this.el.innerHTML = `
      <div class="vgp-shoulder" style="left:10px"><div class="vgp-btn" data-b="L">L</div></div>
      <div class="vgp-shoulder" style="right:10px"><div class="vgp-btn" data-b="R">R</div></div>
      <div class="vgp-left"></div>
      <div class="vgp-right">
        <div class="vgp-btn" data-b="TRIANGLE" style="left:40px;top:0">△</div>
        <div class="vgp-btn" data-b="SQUARE" style="left:0;top:40px">□</div>
        <div class="vgp-btn" data-b="CIRCLE" style="left:81px;top:40px">○</div>
        <div class="vgp-btn" data-b="CROSS" style="left:40px;top:80px">✕</div>
      </div>
      <div class="vgp-bottom">
        <div class="vgp-btn block" data-b="SELECT" style="left:-5px">Select</div>
        <div class="vgp-btn block" data-b="START" style="left:60px">Start</div>
      </div>`;
    document.body.appendChild(this.el);
    this.buttons = 0; this.lx = 128; this.ly = 128; this.active = false;
    this.held = new Map();   // pointerId -> button bit (face/shoulder/start/select)
    for (const b of this.el.querySelectorAll('.vgp-btn')) {
      const bit = BTN[b.dataset.b];
      const down = (e) => { e.preventDefault(); b.setPointerCapture?.(e.pointerId); this.held.set(e.pointerId, { bit, el: b }); b.classList.add('down'); this.update(); };
      const up = (e) => { const h = this.held.get(e.pointerId); if (h) { this.held.delete(e.pointerId); h.el.classList.remove('down'); this.update(); } };
      b.addEventListener('pointerdown', down);
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
    }
    this.setLeft('stick');
  }
  // left side: 'stick' (analog, red zone like nipplejs) or 'dpad' (EmulatorJS cross)
  setLeft(kind) {
    const L = this.el.querySelector('.vgp-left');
    this.leftKind = kind; this.dirBits = 0; this.lx = this.ly = 128;
    L.innerHTML = kind === 'dpad'
      ? `<div class="vgp-dpad"><div class="h"></div><div class="v"></div><div class="a u"></div><div class="a d"></div><div class="a l"></div><div class="a r"></div></div>`
      : `<div class="vgp-stick"></div><div class="vgp-knob"></div>`;
    let pid = null;
    const move = (e) => {
      const r = L.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      let dx = e.clientX - cx, dy = e.clientY - cy;
      if (kind === 'dpad') {
        const th = 14; let bits = 0;
        if (dy < -th && Math.abs(dy) > Math.abs(dx) * 0.4) bits |= BTN.UP;
        if (dy > th && Math.abs(dy) > Math.abs(dx) * 0.4) bits |= BTN.DOWN;
        if (dx < -th && Math.abs(dx) > Math.abs(dy) * 0.4) bits |= BTN.LEFT;
        if (dx > th && Math.abs(dx) > Math.abs(dy) * 0.4) bits |= BTN.RIGHT;
        this.dirBits = bits;
        for (const [c, b] of [['u', BTN.UP], ['d', BTN.DOWN], ['l', BTN.LEFT], ['r', BTN.RIGHT]]) L.querySelector('.a.' + c).classList.toggle('on', !!(bits & b));
      } else {
        const max = 50, d = Math.hypot(dx, dy);
        if (d > max) { dx *= max / d; dy *= max / d; }
        L.querySelector('.vgp-knob').style.transform = `translate(${dx}px, ${dy}px)`;
        this.lx = Math.max(0, Math.min(255, Math.round(128 + dx / max * 127)));
        this.ly = Math.max(0, Math.min(255, Math.round(128 + dy / max * 127)));
      }
      this.update();
    };
    const end = (e) => {
      if (e.pointerId !== pid) return; pid = null;
      this.dirBits = 0; this.lx = this.ly = 128;
      if (kind === 'dpad') L.querySelectorAll('.a').forEach((a) => a.classList.remove('on'));
      else L.querySelector('.vgp-knob').style.transform = '';
      this.update();
    };
    L.onpointerdown = (e) => { e.preventDefault(); if (pid !== null) return; pid = e.pointerId; L.setPointerCapture?.(e.pointerId); move(e); };
    L.onpointermove = (e) => { if (e.pointerId === pid) move(e); };
    L.onpointerup = end; L.onpointercancel = end; L.onlostpointercapture = end;
  }
  update() {
    let b = this.dirBits || 0;
    for (const h of this.held.values()) b |= h.bit;
    this.buttons = b;
    this.active = b !== 0 || this.lx !== 128 || this.ly !== 128;
  }
  show(on) { this.el.classList.toggle('hide', !on); if (!on) { this.held.clear(); this.dirBits = 0; this.lx = this.ly = 128; this.update(); } }
  setOpacity(o) { this.el.style.opacity = o; }
}
