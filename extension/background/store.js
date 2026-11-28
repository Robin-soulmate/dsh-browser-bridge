/** chrome.storage 的小封装：local 存长期凭据，session 存本次会话的运行时状态。 */
export async function getLocal(key) {
  const result = await chrome.storage.local.get(key);
  return result[key];
}

export async function setLocal(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

export async function removeLocal(key) {
  await chrome.storage.local.remove(key);
}

export async function getSession(key, fallback) {
  try {
    const result = await chrome.storage.session.get(key);
    return result[key] ?? fallback;
  } catch {
    return fallback;
  }
}

export async function setSession(key, value) {
  try {
    await chrome.storage.session.set({ [key]: value });
  } catch {
    /* session 存储不可用时忽略，重启后从标签页重建 */
  }
}
