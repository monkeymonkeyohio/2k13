// Plays the PSP mixer ring (runtime/audio.cpp) from WebAssembly shared memory.
// Ring: u32 write_pos, read_pos, capacity, sample_rate, heartbeat, pad x3; int16 L/R frames at +32.
// Game channels add into the ring ahead of the read position; played frames are cleared.
class PspAudio extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { buffer, ring } = options.processorOptions;
    this.i32 = new Int32Array(buffer, ring, 8);
    this.u32 = new Uint32Array(buffer, ring, 8);
    this.cap = this.u32[2];
    this.s = new Int16Array(buffer, ring + 32, this.cap * 2);
    this.frac = 0;
  }
  process(inputs, outputs) {
    const L = outputs[0][0], R = outputs[0][1] || outputs[0][0];
    const step = (this.u32[3] || 44100) / sampleRate;
    let read = Atomics.load(this.i32, 1) >>> 0;
    const cap = this.cap, s = this.s;
    for (let i = 0; i < L.length; i++) {
      const i0 = read % cap, i1 = (read + 1) % cap, f = this.frac;
      L[i] = (s[i0 * 2] * (1 - f) + s[i1 * 2] * f) / 32768;
      R[i] = (s[i0 * 2 + 1] * (1 - f) + s[i1 * 2 + 1] * f) / 32768;
      this.frac += step;
      while (this.frac >= 1) { this.frac -= 1; s[i0 * 2] = 0; s[i0 * 2 + 1] = 0; read = (read + 1) >>> 0; }
    }
    Atomics.store(this.i32, 1, read | 0);
    Atomics.add(this.i32, 4, 1);
    return true;
  }
}
registerProcessor('psp-audio', PspAudio);
