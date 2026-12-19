// Texture upscaling on the GPU when textures are uploaded (like PPSSPP's texture scaling).
// MMPX: Copyright 2020 Morgan McGuire & Mara Gagiu, MIT license (ported to WGSL from PPSSPP's tex_mmpx.csh).
// xBRZ: Copyright (C) 2014-2016 DeSmuME team (GPL2+), Hyllian's xBR code; ported to WGSL from PPSSPP's tex_*xbrz.csh.

const MMPX = /* wgsl */`
struct P { width: i32, height: i32 };
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var dstTex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> params: P;
fn src(x: i32, y: i32) -> u32 {
  let c = textureLoad(srcTex, vec2i(clamp(x, 0, params.width - 1), clamp(y, 0, params.height - 1)), 0);
  return pack4x8unorm(c);
}
fn luma(C: u32) -> u32 {
  let alpha = (C & 0xFF000000u) >> 24u;
  return (((C & 0x00FF0000u) >> 16u) + ((C & 0x0000FF00u) >> 8u) + (C & 0x000000FFu) + 1u) * (256u - alpha);
}
fn all_eq2(B: u32, A0: u32, A1: u32) -> bool { return ((B ^ A0) | (B ^ A1)) == 0u; }
fn all_eq3(B: u32, A0: u32, A1: u32, A2: u32) -> bool { return ((B ^ A0) | (B ^ A1) | (B ^ A2)) == 0u; }
fn all_eq4(B: u32, A0: u32, A1: u32, A2: u32, A3: u32) -> bool { return ((B ^ A0) | (B ^ A1) | (B ^ A2) | (B ^ A3)) == 0u; }
fn any_eq3(B: u32, A0: u32, A1: u32, A2: u32) -> bool { return B == A0 || B == A1 || B == A2; }
fn none_eq2(B: u32, A0: u32, A1: u32) -> bool { return (B != A0) && (B != A1); }
fn none_eq4(B: u32, A0: u32, A1: u32, A2: u32, A3: u32) -> bool { return B != A0 && B != A1 && B != A2 && B != A3; }

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let srcX = i32(gid.x); let srcY = i32(gid.y);
  if (srcX >= params.width || srcY >= params.height) { return; }
  let A = src(srcX - 1, srcY - 1); let B = src(srcX, srcY - 1); let C = src(srcX + 1, srcY - 1);
  let D = src(srcX - 1, srcY); let E = src(srcX, srcY); let F = src(srcX + 1, srcY);
  let G = src(srcX - 1, srcY + 1); let H = src(srcX, srcY + 1); let I = src(srcX + 1, srcY + 1);
  var J = E; var K = E; var L = E; var M = E;
  if (((A ^ E) | (B ^ E) | (C ^ E) | (D ^ E) | (F ^ E) | (G ^ E) | (H ^ E) | (I ^ E)) != 0u) {
    let P = src(srcX, srcY - 2); let S = src(srcX, srcY + 2);
    let Q = src(srcX - 2, srcY); let R = src(srcX + 2, srcY);
    let Bl = luma(B); let Dl = luma(D); let El = luma(E); let Fl = luma(F); let Hl = luma(H);
    // 1:1 slope rules
    if ((D == B && D != H && D != F) && (El >= Dl || E == A) && any_eq3(E, A, C, G) && ((El < Dl) || A != D || E != P || E != Q)) { J = D; }
    if ((B == F && B != D && B != H) && (El >= Bl || E == C) && any_eq3(E, A, C, I) && ((El < Bl) || C != B || E != P || E != R)) { K = B; }
    if ((H == D && H != F && H != B) && (El >= Hl || E == G) && any_eq3(E, A, G, I) && ((El < Hl) || G != H || E != S || E != Q)) { L = H; }
    if ((F == H && F != B && F != D) && (El >= Fl || E == I) && any_eq3(E, C, G, I) && ((El < Fl) || I != H || E != R || E != S)) { M = F; }
    // intersection rules
    if ((E != F && all_eq4(E, C, I, D, Q) && all_eq2(F, B, H)) && (F != src(srcX + 3, srcY))) { K = F; M = F; }
    if ((E != D && all_eq4(E, A, G, F, R) && all_eq2(D, B, H)) && (D != src(srcX - 3, srcY))) { J = D; L = D; }
    if ((E != H && all_eq4(E, G, I, B, P) && all_eq2(H, D, F)) && (H != src(srcX, srcY + 3))) { L = H; M = H; }
    if ((E != B && all_eq4(E, A, C, H, S) && all_eq2(B, D, F)) && (B != src(srcX, srcY - 3))) { J = B; K = B; }
    if (Bl < El && all_eq4(E, G, H, I, S) && none_eq4(E, A, D, C, F)) { J = B; K = B; }
    if (Hl < El && all_eq4(E, A, B, C, P) && none_eq4(E, D, G, I, F)) { L = H; M = H; }
    if (Fl < El && all_eq4(E, A, D, G, Q) && none_eq4(E, B, C, I, H)) { K = F; M = F; }
    if (Dl < El && all_eq4(E, C, F, I, R) && none_eq4(E, B, A, G, H)) { J = D; L = D; }
    // 2:1 slope rules
    if (H != B) {
      if (H != A && H != E && H != C) {
        if (all_eq3(H, G, F, R) && none_eq2(H, D, src(srcX + 2, srcY - 1))) { L = M; }
        if (all_eq3(H, I, D, Q) && none_eq2(H, F, src(srcX - 2, srcY - 1))) { M = L; }
      }
      if (B != I && B != G && B != E) {
        if (all_eq3(B, A, F, R) && none_eq2(B, D, src(srcX + 2, srcY + 1))) { J = K; }
        if (all_eq3(B, C, D, Q) && none_eq2(B, F, src(srcX - 2, srcY + 1))) { K = J; }
      }
    }
    if (F != D) {
      if (D != I && D != E && D != C) {
        if (all_eq3(D, A, H, S) && none_eq2(D, B, src(srcX + 1, srcY + 2))) { J = L; }
        if (all_eq3(D, G, B, P) && none_eq2(D, H, src(srcX + 1, srcY - 2))) { L = J; }
      }
      if (F != E && F != A && F != G) {
        if (all_eq3(F, C, H, S) && none_eq2(F, B, src(srcX - 1, srcY + 2))) { K = M; }
        if (all_eq3(F, I, B, P) && none_eq2(F, H, src(srcX - 1, srcY - 2))) { M = K; }
      }
    }
  }
  let d = vec2i(srcX, srcY) * 2;
  textureStore(dstTex, d, unpack4x8unorm(J));
  textureStore(dstTex, d + vec2i(1, 0), unpack4x8unorm(K));
  textureStore(dstTex, d + vec2i(0, 1), unpack4x8unorm(L));
  textureStore(dstTex, d + vec2i(1, 1), unpack4x8unorm(M));
}`;


