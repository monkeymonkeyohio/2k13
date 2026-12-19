// WebGPU renderer for the PSP GE command stream produced by gpu.cpp (hardware path).
// Render targets persist across frames, one per VRAM framebuffer address, like real VRAM.
const HC_TARGET = 1, HC_DRAW = 2, HC_TEXUP = 3, HC_TEXFREE = 4, HC_BLIT = 5, HC_TEXREPL = 6;
const VERT_FLOATS = 12;
const SLOT_WORDS = 20;
const MAX_SPANS = 128;   // timed command encoders per presented frame   // HwSlot in gpu.cpp
const XF_BYTES = 54 * 16;
const BONE_BYTES = 24 * 16;   // one bone block (8 bones x 3 rows)   // one transform state block

const SHADER = /* wgsl */`diagnostic(off, derivative_uniformity);
struct Draw { flags: u32, aref: u32, fogc: u32, tenv: u32, uvs: vec4f };
@group(0) @binding(0) var<storage, read> draws: array<Draw>;
@group(1) @binding(0) var tex: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) col: vec4f, @location(2) fog: f32, @location(3) @interpolate(flat) di: u32, @location(4) @interpolate(flat) fcol: vec4f };
@group(0) @binding(1) var<storage, read> xf: array<vec4f>;
@group(0) @binding(2) var<storage, read> bones: array<vec4f>;
fn unpack4(c: u32) -> vec4f { return vec4f(f32(c & 255u), f32((c >> 8u) & 255u), f32((c >> 16u) & 255u), f32(c >> 24u)) / 255.0; }
fn spow(x: f32, e: f32) -> f32 { if (x <= 0.0) { return select(0.0, 1.0, e == 0.0); } return pow(x, e); }
// Vertices with a state index (sid) are transformed and lit here, as the PSP's GE does;
// the others arrive already in clip space. State block layout (vec4s): 0-3 MVP columns, 4-6 world rows,
// 7 model-view row z, 8-9 viewport, 10 UV scale/offset, 11 flags/nlights/spec power/fog end,
// 12 fog slope/ambient light alpha/material alpha, 13 emissive, 14 ambient light, 15-17 material
// ambient/diffuse/specular, 50-52 texture matrix rows, 53 texgen mode/source, 18+ 8 per light: type/comp/cutoff/exponent, dir, pos, spot dir, atten, amb, dif, spc;
// Skinning (flags bit 7, weight count bits 8-11, bit 12: 8-bit weights) uses the bone block in sid's high 16 bits.
@group(0) @binding(3) var<storage, read> dv: array<u32>;    // CPU-decoded vertices, 12 words each
@group(0) @binding(4) var<storage, read> raw: array<u32>;   // the game's raw vertex bytes
@group(0) @binding(5) var<storage, read> rvt: array<vec4u>; // per raw draw: byte offset, format, offsets, state
fn rb8(o: u32) -> u32 { return (raw[o >> 2u] >> ((o & 3u) * 8u)) & 255u; }
fn rb16(o: u32) -> u32 { return (raw[o >> 2u] >> ((o & 2u) * 8u)) & 65535u; }
fn sx8(x: u32) -> f32 { return f32(bitcast<i32>(x << 24u) >> 24u); }
fn sx16(x: u32) -> f32 { return f32(bitcast<i32>(x << 16u) >> 16u); }
fn csize(t: u32) -> u32 { return select(select(4u, 2u, t == 2u), 1u, t == 1u); }
// one vertex component: t = 1 (8-bit), 2 (16-bit), else float; fixed-point scaling as the PSP does
fn rcomp(o: u32, t: u32, sgn: bool) -> f32 {
  if (t == 1u) { let x = rb8(o); return select(f32(x) / 128.0, sx8(x) / 127.0, sgn); }
  if (t == 2u) { let x = rb16(o); return select(f32(x) / 32768.0, sx16(x) / 32767.0, sgn); }
  return bitcast<f32>(raw[o >> 2u]);
}
fn rcolor(o: u32, t: u32) -> vec4f {
  if (t == 7u) { return unpack4(raw[o >> 2u]); }
  let c = rb16(o);
  if (t == 4u) { return vec4f(f32(c & 31u) / 31.0, f32((c >> 5u) & 63u) / 63.0, f32((c >> 11u) & 31u) / 31.0, 1.0); }
  if (t == 5u) { return vec4f(f32(c & 31u) / 31.0, f32((c >> 5u) & 31u) / 31.0, f32((c >> 10u) & 31u) / 31.0, f32(c >> 15u)); }
  return vec4f(f32(c & 15u), f32((c >> 4u) & 15u), f32((c >> 8u) & 15u), f32(c >> 12u)) / 15.0;
}
// Vertex index: top bit set = a vertex the CPU already decoded and transformed (dv); otherwise
// (raw draw << 16) | vertex: the game's own vertex, decoded, skinned, transformed and lit here.
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) di: u32) -> VOut {
  var o: VOut; o.di = di;
  if ((vi & 0x80000000u) != 0u) {
    let q = (vi & 0x7FFFFFFFu) * 12u;
    let c = vec4f(bitcast<f32>(dv[q + 6u]), bitcast<f32>(dv[q + 7u]), bitcast<f32>(dv[q + 8u]), bitcast<f32>(dv[q + 9u]));
    o.pos = vec4f(bitcast<f32>(dv[q]), bitcast<f32>(dv[q + 1u]), bitcast<f32>(dv[q + 2u]), bitcast<f32>(dv[q + 3u]));
    o.uv = vec2f(bitcast<f32>(dv[q + 4u]), bitcast<f32>(dv[q + 5u])); o.col = c; o.fcol = c; o.fog = bitcast<f32>(dv[q + 10u]);
  } else {
    let d = rvt[vi >> 16u];
    let fm = d.y; let offs = d.z; let sid = d.w;
    let tct = (fm >> 8u) & 3u; let colt = (fm >> 10u) & 7u; let nrmt = (fm >> 13u) & 3u; let post = (fm >> 15u) & 3u; let wtt = (fm >> 17u) & 3u;
    let vo = d.x + (vi & 0xFFFFu) * (fm & 255u);
    var uv = vec2f(0.0);
    if (tct != 0u) { let o0 = vo + (offs & 255u); uv = vec2f(rcomp(o0, tct, false), rcomp(o0 + csize(tct), tct, false)); }
    let op = vo + (offs >> 24u); let ps = csize(post);
    let p3 = vec3f(rcomp(op, post, true), rcomp(op + ps, post, true), rcomp(op + 2u * ps, post, true));
    var c3 = vec3f(0.0);
    if (nrmt != 0u) { let on = vo + ((offs >> 16u) & 255u); let ns = csize(nrmt); c3 = vec3f(rcomp(on, nrmt, true), rcomp(on + ns, nrmt, true), rcomp(on + 2u * ns, nrmt, true)); }
    var vc = vec4f(1.0);
    if (colt >= 4u) { vc = rcolor(vo + ((offs >> 8u) & 255u), colt); }
    let b = ((sid & 0xFFFFu) - 1u) * 54u;
    let bb = (sid >> 16u) * 24u;   // bone block (index 1-based: bb - 24 is its start)
    let fl0 = bitcast<u32>(xf[b + 11u].x);
    var pos = vec4f(p3, 1.0);
    var nrm = c3;
    if ((fl0 & 128u) != 0u) {   // skinning: blend the bone matrices (vec4s 50+) by the vertex weights
      let wc = (fl0 >> 8u) & 15u; let ws = csize(wtt);
      var r0 = vec4f(0.0); var r1 = vec4f(0.0); var r2 = vec4f(0.0);
      for (var k = 0u; k < wc; k++) {
        let w = rcomp(vo + k * ws, wtt, false);   // weights come first in a vertex
        let q = bb - 24u + k * 3u;
        r0 += bones[q] * w; r1 += bones[q + 1u] * w; r2 += bones[q + 2u] * w;
      }
      pos = vec4f(dot(r0, pos), dot(r1, pos), dot(r2, pos), 1.0);
      nrm = vec3f(dot(r0.xyz, c3), dot(r1.xyz, c3), dot(r2.xyz, c3));
    }
    let clip = xf[b] * pos.x + xf[b + 1u] * pos.y + xf[b + 2u] * pos.z + xf[b + 3u];
    let s0 = xf[b + 8u]; let s1 = xf[b + 9u];
    let px = clip.x * s0.x + s1.x * clip.w; let py = clip.y * s0.y + s1.y * clip.w; let pz = clip.z * s0.z + s1.z * clip.w;
    o.pos = vec4f(px * s0.w - clip.w, clip.w - py * s1.w, pz * (1.0 / 65535.0), clip.w);
    let uvt = xf[b + 10u]; o.uv = uv * uvt.xy + uvt.zw;
    let tg = xf[b + 53u];   // texture coordinate generation: x = mode, y = source
    if (tg.x == 1.0) {   // texture matrix applied to position, UV, normalized normal or normal
      var tin = pos.xyz;
      if (tg.y == 1.0) { tin = vec3f(uv, 0.0); }
      else if (tg.y >= 2.0) { let l = length(nrm); tin = select(vec3f(0.0), nrm / select(1.0, l, tg.y == 2.0), l > 0.0); }
      let t4 = vec4f(tin, 1.0);
      let tz = dot(xf[b + 52u], t4);
      let tq = select(tz, 1.0, tz == 0.0);
      o.uv = vec2f(dot(xf[b + 50u], t4), dot(xf[b + 51u], t4)) / tq;
    } else if (tg.x >= 2.0) { o.uv = uv; }
    let m = xf[b + 11u]; let m2 = xf[b + 12u];
    let flags = bitcast<u32>(m.x);
    let hasCol = (flags & 4u) != 0u;
    let matAmb = vec4f(xf[b + 15u].rgb, m2.z);
    var col = select(matAmb, vc, hasCol);
    if ((flags & 1u) != 0u) {
      let mode = (flags >> 4u) & 7u;
      let ambm = select(matAmb, vc, hasCol && (mode & 1u) != 0u);
      let difm = select(xf[b + 16u].rgb, vc.rgb, hasCol && (mode & 2u) != 0u);
      let spcm = select(xf[b + 17u].rgb, vc.rgb, hasCol && (mode & 4u) != 0u);
      var outc = xf[b + 13u].rgb + xf[b + 14u].rgb * ambm.rgb;
      let wp = vec3f(dot(xf[b + 4u], pos), dot(xf[b + 5u], pos), dot(xf[b + 6u], pos));
      let wn = vec3f(dot(xf[b + 4u].xyz, nrm), dot(xf[b + 5u].xyz, nrm), dot(xf[b + 6u].xyz, nrm));
      let nl = length(wn);
      var n = vec3f(0.0, 0.0, 1.0);
      if (nl > 0.0) { n = wn / nl; }
      if ((flags & 8u) != 0u) { n = -n; }
      let nlights = u32(m.y); let sp = m.z;
      for (var li = 0u; li < nlights; li++) {
        let q = b + 18u + li * 8u;
        let h = xf[q]; let ty = u32(h.x); let comp = u32(h.y);
        var ld = xf[q + 1u].xyz; var att = 1.0;
        if (ty != 0u) {
          let d = xf[q + 2u].xyz - wp; let dl = length(d);
          ld = select(vec3f(0.0), d / dl, dl > 0.0);
          let a = xf[q + 4u].xyz; let den = a.x + a.y * dl + a.z * dl * dl;
          att = select(1.0, min(1.0, 1.0 / den), den > 0.0);
          if (ty == 2u) { let cs = -dot(ld, xf[q + 3u].xyz); att *= select(0.0, spow(cs, h.w), cs >= h.z); }
        }
        var ndl = max(0.0, dot(n, ld));
        if (comp == 2u) { ndl = select(0.0, spow(ndl, sp), ndl > 0.0); }
        outc += att * (xf[q + 5u].rgb * ambm.rgb + xf[q + 6u].rgb * difm * ndl);
        if (comp == 1u && ndl > 0.0) {
          let hv = vec3f(ld.x, ld.y, ld.z + 1.0); let hl = length(hv);
          let ndh = select(0.0, max(0.0, dot(n, hv) / hl), hl > 0.0);
          outc += att * xf[q + 7u].rgb * spcm * select(0.0, spow(ndh, sp), ndh > 0.0);
        }
      }
      col = vec4f(min(outc, vec3f(1.0)), ambm.a * m2.y);
    }
    o.col = col; o.fcol = col;
    o.fog = 1.0;
    if ((flags & 2u) != 0u) { o.fog = clamp((m.w + dot(xf[b + 7u], pos)) * m2.x, 0.0, 1.0); }
  }
  // The PSP clamps depth instead of clipping it (only the near plane clips, done on the CPU side):
  // keep z inside [0, w] so WebGPU does not drop geometry beyond the depth range.
  if (o.pos.w > 0.0) { o.pos.z = clamp(o.pos.z, 0.0, o.pos.w); }
  return o;
}
fn unpack(c: u32) -> vec3f { return vec3f(f32(c & 255u), f32((c >> 8u) & 255u), f32((c >> 16u) & 255u)) / 255.0; }
fn shade(i: VOut) -> vec4f {
  let d = draws[i.di];
  var c = clamp(select(i.col, i.fcol, (d.flags & (1u << 15u)) != 0u), vec4f(0.0), vec4f(1.0));   // bit 15: flat shading
  let tuv = i.uv * d.uvs.xy + d.uvs.zw;
  let t = textureSampleGrad(tex, smp, tuv, dpdx(tuv), dpdy(tuv));   // gradients: mipmaps and anisotropic filtering
  if ((d.flags & (1u << 14u)) != 0u) { return c; }               // clear mode
  if ((d.flags & (1u << 10u)) != 0u) {
    let func = d.flags & 7u;
    let ta = select(1.0, t.a, (d.flags & 8u) != 0u);
    if (func == 0u) { c = vec4f(c.rgb * t.rgb, c.a * ta); }                         // modulate
    else if (func == 1u) { c = vec4f(mix(c.rgb, t.rgb, ta), c.a); }                 // decal
    else if (func == 2u) { c = vec4f(mix(c.rgb, unpack(d.tenv), t.rgb), c.a * ta); } // blend
    else if (func == 3u) { c = vec4f(t.rgb, select(c.a, ta, (d.flags & 8u) != 0u)); } // replace
    else { c = vec4f(min(c.rgb + t.rgb, vec3f(1.0)), c.a * ta); }                  // add
    if ((d.flags & 16u) != 0u) { c = vec4f(min(c.rgb * 2.0, vec3f(1.0)), c.a); }
  }
  if ((d.flags & (1u << 9u)) != 0u) { c = vec4f(mix(unpack(d.fogc), c.rgb, clamp(i.fog, 0.0, 1.0)), c.a); }
  if ((d.flags & 32u) != 0u) {
    let f = (d.flags >> 6u) & 7u;
    let mask = (d.aref >> 8u) & 255u;
    let a = u32(round(c.a * 255.0)) & mask;
    let r = (d.aref & 255u) & mask;
    var ok = true;
    if (f == 0u) { ok = false; } else if (f == 2u) { ok = a == r; } else if (f == 3u) { ok = a != r; }
    else if (f == 4u) { ok = a < r; } else if (f == 5u) { ok = a <= r; } else if (f == 6u) { ok = a > r; } else if (f == 7u) { ok = a >= r; }
    if (!ok) { discard; }
  }
  return c;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f { return shade(i); }
struct BOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@group(0) @binding(0) var btex: texture_2d<f32>;
@group(0) @binding(1) var bsmp: sampler;
@group(0) @binding(2) var<uniform> bscale: vec4f;
@vertex fn bvs(@builtin(vertex_index) i: u32) -> BOut {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: BOut; o.pos = vec4f(p[i], 0.0, 1.0); o.uv = vec2f((p[i].x + 1.0) * 0.5, (1.0 - p[i].y) * 0.5) * bscale.xy; return o;
}
@fragment fn bfs(i: BOut) -> @location(0) vec4f { return vec4f(textureSampleLevel(btex, bsmp, i.uv, 0.0).rgb, 1.0); }
`;

