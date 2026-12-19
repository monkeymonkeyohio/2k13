// Minimal 7z reader for one LZMA-compressed file (as made by 7-Zip / py7zr with the LZMA method),
// including LZMA-compressed ("encoded") headers. Returns the first file's bytes.

// ---- LZMA decoder (after the LZMA SDK specification) ----
class RangeDecoder {
  constructor(buf, pos) {
    this.b = buf; this.p = pos + 1;            // first byte is always 0
    this.range = 0xFFFFFFFF; this.code = 0;
    for (let i = 0; i < 4; i++) this.code = ((this.code << 8) | buf[this.p++]) >>> 0;
  }
  bit(probs, i) {
    let p = probs[i];
    const bound = ((this.range >>> 11) * p) >>> 0;
    let r;
    if (this.code < bound) { this.range = bound; probs[i] = p + ((2048 - p) >>> 5); r = 0; }
    else { this.range = (this.range - bound) >>> 0; this.code = (this.code - bound) >>> 0; probs[i] = p - (p >>> 5); r = 1; }
    if (this.range < 0x1000000) { this.range = (this.range << 8) >>> 0; this.code = ((this.code << 8) | this.b[this.p++]) >>> 0; }
    return r;
  }
  direct(n) {
    let r = 0;
    for (let i = 0; i < n; i++) {
      this.range >>>= 1;
      let t = 0;
      if (this.code >= this.range) { this.code = (this.code - this.range) >>> 0; t = 1; }
      r = ((r << 1) | t) >>> 0;
      if (this.range < 0x1000000) { this.range = (this.range << 8) >>> 0; this.code = ((this.code << 8) | this.b[this.p++]) >>> 0; }
    }
    return r;
  }
}
const newProbs = (n) => new Uint16Array(n).fill(1024);
function bitTree(rc, probs, base, bits) { let m = 1; for (let i = 0; i < bits; i++) m = (m << 1) | rc.bit(probs, base + m); return m - (1 << bits); }
function bitTreeRev(rc, probs, base, bits) { let m = 1, s = 0; for (let i = 0; i < bits; i++) { const b = rc.bit(probs, base + m); m = (m << 1) | b; s |= b << i; } return s; }

class LenDecoder {
  constructor() { this.choice = newProbs(2); this.low = newProbs(16 << 3); this.mid = newProbs(16 << 3); this.high = newProbs(256); }
  decode(rc, posState) {
    if (!rc.bit(this.choice, 0)) return bitTree(rc, this.low, posState << 3, 3);
    if (!rc.bit(this.choice, 1)) return 8 + bitTree(rc, this.mid, posState << 3, 3);
    return 16 + bitTree(rc, this.high, 0, 8);
  }
}

