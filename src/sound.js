// Sound effects (extension build), same as the desktop app: the vanish/teleport clips and your
// ElevenLabs "shing" takes are handed over by the extension's engine frame; the rest is Web Audio.
// Output goes to your speakers and, if enabled, into the meeting's microphone track.

let ctx = null, master = null;
const clips = {};
let enabled = true;
let shing = 2; // which ElevenLabs genjutsu take to use (1–4)

const pending = {};          // name → ArrayBuffer, decoded once the AudioContext exists
export function provideClip(name, buf) { pending[name] = buf; if (ctx) decode(name); }
async function decode(name) {
  const buf = pending[name]; delete pending[name];
  try { clips[name] = await ctx.decodeAudioData(buf); } catch (e) { console.warn('[vision-jutsu] sound', name, e); }
}
export function context() { return ctx; }
export function initAudio() {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = volume;
    master.connect(ctx.destination);
    for (const n of Object.keys(pending)) decode(n);
  }
  if (ctx.state === 'suspended') return ctx.resume().catch(() => {});
  return Promise.resolve();
}
// The meeting hears the effects too: route the master bus into a mixed microphone track.
export function mixInto(node) { initAudio(); master.connect(node); }
export function unmix(node) { try { master.disconnect(node); } catch {} }
let volume = 0.8;
export function setVolume(v) { volume = v; if (master) master.gain.value = v; }
export function setEnabled(on) { enabled = on; }
export function setShing(n) { shing = n; }
export function preview(name) { play(name); }
export function audioReady() { return !!ctx && ctx.state === 'running'; }

function out(gain = 1, at = 0) {
  const g = ctx.createGain();
  g.gain.value = gain;
  g.connect(master);
  return g;
}
function noiseBuffer(seconds) {
  const n = Math.floor(ctx.sampleRate * seconds);
  const b = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  return b;
}
let noise = null;
function noiseSource() {
  if (!noise) noise = noiseBuffer(2);
  const s = ctx.createBufferSource();
  s.buffer = noise;
  s.loop = true;
  return s;
}
function clip(name, gain = 1, rate = 1) {
  if (!clips[name]) return;
  const s = ctx.createBufferSource();
  s.buffer = clips[name];
  s.playbackRate.value = rate;
  s.connect(out(gain));
  s.start();
}

// One wing beat: a short band-passed noise burst.
function flap(t, freq, gain) {
  const s = noiseSource();
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = 0.9;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0008, t + 0.11);
  s.connect(bp).connect(g).connect(master);
  s.start(t, Math.random() * 1.5);
  s.stop(t + 0.13);
}
// A crow's "caw": buzzy saw through vocal-tract-like band filters, pitch falling.
function caw(t, pitch, gain) {
  const o = ctx.createOscillator();
  o.type = 'sawtooth';
  o.frequency.setValueAtTime(pitch * 1.15, t);
  o.frequency.exponentialRampToValueAtTime(pitch * 0.82, t + 0.28);
  const vib = ctx.createOscillator(); vib.frequency.value = 38;
  const vibG = ctx.createGain(); vibG.gain.value = pitch * 0.05;
  vib.connect(vibG).connect(o.frequency);
  const f1 = ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = 1150; f1.Q.value = 4;
  const f2 = ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = 2300; f2.Q.value = 5;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.03);
  g.gain.setValueAtTime(gain, t + 0.18);
  g.gain.exponentialRampToValueAtTime(0.0008, t + 0.32);
  o.connect(f1).connect(g); o.connect(f2).connect(g);
  g.connect(master);
  o.start(t); vib.start(t); o.stop(t + 0.34); vib.stop(t + 0.34);
}
// Filtered noise sweep – wind / movement.
function whoosh(t, dur, from, to, gain, q = 1.2) {
  const s = noiseSource();
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.Q.value = q;
  bp.frequency.setValueAtTime(from, t);
  bp.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + dur * 0.25);
  g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
  s.connect(bp).connect(g).connect(master);
  s.start(t, Math.random()); s.stop(t + dur + 0.05);
}
function tone(t, dur, from, to, type, gain) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(from, t);
  o.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
  o.connect(g).connect(master);
  o.start(t); o.stop(t + dur + 0.02);
}

export function play(name, appearing = false) {
  if (!enabled || !ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime + 0.01;
  switch (name) {
    case 'shing':
      clip('shing' + shing, 1);
      break;
    case 'karasu':
      // the genjutsu "shing" (ElevenLabs), then the flock
      clip('shing' + shing, 0.95);
      // falls through
    case 'crows': {
      whoosh(t, 0.9, 300, 1400, 0.35);
      // a flock of wing beats that thins out as the birds leave
      for (let i = 0; i < 70; i++) {
        const at = t + 0.12 + Math.pow(Math.random(), 1.4) * 2.9;
        flap(at, 500 + Math.random() * 900, 0.12 + Math.random() * 0.18);
      }
      [0.35, 0.8, 1.45, 2.1].forEach((d, i) => caw(t + d + Math.random() * 0.15, 560 + Math.random() * 160 - i * 25, 0.22 - i * 0.03));
      break;
    }
    case 'poof':
      if (clips.poof) clip('poof', 1);
      else { whoosh(t, 0.5, 2000, 300, 0.7, 0.6); tone(t, 0.25, 160, 60, 'sine', 0.5); }
      break;
    case 'teleport':
      if (clips.teleport) clip('teleport', 1);
      else tone(t, 0.3, 1800, 400, 'square', 0.15);
      break;
    case 'leaves':
      whoosh(t, 0.9, 500, 3500, 0.55, 0.8);
      whoosh(t + 0.08, 0.7, 1200, 5000, 0.25, 2);
      for (let i = 0; i < 18; i++) flap(t + 0.1 + Math.random() * 0.7, 2500 + Math.random() * 2500, 0.05);
      break;
    case 'flash':
      tone(t, 0.18, 2600, 900, 'sawtooth', 0.12);
      whoosh(t, 0.16, 6000, 2500, 0.6, 0.7);
      tone(t + 0.02, 0.35, 120, 45, 'sine', 0.55);
      break;
    case 'kamui':
      tone(t, 1.2, 90, 35, 'sine', 0.5);
      tone(t, 1.1, 180, 70, 'triangle', 0.15);
      whoosh(t, 1.2, 2500, 150, 0.4, 3);
      tone(t + 1.05, 0.15, 900, 200, 'sine', 0.25);
      break;
  }
}
