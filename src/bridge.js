// Extension side of the meeting page (isolated from the page's own scripts). It tells the page hook
// where the engine frame lives, passes settings and commands in, status and notices out, and draws
// the small countdown / notice pill at the top of the meeting.
const DEFAULTS = { enabled: true, takeover: false, meetingSound: false, effect: 'karasu', handsOn: true, soundOn: true, volume: 0.8, shing: 2 };
const TOP = window === window.top;
document.documentElement.setAttribute('data-vision-jutsu-engine', chrome.runtime.getURL('engine.html'));

const toPage = (m) => document.dispatchEvent(new CustomEvent('vision-jutsu:to-page', { detail: JSON.stringify(m) }));
const parse = (e) => { try { return JSON.parse(e.detail); } catch { return null; } };

chrome.storage.local.get(DEFAULTS, (s) => toPage({ type: 'settings', settings: s }));
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  const s = {};
  for (const [k, v] of Object.entries(ch)) s[k] = v.newValue;
  toPage({ type: 'settings', settings: s });
});

let last = { active: false };
document.addEventListener('vision-jutsu:status', (e) => {
  const s = parse(e);
  if (!s) return;
  const was = last.active;
  last = s;
  if (s.active !== was) chrome.runtime.sendMessage({ type: 'frame-active', active: s.active }).catch(() => {});
});
document.addEventListener('vision-jutsu:notice', (e) => {
  const n = parse(e);
  if (!n) return;
  if (TOP) toast(n);
  else chrome.runtime.sendMessage({ type: 'toast', notice: n }).catch(() => {});
});

chrome.runtime.onMessage.addListener((m, _sender, reply) => {
  if (m.type === 'status') reply(last);
  else if (m.type === 'cmd') { toPage({ type: 'cmd', cmd: m.cmd, effect: m.effect }); reply(true); }
  else if (m.type === 'toast' && TOP) { toast(m.notice); reply(true); }
});

// ---------------- The pill at the top of the meeting (only you see it, never your camera) ----------------
let host = null, box = null, big = null, text = null, hideT = 0;
function ensureToast() {
  if (host?.isConnected) return;
  host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', top: '18px', left: '50%', transform: 'translateX(-50%)', zIndex: '2147483647', pointerEvents: 'none' });
  const root = host.attachShadow({ mode: 'closed' });
  box = document.createElement('div');
  Object.assign(box.style, {
    display: 'flex', alignItems: 'center', gap: '14px', padding: '12px 20px 12px 14px', borderRadius: '16px',
    background: 'rgba(16,14,18,.92)', color: '#fff', font: '600 14px/1.35 system-ui, -apple-system, Segoe UI, sans-serif',
    boxShadow: '0 12px 40px rgba(0,0,0,.45), inset 0 0 0 1px rgba(255,255,255,.08)', maxWidth: '520px',
    transition: 'opacity .2s, transform .2s', opacity: '0', transform: 'translateY(-8px)',
  });
  const badge = document.createElement('div');
  Object.assign(badge.style, { width: '28px', height: '28px', borderRadius: '8px', flex: 'none', display: 'grid', placeItems: 'center',
    background: 'linear-gradient(135deg,#ff9e3d,#ee4d1a 55%,#9e1420)', font: '700 15px/1 serif' });
  badge.textContent = '忍';
  big = document.createElement('div');
  Object.assign(big.style, { font: '800 30px/1 system-ui, -apple-system, Segoe UI, sans-serif', minWidth: '28px', textAlign: 'center' });
  text = document.createElement('div');
  box.append(badge, big, text);
  root.append(box);
  document.documentElement.append(host);
}
function toast(n) {
  ensureToast();
  text.textContent = n.text || '';
  big.textContent = n.countdown ?? '';
  big.style.display = n.countdown == null ? 'none' : '';
  box.style.boxShadow = '0 12px 40px rgba(0,0,0,.45), inset 0 0 0 1px ' + (n.kind === 'warn' ? 'rgba(255,180,60,.6)' : n.kind === 'ok' ? 'rgba(61,220,132,.55)' : 'rgba(255,255,255,.08)');
  box.style.opacity = '1'; box.style.transform = 'none';
  clearTimeout(hideT);
  hideT = setTimeout(() => { box.style.opacity = '0'; box.style.transform = 'translateY(-8px)'; }, n.ms || 4500);
}
