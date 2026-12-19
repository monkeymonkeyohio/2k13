// System screens the PSP firmware would draw (on-screen keyboard, save/load lists), saves kept in
// this browser, and save backup (export / import as .zip).
//
// The game side posts requests in a shared block (see runtime/savedata.cpp, struct UiReq):
//   +0 state (0 idle, 1 request, 2 answered)  +4 kind (1 keyboard, 2 saves, 3 message dialog)  +8 result  +12 serial  +16 text[16384]
import { MsgDialog } from './msgdialog.js';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SAVE_ROOT = '/ms0/PSP/SAVEDATA';

// ---------------------------------------------------------------------------
// Memory Stick in browser storage (IndexedDB through Emscripten's IDBFS)
// ---------------------------------------------------------------------------
export async function mountMemoryStick(Module, log) {
  const FS = Module.FS;
  try { FS.mkdir('/ms0'); } catch {}
  FS.mount(Module.IDBFS, {}, '/ms0');
  await new Promise((res) => FS.syncfs(true, (err) => { if (err) log?.('Could not read saved data: ' + err, 'w'); res(); }));
  for (const d of ['/ms0/PSP', SAVE_ROOT]) { try { FS.mkdir(d); } catch {} }
  const saves = listSaves(Module);
  log?.(saves.length ? `Memory Stick: ${saves.length} save${saves.length > 1 ? 's' : ''} found (${saves.map((s) => s.dir).join(', ')})` : 'Memory Stick: no saves yet', 'g');
  // store changes: the game bumps a counter on every write; flush shortly after it settles
  let seen = Module._psp_ms_dirty(), pending = null, busy = false;
  const flush = () => new Promise((res) => { busy = true; FS.syncfs(false, (err) => { busy = false; if (err) console.warn('save sync failed', err); res(); }); });
  setInterval(() => {
    const d = Module._psp_ms_dirty();
    if (d !== seen) { seen = d; clearTimeout(pending); pending = setTimeout(() => { if (!busy) flush(); }, 800); }
  }, 500);
  addEventListener('pagehide', () => FS.syncfs(false, () => {}));
  return { flush };
}

