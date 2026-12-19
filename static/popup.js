// Vision Jutsu popup: pick a jutsu, vanish, capture the room, settings. Talks only to this tab.
const $ = (s) => document.querySelector(s);
const DEFAULTS = { takeover: false, meetingSound: false, effect: 'karasu', handsOn: true, soundOn: true, volume: 0.8 };
const EFFECTS = [
  { id: 'karasu', name: 'Murder of Crows', icon: 'crow-icon.png', tint: '#e0263a' },
  { id: 'kawarimi', name: 'Substitution', icon: '🪵', tint: '#d9d4cc' },
  { id: 'shunshin', name: 'Shunshin', icon: '🍃', tint: '#6fcf4a' },
  { id: 'hiraishin', name: 'Flying Raijin', icon: '⚡', tint: '#ffcc33' },
  { id: 'kamui', name: 'Kamui', icon: '🌀', tint: '#9a7bff' },
  { id: 'goku', name: 'Instant Transmission', icon: '☝️', tint: '#ff8a1f' },
];
const MEETING = /^https:\/\/(meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|teams\.cloud\.microsoft|([a-z0-9-]+\.)?zoom\.(us|com))\//i;
const DEV = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/i;
// show the shortcuts as this computer writes them (⌥⇧V on a Mac, Alt+Shift+V on Windows), or as the user changed them
chrome.commands.getAll((list) => {
  for (const c of list) { const k = document.querySelector(`kbd[data-cmd="${c.name}"]`); if (k) k.textContent = c.shortcut || ''; }
});

let tab = null, frameId = null, settings = { ...DEFAULTS }, status = { active: false };

function paintEffect(id) {
  const e = EFFECTS.find((x) => x.id === id) || EFFECTS[0];
  document.documentElement.style.setProperty('--tint', e.tint);
  document.querySelectorAll('.j').forEach((b) => b.classList.toggle('on', b.dataset.id === e.id));
}
function build() {
  const box = $('#jutsu');
  for (const e of EFFECTS) {
    const b = document.createElement('button');
    b.className = 'j'; b.dataset.id = e.id; b.style.setProperty('--t', e.tint);
    const ico = document.createElement('span'); ico.className = 'ico';
    if (e.icon.endsWith('.png')) { const im = new Image(); im.src = e.icon; im.alt = ''; ico.append(im); } else ico.textContent = e.icon;
    const n = document.createElement('span'); n.textContent = e.name;
    b.append(ico, n);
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
  for (const k of ['handsOn', 'soundOn', 'meetingSound', 'takeover']) $('#' + k).checked = !!settings[k];
  $('#volume').value = settings.volume;
  paintEffect(settings.effect);
}

function paintStatus() {
  const active = !!status.active && frameId !== null;
  if (active && status.effect) paintEffect(status.effect); // show the jutsu that will actually play
  const onSite = active || (tab && (MEETING.test(tab.url || '') || DEV.test(tab.url || '')));
  $('#guide').hidden = active;
  $('#controls').hidden = !active;
  $('#live').hidden = !active;
  $('#capture').disabled = !active || !status.ready || status.capturing || status.jutsu !== 'visible';
  const where = $('#where');
  where.title = '';
  if (!onSite) where.textContent = 'Not on a meeting page';
  else if (!active) where.textContent = 'Camera not picked yet';
  else if (status.engineError) { where.textContent = 'Something went wrong'; where.title = status.engineError; }
  else if (!status.ready) where.textContent = 'Starting…';
  else { where.textContent = `${status.fps} fps`; where.title = `cut-out ${status.segMs} ms · ${status.delegate}`; }
  if (!active) return;
  const gone = status.jutsu === 'gone' || status.jutsu === 'appearing';
  const v = $('#vanish');
  v.disabled = !status.ready || status.jutsu === 'vanishing' || status.jutsu === 'appearing' || status.capturing;
  v.classList.toggle('gone', gone);
  $('#vanishLbl').textContent = gone ? 'Reappear' : 'Vanish';
  $('#live').classList.toggle('gone', gone);
  $('#liveTxt').textContent = gone ? 'Vanished' : 'Active';
  $('#h1').classList.toggle('on', status.handsSeen >= 1);
  $('#h2').classList.toggle('on', status.handsSeen >= 2);
  $('#handsRow').classList.toggle('hit', !!status.gesture);
  $('#handTxt').textContent = !settings.handsOn ? 'Hand signs off'
    : status.jutsu === 'vanishing' || status.jutsu === 'appearing' ? '…'
    : status.gesture ? 'Got it!'
    : status.handsSeen >= 2 ? 'Palms together'
    : status.handsSeen === 1 ? 'Show the other hand' : 'Show your hands';
  $('.room').classList.toggle('good', !!status.captured);
  $('#roomTxt').textContent = status.capturing ? 'Step out of view…' : status.captured ? 'Captured ✓' : 'Not captured';
  $('#captureLbl').textContent = status.captured ? 'Recapture' : 'Capture';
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
for (const k of ['handsOn', 'soundOn', 'meetingSound', 'takeover']) $('#' + k).addEventListener('change', (e) => save({ [k]: e.target.checked }));
$('#volume').addEventListener('input', (e) => save({ volume: Number(e.target.value) }));

chrome.storage.local.get(DEFAULTS, (s) => { settings = s; paintSettings(); });
// (#tabId=… lets the test harness open this page in a tab and point it at another tab)
const forced = Number(new URLSearchParams(location.hash.slice(1)).get('tabId')) || 0;
chrome.tabs.query(forced ? {} : { active: true, currentWindow: true }, (tabs) => {
  tab = (forced ? tabs.find((t) => t.id === forced) : tabs[0]) || null;
  poll(); setInterval(poll, 250);
});
// the info badges sit inside the toggle labels: clicking one shows its tip, it doesn't flip the switch
document.querySelectorAll('.info').forEach((i) => i.addEventListener('click', (e) => e.preventDefault()));