// Resample (bilinear or Mitchell-Netravali bicubic, B = C = 1/3) from w x h to W x H, edges clamped.
const RESAMPLE = /* wgsl */`
struct U { sw: i32, sh: i32, dw: i32, dh: i32, mode: i32, p0: i32, p1: i32, p2: i32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> u: U;
fn px(x: i32, y: i32) -> vec4f { return textureLoad(src, vec2i(clamp(x, 0, u.sw - 1), clamp(y, 0, u.sh - 1)), 0); }
fn mitchell(x0: f32) -> f32 {
  let x = abs(x0); let B = 1.0 / 3.0; let C = 1.0 / 3.0;
  if (x < 1.0) { return ((12.0 - 9.0 * B - 6.0 * C) * x * x * x + (-18.0 + 12.0 * B + 6.0 * C) * x * x + (6.0 - 2.0 * B)) / 6.0; }
  if (x < 2.0) { return ((-B - 6.0 * C) * x * x * x + (6.0 * B + 30.0 * C) * x * x + (-12.0 * B - 48.0 * C) * x + (8.0 * B + 24.0 * C)) / 6.0; }
  return 0.0;
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (i32(id.x) >= u.dw || i32(id.y) >= u.dh) { return; }
  let s = (vec2f(id.xy) + 0.5) * vec2f(f32(u.sw) / f32(u.dw), f32(u.sh) / f32(u.dh)) - 0.5;
  let b = vec2i(floor(s)); let f = s - floor(s);
  var c = vec4f(0.0);
  if (u.mode == 0) {
    c = mix(mix(px(b.x, b.y), px(b.x + 1, b.y), f.x), mix(px(b.x, b.y + 1), px(b.x + 1, b.y + 1), f.x), f.y);
  } else {
    var wsum = 0.0;
    for (var j = -1; j <= 2; j++) { for (var i = -1; i <= 2; i++) {
      let w = mitchell(f32(i) - f.x) * mitchell(f32(j) - f.y);
      c += px(b.x + i, b.y + j) * w; wsum += w;
    } }
    c = clamp(c / wsum, vec4f(0.0), vec4f(1.0));
  }
  textureStore(dst, vec2i(id.xy), c);
}`;

// Hybrid (as PPSSPP's): xBRZ where the source has hard edges, a smooth upscale where it is soft.
// The mask comes from the source texture's local contrast around the matching source texel.
const HYBRID_MIX = /* wgsl */`
struct U { sw: i32, sh: i32, dw: i32, dh: i32 };
@group(0) @binding(0) var sharp: texture_2d<f32>;
@group(0) @binding(1) var soft: texture_2d<f32>;
@group(0) @binding(2) var src: texture_2d<f32>;
@group(0) @binding(3) var dst: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(4) var<uniform> u: U;
fn lum(c: vec4f) -> f32 { return dot(c.rgb, vec3f(0.299, 0.587, 0.114)) * c.a + c.a * 0.25; }
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (i32(id.x) >= u.dw || i32(id.y) >= u.dh) { return; }
  let s = vec2i((vec2f(id.xy) + 0.5) * vec2f(f32(u.sw) / f32(u.dw), f32(u.sh) / f32(u.dh)));
  let c0 = lum(textureLoad(src, clamp(s, vec2i(0), vec2i(u.sw - 1, u.sh - 1)), 0));
  var d = 0.0;
  for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) {
    let q = clamp(s + vec2i(i, j), vec2i(0), vec2i(u.sw - 1, u.sh - 1));
    d = max(d, abs(lum(textureLoad(src, q, 0)) - c0));
  } }
  let edge = smoothstep(0.08, 0.25, d);   // 0 = soft area, 1 = hard edge
  textureStore(dst, vec2i(id.xy), mix(textureLoad(soft, vec2i(id.xy), 0), textureLoad(sharp, vec2i(id.xy), 0), edge));
}`;

