// The PSP's XMB background wave, from the firmware's own model (system_plugin_bg.rco -> mdl_bg,
// "psp_loop_04_speed1.max"): a cubic B-spline surface (22 x 11 control points, 2 morph targets),
// its 1500-frame / 30 fps loop of morph weights and rotation, and its rim-bright reflection map
// (reflection_white_09_s4_8bit.tga), drawn additively at the material's 0.588 colour x 0.75 alpha.
// The surface is evaluated here (the PSP's GPU tessellates it in hardware) and drawn with WebGL.

function chunks(d, off, end, out = []) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  while (off + 8 <= end) {
    const t = dv.getUint16(off, true), hs = dv.getUint16(off + 2, true), size = dv.getUint32(off + 4, true);
    if (size < 8 || off + size > end + 8) break;
    out.push({ t, off, hs, size });
    if (!(t & 0x8000) && hs) chunks(d, off + hs, off + size, out);
    off += size;
  }
  return out;
}
const f32 = (d, off, n) => { const dv = new DataView(d.buffer, d.byteOffset); const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = dv.getFloat32(off + i * 4, true); return a; };

export function parseWave(buf) {
  const d = new Uint8Array(buf), dv = new DataView(buf);
  const cs = chunks(d, 16, d.length);
  const arr = cs.find((c) => c.t === 0x0007), ku = cs.find((c) => c.t === 0x8064), kv = cs.find((c) => c.t === 0x8065);
  const fmt = dv.getUint32(arr.off + arr.hs, true), nverts = dv.getUint32(arr.off + arr.hs + 4, true);
  const nmorph = ((fmt >> 18) & 7) + 1;                                  // GE vertex type: morph count
  const cp = f32(d, arr.off + arr.hs + 16, nverts * nmorph * 3);         // [v][u][morph][xyz]
  const range = cs.find((c) => c.t === 0x80b1), rate = cs.find((c) => c.t === 0x80b2);
  const frames = range ? dv.getFloat32(range.off + 12, true) : 1500, fps = rate ? dv.getFloat32(rate.off + 8, true) : 30;
  const knotsU = f32(d, ku.off + 10, (ku.size - 10) / 4), knotsV = f32(d, kv.off + 10, (kv.size - 10) / 4);
  const curves = cs.filter((c) => c.t === 0x000c).map((c) => {
    const q = c.off + c.hs, dims = dv.getUint32(q + 4, true), n = dv.getUint32(q + 8, true);
    return { dims, keys: f32(d, q + 16, n * (dims + 1)), n };
  });
  const tex = cs.find((c) => c.t === 0x8013);
  return { cp, nmorph, frames, fps, nu: knotsU.length - 4, nv: knotsV.length - 4, knotsU, knotsV, matrix: curves.find((c) => c.dims === 16), weights: curves.find((c) => c.dims === nmorph) };
}

function basis(knots, n, deg, ts) {   // Cox-de Boor; returns ts.length x n
  const out = new Float32Array(ts.length * n);
  ts.forEach((t0, ti) => {
    const t = Math.min(t0, knots[knots.length - 1] - 1e-7);
    let B = []; for (let i = 0; i < knots.length - 1; i++) B.push(knots[i] <= t && t < knots[i + 1] ? 1 : 0);
    for (let k = 1; k <= deg; k++) {
      const nb = [];
      for (let i = 0; i < knots.length - 1 - k; i++) {
        const d1 = knots[i + k] - knots[i], d2 = knots[i + k + 1] - knots[i + 1];
        nb.push((d1 > 0 ? (t - knots[i]) / d1 * B[i] : 0) + (d2 > 0 ? (knots[i + k + 1] - t) / d2 * B[i + 1] : 0));
      }
      B = nb;
    }
    for (let i = 0; i < n; i++) out[ti * n + i] = B[i];
  });
  return out;
}
function curveAt(c, frame, len = 1500, loop = true) {
  const s = c.dims + 1, K = c.keys, n = c.n, f = loop ? ((frame % len) + len) % len : Math.min(Math.max(frame, 0), len);
  let i = 0; while (i < n - 2 && K[(i + 1) * s] <= f) i++;
  const a = Math.min(1, Math.max(0, (f - K[i * s]) / (K[(i + 1) * s] - K[i * s])));
  const out = new Float32Array(c.dims);
  for (let k = 0; k < c.dims; k++) out[k] = K[i * s + 1 + k] * (1 - a) + K[(i + 1) * s + 1 + k] * a;
  return out;
}

const VS = `#version 300 es
in vec3 pos; in vec3 nrm;
uniform mat4 M; uniform float scale, camd, focal; uniform vec2 halfsz;
out vec2 uv;
void main() {
  vec3 p = (vec4(pos, 1.0) * M).xyz * scale;
  vec3 n = normalize((vec4(nrm, 0.0) * M).xyz);
  uv = vec2(n.x * 0.5 + 0.5, -n.y * 0.5 + 0.5);        // sphere map from the view-space normal
  float z = camd - p.z;
  gl_Position = vec4(p.x * focal / z / halfsz.x, p.y * focal / z / halfsz.y, 0.5, 1.0);
}`;
const FS = `#version 300 es
precision mediump float;
in vec2 uv; uniform sampler2D tex; uniform float k; out vec4 o;
void main() { vec3 c = texture(tex, uv).rgb * k; o = vec4(c, max(c.r, max(c.g, c.b))); }   // premultiplied (greyscale map)`;

