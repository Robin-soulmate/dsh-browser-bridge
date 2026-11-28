/** 与 DSH 桌面端之间的 WebSocket 客户端（跑在扩展 service worker 里）。 */
import { PROTOCOL_VERSION, WS_PATH, PORT_START, PORT_END, KEYS } from './constants.js';
import { getLocal, setLocal, removeLocal } from './store.js';

const RECONNECT_MIN = 1000;
const RECONNECT_MAX = 15000;
const HEARTBEAT_MS = 20000;

function detectBrowser(ua) {
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\//.test(ua)) return 'Opera';
  if (/Brave/.test(ua)) return 'Brave';
  if (/Chrome\//.test(ua)) return 'Chrome';
  return 'Chromium';
}

function randomId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function failure(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class WsClient {
  constructor({ onStatus, onEvent, onConnected, onRequest } = {}) {
    this.onStatus = onStatus ?? (() => {});
    this.onEvent = onEvent ?? (() => {});
    this.onConnected = onConnected ?? (() => {});
    this.onRequest = onRequest ?? null;
    this.ws = null;
    this.connecting = null;
    this.port = null;
    this.token = null;
    this.connected = false;
    this.controlEnabled = true;
    this.serverVersion = '';
    this.lastError = '';
    this.seq = 0;
    this.pending = new Map();
    this.keepalive = null;
    this.reconnectTimer = null;
    this.backoff = RECONNECT_MIN;
    this.shouldRun = true;
    this.pairWaiter = null;
  }

  async init() {
    this.token = (await getLocal(KEYS.token)) ?? null;
    const port = await getLocal(KEYS.port);
    if (Number.isInteger(port)) this.port = port;
    const control = await getLocal(KEYS.control);
    if (typeof control === 'boolean') this.controlEnabled = control;
  }

  snapshot() {
    return {
      connected: this.connected,
      connecting: this.connecting !== null,
      port: this.port,
      token: this.token,
      controlEnabled: this.controlEnabled,
      serverVersion: this.serverVersion,
      lastError: this.lastError,
    };
  }

  emitStatus() {
    try {
      this.onStatus(this.snapshot());
    } catch (err) {
      console.warn('[dbb] status handler failed', err);
    }
  }

  /** 扫 48620–48630 找桌面端；找到后缓存端口。 */
  async discoverPort(force = false) {
    const cached = force ? null : (await getLocal(KEYS.port));
    const ports = [];
    for (let port = PORT_START; port <= PORT_END; port += 1) ports.push(port);

    // 并行探测：桌面端重启后可能换端口，同一进程里也可能残留旧 Bridge，
    // 所以不能“第一个响应的就算”，要比较 startedAt 取最新的那个。
    const probes = await Promise.all(ports.map(async (port) => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 600);
        const res = await fetch(`http://127.0.0.1:${port}/health`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) return null;
        const data = await res.json().catch(() => null);
        if (!data || data.ok !== true) return null;
        return { port, data, startedAt: Number(data.startedAt) || 0 };
      } catch {
        /* 该端口没有桌面端，继续 */
        return null;
      }
    }));

    const found = probes.filter(Boolean);
    if (found.length === 0) return null;
    found.sort((a, b) => {
      if (b.startedAt !== a.startedAt) return b.startedAt - a.startedAt;
      if (cached && a.port === Number(cached)) return -1;
      if (cached && b.port === Number(cached)) return 1;
      return a.port - b.port;
    });
    const best = found[0];
    this.port = best.port;
    await setLocal(KEYS.port, best.port);
    if (typeof best.data.version === 'string') this.serverVersion = best.data.version;
    return best.port;
  }

  async ensureClientId() {
    let id = await getLocal(KEYS.clientId);
    if (typeof id !== 'string' || id.length === 0) {
      id = randomId();
      await setLocal(KEYS.clientId, id);
    }
    return id;
  }

  async connect({ code } = {}) {
    this.shouldRun = true;
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    if (this.connecting !== null) return this.connecting;
    this.connecting = this.#openSocket(code).finally(() => {
      this.connecting = null;
      this.emitStatus();
    });
    return this.connecting;
  }

  async #openSocket(code) {
    this.lastError = '';
    this.emitStatus();
    const port = await this.discoverPort();
    if (port === null) {
      this.lastError = 'desktop-not-found';
      this.#scheduleReconnect();
      return;
    }
    const token = this.token ?? (await getLocal(KEYS.token));
    const storedCode = code ?? (await getLocal(KEYS.code));
    const clientId = await this.ensureClientId();

    const ws = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`);
    this.ws = ws;

    ws.onopen = () => {
      const hello = {
        type: 'hello',
        clientId,
        browser: detectBrowser(navigator.userAgent),
        version: chrome.runtime.getManifest().version,
      };
      if (typeof token === 'string' && token.length > 0) hello.token = token;
      else if (typeof storedCode === 'string' && storedCode.length > 0) hello.code = storedCode;
      ws.send(JSON.stringify(hello));
    };

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') this.#handleMessage(event.data);
    };

    ws.onerror = () => {
      // onclose 会接着触发，这里只记录
      this.lastError = 'socket-error';
    };

    ws.onclose = () => {
      const wasConnected = this.connected;
      this.connected = false;
      this.#stopKeepalive();
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(failure('FRAME_GONE', '与桌面端的连接已断开'));
      }
      this.pending.clear();
      if (this.pairWaiter) {
        const waiter = this.pairWaiter;
        this.pairWaiter = null;
        clearTimeout(waiter.timer);
        waiter.reject(failure('NOT_PAIRED', this.lastError || '连接被拒绝'));
      }
      if (wasConnected) this.emitStatus();
      this.#scheduleReconnect();
    };
  }

  #handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg === null || typeof msg !== 'object') return;

    if (msg.type === 'welcome') {
      this.connected = true;
      this.backoff = RECONNECT_MIN;
      this.lastError = '';
      if (msg.server && typeof msg.server.port === 'number') this.port = msg.server.port;
      if (msg.server && typeof msg.server.version === 'string') this.serverVersion = msg.server.version;
      if (typeof msg.token === 'string' && msg.token.length > 0) {
        this.token = msg.token;
        void setLocal(KEYS.token, msg.token);
        void removeLocal(KEYS.code);
      }
      if (msg.control && typeof msg.control.enabled === 'boolean') {
        this.controlEnabled = msg.control.enabled;
        void setLocal(KEYS.control, this.controlEnabled);
      }
      this.#startKeepalive();
      this.emitStatus();
      try {
        this.onConnected();
      } catch (err) {
        console.warn('[dbb] onConnected failed', err);
      }
      if (this.pairWaiter) {
        const waiter = this.pairWaiter;
        this.pairWaiter = null;
        clearTimeout(waiter.timer);
        waiter.resolve({ ok: true });
      }
      return;
    }

    if (msg.type === 'error') {
      const code = msg.error?.code ?? 'INTERNAL';
      this.lastError = msg.error?.message ?? code;
      if (code === 'BAD_TOKEN') {
        this.token = null;
        this.connected = false;
        void removeLocal(KEYS.token);
      }
      if (this.pairWaiter) {
        const waiter = this.pairWaiter;
        this.pairWaiter = null;
        clearTimeout(waiter.timer);
        waiter.reject(failure(code, this.lastError));
      }
      this.emitStatus();
      return;
    }

    // 桌面端发来的请求：{v,id,method,params}，没有 ok 字段
    if (msg.id !== undefined && typeof msg.method === 'string') {
      void this.#handleHostRequest(msg);
      return;
    }

    if (msg.id !== undefined) {
      const entry = this.pending.get(String(msg.id));
      if (entry === undefined) return;
      this.pending.delete(String(msg.id));
      clearTimeout(entry.timer);
      if (msg.ok === true) entry.resolve(msg.result ?? {});
      else entry.reject(failure(msg.error?.code ?? 'INTERNAL', msg.error?.message ?? '调用失败'));
      return;
    }

    if (typeof msg.event === 'string') {
      if (msg.event === 'control.enabled') {
        this.controlEnabled = true;
        void setLocal(KEYS.control, true);
      } else if (msg.event === 'control.revoked') {
        this.controlEnabled = false;
        void setLocal(KEYS.control, false);
      }
      if (msg.event === 'control.enabled' || msg.event === 'control.revoked') this.emitStatus();
      try {
        this.onEvent(msg.event, msg.data ?? {});
      } catch (err) {
        console.warn('[dbb] event handler failed', err);
      }
    }
  }

  #startKeepalive() {
    this.#stopKeepalive();
    this.keepalive = setInterval(() => {
      this.notify('heartbeat', { at: Date.now() });
    }, HEARTBEAT_MS);
  }

  #stopKeepalive() {
    if (this.keepalive !== null) {
      clearInterval(this.keepalive);
      this.keepalive = null;
    }
  }

  #scheduleReconnect() {
    if (!this.shouldRun) return;
    if (this.reconnectTimer !== null) return;
    const delay = this.backoff;
    this.backoff = Math.min(RECONNECT_MAX, Math.round(this.backoff * 1.7));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldRun) void this.connect().catch(() => {});
    }, delay);
  }

  /** 发事件（无 id，不需要响应）。 */
  notify(event, data) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, event, data }));
      return true;
    } catch {
      return false;
    }
  }

  /** 桌面端请求的分发器（service worker 里注入 Executor）。 */
  attachRequestHandler(handler) {
    this.onRequest = handler;
  }

  async #handleHostRequest(msg) {
    const id = msg.id;
    const method = msg.method;
    const params = msg.params ?? {};
    if (typeof this.onRequest !== 'function') {
      this.#sendResponse(id, false, null, 'INTERNAL', '扩展还没准备好处理请求');
      return;
    }
    try {
      const result = await this.onRequest(method, params);
      this.#sendResponse(id, true, result ?? {});
    } catch (err) {
      this.#sendResponse(id, false, null, err?.code ?? 'INTERNAL', err?.message ?? String(err));
    }
  }

  #sendResponse(id, ok, result, code, message) {
    if (!this.ws || this.ws.readyState !== 1) return;
    const payload = ok
      ? { v: PROTOCOL_VERSION, id, ok: true, result }
      : { v: PROTOCOL_VERSION, id, ok: false, error: { code, message } };
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      /* socket 已断 */
    }
  }

  /** 发请求并等响应。 */
  request(method, params = {}, timeoutMs = 30000) {
    if (!this.ws || this.ws.readyState !== 1) {
      return Promise.reject(failure('NOT_PAIRED', '扩展还没有连上桌面端'));
    }
    const id = `x-${++this.seq}`;
    const payload = JSON.stringify({ v: PROTOCOL_VERSION, id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(failure('TIMEOUT', `${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(payload);
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(failure('FRAME_GONE', '发送失败'));
      }
    });
  }

  /** 用 6 位配对码换 token。 */
  async pairWithCode(code) {
    const clean = String(code ?? '').replace(/\D/g, '').slice(0, 6);
    if (clean.length !== 6) throw failure('BAD_TOKEN', '配对码应为 6 位数字');
    this.disconnect();
    this.token = null;
    await removeLocal(KEYS.token);
    await setLocal(KEYS.code, clean);
    this.lastError = '';
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pairWaiter = null;
        reject(failure('TIMEOUT', '配对超时：请确认 DSH 正在运行，且配对码在 5 分钟内'));
      }, 10000);
      this.pairWaiter = { resolve, reject, timer };
    });
    void this.connect({ code: clean }).catch(() => {});
    return promise;
  }

  disconnect() {
    this.shouldRun = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.#stopKeepalive();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close(1000, 'client stopping');
      } catch {
        /* ignore */
      }
    }
    this.connected = false;
    this.emitStatus();
  }

  resume() {
    this.shouldRun = true;
    void this.connect().catch(() => {});
  }

  async wait(ms) {
    await sleep(ms);
  }
}
