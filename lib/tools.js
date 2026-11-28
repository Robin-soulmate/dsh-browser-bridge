/**
 * 暴露给智能体的 `browser` 工具。
 *
 * 一个工具 + 一个 action 枚举，而不是二十个独立工具：DSH 的工具清单会进
 * 系统提示，单独拆开会把上下文撑得很贵，而 action 枚举同样能表达清楚。
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BridgeError, truncate } from './protocol.js';

const ACTIONS = [
  'status', 'pair', 'tabs', 'open', 'attach', 'detach', 'close', 'activate',
  'snapshot', 'click', 'fill', 'type', 'press', 'scroll', 'wait',
  'screenshot', 'navigate', 'back', 'forward', 'reload', 'evaluate', 'stop',
];

const PARAMS = {
  action: { type: 'string', enum: ACTIONS, description: '要执行的动作。' },
  tabId: { type: 'integer', description: '目标标签页 id；省略时用活跃会话的标签页，再退回当前激活标签页。' },
  url: { type: 'string', description: 'open / navigate 的目标地址（可省略协议，自动补 https://）。' },
  newTab: { type: 'boolean', description: 'open 时强制新开标签页（默认 true）。' },
  ref: { type: 'string', description: 'snapshot 返回的元素引用，形如 e12。优先于 selector。' },
  selector: { type: 'string', description: 'CSS 选择器，ref 不可用时的备用定位。' },
  text: { type: 'string', description: 'fill / type 要输入的文本；wait 时表示等待出现的页面文本。' },
  key: { type: 'string', description: 'press 的按键，如 Enter / Escape / Tab / ArrowDown / a。' },
  dy: { type: 'number', description: 'scroll 的纵向像素，正数向下。' },
  to: { type: 'string', enum: ['top', 'bottom'], description: 'scroll 到页面顶部或底部。' },
  timeoutMs: { type: 'integer', description: 'wait / 单次调用的超时毫秒数（默认 30s，wait 默认 10s）。' },
  expr: { type: 'string', description: 'evaluate 的表达式（受 MV3 CSP 限制，默认不可用）。' },
};

const DESCRIPTION = [
  'Drive the user\'s own Chromium browser (Chrome / Edge / QQ) through the DSH browser bridge extension.',
  'The user must pair the extension once: call action "pair" (or "status") to get the 6-digit code and the extension folder, then tell the user to load that folder in chrome://extensions (开发人员模式 → 加载已解压的扩展程序) and enter the code in the extension popup.',
  'Typical loop: tabs → open → snapshot → click/fill by ref → snapshot again. Refs (e12) are only valid until the next snapshot or page navigation.',
  'Never invent refs. If an action fails with REF_NOT_FOUND, take a fresh snapshot. Use "stop" to release control and pause automation.',
].join(' ');

function normalizeUrl(raw) {
  const value = String(raw ?? '').trim();
  if (value.length === 0) return '';
  if (/^https?:\/\//i.test(value)) return value;
  if (/^(chrome|edge|about|file):/i.test(value)) return value;
  return `https://${value}`;
}

function formatStatus(s) {
  const lines = [];
  const mode = s.connected ? '已连接' : (s.running ? '等待扩展连接' : '服务未启动');
  lines.push(`浏览器操控：${mode}｜总开关 ${s.enabled ? '开' : '关'}｜控制 ${s.controlEnabled ? '开启' : '已暂停'}｜端口 ${s.port ?? '—'}`);
  if (!s.connected) {
    const left = Math.max(0, Math.round((s.pairing.expiresAt - Date.now()) / 1000));
    lines.push(`配对码：${s.pairing.code ?? '—'}（剩余 ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}）`);
    lines.push(`扩展目录：${s.extensionPath}`);
    lines.push('安装：打开 chrome://extensions → 开发人员模式 → 加载已解压的扩展程序 → 选择上面的目录 → 点扩展图标输入配对码。');
  } else {
    const who = s.clients.map((c) => `${c.browser}${c.version ? ` v${c.version}` : ''}`).join('、');
    lines.push(`已配对：${who}`);
  }
  if (s.session.active) {
    lines.push(`活跃会话：[${s.session.tabId}] ${s.session.title || '(无标题)'} — ${s.session.url}（已执行 ${s.session.actions} 步）`);
  }
  if (s.tabs.length > 0) {
    lines.push(`标签页（${s.tabs.length}）：`);
    for (const tab of s.tabs.slice(0, 20)) {
      const mark = tab.active ? '●' : '○';
      const lock = tab.attached ? '［已接管］' : '';
      lines.push(`  ${mark} [${tab.id}] ${truncate(tab.title || '(无标题)', 40)} — ${truncate(tab.url, 90)}${lock}`);
    }
  }
  if (s.lastError) lines.push(`最近错误：${s.lastError}`);
  return lines.join('\n');
}

function describeTab(tab) {
  if (tab === undefined || tab === null) return '';
  return `[${tab.tabId ?? tab.id}] ${tab.title || '(无标题)'} — ${tab.url || ''}`;
}

export function createBrowserTool({ bridge, logger, config = {} }) {
  return {
    name: 'browser',
    description: DESCRIPTION,
    parameters: {
      type: 'object',
      properties: PARAMS,
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const action = String(args?.action ?? '');
      if (!ACTIONS.includes(action)) throw new Error(`browser: 未知 action "${action}"`);
      const signal = exec?.signal;
      const tabId = Number.isInteger(args?.tabId) ? args.tabId : undefined;
      try {
        switch (action) {
          case 'status':
            return { text: formatStatus(bridge.status()) };

          case 'pair': {
            const s = bridge.status();
            const left = Math.max(0, Math.round((s.pairing.expiresAt - Date.now()) / 1000));
            return {
              text: [
                `配对码：${s.pairing.code}（${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 后过期）`,
                `扩展目录：${s.extensionPath}`,
                '把这句话转告用户：打开浏览器扩展管理页（chrome://extensions 或 edge://extensions），开启「开发人员模式」，点「加载已解压的扩展程序」选择上面的目录，然后点工具栏的鲸鱼图标，输入配对码。',
              ].join('\n'),
            };
          }

          case 'tabs': {
            const result = await bridge.request('tabs.list', {}, { signal });
            const tabs = Array.isArray(result?.tabs) ? result.tabs : [];
            if (tabs.length === 0) return { text: '浏览器里没有可操控的标签页。' };
            const lines = tabs.map((tab) => {
              const mark = tab.active ? '●' : '○';
              const lock = bridge.attached.has(tab.id) ? '［已接管］' : '';
              const blocked = tab.controllable === false ? '［受保护站点］' : '';
              return `${mark} [${tab.id}] ${truncate(tab.title || '(无标题)', 50)} — ${truncate(tab.url, 100)}${lock}${blocked}`;
            });
            return { text: `标签页（${tabs.length}）：\n${lines.join('\n')}` };
          }

          case 'open': {
            const url = normalizeUrl(args?.url);
            if (args?.newTab === false && Number.isInteger(tabId)) {
              await bridge.ensureAttached(tabId);
              const result = await bridge.callPage('page.navigate', { url, tabId }, { signal });
              return { text: `已打开：${describeTab(result)}` };
            }
            const result = await bridge.request('tabs.create', { url, active: true }, { signal });
            if (Number.isInteger(result?.tabId)) {
              bridge.beginSession(result.tabId, result);
              await bridge.ensureAttached(result.tabId);
            }
            return { text: `已新开标签页：${describeTab(result)}${url ? `\n地址：${url}` : ''}` };
          }

          case 'attach': {
            if (!Number.isInteger(tabId)) throw new Error('browser: attach 需要 tabId');
            await bridge.ensureAttached(tabId);
            return { text: `已接管标签页 [${tabId}]，现在可以 snapshot。` };
          }

          case 'detach': {
            if (!Number.isInteger(tabId)) throw new Error('browser: detach 需要 tabId');
            await bridge.detach(tabId);
            return { text: `已释放标签页 [${tabId}]。` };
          }

          case 'close': {
            if (!Number.isInteger(tabId)) throw new Error('browser: close 需要 tabId');
            await bridge.request('tabs.close', { tabId }, { signal });
            bridge.attached.delete(tabId);
            if (bridge.session.tabId === tabId) bridge.endSession();
            return { text: `已关闭标签页 [${tabId}]。` };
          }

          case 'activate': {
            if (!Number.isInteger(tabId)) throw new Error('browser: activate 需要 tabId');
            await bridge.request('tabs.activate', { tabId }, { signal });
            return { text: `已切换到标签页 [${tabId}]。` };
          }

          case 'snapshot': {
            const result = await bridge.callPage('page.snapshot', { maxChars: bridge.maxSnapshotChars }, { signal });
            const header = `页面：${result.title || '(无标题)'}\n地址：${result.url}\n元素：${result.refs?.length ?? 0} 个${result.truncated ? '（树已截断）' : ''}`;
            return { text: `${header}\n---\n${result.tree ?? ''}` };
          }

          case 'click':
          case 'fill':
          case 'type':
          case 'press':
          case 'scroll': {
            const params = { tabId };
            if (typeof args?.ref === 'string') params.ref = args.ref;
            if (typeof args?.selector === 'string') params.selector = args.selector;
            if (typeof args?.text === 'string') params.text = args.text;
            if (typeof args?.key === 'string') params.key = args.key;
            if (typeof args?.dy === 'number') params.dy = args.dy;
            if (typeof args?.to === 'string') params.to = args.to;
            const method = action === 'type' ? 'page.type' : `page.${action}`;
            const result = await bridge.callPage(method, params, { signal, timeoutMs: args?.timeoutMs });
            return { text: `${action} 完成：${JSON.stringify(result).slice(0, 800)}` };
          }

          case 'wait': {
            const result = await bridge.callPage('page.waitFor', {
              tabId,
              selector: args?.selector,
              text: args?.text,
              timeoutMs: Number.isInteger(args?.timeoutMs) ? args.timeoutMs : 10000,
            }, { signal, timeoutMs: (Number.isInteger(args?.timeoutMs) ? args.timeoutMs : 10000) + 5000 });
            return { text: `等待完成：${JSON.stringify(result).slice(0, 500)}` };
          }

          case 'screenshot': {
            const result = await bridge.callPage('page.screenshot', { tabId }, { signal });
            if (typeof result?.dataUrl !== 'string') throw new Error('browser: 扩展没有返回截图数据');
            const base64 = result.dataUrl.replace(/^data:image\/\w+;base64,/, '');
            const bytes = Buffer.from(base64, 'base64');
            const name = `shot-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
            const file = join(bridge.screenshotsDir, name);
            writeFileSync(file, bytes);
            bridge.audit('page.screenshot', { file, bytes: bytes.length });
            return {
              text: `截图已保存（${Math.round(bytes.length / 1024)} KB）：${file}\n![screenshot](${file})\n需要看图时用 read_image 打开上面的路径。`,
            };
          }

          case 'navigate': {
            const url = normalizeUrl(args?.url);
            if (url.length === 0) throw new Error('browser: navigate 需要 url');
            const result = await bridge.callPage('page.navigate', { url, tabId }, { signal });
            return { text: `已导航：${JSON.stringify(result).slice(0, 400)}` };
          }

          case 'back':
          case 'forward':
          case 'reload': {
            const result = await bridge.callPage(`page.${action}`, { tabId }, { signal });
            return { text: `${action} 完成：${JSON.stringify(result).slice(0, 400)}` };
          }

          case 'evaluate': {
            if (!config.allowEvaluate) throw new Error('browser: page.evaluate 默认关闭（MV3 CSP 也通常禁止 eval），需要时在插件配置里打开 allowEvaluate。');
            const result = await bridge.callPage('page.evaluate', { tabId, expr: args?.expr }, { signal });
            return { text: `evaluate 结果：${JSON.stringify(result).slice(0, 4000)}` };
          }

          case 'stop': {
            bridge.setControl(false);
            const released = await bridge.detachAll();
            return { text: `已暂停浏览器操控并释放 ${released.length} 个标签页。恢复：在 DSH 设置 → 浏览器操控里打开控制，或点扩展弹窗的「继续操控」。` };
          }

          default:
            throw new Error(`browser: 未实现的 action "${action}"`);
        }
      } catch (err) {
        if (err instanceof BridgeError) {
          throw new Error(`browser.${action} 失败 [${err.code}]：${err.message}`);
        }
        logger?.warn?.(`browser-bridge: action ${action} failed: ${err?.message ?? err}`);
        throw err;
      }
    },
  };
}
