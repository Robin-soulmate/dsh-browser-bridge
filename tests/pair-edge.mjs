/**
 * 把一台真的 Edge 接到「正在运行的 DSH 宿主的浏览器桥」上，用来验证
 * 宿主工具 → 桥 → 扩展 → 页面 这条完整链路。
 *
 * 与 e2e.edge.mjs 的区别：这里不自己起 Bridge，直接连宿主已经跑着的那个。
 *
 * 用法：
 *   node tests/pair-edge.mjs            # 配对成功后挂着，等 .tmp/e2e-done 出现
 *   node tests/pair-edge.mjs --keep     # 配对后一直挂着，直到被 kill
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PROFILE = 'E:/DSH-零碎任务/.tmp/edge-profile-host';
const EXT = 'E:/DSH-零碎任务/packages/dsh-browser-bridge/extension';
const ROOT = 'E:/DSH-零碎任务/.tmp';
const SENTINEL = join(ROOT, 'e2e-done');
const CDP_PORT = 9334;
const PAGE_PORT = 48701;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await wait(300);
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message}）` : ''}`);
}

function readBridgePort() {
  const file = join(process.env.LOCALAPPDATA ?? '', 'DSH', 'bridge.json');
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof raw.port !== 'number') throw new Error('bridge.json 里没有端口');
  return raw.port;
}

const portArg = process.argv.indexOf('--port');
const port = portArg > -1 ? Number(process.argv[portArg + 1]) : readBridgePort();
const base = `http://127.0.0.1:${port}`;
const getState = () => fetch(`${base}/state`, { cache: 'no-store' }).then((r) => r.json());

// 刷新一个配对码（5 分钟有效），避免用到早就过期的那个。
const fresh = await fetch(`${base}/pair`, { method: 'POST', headers: { 'x-dbb-control': '1' } }).then((r) => r.json());
const code = fresh.state?.pairing?.code;
if (!/^\d{6}$/.test(String(code))) throw new Error(`拿不到配对码：${JSON.stringify(fresh)}`);
console.log(`宿主桥 ${port} · 配对码 ${code}`);

const PAGE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>鲸鱼娘操控自测</title>
<style>body{font:16px/1.6 system-ui;padding:40px;background:#f6fbff;color:#17203c}
h1{color:#1b2a5e}button{padding:8px 16px;font-size:15px;background:#2f5bc4;color:#fff;border:0;border-radius:8px}</style>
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
edge.stdout.on('data', () => {});
edge.stderr.on('data', () => {});

let finished = false;
const shutdown = async (exitCode = 0) => {
  if (finished) return;
  finished = true;
  try {
    const list = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());
    const page = list.find((item) => item.type === 'page');
    if (page) {
      await fetch(`http://127.0.0.1:${CDP_PORT}/json/close/${page.id}`).catch(() => {});
    }
  } catch {
    /* ignore */
  }
  try {
    edge.kill();
  } catch {
    /* ignore */
  }
  pageServer.close();
  await wait(500);
  process.exit(exitCode);
};
process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

try {
  await waitFor(
    () => fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then((r) => (r.ok ? r.json() : null)),
    20000,
    'CDP 端口',
  );

  const target = await waitFor(async () => {
    const list = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());
    return list.find((item) => item.type === 'service_worker' && String(item.url).includes('service-worker.js'));
  }, 25000, '扩展 service worker');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let seq = 0;
  let contextId;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.method === 'Runtime.executionContextCreated') {
      contextId = msg.params.context.id;
      return;
    }
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(`${entry.method}: ${msg.error.message}`));
    else entry.resolve(msg.result);
  });
  const send = (method, params = {}) => {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, method });
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, 15000);
    });
  };
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      ...(contextId !== undefined ? { contextId } : {}),
    });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text ?? 'evaluate 失败');
    return res.result?.value;
  };

  await send('Runtime.enable');
  await wait(400);
  console.log('扩展已加载，写入端口与配对码…');
  await evaluate(
    `new Promise((resolve) => chrome.storage.local.set({ 'dbb.port': ${port}, 'dbb.code': '${code}' }, () => resolve('ok')))`,
  );
  await evaluate('chrome.runtime.reload(), 1').catch(() => {});
  try {
    ws.close();
  } catch {
    /* ignore */
  }

  const state = await waitFor(async () => {
    const st = await getState();
    return st.connected ? st : null;
  }, 30000, '扩展连上宿主桥');
  console.log(`已连接：${JSON.stringify(state.clients)}`);
  console.log(`测试页：http://127.0.0.1:${PAGE_PORT}/`);
  writeFileSync(join(ROOT, 'e2e-info.json'), JSON.stringify({ port, pageUrl: `http://127.0.0.1:${PAGE_PORT}/`, profile: PROFILE }));

  if (process.argv.includes('--keep')) {
    console.log('READY（挂着，等待 kill）');
    await new Promise(() => {});
  } else {
    console.log('READY（等 .tmp/e2e-done 出现后自动关闭）');
    while (!existsSync(SENTINEL)) await wait(500);
    console.log('收到结束信号，关闭 Edge');
    await shutdown(0);
  }
} catch (err) {
  console.error(`失败：${err.message}`);
  await shutdown(1);
}
