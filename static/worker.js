// Vision Jutsu engine worker: person cut-out + hand tracking with MediaPipe (vendored, telemetry
// removed), running inside the extension. It talks to the meeting page only through the private
// MessagePort it is handed; the extension's CSP blocks every network host (connect-src 'self').
let vision, fileset, segmenter, hands, ema = null, emaSize = 0, delegate = 'GPU', port = null;
const base = new URL('./', self.location.href).href;

async function make(fn) {
  try { return await fn('GPU'); }
  catch (e) { delegate = 'CPU'; return fn('CPU'); }
}
async function init() {
  vision = await import(base + 'vendor/mediapipe/vision_bundle.mjs');
  fileset = await vision.FilesetResolver.forVisionTasks(base + 'vendor/mediapipe/wasm');
  segmenter = await make((d) => vision.ImageSegmenter.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: base + 'models/selfie_segmenter_landscape.tflite', delegate: d },
    runningMode: 'VIDEO', outputCategoryMask: false, outputConfidenceMasks: true,
  }));
  hands = await make((d) => vision.HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: base + 'models/hand_landmarker.task', delegate: d },
    runningMode: 'VIDEO', numHands: 2,
    minHandDetectionConfidence: 0.35, minHandPresenceConfidence: 0.35, minTrackingConfidence: 0.3,
  }));
  // the desktop app's sounds and pictures, for the page to use
  const get = async (f) => { try { const r = await fetch(base + 'assets/' + f); return r.ok ? r : null; } catch { return null; } };
  const sounds = {}, images = {};
  const clipFiles = { poof: 'vanish.mp3', teleport: 'teleport.mp3', shing1: 'shing-1.mp3', shing2: 'shing-2.mp3', shing3: 'shing-3.mp3', shing4: 'shing-4.mp3' };
  await Promise.all([
    ...Object.entries(clipFiles).map(async ([k, f]) => { const r = await get(f); if (r) sounds[k] = await r.arrayBuffer(); }),
    ...Object.entries({ crowSheet: 'itachi_crow_sheet.png', log: 'substitution_log.png' }).map(async ([k, f]) => {
      const r = await get(f); if (r) try { images[k] = await createImageBitmap(await r.blob()); } catch {}
    }),
  ]);
  port.postMessage({ type: 'ready', delegate, sounds, images }, [...Object.values(sounds), ...Object.values(images)]);
}

function onFrame(m) {
  const { bitmap, id, ts } = m;
  const t0 = performance.now();
  const res = segmenter.segmentForVideo(bitmap, ts);
  const masks = res.confidenceMasks;
  const mk = masks[0], w = mk.width, h = mk.height, raw = mk.getAsFloat32Array();
  if (!ema || emaSize !== w * h) { ema = new Float32Array(w * h); emaSize = w * h; }
  const alpha = new Uint8ClampedArray(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = Math.min(1, Math.max(0, (raw[i] - 0.22) * 1.65));
    // fast attack, slightly slower release: no flicker, no lag
    const e = ema[i] = p > ema[i] ? ema[i] * 0.2 + p * 0.8 : ema[i] * 0.45 + p * 0.55;
    alpha[i] = e * 255;
  }
  for (const k of masks) k.close();
  res.close?.();
  const t1 = performance.now();
  let lm = [];
  if (m.hands) {
    const r = hands.detectForVideo(bitmap, ts);
    lm = (r.landmarks || []).map((hd) => hd.map((p) => [p.x, p.y]));
  }
  bitmap.close();
  port.postMessage({ type: 'result', id, w, h, alpha, hands: lm, segMs: t1 - t0, handMs: performance.now() - t1 }, [alpha.buffer]);
}

self.onmessage = (ev) => {
  if (ev.data?.type !== 'port' || port) return;
  port = ev.ports[0];
  port.onmessage = (e) => {
    const m = e.data;
    try {
      if (m.type === 'frame') onFrame(m);
    } catch (err) {
      m.bitmap?.close?.();
      port.postMessage({ type: 'error', message: String(err?.message || err), id: m.id });
    }
  };
  init().catch((err) => port.postMessage({ type: 'fatal', message: String(err?.message || err) }));
};
