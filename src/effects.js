// Jutsu effects (extension build). Same effects as the desktop app. It uses the desktop app's crow
// sheet and log picture when they are bundled, and drawn-in-code stand-ins when they are not.
//
// Each effect: { duration, sound, begin(env, appearing), render(ctx, age, appearing, env), gone?(ctx, env, t) }
// render() draws the whole output frame. env.room = the empty room, env.person = live cut-out,
// env.snapshot() freezes the person (image + 320×180 matte + bounding box).

export const W = 1280, H = 720;
export const GW = 320, GH = 180;           // matte grid (4 px per cell), as in itachi_effect.py
const GS = W / GW;
const S = Math.min(W / 960, H / 540);      // his constants were tuned for 960×540
const TAU = Math.PI * 2;

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const easeOut = (t) => { t = clamp(t); const u = 1 - t; return 1 - u * u * u; };
const pulse = (t, c, w) => Math.exp(-(((t - c) / w) ** 2));
function rng(seed) { // mulberry32 – repeatable randomness so shapes don't flicker
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.u = (lo, hi) => lo + next() * (hi - lo);
  return next;
}
const newSeed = () => (Math.random() * 1e9) | 0;
function canvas(w = W, h = H) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function upsample(src, sw, sh, dw, dh) { // bilinear
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const fy = (y / (dh - 1)) * (sh - 1), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = (x / (dw - 1)) * (sw - 1), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      const a = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
      const b = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
      out[y * dw + x] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}
function gauss(r) { return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(TAU * r()); }
function bolt(r, x1, y1, x2, y2, disp, depth, segs = []) {
  if (depth === 0) { segs.push([x1, y1, x2, y2]); return segs; }
  const mx = (x1 + x2) / 2 + gauss(r) * disp, my = (y1 + y2) / 2 + gauss(r) * disp;
  bolt(r, x1, y1, mx, my, disp / 2, depth - 1, segs);
  bolt(r, mx, my, x2, y2, disp / 2, depth - 1, segs);
  return segs;
}
function strokeGlow(ctx, segs, color, width, blur, core) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [a, b, c, d] of segs) { ctx.moveTo(a, b); ctx.lineTo(c, d); }
  ctx.shadowColor = color; ctx.shadowBlur = blur;
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
  if (core) { ctx.shadowBlur = 0; ctx.strokeStyle = core; ctx.lineWidth = Math.max(1, width / 2.5); ctx.stroke(); }
  ctx.restore();
}
// Solid-colour silhouette of a cut-out
function silhouette(img, color) {
  const c = canvas(), x = c.getContext('2d');
  x.drawImage(img, 0, 0);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = color; x.fillRect(0, 0, W, H);
  return c;
}
const scratch = canvas(), scratchX = scratch.getContext('2d');