const SRC_F = ['dst', 'one-minus-dst', 'src-alpha', 'one-minus-src-alpha', 'dst-alpha', 'one-minus-dst-alpha', 'src-alpha', 'one-minus-src-alpha', 'dst-alpha', 'one-minus-dst-alpha', 'constant'];
const DST_F = ['src', 'one-minus-src', 'src-alpha', 'one-minus-src-alpha', 'dst-alpha', 'one-minus-dst-alpha', 'src-alpha', 'one-minus-src-alpha', 'dst-alpha', 'one-minus-dst-alpha', 'constant'];
const OPS = ['add', 'subtract', 'reverse-subtract', 'min', 'max', 'add'];
const CMP = ['never', 'always', 'equal', 'not-equal', 'less', 'less-equal', 'greater', 'greater-equal'];

import { TextureScaler } from './texscale.js';

// What graphics card this is, and roughly how strong: 'software' (no real GPU), 'low' (older
// integrated or phone GPUs, e.g. Chromebooks), 'mid' (recent integrated), 'high' (discrete, Apple).
export function classifyGpu(adapter) {
  const i = adapter.info || {};
  const vendor = (i.vendor || '').toLowerCase(), arch = (i.architecture || '').toLowerCase();
  const desc = `${i.description || ''} ${i.device || ''}`.trim();
  const all = `${vendor} ${arch} ${desc}`.toLowerCase();
  let tier = 'mid';
  if (i.isFallbackAdapter || adapter.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|software|basic render/.test(all)) tier = 'software';
  else if (vendor === 'intel') tier = /gen-(7|8|9|10|11)\b|gen-9|gen-11/.test(arch) || /uhd|hd graphics/.test(all) && !/xe|arc|iris/.test(all) ? 'low' : 'mid';
  else if (/arm|mali|qualcomm|adreno|imagination|powervr|img-tec|broadcom|mediatek/.test(all)) tier = 'low';
  else if (vendor === 'apple') tier = 'high';
  else if (vendor === 'nvidia') tier = 'high';
  else if (vendor === 'amd') tier = /rdna|gcn/.test(arch) && /radeon\(tm\) graphics|vega \d+ graphics/.test(all) ? 'mid' : 'high';
  const name = desc || [i.vendor, i.architecture].filter(Boolean).join(' ') || 'Unknown GPU';
  // tile-based GPUs (phones, Apple, Mali, Adreno) prefer fewer render-pass restarts
  const tiled = /apple|arm|mali|qualcomm|adreno|imagination|powervr/.test(all);
  return { vendor: i.vendor || '', architecture: i.architecture || '', name, tier, tiled };
}

