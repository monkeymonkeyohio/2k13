// PPSSPP texture replacement packs: a folder or zip holding textures.ini and replacement images.
// The pack is kept in IndexedDB (it survives reloads), its keys are registered with the emulator
// (gpu.cpp computes PPSSPP-style keys for game textures), and images are decoded the first time a
// game texture uses them.
//
// textures.ini: [options] hash = quick | xxh32 | xxh64, ignoreAddress, reduceHash;
// [hashes] AAAAAAAACCCCCCCCTTTTTTTT[_N] = path (address, palette hash, data hash; N = mip level,
// only level 0 is used; an empty value hides the texture); [hashranges] 0xADDR,w,h = w2,h2.
// Without an alias, an image named after the 24-digit key is used.

const DB = 'nba2k13-texpack', STORE = 'files';

function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(STORE, mode), st = t.objectStore(STORE);
    const out = fn(st);
    t.oncomplete = () => { d.close(); res(out && out.result !== undefined ? out.result : out); };
    t.onerror = () => { d.close(); rej(t.error); };
  });
}

// Read a zip's files: [{ path, blob }] (stored and deflated entries)
async function readZip(file) {
  const buf = new Uint8Array(await file.arrayBuffer()), dv = new DataView(buf.buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  const n = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = [], dec = new TextDecoder();
  for (let k = 0; k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), loc = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    const ds = loc + 30 + dv.getUint16(loc + 26, true) + dv.getUint16(loc + 28, true);
    let data = buf.subarray(ds, ds + csize);
    if (method === 8) data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else if (method !== 0) continue;
    out.push({ path: name, blob: new Blob([data]) });
  }
  return out;
}

// The pack's root is the folder holding textures.ini (else the files' common folder)
function normalize(entries) {
  const ini = entries.find((e) => /(^|\/)textures\.ini$/i.test(e.path));
  let root = ini ? ini.path.replace(/textures\.ini$/i, '') : '';
  if (!ini) {
    const parts = entries.map((e) => e.path.split('/'));
    const first = parts[0] ? parts[0][0] : '';
    if (parts.every((x) => x.length > 1 && x[0] === first)) root = first + '/';
  }
  return entries.filter((e) => e.path.startsWith(root)).map((e) => ({ path: e.path.slice(root.length).replace(/\\/g, '/'), blob: e.blob }));
}

export async function importPack(files) {
  let entries;
  if (files.length === 1 && /\.zip$/i.test(files[0].name)) entries = await readZip(files[0]);
  else entries = [...files].map((f) => ({ path: f.webkitRelativePath || f.name, blob: f }));
  entries = normalize(entries).filter((e) => /\.(ini|png|jpe?g|webp)$/i.test(e.path) || /\.(dds|ktx2|zim)$/i.test(e.path));
  if (!entries.length) throw new Error('no textures.ini or images found');
  await tx('readwrite', (st) => { st.clear(); for (const e of entries) st.put(e.blob, e.path.toLowerCase()); });
  return entries.length;
}
export async function removePack() { await tx('readwrite', (st) => st.clear()); }

// Parse the stored pack: { hash, ignoreAddress, reduceHash, keys: [{ addr, clut, hash, path }], ranges, counts }
export async function loadPack() {
  const paths = await tx('readonly', (st) => st.getAllKeys());
  if (!paths || !paths.length) return null;
  const has = new Set(paths);
  const iniBlob = has.has('textures.ini') ? await tx('readonly', (st) => st.get('textures.ini')) : null;
  const opts = { hash: 'quick', ignoreAddress: false, reduceHash: false };
  const aliases = new Map(), ranges = [];
  if (iniBlob) {
    let sec = '';
    for (const raw of (await iniBlob.text()).split(/\r?\n/)) {
      const line = raw.replace(/[#;].*$/, '').trim();
      if (!line) continue;
      const m = line.match(/^\[(.+)\]$/);
      if (m) { sec = m[1].toLowerCase(); continue; }
      const kv = line.match(/^([^=]+?)\s*=\s*(.*)$/);
      if (!kv) continue;
      const k = kv[1].trim(), v = kv[2].trim().replace(/^"|"$/g, '');
      if (sec === 'options') {
        if (/^hash$/i.test(k)) opts.hash = v.toLowerCase();
        else if (/^ignoreaddress$/i.test(k)) opts.ignoreAddress = /^(true|1|yes)$/i.test(v);
        else if (/^reducehash$/i.test(k)) opts.reduceHash = /^(true|1|yes)$/i.test(v);
      } else if (sec === 'hashes') {
        const km = k.toLowerCase().match(/^([0-9a-f]{24})(?:_(\d+))?$/);
        if (km && (!km[2] || km[2] === '0')) aliases.set(km[1], v.toLowerCase());
      } else if (sec === 'hashranges') {
        const a = k.split(',').map((x) => parseInt(x.trim(), /^0x/i.test(x.trim()) ? 16 : 10));
        const b = v.split(',').map((x) => parseInt(x.trim(), 10));
        if (a.length === 3 && b.length === 2 && a.every(Number.isFinite) && b.every(Number.isFinite)) ranges.push([a[0] >>> 0, a[1], a[2], b[0], b[1]]);
      }
    }
  }
  if (opts.reduceHash && opts.hash === 'quick') opts.reduceHash = false;
  if (opts.hash === 'quick') opts.ignoreAddress = false;
  // keys: ini aliases, then images named after their key
  const keys = new Map();   // key -> path ('' = hidden)
  for (const [k, v] of aliases) keys.set(k, v);
  for (const p of paths) {
    const m = p.match(/(?:^|\/)([0-9a-f]{24})(?:_0)?\.(png|jpe?g|webp)$/);
    if (m && !keys.has(m[1])) keys.set(m[1], p);
  }
  const out = { ...opts, keys: [], ranges, missing: 0, unsupported: 0 };
  for (const [k, path] of keys) {
    if (path && !has.has(path)) { out.missing++; continue; }
    if (path && /\.(dds|ktx2|zim)$/.test(path)) { out.unsupported++; continue; }
    out.keys.push({ addr: parseInt(k.slice(0, 8), 16) >>> 0, clut: parseInt(k.slice(8, 16), 16) >>> 0, hash: parseInt(k.slice(16, 24), 16) >>> 0, path });
  }
  return out;
}

// Register a parsed pack with the emulator; returns the replacement list (index = id)
export function registerPack(Module, pack) {
  const mode = pack.hash === 'xxh32' ? 1 : pack.hash === 'xxh64' ? 2 : 0;
  if (!mode) { Module._psp_repl_end(0); return null; }   // "quick" hashing is not supported
  Module._psp_repl_begin(mode, pack.ignoreAddress ? 1 : 0, pack.reduceHash ? 1 : 0);
  const list = [], index = new Map();
  for (const k of pack.keys) {
    if (!index.has(k.path)) { index.set(k.path, list.length); list.push(k.path); }
    Module._psp_repl_add(k.addr, k.clut, k.hash, index.get(k.path));
  }
  for (const r of pack.ranges) Module._psp_repl_range(r[0], r[1], r[2], r[3], r[4]);
  Module._psp_repl_end(1);
  return list;
}

// Decode replacement `path` (an empty path = hidden: a transparent 1x1 image)
export async function loadImage(path) {
  if (!path) return createImageBitmap(new ImageData(1, 1));
  const blob = await tx('readonly', (st) => st.get(path));
  if (!blob) throw new Error('missing ' + path);
  return createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
}