// ===================== Assets (all drawn here: no image files) =====================
export function makeAssets() {
  return { crows: makeCrows(), log: makeLog(), leaves: makeLeaves() };
}
// Swap in the desktop app's pictures (ImageBitmaps from the engine) once they arrive.
export function useImages(assets, { crowSheet, log } = {}) {
  if (crowSheet) { const c = cutCrows(crowSheet); if (c.sprites.length) assets.crows = c; }
  if (log) assets.log = log;
}
// A crow in flight, side view, facing right. lift: +1 wings raised high … -1 wings pressed down.
// Drawn in a 176×128 design box, rendered at 2× into a 352×256 sprite.
function drawCrow(x, lift) {
  const INK = '#100e14', FAR = '#08070a', EDGE = 'rgba(120,130,170,.35)';
  const wing = (lf, far) => {
    const sx = far ? 96 : 90, sy = far ? 57 : 61;
    const flat = 1 - Math.abs(lf), tx = -26 - 36 * flat, ty = -lf * 52 + 8 * flat;
    const len = Math.hypot(tx, ty), dx = tx / len, dy = ty / len;
    let nx = dy, ny = -dx; if (nx > 0) { nx = -nx; ny = -ny; }     // trailing side faces the tail
    const R1 = [sx + 14, sy - 3], R2 = [sx - 26, sy + 4], T = [sx + tx, sy + ty];
    x.beginPath();
    x.moveTo(...R1);
    // leading edge: a gentle arc out to the wing tip
    x.quadraticCurveTo(sx + tx * 0.42 - nx * 20, sy + ty * 0.42 - ny * 20, T[0], T[1]);
    // primaries: five long finger feathers fanning back from the tip
    for (let k = 1; k <= 5; k++) {
      const u = k / 6;
      const bx = T[0] + (R2[0] - T[0]) * u * 0.55, by = T[1] + (R2[1] - T[1]) * u * 0.55;
      const fl = 22 - k * 2;                                      // finger length
      x.lineTo(bx + nx * 6, by + ny * 6);                         // notch
      x.lineTo(bx + nx * fl + dx * 7, by + ny * fl + dy * 7);     // finger tip, swept out
    }
    // secondaries: a scalloped edge back to the body
    const M = [T[0] + (R2[0] - T[0]) * 0.62 + nx * 16, T[1] + (R2[1] - T[1]) * 0.62 + ny * 16];
    x.quadraticCurveTo(M[0] + nx * 8, M[1] + ny * 8, R2[0], R2[1]);
    x.closePath();
    x.fillStyle = far ? FAR : INK; x.fill();
    if (!far) { x.strokeStyle = EDGE; x.lineWidth = 1; x.stroke(); }
  };
  x.save();
  x.scale(2, 2);
  x.lineJoin = 'round';
  wing(lift * 0.9, true);
  // tail fan
  x.fillStyle = INK;
  x.beginPath(); x.moveTo(64, 59); x.lineTo(18, 47); x.lineTo(16, 54); x.lineTo(10, 58); x.lineTo(12, 65); x.lineTo(9, 71); x.lineTo(16, 75); x.lineTo(18, 82); x.lineTo(64, 71); x.closePath(); x.fill();
  // body + head
  x.beginPath(); x.ellipse(88, 64, 36, 15, -0.1, 0, Math.PI * 2); x.fill();
  x.beginPath(); x.arc(123, 54, 12, 0, Math.PI * 2); x.fill();
  x.beginPath(); x.ellipse(110, 59, 12, 9, -0.4, 0, Math.PI * 2); x.fill(); // neck
  // beak
  x.fillStyle = '#1d1b20';
  x.beginPath(); x.moveTo(131, 48); x.quadraticCurveTo(149, 50, 160, 58); x.quadraticCurveTo(146, 60, 131, 61); x.closePath(); x.fill();
  // glossy sheen on the back and an eye
  x.strokeStyle = EDGE; x.lineWidth = 1.2;
  x.beginPath(); x.ellipse(90, 61, 28, 8, -0.12, Math.PI * 1.08, Math.PI * 1.85); x.stroke();
  x.fillStyle = '#8a8f9c'; x.beginPath(); x.arc(126, 52.5, 1.6, 0, Math.PI * 2); x.fill();
  wing(lift, false);
  x.restore();
}
function makeCrows() {
  // five poses through one wing beat (pose 2 = wings level, used for the body-hole stamp)
  const sprites = [1, 0.55, 0.05, -0.5, -0.95].map((lift) => {
    const c = canvas(352, 256), x = c.getContext('2d');
    drawCrow(x, lift);
    return c;
  });
  const stamp = canvas(44, 32), st = stamp.getContext('2d', { willReadFrequently: true });
  st.drawImage(sprites[2], 0, 0, 44, 32);
  const sd = st.getImageData(0, 0, 44, 32).data, alpha = new Uint8Array(44 * 32);
  for (let i = 0; i < alpha.length; i++) alpha[i] = sd[i * 4 + 3];
  return { sprites, stamp: { w: 44, h: 32, alpha } };
}
// A cel-shaded wooden log standing on end (Kawarimi's substitute), 300×480.
function makeLog() {
  const c = canvas(300, 480), x = c.getContext('2d');
  const r = rng(77);
  const L = 48, R = 252, TOP = 70, BOT = 430, RY = 30;
  // bark body
  const g = x.createLinearGradient(L, 0, R, 0);
  g.addColorStop(0, '#3f2512'); g.addColorStop(0.28, '#7a4d28'); g.addColorStop(0.55, '#8f5e33'); g.addColorStop(1, '#3a2110');
  x.fillStyle = g;
  x.beginPath();
  x.moveTo(L, TOP); x.lineTo(L, BOT); x.ellipse(150, BOT, (R - L) / 2, RY, 0, Math.PI, 0, true); x.lineTo(R, TOP);
  x.closePath(); x.fill();
  // bark grooves
  x.save(); x.clip();
  for (let i = 0; i < 16; i++) {
    const bx = L + 8 + r() * (R - L - 16);
    x.strokeStyle = r() < 0.5 ? 'rgba(30,16,6,.55)' : 'rgba(150,105,60,.35)';
    x.lineWidth = 2 + r() * 3;
    x.beginPath(); x.moveTo(bx, TOP + r() * 40);
    let y = TOP + 20;
    while (y < BOT + 20) { y += 30 + r() * 40; x.lineTo(bx + (r() - 0.5) * 10, y); }
    x.stroke();
  }
  x.restore();
  // a cut branch stub
  x.fillStyle = '#6b4222';
  x.beginPath(); x.ellipse(R - 6, 250, 22, 14, -0.3, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#d3a66c'; x.beginPath(); x.ellipse(R + 6, 246, 9, 12, -0.3, 0, Math.PI * 2); x.fill();
  // top: fresh-cut wood with growth rings
  x.fillStyle = '#5a3417'; x.beginPath(); x.ellipse(150, TOP, (R - L) / 2, RY, 0, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#e0b97f'; x.beginPath(); x.ellipse(150, TOP, (R - L) / 2 - 10, RY - 6, 0, 0, Math.PI * 2); x.fill();
  x.strokeStyle = 'rgba(150,100,50,.75)'; x.lineWidth = 2;
  for (let k = 1; k <= 5; k++) { x.beginPath(); x.ellipse(150 + k, TOP + 1, ((R - L) / 2 - 10) * k / 6, (RY - 6) * k / 6, 0, 0, Math.PI * 2); x.stroke(); }
  x.strokeStyle = 'rgba(120,75,35,.6)'; x.beginPath(); x.moveTo(150, TOP); x.lineTo(205, TOP - 10); x.stroke(); // a crack
  // ink outline (anime look)
  x.strokeStyle = '#24140a'; x.lineWidth = 5;
  x.beginPath(); x.ellipse(150, TOP, (R - L) / 2, RY, 0, 0, Math.PI * 2); x.stroke();
  x.beginPath(); x.moveTo(L, TOP); x.lineTo(L, BOT); x.ellipse(150, BOT, (R - L) / 2, RY, 0, Math.PI, 0, true); x.lineTo(R, TOP); x.stroke();
  return c;
}
// Split the 5-pose sheet into separate sprites (like load_crow_sprites), 2× his 176×128 cell.
function cutCrows(sheet) {
  const c = canvas(sheet.width, sheet.height), x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(sheet, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data;
  const colHas = new Uint8Array(c.width);
  for (let col = 0; col < c.width; col++) {
    for (let row = 0; row < c.height; row += 2) if (d[(row * c.width + col) * 4 + 3] > 30) { colHas[col] = 1; break; }
  }
  const runs = [];
  for (let col = 0, start = -1, gap = 0; col <= c.width; col++) {
    const on = col < c.width && colHas[col];
    if (on) { if (start < 0) start = col; gap = 0; }
    else if (start >= 0 && (++gap > 18 || col === c.width)) { runs.push([start, col - gap]); start = -1; gap = 0; }
  }
  const birds = runs.filter(([a, b]) => b - a > 100).slice(0, 5);
  const CW = 352, CH = 256;
  const sprites = birds.map(([a, b]) => {
    let top = c.height, bottom = 0;
    for (let row = 0; row < c.height; row++) for (let col = a; col <= b; col += 2) if (d[(row * c.width + col) * 4 + 3] > 30) { top = Math.min(top, row); bottom = Math.max(bottom, row); break; }
    const bw = b - a + 1, bh = bottom - top + 1, f = Math.min(336 / bw, 240 / bh);
    const s = canvas(CW, CH), sx = s.getContext('2d');
    sx.imageSmoothingQuality = 'high';
    sx.drawImage(sheet, a, top, bw, bh, (CW - bw * f) / 2, (CH - bh * f) / 2, bw * f, bh * f);
    return s;
  });
  // A small alpha stamp of the wings-spread pose, used to cut bird-shaped holes in the body.
  const stamp = canvas(44, 32), st = stamp.getContext('2d', { willReadFrequently: true });
  st.drawImage(sprites[2] || sprites[0], 0, 0, 44, 32);
  const sd = st.getImageData(0, 0, 44, 32).data, alpha = new Uint8Array(44 * 32);
  for (let i = 0; i < alpha.length; i++) alpha[i] = sd[i * 4 + 3];
  return { sprites, stamp: { w: 44, h: 32, alpha } };
}
function makeLeaves() {
  const palettes = [['#4f9a2f', '#2f6a1c'], ['#6fb33c', '#3d7a22'], ['#89c24a', '#4e8a28'], ['#3d8a3a', '#215c22'], ['#a6c94a', '#6a8f2a']];
  return palettes.map(([light, dark]) => {
    const c = canvas(64, 30), x = c.getContext('2d');
    x.translate(32, 15);
    const g = x.createLinearGradient(0, -12, 0, 12);
    g.addColorStop(0, light); g.addColorStop(1, dark);
    x.fillStyle = g;
    x.strokeStyle = 'rgba(20,45,12,.9)'; x.lineWidth = 1.4;
    x.beginPath();
    x.moveTo(-30, 0);
    x.bezierCurveTo(-16, -15, 14, -14, 30, 0);
    x.bezierCurveTo(14, 14, -16, 15, -30, 0);
    x.fill(); x.stroke();
    x.strokeStyle = 'rgba(230,245,200,.55)'; x.lineWidth = 1.2;
    x.beginPath(); x.moveTo(-28, 0); x.lineTo(27, 0); x.stroke();
    x.strokeStyle = 'rgba(25,55,15,.5)'; x.lineWidth = 0.8;
    for (let i = -18; i <= 16; i += 8) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i + 7, -8); x.moveTo(i, 0); x.lineTo(i + 7, 8); x.stroke(); }
    return c;
  });
}

// ===================== Karasu Bunshin (Itachi's crow clone) =====================
const N_CROWS = 78, FIRST = 0.14, LAST = 2.82, BODY_RELEASE = 3.05, BODY_END = 4.0;
const remC = canvas(GW, GH), remX = remC.getContext('2d');
const remImg = remX.createImageData(GW, GH);
const inkC = canvas(GW, GH), inkX = inkC.getContext('2d');
const inkImg = inkX.createImageData(GW, GH);
for (let i = 0; i < GW * GH; i++) { inkImg.data[i * 4] = 22; inkImg.data[i * 4 + 1] = 16; inkImg.data[i * 4 + 2] = 15; remImg.data[i * 4] = remImg.data[i * 4 + 1] = remImg.data[i * 4 + 2] = 255; }
const bloodC = canvas(GW, GH), bloodX = bloodC.getContext('2d');
const bodyC = canvas(), bodyX = bodyC.getContext('2d');

function cubic(c, t) {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
  return [a * c.o[0] + b * c.c1[0] + d * c.c2[0] + e * c.d[0], a * c.o[1] + b * c.c1[1] + d * c.c2[1] + e * c.d[1]];
}

const karasu = {
  id: 'karasu', name: 'Karasu Bunshin', from: 'Itachi · crow clone', icon: '🪶', tint: '#e0263a', sound: 'karasu', duration: 4.6,
  desc: 'Shing! The room bleeds red and you shatter into a murder of crows. Reappearing, the crows fly back and rebuild you.',
  begin(env, appearing) {
    const snap = env.snapshot();
    this.snap = snap;
    const r = rng(newSeed());
    const { grid } = snap;
    const gb = { x: snap.bounds.x / GS, y: snap.bounds.y / GS, w: snap.bounds.w / GS, h: snap.bounds.h / GS };
    this.gb = gb;
    // --- crow origins: points inside the body, torso weighted (as in ItachiCrowEffect) ---
    let cand = [];
    for (let y = 1; y < GH - 1; y++) for (let x = 1; x < GW - 1; x++) {
      const i = y * GW + x;
      if (grid[i] > 0.48 && grid[i - 1] > 0.48 && grid[i + 1] > 0.48 && grid[i - GW] > 0.48 && grid[i + GW] > 0.48) cand.push(i);
    }
    if (cand.length < N_CROWS) cand = [];
    if (!cand.length) for (let i = 0; i < GW * GH; i++) if (grid[i] > 0.48) cand.push(i);
    if (!cand.length) for (let k = 0; k < 400; k++) cand.push(Math.floor(gb.y + r() * gb.h) * GW + Math.floor(gb.x + r() * gb.w));
    const wts = cand.map((i) => { const v = ((i / GW | 0) - gb.y) / Math.max(1, gb.h); return v > 0.18 && v < 0.68 ? 3 : 1; });
    const cum = []; let tot = 0; for (const w of wts) cum.push(tot += w);
    const chosen = [];
    for (let k = 0; k < N_CROWS; k++) {
      const t = r() * tot; let lo = 0, hi = cum.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < t) lo = m + 1; else hi = m; }
      chosen.push(cand[lo]);
    }
    // --- release order: shoulders/arms/torso first, face later, torso core last ---
    const pri = chosen.map((i) => { const v = ((i / GW | 0) - gb.y) / Math.max(1, gb.h); return Math.abs(v - 0.39) * 0.65 + (v < 0.2 ? 0.42 : 0) + r() * 0.27; });
    const order = pri.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const launch = new Float32Array(N_CROWS), rank = new Int32Array(N_CROWS);
    order.forEach((idx, k) => { launch[idx] = FIRST + (k * (LAST - FIRST)) / (N_CROWS - 1); rank[idx] = k; });
    const heroes = new Set([10, 31, 54, 72]);
    this.crows = chosen.map((cell, index) => {
      const gx = cell % GW, gy = (cell / GW) | 0;
      const ox = gx * GS + GS / 2, oy = gy * GS + GS / 2;
      const hero = heroes.has(rank[index]);
      const route = hero ? 3 : index % 5;
      const dir = index % 2 ? -1 : 1;
      let d;
      if (route === 0) d = [ox + dir * r.u(80, 310) * S, -150 * S];
      else if (route === 1 || route === 2) d = [dir > 0 ? W + 160 * S : -160 * S, oy - r.u(90 * S, H * 0.7)];
      else if (route === 3) d = [dir > 0 ? W + 210 * S : -210 * S, oy + r.u(-80, 130) * S];
      else d = [ox + dir * r.u(130, 350) * S, -100 * S];
      const bend = r.u(-110, 110) * S;
      const c1 = [ox + dir * r.u(30, 130) * S, oy - r.u(35, 160) * S];
      const c2 = [d[0] - dir * r.u(20, 150) * S, d[1] + bend];
      const depth = hero ? 1.75 : route === 3 ? 1.17 : route === 4 ? 0.63 : 1.0;
      const size = (hero ? r.u(63, 83) : r.u(32, 62)) * depth * S;
      return {
        o: [ox, oy], c1, c2, d, launch: launch[index],
        dur: Math.min(r.u(1.45, 1.85), BODY_END - launch[index] - 0.08), size,
        phase: r.u(0, TAU), freq: hero ? r.u(2.0, 2.9) : r.u(2.6, 3.8), depth, hero,
      };
    });
    this.crows.sort((a, b) => a.depth - b.depth);
    // --- feathers: burst up, then drift down rocking side to side ---
    this.feathers = Array.from({ length: 60 }, () => {
      const c = this.crows[(r() * N_CROWS) | 0];
      const l = c.launch + r.u(0.06, 0.19);
      return {
        o: c.o, launch: l, life: Math.min(r.u(1.3, 2.3), this.duration - 0.05 - l),
        vx: r.u(-130, 130) * S, vy: -r.u(40, 160) * S, g: 150 * S, size: r.u(7, 15) * S,
        ang: r.u(-Math.PI, Math.PI), spin: r.u(-4.5, 4.5), ph: r.u(0, TAU),
      };
    });
    // --- release map: Voronoi territory of each crow, organic noise, bird-shaped holes ---
    const rel = new Float32Array(GW * GH);
    const ox = chosen.map((c) => c % GW), oy = chosen.map((c) => (c / GW) | 0);
    rel.fill(1.5);
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      if (grid[y * GW + x] < 0.01) continue; // nothing to tear away here
      let best = Infinity, l = 0;
      for (let k = 0; k < N_CROWS; k++) { const dx = x - ox[k], dy = y - oy[k], dd = dx * dx + dy * dy; if (dd < best) { best = dd; l = launch[k]; } }
      rel[y * GW + x] = l;
    }
    const nw = Math.max(2, (GW / 6) | 0), nh = Math.max(2, (GH / 6) | 0);
    const coarse = Float32Array.from({ length: nw * nh }, () => r.u(-0.055, 0.055));
    const noise = upsample(coarse, nw, nh, GW, GH);
    for (let i = 0; i < rel.length; i++) rel[i] = clamp(rel[i] + noise[i] + 0.1, 0.09, BODY_RELEASE - 0.06);
    const st = env.assets.crows.stamp;
    for (const c of this.crows) {
      const bw = Math.max(14, c.size * 2.15) / GS, bh = bw * 128 / 176;
      const x0 = Math.round(c.o[0] / GS - bw / 2), y0 = Math.round(c.o[1] / GS - bh / 2);
      for (let y = Math.max(0, y0); y < Math.min(GH, y0 + bh); y++) for (let x = Math.max(0, x0); x < Math.min(GW, x0 + bw); x++) {
        const sx = Math.floor(((x - x0) / bw) * st.w), sy = Math.floor(((y - y0) / bh) * st.h);
        if (st.alpha[sy * st.w + sx] > 110) { const i = y * GW + x; rel[i] = Math.min(rel[i], c.launch + 0.035); }
      }
    }
    for (let y = Math.floor(gb.y); y < Math.min(GH, gb.y + gb.h); y++) for (let x = Math.floor(gb.x); x < Math.min(GW, gb.x + gb.w); x++) {
      const i = y * GW + x, v = (y - gb.y) / Math.max(1, gb.h);
      if (v >= 0.18 && v < 0.76 && Math.abs(x - (gb.x + gb.w / 2)) < gb.w * 0.18) rel[i] = Math.max(rel[i], 1.86);
      if (v < 0.22 && grid[i] > 0.48) rel[i] = clamp(rel[i], 1.03, 1.7);
    }
    this.rel = rel;
    // --- blood-red ink over the room (_blood_background) ---
    const cw = 22, ch = 12, fw = 85, fh = 48;
    const co = upsample(Float32Array.from({ length: cw * ch }, r), cw, ch, GW, GH);
    const fi = upsample(Float32Array.from({ length: fw * fh }, r), fw, fh, GW, GH);
    const bi = bloodX.createImageData(GW, GH), bd = bi.data;
    for (let i = 0; i < GW * GH; i++) {
      const p = clamp(co[i] * 0.66 + fi[i] * 0.34), a = 0.6 + 0.2 * p, ink = clamp((0.36 - p) * 1.25, 0, 0.3);
      const A = 1 - (1 - a) * (1 - ink);
      bd[i * 4] = (200 * a * (1 - ink) + 17 * ink) / A;
      bd[i * 4 + 1] = (10 * a * (1 - ink) + 10 * ink) / A;
      bd[i * 4 + 2] = (15 * a * (1 - ink) + 9 * ink) / A;
      bd[i * 4 + 3] = A * 255;
    }
    bloodX.putImageData(bi, 0, 0);
  },
  render(ctx, age, appearing, env) {
    const T = appearing ? this.duration - age : age;
    const sprites = env.assets.crows.sprites;
    ctx.drawImage(env.room, 0, 0);
    const blood = smooth(0.08, 1.1, T) * (1 - smooth(2.9, 4.3, T));
    if (blood > 0.01) {
      ctx.save(); ctx.globalAlpha = blood; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bloodC, 0, 0, W, H); ctx.restore();
    }
    this.drawRipple(ctx, T);
    for (const c of this.crows) if (c.depth < 0.8) this.drawCrow(ctx, c, T, appearing, sprites);
    // the body, torn away territory by territory
    if (T < BODY_RELEASE + 0.1) {
      const d = remImg.data, rel = this.rel, grid = this.snap.grid;
      for (let i = 0; i < GW * GH; i++) d[i * 4 + 3] = clamp((rel[i] - T) / 0.055) * 255;
      remX.putImageData(remImg, 0, 0);
      bodyX.globalCompositeOperation = 'copy';
      bodyX.drawImage(this.snap.img, 0, 0);
      bodyX.globalCompositeOperation = 'destination-in';
      bodyX.drawImage(remC, 0, 0, W, H);
      bodyX.globalCompositeOperation = 'source-over';
      ctx.drawImage(bodyC, 0, 0);
      // dark inky edge along the tearing front
      const k = inkImg.data;
      let any = false;
      for (let i = 0; i < GW * GH; i++) {
        const on = rel[i] > T - 0.015 && rel[i] < T + 0.07 && grid[i] > 0.48;
        k[i * 4 + 3] = on ? 190 : 0; any = any || on;
      }
      if (any) { inkX.putImageData(inkImg, 0, 0); ctx.drawImage(inkC, 0, 0, W, H); }
    }
    for (const f of this.feathers) this.drawFeather(ctx, f, T);
    for (const c of this.crows) if (c.depth >= 0.8) this.drawCrow(ctx, c, T, appearing, sprites);
  },
  drawCrow(ctx, c, T, appearing, sprites) {
    const p = (T - c.launch) / c.dur;
    if (p < 0 || p > 1) return;
    const draw = (pp, alphaMul) => {
      const pt = cubic(c, pp), nx = cubic(c, Math.min(1, pp + 0.015));
      let dx = nx[0] - pt[0];
      const dy = nx[1] - pt[1];
      if (appearing) dx = -dx;                        // flying backwards in time → face the other way
      const flip = dx < 0;
      const ang = clamp(Math.atan2(appearing ? -dy : dy, Math.abs(dx)) * 0.22, -0.52, 0.52);
      const age = (T - c.launch) + (pp - p) * c.dur;
      const pose = ((Math.floor((Math.max(0, age) * c.freq + c.phase / TAU) * 5) % 5) + 5) % 5;
      const scale = c.depth > 1.1 ? 1 + 0.38 * pp : c.depth < 0.8 ? 1 - 0.42 * pp : 1;
      const tw = c.size * 2.15 * scale, th = tw * 128 / 176;
      ctx.save();
      ctx.globalAlpha = clamp(age / 0.1) * clamp((1 - pp) / 0.06) * alphaMul;
      ctx.translate(pt[0], pt[1]);
      ctx.rotate(flip ? -ang : ang);
      if (flip) ctx.scale(-1, 1);
      ctx.drawImage(sprites[pose] || sprites[0], -tw / 2, -th / 2, tw, th);
      ctx.restore();
    };
    // speed lines behind the near birds
    if (c.depth > 1.1 && p > 0.12 && p < 0.9) {
      const pt = cubic(c, p), prev = cubic(c, Math.max(0, p - (c.hero ? 0.1 : 0.055)));
      const dx = pt[0] - prev[0], dy = pt[1] - prev[1], n = Math.hypot(dx, dy);
      if (n > 3) {
        const sx = -dy / n, sy = dx / n;
        ctx.save();
        ctx.strokeStyle = 'rgba(51,44,43,.85)'; ctx.lineWidth = (c.hero ? 2 : 1) * S; ctx.lineCap = 'round';
        ctx.beginPath();
        for (const sign of [-1, 1]) {
          const o = c.size * (c.hero ? 0.27 : 0.18) * sign;
          ctx.moveTo(prev[0] + sx * o, prev[1] + sy * o); ctx.lineTo(pt[0] + sx * o * 0.6, pt[1] + sy * o * 0.6);
        }
        ctx.stroke(); ctx.restore();
      }
    }
    if (c.depth >= 1) { draw(Math.max(0, p - 0.05), 0.12); draw(Math.max(0, p - 0.025), 0.25); } // motion blur
    draw(p, 1);
  },
  // Genjutsu "shing": a crimson shockwave rolls out from the face as the room turns red
  drawRipple(ctx, T) {
    if (T > 0.75) return;
    const b = this.snap.bounds, cx = b.cx, cy = b.y + b.h * 0.18;
    ctx.save();
    for (let k = 0; k < 2; k++) {
      const t = (T - k * 0.12) / 0.6;
      if (t <= 0 || t >= 1) continue;
      const r = 30 * S + easeOut(t) * Math.hypot(W, H) * 0.75, w = (40 + 90 * t) * S;
      const g = ctx.createRadialGradient(cx, cy, Math.max(0, r - w), cx, cy, r);
      const a = (1 - t) * (k ? 0.35 : 0.6);
      g.addColorStop(0, 'rgba(120,0,8,0)'); g.addColorStop(0.7, `rgba(150,0,10,${a})`); g.addColorStop(1, 'rgba(30,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.fill();
    }
    ctx.restore();
  },
  drawFeather(ctx, f, T) {
    const a = T - f.launch;
    if (a < 0 || a > f.life) return;
    const x = f.o[0] + f.vx * a * 0.8 + Math.sin(a * 3.2 + f.ph) * 12 * S;
    const y = f.o[1] + f.vy * a + 0.5 * f.g * a * a;
    const ang = f.ang + f.spin * a + Math.sin(a * 3.2 + f.ph) * 0.6;
    const op = Math.min(1, (1 - a / f.life) * 3.5, a * 12);
    if (op <= 0) return;
    ctx.save();
    ctx.globalAlpha = op;
    ctx.translate(x, y); ctx.rotate(ang);
    const s = f.size;
    ctx.fillStyle = 'rgb(24,17,15)';
    ctx.beginPath(); ctx.moveTo(s, 0); ctx.lineTo(0, s * 0.3); ctx.lineTo(-s * 0.7, 0); ctx.lineTo(0, -s * 0.2); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgb(63,55,53)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(-s * 0.7, 0); ctx.lineTo(s, 0); ctx.stroke();
    ctx.restore();
  },
};

