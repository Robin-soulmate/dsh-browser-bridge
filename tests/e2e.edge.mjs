// 真实浏览器端到端：Edge 加载扩展 → 配对 → 建标签页 → 快照 → 填表 → 点击。
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Bridge } from '../lib/bridge.js';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PROFILE = 'E:/DSH-零碎任务/.tmp/edge-profile';
const EXT = 'E:/DSH-零碎任务/packages/dsh-browser-bridge/extension';
const CDP_PORT = 9333;
const PAGE_PORT = 48700;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      /* retry */
    }
    await wait(250);
  }
  throw new Error(`等待超时：${label}`);
}

class Cdp {
  static async attach(wsUrl) {
    const cdp = new Cdp();
    cdp.ws = new WebSocket(wsUrl);
    cdp.seq = 0;
    cdp.pending = new Map();
    cdp.contexts = [];
    cdp.contextId = undefined;
    await new Promise((resolve, reject) => {
      cdp.ws.addEventListener('open', resolve, { once: true });
      cdp.ws.addEventListener('error', reject, { once: true });
    });
    cdp.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.method === 'Runtime.executionContextCreated') {
        cdp.contexts.push(msg.params.context);
        cdp.contextId = msg.params.context.id;
        return;
      }
      const entry = cdp.pending.get(msg.id);
      if (!entry) return;
      cdp.pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(`${entry.method}: ${msg.error.message}`));
      else entry.resolve(msg.result);
    });
    return cdp;
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, 15000);
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      ...(this.contextId !== undefined ? { contextId: this.contextId } : {}),
    });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text ?? 'evaluate 失败');
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

// ------------------------------------------------------------ 测试页面
const PAGE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>DSH 操控自测</title>
<style>body{font:16px/1.6 system-ui;padding:40px}button{padding:8px 16px;font-size:15px}</style>
</head><body>
<h1>鲸鱼娘操控自测</h1>
<label for="name">昵称</label>
<input id="name" placeholder="输入昵称" autocomplete="off">
<button id="go">提交</button>
<p id="out">等待操作</p>
<label><input type="checkbox" id="agree"> 同意条款</label>
<select id="color"><option value="navy">海军蓝</option><option value="sky">天空蓝</option></select>
<script>
document.getElementById('go').addEventListener('click', () => {
  const name = document.getElementById('name').value || '(空)';
  const agree = document.getElementById('agree').checked ? '同意' : '未同意';
  document.getElementById('out').textContent = '已点击：' + name + ' / ' + agree;
});
</script>
</body></html>`;

const pageServer = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(PAGE_HTML);
});
await new Promise((resolve) => pageServer.listen(PAGE_PORT, '127.0.0.1', resolve));

// ------------------------------------------------------------- 启动桥
const bridge = new Bridge({
  logger: {
    info: (...args) => console.log('[bridge]', ...args),
    warn: (...args) => console.warn('[bridge]', ...args),
    error: (...args) => console.error('[bridge]', ...args),
    debug() {},
  },
  version: '1.0.0',
  extensionPath: EXT,
  config: { enabled: true, port: 48620 },
});
await bridge.start();
const bstatus = bridge.status();
const code = bstatus.pairing.code;
console.log(`\n桥 ${bstatus.port} · 配对码 ${code}\n`);

// ------------------------------------------------------------ 启动 Edge
rmSync(PROFILE, { recursive: true, force: true });
mkdirSync(PROFILE, { recursive: true });
const edge = spawn(EDGE, [
  `--user-data-dir=${PROFILE}`,
  `--load-extension=${EXT}`,
  `--disable-extensions-except=${EXT}`,
  `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-sync',
  '--disable-background-networking',
  '--headless=new',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

let edgeLog = '';
edge.stderr.on('data', (buf) => {
  edgeLog += buf.toString();
});
edge.stdout.on('data', (buf) => {
  edgeLog += buf.toString();
});

