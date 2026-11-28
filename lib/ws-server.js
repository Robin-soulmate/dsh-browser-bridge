/**
 * 极简 RFC 6455 WebSocket 服务端。
 *
 * 只依赖 node 内置模块：DSH 插件不想为了一个 loopback 桥引入 `ws` 依赖，
 * 也不希望在离线机器上装包失败。实现范围刚好够浏览器扩展使用：
 * - 握手（Sec-WebSocket-Key / Accept）
 * - 文本 / 二进制帧、掩码解码、分片重组
 * - ping / pong / close
 * - 单条消息上限 8MB
 */
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 8 * 1024 * 1024;

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, payload]);
}

export class WsConnection extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.closeEmitted = false;
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentSize = 0;
    this.remoteAddress = req?.socket?.remoteAddress ?? '';
    socket.setNoDelay(true);
    socket.on('data', (chunk) => this.#onData(chunk));
    socket.on('close', () => this.#emitClose());
    socket.on('end', () => this.#emitClose());
    socket.on('error', () => this.#emitClose());
  }

  #onData(chunk) {
    if (this.closed) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > MAX_PAYLOAD + 64) {
      this.close(1009, 'message too large');
      return;
    }
    this.#parse();
  }

  #parse() {
    for (;;) {
      const b = this.buffer;
      if (b.length < 2) return;
      const b0 = b[0];
      const b1 = b[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (!masked) {
        // 客户端必须掩码（RFC 6455 §5.3）
        this.close(1002, 'unmasked frame');
        return;
      }
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(MAX_PAYLOAD)) {
          this.close(1009, 'message too large');
          return;
        }
        len = Number(big);
        off = 10;
      }
      if (len > MAX_PAYLOAD) {
        this.close(1009, 'message too large');
        return;
      }
      if (b.length < off + 4 + len) return;
      const mask = b.subarray(off, off + 4);
      off += 4;
      const payload = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i += 1) payload[i] = b[off + i] ^ mask[i & 3];
      this.buffer = b.subarray(off + len);
      this.#handleFrame(fin, opcode, payload);
      if (this.closed) return;
    }
  }

  #handleFrame(fin, opcode, payload) {
    if (opcode === 0x9) {
      this.#sendFrame(0xa, payload);
      return;
    }
    if (opcode === 0xa) {
      this.emit('pong');
      return;
    }
    if (opcode === 0x8) {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
      this.close(code);
      return;
    }
    if (opcode === 0x0) {
      if (this.fragmentOpcode === 0) {
        this.close(1002, 'unexpected continuation');
        return;
      }
      this.fragments.push(payload);
      this.fragmentSize += payload.length;
      if (this.fragmentSize > MAX_PAYLOAD) {
        this.close(1009, 'message too large');
        return;
      }
      if (fin) {
        const data = Buffer.concat(this.fragments);
        const op = this.fragmentOpcode;
        this.fragments = [];
        this.fragmentSize = 0;
        this.fragmentOpcode = 0;
        this.#message(op, data);
      }
      return;
    }
    if (opcode === 0x1 || opcode === 0x2) {
      if (!fin) {
        this.fragmentOpcode = opcode;
        this.fragments = [payload];
        this.fragmentSize = payload.length;
        return;
      }
      this.#message(opcode, payload);
    }
  }

  #message(opcode, payload) {
    if (opcode === 0x1) this.emit('message', payload.toString('utf8'));
    else this.emit('binary', payload);
  }

  #sendFrame(opcode, payload) {
    try {
      this.socket.write(encodeFrame(opcode, payload));
      return true;
    } catch {
      return false;
    }
  }

  send(text) {
    if (this.closed) return false;
    return this.#sendFrame(0x1, Buffer.from(String(text), 'utf8'));
  }

  sendBinary(buf) {
    if (this.closed) return false;
    return this.#sendFrame(0x2, buf);
  }

  ping() {
    if (this.closed) return false;
    return this.#sendFrame(0x9, Buffer.alloc(0));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    if (code !== 1005) {
      const body = Buffer.alloc(2 + Buffer.byteLength(reason));
      body.writeUInt16BE(code, 0);
      body.write(reason, 2);
      this.#sendFrame(0x8, body);
    }
    try {
      this.socket.end();
    } catch {
      /* ignore */
    }
    this.#emitClose();
  }

  #emitClose() {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.closed = true;
    this.emit('close');
  }
}

/**
 * 把 WebSocket 升级处理挂到已有的 http.Server 上。
 * @returns {() => void} 卸载函数（移除 upgrade 监听）
 */
export function attachWebSocketServer(server, { path = '/ws', onConnection } = {}) {
  const handler = (req, socket) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    } catch {
      /* ignore */
    }
    if (pathname !== path) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string' || req.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const accept = createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const conn = new WsConnection(socket, req);
    try {
      onConnection?.(conn, req);
    } catch {
      conn.close(1011, 'handler failed');
    }
  };
  server.on('upgrade', handler);
  return () => server.off('upgrade', handler);
}
