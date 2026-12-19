// Ad hoc play between two browsers. Both players run their own copy of the game; the two games
// talk over the PSP's ad hoc network, which the runtime (runtime/net.cpp) carries over one WebRTC
// data channel between the two browsers. No server: the two players swap two codes (copy and paste,
// by any chat), and Google's public STUN server helps the browsers find a direct route.
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
let pc = null, dc = null, pumpTimer = 0, pending = [], linked = false, statusCb = () => {};

const M = () => window.pspModule;

async function pack(obj) {   // the SDP, deflated and base64url'd, so the code is short enough to paste
  const s = new Blob([JSON.stringify(obj)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const b = new Uint8Array(await new Response(s).arrayBuffer());
  let bin = ''; for (const x of b) bin += String.fromCharCode(x);
  return 'NBA2K13-' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function unpack(code) {
  const t = code.trim().replace(/^NBA2K13-/, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '==='.slice((t.length + 3) % 4)); const b = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  const s = new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return JSON.parse(await new Response(s).text());
}
const gathered = (p) => new Promise((res) => {
  if (p.iceGatheringState === 'complete') return res();
  const t = setTimeout(res, 4000);   // send what was found so far after 4 s
  p.addEventListener('icegatheringstatechange', () => { if (p.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
});

function setLink(up) {
  linked = up;
  M()?._psp_net_link?.(up ? 1 : 0);
  statusCb(up ? 'Linked with the other player. Start an ad hoc game in NBA 2K13 on both sides.' : 'Not linked.');
}
function attach(ch) {
  dc = ch; dc.binaryType = 'arraybuffer';
  dc.onopen = () => setLink(true);
  dc.onclose = () => setLink(false);
  dc.onmessage = (e) => { pending.push(new Uint8Array(e.data)); pump(); };
  clearInterval(pumpTimer); pumpTimer = setInterval(pump, 4);
}
// move frames between the game and the data channel
function pump() {
  const m = M(); if (!m?._psp_net_io) return;
  if (linked && !(m._psp_net_state() & 32)) m._psp_net_link(1);   // the game started after the link
  const io = m._psp_net_io();
  while (pending.length) {
    const f = pending[0]; m.HEAPU8.set(f, io);
    if (!m._psp_net_rx_push(f.length)) break;   // the game's inbox is full: try again next time
    pending.shift();
  }
  if (dc?.readyState !== 'open') return;
  for (let n; dc.bufferedAmount < 4 << 20 && (n = m._psp_net_tx_pop()) >= 0;) dc.send(m.HEAPU8.slice(io, io + n));
}
function fresh() {
  try { pc?.close(); } catch {}
  pc = new RTCPeerConnection({ iceServers: ICE });
  pc.onconnectionstatechange = () => { if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) setLink(false); };
  return pc;
}

// host: make the first code
export async function host() {
  const p = fresh(); attach(p.createDataChannel('adhoc', { ordered: true }));
  await p.setLocalDescription(await p.createOffer()); await gathered(p);
  return pack({ t: 'o', sdp: p.localDescription.sdp });
}
// guest: read the host's code, make the reply code
export async function join(code) {
  const o = await unpack(code); if (o.t !== 'o') throw new Error('That is a reply code. Paste the code from the player who hosts.');
  const p = fresh(); p.ondatachannel = (e) => attach(e.channel);
  await p.setRemoteDescription({ type: 'offer', sdp: o.sdp });
  await p.setLocalDescription(await p.createAnswer()); await gathered(p);
  return pack({ t: 'a', sdp: p.localDescription.sdp });
}
// host: read the guest's reply code
export async function finish(code) {
  const a = await unpack(code); if (a.t !== 'a') throw new Error('That is a host code. Paste the reply code from the other player.');
  if (!pc) throw new Error('Press Host first.');
  await pc.setRemoteDescription({ type: 'answer', sdp: a.sdp });
}
// ---- 6-character room codes -------------------------------------------------------------
// The two browsers still connect directly (WebRTC). Only the small connection offer/answer passes through
// the free public ntfy.sh relay, on a topic named after the room code, so players type 6 characters
// instead of pasting long codes. Game traffic never goes through the relay.
const RELAY = 'https://ntfy.sh/', ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const topic = (c) => 'nba2k13-adhoc-' + c;
let roomTimer = 0;
export const normalizeRoom = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
export const isRoomCode = (s) => /^[A-Z2-9]{6}$/.test(normalizeRoom(s)) && normalizeRoom(s).length === 6 && s.trim().length <= 8;
async function relayPost(c, text) {
  const r = await fetch(RELAY + topic(c), { method: 'POST', body: text });
  if (!r.ok) throw new Error('relay answered ' + r.status);
}
async function relayRead(c, prefix) {   // newest message that starts with prefix, or null
  const r = await fetch(RELAY + topic(c) + '/json?poll=1&since=all', { cache: 'no-store' });
  if (!r.ok) throw new Error('relay answered ' + r.status);
  const msgs = (await r.text()).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((m) => m?.event === 'message' && typeof m.message === 'string' && m.message.startsWith(prefix));
  return msgs.length ? msgs[msgs.length - 1].message.slice(prefix.length) : null;
}
export async function hostRoom() {
  clearInterval(roomTimer);
  let code = ''; for (const b of crypto.getRandomValues(new Uint8Array(6))) code += ALPHA[b % ALPHA.length];
  const offer = await host();
  await relayPost(code, 'O:' + offer);
  const t0 = Date.now(); let busy = false;
  roomTimer = setInterval(async () => {
    if (busy) return; busy = true;
    try {
      if (linked || Date.now() - t0 > 10 * 60e3) { clearInterval(roomTimer); return; }
      const a = await relayRead(code, 'A:');
      if (a) { clearInterval(roomTimer); await finish(a); statusCb('Connecting…'); }
    } catch {} finally { busy = false; }
  }, 2000);
  return code;
}
export async function joinRoom(input) {
  const code = normalizeRoom(input);
  let offer = null;
  for (let i = 0; i < 3 && !offer; i++) { offer = await relayRead(code, 'O:'); if (!offer) await new Promise((r) => setTimeout(r, 1000)); }
  if (!offer) throw new Error('No game found for code ' + code + '. Check it with the host.');
  await relayPost(code, 'A:' + await join(offer));
}
export function leave() { clearInterval(roomTimer); try { dc?.close(); pc?.close(); } catch {} pc = dc = null; setLink(false); }
export const onStatus = (f) => { statusCb = f; };
export const isLinked = () => linked;

// the game's "waiting for players" step (its ad hoc connection dialog), shown over the game
let overlay = null;
setInterval(() => {
  const s = M()?._psp_net_state?.() ?? 0, waiting = (s & 16) && !(s & 64);
  if (waiting && !overlay) {
    overlay = document.createElement('div'); overlay.className = 'net-wait';
    overlay.innerHTML = `<div><b>Waiting for the other player…</b><span>${linked ? 'Linked. The other player needs to choose the same ad hoc game.' : 'Link with the other player first: Settings › Network.'}</span><button type="button">Cancel</button></div>`;
    overlay.querySelector('button').onclick = () => M()?._psp_net_cancel?.();
    (document.getElementById('stage') || document.body).appendChild(overlay);
  } else if (!waiting && overlay) { overlay.remove(); overlay = null; }
  else if (overlay) overlay.querySelector('span').textContent = linked ? 'Linked. The other player needs to choose the same ad hoc game.' : 'Link with the other player first: Settings › Network.';
}, 250);
