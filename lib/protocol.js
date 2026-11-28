/** 协议常量与错误码（宿主 / 扩展 / 设置页共用同一份语义）。 */

export const PROTOCOL_VERSION = 1;

/** 扩展连接的 WebSocket 路径（与本机 http 服务同端口） */
export const WS_PATH = '/ws';

/** 设置页面读取状态的同源 HTTP 路由前缀（注册在 DSH webServer 上） */
export const API_PREFIX = '/browser-bridge';
export const STATE_PATH = `${API_PREFIX}/state`;
export const CONFIG_PATH = `${API_PREFIX}/config`;
export const PAIR_PATH = `${API_PREFIX}/pair`;
export const REVOKE_PATH = `${API_PREFIX}/revoke`;
export const LOG_PATH = `${API_PREFIX}/log`;
export const FORGET_PATH = `${API_PREFIX}/forget`;

/** 配对码有效期 */
export const PAIR_CODE_TTL_MS = 5 * 60 * 1000;
/** 默认请求超时 */
export const DEFAULT_TIMEOUT_MS = 30 * 1000;
export const SCREENSHOT_TIMEOUT_MS = 60 * 1000;
/** 客户端心跳超时（扩展每 20s 发一次 ping） */
export const CLIENT_STALE_MS = 70 * 1000;

export const ERROR_CODES = Object.freeze({
  NOT_PAIRED: '没有已配对的浏览器扩展。先让用户在 DSH 设置 → 浏览器操控里取出配对码，装好扩展并连接。',
  BAD_TOKEN: '配对凭据无效。请刷新配对码后重新连接。',
  BRIDGE_DISABLED: '浏览器操控总开关已关闭。请在 DSH 设置 → 浏览器操控里打开。',
  CONTROL_DISABLED: '浏览器操控已暂停。请在设置页恢复，或让用户点扩展弹窗的「继续操控」。',
  TAB_NOT_FOUND: '找不到这个标签页，它可能已经被关闭。',
  TAB_NOT_ATTACHED: '这个标签页还没有被接管。先调用 attach。',
  TAB_NOT_VISIBLE: '截图只能抓取当前可见的标签页，请先 activate 该标签页。',
  REF_NOT_FOUND: '页面引用已失效（页面可能已刷新或结构变化）。重新 snapshot 获取新的 ref。',
  SELECTOR_TIMEOUT: '等待选择器超时。',
  NOT_HITTABLE: '目标元素被其他元素遮挡，点击无法落到它身上。',
  NOT_EDITABLE: '目标元素不可编辑。',
  FRAME_GONE: '页面帧已销毁（页面跳转或标签页关闭）。',
  BLOCKED_SITE: '该站点不允许自动化操作（浏览器内部页 / 支付 / 银行等敏感站点）。',
  TOO_LARGE: '内容超过 8MB 上限。',
  EVAL_BLOCKED: 'MV3 扩展 CSP 禁止 eval，page.evaluate 当前不可用。',
  INTERNAL: '浏览器扩展内部错误。',
  TIMEOUT: '浏览器扩展响应超时。',
});

export class BridgeError extends Error {
  constructor(code, message) {
    super(message ?? ERROR_CODES[code] ?? code);
    this.name = 'BridgeError';
    this.code = code;
  }
}

/** 站点黑名单：浏览器内部页 + 支付/银行 + 本机管理后台 */
const BLOCKED_SCHEMES = /^(chrome|edge|about|devtools|view-source|chrome-extension|extension|moz-extension|brave):/i;
const BLOCKED_HOSTS = /(^|\.)(bank|pay|alipay|tenpay|paypal|stripe)\./i;

export function isBlockedUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
  if (BLOCKED_SCHEMES.test(rawUrl)) return true;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
    if (BLOCKED_HOSTS.test(url.hostname)) return true;
    const host = url.hostname.toLowerCase();
    const localAdmin = (host === '127.0.0.1' || host === 'localhost') && /(admin|manage|console)/i.test(url.pathname);
    return localAdmin;
  } catch {
    return false;
  }
}

export function truncate(text, max) {
  if (typeof text !== 'string') return '';
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…（已截断，原长 ${text.length} 字符）`;
}
