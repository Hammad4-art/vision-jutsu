// Remembers which frame of each tab runs the Vision Jutsu Camera, relays notices to the top of the
// tab and turns the keyboard shortcuts into commands. No network access, no other tabs.
const key = (tabId) => 'frame:' + tabId;

async function activeFrame(tabId) {
  const v = (await chrome.storage.session.get(key(tabId)))[key(tabId)];
  return v ?? null;
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  const tabId = m.tabId ?? sender.tab?.id;
  if (m.type === 'frame-active' && sender.tab) {
    (async () => {
      if (m.active) await chrome.storage.session.set({ [key(tabId)]: sender.frameId });
      else if ((await activeFrame(tabId)) === sender.frameId) await chrome.storage.session.remove(key(tabId));
    })();
  } else if (m.type === 'which') {
    activeFrame(tabId).then(reply);
    return true;
  } else if (m.type === 'toast' && sender.tab) {
    chrome.tabs.sendMessage(tabId, { type: 'toast', notice: m.notice }, { frameId: 0 }).catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  if (!tab?.id) return;
  const frameId = await activeFrame(tab.id);
  if (frameId === null) {
    chrome.tabs.sendMessage(tab.id, { type: 'toast', notice: { text: 'Choose “Vision Jutsu Camera” as your camera in the meeting first.', kind: 'warn' } }, { frameId: 0 }).catch(() => {});
    return;
  }
  chrome.tabs.sendMessage(tab.id, { type: 'cmd', cmd }, { frameId }).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(key(tabId)));
chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.status === 'loading') chrome.storage.session.remove(key(tabId)); });
