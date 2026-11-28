/** 把桌面端的 call 翻译成 chrome.tabs / chrome.scripting 调用。 */
import { isBlockedUrl } from './constants.js';

function failure(code, message) {
  const err = new Error(message ?? code);
  err.code = code;
  return err;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const PAGE_METHODS = new Set([
  'page.snapshot', 'page.text', 'page.html',
  'page.click', 'page.fill', 'page.type', 'page.press',
  'page.hover', 'page.scroll', 'page.select', 'page.waitFor',
]);

export class Executor {
  constructor({ tabs }) {
    this.tabs = tabs;
  }

  async handle(method, params = {}) {
    switch (method) {
      case 'ping':
        return { pong: true, at: Date.now() };
      case 'tabs.list':
        return { tabs: await this.tabs.list() };
      case 'tabs.create':
        return this.#createTab(params);
      case 'tabs.close':
        return this.#closeTab(params);
      case 'tabs.activate':
        return this.#activateTab(params);
      case 'tabs.attach':
        return this.tabs.attach(this.#requireTabId(params));
      case 'tabs.detach':
        return this.tabs.detach(this.#requireTabId(params));
      case 'page.screenshot':
        return this.#screenshot(params);
      case 'page.navigate':
        return this.#navigate(params);
      case 'page.reload':
        return this.#reload(params);
      case 'page.back':
      case 'page.forward':
        return this.#travel(method, params);
      case 'page.evaluate':
        throw failure('EVAL_BLOCKED', 'page.evaluate 默认关闭（MV3 CSP + 安全考虑）');
      default:
        if (PAGE_METHODS.has(method)) return this.#pageCall(method, params);
        throw failure('INTERNAL', `扩展不认识方法 ${method}`);
    }
  }

  #requireTabId(params) {
    const tabId = params?.tabId;
    if (!Number.isInteger(tabId)) throw failure('TAB_NOT_FOUND', '缺少 tabId');
    return tabId;
  }

  async #createTab(params) {
    const url = typeof params.url === 'string' && params.url.length > 0 ? params.url : 'about:blank';
    const tab = await chrome.tabs.create({ url, active: params.active !== false });
    this.tabs.broadcast();
    return { tabId: tab.id, title: tab.title ?? '', url: tab.url ?? url };
  }

  async #closeTab(params) {
    const tabId = this.#requireTabId(params);
    try {
      await chrome.tabs.remove(tabId);
    } catch {
      throw failure('TAB_NOT_FOUND', `标签页 ${tabId} 已不存在`);
    }
    this.tabs.attached.delete(tabId);
    await this.tabs.persist();
    this.tabs.broadcast();
    return { tabId, closed: true };
  }

  async #activateTab(params) {
    const tabId = this.#requireTabId(params);
    const tab = await this.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch {
      /* 窗口可能已关闭 */
    }
    return { tabId, active: true };
  }

  async #pageCall(method, params) {
    const tabId = this.#requireTabId(params);
    await this.tabs.ensureInjected(tabId);
    const frameId = Number.isInteger(params.frameId) ? params.frameId : 0;
    let response;
    try {
      response = await chrome.tabs.sendMessage(
        tabId,
        { channel: 'dbb', method, params: { ...params, tabId } },
        { frameId },
      );
    } catch (err) {
      throw failure('FRAME_GONE', `页面没有响应（可能刚刚跳转）：${err?.message ?? err}`);
    }
    if (!response || response.ok !== true) {
      const code = response?.error?.code ?? 'INTERNAL';
      throw failure(code, response?.error?.message ?? '页面执行失败');
    }
    return response.result ?? {};
  }

  async #navigate(params) {
    const tabId = this.#requireTabId(params);
    const url = String(params.url ?? '');
    if (url.length === 0) throw failure('INTERNAL', '缺少 url');
    const tab = await this.tabs.get(tabId);
    if (isBlockedUrl(url)) throw failure('BLOCKED_SITE', `不能导航到受保护地址：${url}`);
    await chrome.tabs.update(tabId, { url });
    await this.#waitForLoad(tabId, Number.isInteger(params.timeoutMs) ? params.timeoutMs : 15000);
    const after = await this.tabs.get(tabId).catch(() => tab);
    this.tabs.broadcast();
    return { tabId, url: after.url ?? url, title: after.title ?? '' };
  }

  async #reload(params) {
    const tabId = this.#requireTabId(params);
    await chrome.tabs.reload(tabId);
    await this.#waitForLoad(tabId, 15000);
    const tab = await this.tabs.get(tabId);
    return { tabId, url: tab.url ?? '', title: tab.title ?? '' };
  }

  async #travel(method, params) {
    const tabId = this.#requireTabId(params);
    const go = method === 'page.back' ? chrome.tabs.goBack : chrome.tabs.goForward;
    try {
      if (typeof go === 'function') await go.call(chrome.tabs, tabId);
      else {
        await this.tabs.ensureInjected(tabId);
        await chrome.tabs.sendMessage(tabId, {
          channel: 'dbb',
          method: method === 'page.back' ? 'page.historyBack' : 'page.historyForward',
          params: {},
        }, { frameId: 0 });
      }
    } catch (err) {
      throw failure('FRAME_GONE', `无法${method === 'page.back' ? '后退' : '前进'}：${err?.message ?? err}`);
    }
    await sleep(200);
    const tab = await this.tabs.get(tabId);
    this.tabs.broadcast();
    return { tabId, url: tab.url ?? '', title: tab.title ?? '' };
  }

  async #screenshot(params) {
    const tabId = this.#requireTabId(params);
    const tab = await this.tabs.get(tabId);
    if (!tab.active) {
      await chrome.tabs.update(tabId, { active: true });
      await sleep(300);
    }
    let dataUrl;
    try {
      dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    } catch (err) {
      throw failure('INTERNAL', `截图失败（${err?.message ?? err}）。目标标签页需要在前台可见。`);
    }
    this.tabs.broadcast();
    return { dataUrl, url: tab.url ?? '', title: tab.title ?? '', width: tab.width ?? 0, height: tab.height ?? 0 };
  }

  async #waitForLoad(tabId, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    // 先给浏览器一点时间进入 loading，否则可能读到旧状态
    await sleep(120);
    while (Date.now() < deadline) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === 'complete') return true;
      } catch {
        throw failure('TAB_NOT_FOUND', '页面在加载过程中被关闭');
      }
      await sleep(200);
    }
    return false;
  }
}