// ===================== Kawarimi no Jutsu (substitution) =====================
const smokeC = canvas(), smokeX = smokeC.getContext('2d');
function logAnchor(b) {
  const size = clamp(b.h * 0.58, H * 0.24, H * 0.7);
  return { cx: clamp(b.cx, size / 3, W - size / 3), cy: clamp(b.y + b.h * 0.52, size / 3, H - size / 3), size };
}
const landedY = (a) => Math.max(a.cy, H - Math.round(a.size * 0.6)); // sits at the bottom edge, cut end in view
function fallingLog(a, age) {
  const floor = landedY(a), dist = floor - a.cy;
  if (dist <= 0 || age <= 0.18) return { y: a.cy, rot: 0 };
  const e = age - 0.18, g = H * 3.2, fall = g * e * e * 0.5;
  if (fall < dist) return { y: a.cy + fall, rot: 0.32 * easeOut(e / 0.35) };
  const landedAt = Math.sqrt(2 * dist / g), b = e - landedAt;
  return { y: floor - a.size * 0.075 * Math.exp(-5 * b) * Math.abs(Math.sin(11 * b)), rot: 0.32 - 0.05 * Math.exp(-4 * b) * Math.sin(9 * b) };
}
function drawLog(ctx, log, a, y, rot, opacity, scale = 1) {
  if (opacity <= 0) return;
  // size by the log's length, so an upright (tall) or lying (wide) picture comes out the same size
  const long = a.size * scale * 1.25;
  const h = log.height >= log.width ? long : long * log.height / log.width, w = h * log.width / log.height;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(a.cx, y); ctx.rotate(rot);
  ctx.drawImage(log, -w / 2, -h / 2, w, h);
  ctx.restore();
}
// Cel-shaded anime smoke (port of _smoke_layer, plus an ink outline and two-tone shading)
function smoke(ctx, a, age, fg, seed) {
  const DUR = 1.45;
  if (age >= DUR) return;
  const reveal = Math.min(1, age / 0.16), fade = Math.max(0, 1 - Math.max(0, age - 0.33) / 1.12);
  if (fade <= 0) return;
  const r = rng(seed + (fg ? 9127 : 1934));
  const { cx, cy } = a, size = a.size * 1.6;
  const radius = size * (0.27 + 0.54 * Math.min(age, 1));
  const puffs = [];
  for (let i = 0; i < (fg ? 30 : 24); i++) {
    const ang = r.u(0, TAU), d = radius * r.u(0.25, 1);
    const x = cx + Math.cos(ang) * d, y = cy + Math.sin(ang) * d * 0.63 - age * size * 0.13;
    const p = Math.max(2, size * r.u(0.09, 0.2) * (0.7 + age * 0.7));
    puffs.push([x, y, p, r.u(-25, 25) * Math.PI / 180]);
  }
  const line = Math.max(2, size * 0.013);
  const pass = (color, grow, dx, dy, k) => {
    smokeX.fillStyle = color;
    smokeX.beginPath();
    for (const [x, y, p, rot] of puffs) {
      smokeX.moveTo(x + dx * p + (p * k + grow), y + dy * p);
      smokeX.ellipse(x + dx * p, y + dy * p, p * k + grow, p * 0.68 * k + grow, rot, 0, TAU);
    }
    smokeX.fill();
  };
  smokeX.clearRect(0, 0, W, H);
  if (fg) {
    pass('rgb(118,126,132)', line, 0, 0, 1);         // ink outline around the whole cloud
    pass('rgb(206,212,214)', 0, 0.06, 0.1, 1);        // shadow side
    pass('rgb(244,246,245)', 0, -0.1, -0.12, 0.8);    // lit side
  } else {
    pass('rgb(132,140,146)', line, 0, 0, 1);
    pass('rgb(166,162,152)', 0, 0, 0, 1);
  }
  // long white winding ribbons
  smokeX.lineCap = 'round';
  for (const dir of [-1, 1]) {
    const x = cx + dir * size * 0.13, y = cy - size * 0.13 - age * size * 0.09;
    const rx = Math.max(2, size * (0.3 + age * 0.27)), ry = Math.max(2, size * (0.09 + age * 0.12));
    const rot = dir * 15 * Math.PI / 180, wdt = Math.max(2, size * 0.025);
    smokeX.beginPath(); smokeX.ellipse(x, y, rx, ry, rot, 20 * Math.PI / 180, 230 * Math.PI / 180);
    smokeX.strokeStyle = 'rgb(140,148,152)'; smokeX.lineWidth = wdt + line * 1.6; smokeX.stroke();
    smokeX.strokeStyle = 'rgb(245,247,244)'; smokeX.lineWidth = wdt; smokeX.stroke();
  }
  ctx.save();
  ctx.globalAlpha = (fg ? 0.86 : 0.6) * reveal * fade;
  ctx.drawImage(smokeC, 0, 0);
  ctx.restore();
}
const kawarimi = {
  id: 'kawarimi', name: 'Kawarimi no Jutsu', from: 'Substitution', icon: '🪵', tint: '#f2f2f2', sound: 'poof', duration: 1.45,
  desc: 'Poof! A cloud of smoke and you’re swapped for a wooden log that drops to the floor and stays there.',
  anchor: null,
  begin(env, appearing) {
    this.snap = env.snapshot();
    this.seed = newSeed();
    this.appearing = appearing;
    if (!appearing) this.anchor = logAnchor(this.snap.bounds);
    this.personAnchor = logAnchor(this.snap.bounds);
  },
  render(ctx, age, appearing, env) {
    const log = env.assets.log;
    ctx.drawImage(env.room, 0, 0);
    if (!appearing) {
      const a = this.anchor;
      if (age < 0.13) { ctx.save(); ctx.globalAlpha = 1 - age / 0.13; ctx.drawImage(this.snap.img, 0, 0); ctx.restore(); }
      smoke(ctx, a, age, false, this.seed);
      const f = fallingLog(a, age);
      drawLog(ctx, log, a, f.y, f.rot, clamp((age - 0.05) / 0.15), 1.15 - Math.min(age, 0.25) * 0.6);
      smoke(ctx, a, age, true, this.seed);
    } else {
      const a = this.personAnchor;
      smoke(ctx, a, age, false, this.seed);
      if (this.anchor) drawLog(ctx, log, this.anchor, landedY(this.anchor), 0.32, 1 - clamp(age / 0.12));
      ctx.save(); ctx.globalAlpha = smooth(0.1, 0.3, age); ctx.drawImage(env.person, 0, 0); ctx.restore();
      smoke(ctx, a, age, true, this.seed);
    }
  },
  gone(ctx, env) {
    if (this.anchor) drawLog(ctx, env.assets.log, this.anchor, landedY(this.anchor), 0.32, 1);
  },
};

