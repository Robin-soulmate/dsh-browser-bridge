/* DSH 浏览器操控 - 扩展弹窗 */
const $ = (id) => document.getElementById(id);

const el = {
  pill: $('status-pill'),
  statusText: $('status-text'),
  viewConnect: $('view-connect'),
  viewConnected: $('view-connected'),
  pairCode: $('pair-code'),
  pairBtn: $('pair-btn'),
  pairError: $('pair-error'),
  rescanBtn: $('rescan-btn'),
  openSettings: $('open-settings'),
  currentTitle: $('current-title'),
  currentUrl: $('current-url'),
  attachBtn: $('attach-btn'),
  attachedList: $('attached-list'),
  attachedCount: $('attached-count'),
  emptyState: $('empty-state'),
  controlSwitch: $('control-switch'),
  serverInfo: $('server-info'),
  unpairBtn: $('unpair-btn'),
  errorBar: $('error-bar'),
  footer: $('footer-text'),
  stopBtn: $('stop-btn'),
};

let busy = false;

function t(key, fallback) {
  try {
    const value = chrome.i18n.getMessage(key);
    return value || fallback;
  } catch {
    return fallback;
  }
}

function send(type, extra = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ channel: 'dbb-popup', type, ...extra }, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response ?? { ok: false, error: '扩展后台没有响应' });
    });
  });
}

function setPill(kind, label) {
  el.pill.className = `pill ${kind}`;
  el.statusText.textContent = label;
}

function shortUrl(url) {
  if (!url) return '—';
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return url;
  }
}

function renderAttached(attached) {
  el.attachedList.replaceChildren();
  el.attachedCount.textContent = String(attached.length);
  el.emptyState.hidden = attached.length > 0;
  for (const tab of attached) {
    const li = document.createElement('li');
    li.className = 'tab-item';

    const text = document.createElement('div');
    text.className = 'tab-text';
    const strong = document.createElement('strong');
    strong.textContent = tab.title || t('labelUntitled', '未命名标签页');
    const span = document.createElement('span');
    span.textContent = shortUrl(tab.url);
    text.append(strong, span);

    const detach = document.createElement('button');
    detach.className = 'btn tiny';
    detach.textContent = t('labelDetach', '取消接管');
    detach.addEventListener('click', async () => {
      detach.disabled = true;
      await send('detach', { tabId: tab.id });
      await refresh();
    });

    li.append(text, detach);
    el.attachedList.append(li);
  }
}

function render(state) {
  const connected = state.connected === true;
  const controlEnabled = state.controlEnabled !== false;
  const paired = state.paired === true;

  if (connected) setPill(controlEnabled ? 'connected' : 'paused', controlEnabled
    ? t('statusConnected', '已连接')
    : t('statusPaused', '已暂停'));
  else if (state.connecting) setPill('connecting', t('statusConnecting', '连接中…'));
  else setPill('disconnected', paired ? t('statusDisconnected', '未连接') : t('statusUnpaired', '未配对'));

  el.viewConnect.hidden = paired;
  el.viewConnected.hidden = !paired;

  const active = state.activeTab;
  el.currentTitle.textContent = active?.title || t('labelNoTab', '没有可用的标签页');
  el.currentUrl.textContent = active ? shortUrl(active.url) : '—';

  const attachedIds = new Set((state.attached ?? []).map((tab) => tab.id));
  const isAttached = active ? attachedIds.has(active.id) : false;

  el.attachBtn.hidden = !active;
  el.attachBtn.disabled = busy || !active?.controllable;
  el.attachBtn.textContent = isAttached
    ? t('labelDetach', '取消接管')
    : t('labelAttach', '接管');
  el.attachBtn.title = active && !active.controllable
    ? t('labelPageProtected', '这个页面受保护（浏览器内部页 / 支付页 / 本地管理后台），不能接管')
    : '';

  el.controlSwitch.setAttribute('aria-checked', String(controlEnabled));
  el.controlSwitch.disabled = !connected;

  renderAttached(state.attached ?? []);

  const version = state.serverVersion ? `DSH ${state.serverVersion}` : 'DSH';
  el.serverInfo.textContent = `${version} · 127.0.0.1:${state.port ?? '—'}`;
  el.footer.textContent = `v${chrome.runtime.getManifest().version} · ${t('labelFooter', '仅本机通信')}`;

  const error = state.lastError || '';
  el.errorBar.hidden = error.length === 0;
  el.errorBar.textContent = error;
}

async function refresh() {
  const state = await send('state');
  if (!state.ok) {
    setPill('disconnected', t('statusUnpaired', '未配对'));
    el.errorBar.hidden = false;
    el.errorBar.textContent = state.error ?? '扩展后台没有响应';
    return;
  }
  render(state);
}

// ---------------------------------------------------------------- actions

el.pairBtn.addEventListener('click', async () => {
  const code = el.pairCode.value.replace(/\D/g, '').slice(0, 6);
  el.pairError.hidden = true;
  if (code.length !== 6) {
    el.pairError.textContent = '配对码是 6 位数字';
    el.pairError.hidden = false;
    return;
  }
  busy = true;
  el.pairBtn.disabled = true;
  el.pairBtn.textContent = '配对中…';
  const res = await send('pair', { code });
  busy = false;
  el.pairBtn.disabled = false;
  el.pairBtn.textContent = t('labelPairButton', '配对');
  if (!res.ok) {
    el.pairError.textContent = res.error ?? '配对失败';
    el.pairError.hidden = false;
    return;
  }
  el.pairCode.value = '';
  await refresh();
});

el.pairCode.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') el.pairBtn.click();
});

el.rescanBtn.addEventListener('click', async () => {
  el.rescanBtn.disabled = true;
  await send('rescan');
  await refresh();
  el.rescanBtn.disabled = false;
});

el.openSettings.addEventListener('click', () => {
  el.openSettings.textContent = '在 DSH 窗口：设置 → 浏览器操控';
});

el.attachBtn.addEventListener('click', async () => {
  const state = await send('state');
  if (!state.ok || !state.activeTab) return;
  const attachedIds = new Set((state.attached ?? []).map((tab) => tab.id));
  busy = true;
  el.attachBtn.disabled = true;
  if (attachedIds.has(state.activeTab.id)) await send('detach', { tabId: state.activeTab.id });
  else await send('attach', { tabId: state.activeTab.id });
  busy = false;
  el.attachBtn.disabled = false;
  await refresh();
});

el.controlSwitch.addEventListener('click', async () => {
  const next = el.controlSwitch.getAttribute('aria-checked') !== 'true';
  el.controlSwitch.setAttribute('aria-checked', String(next));
  await send('setControl', { value: next });
  await refresh();
});

el.unpairBtn.addEventListener('click', async () => {
  await send('unpair');
  await refresh();
});

el.stopBtn.addEventListener('click', async () => {
  await send('stop');
  await refresh();
});

// ------------------------------------------------------------------ boot

/** 静态文案统一走 _locales，避免中英混排时漏翻。 */
function applyLocale() {
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const text = t(node.dataset.i18n, '');
    if (text) node.textContent = text;
  }
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
    const text = t(node.dataset.i18nPlaceholder, '');
    if (text) node.setAttribute('placeholder', text);
  }
  const allowLabel = t('labelAllowControl', '允许操作页面');
  el.controlSwitch.setAttribute('aria-label', allowLabel);
}

applyLocale();
void refresh();
const timer = setInterval(() => {
  void refresh();
}, 1200);
window.addEventListener('unload', () => clearInterval(timer));
