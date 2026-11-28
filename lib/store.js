/** 小工具：数据目录、原子写、随机 token。 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export function resolveDataDir() {
  // 测试可以指到临时目录，避免污染用户真实的 state.json / audit.log。
  const override = process.env.DSH_BROWSER_BRIDGE_DIR;
  if (override && override.trim()) {
    const dir = override.trim();
    mkdirSync(join(dir, 'screenshots'), { recursive: true });
    return dir;
  }
  const base = process.env.LOCALAPPDATA
    || (process.platform === 'win32' ? join(homedir(), 'AppData', 'Local') : join(homedir(), '.local', 'share'));
  const dir = join(base, 'DSH', 'browser-bridge');
  mkdirSync(join(dir, 'screenshots'), { recursive: true });
  return dir;
}

export function readJson(file, fallback) {
  try {
    if (!existsSync(file)) return fallback;
    const text = readFileSync(file, 'utf8');
    if (text.trim().length === 0) return fallback;
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
}

export function newToken() {
  return randomBytes(32).toString('hex');
}

export function newClientSecret() {
  return randomBytes(16).toString('hex');
}

export function nowIso() {
  return new Date().toISOString();
}
