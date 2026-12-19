// Vision Jutsu core (extension build): camera frame → person cut-out (engine worker) → jutsu
// effects → output frame for the meeting. Driven by camera frames, not by the screen refresh, so it
// keeps running while the meeting tab is in the background.
import { EFFECTS, W, H, GW, GH, makeAssets, useImages } from './effects.js';
import * as sound from './sound.js';

function canvas(w, h, opts) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d', opts)];
}
const SW = 640, SH = 360; // what the models see

const [out, octx] = canvas(W, H, { alpha: false });
const slots = [0, 1, 2, 3].map(() => canvas(W, H, { alpha: false }));
const slotTs = [0, 0, 0, 0];
let frameC = slots[0][0];
const [personC, personX] = canvas(W, H);
const [plateC, plateX] = canvas(W, H);
const [roomC, roomX] = canvas(W, H, { alpha: false });
const [learnC, learnX] = canvas(W, H);
const [dilC, dilX] = canvas(W / 4, H / 4);
const [featherC, featherX] = canvas(SW, SH);
const lv = [canvas(320, 180), canvas(80, 45), canvas(20, 12), canvas(5, 3, { willReadFrequently: true }), canvas(1, 1)];
const fl = lv.map(([c]) => canvas(c.width, c.height));
const [hardC, hardX] = canvas(W, H);
const [gridC, gridX] = canvas(GW, GH, { willReadFrequently: true });
const [probeC, probeX] = canvas(64, 36, { willReadFrequently: true });
const small = new OffscreenCanvas(SW, SH);
const smallX = small.getContext('2d', { alpha: false });
let maskC = null, maskX = null, maskImg = null;

const state = {
  effect: EFFECTS[0], handsOn: true,
  fps: 0, segMs: 0, handMs: 0, roomKnown: 0,
  handsSeen: 0, gesture: '', ready: false, delegate: '', engineError: '',
};
let hooks = { emit: () => {}, notify: () => {}, changed: () => {} };
export function setHooks(h) { hooks = { ...hooks, ...h }; }

// ---------------- Environment handed to effects ----------------
const env = {
  W, H, assets: makeAssets(), room: roomC, boundsCache: null,
  get frame() { return frameC; },
  get person() { return personC; },
  snapshot() {
    const img = document.createElement('canvas');
    img.width = W; img.height = H;
    img.getContext('2d').drawImage(personC, 0, 0);
    return { img, ...this.measure() };
  },
  measure() {
    gridX.clearRect(0, 0, GW, GH);
    if (maskC) gridX.drawImage(maskC, 0, 0, GW, GH);
    const d = gridX.getImageData(0, 0, GW, GH).data;
    const grid = new Float32Array(GW * GH);
    let minX = GW, minY = GH, maxX = -1, maxY = -1;
    for (let i = 0; i < grid.length; i++) {
      const a = d[i * 4 + 3] / 255;
      grid[i] = a;
      if (a > 0.45) {
        const x = i % GW, y = (i / GW) | 0;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    const s = W / GW;
    const found = maxX >= 0 && (maxX - minX) * (maxY - minY) > 60;
    const bounds = found
      ? { x: minX * s, y: minY * s, w: (maxX - minX + 1) * s, h: (maxY - minY + 1) * s }
      : { x: W * 0.32, y: H * 0.18, w: W * 0.36, h: H * 0.82 };
    bounds.cx = bounds.x + bounds.w / 2;
    return { grid, bounds, found };
  },
};

// ---------------- Jutsu state machine ----------------
const tp = {
  state: 'visible', start: 0, active: null, goneAt: 0,
  busy() { return this.state === 'vanishing' || this.state === 'appearing'; },
  trigger() {
    if (!state.ready || this.busy() || capturing) return;
    const appearing = this.state === 'gone';
    this.active = state.effect;
    buildRoom();
    this.active.begin(env, appearing);
    sound.initAudio();
    sound.play(this.active.sound, appearing);
    this.state = appearing ? 'appearing' : 'vanishing';
    this.start = performance.now();
    hooks.changed();
  },
  frame(now) {
    if (this.busy()) {
      const age = (now - this.start) / 1000;
      if (age >= this.active.duration) {
        this.state = this.state === 'vanishing' ? 'gone' : 'visible';
        this.goneAt = now;
        if (this.state === 'visible' && pendingPick) pickById(pendingPick);
        hooks.changed();
      } else {
        this.active.render(octx, age, this.state === 'appearing', env);
        return;
      }
    }
    if (this.state === 'gone') {
      octx.drawImage(roomC, 0, 0);
      this.active.gone?.(octx, env, (now - this.goneAt) / 1000);
    } else {
      octx.drawImage(frameC, 0, 0);
    }
  },
};

// ---------------- Engine (tracking worker in the extension frame) ----------------
const MAX_INFLIGHT = 2; // two frames at the tracker: it keeps working while the meeting page is busy
let port = null, inflight = 0, frameId = 0, lastTs = 0, waiting = null, results = 0;
export function connectEngine(p) {
  port = p;
  state.ready = false; inflight = 0; waiting?.close(); waiting = null;
  port.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') {
      state.delegate = m.delegate;
      for (const [k, v] of Object.entries(m.sounds || {})) sound.provideClip(k, v);
      useImages(env.assets, m.images || {});
      state.ready = true;
      hooks.changed();
    } else if (m.type === 'result') onResult(m);
    else if (m.type === 'error') { inflight = Math.max(0, inflight - 1); console.warn('[vision-jutsu] engine:', m.message); }
    else if (m.type === 'fatal') { state.engineError = m.message; console.error('[vision-jutsu] engine failed:', m.message); hooks.changed(); }
  };
}

