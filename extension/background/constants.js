/** 常量：协议号、端口扫描范围、存储键。 */
export const PROTOCOL_VERSION = 1;
export const WS_PATH = '/ws';
export const PORT_START = 48620;
export const PORT_END = 48630;

export const KEYS = {
  token: 'dbb.token',
  port: 'dbb.port',
  code: 'dbb.code',
  control: 'dbb.control',
  attached: 'dbb.attached',
  clientId: 'dbb.clientId',
};

/** 不能接管的协议前缀。 */
export const BLOCKED_PROTOCOLS = [
  'chrome:', 'edge:', 'about:', 'devtools:', 'view-source:',
  'chrome-extension:', 'edge-extension:', 'moz-extension:', 'file:',
];

export function isBlockedUrl(url) {
  // 空 URL / about:blank 是全新标签页，不是敏感站点——放行，
  // 否则「先开标签页再导航」的流程会被自己的空页面挡住。
  if (typeof url !== 'string' || url.length === 0) return false;
  const lower = url.toLowerCase();
  if (lower === 'about:blank' || lower.startsWith('about:blank#')) return false;
  if (BLOCKED_PROTOCOLS.some((p) => lower.startsWith(p))) return true;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (/bank|pay|alipay|tenpay|paypal|stripe/.test(host)) return true;
    if ((host === 'localhost' || host === '127.0.0.1') && /admin|manage|console/.test(parsed.pathname)) return true;
  } catch {
    /* 解析失败时按可操作处理，交给运行时再判断 */
  }
  return false;
}