// Stateful LZMA decoder writing into `out` from position this.n (shared by LZMA2 chunks).
class Lzma {
  constructor(out) { this.out = out; this.n = 0; }
  setProps(d) {
    this.lc = d % 9; d = (d / 9) | 0; this.lp = d % 5; this.pb = (d / 5) | 0;
    this.literal = newProbs(0x300 << (this.lc + this.lp));
  }
  resetState() {
    this.literal.fill(1024);
    this.isMatch = newProbs(192); this.isRep = newProbs(12); this.isRepG0 = newProbs(12); this.isRepG1 = newProbs(12); this.isRepG2 = newProbs(12);
    this.isRep0Long = newProbs(192); this.posSlot = newProbs(256); this.posDecoders = newProbs(115); this.align = newProbs(16);
    this.lenDec = new LenDecoder(); this.repLenDec = new LenDecoder();
    this.state = 0; this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0; this.remLen = 0;
  }
  // Decode until the output reaches `end` (or an end marker).
  decode(rc, end) {
    const out = this.out, lc = this.lc, literal = this.literal, isMatch = this.isMatch, isRep = this.isRep;
    const pbMask = (1 << this.pb) - 1, lpMask = (1 << this.lp) - 1;
    let { state, rep0, rep1, rep2, rep3, n } = this;
    // finish a match that the previous call stopped in the middle of
    if (this.remLen) { let from = n - rep0 - 1; const stop = Math.min(n + this.remLen, end); this.remLen -= stop - n; while (n < stop) out[n++] = out[from++]; }
    while (n < end) {
      const posState = n & pbMask;
      if (!rc.bit(isMatch, (state << 4) + posState)) {
        const prev = n > 0 ? out[n - 1] : 0;
        const base = 0x300 * (((n & lpMask) << lc) + (prev >> (8 - lc)));
        let sym = 1;
        if (state >= 7) {
          let matchByte = out[n - rep0 - 1];
          do {
            const mb = (matchByte >> 7) & 1; matchByte <<= 1;
            const b = rc.bit(literal, base + ((1 + mb) << 8) + sym);
            sym = (sym << 1) | b;
            if (mb !== b) break;
          } while (sym < 0x100);
        }
        while (sym < 0x100) sym = (sym << 1) | rc.bit(literal, base + sym);
        out[n++] = sym & 0xFF;
        state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
        continue;
      }
      let len;
      if (rc.bit(isRep, state)) {
        if (n === 0) throw new Error('lzma: bad data');
        if (!rc.bit(this.isRepG0, state)) {
          if (!rc.bit(this.isRep0Long, (state << 4) + posState)) {
            state = state < 7 ? 9 : 11;
            out[n] = out[n - rep0 - 1]; n++;
            continue;
          }
        } else {
          let dist;
          if (!rc.bit(this.isRepG1, state)) dist = rep1;
          else { if (!rc.bit(this.isRepG2, state)) dist = rep2; else { dist = rep3; rep3 = rep2; } rep2 = rep1; }
          rep1 = rep0; rep0 = dist;
        }
        len = this.repLenDec.decode(rc, posState);
        state = state < 7 ? 8 : 11;
      } else {
        rep3 = rep2; rep2 = rep1; rep1 = rep0;
        len = this.lenDec.decode(rc, posState);
        state = state < 7 ? 7 : 10;
        const lenState = len < 3 ? len : 3;
        const slot = bitTree(rc, this.posSlot, lenState << 6, 6);
        if (slot < 4) rep0 = slot;
        else {
          const numDirect = (slot >> 1) - 1;
          let dist = ((2 | (slot & 1)) << numDirect) >>> 0;
          if (slot < 14) dist = (dist + bitTreeRev(rc, this.posDecoders, dist - slot, numDirect)) >>> 0;
          else {
            dist = (dist + rc.direct(numDirect - 4) * 16) >>> 0;
            dist = (dist + bitTreeRev(rc, this.align, 0, 4)) >>> 0;
          }
          rep0 = dist;
          if (rep0 === 0xFFFFFFFF) break;   // end marker
        }
      }
      len += 2;
      if (rep0 >= n) throw new Error('lzma: distance out of range');
      let from = n - rep0 - 1;
      const stop = Math.min(n + len, end);
      this.remLen = n + len - stop;
      while (n < stop) out[n++] = out[from++];
    }
    Object.assign(this, { state, rep0, rep1, rep2, rep3, n });
  }
}

// Optional progress callback (bytes done, bytes total), called about every 512 KB of output.
let progressFn = null;
export function onUnpackProgress(f) { progressFn = f; }

export function lzmaDecode(src, pos, props, outSize) {
  const d = new Lzma(new Uint8Array(outSize));
  d.setProps(props[0]); d.resetState();
  const rc = new RangeDecoder(src, pos);
  for (let end = 0; end < outSize;) {
    end = Math.min(outSize, end + (1 << 19));
    d.decode(rc, end);
    if (progressFn) progressFn(d.n, outSize);
  }
  return d.out;
}

