// Keyboard + gamepad input for the PSP, with presets and rebinding (saved in localStorage).

export const PSP = {
  SELECT: 0x1, START: 0x8, UP: 0x10, RIGHT: 0x20, DOWN: 0x40, LEFT: 0x80,
  L: 0x100, R: 0x200, TRIANGLE: 0x1000, CIRCLE: 0x2000, CROSS: 0x4000, SQUARE: 0x8000,
};

// Actions in the order shown in settings. `psp` is the PSP button; `stick` an analog direction.
export const ACTIONS = [
  { id: 'up', label: 'Move up', stick: [0, -1], short: 'Up', uses: 'Move your player (analog stick). Menus: navigate.' },
  { id: 'down', label: 'Move down', stick: [0, 1], short: 'Down', uses: 'Move your player (analog stick). Menus: navigate.' },
  { id: 'left', label: 'Move left', stick: [-1, 0], short: 'Left', uses: 'Move your player (analog stick). Menus: navigate, change option set 2.' },
  { id: 'right', label: 'Move right', stick: [1, 0], short: 'Right', uses: 'Move your player (analog stick). Menus: navigate, change option set 2.' },
  { id: 'cross', label: 'Pass / Switch player', psp: PSP.CROSS, short: '✕ Pass',
    uses: 'Offense: pass (+ stick to aim). Defense: switch player. Off the ball: swap player. Menus: confirm, skip cut scenes.' },
  { id: 'square', label: 'Shoot / Steal', psp: PSP.SQUARE, short: '□ Shoot',
    uses: 'Offense: shoot (standing), layup (moving), pump fake (tap), other shots (+ stick). Defense: steal; hold + stick for analog stick defense. Menus: additional options.' },
  { id: 'circle', label: 'Crossover / Take charge', psp: PSP.CIRCLE, short: '○',
    uses: 'Offense: crossover (double tap), double cross left/right (tap + direction). Defense: take charge. Off the ball: set a pick. Menus: additional options.' },
  { id: 'triangle', label: 'Spin / Block / Call for pass', psp: PSP.TRIANGLE, short: '△',
    uses: 'Offense: spin (tap), hopstep (double tap). Defense: block. Off the ball: call for pass, rebound (ball in air). Menus: back / Esc.' },
  { id: 'r', label: 'Sprint (turbo)', psp: PSP.R, short: 'R Sprint',
    uses: 'Offense: turbo. Defense: sprint. Held with other buttons for dunks, over the head pass, behind the back, half spin and putback. Menus: change option set 1.' },
  { id: 'l', label: 'Icon pass / Post-up', psp: PSP.L, short: 'L',
    uses: 'Offense: tap for icon pass, hold to post up. Defense: tap for icon switch. Held with other buttons for over the head, bounce and behind the back passes. Menus: change option set 1.' },
  { id: 'start', label: 'Pause / Advance', psp: PSP.START, short: 'Start', uses: 'Pause during play (only while holding the ball). Menus: advance.' },
  { id: 'select', label: 'Timeout / Intentional foul', psp: PSP.SELECT, short: 'Select', uses: 'Offense: timeout. Defense: intentional foul. Menus: bring up the 2K nav menu.' },
  { id: 'dup', label: 'D-pad up', psp: PSP.UP, short: 'D ↑', uses: 'Offense: call for pick. Menus: navigate.' },
  { id: 'ddown', label: 'D-pad down', psp: PSP.DOWN, short: 'D ↓', uses: 'Offense: dual player control. Defense: double team. Menus: navigate.' },
  { id: 'dleft', label: 'D-pad left', psp: PSP.LEFT, short: 'D ←', uses: 'Lineup (offense and defense). Menus: navigate.' },
  { id: 'dright', label: 'D-pad right', psp: PSP.RIGHT, short: 'D →', uses: 'Offense: offensive plays. Defense: defensive sets. Menus: navigate.' },
  // One key for a whole button combination (from the manual); not bound until you choose a key.
  { id: 'ohpass', label: 'Over the head pass', psp: PSP.L | PSP.R | PSP.CROSS, short: 'OH', combo: true, uses: 'L + R + ✕' },
  { id: 'bounce', label: 'Bounce pass', psp: PSP.L | PSP.CROSS, short: 'Bnc', combo: true, uses: 'Hold L + ✕' },
  { id: 'behind', label: 'Behind the back pass', psp: PSP.L | PSP.R | PSP.CIRCLE, short: 'BTB', combo: true, uses: 'L + R + ○' },
  { id: 'halfspin', label: 'Half spin', psp: PSP.L | PSP.R | PSP.TRIANGLE, short: 'Half', combo: true, uses: 'L + R + △' },
  { id: 'putback', label: 'Putback', psp: PSP.R | PSP.TRIANGLE, short: 'Put', combo: true, uses: 'R + △, off the ball near the rim' },
  { id: 'dunk', label: 'Dunk', psp: PSP.R | PSP.SQUARE, short: 'Dunk', combo: true, uses: 'R + □, stick toward the rim; left, right or away for flashy, power and reverse dunks' },
];
export const GROUP = { up: 'move', down: 'move', left: 'move', right: 'move', cross: 'ball', square: 'ball', circle: 'moves', triangle: 'moves',
  r: 'turbo', l: 'direct', start: 'menu', select: 'menu', dup: 'menu', ddown: 'menu', dleft: 'menu', dright: 'menu',
  ohpass: 'combo', bounce: 'combo', behind: 'combo', halfspin: 'combo', putback: 'combo', dunk: 'combo' };