// ===================== Shunshin no Jutsu (body flicker in a whirl of leaves) =====================
const shunshin = {
  id: 'shunshin', name: 'Shunshin no Jutsu', from: 'Body flicker', icon: '🍃', tint: '#6fcf4a', sound: 'leaves', duration: 1.25,
  desc: 'A gust whips up a whirlwind of leaves; you blur and you’re gone. Reappearing, the leaves spiral in and drop you back.',
  begin(env) {
    this.snap = env.snapshot();
    const r = rng(newSeed()), b = this.snap.bounds;
    const sc = Math.max(0.8, b.h / 480) * S;
    this.leaves = Array.from({ length: 110 }, () => ({
      a: r.u(0, TAU), r0: r.u(0.15, 0.6) * b.w, h: r.u(0.05, 1), spin: r.u(5, 9), rise: r.u(0.25, 0.85) * b.h,
      size: r.u(0.55, 1.25) * sc, tf: r.u(7, 15), ph: r.u(0, TAU), rot: r.u(0, TAU), vr: r.u(-10, 10),
      sprite: (r() * 5) | 0, delay: r.u(0, 0.12),
    }));
    this.ribbons = Array.from({ length: 6 }, (_, i) => ({ a: (i / 6) * TAU + r.u(-0.3, 0.3), w: r.u(1.5, 3.5) * S }));
  },
  render(ctx, age, appearing, env) {
    const T = appearing ? this.duration - age : age;
    const b = this.snap.bounds, cx = b.cx;
    const img = appearing ? env.person : this.snap.img;
    ctx.drawImage(env.room, 0, 0);
    // back half of the whirlwind
    this.drawLeaves(ctx, T, b, env, false);
    // the body blurs and smears away
    const pa = 1 - smooth(0.06, 0.3, T);
    if (pa > 0.01) {
      ctx.save();
      ctx.globalAlpha = pa;
      ctx.filter = `blur(${(T * 28).toFixed(1)}px)`;
      const s = 1 + T * 0.25;
      ctx.translate(cx, b.y + b.h); ctx.scale(1 / s, s); ctx.translate(-cx, -(b.y + b.h));
      ctx.drawImage(img, 0, 0);
      ctx.restore();
    }
    // wind ribbons spiralling up
    const env1 = smooth(0, 0.12, T) * (1 - smooth(0.55, 0.95, T));
    if (env1 > 0.01) {
      ctx.save();
      ctx.lineCap = 'round';
      for (const rb of this.ribbons) {
        for (let k = 0; k < 36; k++) {
          const u0 = k / 36, u1 = (k + 1) / 36;
          const pt = (u) => {
            const ang = rb.a + u * 4 * Math.PI + T * 7;
            const rad = b.w * (0.32 + 0.3 * u) * (1 + T * 0.8);
            return [cx + Math.cos(ang) * rad, b.y + b.h * (1.02 - u * 1.15) - T * b.h * 0.25, Math.sin(ang)];
          };
          const p0 = pt(u0), p1 = pt(u1);
          const reveal = clamp((T * 2.2 - u0) * 4);
          if (reveal <= 0) continue;
          ctx.globalAlpha = env1 * reveal * (0.18 + 0.3 * (p0[2] + 1) / 2);
          ctx.strokeStyle = '#f4f7ee'; ctx.lineWidth = rb.w * (0.6 + 0.6 * (p0[2] + 1) / 2);
          ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.stroke();
        }
      }
      ctx.restore();
    }
    this.drawLeaves(ctx, T, b, env, true);
  },
  drawLeaves(ctx, T, b, env, front) {
    const sprites = env.assets.leaves;
    for (const l of this.leaves) {
      const t = T - l.delay;
      const alpha = smooth(0, 0.1, t) * (1 - smooth(0.7, 1.2, T));
      if (alpha <= 0.01) continue;
      const ang = l.a + t * l.spin, z = Math.sin(ang);
      if ((z > 0) !== front) continue;
      const rad = l.r0 * (1 + t * 1.7);
      const x = b.cx + Math.cos(ang) * rad;
      const y = b.y + l.h * b.h - t * l.rise * 1.3 + z * 10 * S;
      const flipY = Math.cos(t * l.tf + l.ph);
      const sz = l.size * (0.8 + 0.25 * z);
      ctx.save();
      ctx.globalAlpha = alpha * (0.75 + 0.25 * z);
      ctx.translate(x, y); ctx.rotate(l.rot + l.vr * t);
      ctx.scale(sz, sz * Math.max(0.12, Math.abs(flipY)));
      ctx.drawImage(sprites[l.sprite], -32, -15);
      ctx.restore();
    }
  },
};