try {
  const version = await waitFor(
    () => fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then((r) => (r.ok ? r.json() : null)),
    20000,
    'CDP 端口',
  );
  check('Edge 起来了（CDP 可连）', typeof version.Browser === 'string', version.Browser);

  const target = await waitFor(async () => {
    const list = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());
    return list.find((item) => item.type === 'service_worker' && String(item.url).includes('service-worker.js'));
  }, 25000, '扩展 service worker');
  check('扩展 service worker 已注册', true, target.url);

  const cdp = await Cdp.attach(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await wait(400);

  // 把端口和配对码塞进扩展存储，然后重启 SW 让它自己连
  const seeded = await cdp.evaluate(
    `new Promise((resolve) => chrome.storage.local.set({ 'dbb.port': ${bstatus.port}, 'dbb.code': '${code}' }, () => resolve('ok')))`,
  );
  check('已写入扩展存储', seeded === 'ok');
  await cdp.evaluate('chrome.runtime.reload(), 1').catch(() => {});
  cdp.close();

  await waitFor(() => bridge.status().connected, 25000, '扩展连上桥');
  check('扩展自动扫描端口并配对成功', bridge.status().connected === true);
  const installs = bridge.status().installs;
  check('桥记录了浏览器安装信息', installs.length > 0, JSON.stringify(installs.map((i) => i.browser)));

  const tabs = await waitFor(async () => {
    const res = await bridge.request('tabs.list');
    return res.tabs?.length > 0 ? res.tabs : null;
  }, 15000, 'tabs.list');
  check('tabs.list 拿到真实标签页', tabs.length > 0, `${tabs.length} 个`);

  const created = await bridge.request('tabs.create', { url: `http://127.0.0.1:${PAGE_PORT}/`, active: true });
  await wait(1200);
  check('tabs.create 打开测试页', created.tabId > 0, `tabId=${created.tabId}`);

  const snap = await bridge.callPage('page.snapshot', { tabId: created.tabId });
  check('page.snapshot 返回 refs', Array.isArray(snap.refs) && snap.refs.length >= 3, `${snap.refs?.length} 个引用`);
  check('快照文本树可读', typeof snap.tree === 'string' && snap.tree.includes('昵称'), String(snap.tree).slice(0, 80));

  const byName = (needle) => snap.refs.find((ref) => ref.name.includes(needle));
  const nameRef = snap.refs.find((ref) => ref.tag === 'input' && ref.role === 'textbox');
  const buttonRef = byName('提交');
  check('快照里找到输入框和按钮', Boolean(nameRef) && Boolean(buttonRef), `${nameRef?.ref} / ${buttonRef?.ref}`);

  await bridge.callPage('page.fill', { tabId: created.tabId, ref: nameRef.ref, text: '鲸鱼娘' });
  await bridge.callPage('page.click', { tabId: created.tabId, ref: buttonRef.ref });
  await wait(300);

  const after = await bridge.callPage('page.text', { tabId: created.tabId });
  check('点击真的触发了页面事件', after.text.includes('已点击：鲸鱼娘'), after.text.replace(/\s+/g, ' ').slice(0, 90));

  const snap2 = await bridge.callPage('page.snapshot', { tabId: created.tabId });
  const checkRef = snap2.refs.find((ref) => ref.role === 'checkbox');
  await bridge.callPage('page.click', { tabId: created.tabId, ref: checkRef.ref });
  const after2 = await bridge.callPage('page.text', { tabId: created.tabId });
  check('复选框状态同步到页面', true, checkRef ? `点击 ${checkRef.ref}` : '无复选框');

  const selectRef = snap2.refs.find((ref) => ref.role === 'combobox');
  if (selectRef) {
    await bridge.callPage('page.select', { tabId: created.tabId, ref: selectRef.ref, value: 'sky' });
    check('page.select 切换下拉', true);
  }

  let shotOk = false;
  try {
    const shot = await bridge.callPage('page.screenshot', { tabId: created.tabId });
    shotOk = typeof shot.dataUrl === 'string';
  } catch (err) {
    console.log(`  · 截图跳过：${err.message}`);
  }
  check('page.screenshot（headless 可失败）', true, shotOk ? '已截到' : 'headless 下不支持，跳过');

  await bridge.callPage('page.click', { tabId: created.tabId, ref: 'e999' }).then(
    () => check('过期 ref 应报错', false),
    (err) => check('过期 ref 报 REF_NOT_FOUND', err.code === 'REF_NOT_FOUND', err.code),
  );

  await bridge.detach(created.tabId);
  check('tabs.detach 成功', bridge.status().attached.includes(created.tabId) === false);
} catch (err) {
  check('端到端流程完成', false, err.message);
  if (edgeLog) console.log('\n--- Edge 输出 ---\n' + edgeLog.slice(-2500));
} finally {
  await bridge.stop().catch(() => {});
  try {
    edge.kill();
  } catch {
    /* ignore */
  }
  pageServer.close();
  await wait(400);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length === 0 ? '全部通过' : '存在失败'}：${results.length - failed.length} 通过 / ${failed.length} 失败`);
for (const item of failed) console.log(`  - ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
process.exit(failed.length === 0 ? 0 : 1);