export const PSP_NAMES = { [PSP.CROSS]: '✕', [PSP.SQUARE]: '□', [PSP.CIRCLE]: '○', [PSP.TRIANGLE]: '△', [PSP.R]: 'R', [PSP.L]: 'L',
  [PSP.START]: 'Start', [PSP.SELECT]: 'Select', [PSP.UP]: 'D-pad ↑', [PSP.DOWN]: 'D-pad ↓', [PSP.LEFT]: 'D-pad ←', [PSP.RIGHT]: 'D-pad →' };

export const PAD_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L-stick', 'R-stick', 'D-up', 'D-down', 'D-left', 'D-right', 'Home'];
// Standard gamepad: face buttons in PlayStation positions (A=✕, B=○, X=□, Y=△).
const PAD_DEFAULT = { cross: [0], circle: [1], square: [2], triangle: [3], l: [4, 6], r: [5, 7], select: [8], start: [9],
  dup: [12], ddown: [13], dleft: [14], dright: [15] };

export const PRESETS = {
  comfort: {
    name: 'Comfort (WASD + J K L I)',
    // Left hand moves and sprints, right hand plays; arrows are the D-pad (menus, plays).
    keys: { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'],
      cross: ['KeyJ', 'Space'], square: ['KeyK'], circle: ['KeyL'], triangle: ['KeyI'], r: ['ShiftLeft'], l: ['KeyQ'],
      start: ['Enter'], select: ['Tab'], dup: ['ArrowUp'], ddown: ['ArrowDown'], dleft: ['ArrowLeft'], dright: ['ArrowRight'] },
    pad: PAD_DEFAULT,
  },
  arrows: {
    name: 'Arrows + Z X C V',
    keys: { up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
      cross: ['KeyZ'], square: ['KeyX'], circle: ['KeyC'], triangle: ['KeyV'], r: ['ShiftLeft', 'ShiftRight'], l: ['KeyA'],
      start: ['Enter'], select: ['Backspace'], dup: ['KeyI'], ddown: ['KeyK'], dleft: ['KeyJ'], dright: ['KeyL'] },
    pad: PAD_DEFAULT,
  },
  psp: {
    name: 'Handheld layout (arrows = D-pad)',
    // Like holding a PSP: WASD is the analog nub, arrows the D-pad, face buttons on the numpad side.
    keys: { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'],
      cross: ['KeyK'], square: ['KeyJ'], circle: ['KeyL'], triangle: ['KeyI'], r: ['KeyO'], l: ['KeyU'],
      start: ['Enter'], select: ['ShiftRight'], dup: ['ArrowUp'], ddown: ['ArrowDown'], dleft: ['ArrowLeft'], dright: ['ArrowRight'] },
    pad: PAD_DEFAULT,
  },
};

const STORE = 'nba2k13-controls-v1';

