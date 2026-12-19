// Vision Jutsu popup: pick a jutsu, vanish, capture the room, settings. Talks only to this tab.
const $ = (s) => document.querySelector(s);
const DEFAULTS = { enabled: true, takeover: false, meetingSound: false, effect: 'karasu', handsOn: true, soundOn: true, volume: 0.8, shing: 2 };
const EFFECTS = [
  { id: 'karasu', name: 'Karasu Bunshin', from: 'Crow clone', icon: '🪶', tint: '#e0263a', desc: 'Shing! The room bleeds red and you shatter into a murder of crows. Reappearing, they fly back and rebuild you.' },
  { id: 'kawarimi', name: 'Kawarimi', from: 'Substitution', icon: '🪵', tint: '#d9d4cc', desc: 'Poof! A cloud of smoke and you’re swapped for a wooden log that drops to the floor.' },
  { id: 'shunshin', name: 'Shunshin', from: 'Body flicker', icon: '🍃', tint: '#6fcf4a', desc: 'A whirlwind of leaves; you blur and you’re gone. Reappearing, the leaves spiral in and drop you back.' },
  { id: 'hiraishin', name: 'Hiraishin', from: 'Flying Thunder God', icon: '⚡', tint: '#ffcc33', desc: 'A burst of golden light, a streak and a crackling after-image: you’re simply gone.' },
  { id: 'kamui', name: 'Kamui', from: 'Space-time', icon: '🌀', tint: '#9a7bff', desc: 'Space twists into a spiral around your face and sucks you into another dimension.' },
  { id: 'goku', name: 'Instant Transmission', from: 'Two fingers', icon: '☝️', tint: '#ff8a1f', desc: 'Two fingers to the forehead, a flicker of speed lines, and you snap out of existence.' },
];
const MEETING = /^https:\/\/(meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|teams\.cloud\.microsoft|([a-z0-9-]+\.)?zoom\.(us|com))\//i;
const DEV = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/i;
const isMac = /Mac/i.test(navigator.platform);
if (!isMac) document.querySelectorAll('kbd').forEach((k) => { k.textContent = k.textContent.replace('⌥⇧', 'Alt+Shift+'); });

let tab = null, frameId = null, settings = { ...DEFAULTS }, status = { active: false };

function paintEffect(id) {
  const e = EFFECTS.find((x) => x.id === id) || EFFECTS[0];
  document.documentElement.style.setProperty('--tint', e.tint);
  document.querySelectorAll('.j').forEach((b) => b.classList.toggle('on', b.dataset.id === e.id));
  $('#desc').textContent = e.desc;
}
function build() {
  const box = $('#jutsu');
  for (const e of EFFECTS) {
    const b = document.createElement('button');
    b.className = 'j'; b.dataset.id = e.id; b.style.setProperty('--t', e.tint);
    const ico = document.createElement('span'); ico.className = 'ico'; ico.textContent = e.icon;
    const t = document.createElement('span');
    const n = document.createElement('b'); n.textContent = e.name;
    const f = document.createElement('small'); f.textContent = e.from;
    t.append(n, f); b.append(ico, t);
    b.addEventListener('click', () => { save({ effect: e.id }); cmd('pick', { effect: e.id }); });
    box.append(b);
  }
}
function save(patch) {
  settings = { ...settings, ...patch };
  chrome.storage.local.set(patch);
  paintSettings();
}
function paintSettings() {
  for (const k of ['enabled', 'handsOn', 'soundOn', 'meetingSound', 'takeover']) $('#' + k).checked = !!settings[k];
  $('#volume').value = settings.volume;
  document.querySelectorAll('#shing button').forEach((b) => b.classList.toggle('on', Number(b.dataset.n) === Number(settings.shing)));
  paintEffect(settings.effect);
}

