/** 标签页：枚举、接管（注入 content script）、标记、广播。 */
import { isBlockedUrl } from './constants.js';
import { getSession, setSession } from './store.js';

const ATTACH_KEY = 'dbb.attached';
const GROUP_TITLE = 'DSH';
const BADGE_COLOR = '#2F5BC4';

function failure(code, message) {
  const err = new Error(message ?? code);
  err.code = code;
  return err;
}

export class TabManager {
  constructor({ notify }) {
    this.notify = notify;
    this.attached = new Set();
    this.broadcastTimer = null;
    this.groupId = null;
  }

  async restore() {
    const saved = await getSession(ATTACH_KEY, []);
    const tabs = await chrome.tabs.query({});
    const alive = new Set(tabs.map((tab) => tab.id));
    this.attached = new Set((Array.isArray(saved) ? saved : []).filter((id) => alive.has(id)));
    for (const tabId of this.attached) {
      void this.#decorate(tabId);
    }
  }

  async persist() {
    await setSession(ATTACH_KEY, [...this.attached]);
  }

  async list() {
    const tabs = await chrome.tabs.query({});
    return tabs.map((tab) => ({
      id: tab.id,
      title: tab.title ?? '',
      url: tab.url ?? '',
      active: tab.active === true,
      attached: this.attached.has(tab.id),
      controllable: !isBlockedUrl(tab.url ?? ''),
    }));
  }

  /** 200ms 节流广播，避免标签页抖动时刷屏。 */
  broadcast() {
    if (this.broadcastTimer !== null) return;
    this.broadcastTimer = setTimeout(async () => {
      this.broadcastTimer = null;
      try {
        const tabs = await this.list();
        this.notify('tabs.updated', { tabs });
      } catch (err) {
        console.warn('[dbb] broadcast tabs failed', err);
      }
    }, 200);
  }

  async get(tabId) {
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      throw failure('TAB_NOT_FOUND', `标签页 ${tabId} 不存在`);
    }
  }

  async ensureInjected(tabId) {
    const tab = await this.get(tabId);
    if (isBlockedUrl(tab.url ?? '')) {
      throw failure('BLOCKED_SITE', `站点受保护，不能注入脚本：${tab.url}`);
    }
    try {
      const pong = await chrome.tabs.sendMessage(tabId, { channel: 'dbb', method: 'ping' }, { frameId: 0 });
      if (pong && pong.ok === true) return true;
    } catch {
      /* 还没注入，下面注入 */
    }
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      files: ['content/content.js'],
    });
    try {
      await chrome.scripting.insertCSS({
        target: { tabId, allFrames: false },
        files: ['content/content.css'],
      });
    } catch {
      /* 样式失败不影响功能 */
    }
    const pong = await chrome.tabs.sendMessage(tabId, { channel: 'dbb', method: 'ping' }, { frameId: 0 });
    if (!pong || pong.ok !== true) throw failure('FRAME_GONE', 'content script 注入失败');
    return true;
  }

  async attach(tabId) {
    const tab = await this.get(tabId);
    if (isBlockedUrl(tab.url ?? '')) {
      throw failure('BLOCKED_SITE', `站点受保护，不能接管：${tab.url}`);
    }
    await this.ensureInjected(tabId);
    this.attached.add(tabId);
    await this.persist();
    await this.#decorate(tabId);
    this.broadcast();
    return { tabId, title: tab.title ?? '', url: tab.url ?? '' };
  }

  async detach(tabId) {
    this.attached.delete(tabId);
    await this.persist();
    await this.#undecorate(tabId);
    this.broadcast();
    return { tabId, released: true };
  }

  async detachAll() {
    const ids = [...this.attached];
    for (const tabId of ids) {
      this.attached.delete(tabId);
      await this.#undecorate(tabId);
    }
    await this.persist();
    this.broadcast();
    return ids;
  }

  async attachedInfo() {
    const out = [];
    for (const tabId of this.attached) {
      try {
        const tab = await chrome.tabs.get(tabId);
        out.push({ id: tab.id, title: tab.title ?? '', url: tab.url ?? '' });
      } catch {
        this.attached.delete(tabId);
      }
    }
    return out;
  }

  async #decorate(tabId) {
    try {
      await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR, tabId });
      await chrome.action.setBadgeText({ text: '●', tabId });
    } catch {
      /* 标签页已关闭 */
    }
    try {
      if (chrome.tabs.group && chrome.tabGroups) {
        const groupId = await chrome.tabs.group({ tabIds: [tabId] });
        this.groupId = groupId;
        await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: 'blue' });
      }
    } catch {
      /* tabGroups 不可用（例如企业策略）时不阻断 */
    }
  }

  async #undecorate(tabId) {
    try {
      await chrome.action.setBadgeText({ text: '', tabId });
    } catch {
      /* ignore */
    }
    try {
      if (chrome.tabs.ungroup) await chrome.tabs.ungroup(tabId);
    } catch {
      /* ignore */
    }
  }
}