export function keyName(code) {
  if (!code) return '';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Arrow')) return { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }[code];
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return { ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl', AltLeft: 'L-Alt', AltRight: 'R-Alt',
    Escape: 'Esc', Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace' }[code] || code;
}

export class Controls {
  constructor() { this.load(); }
  load() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch {}
    this.preset = saved && PRESETS[saved.preset] ? saved.preset : (saved ? 'custom' : 'comfort');
    const base = PRESETS[saved?.basedOn || saved?.preset] || PRESETS.comfort;
    this.basedOn = saved?.basedOn || (PRESETS[this.preset] ? this.preset : 'comfort');
    this.keys = structuredClone(saved?.keys || base.keys);
    this.pad = structuredClone(saved?.pad || base.pad);
    this.sprintToggle = !!saved?.sprintToggle;
    this.rebuild();
  }
  save() {
    try { localStorage.setItem(STORE, JSON.stringify({ preset: this.preset, basedOn: this.basedOn, keys: this.keys, pad: this.pad, sprintToggle: this.sprintToggle })); } catch {}
    this.rebuild();
  }
  usePreset(id) {
    const p = PRESETS[id]; if (!p) return;
    this.preset = id; this.basedOn = id;
    this.keys = structuredClone(p.keys); this.pad = structuredClone(p.pad);
    this.save();
  }
  bindKey(action, code) {
    for (const a of Object.keys(this.keys)) this.keys[a] = (this.keys[a] || []).filter((c) => c !== code);
    this.keys[action] = [code]; this.preset = 'custom'; this.save();
  }
  bindPad(action, button) {
    for (const a of Object.keys(this.pad)) this.pad[a] = (this.pad[a] || []).filter((b) => b !== button);
    this.pad[action] = [button]; this.preset = 'custom'; this.save();
  }
  clear(kind, action) {
    if (kind === 'key') this.keys[action] = []; else this.pad[action] = [];
    this.preset = 'custom'; this.save();
  }
  rebuild() {
    this.keyToAction = new Map();
    for (const [a, codes] of Object.entries(this.keys)) for (const c of codes || []) this.keyToAction.set(c, a);
  }
}

const BY_ID = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));

export class Input {
  constructor() {
    this.controls = new Controls();
    this.down = new Set();
    this.sprintLatched = false;
    this.capture = null;
    addEventListener('keydown', (e) => {
      if (this.capture) { e.preventDefault(); const f = this.capture; this.capture = null; f(e.code); return; }
      if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      if (document.querySelector('dialog[open]')) return;
      const a = this.controls.keyToAction.get(e.code);
      if (!a) return;
      e.preventDefault();
      if (a === 'r' && this.controls.sprintToggle && !e.repeat) this.sprintLatched = !this.sprintLatched;
      this.down.add(a);
    });
    addEventListener('keyup', (e) => { const a = this.controls.keyToAction.get(e.code); if (a) this.down.delete(a); });
    addEventListener('blur', () => this.down.clear());
  }
  pads() { return [...(navigator.getGamepads ? navigator.getGamepads() : [])].filter((p) => p && p.connected); }
  // Returns { buttons, lx, ly } with the stick as 0..255 (128 = centre), as the PSP reports it.
  read() {
    let buttons = 0, x = 0, y = 0;
    for (const a of this.down) {
      const act = BY_ID[a]; if (!act) continue;
      if (act.psp && !(a === 'r' && this.controls.sprintToggle)) buttons |= act.psp;
      if (act.stick) { x += act.stick[0]; y += act.stick[1]; }
    }
    if (this.controls.sprintToggle && this.sprintLatched) buttons |= PSP.R;
    const len = Math.hypot(x, y); if (len > 1) { x /= len; y /= len; }
    const gp = this.pads()[0];
    if (gp) {
      const pressed = (i) => gp.buttons[i] && (gp.buttons[i].pressed || gp.buttons[i].value > 0.5);
      for (const [a, list] of Object.entries(this.controls.pad)) {
        const act = BY_ID[a]; if (!act || !act.psp) continue;
        for (const i of list || []) if (pressed(i)) buttons |= act.psp;
      }
      const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      if (Math.hypot(ax, ay) > 0.15) { x = ax; y = ay; }
    }
    const to8 = (v) => Math.max(0, Math.min(255, Math.round(128 + v * 127)));
    return { buttons, lx: to8(x), ly: to8(y) };
  }
}
