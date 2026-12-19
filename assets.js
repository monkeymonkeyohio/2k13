// The page's assets (assets/ and shaders/) ship packed as assets.7z: one tar inside a 7z. It is
// unpacked in a worker and served from memory: fetch() of a packed path answers from the archive, and
// assetUrl() gives a blob: URL for <img> / <video>. Without assets.7z the loose files are used.
const files = new Map();      // 'assets/xmb/bg/01.png' -> Uint8Array
const blobUrls = new Map();
const base = new URL('./', import.meta.url);
let mounted = null;

const relPath = (u) => {
  const url = new URL(u, location.href);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return null;
  return decodeURIComponent(url.pathname.slice(base.pathname.length));
};
const TYPES = { js: 'text/javascript', png: 'image/png', mp4: 'video/mp4', flac: 'audio/flac', wav: 'audio/wav', json: 'application/json', wgsl: 'text/plain', ini: 'text/plain', fsh: 'text/plain', vsh: 'text/plain' };
const typeOf = (p) => TYPES[p.split('.').pop().toLowerCase()] || 'application/octet-stream';

function untar(buf) {
  const out = new Map(); let p = 0;
  const str = (o, n) => { let s = ''; for (let i = 0; i < n && buf[o + i]; i++) s += String.fromCharCode(buf[o + i]); return s; };
  while (p + 512 <= buf.length && buf[p]) {
    const name = str(p, 100), prefix = str(p + 345, 155), size = parseInt(str(p + 124, 12).trim() || '0', 8), type = String.fromCharCode(buf[p + 156] || 48);
    const full = (prefix ? prefix + '/' : '') + name;
    p += 512;
    if (type === '0' || type === '\0') out.set(full.replace(/^\.\//, ''), buf.subarray(p, p + size));
    p += Math.ceil(size / 512) * 512;
  }
  return out;
}

// log(text) is optional; resolves to the number of files (0 when there is no archive)
export function mountAssets(log) {
  mounted ||= (async () => {
    let r;
    try { r = await origFetch(new URL('assets.7z', base), { cache: 'no-cache' }); } catch { r = null; }
    if (!r || !r.ok) { log?.('No assets.7z next to the page; using the loose asset files.'); return 0; }
    const packed = await r.arrayBuffer();
    const tar = await new Promise((res, rej) => {
      const w = new Worker(new URL('unpack-worker.js', base), { type: 'module' });
      w.onmessage = (e) => { if (e.data.result) { w.terminate(); res(new Uint8Array(e.data.result)); } else if (e.data.error) { w.terminate(); rej(new Error('assets.7z: ' + e.data.error)); } };
      w.onerror = (e) => { w.terminate(); rej(new Error('assets.7z: ' + (e.message || 'unpacker failed'))); };
      w.postMessage(packed, [packed]);
    });
    for (const [k, v] of untar(tar)) files.set(k, v);
    log?.(`assets.7z: ${(packed.byteLength / 1048576).toFixed(1)} MB → ${files.size} files (${(tar.length / 1048576).toFixed(1)} MB)`);
    return files.size;
  })();
  return mounted;
}
export const assetsReady = () => mountAssets();   // anything that needs assets waits for (or starts) the unpacking
export function hasAsset(url) { const p = relPath(url); return !!(p && files.has(p)); }
// a URL usable in <img src> / <video src>: a blob: URL when the file is packed
export function assetUrl(url) {
  const p = relPath(url);
  if (!p || !files.has(p)) return String(url);
  let b = blobUrls.get(p);
  if (!b) { b = URL.createObjectURL(new Blob([files.get(p)], { type: typeOf(p) })); blobUrls.set(p, b); }
  return b;
}

// fetch() answers packed paths from memory (GET and HEAD)
const origFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  try {
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
    const p = relPath(url);
    if (p && files.has(p)) {
      const data = files.get(p), head = (init?.method || input?.method || 'GET').toUpperCase() === 'HEAD';
      return Promise.resolve(new Response(head ? null : data, { status: 200, headers: { 'content-type': typeOf(p), 'content-length': String(data.length) } }));
    }
  } catch {}
  return origFetch(input, init);
};