// ===================== Hiraishin no Jutsu (Flying Thunder God) =====================
const hiraishin = {
  id: 'hiraishin', name: 'Hiraishin no Jutsu', from: 'Flying Thunder God', icon: '⚡', tint: '#ffcc33', sound: 'flash', duration: 0.7, swap: 0.07,
  desc: 'Minato’s yellow flash: a burst of golden light, a streak and a crackling after-image – you’re simply gone.',
  begin(env) {
    this.snap = env.snapshot();
    this.gold = silhouette(this.snap.img, 'rgb(255,205,60)');
    this.white = silhouette(this.snap.img, 'rgb(255,250,225)');
    this.seed = newSeed();
    const r = rng(this.seed);
    this.dir = r() < 0.5 ? -1 : 1;
    this.streakY = this.snap.bounds.y + this.snap.bounds.h * r.u(0.3, 0.5);
  },
  render(ctx, age, appearing, env) {
    const t = age, b = this.snap.bounds, sw = this.swap;
    ctx.drawImage(env.room, 0, 0);
    const personVisible = appearing ? t >= sw : t < sw;
    if (personVisible) ctx.drawImage(appearing ? env.person : this.snap.img, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    // charge / afterglow on the silhouette
    const glow = t < sw ? t / sw : 1 - smooth(sw, 0.55, t);
    if (glow > 0.01) {
      ctx.globalAlpha = glow * 0.9;
      ctx.filter = `blur(${(3 + Math.max(0, t - sw) * 30).toFixed(1)}px)`;
      ctx.drawImage(this.gold, 0, 0);
      ctx.filter = 'none';
      ctx.globalAlpha = glow * (personVisible ? 0.25 : 0.6) * (1 - smooth(sw, 0.25, t));
      ctx.drawImage(this.white, 0, 0);
    }
    // screen flash
    const fl = pulse(t, sw, 0.05);
    if (fl > 0.02) { ctx.globalAlpha = fl * 0.28; ctx.fillStyle = 'rgb(255,200,90)'; ctx.fillRect(0, 0, W, H); }
    // a streak of light shooting off-screen
    const st = pulse(t, sw + 0.05, 0.06);
    if (st > 0.02) {
      const x0 = b.cx, x1 = this.dir > 0 ? W + 50 : -50, hgt = 10 * S * st;
      const g = ctx.createLinearGradient(x0, 0, x1, 0);
      g.addColorStop(0, 'rgba(255,240,180,0)'); g.addColorStop(0.15, 'rgba(255,240,180,1)'); g.addColorStop(1, 'rgba(255,200,60,.2)');
      ctx.globalAlpha = st; ctx.fillStyle = g;
      ctx.shadowColor = 'rgb(255,200,60)'; ctx.shadowBlur = 30;
      ctx.fillRect(Math.min(x0, x1), this.streakY - hgt / 2, Math.abs(x1 - x0), hgt);
      ctx.shadowBlur = 0;
    }
    ctx.restore();
    // crackles around where you stood
    const cr = smooth(sw - 0.03, sw, t) * (1 - smooth(0.25, 0.45, t));
    if (cr > 0.02) {
      const r = rng(this.seed + Math.floor(t * 40)), segs = [];
      for (let i = 0; i < 5; i++) {
        const x = b.x + r() * b.w, y = b.y + r() * b.h;
        bolt(r, x, y, x + r.u(-80, 80) * S, y + r.u(-80, 80) * S, 22 * S, 4, segs);
      }
      ctx.save(); ctx.globalAlpha = cr;
      strokeGlow(ctx, segs, 'rgb(255,210,70)', 2.2 * S, 14, 'rgb(255,250,220)');
      ctx.restore();
    }
  },
};

// ===================== Kamui (space-time vortex) =====================
const HR = 2; // works at half resolution
const kSrcC = canvas(W / HR, H / HR), kSrcX = kSrcC.getContext('2d', { willReadFrequently: true });
const kPatchC = canvas(W / HR, H / HR), kPatchX = kPatchC.getContext('2d');
const kamui = {
  id: 'kamui', name: 'Kamui', from: 'Obito · space-time', icon: '🌀', tint: '#9a7bff', sound: 'kamui', duration: 1.45,
  desc: 'Space itself twists into a spiral around your face and sucks you into another dimension.',
  begin(env, appearing) {
    this.snap = env.snapshot();
    const b = this.snap.bounds;
    this.c = [b.cx, b.y + b.h * 0.36];
    const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]];
    this.R = Math.min(420 * S, Math.max(...corners.map(([x, y]) => Math.hypot(x - this.c[0], y - this.c[1]))) * 1.05);
    const w = W / HR, h = H / HR;
    kSrcX.drawImage(env.room, 0, 0, w, h);
    this.plate = kSrcX.getImageData(0, 0, w, h);
    kSrcX.drawImage(this.snap.img, 0, 0, w, h);
    this.withPerson = kSrcX.getImageData(0, 0, w, h);
    const rh = Math.ceil(this.R / HR);
    this.patch = kPatchX.createImageData(rh * 2, rh * 2);
  },
  render(ctx, age, appearing, env) {
    const T = appearing ? this.duration - age : age;
    const s = smooth(0, 0.7, T) * (1 - smooth(0.98, 1.42, T)); // wind up, swallow, relax
    ctx.drawImage(env.room, 0, 0);
    const w = W / HR, h = H / HR, cx = this.c[0] / HR, cy = this.c[1] / HR, R = this.R / HR;
    const pd = this.patch, out = pd.data, size = pd.width;
    const keep = 1 - smooth(0.42, 0.8, T);
    const A = this.withPerson.data, B = this.plate.data;
    const twist = 11 * s, suck = 7 * s;
    const ox = Math.round(cx - size / 2), oy = Math.round(cy - size / 2);
    for (let py = 0; py < size; py++) {
      for (let pxx = 0; pxx < size; pxx++) {
        const di = (py * size + pxx) * 4;
        const X = ox + pxx, Y = oy + py;
        const dx = X - cx, dy = Y - cy, r = Math.hypot(dx, dy);
        if (r >= R || X < 0 || Y < 0 || X >= w || Y >= h) { out[di + 3] = 0; continue; }
        const k = (1 - r / R) ** 2;
        const th = Math.atan2(dy, dx) + twist * k;
        const rs = r * (1 + suck * k);
        const sx = Math.round(cx + rs * Math.cos(th)), sy = Math.round(cy + rs * Math.sin(th));
        let rr, gg, bb, aa;
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) { rr = gg = bb = 10; aa = 255; }
        else {
          const si = (sy * w + sx) * 4;
          rr = A[si] * keep + B[si] * (1 - keep); gg = A[si + 1] * keep + B[si + 1] * (1 - keep); bb = A[si + 2] * keep + B[si + 2] * (1 - keep); aa = 255;
        }
        const edge = smooth(1, 0.9, r / R);
        out[di] = rr; out[di + 1] = gg; out[di + 2] = bb; out[di + 3] = aa * edge;
      }
    }
    // the person outside the vortex stays put until the swirl swallows them
    if (keep > 0.01) { ctx.save(); ctx.globalAlpha = keep * (1 - smooth(0, 0.4, s)); ctx.drawImage(this.snap.img, 0, 0); ctx.restore(); }
    kPatchX.clearRect(0, 0, kPatchC.width, kPatchC.height);
    kPatchX.putImageData(pd, 0, 0);
    ctx.drawImage(kPatchC, 0, 0, size, size, ox * HR, oy * HR, size * HR, size * HR);
    // dark eye of the vortex and faint spiral arms
    const core = pulse(T, 0.8, 0.3) * (1 - smooth(1.1, 1.4, T));
    if (core > 0.03) {
      const [X, Y] = this.c, RR = this.R * 0.35 * (0.4 + 0.6 * core);
      ctx.save();
      const g = ctx.createRadialGradient(X, Y, 0, X, Y, RR);
      g.addColorStop(0, `rgba(5,0,12,${0.95 * core})`); g.addColorStop(0.5, `rgba(20,5,35,${0.5 * core})`); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(X, Y, RR, 0, TAU); ctx.fill();
      ctx.translate(X, Y); ctx.rotate(T * 9);
      ctx.strokeStyle = `rgba(15,5,25,${0.35 * core})`; ctx.lineWidth = 3 * S;
      for (let arm = 0; arm < 3; arm++) {
        ctx.beginPath();
        for (let i = 0; i <= 30; i++) { const u = i / 30, rad = this.R * 0.9 * u, th = arm * TAU / 3 + u * 4; i ? ctx.lineTo(rad * Math.cos(th), rad * Math.sin(th)) : ctx.moveTo(0, 0); }
        ctx.stroke();
      }
      ctx.restore();
    }
  },
};

