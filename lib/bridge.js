/**
 * 本机浏览器桥：WebSocket 服务端 + 配对 + 请求转发 + 状态聚合。
 *
 * 设计原则（与实现规格一致）：
 * - 桌面端（这里）是唯一真相源：token、总开关、控制开关、会话都存这里；
 * - 扩展不做长连接之外的判断，断线即重连，状态落 chrome.storage.session；
 * - 只在 127.0.0.1 监听，token 32 字节随机，配对码一次性、5 分钟过期。
 */
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { timingSafeEqual, randomInt } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import {
  CLIENT_STALE_MS,
  DEFAULT_TIMEOUT_MS,
  PAIR_CODE_TTL_MS,
  PROTOCOL_VERSION,
  SCREENSHOT_TIMEOUT_MS,
  WS_PATH,
  BridgeError,
  ERROR_CODES,
  isBlockedUrl,
} from './protocol.js';
import { attachWebSocketServer } from './ws-server.js';
import { newToken, nowIso, readJson, resolveDataDir, writeJsonAtomic } from './store.js';

const MAX_CLIENTS = 12;
const PAIR_FAIL_WINDOW_MS = 60 * 1000;
const PAIR_FAIL_LIMIT = 6;

/** 控制暂停时仍可执行的只读动作。 */
const READ_ONLY_METHODS = new Set([
  'ping',
  'tabs.list',
  'tabs.attach',
  'tabs.detach',
  'page.snapshot',
  'page.text',
  'page.html',
  'page.screenshot',
  'page.waitFor',
]);

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length || ba.length === 0) return false;
  return timingSafeEqual(ba, bb);
}

export class Bridge extends EventEmitter {
  constructor({ logger, version = '1.0.0', extensionPath = '', config = {} } = {}) {
    super();
    this.logger = logger ?? console;
    this.version = version;
    this.extensionPath = extensionPath;
    this.dataDir = resolveDataDir();
    this.stateFile = join(this.dataDir, 'state.json');
    this.auditFile = join(this.dataDir, 'audit.log');
    this.screenshotsDir = join(this.dataDir, 'screenshots');
    this.portRangeStart = Number.isInteger(config.port) ? config.port : 48620;
    this.maxSnapshotChars = Number.isInteger(config.maxSnapshotChars) ? config.maxSnapshotChars : 120000;
    this.allowEvaluate = config.allowEvaluate === true;

    const saved = readJson(this.stateFile, {});
    this.token = typeof saved.token === 'string' && saved.token.length >= 32 ? saved.token : newToken();
    this.enabled = config.enabled === false ? false : (saved.enabled ?? true);
    this.controlEnabled = saved.controlEnabled !== false;
    this.installs = Array.isArray(saved.installs) ? saved.installs.slice(-20) : [];
    this.savedPort = Number.isInteger(saved.port) ? saved.port : null;

    this.server = null;
    this.detachWs = null;
    this.port = null;
    this.clients = new Map();
    this.tabs = new Map();
    this.attached = new Set();
    this.session = { active: false, tabId: null, title: '', url: '', startedAt: null, actions: 0 };
    this.pairing = { code: null, expiresAt: 0 };
    this.seq = 0;
    this.lastError = null;
    this.auditRing = [];
    this.failures = [];
    this.heartbeat = null;
    this.startedAt = null;
  }

  // ---------------------------------------------------------------- lifecycle

  async start() {
    if (!this.enabled) return { running: false, reason: 'disabled' };
    if (this.server !== null) return { running: true, port: this.port };
    this.ensurePairing();
    const candidates = [];
    if (this.savedPort) candidates.push(this.savedPort);
    for (let i = 0; i <= 10; i += 1) candidates.push(this.portRangeStart + i);
    const ports = [...new Set(candidates)];
    let lastErr = null;
    for (const port of ports) {
      try {
        await this.#listen(port);
        this.port = port;
        this.startedAt = Date.now();
        this.#writePortFile();
        this.#persist();
        this.logger.info?.(`browser-bridge: listening on ws://127.0.0.1:${port}${WS_PATH}`);
        this.emit('change');
        return { running: true, port };
      } catch (err) {
        lastErr = err;
        if (err?.code !== 'EADDRINUSE') {
          this.lastError = err instanceof Error ? err.message : String(err);
          break;
        }
      }
    }
    this.lastError = lastErr instanceof Error ? lastErr.message : String(lastErr ?? 'unknown');
    this.logger.warn?.(`browser-bridge: 启动失败 ${this.lastError}`);
    this.emit('change');
    return { running: false, reason: this.lastError };
  }

