/** 设置页同源 HTTP 路由（注册在 DSH webServer 上，不额外开端口）。 */
import { API_PREFIX, CONFIG_PATH, FORGET_PATH, LOG_PATH, PAIR_PATH, REVOKE_PATH, STATE_PATH } from './protocol.js';

const MAX_BODY = 8 * 1024;

function trusted(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

export function registerRoutes(webServer, bridge, logger) {
  const disposers = [];

  disposers.push(webServer.register({
    kind: 'exact',
    path: STATE_PATH,
    handler: (req, res) => {
      if (!trusted(req)) return sendJson(res, 403, { error: 'forbidden' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
      sendJson(res, 200, bridge.status());
    },
  }));

  disposers.push(webServer.register({
    kind: 'exact',
    path: CONFIG_PATH,
    handler: (req, res) => {
      if (!trusted(req)) return sendJson(res, 403, { error: 'forbidden' });
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
      void readJsonBody(req).then(async (body) => {
        try {
          if (typeof body.enabled === 'boolean') await bridge.setEnabled(body.enabled);
          if (typeof body.controlEnabled === 'boolean') bridge.setControl(body.controlEnabled);
          if (body.refreshPair === true) bridge.ensurePairing(true);
          sendJson(res, 200, { ok: true, state: bridge.status() });
        } catch (err) {
          logger?.warn?.(`browser-bridge: config failed ${err?.message ?? err}`);
          sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }).catch((err) => {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'bad request' });
      });
    },
  }));

  disposers.push(webServer.register({
    kind: 'exact',
    path: PAIR_PATH,
    handler: (req, res) => {
      if (!trusted(req)) return sendJson(res, 403, { error: 'forbidden' });
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
      req.resume();
      bridge.ensurePairing(true);
      sendJson(res, 200, { ok: true, state: bridge.status() });
    },
  }));

  disposers.push(webServer.register({
    kind: 'exact',
    path: REVOKE_PATH,
    handler: (req, res) => {
      if (!trusted(req)) return sendJson(res, 403, { error: 'forbidden' });
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
      req.resume();
      void bridge.revoke().then((state) => sendJson(res, 200, { ok: true, state }))
        .catch((err) => sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) }));
    },
  }));

  disposers.push(webServer.register({
    kind: 'exact',
    path: FORGET_PATH,
    handler: (req, res) => {
      if (!trusted(req)) return sendJson(res, 403, { error: 'forbidden' });
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
      void readJsonBody(req).then((body) => {
        try {
          sendJson(res, 200, { ok: true, state: bridge.forgetInstall(body.clientId) });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }).catch((err) => {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'bad request' });
      });
    },
  }));

  disposers.push(webServer.register({
    kind: 'exact',
    path: LOG_PATH,
    handler: (req, res) => {
      if (!trusted(req)) return sendJson(res, 403, { error: 'forbidden' });
      sendJson(res, 200, { ok: true, entries: bridge.auditRing.slice(-100) });
    },
  }));

  logger?.info?.(`browser-bridge: 设置页路由已就绪 ${API_PREFIX}`);
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