function drawCover(x, src, sw, sh) {
  const s = Math.max(W / sw, H / sh), dw = sw * s, dh = sh * s;
  x.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
}
// Called for every camera frame. Takes ownership of the VideoFrame.
export const counters = { in: 0, sent: 0, results: 0, out: 0 };
export function processFrame(vf) {
  counters.in++;
  if (!state.ready) {
    // still warming up: pass the camera straight through so the meeting sees you at once
    drawCover(octx, vf, vf.displayWidth, vf.displayHeight);
    const ts = vf.timestamp; vf.close();
    hooks.emit(out, ts);
    return;
  }
  if (inflight >= MAX_INFLIGHT) { waiting?.close(); waiting = vf; return; } // keep only the newest frame
  send(vf);
}
function send(vf) {
  const id = frameId++;
  const [slotC, slotX] = slots[id % 4];
  drawCover(slotX, vf, vf.displayWidth, vf.displayHeight);
  slotTs[id % 4] = vf.timestamp;
  vf.close();
  smallX.drawImage(slotC, 0, 0, SW, SH);
  const ts = Math.max(lastTs + 1, Math.round(performance.now()));
  lastTs = ts;
  inflight++;
  counters.sent++;
  const bitmap = small.transferToImageBitmap();
  port.postMessage({ type: 'frame', bitmap, id, ts, hands: state.handsOn && !tp.busy() }, [bitmap]);
}

let boundsT = 0, learnTick = 0, roomT = 0, fpsT = performance.now(), roomDirty = true;
function onResult(m) {
  const tMain = performance.now();
  inflight = Math.max(0, inflight - 1);
  counters.results++;
  results++;
  frameC = slots[m.id % 4][0];
  if (!maskC || maskC.width !== m.w || maskC.height !== m.h) {
    [maskC, maskX] = canvas(m.w, m.h);
    maskImg = maskX.createImageData(m.w, m.h);
    maskImg.data.fill(255);
  }
  const d = maskImg.data, a = m.alpha;
  for (let i = 0; i < a.length; i++) d[i * 4 + 3] = a[i];
  maskX.putImageData(maskImg, 0, 0);
  state.segMs = state.segMs * 0.85 + m.segMs * 0.15;
  if (m.handMs > 0.01) state.handMs = state.handMs * 0.85 + m.handMs * 0.15;
  const now = performance.now();
  try {
    buildPerson();
    learnRoom();
    gestures(m.hands, now, !tp.busy() && state.handsOn);
    if (now - boundsT > 200 && tp.state === 'visible') { const s = env.measure(); if (s.found) env.boundsCache = s.bounds; boundsT = now; }
    roomDirty = true;
    if (now - roomT > 700) { measureRoom(); if (tp.state === 'visible') buildRoom(); roomT = now; }
    if (roomDirty && tp.state !== 'visible') { buildRoom(); roomDirty = false; }
    tp.frame(now);
  } catch (e) {
    console.error('[vision-jutsu]', e);
    octx.drawImage(frameC, 0, 0);
  }
  hooks.emit(out, slotTs[m.id % 4]);
  state.mainMs = (state.mainMs || 0) * 0.9 + (performance.now() - tMain) * 0.1;
  if (now - fpsT > 1000) { state.fps = results * 1000 / (now - fpsT); results = 0; fpsT = now; }
  if (waiting) { const vf = waiting; waiting = null; send(vf); }
}

