/**
 * dsh-browser-bridge — host half.
 *
 * 在 127.0.0.1 上开一条 WebSocket 桥，浏览器扩展连上来之后，`browser` 工具
 * 就能操作标签页。设置页（client.js）通过 DSH 自己的 webServer 读取状态。
 */
import { fileURLToPath } from 'node:url';
import { Bridge } from './lib/bridge.js';
import { registerRoutes } from './lib/routes.js';
import { createBrowserTool } from './lib/tools.js';

export const name = 'browser-bridge';

function makeLogger(ctx) {
  try {
    if (typeof ctx?.logger === 'function') {
      const logger = ctx.logger('browser-bridge');
      if (logger && typeof logger.info === 'function') return logger;
    }
  } catch {
    /* ignore */
  }
  const prefix = '[browser-bridge]';
  return {
    info: (...args) => console.log(prefix, ...args),
    warn: (...args) => console.warn(prefix, ...args),
    error: (...args) => console.error(prefix, ...args),
  };
}

export function apply(ctx, config = {}) {
  const logger = makeLogger(ctx);
  const extensionPath = fileURLToPath(new URL('./extension', import.meta.url));
  const version = '1.0.0';
  const bridge = new Bridge({ logger, version, extensionPath, config });

  // 生命周期：插件卸载时关闭端口、踢掉扩展。
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      void bridge.start();
      return () => {
        void bridge.stop();
      };
    }, 'browser-bridge.server');
  } else {
    void bridge.start();
  }

  // 设置页同源路由。
  ctx.inject?.(['webServer'], (scoped) => {
    const webServer = scoped?.webServer;
    if (!webServer || typeof webServer.register !== 'function') return undefined;
    return registerRoutes(webServer, bridge, logger);
  });

  // 工具注册。
  const registerTool = (tools) => {
    if (!tools || typeof tools.register !== 'function') return undefined;
    const dispose = tools.register(createBrowserTool({
      bridge,
      logger,
      config: { allowEvaluate: bridge.allowEvaluate },
    }));
    bridge.audit('tool.registered', { name: 'browser' });
    logger.info?.('browser-bridge: browser 工具已注册');
    return typeof dispose === 'function' ? dispose : undefined;
  };

  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], (scoped) => registerTool(scoped?.tools));
  } else {
    registerTool(ctx.get?.('tools'));
  }

  // 不往 ctx 上挂自定义属性（宿主 cordis 要求先 provide，禁止直接赋值）。
  return bridge;
}