export class Wave {
  // canvas size in pixels; the picture is 480x272 PSP pixels
  constructor(model, texImg, w, h, { nu = 96, nv = 48 } = {}) {
    this.m = model; this.NU = nu; this.NV = nv; this.loop = model.frames >= 1000;   // the menu wave loops; the power-on one plays once
    const c = this.canvas = document.createElement('canvas'); c.width = w; c.height = h;
    const gl = this.gl = c.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: true });
    if (!gl) throw new Error('WebGL2 unavailable');
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = this.prog = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
    this.u = Object.fromEntries(['M', 'scale', 'camd', 'focal', 'halfsz', 'tex', 'k'].map((n) => [n, gl.getUniformLocation(p, n)]));
    this.BU = basis(model.knotsU, model.nu, 3, Array.from({ length: nu }, (_, i) => i / (nu - 1)));
    this.BV = basis(model.knotsV, model.nv, 3, Array.from({ length: nv }, (_, i) => i / (nv - 1)));
    this.S = new Float32Array(nu * nv * 3); this.N = new Float32Array(nu * nv * 3);
    this.T = new Float32Array(model.nv * nu * 3); this.C = new Float32Array(model.nv * model.nu * 3);
    const idx = new Uint32Array((nu - 1) * (nv - 1) * 6); let k = 0;
    for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) { const a = j * nu + i, b = a + 1, c2 = a + nu, d = c2 + 1; idx.set([a, b, d, a, d, c2], k); k += 6; }
    this.count = idx.length;
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this.pb = gl.createBuffer(); this.nb = gl.createBuffer();
    for (const [name, buf] of [['pos', this.pb], ['nrm', this.nb]]) {
      const loc = gl.getAttribLocation(p, name); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, this.S.byteLength, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
    }
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texImg);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.camera = { scale: 8.5, camd: 353, fovy: 45 };   // model scale from the firmware; projection matched to the PSP screen
  }
  surface(frame) {
    const m = this.m, { NU, NV, BU, BV, S, N, T, C } = this, w = curveAt(m.weights, frame, m.frames, this.loop);
    const nc = m.nu * m.nv, nm = m.nmorph;
    for (let i = 0; i < nc; i++) for (let x = 0; x < 3; x++) { let v = 0; for (let k = 0; k < nm; k++) v += m.cp[(i * nm + k) * 3 + x] * w[k]; C[i * 3 + x] = v; }
    T.fill(0);   // along u first (11 x NU), then along v
    for (let v = 0; v < m.nv; v++) for (let a = 0; a < NU; a++) { let x = 0, y = 0, z = 0; for (let i = 0; i < m.nu; i++) { const b = BU[a * m.nu + i]; if (!b) continue; const q = (v * m.nu + i) * 3; x += b * C[q]; y += b * C[q + 1]; z += b * C[q + 2]; } const o = (v * NU + a) * 3; T[o] = x; T[o + 1] = y; T[o + 2] = z; }
    for (let b = 0; b < NV; b++) for (let a = 0; a < NU; a++) { let x = 0, y = 0, z = 0; for (let v = 0; v < m.nv; v++) { const c = BV[b * m.nv + v]; if (!c) continue; const q = (v * NU + a) * 3; x += c * T[q]; y += c * T[q + 1]; z += c * T[q + 2]; } const o = (b * NU + a) * 3; S[o] = x; S[o + 1] = y; S[o + 2] = z; }
    for (let b = 0; b < NV; b++) for (let a = 0; a < NU; a++) {   // normals from the surface's tangents
      const at = (aa, bb) => (Math.min(NV - 1, Math.max(0, bb)) * NU + Math.min(NU - 1, Math.max(0, aa))) * 3;
      const u1 = at(a + 1, b), u0 = at(a - 1, b), v1 = at(a, b + 1), v0 = at(a, b - 1);
      const dux = S[u1] - S[u0], duy = S[u1 + 1] - S[u0 + 1], duz = S[u1 + 2] - S[u0 + 2];
      const dvx = S[v1] - S[v0], dvy = S[v1 + 1] - S[v0 + 1], dvz = S[v1 + 2] - S[v0 + 2];
      let nx = duy * dvz - duz * dvy, ny = duz * dvx - dux * dvz, nz = dux * dvy - duy * dvx;
      const l = Math.hypot(nx, ny, nz) || 1, o = (b * NU + a) * 3; N[o] = nx / l; N[o + 1] = ny / l; N[o + 2] = nz / l;
    }
    return curveAt(m.matrix, frame, m.frames, this.loop);
  }
  // alpha: the RCO object's fade (multiplies the material's 0.588 x 0.75)
  render(seconds, alpha = 1) {
    const gl = this.gl, M = this.surface(seconds * this.m.fps), cam = this.camera;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog); gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pb); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.S);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nb); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.N);
    gl.uniformMatrix4fv(this.u.M, true, M);   // the firmware's row-vector matrix
    gl.uniform1f(this.u.scale, cam.scale); gl.uniform1f(this.u.camd, cam.camd);
    gl.uniform1f(this.u.focal, 136 / Math.tan(cam.fovy * Math.PI / 360)); gl.uniform2f(this.u.halfsz, 240, 136);
    gl.uniform1i(this.u.tex, 0); gl.uniform1f(this.u.k, 0.588 * 0.75 * alpha);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);   // additive, both sides
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_INT, 0);
    return this.canvas;
  }
}