function buildPerson() {
  featherX.clearRect(0, 0, SW, SH);
  featherX.filter = 'blur(1px)';
  featherX.drawImage(maskC, 0, 0, SW, SH);
  featherX.filter = 'none';
  personX.globalCompositeOperation = 'copy';
  personX.imageSmoothingQuality = 'high';
  personX.drawImage(featherC, 0, 0, W, H);
  personX.globalCompositeOperation = 'source-in';
  personX.drawImage(frameC, 0, 0);
  personX.globalCompositeOperation = 'source-over';
}

// ---------------- Room memory ----------------
let capturedOnce = false, cap = null, capturing = false;
function exclusionLayer() {
  dilX.clearRect(0, 0, dilC.width, dilC.height);
  dilX.filter = 'blur(9px)';
  for (let i = 0; i < 2; i++) dilX.drawImage(maskC, 0, 0, dilC.width, dilC.height);
  dilX.filter = 'none';
  dilX.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 3; i++) dilX.drawImage(dilC, 0, 0);
  dilX.globalCompositeOperation = 'source-over';
  learnX.globalCompositeOperation = 'copy';
  learnX.drawImage(frameC, 0, 0);
  learnX.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 3; i++) learnX.drawImage(dilC, 0, 0, W, H);
  learnX.globalCompositeOperation = 'destination-in';
  for (let i = 0; i < 3; i++) learnX.drawImage(learnC, 0, 0);
  learnX.globalCompositeOperation = 'source-over';
  return learnC;
}
function personCoverage() {
  const { grid } = env.measure();
  let k = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] > 0.5) k++;
  return k / grid.length;
}
function learnRoom() {
  if (cap) return captureStep();
  if (capturedOnce || tp.state !== 'visible' || learnTick++ % 2) return;
  plateX.globalAlpha = 0.2;
  plateX.drawImage(exclusionLayer(), 0, 0);
  plateX.globalAlpha = 1;
}
function captureStep() {
  plateX.globalAlpha = cap.good === 0 ? 1 : 1 / (cap.good + 1);
  plateX.drawImage(frameC, 0, 0);
  plateX.globalAlpha = 1;
  cap.good++;
  cap.cover = Math.max(cap.cover, personCoverage());
  if (cap.good >= 15 || performance.now() - cap.start > 2500) finishCapture(cap.cover < 0.08);
}
function roomAverage() {
  const [c, x] = lv[lv.length - 2];
  const d = x.getImageData(0, 0, c.width, c.height).data;
  let r = 0, g = 0, b = 0, a = 0;
  for (let i = 0; i < d.length; i += 4) { const w = d[i + 3]; r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; a += w; }
  return a ? `rgb(${r / a | 0},${g / a | 0},${b / a | 0})` : '#000';
}
function buildRoom() {
  hardX.globalCompositeOperation = 'copy';
  hardX.drawImage(plateC, 0, 0);
  hardX.globalCompositeOperation = 'destination-in';
  for (const [dx, dy] of [[0, 0], [9, 0], [-9, 0], [0, 9], [0, -9], [6, 6], [-6, 6], [6, -6], [-6, -6]]) hardX.drawImage(plateC, dx, dy);
  hardX.globalCompositeOperation = 'source-over';
  let src = hardC;
  for (const [c, x] of lv) {
    x.globalCompositeOperation = 'copy';
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, 0, 0, c.width, c.height);
    x.globalCompositeOperation = 'destination-in';
    x.drawImage(c, 0, 0); x.drawImage(c, 0, 0);
    x.globalCompositeOperation = 'source-over';
    for (let k = 0; k < 7; k++) x.drawImage(c, 0, 0);
    src = c;
  }
  for (let i = lv.length - 1; i >= 0; i--) {
    const [fc, fx] = fl[i];
    fx.globalCompositeOperation = 'copy';
    fx.imageSmoothingQuality = 'high';
    if (i < lv.length - 1) fx.drawImage(fl[i + 1][0], 0, 0, fc.width, fc.height);
    else { fx.fillStyle = roomAverage(); fx.fillRect(0, 0, fc.width, fc.height); }
    fx.globalCompositeOperation = 'source-over';
    fx.drawImage(lv[i][0], 0, 0);
  }
  roomX.globalCompositeOperation = 'copy';
  roomX.imageSmoothingQuality = 'high';
  roomX.drawImage(fl[0][0], 0, 0, W, H);
  roomX.globalCompositeOperation = 'source-over';
  roomX.filter = 'blur(2px)';
  roomX.drawImage(hardC, 0, 0);
  roomX.filter = 'none';
  roomX.drawImage(hardC, 0, 0);
}
function measureRoom() {
  probeX.clearRect(0, 0, 64, 36);
  probeX.drawImage(plateC, 0, 0, 64, 36);
  const d = probeX.getImageData(0, 0, 64, 36).data;
  let k = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 200) k++;
  state.roomKnown = k / (64 * 36);
}

