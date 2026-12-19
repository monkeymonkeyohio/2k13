// Reader for the PSP's own system fonts (.pgf, e.g. flash0/font/ltn0.pgf), used to draw the
// firmware screens (message dialogs) in the PSP's real typeface. Format and glyph decoding follow
// PPSSPP's Core/Font/PGF.cpp (GPL-2.0+).

const H_ROWS = 1, V_ROWS = 2;

export class PGF {
  constructor(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const i32 = (o) => dv.getInt32(o, true), u16 = (o) => dv.getUint16(o, true);
    if (String.fromCharCode(u8[4], u8[5], u8[6], u8[7]) !== 'PGF0') throw new Error('not a PGF font');
    const h = this.header = {
      revision: i32(8), charMapLength: i32(16), charPointerLength: i32(20), charMapBpe: i32(24), charPointerBpe: i32(28),
      firstGlyph: u16(182), lastGlyph: u16(184), maxAscender: i32(212), maxDescender: i32(216),
      dimLen: u8[258], xLen: u8[259], yLen: u8[260], advLen: u8[261], shadowMapLength: i32(364), shadowMapBpe: i32(368),
    };
    let p = 392;   // sizeof(PGFHeader)
    let comp1 = 0, comp2 = 0;
    if (h.revision === 3) { comp1 = i32(p + 4) & 0xFFFF; comp2 = i32(p + 12) & 0xFFFF; p += 20; }
    const table = (n) => { const a = [new Array(n), new Array(n)]; for (let i = 0; i < n; i++) { a[0][i] = i32(p); a[1][i] = i32(p + 4); p += 8; } return a; };
    this.dim = table(h.dimLen); this.xadj = table(h.xLen); this.yadj = table(h.yLen); this.adv = table(h.advLen);
    const bitsSize = (n, bpe) => (((n * bpe) + 31) & ~31) / 8;
    p += bitsSize(h.shadowMapLength, h.shadowMapBpe);
    if (h.revision === 3) p += (comp1 + comp2) * 4;
    const charMap = u8.subarray(p); p += bitsSize(h.charMapLength, h.charMapBpe);
    const charPtr = u8.subarray(p); p += bitsSize(h.charPointerLength, h.charPointerBpe);
    this.data = u8.subarray(p);
    this.charmap = new Int32Array(h.charMapLength);
    for (let i = 0; i < h.charMapLength; i++) { const c = bits(charMap, i * h.charMapBpe, h.charMapBpe); this.charmap[i] = c < h.charPointerLength ? c : -1; }
    this.ptrs = new Int32Array(h.charPointerLength);
    for (let i = 0; i < h.charPointerLength; i++) this.ptrs[i] = bits(charPtr, i * h.charPointerBpe, h.charPointerBpe);
    this.glyphs = new Map();   // char code -> decoded glyph (lazily)
    this.ascent = h.maxAscender / 64; this.descent = -h.maxDescender / 64;
  }
  // { w, h, left, top, advance, alpha: Uint8Array(w*h) 0..255 } or null when the font lacks it
  glyph(code) {
    let g = this.glyphs.get(code);
    if (g !== undefined) return g;
    g = this.decode(code); this.glyphs.set(code, g); return g;
  }
  decode(code) {
    const h = this.header;
    if (code < h.firstGlyph) return null;
    const idx = code - h.firstGlyph < this.charmap.length ? this.charmap[code - h.firstGlyph] : -1;
    if (idx < 0 || idx >= this.ptrs.length) return null;
    const d = this.data;
    let pos = this.ptrs[idx] * 32;
    if (pos + 1024 > d.length * 8) return null;
    const take = (n) => { const v = bits(d, pos, n); pos += n; return v; };
    pos += 14;
    const w = take(7), hgt = take(7);
    let left = take(7); if (left >= 64) left -= 128;
    let top = take(7); if (top >= 64) top -= 128;
    const flags = take(6);
    take(2); take(2); take(3); take(9);   // shadow flags / id
    if ((flags & 4) === 4) take(8); else { take(32); take(32); }   // dimensions
    if ((flags & 8) === 8) take(8); else { take(32); take(32); }   // x bearing
    if ((flags & 16) === 16) take(8); else { take(32); take(32); } // y bearing
    let advance;
    if ((flags & 32) === 32) { const i = take(8); advance = i < this.adv[0].length ? this.adv[0][i] : 0; }
    else { advance = take(32) | 0; take(32); }
    const dir = flags & 3, n = w * hgt, px = new Uint8Array(n);
    let k = 0;
    while (k < n && pos + 8 < d.length * 8) {   // nibble RLE
      const nib = take(4);
      if (nib < 8) { const v = take(4); for (let i = 0; i <= nib && k < n; i++) px[k++] = v; }
      else for (let i = 0; i < 16 - nib && k < n; i++) px[k++] = take(4);
    }
    const alpha = new Uint8Array(n);
    if (dir === H_ROWS) for (let i = 0; i < n; i++) alpha[i] = px[i] * 17;
    else if (dir === V_ROWS) for (let x = 0; x < w; x++) for (let y = 0; y < hgt; y++) alpha[y * w + x] = px[x * hgt + y] * 17;
    else return null;
    return { w, h: hgt, left, top, advance: advance / 64, alpha };
  }
}

