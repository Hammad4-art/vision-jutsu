// Runs inside the meeting page (Meet / Teams / Zoom web), before the page's own scripts.
// It adds a "Vision Jutsu Camera" to the page's camera list. When the meeting picks it, we open
// the real camera, run every frame through Vision Jutsu and hand the meeting the result.
// Nothing here talks to the network: the only other party is the extension's own engine frame.

const CAM_ID = 'vision-jutsu-camera', GROUP = 'vision-jutsu', LABEL = 'Vision Jutsu Camera';
const VIRTUAL = /obs|virtual|snap camera|mmhmm|ndi|xsplit|camtwist|manycam|vision jutsu/i;
const MD = window.MediaDevices && MediaDevices.prototype;
if (!MD || !MD.getUserMedia || window.__visionJutsuHooked) return;
window.__visionJutsuHooked = true;
if (typeof MediaStreamTrackProcessor === 'undefined' || typeof MediaStreamTrackGenerator === 'undefined') return;

const realGUM = MD.getUserMedia, realEnum = MD.enumerateDevices;
const trackStop = MediaStreamTrack.prototype.stop, trackClone = MediaStreamTrack.prototype.clone;
let settings = { enabled: true, takeover: false, meetingSound: false };

// ---------------- Talking to the extension (bridge.js, same tab) ----------------
const emit = (type, data) => document.dispatchEvent(new CustomEvent('vision-jutsu:' + type, { detail: JSON.stringify(data) }));
document.addEventListener('vision-jutsu:to-page', (e) => {
  let m;
  try { m = JSON.parse(e.detail); } catch { return; }
  if (m.type === 'settings') {
    const wasOn = settings.enabled;
    settings = { ...settings, ...m.settings, enabled: true };
    if (core) core.applySettings(m.settings);
    if (wasOn !== settings.enabled) navigator.mediaDevices?.dispatchEvent(new Event('devicechange'));
  } else if (m.type === 'cmd' && core && pipe.real) core.command(m);
});

// ---------------- Camera list ----------------
function fakeDevice() {
  const proto = (window.InputDeviceInfo || window.MediaDeviceInfo).prototype;
  const data = { deviceId: CAM_ID, kind: 'videoinput', label: LABEL, groupId: GROUP };
  const caps = { deviceId: CAM_ID, groupId: GROUP, width: { min: 1, max: 1280 }, height: { min: 1, max: 720 },
    frameRate: { min: 1, max: 30 }, aspectRatio: { min: 1 / 720, max: 1280 }, facingMode: ['user'], resizeMode: ['none', 'crop-and-scale'] };
  const ro = (v) => ({ value: v, enumerable: true });
  return Object.create(proto, {
    deviceId: ro(CAM_ID), kind: ro('videoinput'), label: ro(LABEL), groupId: ro(GROUP),
    toJSON: { value: () => ({ ...data }) }, getCapabilities: { value: () => structuredClone(caps) },
  });
}
MD.enumerateDevices = async function () {
  const list = await realEnum.call(this);
  if (!settings.enabled) return list;
  // only once the site may see camera names (before permission, ids and labels are blank)
  if (!list.some((d) => d.kind === 'videoinput' && d.label)) return list;
  return [...list, fakeDevice()];
};

const matchId = (d) => d === CAM_ID || (Array.isArray(d) && d.includes(CAM_ID)) ||
  (!!d && typeof d === 'object' && !Array.isArray(d) && (matchId(d.exact) || matchId(d.ideal)));
const wantsUs = (v) => !!v && typeof v === 'object' && (matchId(v.deviceId) || (v.advanced || []).some((a) => matchId(a?.deviceId)));
function withoutUs(v) {
  if (!v || typeof v !== 'object') return v;
  const c = { ...v };
  if (matchId(c.deviceId)) delete c.deviceId;
  if (c.advanced) c.advanced = c.advanced.filter((a) => !matchId(a?.deviceId));
  return c;
}

