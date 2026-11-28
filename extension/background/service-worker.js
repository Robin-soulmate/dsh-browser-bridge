/** Service worker：接线、生命周期、标签页事件、弹窗消息。 */
import { KEYS, isBlockedUrl } from './constants.js';
import { setLocal } from './store.js';
import { WsClient } from './ws-client.js';
import { TabManager } from './tab-manager.js';
import { Executor } from './executor.js';

const ALARM = 'dbb-keepalive';

let ws = null;
let bootPromise = null;

const tabs = new TabManager({
  notify: (event, data) => {
    ws?.notify(event, data);
  },
});

const executor = new Executor({ tabs });

async function updateBadge(status) {
  try {
    if (status.connected && status.controlEnabled) {
      await chrome.action.setBadgeBackgroundColor({ color: '#2F5BC4' });
      await chrome.action.setBadgeText({ text: '' });
    } else if (status.connected) {
      await chrome.action.setBackgroundColor?.({ color: '#E59A1C' });
      await chrome.action.setBadgeText({ text: '' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    /* ignore */
  }
}

ws = new WsClient({
  onStatus: (status) => {
    void updateBadge(status);
  },
  onEvent: (event) => {
    if (event === 'control.enabled' || event === 'control.revoked') {
      void updateBadge(ws.snapshot());
    }
  },
  onConnected: () => {
    tabs.broadcast();
  },
});

async function boot() {
  if (bootPromise !== null) return bootPromise;
  bootPromise = (async () => {
    await ws.init();
    await tabs.restore();
    await ws.connect().catch(() => {});
  })().finally(() => {
    bootPromise = null;
  });
  return bootPromise;
}

async function keepalive() {
  if (!ws.connected) {
    await ws.connect().catch(() => {});
    return;
  }
  ws.notify('heartbeat', { at: Date.now() });
}

async function setControl(enabled) {
  ws.controlEnabled = enabled;
  await setLocal(KEYS.control, enabled);
  if (enabled) ws.notify('control.enabled', { at: Date.now() });
  else ws.notify('control.revoked', { at: Date.now() });
  await updateBadge(ws.snapshot());
}

async function stopEverything() {
  await setControl(false);
  await tabs.detachAll();
}

// ---------------------------------------------------------------- lifecycle

chrome.runtime.onInstalled.addListener(() => {
  void boot();
});
chrome.runtime.onStartup.addListener(() => {
  void boot();
});

chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM) return;
  void boot().then(() => keepalive()).catch(() => {});
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'emergency-stop') void stopEverything();
});

// ------------------------------------------------------------- tab events

function broadcastSoon() {
  tabs.broadcast();
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' || typeof changeInfo.url === 'string') {
    ws?.notify('tab.navigated', { tabId, url: tab?.url ?? changeInfo.url ?? '', title: tab?.title ?? '' });
    if (ws?.connected) void tabs.ensureInjected(tabId).catch(() => {});
  }
  broadcastSoon();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabs.attached.delete(tabId)) void tabs.persist();
  broadcastSoon();
});

chrome.tabs.onActivated.addListener(() => {
  broadcastSoon();
});

// --------------------------------------------------------- popup messages

async function popupState() {
  let active = null;
  try {
    const list = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tab = list[0];
    if (tab) {
      active = {
        id: tab.id,
        title: tab.title ?? '',
        url: tab.url ?? '',
        controllable: !isBlockedUrl(tab.url ?? ''),
      };
    }
  } catch {
    /* ignore */
  }
  const status = ws.snapshot();
  return {
    ok: true,
    connected: status.connected,
    connecting: status.connecting,
    port: status.port,
    paired: typeof status.token === 'string' && status.token.length > 0,
    controlEnabled: status.controlEnabled,
    serverVersion: status.serverVersion,
    lastError: status.lastError,
    attached: await tabs.attachedInfo(),
    activeTab: active,
  };
}

async function handlePopup(msg) {
  switch (msg.type) {
    case 'state':
      return popupState();
    case 'pair': {
      try {
        await ws.pairWithCode(msg.code);
        return { ok: true, state: await popupState() };
      } catch (err) {
        return { ok: false, error: err?.message ?? String(err), code: err?.code ?? 'INTERNAL' };
      }
    }
    case 'unpair': {
      ws.disconnect();
      await tabs.detachAll();
      return { ok: true, state: await popupState() };
    }
    case 'setControl': {
      await setControl(msg.value === true);
      return { ok: true, state: await popupState() };
    }
    case 'attach': {
      try {
        await tabs.attach(msg.tabId);
        return { ok: true, state: await popupState() };
      } catch (err) {
        return { ok: false, error: err?.message ?? String(err), code: err?.code ?? 'INTERNAL' };
      }
    }
    case 'detach': {
      await tabs.detach(msg.tabId);
      return { ok: true, state: await popupState() };
    }
    case 'rescan': {
      await ws.discoverPort(true);
      ws.disconnect();
      await ws.connect().catch(() => {});
      return { ok: true, state: await popupState() };
    }
    case 'stop': {
      await stopEverything();
      return { ok: true, state: await popupState() };
    }
    default:
      return { ok: false, error: `unknown popup message ${msg.type}` };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.channel !== 'dbb-popup') return false;
  void handlePopup(msg).then(sendResponse).catch((err) => {
    sendResponse({ ok: false, error: err?.message ?? String(err) });
  });
  return true;
});

// --------------------------------------------------- requests from desktop

ws.onEvent = ws.onEvent; // 占位，保持结构清晰

async function handleHostRequest(method, params) {
  return executor.handle(method, params);
}

// WsClient 把 host 的请求转成 Promise 响应：这里挂上分发器。
// （WsClient 内部通过 request() 发请求，host→ext 的请求走下面的 hook。）
if (typeof ws.attachRequestHandler === 'function') {
  ws.attachRequestHandler(handleHostRequest);
}

void boot();