export function lzma2Decode(src, pos, outSize) {
  const d = new Lzma(new Uint8Array(outSize));
  for (;;) {
    const c = src[pos++];
    if (c === 0x00) break;
    if (c === 0x01 || c === 0x02) {          // uncompressed chunk
      const size = ((src[pos] << 8) | src[pos + 1]) + 1; pos += 2;
      d.out.set(src.subarray(pos, pos + size), d.n); d.n += size; pos += size;
      continue;
    }
    if (c < 0x80) throw new Error('lzma2: bad control byte');
    const unpacked = (((c & 0x1F) << 16) | (src[pos] << 8) | src[pos + 1]) + 1;
    const packed = ((src[pos + 2] << 8) | src[pos + 3]) + 1;
    pos += 4;
    const reset = (c >> 5) & 3;
    if (reset >= 2) { d.setProps(src[pos++]); }
    if (reset >= 1) d.resetState();
    d.decode(new RangeDecoder(src, pos), d.n + unpacked);
    pos += packed;
    if (progressFn) progressFn(d.n, outSize);
  }
  return d.out;
}

// x86 BCJ filter (decoding), from the LZMA SDK's x86_Convert.
function bcjX86Decode(data) {
  const size = data.length;
  if (size < 5) return data;
  const test = (b) => (((b + 1) & 0xFE) === 0);
  let pos = 0, mask = 0;
  const limit = size - 4, ipBase = 5;
  for (;;) {
    let p = pos;
    while (p < limit && (data[p] & 0xFE) !== 0xE8) p++;
    const d = p - pos;
    pos = p;
    if (p >= limit) break;
    if (d > 2) mask = 0;
    else {
      mask >>>= d;
      if (mask !== 0 && (mask > 4 || mask === 3 || test(data[p + (mask >>> 1) + 1]))) { mask = (mask >>> 1) | 4; pos++; continue; }
    }
    if (test(data[p + 4])) {
      let v = ((data[p + 4] << 24) | (data[p + 3] << 16) | (data[p + 2] << 8) | data[p + 1]) >>> 0;
      const cur = (ipBase + pos) >>> 0;
      pos += 5;
      v = (v - cur) >>> 0;
      if (mask !== 0) {
        const sh = (mask & 6) << 2;
        if (test((v >>> sh) & 0xFF)) { v = (v ^ (((0x100 << sh) >>> 0) - 1)) >>> 0; v = (v - cur) >>> 0; }
        mask = 0;
      }
      data[p + 1] = v & 0xFF; data[p + 2] = (v >>> 8) & 0xFF; data[p + 3] = (v >>> 16) & 0xFF; data[p + 4] = (0 - ((v >>> 24) & 1)) & 0xFF;
    } else { mask = (mask >>> 1) | 4; pos++; }
  }
  return data;
}

// ---- 7z container ----
class Reader {
  constructor(b, p = 0) { this.b = b; this.p = p; }
  byte() { return this.b[this.p++]; }
  num() {   // 7z variable-length number
    const first = this.byte();
    let mask = 0x80, value = 0;
    for (let i = 0; i < 8; i++) {
      if ((first & mask) === 0) return value + (first & (mask - 1)) * 2 ** (8 * i);
      value += this.byte() * 2 ** (8 * i);
      mask >>= 1;
    }
    return value;
  }
  u64() { let v = 0; for (let i = 0; i < 8; i++) v += this.b[this.p + i] * 2 ** (8 * i); this.p += 8; return v; }
  bytes(n) { const r = this.b.subarray(this.p, this.p + n); this.p += n; return r; }
}

