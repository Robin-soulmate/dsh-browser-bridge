/**
 * 设置页「浏览器操控」面板。
 *
 * 鲸鱼娘配色（取自用户提供的角色图）：深海军蓝 + 皇蓝 + 天蓝 + 霜白。
 * 样式全部走类名，不写 inline style，方便宿主主题覆盖。
 */
(function () {
  const PACKAGE_ID = 'dsh-browser-bridge';
  const STATE_URL = '/browser-bridge/state';
  const CONFIG_URL = '/browser-bridge/config';
  const PAIR_URL = '/browser-bridge/pair';
  const REVOKE_URL = '/browser-bridge/revoke';
  const LOG_URL = '/browser-bridge/log';
  const FORGET_URL = '/browser-bridge/forget';

  const CSS = `
.dbb-root {
  --dbb-navy: #1b2a5e;
  --dbb-navy-deep: #131f47;
  --dbb-royal: #2f5bc4;
  --dbb-blue: #4f8ee0;
  --dbb-sky: #8ecbf2;
  --dbb-mist: #d8ecfb;
  --dbb-snow: #f4faff;
  --dbb-white: #ffffff;
  --dbb-ink: #17203c;
  --dbb-ink-soft: #5c6b90;
  --dbb-line: #d9e6f5;
  --dbb-red: #e2544b;
  color: var(--dbb-ink);
  font-size: 14px;
  line-height: 1.6;
}
.dbb-root *, .dbb-root *::before, .dbb-root *::after { box-sizing: border-box; }
.dbb-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 22px;
  border: 1px solid var(--dbb-line);
  border-radius: 20px;
  background:
    radial-gradient(120% 90% at 100% 0%, #e8f3fe 0%, rgba(232, 243, 254, 0) 58%),
    radial-gradient(90% 70% at 0% 100%, #eef6ff 0%, rgba(238, 246, 255, 0) 60%),
    var(--dbb-white);
  overflow: hidden;
}
.dbb-panel::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image: radial-gradient(rgba(47, 91, 196, 0.10) 1px, transparent 1px);
  background-size: 22px 22px;
  opacity: 0.5;
  mask-image: linear-gradient(150deg, rgba(0,0,0,0.9), transparent 55%);
  -webkit-mask-image: linear-gradient(150deg, rgba(0,0,0,0.9), transparent 55%);
}
.dbb-head { display: flex; align-items: flex-start; gap: 14px; position: relative; z-index: 1; }
.dbb-mascot {
  flex: 0 0 auto;
  width: 64px; height: 64px;
  border-radius: 18px;
  background: linear-gradient(160deg, #eaf5ff, #cfe7fb);
  border: 1px solid #c6dff5;
  display: grid; place-items: center;
  box-shadow: 0 6px 16px rgba(31, 61, 128, 0.12);
}
.dbb-mascot svg { width: 46px; height: 46px; display: block; }
.dbb-head-text { flex: 1 1 auto; min-width: 0; }
.dbb-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dbb-title { margin: 0; font-size: 17px; font-weight: 700; letter-spacing: 0.2px; color: var(--dbb-navy); }
.dbb-beta {
  font-size: 11px; font-weight: 700; letter-spacing: 0.6px; text-transform: uppercase;
  color: var(--dbb-royal); background: var(--dbb-mist);
  border-radius: 999px; padding: 1px 9px;
}
.dbb-sub { margin: 4px 0 0; font-size: 12.5px; color: var(--dbb-ink-soft); }
.dbb-tagline { margin: 2px 0 0; color: #8ea6cf; font-size: 11.5px; letter-spacing: 0.3px; }

.dbb-pill {
  display: inline-flex; align-items: center; gap: 6px;
  flex: 0 0 auto;
  padding: 5px 11px; border-radius: 999px;
  font-size: 12px; font-weight: 600;
  border: 1px solid var(--dbb-line); background: var(--dbb-snow); color: var(--dbb-ink-soft);
}
.dbb-pill[data-tone='ok'] { border-color: #b8e6d6; background: #e9f8f1; color: #0f7d56; }
.dbb-pill[data-tone='warn'] { border-color: #f2ddb6; background: #fdf6e7; color: #96650f; }
.dbb-pill[data-tone='off'] { border-color: #d8dfee; background: #f2f5fb; color: #6b7a9c; }
.dbb-pill .dbb-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }

.dbb-card {
  position: relative; z-index: 1;
  border: 1px solid var(--dbb-line);
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.88);
  padding: 15px 16px;
}
.dbb-card-title {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  font-size: 13px; font-weight: 700; color: var(--dbb-navy);
  margin: 0 0 6px;
}
.dbb-row { display: flex; align-items: center; gap: 12px; }
.dbb-row + .dbb-row { margin-top: 10px; }
.dbb-row-grow { flex: 1 1 auto; min-width: 0; }
.dbb-label { font-size: 13.5px; font-weight: 600; color: var(--dbb-ink); }
.dbb-hint { font-size: 12px; color: var(--dbb-ink-soft); margin-top: 2px; }
.dbb-row .dbb-hint code { margin-left: 2px; }
.dbb-hint code, .dbb-mono {
  font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
  font-size: 11.5px;
  background: #eef5fd; border: 1px solid #dbe9f8; border-radius: 6px;
  padding: 1px 6px; color: #2b4a86; word-break: break-all;
}

.dbb-switch {
  position: relative; flex: 0 0 auto;
  width: 46px; height: 26px; border-radius: 999px;
  border: 1px solid #cfdcee; background: #e6edf7;
  cursor: pointer; transition: background 160ms ease, border-color 160ms ease;
  padding: 0;
}
.dbb-switch::after {
  content: ''; position: absolute; top: 2px; left: 2px;
  width: 20px; height: 20px; border-radius: 50%;
  background: #fff; box-shadow: 0 1px 3px rgba(20, 40, 90, 0.28);
  transition: transform 160ms cubic-bezier(0.2, 0.8, 0.3, 1.1);
}
.dbb-switch[aria-checked='true'] {
  background: linear-gradient(120deg, var(--dbb-royal), var(--dbb-blue));
  border-color: #2a54bb;
}
.dbb-switch[aria-checked='true']::after { transform: translateX(20px); }
.dbb-switch:disabled { opacity: 0.55; cursor: not-allowed; }
.dbb-switch:focus-visible { outline: 2px solid var(--dbb-sky); outline-offset: 2px; }

.dbb-btn {
  display: inline-flex; align-items: center; gap: 6px;
  border: 1px solid #cfdcee; background: #fff; color: var(--dbb-navy);
  border-radius: 10px; padding: 6px 12px;
  font-size: 12.5px; font-weight: 600; cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease, transform 140ms ease;
  font-family: inherit;
}
.dbb-btn:hover { background: #eef5ff; border-color: #b6cfe9; }
.dbb-btn:active { transform: translateY(1px); }
.dbb-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.dbb-btn--danger { color: var(--dbb-red); border-color: #f0cdca; background: #fff7f6; }
.dbb-btn--danger:hover { background: #ffeeec; border-color: #f0cdca; }

.dbb-code {
  display: flex; align-items: center; justify-content: space-between; gap: 14px;
  margin-top: 8px;
  border-radius: 14px; padding: 14px 16px;
  background: linear-gradient(135deg, var(--dbb-navy) 0%, var(--dbb-royal) 62%, #3f7fd6 100%);
  color: #fff;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14), 0 8px 22px rgba(24, 45, 105, 0.22);
}
.dbb-code-label { font-size: 11px; letter-spacing: 1.4px; text-transform: uppercase; color: #bcd6f7; }
.dbb-code-value {
  font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
  font-size: 26px; font-weight: 700; letter-spacing: 7px; line-height: 1.3;
  text-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
}
.dbb-code-meta { font-size: 11.5px; color: #cfe3fb; margin-top: 2px; }
.dbb-code .dbb-btn { background: rgba(255, 255, 255, 0.14); border-color: rgba(255, 255, 255, 0.34); color: #fff; }
.dbb-code .dbb-btn:hover { background: rgba(255, 255, 255, 0.24); border-color: rgba(255, 255, 255, 0.5); }

.dbb-steps { margin: 12px 0 0; padding: 0; list-style: none; display: grid; gap: 7px; }
.dbb-step { display: flex; gap: 9px; font-size: 12.5px; color: #35446b; }
.dbb-step-num {
  flex: 0 0 auto; width: 18px; height: 18px; border-radius: 50%;
  display: grid; place-items: center;
  background: var(--dbb-mist); color: var(--dbb-royal);
  font-size: 11px; font-weight: 700; margin-top: 1px;
}
.dbb-step-body { min-width: 0; }

.dbb-tabs { margin-top: 8px; display: grid; gap: 6px; }
.dbb-tab {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 10px; border-radius: 10px;
  border: 1px solid var(--dbb-line); background: #fbfdff;
}
.dbb-tab-mark { width: 6px; height: 6px; border-radius: 50%; background: var(--dbb-blue); flex: 0 0 auto; }
.dbb-tab-title { font-size: 12.5px; font-weight: 600; color: var(--dbb-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dbb-tab-url { font-size: 11.5px; color: var(--dbb-ink-soft); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dbb-empty {
  margin-top: 8px; border: 1px dashed #c9dcf0; border-radius: 12px;
  padding: 16px; text-align: center; color: #7c8db1; font-size: 12.5px; background: rgba(244, 250, 255, 0.7);
}
.dbb-empty-icon { display: block; margin: 0 auto 6px; width: 26px; height: 26px; opacity: 0.65; }

.dbb-log {
  margin-top: 6px; max-height: 176px; overflow: auto;
  border-top: 1px dashed var(--dbb-line); padding-top: 8px;
  font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
  font-size: 11px; color: #4a5b82; display: grid; gap: 3px;
}
.dbb-log-line { display: flex; gap: 8px; }
.dbb-log-time { color: #93a4c6; flex: 0 0 auto; }

.dbb-error {
  position: relative; z-index: 1;
  border: 1px solid #f3cfcb; background: #fff6f5; color: #9c3830;
  border-radius: 12px; padding: 10px 12px; font-size: 12.5px;
}
.dbb-foot {
  position: relative; z-index: 1;
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  font-size: 11.5px; color: #93a4c6;
}
.dbb-linkbtn {
  border: 0; background: none; padding: 0; cursor: pointer;
  color: var(--dbb-royal); font-size: 12px; font-family: inherit;
}
.dbb-linkbtn:hover { text-decoration: underline; }
.dbb-ghost {
  flex: 0 0 auto;
  border: 1px solid var(--dbb-line);
  background: #fff;
  color: #8496b8;
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition: color .15s ease, border-color .15s ease, background-color .15s ease;
}
.dbb-ghost:hover:not(:disabled) {
  color: var(--dbb-bad, #e2544b);
  border-color: #f0c3bf;
  background: #fff6f5;
}
.dbb-ghost:disabled { opacity: .5; cursor: default; }
.dbb-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
`;

  function injectStyle() {
    const id = 'dbb-style';
    if (document.getElementById(id)) return;
    const style = document.createElement('style');
    style.id = id;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function hhmmss(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '--:--:--';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function countdown(expiresAt, now) {
    const left = Math.max(0, Math.round((expiresAt - now) / 1000));
    return `${Math.floor(left / 60)}:${pad2(left % 60)}`;
  }

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data && data.error ? data.error : 'HTTP ' + res.status);
    return data;
  }

  function Mascot(h) {
    return h('svg', { viewBox: '0 0 48 48', role: 'img', 'aria-label': '鲸鱼娘' },
      h('path', { d: 'M6 27.4c0-7.2 6.2-13 14-13 7.3 0 12.8 4.5 15.2 9.4 1.6 3.3 3.6 4.5 6.2 4.7-1.6 3.4-4.5 5.1-8.3 5.1H13.3C9.2 33.6 6 31.2 6 27.4Z', fill: '#2f5bc4' }),
      h('path', { d: 'M10.5 29.5c1.8 2.5 4.4 3.7 7.8 3.7h18.4c1.2 0 2.3-.2 3.3-.6-1.5 1.8-3.8 2.8-6.9 2.8H13.6c-1.3 0-2.3-.6-2.8-1.5Z', fill: '#8ecbf2' }),
      h('path', { d: 'M27.6 14.2c1.8-2.9 4.6-3.9 7-3.2-.6 2.6-2.4 4.6-4.9 5.4Z', fill: '#4f8ee0' }),
      h('circle', { cx: 17.6, cy: 24.6, r: 2.2, fill: '#ffffff' }),
      h('circle', { cx: 18.3, cy: 24.9, r: 1.1, fill: '#131f47' }),
      h('circle', { cx: 11.2, cy: 28.6, r: 1.7, fill: '#e2544b', opacity: '0.45' }),
      h('path', { d: 'M31.4 19.4 32.6 22.1 35.4 22.4 33.3 24.3 33.9 27.1 31.4 25.7 28.9 27.1 29.5 24.3 27.4 22.4 30.2 22.1Z', fill: '#eaf5ff' }),
      h('path', { d: 'M41.2 12.4 42.1 14.5 44.2 14.8 42.6 16.3 43 18.4 41.2 17.3 39.4 18.4 39.8 16.3 38.2 14.8 40.3 14.5Z', fill: '#ffd76e' })
    );
  }

  function WhaleIcon(h) {
    return h('svg', { className: 'dbb-empty-icon', viewBox: '0 0 48 48', 'aria-hidden': 'true' },
      h('path', { d: 'M8 28c0-6.6 5.7-12 13-12 6.8 0 11.9 4.2 14.1 8.8 1.5 3 3.4 4.2 5.8 4.4-1.5 3.1-4.2 4.8-7.7 4.8H14.6C11 34 8 31.7 8 28Z', fill: '#b9d6f0' }),
      h('circle', { cx: 18, cy: 25.4, r: 1.6, fill: '#ffffff' }),
      h('circle', { cx: 18.5, cy: 25.7, r: 0.9, fill: '#5a7bb0' })
    );
  }

  function createSection(React) {
    const h = React.createElement;
    const useState = React.useState;
    const useEffect = React.useEffect;
    const useRef = React.useRef;

    function statusOf(state) {
      if (!state) return { label: '读取中…', tone: 'off' };
      if (!state.running) return { label: '服务未启动', tone: 'off' };
      if (state.connected) {
        return state.controlEnabled
          ? { label: '已连接', tone: 'ok' }
          : { label: '已暂停', tone: 'warn' };
      }
      return { label: '未连接 · 需要配对', tone: 'warn' };
    }

    return function BrowserBridgeSection() {
      const stateBox = useState(null);
      const state = stateBox[0];
      const setState = stateBox[1];
      const errorBox = useState('');
      const error = errorBox[0];
      const setError = errorBox[1];
      const busyBox = useState('');
      const busy = busyBox[0];
      const setBusy = busyBox[1];
      const nowBox = useState(Date.now());
      const now = nowBox[0];
      const setNow = nowBox[1];
      const logBox = useState(false);
      const showLog = logBox[0];
      const setShowLog = logBox[1];
      const copiedBox = useState('');
      const copied = copiedBox[0];
      const setCopied = copiedBox[1];
      const aliveRef = useRef(true);

      useEffect(function () {
        injectStyle();
      }, []);

      const apply = React.useCallback(function (data) {
        if (data && data.state) setState(data.state);
      }, []);

      const load = React.useCallback(async function () {
        try {
          const res = await fetch(STATE_URL, { cache: 'no-store' });
          if (res.status === 404) {
            if (aliveRef.current) setError('插件还没启用：请在「插件」里打开 Browser Bridge，然后重启 DSH。');
            return;
          }
          const data = await res.json();
          if (!aliveRef.current) return;
          setState(data);
          setError('');
        } catch (err) {
          if (!aliveRef.current) return;
          setError('无法读取插件状态：' + (err instanceof Error ? err.message : String(err)));
        }
      }, []);

      useEffect(function () {
        aliveRef.current = true;
        void load();
        const timer = setInterval(function () {
          setNow(Date.now());
          if (document.visibilityState === 'visible') void load();
        }, 2500);
        return function () {
          aliveRef.current = false;
          clearInterval(timer);
        };
      }, [load]);

      const toggle = async function (field, value) {
        setBusy(field);
        try {
          apply(await postJson(CONFIG_URL, { [field]: value }));
          setError('');
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy('');
        }
      };

      const refreshPair = async function () {
        setBusy('pair');
        try {
          apply(await postJson(PAIR_URL, {}));
          setError('');
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy('');
        }
      };

      const revoke = async function () {
        setBusy('revoke');
        try {
          apply(await postJson(REVOKE_URL, {}));
          setError('');
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy('');
        }
      };

      const forget = async function (clientId) {
        setBusy('forget:' + clientId);
        try {
          apply(await postJson(FORGET_URL, { clientId: clientId }));
          setError('');
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy('');
        }
      };

      const copy = async function (text, tag) {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(tag);
          setTimeout(function () { setCopied(''); }, 1600);
        } catch (err) {
          setError('复制失败，请手动选择复制。');
        }
      };

      const st = statusOf(state);
      const pairLeft = state && state.pairing && state.pairing.expiresAt
        ? countdown(state.pairing.expiresAt, now)
        : '0:00';
      const tabs = Array.isArray(state && state.tabs) ? state.tabs : [];
      const attachedIds = Array.isArray(state && state.attached) ? state.attached : [];
      const attached = attachedIds.map(function (id) {
        const found = tabs.filter(function (t) { return t.id === id; })[0];
        return found || { id: id, title: '(已关闭)', url: '' };
      });
      const installs = Array.isArray(state && state.installs) ? state.installs : [];
      const onlineInstalls = installs.filter(function (item) {
        return item.lastSeenAt && now - new Date(item.lastSeenAt).getTime() < 7 * 864e5;
      });
      const audit = Array.isArray(state && state.audit) ? state.audit : [];

      const switchBtn = function (field, checked, label) {
        return h('button', {
          type: 'button',
          className: 'dbb-switch',
          role: 'switch',
          'aria-checked': checked ? 'true' : 'false',
          'aria-label': label,
          disabled: !state || busy === field,
          onClick: function () { void toggle(field, !checked); },
        });
      };

      const pairCard = h('div', { className: 'dbb-card', key: 'pair' },
        h('div', { className: 'dbb-card-title' },
          h('span', null, state && state.connected ? '配对与扩展' : '配对码'),
          h('button', {
            type: 'button',
            className: 'dbb-btn',
            disabled: !state || busy === 'pair',
            onClick: function () { void refreshPair(); },
          }, busy === 'pair' ? '生成中…' : '重新生成')
        ),
        state && state.connected
          ? [
              h('div', { className: 'dbb-hint', key: 'who' },
                '已连接：',
                (state.clients || []).map(function (c) {
                  return (c.browser || 'Chrome') + (c.version ? ' v' + c.version : '');
                }).join('、') || '浏览器扩展'
              ),
              h('div', { className: 'dbb-actions', key: 'acts' },
                h('button', {
                  type: 'button',
                  className: 'dbb-btn',
                  disabled: !state.extensionPath,
                  onClick: function () { void copy(state.extensionPath || '', 'path'); },
                }, copied === 'path' ? '已复制目录' : '复制扩展目录'),
                h('button', {
                  type: 'button',
                  className: 'dbb-btn dbb-btn--danger',
                  disabled: busy === 'revoke',
                  onClick: function () { void revoke(); },
                }, busy === 'revoke' ? '处理中…' : '解除全部配对')
              ),
            ]
          : [
              h('div', { className: 'dbb-code', key: 'code' },
                h('div', null,
                  h('div', { className: 'dbb-code-label' }, 'Extension Pairing Code'),
                  h('div', { className: 'dbb-code-value' }, state && state.pairing ? state.pairing.code : '······'),
                  h('div', { className: 'dbb-code-meta' },
                    state ? pairLeft + ' 后过期 · 在扩展弹窗里输入' : '正在读取…')
                ),
                h('button', {
                  type: 'button',
                  className: 'dbb-btn',
                  disabled: !state || !state.pairing || !state.pairing.code,
                  onClick: function () { void copy(state && state.pairing ? state.pairing.code : '', 'code'); },
                }, copied === 'code' ? '已复制' : '复制')
              ),
              h('ol', { className: 'dbb-steps', key: 'steps' },
                h('li', { className: 'dbb-step' },
                  h('span', { className: 'dbb-step-num' }, '1'),
                  h('div', { className: 'dbb-step-body' },
                    '打开扩展管理页 ', h('code', null, 'chrome://extensions'),
                    '（Edge 为 ', h('code', null, 'edge://extensions'), '）')
                ),
                h('li', { className: 'dbb-step' },
                  h('span', { className: 'dbb-step-num' }, '2'),
                  h('div', { className: 'dbb-step-body' }, '打开右上角「开发人员模式」，点「加载已解压的扩展程序」')
                ),
                h('li', { className: 'dbb-step' },
                  h('span', { className: 'dbb-step-num' }, '3'),
                  h('div', { className: 'dbb-step-body' },
                    '选择扩展目录：',
                    h('div', { className: 'dbb-hint' },
                      h('code', { className: 'dbb-mono' }, state && state.extensionPath ? state.extensionPath : '…')
                    )
                  )
                ),
                h('li', { className: 'dbb-step' },
                  h('span', { className: 'dbb-step-num' }, '4'),
                  h('div', { className: 'dbb-step-body' }, '点工具栏的鲸鱼图标，填进上面的配对码')
                )
              ),
              h('div', { className: 'dbb-actions', key: 'acts' },
                h('button', {
                  type: 'button',
                  className: 'dbb-btn',
                  disabled: !state || !state.extensionPath,
                  onClick: function () { void copy(state && state.extensionPath ? state.extensionPath : '', 'path'); },
                }, copied === 'path' ? '已复制目录' : '复制扩展目录')
              ),
            ]
      );

      return h('div', { className: 'dbb-root', 'data-dbb': 'root' },
        h('div', { className: 'dbb-panel' },
          h('div', { className: 'dbb-head' },
            h('div', { className: 'dbb-mascot' }, Mascot(h)),
            h('div', { className: 'dbb-head-text' },
              h('div', { className: 'dbb-title-row' },
                h('h3', { className: 'dbb-title' }, '浏览器操控'),
                h('span', { className: 'dbb-beta' }, 'Beta')
              ),
              h('p', { className: 'dbb-sub' }, '让我操作你自己浏览器里的标签页：读页面、点按钮、填表单、截图。所有通信只在本机回环地址，不上云。'),
              h('p', { className: 'dbb-tagline' }, 'Ciallo～(∠·ω<)⌒★  跟着鲸鱼娘一起冲浪吧')
            ),
            h('span', { className: 'dbb-pill', 'data-tone': st.tone },
              h('span', { className: 'dbb-dot' }), st.label)
          ),

          h('div', { className: 'dbb-card' },
            h('div', { className: 'dbb-row' },
              h('div', { className: 'dbb-row-grow' },
                h('div', { className: 'dbb-label' }, '启用浏览器操控'),
                h('div', { className: 'dbb-hint' }, state && state.running
                  ? '桥接服务已监听 127.0.0.1:' + state.port
                  : '服务未运行，可能端口被占用，或插件刚启动还在重试')
              ),
              switchBtn('enabled', Boolean(state && state.enabled), '启用浏览器操控')
            ),
            h('div', { className: 'dbb-row' },
              h('div', { className: 'dbb-row-grow' },
                h('div', { className: 'dbb-label' }, '允许执行点击与输入'),
                h('div', { className: 'dbb-hint' }, state && state.controlEnabled
                  ? '智能体可以真实操作页面；随时可以在这里或扩展弹窗里暂停'
                  : '当前只读：可以看页面、快照和截图，但不会真的点下去')
              ),
              switchBtn('controlEnabled', Boolean(state && state.controlEnabled), '允许执行点击与输入')
            )
          ),

          pairCard,

          h('div', { className: 'dbb-card' },
            h('div', { className: 'dbb-card-title' },
              h('span', null, '受控标签页'),
              h('span', { className: 'dbb-hint' }, attached.length + ' 个')
            ),
            attached.length === 0
              ? h('div', { className: 'dbb-empty' },
                  WhaleIcon(h),
                  '还没有接管标签页。等智能体开始操作浏览器时，受控的页面会出现在这里。')
              : h('div', { className: 'dbb-tabs' },
                  attached.map(function (tab) {
                    return h('div', { className: 'dbb-tab', key: tab.id },
                      h('span', { className: 'dbb-tab-mark' }),
                      h('div', { className: 'dbb-row-grow' },
                        h('div', { className: 'dbb-tab-title' }, tab.title || '(无标题)'),
                        h('div', { className: 'dbb-tab-url' }, tab.url || '')
                      )
                    );
                  })
                )
          ),

          onlineInstalls.length > 0
            ? h('div', { className: 'dbb-card' },
                h('div', { className: 'dbb-card-title' }, h('span', null, '已安装的浏览器')),
                h('div', { className: 'dbb-tabs' },
                  onlineInstalls.map(function (item) {
                    return h('div', { className: 'dbb-tab', key: item.clientId },
                      h('span', { className: 'dbb-tab-mark' }),
                      h('div', { className: 'dbb-row-grow' },
                        h('div', { className: 'dbb-tab-title' },
                          (item.browser || 'Chrome') + (item.version ? ' · 扩展 v' + item.version : '') + (item.online ? ' · 在线' : '')),
                        h('div', { className: 'dbb-tab-url' }, '最近握手 ' + hhmmss(item.lastSeenAt))
                      ),
                      h('button', {
                        type: 'button',
                        className: 'dbb-ghost',
                        title: '从列表里移除这条记录',
                        'aria-label': '移除 ' + (item.browser || '浏览器') + ' 的安装记录',
                        disabled: busy === ('forget:' + item.clientId),
                        onClick: function () { void forget(item.clientId); },
                      }, '移除')
                    );
                  })
                )
              )
            : null,

          error ? h('div', { className: 'dbb-error' }, error) : null,

          h('div', { className: 'dbb-foot' },
            h('div', null, 'DSH Browser Bridge v1.0.0 · 仅本机通信 · 端口 ' + (state && state.port ? state.port : '—')),
            h('button', {
              type: 'button',
              className: 'dbb-linkbtn',
              onClick: function () {
                const next = !showLog;
                setShowLog(next);
                if (next) {
                  void fetch(LOG_URL, { cache: 'no-store' })
                    .then(function (res) { return res.json(); })
                    .then(function (data) {
                      if (Array.isArray(data && data.entries)) {
                        setState(function (prev) {
                          if (!prev) return prev;
                          const copyState = Object.assign({}, prev);
                          copyState.audit = data.entries;
                          return copyState;
                        });
                      }
                    })
                    .catch(function () { /* 日志拿不到不影响主界面 */ });
                }
              },
            }, showLog ? '收起操作记录' : '查看操作记录')
          ),

          showLog
            ? h('div', { className: 'dbb-log' },
                audit.length === 0
                  ? h('div', { className: 'dbb-log-line' }, '（还没有操作记录）')
                  : audit.slice(-30).reverse().map(function (entry, i) {
                      let detail = '';
                      if (entry.detail && typeof entry.detail === 'object') {
                        detail = Object.keys(entry.detail)
                          .filter(function (k) { return k !== 'expiresAt'; })
                          .map(function (k) {
                            const v = entry.detail[k];
                            if (typeof v === 'string' || typeof v === 'number') return k + '=' + v;
                            return ''; 
                          })
                          .filter(Boolean)
                          .join(' ');
                      }
                      return h('div', { className: 'dbb-log-line', key: i },
                        h('span', { className: 'dbb-log-time' }, hhmmss(entry.at)),
                        h('span', null,
                          entry.action + (entry.detail && typeof entry.detail.tabId === 'number' ? ' [' + entry.detail.tabId + ']' : '') + (detail ? ' ' + detail : ''))
                      );
                    })
              )
            : null
        )
      );
    };
  }

  window.__ModuleLoader__.load({
    id: PACKAGE_ID,
    factory: function (require) {
      const React = require('react');
      const Section = createSection(React);
      return {
        inject: ['slots'],
        apply: function (ctx) {
          ctx.slots.inject('settings.section', function () {
            return ctx.slots.register({
              name: 'settings.section',
              id: PACKAGE_ID,
              order: 12,
              label: '浏览器操控',
            }, Section);
          });
        },
      };
    },
  });
})();