  async #listen(port) {
    const server = createServer((req, res) => this.#handleHttp(req, res));
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        server.close();
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
    server.on('error', (err) => {
      this.logger.warn?.(`browser-bridge: server error ${err?.message ?? err}`);
    });
    this.server = server;
    this.detachWs = attachWebSocketServer(server, {
      path: WS_PATH,
      onConnection: (conn, req) => this.#onConnection(conn, req),
    });
    if (this.heartbeat === null) {
      this.heartbeat = setInterval(() => this.#checkHeartbeat(), 20 * 1000);
      this.heartbeat.unref?.();
    }
  }

  async stop() {
    for (const client of this.clients.values()) {
      try {
        client.ws.close(1001, 'bridge stopping');
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    this.attached.clear();
    this.endSession();
    if (this.heartbeat !== null) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    this.detachWs?.();
    this.detachWs = null;
    if (this.server !== null) {
      const server = this.server;
      this.server = null;
      this.port = null;
      await new Promise((resolve) => server.close(() => resolve()));
    }
    this.#writePortFile();
    this.emit('change');
  }

  async setEnabled(enabled) {
    const next = enabled === true;
    if (next === this.enabled) return this.status();
    this.enabled = next;
    this.#persist();
    this.audit(next ? 'bridge.enabled' : 'bridge.disabled');
    if (next) await this.start();
    else await this.stop();
    this.emit('change');
    return this.status();
  }

  // ------------------------------------------------------------------ pairing

  ensurePairing(force = false) {
    const now = Date.now();
    if (!force && this.pairing.code !== null && this.pairing.expiresAt > now) return this.pairing;
    const code = String(randomInt(0, 1000000)).padStart(6, '0');
    this.pairing = { code, expiresAt: now + PAIR_CODE_TTL_MS };
    this.audit('pair.code', { expiresAt: this.pairing.expiresAt });
    this.emit('change');
    return this.pairing;
  }

  setControl(enabled) {
    this.controlEnabled = enabled === true;
    this.#persist();
    this.broadcast(enabled ? 'control.enabled' : 'control.revoked', { at: Date.now() });
    if (!this.controlEnabled) this.endSession();
    this.audit(enabled ? 'control.enabled' : 'control.disabled');
    this.emit('change');
    return this.status();
  }

  /** 结束配对：踢掉所有扩展、换 token、刷新配对码。 */
  async revoke() {
    for (const client of this.clients.values()) {
      try {
        client.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, event: 'control.revoked', data: { reason: 'revoked' } }));
        client.ws.close(1000, 'revoked');
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    this.attached.clear();
    this.endSession();
    this.token = newToken();
    this.#persist();
    this.ensurePairing(true);
    this.audit('pair.revoked');
    this.emit('change');
    return this.status();
  }

  // --------------------------------------------------------------- connection

  #onConnection(conn, req) {
    if (this.clients.size >= MAX_CLIENTS) {
      conn.close(1013, 'too many clients');
      return;
    }
    const client = {
      clientId: null,
      ws: conn,
      browser: 'unknown',
      version: '',
      pairedAt: null,
      connectedAt: Date.now(),
      lastSeenAt: Date.now(),
      pending: new Map(),
      authed: false,
      helloTimer: setTimeout(() => {
        if (!client.authed) conn.close(1008, 'hello timeout');
      }, 10 * 1000),
    };
    client.helloTimer.unref?.();

    conn.on('message', (text) => this.#onMessage(client, text));
    conn.on('pong', () => {
      client.lastSeenAt = Date.now();
    });
    conn.on('close', () => {
      clearTimeout(client.helloTimer);
      for (const entry of client.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new BridgeError('FRAME_GONE', '浏览器扩展断开连接'));
      }
      client.pending.clear();
      if (client.clientId !== null) {
        this.clients.delete(client.clientId);
        this.attached.clear();
        this.emit('change');
      }
    });
    this.audit('ws.connected', { remote: req?.socket?.remoteAddress ?? '' });
  }

  #onMessage(client, text) {
    client.lastSeenAt = Date.now();
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg === null || typeof msg !== 'object') return;