MD.getUserMedia = async function (constraints) {
  const c = constraints || {};
  const useUs = settings.enabled && !!c.video && (wantsUs(c.video) || settings.takeover);
  if (!useUs) {
    // the camera was switched off in the extension but the site remembered it: give the real one
    if (c.video && wantsUs(c.video)) return realGUM.call(this, { ...c, video: withoutUs(c.video) });
    return realGUM.call(this, constraints);
  }
  const tracks = [await openJutsuTrack(c.video)];
  if (c.audio) {
    const mic = await realGUM.call(this, { audio: c.audio });
    for (const t of mic.getAudioTracks()) tracks.push(await maybeMix(t));
  }
  return new MediaStream(tracks);
};

// ---------------- The pipeline ----------------
let core = null, statusTimer = 0;
const pipe = { real: null, starting: null, outs: new Set(), stopTimer: 0 };

function loadOnce() {
  if (core) return core;
  core = __loadCore();
  core.setHooks({ emit: writeOut, notify: (n) => emit('notice', n), changed: sendStatus });
  core.applySettings(settings);
  return core;
}
async function openReal() {
  const want = (id) => ({ video: { ...(id ? { deviceId: { exact: id } } : {}), width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
  const md = navigator.mediaDevices;
  let stream;
  try { stream = await realGUM.call(md, want(settings.sourceCamera)); }
  catch (e) { if (!settings.sourceCamera) throw e; stream = await realGUM.call(md, want(null)); }
  let track = stream.getVideoTracks()[0];
  if (VIRTUAL.test(track.label)) {
    // never film a virtual camera (that can be our own output): use a real one
    const real = (await realEnum.call(md)).find((d) => d.kind === 'videoinput' && d.deviceId !== CAM_ID && d.label && !VIRTUAL.test(d.label));
    if (real) { trackStop.call(track); track = (await realGUM.call(md, want(real.deviceId))).getVideoTracks()[0]; }
  }
  return track;
}
async function ensureRunning() {
  clearTimeout(pipe.stopTimer);
  if (pipe.real && pipe.real.readyState === 'live') return;
  if (!pipe.starting) {
    pipe.starting = (async () => {
      const c = loadOnce();
      const track = await openReal();
      pipe.real = track;
      ensureEngine(c);
      pump(track, c);
      clearInterval(statusTimer);
      statusTimer = setInterval(sendStatus, 500);
      sendStatus();
    })().finally(() => { pipe.starting = null; });
  }
  return pipe.starting;
}
async function pump(track, c) {
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  for (;;) {
    let r;
    try { r = await reader.read(); } catch { break; }
    if (r.done) break;
    if (pipe.real !== track) { r.value.close(); break; }
    c.processFrame(r.value);
  }
  reader.releaseLock?.();
}
function writeOut(canvas, timestamp) {
  for (const o of pipe.outs) {
    if (o.closed) continue;
    if (o.writer.desiredSize !== null && o.writer.desiredSize <= 0) { core.counters.drop = (core.counters.drop || 0) + 1; continue; } // the meeting isn't keeping up: drop
    let f;
    try { f = new VideoFrame(canvas, { timestamp }); } catch { return; }
    core.counters.out++;
    o.writer.write(f).catch(() => { o.closed = true; try { f.close(); } catch {} });
  }
}
function release(o) {
  if (--o.refs > 0) return;
  o.closed = true;
  o.writer.close().catch(() => {});
  pipe.outs.delete(o);
  if (!pipe.outs.size) {
    // apps often stop and reopen the camera when switching settings: wait a moment before closing it
    pipe.stopTimer = setTimeout(() => {
      if (pipe.outs.size || !pipe.real) return;
      trackStop.call(pipe.real);
      pipe.real = null;
      clearInterval(statusTimer);
      emit('status', { active: false });
    }, 2500);
  }
}
function decorate(track, o, constraints) {
  let cons = constraints && typeof constraints === 'object' ? { ...constraints } : {};
  const settingsOut = () => ({ deviceId: CAM_ID, groupId: GROUP, width: 1280, height: 720, aspectRatio: 1280 / 720, frameRate: 30, resizeMode: 'none', facingMode: 'user' });
  Object.defineProperties(track, {
    label: { get: () => LABEL, configurable: true },
    getSettings: { value: settingsOut, configurable: true, writable: true },
    getCapabilities: { value: () => fakeDevice().getCapabilities(), configurable: true, writable: true },
    getConstraints: { value: () => ({ ...cons }), configurable: true, writable: true },
    applyConstraints: { value: async (n) => { cons = n && typeof n === 'object' ? { ...n } : {}; }, configurable: true, writable: true },
    stop: { value() { if (this.readyState === 'ended') return; trackStop.call(this); release(o); }, configurable: true, writable: true },
    clone: { value() { const c2 = trackClone.call(this); o.refs++; return decorate(c2, o, cons); }, configurable: true, writable: true },
  });
  return track;
}
async function openJutsuTrack(videoConstraints) {
  await ensureRunning();
  const gen = new MediaStreamTrackGenerator({ kind: 'video' });
  const o = { writer: gen.writable.getWriter(), refs: 1, closed: false };
  pipe.outs.add(o);
  return decorate(gen, o, videoConstraints);
}

// Teammates hear the jutsu sounds (beta, off by default): mix them into the microphone track.
async function maybeMix(mic) {
  if (!settings.meetingSound) return mic;
  try {
    const c = loadOnce(), snd = c.sound;
    await snd.initAudio();
    const ctx = snd.context();
    if (!ctx || ctx.state !== 'running') return mic; // never risk sending silence instead of your voice
    const src = ctx.createMediaStreamSource(new MediaStream([mic]));
    const dest = ctx.createMediaStreamDestination();
    src.connect(dest);
    snd.mixInto(dest);
    const out = dest.stream.getAudioTracks()[0];
    Object.defineProperties(out, {
      label: { get: () => mic.label, configurable: true },
      getSettings: { value: () => mic.getSettings(), configurable: true, writable: true },
      getCapabilities: { value: () => mic.getCapabilities(), configurable: true, writable: true },
      getConstraints: { value: () => mic.getConstraints(), configurable: true, writable: true },
      applyConstraints: { value: (n) => mic.applyConstraints(n), configurable: true, writable: true },
      stop: { value() { trackStop.call(this); trackStop.call(mic); src.disconnect(); snd.unmix(dest); }, configurable: true, writable: true },
    });
    // "mute" in the meeting silences everything: your microphone and the jutsu sounds
    const nativeEnabled = Object.getOwnPropertyDescriptor(MediaStreamTrack.prototype, 'enabled');
    Object.defineProperty(out, 'enabled', { get: () => nativeEnabled.get.call(out), set: (v) => { mic.enabled = v; nativeEnabled.set.call(out, v); }, configurable: true });
    return out;
  } catch (e) {
    console.warn('[vision-jutsu] could not mix sounds into the microphone:', e);
    return mic;
  }
}

// ---------------- Engine frame ----------------
let engineFrame = null;
function ensureEngine(c) {
  const url = document.documentElement.getAttribute('data-vision-jutsu-engine');
  if (!url) { console.error('[vision-jutsu] extension bridge missing'); return; }
  if (engineFrame?.isConnected) return;
  const f = document.createElement('iframe');
  f.src = url;
  f.title = 'Vision Jutsu engine';
  f.tabIndex = -1;
  f.setAttribute('aria-hidden', 'true');
  Object.assign(f.style, { position: 'fixed', width: '1px', height: '1px', left: '-20px', top: '-20px', border: '0', opacity: '0', pointerEvents: 'none' });
  f.addEventListener('load', () => {
    const ch = new MessageChannel();
    c.connectEngine(ch.port1);
    f.contentWindow.postMessage({ visionJutsu: 'connect' }, new URL(url).origin, [ch.port2]);
  });
  (document.body || document.documentElement).appendChild(f);
  engineFrame = f;
}

function sendStatus() {
  if (!core || !pipe.real) return;
  if (engineFrame && !engineFrame.isConnected) ensureEngine(core); // a page re-render removed it
  emit('status', { active: true, ...core.status() });
}
