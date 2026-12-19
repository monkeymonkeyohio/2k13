import { assetsReady } from './assets.js';
// Screen shaders (post-processing), run the way PPSSPP runs them: the finished picture goes through a
// chain of shaders before it reaches the screen. The shaders are PPSSPP's (shaders/*.fsh/.vsh, listed
// in shaders/defaultshaders.ini), translated to WGSL by tools/shaderport/port.mjs into shaders/wgsl/
// with a manifest (fx.json) of names, settings and flags.
//
// Bindings, as the translation lays them out: 0 = uniforms (u_texelDelta = 1 / input size,
// u_pixelDelta = 1 / output size, u_setting = the shader's settings, u_time, u_video), 1-2 = this
// pass's input (sampler0), 3-4 = the previous frame's output (sampler2, UsePreviousFrame shaders).
// Vertex inputs: location 0 = position (clip space), 1 = texcoord (0,0 = top left).

const BASE = new URL('./shaders/wgsl/', import.meta.url).href;   // next to this file

export async function loadShaderList() {
  await assetsReady();
  return (await fetch(BASE + 'fx.json')).json();
}

const COPY_WGSL = `
struct O { @builtin(position) p: vec4f, @location(0) t: vec2f };
@vertex fn vs(@location(0) p: vec4f, @location(1) t: vec2f) -> O { return O(p, t); }
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;
@fragment fn fs(@location(0) t: vec2f) -> @location(0) vec4f { return textureSample(tex, smp, t); }`;