    if (msg.type === 'hello' && !client.authed) {
      this.#handleHello(client, msg);
      return;
    }
    if (msg.id !== undefined && (msg.ok === true || msg.ok === false)) {
      const entry = client.pending.get(String(msg.id));
      if (entry === undefined) return;
      client.pending.delete(String(msg.id));
      clearTimeout(entry.timer);
      if (msg.ok === true) entry.resolve(msg.result ?? {});
      else entry.reject(new BridgeError(msg.error?.code ?? 'INTERNAL', msg.error?.message));
      return;
    }
    if (typeof msg.event === 'string') {
      this.#handleEvent(client, msg.event, msg.data ?? {});
    }
  }

  #handleHello(client, msg) {
    const tokenOk = safeEqual(String(msg.token ?? ''), this.token);
    let codeOk = false;
    if (!tokenOk) {
      const code = String(msg.code ?? '');
      const unexpired = this.pairing.code !== null && this.pairing.expiresAt > Date.now();
      codeOk = unexpired && safeEqual(code, this.pairing.code);
      if (!codeOk) this.#registerFailure(client);
    }
    if (!tokenOk && !codeOk) {
      client.ws.send(JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'error',
        error: { code: 'BAD_TOKEN', message: '配对码或凭据无效' },
      }));
      client.ws.close(1008, 'bad token');
      return;
    }
    clearTimeout(client.helloTimer);
    client.authed = true;
    client.clientId = typeof msg.clientId === 'string' && msg.clientId.length > 0 ? msg.clientId.slice(0, 64) : `c-${Date.now()}`;
    client.browser = typeof msg.browser === 'string' ? msg.browser.slice(0, 32) : 'chromium';
    client.version = typeof msg.version === 'string' ? msg.version.slice(0, 32) : '';
    client.pairedAt = client.pairedAt ?? Date.now();

    this.clients.set(client.clientId, client);
    this.#recordInstall(client);
    // 一次性配对码：配对成功后立刻作废并换新码
    if (codeOk) this.ensurePairing(true);
    this.audit('ws.paired', { browser: client.browser, version: client.version });
    client.ws.send(JSON.stringify({
      v: PROTOCOL_VERSION,
      type: 'welcome',
      token: this.token,
      server: { port: this.port, version: this.version },
      control: { enabled: this.controlEnabled },
    }));
    this.emit('change');
  }

  #registerFailure(client) {
    const now = Date.now();
    this.failures = this.failures.filter((t) => now - t < PAIR_FAIL_WINDOW_MS);
    this.failures.push(now);
    if (this.failures.length >= PAIR_FAIL_LIMIT) {
      this.pairing = { code: null, expiresAt: 0 };
      this.ensurePairing(true);
      this.audit('pair.rate-limited', { failures: this.failures.length });
      try {
        client.ws.close(1008, 'too many attempts');
      } catch {
        /* ignore */
      }
    }
  }

  #handleEvent(client, event, data) {
    switch (event) {
      case 'tabs.updated': {
        const tabs = Array.isArray(data.tabs) ? data.tabs : [];
        this.tabs.clear();
        this.attached.clear();
        for (const tab of tabs) {
          if (!Number.isInteger(tab?.id)) continue;
          this.tabs.set(tab.id, {
            id: tab.id,
            title: typeof tab.title === 'string' ? tab.title : '',
            url: typeof tab.url === 'string' ? tab.url : '',
            active: tab.active === true,
            attached: tab.attached === true,
            controllable: tab.controllable !== false,
          });
          if (tab.attached === true) this.attached.add(tab.id);
        }
        this.emit('change');
        break;
      }
      case 'tab.navigated': {
        const tab = this.tabs.get(data.tabId);
        if (tab !== undefined) {
          tab.url = typeof data.url === 'string' ? data.url : tab.url;
          tab.title = typeof data.title === 'string' ? data.title : tab.title;
        }
        if (this.session.active && this.session.tabId === data.tabId) {
          this.session.url = typeof data.url === 'string' ? data.url : this.session.url;
          this.session.title = typeof data.title === 'string' ? data.title : this.session.title;
        }
        this.emit('change');
        break;
      }
      case 'session.state': {
        if (data.active === false) this.endSession();
        else if (Number.isInteger(data.tabId)) this.beginSession(data.tabId, data);
        this.emit('change');
        break;
      }
      case 'pong':
      case 'heartbeat': {
        client.lastSeenAt = Date.now();
        break;
      }
      case 'control.revoked': {
        this.controlEnabled = false;
        this.#persist();
        this.endSession();
        this.audit('control.revoked-from-extension');
        this.emit('change');
        break;
      }
      case 'control.enabled': {
        this.controlEnabled = true;
        this.#persist();
        this.audit('control.enabled-from-extension');
        this.emit('change');
        break;
      }
      case 'log': {
        this.audit('ext.log', data);
        break;
      }
      default:
        break;
    }
  }

  #checkHeartbeat() {
    const now = Date.now();
    for (const client of this.clients.values()) {
      if (now - client.lastSeenAt > CLIENT_STALE_MS) {
        try {
          client.ws.close(1001, 'stale');
        } catch {
          /* ignore */
        }
        this.clients.delete(client.clientId);
        this.audit('ws.stale', { clientId: client.clientId });
        this.emit('change');
      } else {
        client.ws.ping();
      }
    }
  }

  #recordInstall(client) {
    const now = nowIso();
    const existing = this.installs.find((i) => i.clientId === client.clientId);
    if (existing === undefined) {
      this.installs.push({ clientId: client.clientId, browser: client.browser, version: client.version, pairedAt: now, lastSeenAt: now });
    } else {
      existing.browser = client.browser;
      existing.version = client.version;
      existing.lastSeenAt = now;
    }
    this.installs = this.installs.slice(-20);
    this.#persist();
  }

  // ------------------------------------------------------------------ request

  /** 忘掉一台曾经安装过的浏览器（清掉设置页里那条“已安装”记录）。 */
  forgetInstall(clientId) {
    if (typeof clientId !== 'string' || clientId.length === 0) {
      throw new BridgeError('INTERNAL', '需要 clientId');
    }
    const before = this.installs.length;
    this.installs = this.installs.filter((item) => item.clientId !== clientId);
    if (this.installs.length === before) return this.status();
    this.#persist();
    this.audit('install.forget', { clientId });
    this.emit('change');
    return this.status();
  }

  get primary() {
    for (const client of this.clients.values()) {
      if (client.authed) return client;
    }
    return null;
  }

  async request(method, params = {}, opts = {}) {
    if (!this.enabled) throw new BridgeError('BRIDGE_DISABLED');
    // 控制关闭时仍允许只读动作（快照/截图/接管本身不改页面），写动作一律拒绝。
    if (!this.controlEnabled && !READ_ONLY_METHODS.has(method)) {
      throw new BridgeError('CONTROL_DISABLED');
    }
    const client = opts.clientId ? this.clients.get(opts.clientId) : this.primary;
    if (!client) throw new BridgeError('NOT_PAIRED');
    const timeoutMs = opts.timeoutMs
      ?? (method === 'page.screenshot' ? SCREENSHOT_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
    const id = `r-${++this.seq}`;
    const payload = JSON.stringify({ v: PROTOCOL_VERSION, id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        client.pending.delete(id);
        reject(new BridgeError('TIMEOUT', `浏览器扩展在 ${Math.round(timeoutMs / 1000)}s 内没有响应（${method}）`));
      }, timeoutMs);
      timer.unref?.();
      client.pending.set(id, { resolve, reject, timer, method });
      try {
        if (!client.ws.send(payload)) throw new Error('socket closed');
      } catch {
        clearTimeout(timer);
        client.pending.delete(id);
        reject(new BridgeError('FRAME_GONE'));
      }
    });
  }

  async ensureAttached(tabId) {
    if (!Number.isInteger(tabId)) throw new BridgeError('TAB_NOT_FOUND', '需要 tabId');
    if (this.attached.has(tabId)) return;
    await this.request('tabs.attach', { tabId });
    this.attached.add(tabId);
    if (!this.session.active) this.beginSession(tabId, this.tabs.get(tabId));
  }

  async detach(tabId) {
    if (!Number.isInteger(tabId)) throw new BridgeError('TAB_NOT_FOUND', '需要 tabId');
    const result = await this.request('tabs.detach', { tabId });
    this.attached.delete(tabId);
    if (this.session.active && this.session.tabId === tabId) this.endSession();
    this.audit('tabs.detach', { tabId });
    this.emit('change');
    return result;
  }

  /** 页面级调用：自动补 tabId + 自动接管。 */  async callPage(method, params = {}, opts = {}) {
    let tabId = Number.isInteger(params.tabId) ? params.tabId : this.session.tabId;
    if (!Number.isInteger(tabId)) {
      const active = [...this.tabs.values()].find((t) => t.active);
      tabId = active?.id;
    }
    if (!Number.isInteger(tabId)) throw new BridgeError('TAB_NOT_FOUND', '没有可用标签页，先用 open 打开一个页面');
    const tab = this.tabs.get(tabId);
    // 以当前 URL 为准重新判断（标签页缓存可能还停在 about:blank）。
    const blocked = tab ? isBlockedUrl(tab.url) : false;
    if (blocked) throw new BridgeError('BLOCKED_SITE', `站点受保护：${tab?.url}`);
    await this.ensureAttached(tabId);
    const result = await this.request(method, { ...params, tabId }, opts);
    this.session.actions += 1;
    this.audit(method, { tabId, ref: params.ref, selector: params.selector });
    return result;
  }

  beginSession(tabId, meta = {}) {
    this.session = {
      active: true,
      tabId,
      title: typeof meta.title === 'string' ? meta.title : (this.tabs.get(tabId)?.title ?? ''),
      url: typeof meta.url === 'string' ? meta.url : (this.tabs.get(tabId)?.url ?? ''),
      startedAt: this.session.active ? this.session.startedAt ?? Date.now() : Date.now(),
      actions: this.session.tabId === tabId ? this.session.actions : 0,
    };
    this.broadcast('session.begin', { tabId, title: this.session.title, url: this.session.url });
  }

  endSession() {
    if (!this.session.active) return;
    this.session = { active: false, tabId: null, title: '', url: '', startedAt: null, actions: 0 };
    this.broadcast('session.end', {});
    this.emit('change');
  }

  broadcast(event, data) {
    const text = JSON.stringify({ v: PROTOCOL_VERSION, event, data });
    for (const client of this.clients.values()) {
      try {
        client.ws.send(text);
      } catch {
        /* ignore */
      }
    }
  }

  async detachAll() {
    const ids = [...this.attached];
    for (const tabId of ids) {
      try {
        await this.request('tabs.detach', { tabId }, { timeoutMs: 5000 });
      } catch {
        /* 尽力而为 */
      }
    }
    this.attached.clear();
    this.endSession();
    return ids;
  }

  // -------------------------------------------------------------------- state

  status() {
    this.ensurePairing();
    const clients = [...this.clients.values()].map((c) => ({
      clientId: c.clientId,
      browser: c.browser,
      version: c.version,
      connectedAt: c.connectedAt,
      lastSeenAt: c.lastSeenAt,
    }));
    const online = clients.length > 0;
    for (const install of this.installs) {
      install.online = clients.some((c) => c.clientId === install.clientId);
    }
    return {
      enabled: this.enabled,
      running: this.server !== null,
      port: this.port,
      version: this.version,
      controlEnabled: this.controlEnabled,
      connected: online,
      clients,
      installs: this.installs,
      pairing: { code: this.pairing.code, expiresAt: this.pairing.expiresAt, ttlMs: PAIR_CODE_TTL_MS },
      session: { ...this.session },
      tabs: [...this.tabs.values()].slice(0, 60),
      attached: [...this.attached],
      extensionPath: this.extensionPath,
      screenshotDir: this.screenshotsDir,
      dataDir: this.dataDir,
      lastError: this.lastError,
      audit: this.auditRing.slice(-30),
      startedAt: this.startedAt,
    };
  }

  // ------------------------------------------------------------------- audit

  audit(action, detail) {
    const entry = { at: nowIso(), action, detail };
    this.auditRing.push(entry);
    if (this.auditRing.length > 200) this.auditRing.shift();
    try {
      appendFileSync(this.auditFile, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch {
      /* 日志失败不影响主流程 */
    }
  }

  // ------------------------------------------------------------------ persist

  #persist() {
    try {
      writeJsonAtomic(this.stateFile, {
        token: this.token,
        enabled: this.enabled,
        controlEnabled: this.controlEnabled,
        installs: this.installs,
        port: this.port ?? this.savedPort,
      });
    } catch {
      /* ignore */
    }
  }

  #writePortFile() {
    const file = join(dirname(this.dataDir), 'bridge.json');
    try {
      writeFileSync(file, `${JSON.stringify({
        port: this.port,
        pid: process.pid,
        startedAt: this.startedAt,
        version: this.version,
        running: this.server !== null,
        updatedAt: nowIso(),
      }, null, 2)}\n`, 'utf8');
    } catch {
      /* ignore */
    }
  }

  // --------------------------------------------------------------------- http

  #handleHttp(req, res) {
    if (req.method === 'GET' && (req.url === '/health' || req.url === '/')) {
      const body = JSON.stringify({
        ok: true,
        pid: process.pid,
        port: this.port,
        version: this.version,
        startedAt: this.startedAt,
        tokenFingerprint: this.token ? this.token.slice(0, 8) : '',
      });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(body);
      return;
    }

    // 调试 / 脚本用的控制面。只绑 127.0.0.1，写操作还要求自定义头
    // （网页无法在不触发预检的情况下带自定义头，挡掉跨站伪造）。
    if (req.url === '/state' && req.method === 'GET') {
      this.#sendJson(res, 200, this.status());
      return;
    }
    if (req.method === 'POST' && ['/pair', '/config', '/revoke', '/forget'].includes(req.url)) {
      if (req.headers['x-dbb-control'] !== '1') {
        this.#sendJson(res, 403, { error: 'forbidden' });
        return;
      }
      void this.#handleControlPost(req, res).catch((err) => {
        this.#sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      });
      return;
    }

    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }

  #sendJson(res, status, body) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(payload),
    });
    res.end(payload);
  }

  async #handleControlPost(req, res) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8 * 1024) throw new Error('body too large');
      chunks.push(chunk);
    }
    let body = {};
    if (chunks.length > 0) {
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = {};
      }
    }
    if (req.url === '/pair') {
      this.ensurePairing(true);
      this.#sendJson(res, 200, { ok: true, state: this.status() });
      return;
    }
    if (req.url === '/config') {
      if (typeof body.enabled === 'boolean') await this.setEnabled(body.enabled);
      if (typeof body.controlEnabled === 'boolean') this.setControl(body.controlEnabled);
      if (body.refreshPair === true) this.ensurePairing(true);
      this.#sendJson(res, 200, { ok: true, state: this.status() });
      return;
    }
    if (req.url === '/forget') {
      this.#sendJson(res, 200, { ok: true, state: this.forgetInstall(body.clientId) });
      return;
    }
    const state = await this.revoke();
    this.#sendJson(res, 200, { ok: true, state });
  }
}

export const ERROR_MESSAGES = ERROR_CODES;
