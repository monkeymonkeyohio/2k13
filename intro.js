// The PSP's game-start animation (firmware 6.60 gameboot.pmf, taken from the update on the game
// disc): the original video frames unchanged, with its sound decoded losslessly. Plays when the
// game starts, ends on white, then fades to black into the game, as on the console.
// Any button, key, click or tap skips it.
import { assetUrl, assetsReady } from './assets.js';
const BASE = new URL('./assets/intro/', import.meta.url);
const AUDIO_LEAD = 0.046;    // the sound starts this much before the first video frame (from the PMF's timestamps)
const WHITE_TO_BLACK = 450;  // ms

export async function playIntro({ volume = 1, audioContext = null, onStart = null, container = null } = {}) {
  await assetsReady();
  const head = await fetch(new URL('gameboot.mp4', BASE), { method: 'HEAD' }).catch(() => null);
  if (!head || !head.ok) { onStart?.(); return false; }   // not installed: start the game straight away
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.id = 'psp-intro';
    // inside the page's game screen area when given one (no taking over the whole window)
    Object.assign(wrap.style, { position: container ? 'absolute' : 'fixed', inset: '0', zIndex: 6, background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', borderRadius: 'inherit', overflow: 'hidden' });
    const v = document.createElement('video');
    v.src = assetUrl(new URL('gameboot.mp4', BASE)); v.muted = true; v.playsInline = true; v.preload = 'auto';
    const box = document.createElement('div');   // the picture area (480:272, as large as fits)
    Object.assign(box.style, container ? { position: 'relative', width: '100%', maxHeight: '100%', aspectRatio: '480 / 272' } : { position: 'relative', width: 'min(100vw, calc(100vh * 480 / 272))', aspectRatio: '480 / 272' });
    Object.assign(v.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'fill', background: '#000' });
    const veil = document.createElement('div');   // white -> black at the end
    Object.assign(veil.style, { position: 'absolute', inset: '0', background: '#fff', opacity: '0', pointerEvents: 'none' });
    box.append(v, veil); wrap.append(box);
    (container || document.body).appendChild(wrap); container?.classList.add('intro-on');
    onStart?.();

    // sound: lossless FLAC through Web Audio, started from the video's clock so the two stay in sync
    const ac = audioContext || window.pspAudio || new (window.AudioContext || window.webkitAudioContext)();
    let buf = null, src = null;
    const gain = ac.createGain(); gain.gain.value = volume; gain.connect(ac.destination);
    const audioReady = fetch(new URL('gameboot.flac', BASE)).then((r) => r.arrayBuffer()).then((b) => ac.decodeAudioData(b)).then((b) => { buf = b; }).catch(() => {});
    const startAudio = () => {
      if (!buf || src || done) return;
      ac.resume?.();
      src = ac.createBufferSource(); src.buffer = buf; src.connect(gain);
      src.start(0, Math.min(buf.duration, v.currentTime + AUDIO_LEAD));
    };

    let done = false;
    const finish = (skipped) => {
      if (done) return; done = true;
      cleanupInput();
      const fadeOut = () => {
        try { src?.stop(ac.currentTime + 0.25); gain.gain.setTargetAtTime(0, ac.currentTime, 0.08); } catch {}
        wrap.style.transition = `opacity ${skipped ? 200 : 250}ms linear`; wrap.style.opacity = '0';
        setTimeout(() => { wrap.remove(); container?.classList.remove('intro-on'); resolve(true); }, skipped ? 220 : 270);
      };
      if (skipped) { fadeOut(); return; }
      // the animation ends on white: fade that to black, then let the game through
      veil.style.opacity = '1';
      requestAnimationFrame(() => {
        wrap.style.background = '#000';
        veil.style.transition = `background-color ${WHITE_TO_BLACK}ms ease-in`; veil.style.backgroundColor = '#000';
        v.style.visibility = 'hidden';
        setTimeout(fadeOut, WHITE_TO_BLACK);
      });
    };

    // skip with anything
    const skip = (e) => { if (e?.type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return; e?.preventDefault?.(); finish(true); };
    let padRaf = 0;
    const padPrev = new Set();
    for (const gp of navigator.getGamepads?.() || []) if (gp) gp.buttons.forEach((b, i) => b.pressed && padPrev.add(gp.index + ':' + i));
    const pollPad = () => {
      for (const gp of navigator.getGamepads?.() || []) if (gp) gp.buttons.forEach((b, i) => {
        const k = gp.index + ':' + i;
        if (b.pressed && !padPrev.has(k)) finish(true);
        if (!b.pressed) padPrev.delete(k);
      });
      if (!done) padRaf = requestAnimationFrame(pollPad);
    };
    padRaf = requestAnimationFrame(pollPad);
    wrap.addEventListener('pointerdown', skip);
    addEventListener('keydown', skip, true);
    const cleanupInput = () => { cancelAnimationFrame(padRaf); removeEventListener('keydown', skip, true); wrap.removeEventListener('pointerdown', skip); };

    v.addEventListener('playing', () => audioReady.then(startAudio), { once: true });
    v.addEventListener('ended', () => finish(false));
    v.addEventListener('error', () => finish(true));
    setTimeout(() => finish(true), 8000);   // never hold the game back if something stalls
    audioReady.finally(() => v.play().catch(() => finish(true)));
  });
}