// Deposterize (as PPSSPP's option): one direction per pass. A pixel lying between its two
// neighbours, all within a small difference, is replaced by their weighted average: banding steps
// in gradients are smoothed, real edges are left alone.
// One mip level from the one above it (2x2 box filter; odd edges clamp).
const MIPMAP = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let d = textureDimensions(dst); let sd = vec2i(textureDimensions(src));
  if (id.x >= d.x || id.y >= d.y) { return; }
  let p = vec2i(id.xy) * 2; let m = sd - 1;
  let c = textureLoad(src, min(p, m), 0) + textureLoad(src, min(p + vec2i(1, 0), m), 0) + textureLoad(src, min(p + vec2i(0, 1), m), 0) + textureLoad(src, min(p + vec2i(1, 1), m), 0);
  textureStore(dst, vec2i(id.xy), c * 0.25);
}`;

const DEPOSTERIZE = /* wgsl */`
struct U { w: i32, h: i32, dir: i32, p: i32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> u: U;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  if (p.x >= u.w || p.y >= u.h) { return; }
  let o = select(vec2i(0, 1), vec2i(1, 0), u.dir == 0);
  let lim = vec2i(u.w - 1, u.h - 1);
  let a = textureLoad(src, clamp(p - o, vec2i(0), lim), 0);
  let c = textureLoad(src, p, 0);
  let b = textureLoad(src, clamp(p + o, vec2i(0), lim), 0);
  let t = 0.08;   // a posterization step, not an edge
  let near = all(abs(c - a) <= vec4f(t)) && all(abs(c - b) <= vec4f(t)) && any(abs(c - a) + abs(c - b) > vec4f(0.0));
  textureStore(dst, p, select(c, (a + 2.0 * c + b) * 0.25, near));
}`;

export class TextureScaler {
  constructor(dev) {
    this.dev = dev;
    this.pipes = {};
    this.ubuf = dev.createBuffer({ size: 256 * 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.uslot = 0;
  }
  pipe(kind) {
    if (this.pipes[kind]) return this.pipes[kind];
    const code = kind === 'mipmap' ? MIPMAP : kind === 'mmpx' ? MMPX : kind === 'resample' ? RESAMPLE : kind === 'mix' ? HYBRID_MIX : kind === 'depost' ? DEPOSTERIZE : XBRZ_SRC(kind === 'xbrz4' ? 4 : 2);
    const mod = this.dev.createShaderModule({ code });
    return (this.pipes[kind] = this.dev.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'main' } }));
  }
  // One scaling pass: src texture (w x h) -> new texture (w*f x h*f). Recorded into `enc`.
  pass(enc, kind, srcTex, w, h, f) {
    const dev = this.dev;
    const dst = dev.createTexture({ size: [w * f, h * f], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC });
    const off = (this.uslot++ % 64) * 256;
    dev.queue.writeBuffer(this.ubuf, off, new Int32Array([w, h, 0, 0]));
    const p = this.pipe(kind);
    const bg = dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [
      { binding: 0, resource: srcTex.createView() }, { binding: 1, resource: dst.createView() }, { binding: 2, resource: { buffer: this.ubuf, offset: off, size: 16 } }] });
    const cp = enc.beginComputePass(this.timing ? { timestampWrites: this.timing() } : undefined);   // GPU timing (renderer)
    cp.setPipeline(p); cp.setBindGroup(0, bg);
    cp.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    cp.end();
    return dst;
  }
  // A pass with its own uniforms (8 ints) and bindings, writing a new W x H texture.
  generic(enc, kind, inputs, W, H, ints) {
    const dev = this.dev;
    const dst = dev.createTexture({ size: [W, H], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC });
    const off = (this.uslot++ % 64) * 256;
    const u = new Int32Array(8); u.set(ints);
    dev.queue.writeBuffer(this.ubuf, off, u);
    const p = this.pipe(kind);
    const entries = inputs.map((t, i) => ({ binding: i, resource: t.createView() }));
    entries.push({ binding: inputs.length, resource: dst.createView() }, { binding: inputs.length + 1, resource: { buffer: this.ubuf, offset: off, size: 32 } });
    const cp = enc.beginComputePass(this.timing ? { timestampWrites: this.timing() } : undefined);
    cp.setPipeline(p); cp.setBindGroup(0, dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries }));
    cp.dispatchWorkgroups(Math.ceil(W / 8), Math.ceil(H / 8));
    cp.end();
    return dst;
  }
  // A copy of `tex` (w x h) with a full mip chain, each level box-filtered from the one above.
  mipmaps(enc, tex, w, h) {
    const dev = this.dev, levels = Math.min(12, Math.floor(Math.log2(Math.max(w, h))) + 1);
    const out = dev.createTexture({ size: [w, h], format: 'rgba8unorm', mipLevelCount: levels,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST });
    enc.copyTextureToTexture({ texture: tex }, { texture: out }, [w, h]);
    const p = this.pipe('mipmap');
    for (let l = 1; l < levels; l++) {
      const W = Math.max(1, w >> l), H = Math.max(1, h >> l);
      const cp = enc.beginComputePass();
      cp.setPipeline(p);
      cp.setBindGroup(0, dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [
        { binding: 0, resource: out.createView({ baseMipLevel: l - 1, mipLevelCount: 1 }) },
        { binding: 1, resource: out.createView({ baseMipLevel: l, mipLevelCount: 1 }) }] }));
      cp.dispatchWorkgroups(Math.ceil(W / 8), Math.ceil(H / 8));
      cp.end();
    }
    return out;
  }
  resample(enc, src, w, h, W, H, bicubic) { return this.generic(enc, 'resample', [src], W, H, [w, h, W, H, bicubic ? 1 : 0]); }
  // xBRZ / MMPX at any factor 2-5: their native 2x / 4x, then a bicubic resample to the exact size
  pixelArt(enc, kind, src, w, h, f, temps) {
    let t, tf;
    if (kind === 'mmpx') {
      t = this.pass(enc, 'mmpx', src, w, h, 2); tf = 2;
      if (f >= 4) { temps.push(t); t = this.pass(enc, 'mmpx', t, w * 2, h * 2, 2); tf = 4; }
    } else { tf = f >= 4 ? 4 : 2; t = this.pass(enc, tf === 4 ? 'xbrz4' : 'xbrz2', src, w, h, tf); }
    if (tf === f) return t;
    temps.push(t);
    return this.resample(enc, t, w * tf, h * tf, w * f, h * f, true);
  }
  // Scale an uploaded texture by `factor` (1-5) with `method` (xbrz, mmpx, bicubic, hybrid,
  // hybridbicubic), optionally deposterized first; returns the new texture (sources go in `temps`).
  scale(enc, method, srcTex, w, h, factor, temps, deposterize = false) {
    let src = srcTex;
    if (deposterize) {
      const a = this.generic(enc, 'depost', [src], w, h, [w, h, 0]); temps.push(a);
      src = this.generic(enc, 'depost', [a], w, h, [w, h, 1]);
      if (factor <= 1 || method === 'off') return src;
      temps.push(src);
    }
    const W = w * factor, H = h * factor;
    if (method === 'bicubic') return this.resample(enc, src, w, h, W, H, true);
    if (method === 'hybrid' || method === 'hybridbicubic') {
      const sharp = this.pixelArt(enc, 'xbrz', src, w, h, factor, temps); temps.push(sharp);
      const smooth = this.resample(enc, src, w, h, W, H, method === 'hybridbicubic'); temps.push(smooth);
      return this.generic(enc, 'mix', [sharp, smooth, src], W, H, [w, h, W, H]);
    }
    return this.pixelArt(enc, method === 'mmpx' ? 'mmpx' : 'xbrz', src, w, h, factor, temps);
  }
}
// xBRZ (generated from PPSSPP's shaders by tools/gen_xbrz.py: one blend block rotated four ways)
const XBRZ2 = /* wgsl */`
struct P { width: i32, height: i32 };
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var dstTex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> params: P;
const EQUAL_TOL: f32 = 30.0 / 255.0;
const STEEP: f32 = 2.2;
const DOMINANT: f32 = 3.6;
fn DistYCbCr(a: vec4f, b: vec4f) -> f32 {
  let K = vec3f(0.2627, 0.6780, 0.0593);
  let diff = a - b;
  // GLSL "vec * mat" = rows of the matrix dotted with the vector
  let y = dot(diff.rgb, K);
  let cb = dot(diff.rgb, vec3f(-0.5 * K.r / (1.0 - K.b), -0.5 * K.g / (1.0 - K.b), 0.5));
  let cr = dot(diff.rgb, vec3f(0.5, -0.5 * K.g / (1.0 - K.r), -0.5 * K.b / (1.0 - K.r)));
  let d = y * y + cb * cb + cr * cr;
  return sqrt(a.a * b.a * d + diff.a * diff.a);
}
fn Eq(a: vec4f, b: vec4f) -> bool { return DistYCbCr(a, b) < EQUAL_TOL; }
fn rd(x: i32, y: i32) -> vec4f { return textureLoad(srcTex, vec2i(clamp(x, 0, params.width - 1), clamp(y, 0, params.height - 1)), 0); }
fn ru(x: i32, y: i32) -> u32 { return pack4x8unorm(rd(x, y)); }
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let x = i32(gid.x); let y = i32(gid.y);
  if (x >= params.width || y >= params.height) { return; }
  // 3x3 ring: 0 centre, 1 right, 2 bottom-right, 3 bottom, 4 bottom-left, 5 left, 6 top-left, 7 top, 8 top-right
  var v: array<u32, 9>;
  v[0] = ru(x, y); v[1] = ru(x + 1, y); v[2] = ru(x + 1, y + 1); v[3] = ru(x, y + 1); v[4] = ru(x - 1, y + 1);
  v[5] = ru(x - 1, y); v[6] = ru(x - 1, y - 1); v[7] = ru(x, y - 1); v[8] = ru(x + 1, y - 1);
  var s: array<vec4f, 25>;
  for (var i = 0; i < 9; i++) { s[i] = unpack4x8unorm(v[i]); }
  s[21] = rd(x - 1, y - 2); s[22] = rd(x, y - 2); s[23] = rd(x + 1, y - 2);
  s[15] = rd(x - 1, y + 2); s[14] = rd(x, y + 2); s[13] = rd(x + 1, y + 2);
  s[19] = rd(x - 2, y - 1); s[18] = rd(x - 2, y); s[17] = rd(x - 2, y + 1);
  s[9] = rd(x + 2, y - 1); s[10] = rd(x + 2, y); s[11] = rd(x + 2, y + 1);
  var br = vec4i(0);
  // corner (1,1)
  if (!((v[0] == v[1] && v[3] == v[2]) || (v[0] == v[3] && v[1] == v[2]))) {
    let a = DistYCbCr(s[4], s[0]) + DistYCbCr(s[0], s[8]) + DistYCbCr(s[14], s[2]) + DistYCbCr(s[2], s[10]) + 4.0 * DistYCbCr(s[3], s[1]);
    let b = DistYCbCr(s[5], s[3]) + DistYCbCr(s[3], s[13]) + DistYCbCr(s[7], s[1]) + DistYCbCr(s[1], s[11]) + 4.0 * DistYCbCr(s[0], s[2]);
    br[2] = select(0, select(1, 2, DOMINANT * a < b), a < b && v[0] != v[1] && v[0] != v[3]);
  }
  // corner (0,1)
  if (!((v[5] == v[0] && v[4] == v[3]) || (v[5] == v[4] && v[0] == v[3]))) {
    let a = DistYCbCr(s[17], s[5]) + DistYCbCr(s[5], s[7]) + DistYCbCr(s[15], s[3]) + DistYCbCr(s[3], s[1]) + 4.0 * DistYCbCr(s[4], s[0]);
    let b = DistYCbCr(s[18], s[4]) + DistYCbCr(s[4], s[14]) + DistYCbCr(s[6], s[0]) + DistYCbCr(s[0], s[2]) + 4.0 * DistYCbCr(s[5], s[3]);
    br[3] = select(0, select(1, 2, DOMINANT * b < a), a > b && v[0] != v[5] && v[0] != v[3]);
  }
  // corner (1,0)
  if (!((v[7] == v[8] && v[0] == v[1]) || (v[7] == v[0] && v[8] == v[1]))) {
    let a = DistYCbCr(s[5], s[7]) + DistYCbCr(s[7], s[23]) + DistYCbCr(s[3], s[1]) + DistYCbCr(s[1], s[9]) + 4.0 * DistYCbCr(s[0], s[8]);
    let b = DistYCbCr(s[6], s[0]) + DistYCbCr(s[0], s[2]) + DistYCbCr(s[22], s[8]) + DistYCbCr(s[8], s[10]) + 4.0 * DistYCbCr(s[7], s[1]);
    br[1] = select(0, select(1, 2, DOMINANT * b < a), a > b && v[0] != v[7] && v[0] != v[1]);
  }
  // corner (0,0)
  if (!((v[6] == v[7] && v[5] == v[0]) || (v[6] == v[5] && v[7] == v[0]))) {
    let a = DistYCbCr(s[18], s[6]) + DistYCbCr(s[6], s[22]) + DistYCbCr(s[4], s[0]) + DistYCbCr(s[0], s[8]) + 4.0 * DistYCbCr(s[5], s[7]);
    let b = DistYCbCr(s[19], s[5]) + DistYCbCr(s[5], s[3]) + DistYCbCr(s[21], s[7]) + DistYCbCr(s[7], s[1]) + 4.0 * DistYCbCr(s[6], s[0]);
    br[0] = select(0, select(1, 2, DOMINANT * a < b), a < b && v[0] != v[5] && v[0] != v[7]);
  }
  var dst: array<vec4f, 16>;
  for (var i = 0; i < 16; i++) { dst[i] = s[0]; }
  if (any(br != vec4i(0))) {
  {
    let d1 = DistYCbCr(s[1], s[4]); let d2 = DistYCbCr(s[3], s[8]);
    let shallow = (STEEP * d1 <= d2) && (v[0] != v[4]) && (v[5] != v[4]);
    let steep = (STEEP * d2 <= d1) && (v[0] != v[8]) && (v[7] != v[8]);
    let need = br[2] != 0;
    let line = br[2] >= 2 || !((br[1] != 0 && !Eq(s[0], s[4])) || (br[3] != 0 && !Eq(s[0], s[8])) ||
      (Eq(s[4], s[3]) && Eq(s[3], s[2]) && Eq(s[2], s[1]) && Eq(s[1], s[8]) && !Eq(s[0], s[2])));
    let bp = select(s[3], s[1], DistYCbCr(s[0], s[1]) <= DistYCbCr(s[0], s[3]));
    let nl = need && line;
    dst[2] = mix(dst[2], bp, select(0.0, select(select(0.0, 0.25, steep), select(0.25, 1.0 / 3.0, steep), shallow), nl));
    dst[9] = mix(dst[9], bp, select(0.0, 0.25, nl && steep));
    dst[10] = mix(dst[10], bp, select(0.0, 0.75, nl && steep));
    dst[11] = mix(dst[11], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, shallow), 1.0, steep), line), need));
    dst[12] = mix(dst[12], bp, select(0.0, select(0.6848532563, 1.0, line), need));
    dst[13] = mix(dst[13], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, steep), 1.0, shallow), line), need));
    dst[14] = mix(dst[14], bp, select(0.0, 0.75, nl && shallow));
    dst[15] = mix(dst[15], bp, select(0.0, 0.25, nl && shallow));
  }
  {
    let d1 = DistYCbCr(s[7], s[2]); let d2 = DistYCbCr(s[1], s[6]);
    let shallow = (STEEP * d1 <= d2) && (v[0] != v[2]) && (v[3] != v[2]);
    let steep = (STEEP * d2 <= d1) && (v[0] != v[6]) && (v[5] != v[6]);
    let need = br[1] != 0;
    let line = br[1] >= 2 || !((br[0] != 0 && !Eq(s[0], s[2])) || (br[2] != 0 && !Eq(s[0], s[6])) ||
      (Eq(s[2], s[1]) && Eq(s[1], s[8]) && Eq(s[8], s[7]) && Eq(s[7], s[6]) && !Eq(s[0], s[8])));
    let bp = select(s[1], s[7], DistYCbCr(s[0], s[7]) <= DistYCbCr(s[0], s[1]));
    let nl = need && line;
    dst[1] = mix(dst[1], bp, select(0.0, select(select(0.0, 0.25, steep), select(0.25, 1.0 / 3.0, steep), shallow), nl));
    dst[6] = mix(dst[6], bp, select(0.0, 0.25, nl && steep));
    dst[7] = mix(dst[7], bp, select(0.0, 0.75, nl && steep));
    dst[8] = mix(dst[8], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, shallow), 1.0, steep), line), need));
    dst[9] = mix(dst[9], bp, select(0.0, select(0.6848532563, 1.0, line), need));
    dst[10] = mix(dst[10], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, steep), 1.0, shallow), line), need));
    dst[11] = mix(dst[11], bp, select(0.0, 0.75, nl && shallow));
    dst[12] = mix(dst[12], bp, select(0.0, 0.25, nl && shallow));
  }
  {
    let d1 = DistYCbCr(s[5], s[8]); let d2 = DistYCbCr(s[7], s[4]);
    let shallow = (STEEP * d1 <= d2) && (v[0] != v[8]) && (v[1] != v[8]);
    let steep = (STEEP * d2 <= d1) && (v[0] != v[4]) && (v[3] != v[4]);
    let need = br[0] != 0;
    let line = br[0] >= 2 || !((br[3] != 0 && !Eq(s[0], s[8])) || (br[1] != 0 && !Eq(s[0], s[4])) ||
      (Eq(s[8], s[7]) && Eq(s[7], s[6]) && Eq(s[6], s[5]) && Eq(s[5], s[4]) && !Eq(s[0], s[6])));
    let bp = select(s[7], s[5], DistYCbCr(s[0], s[5]) <= DistYCbCr(s[0], s[7]));
    let nl = need && line;
    dst[0] = mix(dst[0], bp, select(0.0, select(select(0.0, 0.25, steep), select(0.25, 1.0 / 3.0, steep), shallow), nl));
    dst[15] = mix(dst[15], bp, select(0.0, 0.25, nl && steep));
    dst[4] = mix(dst[4], bp, select(0.0, 0.75, nl && steep));
    dst[5] = mix(dst[5], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, shallow), 1.0, steep), line), need));
    dst[6] = mix(dst[6], bp, select(0.0, select(0.6848532563, 1.0, line), need));
    dst[7] = mix(dst[7], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, steep), 1.0, shallow), line), need));
    dst[8] = mix(dst[8], bp, select(0.0, 0.75, nl && shallow));
    dst[9] = mix(dst[9], bp, select(0.0, 0.25, nl && shallow));
  }
  {
    let d1 = DistYCbCr(s[3], s[6]); let d2 = DistYCbCr(s[5], s[2]);
    let shallow = (STEEP * d1 <= d2) && (v[0] != v[6]) && (v[7] != v[6]);
    let steep = (STEEP * d2 <= d1) && (v[0] != v[2]) && (v[1] != v[2]);
    let need = br[3] != 0;
    let line = br[3] >= 2 || !((br[2] != 0 && !Eq(s[0], s[6])) || (br[0] != 0 && !Eq(s[0], s[2])) ||
      (Eq(s[6], s[5]) && Eq(s[5], s[4]) && Eq(s[4], s[3]) && Eq(s[3], s[2]) && !Eq(s[0], s[4])));
    let bp = select(s[5], s[3], DistYCbCr(s[0], s[3]) <= DistYCbCr(s[0], s[5]));
    let nl = need && line;
    dst[3] = mix(dst[3], bp, select(0.0, select(select(0.0, 0.25, steep), select(0.25, 1.0 / 3.0, steep), shallow), nl));
    dst[12] = mix(dst[12], bp, select(0.0, 0.25, nl && steep));
    dst[13] = mix(dst[13], bp, select(0.0, 0.75, nl && steep));
    dst[14] = mix(dst[14], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, shallow), 1.0, steep), line), need));
    dst[15] = mix(dst[15], bp, select(0.0, select(0.6848532563, 1.0, line), need));
    dst[4] = mix(dst[4], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, steep), 1.0, shallow), line), need));
    dst[5] = mix(dst[5], bp, select(0.0, 0.75, nl && shallow));
    dst[6] = mix(dst[6], bp, select(0.0, 0.25, nl && shallow));
  }
  }
  // output 4x4 ring: 06 07 08 09 / 05 00 01 10 / 04 03 02 11 / 15 14 13 12
  let o = vec2i(x, y) * 2;
  textureStore(dstTex, o, (dst[6] + dst[7] + dst[5] + dst[0]) * 0.25);
  textureStore(dstTex, o + vec2i(1, 0), (dst[8] + dst[9] + dst[1] + dst[10]) * 0.25);
  textureStore(dstTex, o + vec2i(0, 1), (dst[4] + dst[3] + dst[15] + dst[14]) * 0.25);
  textureStore(dstTex, o + vec2i(1, 1), (dst[2] + dst[11] + dst[13] + dst[12]) * 0.25);
}`;
const XBRZ4 = /* wgsl */`
struct P { width: i32, height: i32 };
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var dstTex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> params: P;
const EQUAL_TOL: f32 = 30.0 / 255.0;
const STEEP: f32 = 2.2;
const DOMINANT: f32 = 3.6;
fn DistYCbCr(a: vec4f, b: vec4f) -> f32 {
  let K = vec3f(0.2627, 0.6780, 0.0593);
  let diff = a - b;
  // GLSL "vec * mat" = rows of the matrix dotted with the vector
  let y = dot(diff.rgb, K);
  let cb = dot(diff.rgb, vec3f(-0.5 * K.r / (1.0 - K.b), -0.5 * K.g / (1.0 - K.b), 0.5));
  let cr = dot(diff.rgb, vec3f(0.5, -0.5 * K.g / (1.0 - K.r), -0.5 * K.b / (1.0 - K.r)));
  let d = y * y + cb * cb + cr * cr;
  return sqrt(a.a * b.a * d + diff.a * diff.a);
}
fn Eq(a: vec4f, b: vec4f) -> bool { return DistYCbCr(a, b) < EQUAL_TOL; }
fn rd(x: i32, y: i32) -> vec4f { return textureLoad(srcTex, vec2i(clamp(x, 0, params.width - 1), clamp(y, 0, params.height - 1)), 0); }
fn ru(x: i32, y: i32) -> u32 { return pack4x8unorm(rd(x, y)); }
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let x = i32(gid.x); let y = i32(gid.y);
  if (x >= params.width || y >= params.height) { return; }
  // 3x3 ring: 0 centre, 1 right, 2 bottom-right, 3 bottom, 4 bottom-left, 5 left, 6 top-left, 7 top, 8 top-right
  var v: array<u32, 9>;
  v[0] = ru(x, y); v[1] = ru(x + 1, y); v[2] = ru(x + 1, y + 1); v[3] = ru(x, y + 1); v[4] = ru(x - 1, y + 1);
  v[5] = ru(x - 1, y); v[6] = ru(x - 1, y - 1); v[7] = ru(x, y - 1); v[8] = ru(x + 1, y - 1);
  var s: array<vec4f, 25>;
  for (var i = 0; i < 9; i++) { s[i] = unpack4x8unorm(v[i]); }
  s[21] = rd(x - 1, y - 2); s[22] = rd(x, y - 2); s[23] = rd(x + 1, y - 2);
  s[15] = rd(x - 1, y + 2); s[14] = rd(x, y + 2); s[13] = rd(x + 1, y + 2);
  s[19] = rd(x - 2, y - 1); s[18] = rd(x - 2, y); s[17] = rd(x - 2, y + 1);
  s[9] = rd(x + 2, y - 1); s[10] = rd(x + 2, y); s[11] = rd(x + 2, y + 1);
  var br = vec4i(0);
  // corner (1,1)
  if (!((v[0] == v[1] && v[3] == v[2]) || (v[0] == v[3] && v[1] == v[2]))) {
    let a = DistYCbCr(s[4], s[0]) + DistYCbCr(s[0], s[8]) + DistYCbCr(s[14], s[2]) + DistYCbCr(s[2], s[10]) + 4.0 * DistYCbCr(s[3], s[1]);
    let b = DistYCbCr(s[5], s[3]) + DistYCbCr(s[3], s[13]) + DistYCbCr(s[7], s[1]) + DistYCbCr(s[1], s[11]) + 4.0 * DistYCbCr(s[0], s[2]);
    br[2] = select(0, select(1, 2, DOMINANT * a < b), a < b && v[0] != v[1] && v[0] != v[3]);
  }
  // corner (0,1)
  if (!((v[5] == v[0] && v[4] == v[3]) || (v[5] == v[4] && v[0] == v[3]))) {
    let a = DistYCbCr(s[17], s[5]) + DistYCbCr(s[5], s[7]) + DistYCbCr(s[15], s[3]) + DistYCbCr(s[3], s[1]) + 4.0 * DistYCbCr(s[4], s[0]);
    let b = DistYCbCr(s[18], s[4]) + DistYCbCr(s[4], s[14]) + DistYCbCr(s[6], s[0]) + DistYCbCr(s[0], s[2]) + 4.0 * DistYCbCr(s[5], s[3]);
    br[3] = select(0, select(1, 2, DOMINANT * b < a), a > b && v[0] != v[5] && v[0] != v[3]);
  }
  // corner (1,0)
  if (!((v[7] == v[8] && v[0] == v[1]) || (v[7] == v[0] && v[8] == v[1]))) {
    let a = DistYCbCr(s[5], s[7]) + DistYCbCr(s[7], s[23]) + DistYCbCr(s[3], s[1]) + DistYCbCr(s[1], s[9]) + 4.0 * DistYCbCr(s[0], s[8]);
    let b = DistYCbCr(s[6], s[0]) + DistYCbCr(s[0], s[2]) + DistYCbCr(s[22], s[8]) + DistYCbCr(s[8], s[10]) + 4.0 * DistYCbCr(s[7], s[1]);
    br[1] = select(0, select(1, 2, DOMINANT * b < a), a > b && v[0] != v[7] && v[0] != v[1]);
  }
  // corner (0,0)
  if (!((v[6] == v[7] && v[5] == v[0]) || (v[6] == v[5] && v[7] == v[0]))) {
    let a = DistYCbCr(s[18], s[6]) + DistYCbCr(s[6], s[22]) + DistYCbCr(s[4], s[0]) + DistYCbCr(s[0], s[8]) + 4.0 * DistYCbCr(s[5], s[7]);
    let b = DistYCbCr(s[19], s[5]) + DistYCbCr(s[5], s[3]) + DistYCbCr(s[21], s[7]) + DistYCbCr(s[7], s[1]) + 4.0 * DistYCbCr(s[6], s[0]);
    br[0] = select(0, select(1, 2, DOMINANT * a < b), a < b && v[0] != v[5] && v[0] != v[7]);
  }
  var dst: array<vec4f, 16>;
  for (var i = 0; i < 16; i++) { dst[i] = s[0]; }
  if (any(br != vec4i(0))) {
  {
    let d1 = DistYCbCr(s[1], s[4]); let d2 = DistYCbCr(s[3], s[8]);
    let shallow = (STEEP * d1 <= d2) && (v[0] != v[4]) && (v[5] != v[4]);
    let steep = (STEEP * d2 <= d1) && (v[0] != v[8]) && (v[7] != v[8]);
    let need = br[2] != 0;
    let line = br[2] >= 2 || !((br[1] != 0 && !Eq(s[0], s[4])) || (br[3] != 0 && !Eq(s[0], s[8])) ||
      (Eq(s[4], s[3]) && Eq(s[3], s[2]) && Eq(s[2], s[1]) && Eq(s[1], s[8]) && !Eq(s[0], s[2])));
    let bp = select(s[3], s[1], DistYCbCr(s[0], s[1]) <= DistYCbCr(s[0], s[3]));
    let nl = need && line;
    dst[2] = mix(dst[2], bp, select(0.0, select(select(0.0, 0.25, steep), select(0.25, 1.0 / 3.0, steep), shallow), nl));
    dst[9] = mix(dst[9], bp, select(0.0, 0.25, nl && steep));
    dst[10] = mix(dst[10], bp, select(0.0, 0.75, nl && steep));
    dst[11] = mix(dst[11], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, shallow), 1.0, steep), line), need));
    dst[12] = mix(dst[12], bp, select(0.0, select(0.6848532563, 1.0, line), need));
    dst[13] = mix(dst[13], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, steep), 1.0, shallow), line), need));
    dst[14] = mix(dst[14], bp, select(0.0, 0.75, nl && shallow));
    dst[15] = mix(dst[15], bp, select(0.0, 0.25, nl && shallow));
  }
  {
    let d1 = DistYCbCr(s[7], s[2]); let d2 = DistYCbCr(s[1], s[6]);
    let shallow = (STEEP * d1 <= d2) && (v[0] != v[2]) && (v[3] != v[2]);
    let steep = (STEEP * d2 <= d1) && (v[0] != v[6]) && (v[5] != v[6]);
    let need = br[1] != 0;
    let line = br[1] >= 2 || !((br[0] != 0 && !Eq(s[0], s[2])) || (br[2] != 0 && !Eq(s[0], s[6])) ||
      (Eq(s[2], s[1]) && Eq(s[1], s[8]) && Eq(s[8], s[7]) && Eq(s[7], s[6]) && !Eq(s[0], s[8])));
    let bp = select(s[1], s[7], DistYCbCr(s[0], s[7]) <= DistYCbCr(s[0], s[1]));
    let nl = need && line;
    dst[1] = mix(dst[1], bp, select(0.0, select(select(0.0, 0.25, steep), select(0.25, 1.0 / 3.0, steep), shallow), nl));
    dst[6] = mix(dst[6], bp, select(0.0, 0.25, nl && steep));
    dst[7] = mix(dst[7], bp, select(0.0, 0.75, nl && steep));
    dst[8] = mix(dst[8], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, shallow), 1.0, steep), line), need));
    dst[9] = mix(dst[9], bp, select(0.0, select(0.6848532563, 1.0, line), need));
    dst[10] = mix(dst[10], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, steep), 1.0, shallow), line), need));
    dst[11] = mix(dst[11], bp, select(0.0, 0.75, nl && shallow));
    dst[12] = mix(dst[12], bp, select(0.0, 0.25, nl && shallow));
  }
  {
    let d1 = DistYCbCr(s[5], s[8]); let d2 = DistYCbCr(s[7], s[4]);
    let shallow = (STEEP * d1 <= d2) && (v[0] != v[8]) && (v[1] != v[8]);
    let steep = (STEEP * d2 <= d1) && (v[0] != v[4]) && (v[3] != v[4]);
    let need = br[0] != 0;
    let line = br[0] >= 2 || !((br[3] != 0 && !Eq(s[0], s[8])) || (br[1] != 0 && !Eq(s[0], s[4])) ||
      (Eq(s[8], s[7]) && Eq(s[7], s[6]) && Eq(s[6], s[5]) && Eq(s[5], s[4]) && !Eq(s[0], s[6])));
    let bp = select(s[7], s[5], DistYCbCr(s[0], s[5]) <= DistYCbCr(s[0], s[7]));
    let nl = need && line;
    dst[0] = mix(dst[0], bp, select(0.0, select(select(0.0, 0.25, steep), select(0.25, 1.0 / 3.0, steep), shallow), nl));
    dst[15] = mix(dst[15], bp, select(0.0, 0.25, nl && steep));
    dst[4] = mix(dst[4], bp, select(0.0, 0.75, nl && steep));
    dst[5] = mix(dst[5], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, shallow), 1.0, steep), line), need));
    dst[6] = mix(dst[6], bp, select(0.0, select(0.6848532563, 1.0, line), need));
    dst[7] = mix(dst[7], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, steep), 1.0, shallow), line), need));
    dst[8] = mix(dst[8], bp, select(0.0, 0.75, nl && shallow));
    dst[9] = mix(dst[9], bp, select(0.0, 0.25, nl && shallow));
  }
  {
    let d1 = DistYCbCr(s[3], s[6]); let d2 = DistYCbCr(s[5], s[2]);
    let shallow = (STEEP * d1 <= d2) && (v[0] != v[6]) && (v[7] != v[6]);
    let steep = (STEEP * d2 <= d1) && (v[0] != v[2]) && (v[1] != v[2]);
    let need = br[3] != 0;
    let line = br[3] >= 2 || !((br[2] != 0 && !Eq(s[0], s[6])) || (br[0] != 0 && !Eq(s[0], s[2])) ||
      (Eq(s[6], s[5]) && Eq(s[5], s[4]) && Eq(s[4], s[3]) && Eq(s[3], s[2]) && !Eq(s[0], s[4])));
    let bp = select(s[5], s[3], DistYCbCr(s[0], s[3]) <= DistYCbCr(s[0], s[5]));
    let nl = need && line;
    dst[3] = mix(dst[3], bp, select(0.0, select(select(0.0, 0.25, steep), select(0.25, 1.0 / 3.0, steep), shallow), nl));
    dst[12] = mix(dst[12], bp, select(0.0, 0.25, nl && steep));
    dst[13] = mix(dst[13], bp, select(0.0, 0.75, nl && steep));
    dst[14] = mix(dst[14], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, shallow), 1.0, steep), line), need));
    dst[15] = mix(dst[15], bp, select(0.0, select(0.6848532563, 1.0, line), need));
    dst[4] = mix(dst[4], bp, select(0.0, select(0.08677704501, select(select(0.5, 0.75, steep), 1.0, shallow), line), need));
    dst[5] = mix(dst[5], bp, select(0.0, 0.75, nl && shallow));
    dst[6] = mix(dst[6], bp, select(0.0, 0.25, nl && shallow));
  }
  }
  let o = vec2i(x, y) * 4;
  let m = array<i32, 16>(6, 7, 8, 9, 5, 0, 1, 10, 4, 3, 2, 11, 15, 14, 13, 12);
  for (var i = 0; i < 16; i++) { textureStore(dstTex, o + vec2i(i % 4, i / 4), dst[m[i]]); }
}`;
const XBRZ_SRC = (f) => f === 4 ? XBRZ4 : XBRZ2;