function paintStatus() {
  const active = !!status.active && frameId !== null;
  if (active && status.effect) paintEffect(status.effect); // show the jutsu that will actually play
  const onSite = active || (tab && (MEETING.test(tab.url || '') || DEV.test(tab.url || '')));
  $('#guide').hidden = active;
  $('#guideTitle').textContent = onSite ? 'Not on in this meeting yet' : 'How to use it';
  $('#controls').hidden = !active;
  $('#live').hidden = !active;
  $('#capture').disabled = !active || !status.ready || status.capturing || status.jutsu !== 'visible';
  if (!onSite) $('#where').textContent = 'Open Google Meet, Teams or Zoom in this browser.';
  else if (!active) $('#where').textContent = 'Choose “Vision Jutsu Camera” as your camera.';
  else if (status.engineError) $('#where').textContent = 'Engine problem: ' + status.engineError;
  else if (!status.ready) $('#where').textContent = 'Warming up the cut-out and hand tracking…';
  else $('#where').textContent = `Live · ${status.fps} fps · cut-out ${status.segMs} ms · ${status.delegate}`;
  if (!active) return;
  const gone = status.jutsu === 'gone' || status.jutsu === 'appearing';
  const v = $('#vanish');
  v.disabled = !status.ready || status.jutsu === 'vanishing' || status.jutsu === 'appearing' || status.capturing;
  v.classList.toggle('gone', gone);
  $('#vanishLbl').textContent = gone ? 'Reappear' : 'Vanish';
  $('#live').classList.toggle('gone', gone);
  $('#liveTxt').textContent = gone ? 'VANISHED' : 'LIVE';
  $('#h1').classList.toggle('on', status.handsSeen >= 1);
  $('#h2').classList.toggle('on', status.handsSeen >= 2);
  $('#handsRow').classList.toggle('hit', !!status.gesture);
  $('#handTxt').textContent = !settings.handsOn ? 'Hand signs off'
    : status.jutsu === 'vanishing' || status.jutsu === 'appearing' ? 'Jutsu in progress…'
    : status.gesture === 'seal' ? 'Hand seal!' : status.gesture === 'goku' ? 'Instant Transmission!'
    : status.handsSeen >= 2 ? 'Both hands seen: press palms together'
    : status.handsSeen === 1 ? 'One hand seen: bring in the other' : 'Show your hands';
  $('.room').classList.toggle('good', !!status.captured);
  $('#roomTxt').textContent = status.capturing ? 'Step out of view…'
    : status.captured ? '✓ Captured. You vanish into this room.'
    : `Not captured yet (${status.roomKnown}% learned). Capture it once for a clean vanish.`;
  $('#capture').firstChild.textContent = status.captured ? '📸 Recapture ' : '📸 Capture ';
}

async function poll() {
  if (tab) {
    frameId = await chrome.runtime.sendMessage({ type: 'which', tabId: tab.id }).catch(() => null);
    status = frameId === null ? { active: false }
      : await chrome.tabs.sendMessage(tab.id, { type: 'status' }, { frameId }).catch(() => ({ active: false }));
    status ||= { active: false };
  }
  paintStatus();
}
function cmd(c, extra = {}) {
  if (tab && frameId !== null) chrome.tabs.sendMessage(tab.id, { type: 'cmd', cmd: c, ...extra }, { frameId }).catch(() => {});
  setTimeout(poll, 60);
}

build();
$('#vanish').addEventListener('click', () => cmd('vanish'));
$('#capture').addEventListener('click', () => cmd('capture'));
for (const k of ['enabled', 'handsOn', 'soundOn', 'meetingSound', 'takeover']) $('#' + k).addEventListener('change', (e) => save({ [k]: e.target.checked }));
$('#volume').addEventListener('input', (e) => save({ volume: Number(e.target.value) }));
document.querySelectorAll('#shing button').forEach((b) => b.addEventListener('click', () => save({ shing: Number(b.dataset.n) })));

chrome.storage.local.get(DEFAULTS, (s) => { settings = s; paintSettings(); });
// (#tabId=… lets the test harness open this page in a tab and point it at another tab)
const forced = Number(new URLSearchParams(location.hash.slice(1)).get('tabId')) || 0;
chrome.tabs.query(forced ? {} : { active: true, currentWindow: true }, (tabs) => {
  tab = (forced ? tabs.find((t) => t.id === forced) : tabs[0]) || null;
  poll(); setInterval(poll, 250);
});