function readSfo(bytes) {
  const out = {};
  if (!bytes || bytes.length < 20 || bytes[1] !== 0x50) return out;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kofs = dv.getUint32(8, true), dofs = dv.getUint32(12, true), n = dv.getUint32(16, true);
  const td = new TextDecoder();
  for (let i = 0; i < n; i++) {
    const e = 20 + i * 16, ko = dv.getUint16(e, true), fmt = dv.getUint16(e + 2, true), len = dv.getUint32(e + 4, true), off = dv.getUint32(e + 12, true);
    let k = ''; for (let j = kofs + ko; bytes[j]; j++) k += String.fromCharCode(bytes[j]);
    out[k] = fmt === 0x0404 ? dv.getUint32(dofs + off, true) : td.decode(bytes.subarray(dofs + off, dofs + off + len)).replace(/\0[\s\S]*$/, '');
  }
  return out;
}
function tryRead(FS, p) { try { return FS.readFile(p); } catch { return null; } }
export function listSaves(Module) {
  const FS = Module.FS, out = [];
  let names = [];
  try { names = FS.readdir(SAVE_ROOT).filter((n) => n !== '.' && n !== '..'); } catch {}
  for (const dir of names) {
    const base = `${SAVE_ROOT}/${dir}`;
    let size = 0, mtime = 0;
    try { for (const f of FS.readdir(base)) { if (f === '.' || f === '..') continue; const st = FS.stat(`${base}/${f}`); size += st.size; mtime = Math.max(mtime, +st.mtime); } } catch { continue; }
    const sfo = readSfo(tryRead(FS, `${base}/PARAM.SFO`));
    out.push({ dir, size, mtime, title: sfo.SAVEDATA_TITLE || '', detail: sfo.SAVEDATA_DETAIL || '', game: sfo.TITLE || '', icon: tryRead(FS, `${base}/ICON0.PNG`) });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}
const iconURL = (bytes) => bytes && bytes.length ? URL.createObjectURL(new Blob([bytes], { type: 'image/png' })) : '';

// ---------------------------------------------------------------------------
// Backups: .zip of PSP/SAVEDATA (stored, no compression; import also reads deflate)
// ---------------------------------------------------------------------------
const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
export function exportSaves(Module) {
  const FS = Module.FS, files = [];
  for (const s of listSaves(Module)) for (const f of FS.readdir(`${SAVE_ROOT}/${s.dir}`)) {
    if (f === '.' || f === '..') continue;
    files.push({ name: `PSP/SAVEDATA/${s.dir}/${f}`, data: FS.readFile(`${SAVE_ROOT}/${s.dir}/${f}`) });
  }
  if (!files.length) return null;
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  for (const f of files) {
    const nm = enc.encode(f.name), crc = crc32(f.data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint32(14, crc, true); h.setUint32(18, f.data.length, true); h.setUint32(22, f.data.length, true); h.setUint16(26, nm.length, true);
    parts.push(new Uint8Array(h.buffer), nm, f.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint32(16, crc, true); c.setUint32(20, f.data.length, true); c.setUint32(24, f.data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nm);
    off += 30 + nm.length + f.data.length;
  }
  const csize = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}
export async function importSaves(Module, file) {
  const FS = Module.FS, b = new Uint8Array(await file.arrayBuffer()), dv = new DataView(b.buffer);
  let eocd = -1; for (let i = b.length - 22; i >= Math.max(0, b.length - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a .zip file');
  const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true), count = 0;
  const td = new TextDecoder();
  for (let i = 0; i < n; i++) {
    const method = dv.getUint16(p + 10, true), csz = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
    let name = td.decode(b.subarray(p + 46, p + 46 + nl)).replace(/\\/g, '/');
    p += 46 + nl + el + cl;
    const m = name.match(/(?:^|\/)(?:PSP\/)?SAVEDATA\/([^/]+)\/([^/]+)$/i) || name.match(/^([A-Z]{4}\d{5}[^/]*)\/([^/]+)$/i);
    if (!m || name.endsWith('/')) continue;
    const dataStart = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
    let data = b.subarray(dataStart, dataStart + csz);
    if (method === 8) data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else if (method !== 0) continue;
    try { FS.mkdir(`${SAVE_ROOT}/${m[1]}`); } catch {}
    FS.writeFile(`${SAVE_ROOT}/${m[1]}/${m[2]}`, data); count++;
  }
  await new Promise((res) => FS.syncfs(false, () => res()));
  return count;
}

// ---------------------------------------------------------------------------
// Screens (shown only when the game asks the PSP system for them)
// ---------------------------------------------------------------------------
export class SystemUI {
  constructor(Module, onOpenChange) {
    this.M = Module; this.base = Module._psp_ui_req(); this.open = false; this.onOpenChange = onOpenChange;
    this.padPrev = 0; this.serial = -1;
  }
  i32() { return this.M.HEAP32; }
  // called every frame by the page
  poll() {
    const b = this.base >> 2, h = this.i32();
    if (!this.open && Atomics.load(h, b) === 1 && h[b + 3] !== this.serial) {
      this.serial = h[b + 3];
      const kind = h[b + 1];
      let req = {};
      try { const bytes = this.M.HEAPU8.slice(this.base + 16, this.base + 16 + 16384); req = JSON.parse(new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)))); } catch (e) { console.warn('bad ui request', e); }
      if (kind === 1) this.showKeyboard(req); else if (kind === 2) this.showSaves(req);
      else if (kind === 3) { this.msg ||= new MsgDialog($('stage'), $('screen')); this.msg.show(req, (res) => this.answer(res, '')); }
      else this.answer(-1, '');
    }
    // the game shut its message dialog down before it was answered
    if (this.msg?.open && !this.msg.closing && Atomics.load(h, b) !== 1) this.msg.hide();
    if (this.open) this.pollPad();
  }
  answer(result, text) {
    const b = this.base >> 2, enc = new TextEncoder().encode(text || ''), n = Math.min(enc.length, 16383);
    this.M.HEAPU8.set(enc.subarray(0, n), this.base + 16); this.M.HEAPU8[this.base + 16 + n] = 0;
    this.i32()[b + 2] = result;
    Atomics.store(this.i32(), b, 2);
  }
  setOpen(dlg, on) {
    this.open = on; this.dlg = on ? dlg : null;
    if (on) { dlg.showModal(); } else if (dlg.open) dlg.close();
    this.onOpenChange?.(on);
  }
  // controller: d-pad / stick moves focus, ✕ confirms, ○ cancels
  pollPad() {
    const gp = [...(navigator.getGamepads ? navigator.getGamepads() : [])].find((p) => p && p.connected);
    if (!gp) return;
    const bt = (i) => gp.buttons[i] && gp.buttons[i].pressed;
    const ay = gp.axes[1] || 0;
    const now = (bt(0) ? 1 : 0) | (bt(1) ? 2 : 0) | (bt(12) || ay < -0.6 ? 4 : 0) | (bt(13) || ay > 0.6 ? 8 : 0);
    const edge = now & ~this.padPrev; this.padPrev = now;
    if (!edge || !this.dlg) return;
    const scope = this.dlg.querySelector('.save-confirm:not(.hide)') || this.dlg;
    if (edge & 2) { scope.querySelector('[data-cancel]')?.click(); return; }
    if (edge & 1) { const a = document.activeElement; if (a && a.tagName === 'INPUT') scope.querySelector('[data-ok]')?.click(); else (a && scope.contains(a) ? a : scope.querySelector('[data-ok]'))?.click(); return; }
    const items = [...scope.querySelectorAll('button:not([disabled]), input')];
    const i = items.indexOf(document.activeElement);
    const j = edge & 4 ? Math.max(0, i - 1) : Math.min(items.length - 1, i + 1);
    items[j]?.focus();
  }

  showKeyboard(req) {
    const dlg = $('sys-osk'), input = $('osk-text');
    $('osk-desc').textContent = req.desc || 'Enter text';
    input.value = req.text || ''; input.maxLength = Math.max(1, req.limit || 64);
    $('osk-count').textContent = '';
    const upd = () => { $('osk-count').textContent = `${input.value.length} / ${input.maxLength}`; };
    input.oninput = upd; upd();
    const done = (ok) => { input.onkeydown = null; this.setOpen(dlg, false); this.answer(ok ? 1 : -1, ok ? input.value : ''); };
    $('osk-ok').onclick = () => done(true);
    $('osk-cancel').onclick = () => done(false);
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(true); } else if (e.key === 'Escape') { e.preventDefault(); done(false); } e.stopPropagation(); };
    dlg.oncancel = (e) => { e.preventDefault(); done(false); };
    this.setOpen(dlg, true);
    input.focus(); input.select();
  }

  showSaves(req) {
    const dlg = $('sys-save'), list = $('save-list');
    const verb = req.op === 'save' ? 'Save' : req.op === 'load' ? 'Load' : 'Delete';
    $('save-title').textContent = `${verb} — ${req.title || req.game}`;
    const existing = new Map(listSaves(this.M).map((s) => [s.dir, s]));
    const urls = [];
    const newIcon = req.op === 'save' && req.icon0 && req.icon0[1] ? iconURL(this.M.HEAPU8.slice(req.icon0[0], req.icon0[0] + req.icon0[1])) : '';
    if (newIcon) urls.push(newIcon);
    list.innerHTML = '';
    (req.slots || []).forEach((slot, i) => {
      const s = existing.get(slot.dir.split('/').pop());
      const btn = document.createElement('button');
      btn.className = 'save-slot';
      let icon = s ? iconURL(s.icon) : newIcon; if (s && icon) urls.push(icon);
      const when = s ? new Date(s.mtime).toLocaleString() : '';
      btn.innerHTML = `<span class="save-icon">${icon ? `<img src="${icon}" alt="">` : ''}</span>
        <span class="save-text"><b>${esc(s ? (s.title || slot.name) : 'New save')}</b>
        <small>${esc(s ? (s.detail || '').split('\n')[0] : (req.subtitle || slot.name))}</small>
        <small>${esc(s ? `${when} · ${Math.ceil(s.size / 1024)} KB` : 'Empty slot')}</small></span>`;
      btn.onclick = async () => {
        if (s && req.op === 'save' && !(await this.confirm(dlg, `Overwrite "${s.title || slot.name}"?`))) return;
        if (req.op === 'delete' && !(await this.confirm(dlg, `Delete "${s ? s.title || slot.name : slot.name}"? This cannot be undone.`))) return;
        finish(i);
      };
      list.appendChild(btn);
    });
    const finish = (i) => { this.setOpen(dlg, false); urls.forEach(URL.revokeObjectURL); this.answer(i, ''); };
    $('save-cancel').onclick = () => finish(-1);
    dlg.oncancel = (e) => { e.preventDefault(); finish(-1); };
    this.setOpen(dlg, true);
    (list.children[Math.min(req.focus || 0, list.children.length - 1)] || list.firstChild)?.focus();
  }
  confirm(parent, text) {
    return new Promise((res) => {
      const box = $('save-confirm');
      $('save-confirm-text').textContent = text; box.classList.remove('hide');
      const prev = document.activeElement;
      const end = (v) => { box.classList.add('hide'); prev?.focus(); res(v); };
      $('save-yes').onclick = () => end(true); $('save-no').onclick = () => end(false);
      $('save-no').focus();
    });
  }
}