// little-endian bit reader (same order as PPSSPP's getBits over 32-bit words)
function bits(buf, pos, n) {
  let v = 0, got = 0;
  while (got < n) {
    const byte = buf[pos >> 3] | 0, off = pos & 7, take = Math.min(8 - off, n - got);
    v += ((byte >> off) & ((1 << take) - 1)) * 2 ** got;
    got += take; pos += take;
  }
  return v >>> 0;
}

// Draws text with a PGF font onto a 2D canvas: glyph images are cached per colour.
export class PGFText {
  constructor(font, scale = 1) { this.font = font; this.cache = new Map(); this.scale = scale; }
  measure(s) { let w = 0; for (const ch of s) { const g = this.font.glyph(ch.codePointAt(0)) || this.font.glyph(63); w += g ? g.advance : 0; } return w * this.scale; }
  lineHeight() { return (this.font.ascent + this.font.descent) * this.scale; }
  // word wrap to a width (also honours \n)
  wrap(text, width) {
    const out = [];
    for (const para of String(text).replace(/\r\n?/g, '\n').split('\n')) {
      let line = '';
      for (const word of para.split(/(\s+)/)) {
        if (!word) continue;
        const next = line + word;
        if (line && /\S/.test(word) && this.measure(next.trimEnd()) > width) { out.push(line.trimEnd()); line = word.replace(/^\s+/, ''); }
        else line = next;
        while (this.measure(line) > width && line.length > 1) {   // a single word longer than the line
          let cut = line.length - 1; while (cut > 1 && this.measure(line.slice(0, cut)) > width) cut--;
          out.push(line.slice(0, cut)); line = line.slice(cut);
        }
      }
      out.push(line.trimEnd());
    }
    return out;
  }
  image(code, rgb) {
    const key = code + ':' + rgb;
    let c = this.cache.get(key);
    if (c !== undefined) return c;
    const g = this.font.glyph(code);
    c = null;
    if (g && g.w > 0 && g.h > 0) {
      const cv = new OffscreenCanvas(g.w, g.h), id = new ImageData(g.w, g.h);
      const r = (rgb >> 16) & 255, gg = (rgb >> 8) & 255, b = rgb & 255;
      for (let i = 0; i < g.w * g.h; i++) { id.data[i * 4] = r; id.data[i * 4 + 1] = gg; id.data[i * 4 + 2] = b; id.data[i * 4 + 3] = g.alpha[i]; }
      cv.getContext('2d').putImageData(id, 0, 0);
      c = { cv, g };
    }
    this.cache.set(key, c); return c;
  }
  // baseline at y; returns the end x
  draw(ctx, s, x, y, rgb = 0xFFFFFF) {
    for (const ch of s) {
      let code = ch.codePointAt(0);
      let g = this.font.glyph(code); if (!g) { code = 63; g = this.font.glyph(63); }
      if (!g) continue;
      const im = this.image(code, rgb);
      const k = this.scale;
      if (im) ctx.drawImage(im.cv, x + g.left * k, y - g.top * k, g.w * k, g.h * k);
      x += g.advance * k;
    }
    return x;
  }
}
