// Unpacks psp.wasm.7z off the main thread so the loading screen stays live and shows progress.
import { un7z, onUnpackProgress } from './un7z.js';
onmessage = (e) => {
  let last = 0;
  onUnpackProgress((done, total) => { const now = performance.now(); if (now - last > 50 || done === total) { last = now; postMessage({ done, total }); } });
  try {
    let out = un7z(new Uint8Array(e.data));
    if (out.byteOffset !== 0 || out.byteLength !== out.buffer.byteLength) out = out.slice();
    postMessage({ result: out.buffer }, [out.buffer]);
  } catch (err) { postMessage({ error: err.message }); }
};
