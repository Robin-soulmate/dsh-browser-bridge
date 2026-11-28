// 协议端到端测试：用 Node 内置 WebSocket 假扮浏览器扩展，验证宿主桥。
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bridge } from '../lib/bridge.js';
import { PROTOCOL_VERSION, isBlockedUrl } from '../lib/protocol.js';

// 测试绝不能落到用户真实数据目录（否则 state.json / audit.log 会被假记录污染）
process.env.DSH_BROWSER_BRIDGE_DIR = mkdtempSync(join(tmpdir(), 'dbb-protocol-'));

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class FakeExtension {
  constructor(port) {
    this.port = port;
    this.ws = null;
    this.welcome = null;
    this.events = [];
    this.tabs = [
      { id: 1, title: '示例页面', url: 'https://example.com/', active: true, attached: false, controllable: true },
    ];
  }

  static async open(port, hello) {
    const fake = new FakeExtension(port);
    fake.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise((resolve, reject) => {
      fake.ws.addEventListener('open', resolve, { once: true });
      fake.ws.addEventListener('error', reject, { once: true });
    });
    fake.ws.addEventListener('message', (event) => fake.#onMessage(JSON.parse(event.data)));
    fake.ws.send(JSON.stringify({ type: 'hello', ...hello }));
    for (let i = 0; i < 100 && fake.welcome === null; i += 1) await wait(50);
    return fake;
  }

  #onMessage(msg) {
    if (msg.type === 'welcome') {
      this.welcome = msg;
      return;
    }
    if (msg.type === 'error') {
      this.lastError = msg.error;
      return;
    }
    if (typeof msg.event === 'string') {
      this.events.push(msg);
      return;
    }
    if (msg.id !== undefined && typeof msg.method === 'string') {
      this.#respond(msg);
    }
  }

  #respond(msg) {
    let result = {};
    switch (msg.method) {
      case 'ping':
        result = { pong: true };
        break;
      case 'tabs.list':
        result = { tabs: this.tabs };
        break;
      case 'tabs.attach':
        this.tabs = this.tabs.map((tab) => (tab.id === msg.params.tabId ? { ...tab, attached: true } : tab));
        result = { tabId: msg.params.tabId, title: '示例页面', url: 'https://example.com/' };
        break;
      case 'tabs.detach':
        result = { tabId: msg.params.tabId, released: true };
        break;
      case 'page.snapshot':
        result = {
          url: 'https://example.com/',
          title: '示例页面',
          refs: [{ ref: 'e1', role: 'button', name: '登录', tag: 'button', value: '', rect: { x: 10, y: 20, w: 80, h: 30 } }],
          tree: 'button\n  [e1] button "登录"',
          truncated: false,
          viewport: { w: 1280, h: 800, scrollY: 0 },
        };
        break;
      case 'page.click':
        result = { clicked: true, url: 'https://example.com/home' };
        break;
      default:
        this.ws.send(JSON.stringify({
          v: PROTOCOL_VERSION,
          id: msg.id,
          ok: false,
          error: { code: 'INTERNAL', message: `fake 不实现 ${msg.method}` },
        }));
        return;
    }
    this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, id: msg.id, ok: true, result }));
  }

  sendEvent(event, data) {
    this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, event, data }));
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

const bridge = new Bridge({
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  version: '1.0.0',
  extensionPath: 'E:/DSH-零碎任务/packages/dsh-browser-bridge/extension',
  config: { enabled: true, port: 48620 },
});

await bridge.start();
const status = bridge.status();
console.log(`\n桥已启动 · 端口 ${status.port} · 配对码 ${status.pairing.code}\n`);

const health = await fetch(`http://127.0.0.1:${status.port}/health`).then((r) => r.json());
check('HTTP /health 可用', health.ok === true && typeof health.pid === 'number');
check('端口落在允许范围', status.port >= 48620 && status.port <= 48630, String(status.port));

// ---------------------------------------------------------------- 配对
const bad = await FakeExtension.open(status.port, { token: 'deadbeef', clientId: 'wrong' });
check('错误 token 被拒绝', bad.welcome === null && bad.lastError?.code === 'BAD_TOKEN', JSON.stringify(bad.lastError));
bad.close();