// ---------------- Hand signs ----------------
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const toPx = (hand) => hand.map(([x, y]) => [x * W, y * H]);
const mean = (pts, idx) => { let x = 0, y = 0; for (const i of idx) { x += pts[i][0]; y += pts[i][1]; } return [x / idx.length, y / idx.length]; };
const palmSize = (p) => Math.max(dist(p[5], p[17]), dist(p[0], p[9]));
function handSeal(P) {
  if (P.length < 2) return false;
  const [a, b] = P;
  const sa = palmSize(a), sb = palmSize(b);
  if (Math.min(sa, sb) < 8 || Math.max(sa, sb) > Math.min(sa, sb) * 2.6) return false;
  const size = (sa + sb) / 2;
  const pa = mean(a, [0, 5, 9, 13, 17]), pb = mean(b, [0, 5, 9, 13, 17]);
  const ta = mean(a, [8, 12, 16, 20]), tb = mean(b, [8, 12, 16, 20]);
  return dist(pa, pb) < size * 1.8 && dist(ta, tb) < size * 2.1;
}
function straight(p, j) {
  let len = 0;
  for (let i = 0; i < 3; i++) len += dist(p[j[i]], p[j[i + 1]]);
  return len > 1e-6 && dist(p[j[0]], p[j[3]]) / len > 0.74;
}
function headBox() {
  const b = env.boundsCache;
  if (!b) return null;
  const hw = Math.max(b.w * 0.45, 150), hh = b.h * 0.36;
  return { x: b.cx - hw / 2, y: b.y - hh * 0.3, w: hw, h: hh };
}
function gokuPose(P) {
  const head = headBox();
  if (!head) return false;
  for (const p of P) {
    const s = palmSize(p);
    if (s < 10) continue;
    // a real hand at your forehead is a fair fraction of your head's width: skips tiny phantom 'hands'
    if (s < head.w * 0.18 || s > head.w * 0.9) continue;
    if (!straight(p, [5, 6, 7, 8]) || !straight(p, [9, 10, 11, 12])) continue;
    if (straight(p, [13, 14, 15, 16]) && straight(p, [17, 18, 19, 20])) continue;
    if (dist(p[8], p[12]) > s * 0.7) continue;
    const tip = [(p[8][0] + p[12][0]) / 2, (p[8][1] + p[12][1]) / 2];
    if (tip[0] > head.x && tip[0] < head.x + head.w && tip[1] > head.y && tip[1] < head.y + head.h) return true;
  }
  return false;
}
// Fires once a pose has been held steadily for holdMs: seen in at least minFrames frames and in 80% of
// the frames since it started. When a busy meeting page slows frames down, one dropped frame per hold
// is forgiven; otherwise any miss starts over, so scattered false sightings never add up.
function gate(holdMs, minFrames, releaseMs, graceMs = 140) {
  return {
    hits: 0, total: 0, missed: 0, start: 0, last: 0, armed: true, off: 0, prev: 0, dt: 33,
    reset() { this.hits = 0; this.total = 0; this.missed = 0; this.start = 0; },
    update(on, now) {
      if (this.prev) this.dt = this.dt * 0.8 + Math.min(200, now - this.prev) * 0.2; // typical time between frames
      this.prev = now;
      if (!on) {
        // at a normal frame rate any miss starts over (like the desktop app); only when frames are
        // scarce (< ~24 fps) is a single dropped frame forgiven
        const allowed = this.dt > 42 ? 1 : 0;
        if (this.hits) { this.total++; if (++this.missed > allowed || now - this.last > graceMs) this.reset(); }
        if (!this.off) this.off = now;
        if (now - this.off > releaseMs) this.armed = true;
        return false;
      }
      this.off = 0; this.last = now;
      if (!this.armed) return false;
      if (!this.hits) this.start = now;
      this.hits++; this.total++;
      if (this.hits < minFrames || now - this.start < holdMs || this.hits < this.total * 0.8) return false;
      this.armed = false; this.reset();
      return true;
    },
  };
}
// desktop app at 30 fps: palms together 3 frames (~0.1 s), two fingers on forehead 7 frames (~0.23 s)
const sealGate = gate(60, 3, 400), gokuGate = gate(195, 5, 400);
let apartT = -1e9;
function gestures(raw, now, active) {
  if (!active) { state.handsSeen = raw.length; state.gesture = ''; return; }
  const P = raw.map(toPx);
  state.handsSeen = P.length;
  if (P.length >= 2) {
    const sz = (palmSize(P[0]) + palmSize(P[1])) / 2;
    const d = dist(mean(P[0], [0, 5, 9, 13, 17]), mean(P[1], [0, 5, 9, 13, 17]));
    if (d > sz * 2.2) apartT = now;
  }
  const seal = P.length >= 2 && now - apartT < 2000 && handSeal(P);
  const goku = !seal && gokuPose(P);
  state.gesture = seal ? 'seal' : goku ? 'goku' : '';
  if (sealGate.update(seal, now)) {
    apartT = -1e9;
    if (state.effect.id === 'goku' && tp.state === 'visible') pickById(chosen === 'goku' ? EFFECTS[0].id : chosen);
    tp.trigger();
  }
  if (gokuGate.update(goku, now)) {
    if (tp.state === 'visible') pickById('goku');
    tp.trigger();
  }
}