export class PostFX {
  constructor(dev) {
    this.dev = dev;
    this.chain = [];            // [{ def, values }]
    this.modules = new Map();   // file -> { vs, fs }
    this.pipes = new Map();     // file|format -> pipeline
    this.targets = [];          // intermediate textures, one per pass
    this.prev = null;           // previous frame (output size), for UsePreviousFrame shaders
    this.out = null;            // final image when the previous frame must be kept
    this.t0 = performance.now(); this.frame = 0;
    this.layout = dev.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, sampler: {} },
      { binding: 3, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 4, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, sampler: {} },
    ] });
    this.pipeLayout = dev.createPipelineLayout({ bindGroupLayouts: [this.layout] });
    this.linear = dev.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    // full-screen quad (triangle strip): position, texcoord with (0,0) at the top left
    this.quad = dev.createBuffer({ size: 64, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    dev.queue.writeBuffer(this.quad, 0, new Float32Array([-1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0, 1, 1, 1, 0]));
    this.uniforms = [];         // one 64-byte buffer per pass
    this.copyModule = dev.createShaderModule({ code: COPY_WGSL });
    this.dummy = dev.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING });
  }
  get active() { return this.chain.length > 0; }
  async setChain(chain) {
    for (const c of chain) {
      if (this.modules.has(c.def.file)) continue;
      const [vs, fs] = await Promise.all(['vs', 'fs'].map(async (st) => (await fetch(`${BASE}${c.def.file}.${st}.wgsl`)).text()));
      const m = { vs: this.dev.createShaderModule({ code: vs, label: c.def.name + ' (vertex)' }), fs: this.dev.createShaderModule({ code: fs, label: c.def.name }) };
      for (const mod of [m.vs, m.fs]) {
        const info = await mod.getCompilationInfo();
        const err = info.messages.find((x) => x.type === 'error');
        if (err) throw new Error(`${c.def.name}: ${err.message}`);
      }
      this.modules.set(c.def.file, m);
    }
    this.chain = chain;
  }
  pipe(key, vsMod, vsEntry, fsMod, fsEntry, format) {
    let p = this.pipes.get(key);
    if (!p) {
      p = this.dev.createRenderPipeline({
        layout: this.pipeLayout,
        vertex: { module: vsMod, entryPoint: vsEntry, buffers: [{ arrayStride: 16, attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x2' }, { shaderLocation: 1, offset: 8, format: 'float32x2' }] }] },
        fragment: { module: fsMod, entryPoint: fsEntry, targets: [{ format }] },
        primitive: { topology: 'triangle-strip' },
      });
      this.pipes.set(key, p);
    }
    return p;
  }
  texture(slot, w, h) {
    let t = slot === 'out' ? this.out : slot === 'prev' ? this.prev : this.targets[slot];
    if (!t || t.width !== w || t.height !== h) {
      if (t) t.destroy();
      t = this.dev.createTexture({ size: [w, h], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
      if (slot === 'out') this.out = t; else if (slot === 'prev') this.prev = t; else this.targets[slot] = t;
    }
    return t;
  }
  uniformBuffer(i) {
    return this.uniforms[i] || (this.uniforms[i] = this.dev.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  }
  pass(enc, pipeline, bindGroup, view, tw) {
    const p = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }], timestampWrites: tw ? tw() : undefined });
    p.setPipeline(pipeline); p.setBindGroup(0, bindGroup); p.setVertexBuffer(0, this.quad); p.draw(4); p.end();
  }
  // Run the chain: src (rgba8unorm texture, render size) -> outView (outFormat, outW x outH).
  // tw: optional function giving each pass's timestamp writes (GPU timing).
  run(enc, src, outView, outW, outH, outFormat, tw) {
    const dev = this.dev, time = (performance.now() - this.t0) / 1000;
    const keepPrev = this.chain.some((c) => c.def.prevFrame || c.def.usesPrev);
    const prevView = keepPrev ? this.texture('prev', outW, outH).createView() : this.dummy.createView();
    let input = src, iw = src.width, ih = src.height, i = 0;
    for (; i < this.chain.length; i++) {
      const { def, values } = this.chain[i];
      const last = i === this.chain.length - 1;
      const w = def.outputRes ? outW : (def.ssaa ? Math.round(iw / def.ssaa) : iw);
      const h = def.outputRes ? outH : (def.ssaa ? Math.round(ih / def.ssaa) : ih);
      const atOut = last && w === outW && h === outH;
      const direct = atOut && !keepPrev;   // straight to the screen
      const tex = direct ? null : atOut ? this.texture('out', w, h) : this.texture(i, w, h);
      const fmt = direct ? outFormat : 'rgba8unorm';
      const m = this.modules.get(def.file);
      const ub = this.uniformBuffer(i);
      dev.queue.writeBuffer(ub, 0, new Float32Array([1 / iw, 1 / ih, 1 / w, 1 / h, values[0] || 0, values[1] || 0, values[2] || 0, values[3] || 0, time, (time * 60) % 1, this.frame, 0, 0, 0, 0, 0]));
      const bg = dev.createBindGroup({ layout: this.layout, entries: [
        { binding: 0, resource: { buffer: ub } }, { binding: 1, resource: input.createView() }, { binding: 2, resource: this.linear },
        { binding: 3, resource: prevView }, { binding: 4, resource: this.linear }] });
      this.pass(enc, this.pipe(def.file + '|' + fmt, m.vs, 'main', m.fs, 'main', fmt), bg, direct ? outView : tex.createView(), tw);
      if (direct) { this.frame++; return; }
      input = tex; iw = w; ih = h;
    }
    // not on screen yet: keep it for the next frame if needed, then copy (and scale) it to the screen
    if (keepPrev && input.width === outW && input.height === outH) enc.copyTextureToTexture({ texture: input }, { texture: this.prev }, [outW, outH]);
    const bg = dev.createBindGroup({ layout: this.layout, entries: [
      { binding: 0, resource: { buffer: this.uniformBuffer(i) } }, { binding: 1, resource: input.createView() }, { binding: 2, resource: this.linear },
      { binding: 3, resource: this.dummy.createView() }, { binding: 4, resource: this.linear }] });
    this.pass(enc, this.pipe('copy|' + outFormat, this.copyModule, 'vs', this.copyModule, 'fs', outFormat), bg, outView, tw);
    this.frame++;
  }
}