// Parses StreamsInfo; returns { packPos, packSizes[], folders: [{ coders: [{id, props}], unpackSizes[] }] }
function readStreamsInfo(r) {
  const info = { packPos: 0, packSizes: [], folders: [] };
  for (;;) {
    const id = r.byte();
    if (id === 0x00) return info;
    if (id === 0x06) {           // PackInfo
      info.packPos = r.num();
      const n = r.num();
      for (;;) {
        const t = r.byte();
        if (t === 0x00) break;
        if (t === 0x09) for (let i = 0; i < n; i++) info.packSizes.push(r.num());
        else if (t === 0x0A) { const all = r.byte(); if (!all) throw new Error('7z: unsupported CRC list'); r.bytes(4 * n); }
        else throw new Error('7z: unexpected PackInfo field ' + t);
      }
    } else if (id === 0x07) {    // UnPackInfo
      if (r.byte() !== 0x0B) throw new Error('7z: expected folders');
      const nf = r.num();
      if (r.byte() !== 0) throw new Error('7z: external folders unsupported');
      for (let f = 0; f < nf; f++) {
        const folder = { coders: [], unpackSizes: [], outStreams: 0 };
        const nc = r.num();
        for (let c = 0; c < nc; c++) {
          const flags = r.byte();
          const coderId = r.bytes(flags & 0xF);
          let nOut = 1;
          if (flags & 0x10) { r.num(); nOut = r.num(); }
          let props = null;
          if (flags & 0x20) props = r.bytes(r.num());
          folder.coders.push({ id: [...coderId].map((x) => x.toString(16).padStart(2, '0')).join(''), props });
          folder.outStreams += nOut;
        }
        for (let i = 0; i < folder.outStreams - 1; i++) { r.num(); r.num(); }   // bind pairs
        info.folders.push(folder);
      }
      if (r.byte() !== 0x0C) throw new Error('7z: expected unpack sizes');
      for (const f of info.folders) for (let i = 0; i < f.outStreams; i++) f.unpackSizes.push(r.num());
      for (;;) {
        const t = r.byte();
        if (t === 0x00) break;
        if (t === 0x0A) { const all = r.byte(); if (!all) throw new Error('7z: unsupported CRC list'); r.bytes(4 * info.folders.length); }
        else throw new Error('7z: unexpected UnPackInfo field ' + t);
      }
    } else if (id === 0x08) {    // SubStreamsInfo: one stream per folder here; skip it
      for (;;) {
        const t = r.byte();
        if (t === 0x00) break;
        if (t === 0x0D) { for (let i = 0; i < info.folders.length; i++) if (r.num() !== 1) throw new Error('7z: one file per folder only'); }
        else if (t === 0x0A) { const all = r.byte(); if (!all) throw new Error('7z: unsupported CRC list'); r.bytes(4 * info.folders.length); }
        else throw new Error('7z: unexpected SubStreamsInfo field ' + t);
      }
    } else throw new Error('7z: unexpected field ' + id);
  }
}

function unpackFolder(buf, info, index) {
  const folder = info.folders[index];
  let pos = 32 + info.packPos;
  for (let i = 0; i < index; i++) pos += info.packSizes[i];
  const ids = folder.coders.map((c) => c.id);
  const k = ids.findIndex((x) => x === '030101' || x === '21');
  const others = ids.filter((_, i) => i !== k);
  if (k >= 0 && others.every((x) => x === '03030103')) {
    const c = folder.coders[k], size = folder.unpackSizes[k];
    let out = c.id === '21' ? lzma2Decode(buf, pos, size) : lzmaDecode(buf, pos, c.props, size);
    if (others.length) out = bcjX86Decode(out);
    return out;
  }
  throw new Error('7z: only the LZMA and LZMA2 methods are supported (got ' + folder.coders.map((c) => c.id).join('+') + ')');
}

export function un7z(buf) {
  if (buf[0] !== 0x37 || buf[1] !== 0x7A || buf[2] !== 0xBC || buf[3] !== 0xAF) throw new Error('not a 7z file');
  const sh = new Reader(buf, 12);
  const nextOff = sh.u64(), nextSize = sh.u64();
  let hdr = buf.subarray(32 + nextOff, 32 + nextOff + nextSize);
  let r = new Reader(hdr);
  let id = r.byte();
  if (id === 0x17) {             // encoded (compressed) header
    const info = readStreamsInfo(r);
    hdr = unpackFolder(buf, info, 0);
    r = new Reader(hdr);
    id = r.byte();
  }
  if (id !== 0x01) throw new Error('7z: bad header');
  for (;;) {
    const t = r.byte();
    if (t === 0x04) return unpackFolder(buf, readStreamsInfo(r), 0);   // main streams: first file
    if (t === 0x02 || t === 0x03) throw new Error('7z: unsupported header field');
    if (t === 0x00) throw new Error('7z: no files');
  }
}