// ---------------- Commands from the extension popup / shortcuts ----------------
let chosen = EFFECTS[0].id, pendingPick = null; // the jutsu picked in the popup
function pickById(id) {
  const e = EFFECTS.find((x) => x.id === id);
  if (!e) return;
  if (tp.busy()) { pendingPick = id; return; } // mid-jutsu: switch as soon as it ends
  pendingPick = null;
  state.effect = e;
  hooks.changed();
}
let capTimer = 0;
function capture() {
  if (capturing || !state.ready || tp.state !== 'visible') {
    if (!state.ready) hooks.notify({ text: 'Still warming up. Try again in a second.', kind: 'warn' });
    else if (tp.state !== 'visible') hooks.notify({ text: 'Reappear first, then capture the room.', kind: 'warn' });
    return;
  }
  capturing = true;
  let n = 5;
  hooks.notify({ text: 'Step completely out of view…', countdown: n, ms: 1500 });
  hooks.changed();
  capTimer = setInterval(() => {
    n--;
    if (n > 0) { hooks.notify({ text: 'Step completely out of view…', countdown: n, ms: 1500 }); return; }
    clearInterval(capTimer);
    hooks.notify({ text: 'Capturing the empty room… stay out of view', countdown: '📸', ms: 4000 });
    cap = { start: performance.now(), good: 0, cover: 0 };
  }, 1000);
}
function finishCapture(ok) {
  cap = null;
  capturing = false;
  capturedOnce = true;
  measureRoom();
  roomDirty = true;
  hooks.notify(ok
    ? { text: '✓ Room captured. You’ll vanish into a clean room.', kind: 'ok' }
    : { text: 'Someone was still in the shot. Captured anyway: recapture if you see a ghost.', kind: 'warn', ms: 7000 });
  hooks.changed();
}
export function command(c) {
  if (c.cmd === 'vanish') {
    if (!state.ready) return hooks.notify({ text: 'Vision Jutsu is still warming up…', kind: 'warn' });
    tp.trigger();
  } else if (c.cmd === 'capture') capture();
  else if (c.cmd === 'pick') { chosen = c.effect; if (tp.state === 'visible') pickById(c.effect); else pendingPick = c.effect; }
  else if (c.cmd === 'reset-room') { capturedOnce = false; plateX.clearRect(0, 0, W, H); hooks.changed(); }
}
export function applySettings(s) {
  if (s.effect) { chosen = s.effect; pickById(s.effect); }
  if ('handsOn' in s) state.handsOn = !!s.handsOn;
  if ('soundOn' in s) sound.setEnabled(!!s.soundOn);
  if ('volume' in s) sound.setVolume(Number(s.volume));
  if ('shing' in s) sound.setShing(Number(s.shing));
}
export function status() {
  return {
    ready: state.ready, engineError: state.engineError, effect: state.effect.id, jutsu: tp.state,
    handsSeen: state.handsSeen, gesture: state.gesture, fps: Math.round(state.fps),
    segMs: Math.round(state.segMs), handMs: Math.round(state.handMs), delegate: state.delegate,
    captured: capturedOnce, capturing, roomKnown: Math.round(state.roomKnown * 100), counters, mainMs: Math.round((state.mainMs || 0) * 10) / 10,
  };
}
export const effectList = EFFECTS.map((e) => ({ id: e.id, name: e.name, from: e.from, icon: e.icon, tint: e.tint, desc: e.desc }));
export { sound };
// for the self-test page only
export const debug = { tp, env, state, roomC, plateC };