const ext = await FakeExtension.open(status.port, {
  code: status.pairing.code,
  clientId: 'test-client',
  browser: 'Edge',
  version: '1.0.0',
});
check('配对码换到 welcome', ext.welcome?.type === 'welcome' && typeof ext.welcome.token === 'string');
check('welcome 带服务端信息', ext.welcome?.server?.port === status.port);
check('桥记录为已连接', bridge.status().connected === true);
check('桥记录了安装信息', bridge.status().installs.length === 1, JSON.stringify(bridge.status().installs));

// 扩展上报标签页
ext.sendEvent('tabs.updated', { tabs: ext.tabs });
await wait(120);
check('tabs.updated 被接收', bridge.status().tabs.length === 1 && bridge.status().tabs[0].title === '示例页面');

// ---------------------------------------------------------------- 只读调用
const tabsResult = await bridge.request('tabs.list');
check('tabs.list 往返成功', Array.isArray(tabsResult.tabs) && tabsResult.tabs.length === 1);

const snap = await bridge.callPage('page.snapshot');
check('page.snapshot 自动接管成功', snap.refs?.[0]?.ref === 'e1', JSON.stringify(snap).slice(0, 120));
check('接管后 attached 含该 tab', bridge.status().attached.includes(1));
check('会话已开始', bridge.status().session.active === true);

// ---------------------------------------------------------- 控制开关
bridge.setControl(false);
await wait(60);
check('暂停后扩展收到 control.revoked', ext.events.some((e) => e.event === 'control.revoked'));
let blockedWrite = '';
try {
  await bridge.request('page.click', { tabId: 1, ref: 'e1' });
} catch (err) {
  blockedWrite = err.code;
}
check('暂停时写操作被拒 CONTROL_DISABLED', blockedWrite === 'CONTROL_DISABLED', blockedWrite);

const readOnly = await bridge.request('page.snapshot', { tabId: 1 });
check('暂停时只读操作仍可用', readOnly.refs?.[0]?.ref === 'e1');

bridge.setControl(true);
const clicked = await bridge.callPage('page.click', { tabId: 1, ref: 'e1' });
check('恢复后可以点击', clicked.clicked === true);

// 扩展侧关闭控制
ext.sendEvent('control.revoked', { reason: 'popup' });
await wait(80);
check('扩展侧 control.revoked 同步到宿主', bridge.status().controlEnabled === false);
bridge.setControl(true);

// ------------------------------------------------------------ 黑名单
check('拦 chrome://', isBlockedUrl('chrome://settings') === true);
check('拦支付域名', isBlockedUrl('https://pay.example.com/checkout') === true);
check('放行普通站点', isBlockedUrl('https://example.com/') === false);

// ------------------------------------------------------- 审计与状态
const audit = bridge.status().audit;
check('审计记录有内容', audit.length > 0 && audit.some((item) => item.action === 'page.snapshot'));

const shot = bridge.status();
check('status 形状完整', ['enabled', 'running', 'port', 'pairing', 'installs', 'audit', 'extensionPath'].every((key) => key in shot));

// ------------------------------------------------------ 已安装记录可移除
const keepId = 'test-client';
bridge.installs.push({ clientId: 'stale-install', browser: 'Edge', version: '0.9.0', pairedAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() });
check('已安装列表里能看到两条', bridge.status().installs.length === 2);
const afterForget = bridge.forgetInstall('stale-install');
check('移除后只剩自己的记录', afterForget.installs.length === 1 && afterForget.installs[0].clientId === keepId);
check('移除未知记录不报错也不改动', bridge.forgetInstall('nope').installs.length === 1);
let forgetRejected = false;
try { bridge.forgetInstall(''); } catch (err) { forgetRejected = err.code === 'INTERNAL'; }
check('空 clientId 被拒绝', forgetRejected);
check('移除会写审计', bridge.status().audit.some((item) => item.action === 'install.forget'));

// ------------------------------------------------------------ 撤销配对
await bridge.revoke();
const afterRevoke = bridge.status();
check('撤销后没有客户端', afterRevoke.clients.length === 0);
check('撤销后换了 token 与配对码', afterRevoke.pairing.code !== status.pairing.code);

ext.close();
await bridge.stop();
check('stop 后 running=false', bridge.status().running === false);

console.log(`\n${failures.length === 0 ? '全部通过' : '存在失败'}：${passed} 通过 / ${failures.length} 失败`);
for (const item of failures) console.log(`  - ${item}`);
process.exit(failures.length === 0 ? 0 : 1);