export class PSPRenderer {
  static async create(canvas, module, opts = {}) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('WebGPU is not available');
    // depth-clip-control lets geometry beyond the depth range through unclipped, as on the PSP
    const unclipped = adapter.features.has('depth-clip-control');
    // timestamp queries measure how long the graphics card itself works on each frame
    const timing = adapter.features.has('timestamp-query');
    const device = await adapter.requestDevice({ requiredFeatures: [...(unclipped ? ['depth-clip-control'] : []), ...(timing ? ['timestamp-query'] : [])] });
    device.lost.then((i) => console.error('[gpu] device lost:', i.reason, i.message));
    let nerr = 0;
    device.addEventListener('uncapturederror', (e) => { (window.__gpuErrs ||= []).length < 20 && window.__gpuErrs.push(e.error.message); if (nerr++ < 10) console.error('[gpu] error:', e.error.message); });
    const r = new PSPRenderer(opts.noCanvas ? null : canvas, module, device, { unclipped, timing });
    r.adapter = adapter; r.gpu = navigator.gpu;   // keep the WebGPU instance alive
    r.gpuInfo = classifyGpu(adapter);
    window.__pspGpuRefs = [navigator.gpu, adapter, device];
    return r;
  }
  constructor(canvas, module, device, opts = {}) {
    this.canvas = canvas; this.m = module; this.dev = device;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    // Tests run without a canvas: in headless Chrome, presenting breaks buffer read-back.
    this.ctx = canvas ? canvas.getContext('webgpu') : null;
    if (this.ctx) this.ctx.configure({ device, format: this.format, alphaMode: 'opaque' });
    this.unclipped = !!opts.unclipped;
    // GPU time: every command encoder (draws, blits, texture scaling, present) is one span, from its
    // first pass starting to its last pass ending; gaps between submissions are not counted
    this.gpuNs = 0; this.gpuTiming = !!opts.timing;
    if (this.gpuTiming) {
      this.qset = device.createQuerySet({ type: 'timestamp', count: MAX_SPANS * 2 });
      this.qresolve = device.createBuffer({ size: MAX_SPANS * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      this.qread = [];   // free read-back buffers
    }
    this.nspan = 0;
    // without unclipped depth, clamp z in the vertex shader instead
    this.shader = device.createShaderModule({ code: this.unclipped ? SHADER.replace('if (o.pos.w > 0.0) { o.pos.z = clamp(o.pos.z, 0.0, o.pos.w); }', '') : SHADER });
    this.drawLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }] });
    this.texLayout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} }] });
    this.layout = device.createPipelineLayout({ bindGroupLayouts: [this.drawLayout, this.texLayout] });
    this.blitLayout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }] });
    this.blitPipe = device.createRenderPipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.blitLayout] }),
      vertex: { module: this.shader, entryPoint: 'bvs' }, fragment: { module: this.shader, entryPoint: 'bfs', targets: [{ format: this.format }] } });
    // the same blit into an rgba8unorm texture: the input of the screen shaders (postfx.js)
    this.blitPipeRGBA = device.createRenderPipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.blitLayout] }),
      vertex: { module: this.shader, entryPoint: 'bvs' }, fragment: { module: this.shader, entryPoint: 'bfs', targets: [{ format: 'rgba8unorm' }] } });
    this.fx = null; this.fxSrc = null;   // screen shaders, set by the page
    this.blitUniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pipes = new Map(); this.samplers = new Map(); this.textures = new Map(); this.bindGroups = new Map(); this.rts = new Map();
    this.dummy = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: this.dummy }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
    this.vbuf = null; this.vcap = 0; this.dbuf = null; this.dcap = 0; this.xbuf = null; this.xcap = 0; this.bbuf = null; this.bcap = 0; this.ibuf = null; this.icap = 0;
    this.slots = module._psp_hw_slots() >>> 2;
    this.nextSeq = 1;
    this.display = null;
    this.stats = { chunks: 0, draws: 0, verts: 0, pageMs: 0, gpuBlocked: 0, ticks: 0 };
    this.vramTex = null;
  }
  sampler(key) {
    let s = this.samplers.get(key);
    if (!s) {
      const aniso = (key & 8) ? Math.max(1, this.aniso | 0) : 1;   // key bit 8: mipmapped, anisotropic
      s = this.dev.createSampler({ addressModeU: (key & 1) ? 'clamp-to-edge' : 'repeat', addressModeV: (key & 2) ? 'clamp-to-edge' : 'repeat',
        magFilter: (key & 4) ? 'linear' : 'nearest', minFilter: (key & 4) ? 'linear' : 'nearest',
        mipmapFilter: (key & 8) ? 'linear' : 'nearest', maxAnisotropy: aniso });
      this.samplers.set(key, s);
    }
    return s;
  }
  pipeline(key) {
    if (this.pipeMsaa !== (this.msaa > 1)) { this.pipes.clear(); this.pipeMsaa = this.msaa > 1; }   // MSAA setting changed
    let p = this.pipes.get(key);
    if (p) return p;
    const blendOn = key & 1, bsrc = (key >> 1) & 15, bdst = (key >> 5) & 15, bop = (key >> 9) & 7;
    const zt = (key >> 12) & 1, zf = (key >> 13) & 7, zw = (key >> 16) & 1, wr = (key >> 17) & 1, wa = (key >> 18) & 1;
    // bits 19-20: resolved fixed factors (0 = constant, 1 = one, 2 = zero) for src / dst
    const sfixMode = (key >> 19) & 3, dfixMode = (key >> 21) & 3;
    const fix = (m) => m === 1 ? 'one' : m === 2 ? 'zero' : 'constant';
    let blend;
    if (blendOn) {
      const op = OPS[bop] || 'add';
      const minmax = op === 'min' || op === 'max';
      blend = { color: { operation: op, srcFactor: minmax ? 'one' : (bsrc === 10 ? fix(sfixMode) : SRC_F[bsrc] || 'one'),
                         dstFactor: minmax ? 'one' : (bdst === 10 ? fix(dfixMode) : DST_F[bdst] || 'zero') },
                alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'zero' } };
    }
    p = this.dev.createRenderPipeline({
      layout: this.layout,
      vertex: { module: this.shader, entryPoint: 'vs' },   // vertices are fetched from storage buffers
      fragment: { module: this.shader, entryPoint: 'fs', targets: [{ format: 'rgba8unorm', blend, writeMask: (wr ? 7 : 0) | (wa ? 8 : 0) }] },
      primitive: this.unclipped ? { topology: 'triangle-list', unclippedDepth: true } : { topology: 'triangle-list' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: !!zw, depthCompare: zt ? CMP[zf] : 'always' },
      multisample: { count: this.msaa > 1 ? 4 : 1 },
    });
    this.pipes.set(key, p);
    return p;
  }
  // Render targets: w/h are the PSP's (logical) size; pw/ph the texture size at the render scale.
  target(addr, w, h) {
    let t = this.rts.get(addr);
    const S = this.renderScale || 1, pw = Math.max(1, Math.round(w * S)), ph = Math.max(1, Math.round(h * S));
    if (t && t.w === w && t.h === h && t.pw === pw && t.ph === ph) return t;
    const old = t;
    t = { addr, w, h, pw, ph, S: pw / w,
      color: this.dev.createTexture({ size: [pw, ph], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST }),
      depth: this.dev.createTexture({ size: [pw, ph], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT }) };
    t.view = t.color.createView(); t.dview = t.depth.createView();
    t.fresh = true;
    if (old) {
      if (old.w === w && old.h === h) { this.drawScaled(old.view, t, 0, 0, w, h); t.fresh = false; }   // render scale changed: keep the picture
      this.pendingDestroy.push(old.color, old.depth); if (old.msColor) this.pendingDestroy.push(old.msColor, old.msDepth); this.dropBindGroups('rt' + addr);
    }
    this.rts.set(addr, t);
    return t;
  }
  // Texture replacement (texpack.js): show replacement `r` for game texture `id` once its image is
  // decoded (the game's own texture is shown until then). Each image is uploaded once and shared.
  replace(id, r) {
    if (!this.replLoad) return;
    this.replTex ||= new Map();
    let e = this.replTex.get(r);
    if (!e) {
      e = { ready: null, waiting: new Set() };
      this.replTex.set(r, e);
      this.replLoad(r).then((bm) => {
        const dev = this.dev;
        let t = dev.createTexture({ size: [bm.width, bm.height], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT });
        dev.queue.copyExternalImageToTexture({ source: bm }, { texture: t }, [bm.width, bm.height]);
        if (this.aniso > 1 && bm.width >= 8 && bm.height >= 8) {
          this.scaler ||= new TextureScaler(dev);
          const enc = dev.createCommandEncoder(), mt = this.scaler.mipmaps(enc, t, bm.width, bm.height);
          dev.queue.submit([enc.finish()]); t.destroy(); t = mt;
        }
        bm.close();
        e.ready = { tex: t, view: t.createView() };
        for (const w of e.waiting) this.useReplacement(w, r, e.ready);
        e.waiting.clear();
        this.stats.replaced = (this.stats.replaced || 0) + 1;
      }, (err) => { console.warn('Texture pack:', err.message); this.replTex.delete(r); });
    }
    if (e.ready) this.useReplacement(id, r, e.ready); else e.waiting.add(id);
  }
  useReplacement(id, r, rep) {
    const cur = this.textures.get(id);
    if (!cur || cur.repl === r) return;
    this.textures.set(id, { tex: cur.tex, view: rep.view, repl: r });   // tex: the game's own texture (freed as before)
    this.dropBindGroups('t' + id);
  }
  makeMsaa(t) {
    const dev = this.dev;
    t.msColor = dev.createTexture({ size: [t.pw, t.ph], format: 'rgba8unorm', sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    t.msDepth = dev.createTexture({ size: [t.pw, t.ph], format: 'depth32float', sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    t.msView = t.msColor.createView(); t.msdView = t.msDepth.createView();
  }
  // copy a target's resolved picture into its multisampled copy (all samples)
  seedMsaa(enc, t) {
    const dev = this.dev;
    if (!this.seedPipe) {
      const mod = dev.createShaderModule({ code: `@group(0) @binding(0) var tx: texture_2d<f32>;
        @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); return vec4f(p * 2.0 - 1.0, 0.0, 1.0); }
        @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f { return textureLoad(tx, vec2i(p.xy), 0); }` });
      this.seedPipe = dev.createRenderPipeline({ layout: 'auto', vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] }, multisample: { count: 4 } });
    }
    const p = enc.beginRenderPass({ colorAttachments: [{ view: t.msView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    p.setPipeline(this.seedPipe);
    p.setBindGroup(0, dev.createBindGroup({ layout: this.seedPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: t.view }] }));
    p.draw(3); p.end();
  }
  // Draw a texture into a rectangle of a target (logical PSP pixels), scaled to the target's size.
  drawScaled(view, t, x, y, w, h) {
    const dev = this.dev;
    t.msStale = true;   // written outside a draw pass
    if (!this.scalePipe) {
      const mod = dev.createShaderModule({ code: `@group(0) @binding(0) var tx: texture_2d<f32>; @group(0) @binding(1) var sm: sampler;
        struct O { @builtin(position) p: vec4f, @location(0) uv: vec2f };
        @vertex fn vs(@builtin(vertex_index) i: u32) -> O { var q = array<vec2f, 6>(vec2f(0,0), vec2f(1,0), vec2f(0,1), vec2f(1,0), vec2f(1,1), vec2f(0,1));
          var o: O; o.p = vec4f(q[i].x * 2.0 - 1.0, 1.0 - q[i].y * 2.0, 0.0, 1.0); o.uv = q[i]; return o; }
        @fragment fn fs(i: O) -> @location(0) vec4f { return textureSampleLevel(tx, sm, i.uv, 0.0); }` });
      this.scalePipe = dev.createRenderPipeline({ layout: 'auto', vertex: { module: mod, entryPoint: 'vs' }, fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] }, primitive: { topology: 'triangle-list' } });
      this.scaleSampler = dev.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });
    }
    const bg = dev.createBindGroup({ layout: this.scalePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: view }, { binding: 1, resource: this.scaleSampler }] });
    const enc = dev.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: t.view, loadOp: 'load', storeOp: 'store' }], timestampWrites: this.tw(this.span(), true) });
    const S = t.S;
    pass.setViewport(x * S, y * S, Math.min(w * S, t.pw - x * S), Math.min(h * S, t.ph - y * S), 0, 1);
    pass.setPipeline(this.scalePipe); pass.setBindGroup(0, bg); pass.draw(6); pass.end();
    dev.queue.submit([enc.finish()]);
  }
  // GPU timing helpers: span() reserves a span for one command encoder; tw() gives a pass's timestamp writes
  span() { return this.gpuTiming && this.nspan < MAX_SPANS ? this.nspan++ : -1; }
  tw(k, first) {
    if (k < 0) return undefined;
    return first ? { querySet: this.qset, beginningOfPassWriteIndex: 2 * k, endOfPassWriteIndex: 2 * k + 1 } : { querySet: this.qset, endOfPassWriteIndex: 2 * k + 1 };
  }
  // read back every span recorded so far (call in the last encoder of a frame, before submitting it)
  collectTiming(enc) {
    const n = this.nspan;
    if (!this.gpuTiming || !n) return null;
    this.nspan = 0;
    const rb = this.qread.pop() || this.dev.createBuffer({ size: MAX_SPANS * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    enc.resolveQuerySet(this.qset, 0, 2 * n, this.qresolve, 0);
    enc.copyBufferToBuffer(this.qresolve, 0, rb, 0, 16 * n);
    return () => rb.mapAsync(GPUMapMode.READ, 0, 16 * n).then(() => {
      const t = new BigUint64Array(rb.getMappedRange(0, 16 * n));
      let ns = 0n;
      for (let i = 0; i < n; i++) if (t[2 * i] > 0n && t[2 * i + 1] > t[2 * i]) ns += t[2 * i + 1] - t[2 * i];
      this.gpuNs += Number(ns);
      rb.unmap(); if (this.qread.length < 8) this.qread.push(rb); else rb.destroy();
    }, () => {});
  }
  dropBindGroups(prefix) { for (const k of [...this.bindGroups.keys()]) if (k.startsWith(prefix + ':')) this.bindGroups.delete(k); }
  texBindGroup(kind, id, skey) {
    // texture filtering setting: as the game asks (auto), always nearest or always linear;
    // anisotropic filtering for the game's own (mipmapped) textures when it samples linearly
    if (this.texFilter === 'nearest') skey &= ~4; else if (this.texFilter === 'linear') skey |= 4;
    if (kind === 1 && this.aniso > 1 && (skey & 4)) skey |= 8;
    const k = (kind === 2 ? 'rt' + id : kind === 1 ? 't' + id : 'none') + ':' + skey;
    let b = this.bindGroups.get(k);
    if (b) return b;
    let view;
    if (kind === 1) { const t = this.textures.get(id); view = t ? t.view : null; }
    else if (kind === 2) { const t = this.rts.get(id); view = t ? t.view : null; }
    if (!view) view = this.dummy.createView();
    b = this.dev.createBindGroup({ layout: this.texLayout, entries: [{ binding: 0, resource: view }, { binding: 1, resource: this.sampler(skey) }] });
    this.bindGroups.set(k, b);
    return b;
  }

  // Replay every chunk the game has published, in order; then show the displayed buffer.
  update() {
    const tStart = performance.now();
    const u32 = this.m.HEAPU32, i32 = this.m.HEAP32;
    let did = false;
    for (let guard = 0; guard < 8; guard++) {
      // at most 2 chunks queued on the GPU: if it is slower than the game, the game waits
      // (instead of work, memory and input lag piling up in the browser)
      if (this.inflight >= 2) {
        // a completion notice can go missing (seen with some drivers): never stall the game on it
        if (performance.now() - this.lastSubmit > 5000) { this.inflight = 0; this.stats.unstuck = (this.stats.unstuck || 0) + 1; }
        else { this.stats.gpuBlocked++; break; }   // a chunk is waiting but the GPU has not finished earlier ones
      }
      let slot = -1;
      for (let s = 0; s < 4; s++) { const b = this.slots + s * SLOT_WORDS; if (Atomics.load(i32, b) === 1 && u32[b + 1] === this.nextSeq) { slot = s; break; } }
      if (slot < 0) {
        // resync if we missed a sequence number (should not happen)
        let min = 0; for (let s = 0; s < 4; s++) { const b = this.slots + s * SLOT_WORDS; if (Atomics.load(i32, b) === 1 && (!min || u32[b + 1] < min)) min = u32[b + 1]; }
        if (min && min > this.nextSeq) { this.nextSeq = min; continue; }
        break;
      }
      const b = this.slots + slot * SLOT_WORDS;
      this.runChunk(u32, b);
      this.display = { addr: u32[b + 8], stride: u32[b + 9], fmt: u32[b + 10] };
      Atomics.store(i32, b, 0);
      this.nextSeq++;
      did = true;
    }
    if (did || this.display) this.present();
    this.stats.pageMs += performance.now() - tStart;   // main-thread time spent turning chunks into GPU work
    return did;
  }

  runChunk(u32, b) {
    const dev = this.dev, m = this.m;
    const cmds = u32.slice(u32[b + 2] >>> 2, (u32[b + 2] >>> 2) + u32[b + 3]);
    const nverts = u32[b + 5], vptr = u32[b + 4], up = u32[b + 6];
    this.stats.chunks++; this.stats.verts += nverts;
    this.pendingDestroy = [];
    let rebind = false;
    const grow = (name, capName, bytes, min) => {   // storage buffers for the vertex shader
      if (this[name] && bytes <= this[capName]) return;
      if (this[name]) this.pendingDestroy.push(this[name]);
      this[capName] = Math.max(bytes, min);
      this[name] = dev.createBuffer({ size: this[capName], usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      rebind = true;
    };
    const vbytes = nverts * VERT_FLOATS * 4;
    grow('vbuf', 'vcap', vbytes, 1 << 21);
    if (vbytes) dev.queue.writeBuffer(this.vbuf, 0, m.HEAPU8.slice(vptr, vptr + vbytes));
    const nraw = u32[b + 17], rbytes = (nraw + 3) & ~3, nrvt = u32[b + 19];
    grow('rawbuf', 'rawcap', rbytes, 1 << 21);
    if (rbytes) { const rp = u32[b + 16]; dev.queue.writeBuffer(this.rawbuf, 0, m.HEAPU8.slice(rp, rp + rbytes)); }
    grow('rvtbuf', 'rvtcap', nrvt * 16, 1 << 16);
    if (nrvt) { const tp = u32[b + 18]; dev.queue.writeBuffer(this.rvtbuf, 0, m.HEAPU8.slice(tp, tp + nrvt * 16)); }
    // count draws to size the record buffer, and find how many indices they use
    let ndraw = 0, nidx = 0;
    for (let i = 0; i < cmds.length;) { const c = cmds[i]; if (c === HC_DRAW) { ndraw++; nidx = Math.max(nidx, cmds[i + 1] + cmds[i + 2]); i += 20; } else i += c === HC_TARGET ? 5 : c === HC_TEXUP ? 5 : c === HC_TEXFREE ? 2 : c === HC_BLIT ? 7 : c === HC_TEXREPL ? 3 : 1; }
    if (nidx) {
      const bytes = nidx * 4, iptr = u32[b + 11];
      if (bytes > this.icap) { if (this.ibuf) this.ibuf.destroy(); this.icap = Math.max(bytes, 1 << 20); this.ibuf = dev.createBuffer({ size: this.icap, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST }); }
      dev.queue.writeBuffer(this.ibuf, 0, m.HEAPU8.slice(iptr, iptr + bytes));
    }
    const recs = new Uint32Array(Math.max(ndraw, 1) * 8);
    {
      let di = 0;
      for (let i = 0; i < cmds.length;) {
        const c = cmds[i];
        if (c === HC_DRAW) { const o = di * 8; recs[o] = cmds[i + 6]; recs[o + 1] = cmds[i + 7]; recs[o + 2] = cmds[i + 8]; recs[o + 3] = cmds[i + 9];
          recs[o + 4] = cmds[i + 14]; recs[o + 5] = cmds[i + 15]; recs[o + 6] = cmds[i + 16]; recs[o + 7] = cmds[i + 17]; di++; i += 20; }
        else i += c === HC_TARGET ? 5 : c === HC_TEXUP ? 5 : c === HC_TEXFREE ? 2 : c === HC_BLIT ? 7 : c === HC_TEXREPL ? 3 : 1;
      }
    }
    // transform state blocks for vertices the shader transforms
    const nxf = u32[b + 13], xbytes = nxf * XF_BYTES;
    if (recs.byteLength > this.dcap) {
      if (this.dbuf) this.dbuf.destroy();
      this.dcap = Math.max(recs.byteLength, 1 << 16);
      this.dbuf = dev.createBuffer({ size: this.dcap, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      rebind = true;
    }
    if (!this.xbuf || xbytes > this.xcap) {
      if (this.xbuf) this.pendingDestroy.push(this.xbuf);
      this.xcap = Math.max(xbytes, 256 * XF_BYTES);
      this.xbuf = dev.createBuffer({ size: this.xcap, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      rebind = true;
    }
    const nbones = u32[b + 15], bbytes = nbones * BONE_BYTES;
    if (!this.bbuf || bbytes > this.bcap) {
      if (this.bbuf) this.pendingDestroy.push(this.bbuf);
      this.bcap = Math.max(bbytes, 256 * BONE_BYTES);
      this.bbuf = dev.createBuffer({ size: this.bcap, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      rebind = true;
    }
    if (rebind) this.drawBG = dev.createBindGroup({ layout: this.drawLayout, entries: [{ binding: 0, resource: { buffer: this.dbuf } }, { binding: 1, resource: { buffer: this.xbuf } }, { binding: 2, resource: { buffer: this.bbuf } },
      { binding: 3, resource: { buffer: this.vbuf } }, { binding: 4, resource: { buffer: this.rawbuf } }, { binding: 5, resource: { buffer: this.rvtbuf } }] });
    if (bbytes) { const bp = u32[b + 14]; dev.queue.writeBuffer(this.bbuf, 0, m.HEAPU8.slice(bp, bp + bbytes)); }
    dev.queue.writeBuffer(this.dbuf, 0, recs);
    if (xbytes) { const xp = u32[b + 12]; dev.queue.writeBuffer(this.xbuf, 0, m.HEAPU8.slice(xp, xp + xbytes)); }

    let enc = dev.createCommandEncoder(), pass = null, cur = null, curPipe = -1, curBG = null, di = 0;
    let span = -1, spanFirst = true;   // GPU timing span of the current encoder (reserved at its first pass)
    const endPass = () => { if (pass) { pass.end(); pass = null; curPipe = -1; curBG = null; } };
    const flush = () => { endPass(); dev.queue.submit([enc.finish()]); enc = dev.createCommandEncoder(); span = -1; spanFirst = true; };
    const beginPass = () => {
      const load = cur.fresh ? 'clear' : 'load';
      // MSAA: draw into a 4x multisampled copy of the target, resolved into it at the end of every
      // pass. A copy that missed writes made outside passes (blits, copies) is first refreshed.
      const ms = this.msaa > 1;
      if (ms && !cur.msColor) { this.makeMsaa(cur); cur.msStale = !cur.fresh; }
      if (!ms && cur.msColor) { this.pendingDestroy.push(cur.msColor, cur.msDepth); cur.msColor = cur.msDepth = null; }
      if (ms && cur.msStale && !cur.fresh) this.seedMsaa(enc, cur);
      cur.msStale = false;
      if (spanFirst) span = this.span();
      const ts = span >= 0 ? { timestampWrites: this.tw(span, spanFirst) } : {};
      spanFirst = false;
      pass = enc.beginRenderPass({ colorAttachments: [ms ? { view: cur.msView, resolveTarget: cur.view, loadOp: load, storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }
          : { view: cur.view, loadOp: load, storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
        depthStencilAttachment: { view: ms ? cur.msdView : cur.dview, depthLoadOp: cur.fresh ? 'clear' : 'load', depthClearValue: 0, depthStoreOp: 'store' }, ...ts });
      cur.fresh = false;
      if (this.ibuf) pass.setIndexBuffer(this.ibuf, 'uint32');
      pass.setBindGroup(0, this.drawBG);
    };
    for (let i = 0; i < cmds.length;) {
      const c = cmds[i];
      if (c === HC_TARGET) {
        endPass();
        cur = this.target(cmds[i + 1], Math.max(cmds[i + 2], 1), Math.max(cmds[i + 3], 1));
        i += 5;
      } else if (c === HC_TEXUP) {
        const id = cmds[i + 1], w = cmds[i + 2], h = cmds[i + 3], off = cmds[i + 4];
        let t = dev.createTexture({ size: [w, h], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC });
        dev.queue.writeTexture({ texture: t }, m.HEAPU8.slice(up + off, up + off + w * h * 4), { bytesPerRow: w * 4 }, [w, h]);
        // texture scaling (xBRZ / MMPX / bicubic / hybrid, optional deposterize), done once when the texture arrives
        const ts = this.texScale;
        if (ts && (ts.factor > 1 || ts.depost) && w >= 4 && h >= 4 && w * ts.factor <= 4096 && h * ts.factor <= 4096) {
          this.scaler ||= new TextureScaler(dev);
          const senc = dev.createCommandEncoder(), temps = [t];
          const sk = this.span(); let sfirst = true;
          this.scaler.timing = sk < 0 ? null : () => { const d = this.tw(sk, sfirst); sfirst = false; return d; };
          const scaled = this.scaler.scale(senc, ts.method, t, w, h, ts.factor, temps, !!ts.depost);
          dev.queue.submit([senc.finish()]);
          for (const x of temps) x.destroy();
          t = scaled;
        }
        if (this.aniso > 1 && w >= 8 && h >= 8) {   // anisotropic filtering needs a mip chain
          this.scaler ||= new TextureScaler(dev);
          const menc = dev.createCommandEncoder();
          const mt = this.scaler.mipmaps(menc, t, t.width, t.height);
          dev.queue.submit([menc.finish()]);
          t.destroy(); t = mt;
        }
        this.textures.set(id, { tex: t, view: t.createView() });
        i += 5;
      } else if (c === HC_TEXREPL) {
        this.replace(cmds[i + 1], cmds[i + 2]);
        i += 3;
      } else if (c === HC_TEXFREE) {
        const t = this.textures.get(cmds[i + 1]);
        if (t) { this.pendingDestroy.push(t.tex); this.textures.delete(cmds[i + 1]); this.dropBindGroups('t' + cmds[i + 1]); }
        i += 2;
      } else if (c === HC_BLIT) {
        const t = this.rts.get(cmds[i + 1]);
        if (t) {
          flush();
          const x = cmds[i + 2], y = cmds[i + 3], w = cmds[i + 4], h = cmds[i + 5], off = cmds[i + 6];
          const cw = Math.min(w, t.w - x), ch = Math.min(h, t.h - y);
          if (cw > 0 && ch > 0) {
            const src = m.HEAPU8.slice(up + off, up + off + w * h * 4);
            if (t.pw === t.w && t.ph === t.h) { dev.queue.writeTexture({ texture: t.color, origin: [x, y] }, src, { bytesPerRow: w * 4 }, [cw, ch]); t.msStale = true; }
            else {
              const tmp = dev.createTexture({ size: [cw, ch], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
              dev.queue.writeTexture({ texture: tmp }, src, { bytesPerRow: w * 4 }, [cw, ch]);
              this.drawScaled(tmp.createView(), t, x, y, cw, ch);
              this.pendingDestroy.push(tmp);
            }
          }
        }
        i += 7;
      } else if (c === HC_DRAW) {
        if (!cur) { i += 20; di++; continue; }
        const first = cmds[i + 1], count = cmds[i + 2];
        let key = cmds[i + 3];
        const kind = cmds[i + 4], tid = cmds[i + 5], flags = cmds[i + 6];
        const sfix = cmds[i + 18], dfix = cmds[i + 19];
        // resolve fixed blend factors: white -> one, black -> zero, otherwise the blend constant
        const fm = (v) => v === 0xFFFFFF ? 1 : v === 0 ? 2 : 0;
        key |= (fm(sfix) << 19) | (fm(dfix) << 21);
        const sx0 = cmds[i + 10], sy0 = cmds[i + 11], sx1 = Math.min(cmds[i + 12], cur.w), sy1 = Math.min(cmds[i + 13], cur.h);
        if (sx1 > sx0 && sy1 > sy0 && count) {
          // sampling the target being drawn: copy it first
          let tkind = kind, ttid = tid;
          if (kind === 2 && tid === cur.addr) {
            endPass();
            if (!this.scratch || this.scratch.w !== cur.pw || this.scratch.h !== cur.ph) {
              if (this.scratch) this.pendingDestroy.push(this.scratch.tex);
              const st = dev.createTexture({ size: [cur.pw, cur.ph], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
              this.scratch = { tex: st, w: cur.pw, h: cur.ph, view: st.createView() };
              this.dropBindGroups('t-1');
            }
            enc.copyTextureToTexture({ texture: cur.color }, { texture: this.scratch.tex }, [cur.pw, cur.ph]);
            this.textures.set(-1, this.scratch);
            tkind = 1; ttid = -1;
          }
          if (!pass) beginPass();
          const p = this.pipeline(key);
          if (key !== curPipe) { pass.setPipeline(p); curPipe = key; }
          const bg = this.texBindGroup(tkind, ttid, ((flags >> 11) & 3) | (((flags >> 13) & 1) << 2));
          if (bg !== curBG) { pass.setBindGroup(1, bg); curBG = bg; }
          if (((key >> 19) & 3) === 0 || ((key >> 21) & 3) === 0) {
            const fc = ((key >> 19) & 3) === 0 && (key & 0x1E) === 20 ? sfix : dfix;
            pass.setBlendConstant({ r: (fc & 255) / 255, g: ((fc >> 8) & 255) / 255, b: ((fc >> 16) & 255) / 255, a: 1 });
          }
          if (cur.S !== 1) {
            const S = cur.S, x0 = Math.floor(sx0 * S), y0 = Math.floor(sy0 * S), x1 = Math.min(cur.pw, Math.ceil(sx1 * S)), y1 = Math.min(cur.ph, Math.ceil(sy1 * S));
            pass.setScissorRect(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
          } else pass.setScissorRect(sx0, sy0, sx1 - sx0, sy1 - sy0);
          pass.drawIndexed(count, 1, first, 0, di);
          this.stats.draws++;
        }
        di++;
        i += 20;
      } else { i++; }
    }
    endPass();
    // with no canvas there is no present pass to collect the timing in
    const read = !this.ctx ? this.collectTiming(enc) : null;
    dev.queue.submit([enc.finish()]);
    if (read) read();
    for (const t of this.pendingDestroy) t.destroy();
    this.inflight = (this.inflight || 0) + 1; this.lastSubmit = performance.now();
    const gen = this.gen = (this.gen || 0) + 1;
    dev.queue.onSubmittedWorkDone().then(() => { if (this.inflight > 0) this.inflight--; }, () => { this.inflight = 0; });
  }

  present() {
    const d = this.display;
    const ctx = this.ctx;
    if (!d || !ctx) return;
    const dev = this.dev;
    let rt = this.rts.get(d.addr), view, sx, sy;
    if (rt) { view = rt.view; sx = 480 / rt.w; sy = 272 / rt.h; }
    else {
      // nothing drawn there by the GPU: show VRAM as the CPU left it
      if (!this.vramTex) this.vramTex = dev.createTexture({ size: [480, 272], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      const p = this.m._psp_display_rgba();
      dev.queue.writeTexture({ texture: this.vramTex }, this.m.HEAPU8.slice(p, p + 480 * 272 * 4), { bytesPerRow: 480 * 4 }, [480, 272]);
      view = this.vramTex.createView(); sx = 1; sy = 1;
    }
    dev.queue.writeBuffer(this.blitUniform, 0, new Float32Array([sx, sy, 0, 0]));
    const bg = dev.createBindGroup({ layout: this.blitLayout, entries: [{ binding: 0, resource: view }, { binding: 1, resource: this.sampler(4 | 3) }, { binding: 2, resource: { buffer: this.blitUniform } }] });
    const enc = dev.createCommandEncoder();
    const out = ctx.getCurrentTexture();
    if (this.fx && this.fx.active) {
      // screen shaders: the picture at render resolution first, then the shader chain to the screen
      const S = this.renderScale || 1, W = Math.round(480 * S), H = Math.round(272 * S);
      if (!this.fxSrc || this.fxSrc.width !== W || this.fxSrc.height !== H) {
        if (this.fxSrc) this.fxSrc.destroy();
        this.fxSrc = dev.createTexture({ size: [W, H], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      }
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: this.fxSrc.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }], timestampWrites: this.tw(this.span(), true) });
      pass.setPipeline(this.blitPipeRGBA); pass.setBindGroup(0, bg); pass.draw(3); pass.end();
      this.fx.run(enc, this.fxSrc, out.createView(), out.width, out.height, this.format, () => this.tw(this.span(), true));
    } else {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: out.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }], timestampWrites: this.tw(this.span(), true) });
      pass.setPipeline(this.blitPipe); pass.setBindGroup(0, bg); pass.draw(3); pass.end();
    }
    const read = this.collectTiming(enc);   // the frame's last GPU work: read back all its spans
    dev.queue.submit([enc.finish()]);
    if (read) read();
    this.lastView = { view, sx, sy };
    if (this.snapRequest) {
      // copy the just-drawn canvas into a 2D canvas (works where buffer mapping does not)
      const c2 = new OffscreenCanvas(this.canvas.width, this.canvas.height);
      const x = c2.getContext('2d'); x.drawImage(this.canvas, 0, 0);
      const r = this.snapRequest; this.snapRequest = null; r(c2);
    }
  }
  snapshot() { return new Promise((r) => { this.snapRequest = r; }); }
  // Tests: run the screen shaders on the displayed picture into an ow x oh texture and read it back.
  async captureFx(ow, oh) {
    const d = this.display; if (!d || !this.fx || !this.fx.active) return null;
    const rt = this.rts.get(d.addr); if (!rt) return null;
    const dev = this.dev;
    dev.queue.writeBuffer(this.blitUniform, 0, new Float32Array([480 / rt.w, 272 / rt.h, 0, 0]));
    const bg = dev.createBindGroup({ layout: this.blitLayout, entries: [{ binding: 0, resource: rt.view }, { binding: 1, resource: this.sampler(4 | 3) }, { binding: 2, resource: { buffer: this.blitUniform } }] });
    const S = this.renderScale || 1, W = Math.round(480 * S), H = Math.round(272 * S);
    const src = dev.createTexture({ size: [W, H], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const out = dev.createTexture({ size: [ow, oh], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const enc = dev.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: src.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    pass.setPipeline(this.blitPipeRGBA); pass.setBindGroup(0, bg); pass.draw(3); pass.end();
    this.fx.run(enc, src, out.createView(), ow, oh, 'rgba8unorm');
    const bpr = Math.ceil(ow * 4 / 256) * 256;
    const buf = dev.createBuffer({ size: bpr * oh, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    enc.copyTextureToBuffer({ texture: out }, { buffer: buf, bytesPerRow: bpr }, [ow, oh]);
    dev.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const raw = new Uint8Array(buf.getMappedRange()), data = new Uint8Array(ow * oh * 4);
    for (let y = 0; y < oh; y++) data.set(raw.subarray(y * bpr, y * bpr + ow * 4), y * ow * 4);
    buf.unmap(); buf.destroy(); src.destroy(); out.destroy();
    return { w: ow, h: oh, data };
  }

  // Read back the displayed image (tests / screenshots): returns RGBA 480x272.
  // Full-resolution read-back of the displayed picture (tests): { w, h, data }
  async captureFull() {
    const d = this.display; if (!d) return null;
    const rt = this.rts.get(d.addr); if (!rt) return null;
    const dev = this.dev, bpr = Math.ceil(rt.pw * 4 / 256) * 256;
    const buf = dev.createBuffer({ size: bpr * rt.ph, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = dev.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: rt.color }, { buffer: buf, bytesPerRow: bpr }, [rt.pw, rt.ph]);
    dev.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange()), W = Math.round(480 * rt.S), H = Math.round(272 * rt.S), out = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const s = y * bpr + x * 4, o = (y * W + x) * 4; out[o] = src[s]; out[o + 1] = src[s + 1]; out[o + 2] = src[s + 2]; out[o + 3] = 255; }
    buf.unmap(); buf.destroy();
    return { w: W, h: H, data: out };
  }
  async capture() {
    const d = this.display; if (!d) return null;
    const rt = this.rts.get(d.addr); if (!rt) return null;
    const dev = this.dev, bpr = Math.ceil(rt.pw * 4 / 256) * 256;
    const buf = dev.createBuffer({ size: bpr * rt.ph, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = dev.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: rt.color }, { buffer: buf, bytesPerRow: bpr }, [rt.pw, rt.ph]);
    dev.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange()), out = new Uint8ClampedArray(480 * 272 * 4);
    const S = rt.S || 1;
    for (let y = 0; y < 272; y++) for (let x = 0; x < 480; x++) { const s = Math.floor((y + 0.5) * S) * bpr + Math.floor((x + 0.5) * S) * 4, o = (y * 480 + x) * 4; out[o] = src[s]; out[o + 1] = src[s + 1]; out[o + 2] = src[s + 2]; out[o + 3] = 255; }
    buf.unmap(); buf.destroy();
    return out;
  }
}