// ===================== Instant Transmission (Goku) =====================
const goku = {
  id: 'goku', name: 'Instant Transmission', from: 'Goku · Dragon Ball Z', icon: '☝️', tint: '#ff8a1f', sound: 'teleport', duration: 0.32, snap: 0.05,
  desc: 'Two fingers to the forehead, a flicker of comic speed-lines, and you snap out of existence.',
  begin(env) {
    const s = env.snapshot();
    this.shot = s;
    const b = s.bounds, r = rng(1616 + newSeed() % 97);
    // outline ring around the body
    const sil = silhouette(s.img, '#fff');
    const ring = canvas(), rx = ring.getContext('2d');
    rx.filter = 'blur(2.5px)'; rx.drawImage(sil, 0, 0); rx.drawImage(sil, 0, 0); rx.filter = 'none';
    rx.globalCompositeOperation = 'destination-out'; rx.drawImage(sil, 0, 0);
    this.ringVisible = silhouette(ring, 'rgb(20,35,45)');
    this.ringGhost = silhouette(ring, 'rgb(42,67,78)');
    const count = clamp(Math.round(b.w / 12), 14, 38);
    this.streaks = [];
    for (let i = 0; i < count; i++) {
      const center = b.x + (i * (b.w - 1)) / (count - 1);
      const x = center + r.u(-0.18, 0.18) * b.w / count;
      let y = b.y + b.h * r.u(-0.12, 0.67), len = Math.max(9, b.h * r.u(0.28, 0.8));
      if (i % 5 === 0) { y = b.y - b.h * r.u(0.08, 0.2); len = b.h * r.u(0.85, 1.1); }
      this.streaks.push({ x, y, len, w: (i % 6 === 0 ? 2 : 1) * 1.5 * S, dark: i % 4 === 0 });
    }
  },
  render(ctx, age, appearing, env) {
    const dur = this.duration, sn = this.snap, b = this.shot.bounds;
    const showVisible = appearing ? age >= sn : age < sn;
    ctx.drawImage(env.room, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    if (showVisible) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(appearing ? env.person : this.shot.img, 0, 0);
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(this.ringVisible, 0, 0);
    } else {
      ctx.drawImage(this.ringGhost, 5 * S, 0);
    }
    ctx.restore();
    const strength = age < sn ? 0.72 + 0.28 * age / sn : Math.max(0, (dur - age) / (dur - sn));
    const drift = (age / dur) * Math.min(18 * S, b.h * 0.1) * (appearing ? -1 : 1);
    ctx.save();
    ctx.globalAlpha = strength;
    ctx.lineCap = 'butt';
    for (const s of this.streaks) {
      const y = s.y + drift;
      if (s.dark) {
        ctx.strokeStyle = 'rgb(52,45,42)'; ctx.lineWidth = s.w;
        ctx.beginPath(); ctx.moveTo(s.x, y); ctx.lineTo(s.x, y + s.len); ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgb(69,64,62)'; ctx.lineWidth = s.w;
        ctx.beginPath(); ctx.moveTo(s.x + 2 * S, y + 3 * S); ctx.lineTo(s.x + 2 * S, y + s.len - 2 * S); ctx.stroke();
        ctx.strokeStyle = 'rgb(255,246,237)';
        ctx.beginPath(); ctx.moveTo(s.x, y); ctx.lineTo(s.x, y + s.len); ctx.stroke();
      }
    }
    ctx.restore();
  },
};

export const EFFECTS = [karasu, kawarimi, shunshin, hiraishin, kamui, goku];
