/* DSH 浏览器操控 - 页面执行层（内容脚本）
 * 由 background 通过 chrome.scripting 注入；只接受 dbb 通道消息，永不直连 WebSocket。
 */
(() => {
  const KEY = '__dbbContentLoaded__';
  if (window[KEY]) return;
  window[KEY] = true;

  const MAX_REFS = 400;
  const MAX_TREE_LINES = 900;
  const MAX_TEXT = 200000;
  const MAX_HTML = 200000;

  /** ref -> element，仅本次快照有效 */
  let refMap = new Map();
  let refSeq = 0;

  const INTERACTIVE_SELECTOR = [
    'a[href]', 'button', 'input:not([type="hidden"])', 'textarea', 'select', 'summary',
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]',
    '[role="tab"]', '[role="menuitem"]', '[role="option"]', '[role="switch"]',
    '[role="textbox"]', '[role="combobox"]', '[role="searchbox"]',
    '[contenteditable="true"]', '[contenteditable=""]', '[onclick]', 'label[for]',
  ].join(',');

  const STRUCTURAL = new Set([
    'header', 'nav', 'main', 'aside', 'footer', 'form', 'section', 'article',
    'dialog', 'table', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'body',
  ]);

  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'link', 'meta', 'head']);

  function err(code, message) {
    const e = new Error(message ?? code);
    e.code = code;
    return e;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function raf2() {
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  function clip(text, max) {
    const s = String(text ?? '').replace(/\s+/g, ' ').trim();
    return s.length > max ? `${s.slice(0, max)}…` : s;
  }

  function isVisible(el) {
    if (!(el instanceof Element)) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    if (rect.bottom < -2000 || rect.top > window.innerHeight + 4000) return false;
    return true;
  }

  function roleOf(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return el.multiple ? 'listbox' : 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'label') return 'label';
    if (tag === 'input') {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return 'button';
      if (type === 'search') return 'searchbox';
      if (type === 'range') return 'slider';
      if (type === 'file') return 'file';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return tag;
  }

  function nameOf(el) {
    const aria = el.getAttribute('aria-label');
    if (aria) return clip(aria, 120);
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const parts = labelledby.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ');
      if (parts.trim()) return clip(parts, 120);
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      if (el.labels && el.labels.length > 0) {
        const text = [...el.labels].map((l) => l.textContent ?? '').join(' ');
        if (text.trim()) return clip(text, 120);
      }
      const ph = el.getAttribute('placeholder');
      if (ph) return clip(ph, 120);
    }
    if (el instanceof HTMLImageElement && el.alt) return clip(el.alt, 120);
    const title = el.getAttribute('title');
    if (title) return clip(title, 120);
    const text = el.innerText ?? el.textContent ?? '';
    if (text.trim()) return clip(text, 120);
    const value = el instanceof HTMLInputElement ? el.value : '';
    if (value) return clip(value, 120);
    return '';
  }

  function valueOf(el) {
    if (el instanceof HTMLInputElement) {
      if (el.type === 'checkbox' || el.type === 'radio') return el.checked ? 'checked' : 'unchecked';
      if (el.type === 'password') return el.value ? '••••' : '';
      return clip(el.value, 120);
    }
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return clip(el.value, 120);
    return '';
  }

  function rectOf(el) {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + window.scrollX),
      y: Math.round(r.top + window.scrollY),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  }

  function clearRefs() {
    for (const el of document.querySelectorAll('[data-dsh-ref]')) el.removeAttribute('data-dsh-ref');
    refMap = new Map();
    refSeq = 0;
  }

  function assignRef(el) {
    refSeq += 1;
    const ref = `e${refSeq}`;
    refMap.set(ref, el);
    el.setAttribute('data-dsh-ref', ref);
    return ref;
  }

  function snapshot(params = {}) {
    const maxRefs = Number.isInteger(params.maxRefs) ? params.maxRefs : MAX_REFS;
    const maxLines = Number.isInteger(params.maxLines) ? params.maxLines : MAX_TREE_LINES;
    clearRefs();

    const candidates = [...document.querySelectorAll(INTERACTIVE_SELECTOR)]
      .filter((el) => isVisible(el))
      .slice(0, maxRefs);

    const refs = candidates.map((el) => {
      const ref = assignRef(el);
      return {
        ref,
        role: roleOf(el),
        name: nameOf(el),
        tag: el.tagName.toLowerCase(),
        value: valueOf(el),
        rect: rectOf(el),
      };
    });

    const byEl = new Map();
    for (const item of refs) byEl.set(refMap.get(item.ref), item);

    const lines = [];
    let truncated = false;

    function walk(node, depth, suppressText) {
      if (truncated) return;
      if (lines.length >= maxLines) {
        truncated = true;
        return;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        if (suppressText) return;
        const text = clip(node.textContent ?? '', 160);
        if (text.length === 0) return;
        lines.push(`${'  '.repeat(depth)}${text}`);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node;
      const tag = el.tagName.toLowerCase();
      if (SKIP.has(tag)) return;
      if (!isVisible(el)) return;

      const info = byEl.get(el);
      const interactive = info !== undefined;
      const structural = STRUCTURAL.has(tag);
      const heading = /^h[1-6]$/.test(tag);

      let include = interactive || structural || heading;
      if (!include) {
        // 含直接文本、或含可交互后代时才保留，避免整页 div 噪声
        const hasOwnText = [...el.childNodes].some(
          (child) => child.nodeType === Node.TEXT_NODE && (child.textContent ?? '').trim().length > 0,
        );
        const hasInteractive = el.querySelector(INTERACTIVE_SELECTOR) !== null;
        include = hasOwnText || hasInteractive;
      }
      if (!include) return;

      if (interactive) {
        const valuePart = info.value ? ` value="${info.value}"` : '';
        lines.push(`${'  '.repeat(depth)}[${info.ref}] ${info.role} "${info.name}"${valuePart}`);
      } else if (heading) {
        lines.push(`${'  '.repeat(depth)}${tag} "${clip(el.textContent ?? '', 120)}"`);
        return;
      } else if (structural) {
        const label = clip(el.getAttribute('aria-label') ?? el.getAttribute('name') ?? '', 80);
        lines.push(`${'  '.repeat(depth)}${tag}${label ? ` "${label}"` : ''}`);
      }

      const nextDepth = interactive || structural || heading ? depth + 1 : depth;
      for (const child of el.childNodes) walk(child, nextDepth, interactive);
    }

    const root = params.selector ? document.querySelector(params.selector) : document.body;
    if (params.selector && !root) throw err('SELECTOR_TIMEOUT', `找不到 ${params.selector}`);
    if (root) {
      if (root !== document.body) walk(root, 0);
      else for (const child of root.childNodes) walk(child, 0);
    }

    return {
      url: location.href,
      title: document.title,
      refs,
      tree: lines.join('\n'),
      truncated,
      viewport: { w: window.innerWidth, h: window.innerHeight, scrollY: Math.round(window.scrollY) },
    };
  }

  function resolveTarget(params) {
    if (typeof params.ref === 'string' && params.ref.length > 0) {
      const el = refMap.get(params.ref);
      if (!el) throw err('REF_NOT_FOUND', `快照引用 ${params.ref} 已失效，请重新快照`);
      if (!el.isConnected) throw err('REF_NOT_FOUND', `元素 ${params.ref} 已从页面移除`);
      return el;
    }
    if (typeof params.selector === 'string' && params.selector.length > 0) {
      const el = document.querySelector(params.selector);
      if (!el) throw err('SELECTOR_TIMEOUT', `选择器没有命中：${params.selector}`);
      return el;
    }
    throw err('REF_NOT_FOUND', '需要 ref 或 selector');
  }

  function flash(el) {
    try {
      el.classList.add('dbb-flash');
      setTimeout(() => el.classList.remove('dbb-flash'), 900);
    } catch {
      /* ignore */
    }
  }

  async function prepareTarget(el) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    await raf2();
    await sleep(60);
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    let hit = document.elementFromPoint(x, y);
    let anchor = el;
    if (hit && hit !== el && !el.contains(hit)) {
      // 有些站点用覆盖层接管点击，向上找可点击祖先
      const clickable = hit.closest('a,button,[role="button"],[onclick]');
      if (clickable && (clickable === el || el.contains(clickable) || clickable.contains(el))) {
        anchor = clickable;
        hit = clickable;
      } else {
        throw err('NOT_HITTABLE', `目标被 ${hit.tagName.toLowerCase()} 覆盖，无法点击`);
      }
    }
    flash(anchor);
    await sleep(60);
    return { el: anchor, x, y };
  }

  function mouseSequence(el, x, y) {
    const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0, buttons: 0 };
    const pointer = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerover', pointer));
    el.dispatchEvent(new PointerEvent('pointerenter', { ...pointer, bubbles: false }));
    el.dispatchEvent(new MouseEvent('mouseover', base));
    el.dispatchEvent(new PointerEvent('pointermove', pointer));
    el.dispatchEvent(new MouseEvent('mousemove', base));
    el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1, detail: 1 }));
    if (typeof el.focus === 'function') {
      try {
        el.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
    el.dispatchEvent(new PointerEvent('pointerup', pointer));
    el.dispatchEvent(new MouseEvent('mouseup', { ...base, detail: 1 }));
    el.dispatchEvent(new MouseEvent('click', { ...base, detail: 1 }));
    if (typeof el.click === 'function') el.click();
  }

  function setNativeValue(el, value) {
    if (el instanceof HTMLInputElement) {
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (desc?.set) desc.set.call(el, value);
      else el.value = value;
      return;
    }
    if (el instanceof HTMLTextAreaElement) {
      const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
      if (desc?.set) desc.set.call(el, value);
      else el.value = value;
      return;
    }
    if (el instanceof HTMLSelectElement) {
      el.value = value;
      return;
    }
    if (el.isContentEditable) {
      el.textContent = value;
      return;
    }
    throw err('NOT_EDITABLE', `${el.tagName.toLowerCase()} 不可输入`);
  }

  function fireInput(el) {
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function doClick(params) {
    const el = resolveTarget(params);
    if (!isVisible(el)) throw err('NOT_HITTABLE', '目标不可见');
    const { el: anchor, x, y } = await prepareTarget(el);
    mouseSequence(anchor, x, y);
    await sleep(80);
    return { ref: params.ref ?? null, selector: params.selector ?? null, clicked: true, url: location.href };
  }

  async function doFill(params) {
    const el = resolveTarget(params);
    if (el instanceof HTMLInputElement && el.type === 'file') throw err('NOT_EDITABLE', '不支持文件上传');
    const text = String(params.text ?? params.value ?? '');
    prepareNoThrow(el);
    el.focus();
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      if ((text === 'true' || text === '1' || text === 'checked') !== el.checked) el.click();
    } else {
      setNativeValue(el, text);
      fireInput(el);
    }
    el.blur?.();
    await sleep(40);
    return { ok: true, value: valueOf(el), tag: el.tagName.toLowerCase() };
  }

  function prepareNoThrow(el) {
    try {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    } catch {
      /* ignore */
    }
  }

  async function doType(params) {
    const el = resolveTarget(params);
    const text = String(params.text ?? '');
    const delay = Number.isInteger(params.delayMs) ? Math.min(params.delayMs, 200) : 20;
    prepareNoThrow(el);
    el.focus();
    const isField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    if (!isField && !el.isContentEditable) throw err('NOT_EDITABLE', '目标不可输入');
    for (const ch of text) {
      if (isField) {
        const desc = Object.getOwnPropertyDescriptor(
          el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype,
          'value',
        );
        const next = `${el.value}${ch}`;
        if (desc?.set) desc.set.call(el, next);
        else el.value = next;
      } else {
        el.textContent = `${el.textContent ?? ''}${ch}`;
      }
      fireInput(el);
      if (delay > 0) await sleep(delay);
    }
    el.blur?.();
    return { ok: true, value: isField ? el.value : el.textContent };
  }

  /**
   * 回车没有 form 可提交时的兜底：在输入框附近找一颗「搜索 / Search / 提交」按钮点下去。
   * 只接受 800px 内、可见、名字明确的候选，避免误点页面上的其他按钮。
   */
  function clickNearbySubmit(target) {
    const box = target?.getBoundingClientRect?.();
    if (!box) return false;
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    const candidates = [...document.querySelectorAll('button, input[type="submit"], [role="button"]')]
      .filter((node) => {
        if (node === target || !isVisible(node)) return false;
        if (node.matches('button[type="submit"], input[type="submit"]')) return true;
        const name = `${node.getAttribute('aria-label') ?? ''} ${node.getAttribute('title') ?? ''} ${node.value ?? ''} ${node.textContent ?? ''}`;
        return /搜索|搜尋|查询|Search|Submit|Go\b/i.test(name);
      })
      .map((node) => {
        const rect = node.getBoundingClientRect();
        const dx = rect.left + rect.width / 2 - cx;
        const dy = rect.top + rect.height / 2 - cy;
        return { node, dist: Math.hypot(dx, dy) };
      })
      .filter((item) => item.dist < 800)
      .sort((a, b) => a.dist - b.dist);
    if (candidates.length === 0) return false;
    candidates[0].node.click();
    return true;
  }

  async function doPress(params) {
    const key = String(params.key ?? '');
    if (key.length === 0) throw err('INTERNAL', '缺少 key');
    const target = typeof params.ref === 'string' || typeof params.selector === 'string'
      ? resolveTarget(params)
      : (document.activeElement ?? document.body);
    target.focus?.();
    const init = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, composed: true };
    target.dispatchEvent(new KeyboardEvent('keydown', init));
    target.dispatchEvent(new KeyboardEvent('keypress', init));
    target.dispatchEvent(new KeyboardEvent('keyup', init));
    if (key === 'Enter') {
      const form = target.form ?? target.closest?.('form');
      if (form) {
        try {
          form.requestSubmit();
        } catch {
          /* ignore */
        }
      } else {
        // 有些站点（如必应首页）的搜索框既不在 <form> 里，回车也由站点脚本接管；
        // 合成事件不是 trusted，脚本可能不理，于是退一步点附近那颗「搜索」按钮。
        await sleep(120);
        clickNearbySubmit(target);
      }
    }
    await sleep(60);
    return { ok: true, key };
  }

  async function doHover(params) {
    const el = resolveTarget(params);
    const { el: anchor, x, y } = await prepareTarget(el);
    const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y };
    anchor.dispatchEvent(new PointerEvent('pointerover', { ...base, pointerId: 1, pointerType: 'mouse' }));
    anchor.dispatchEvent(new MouseEvent('mouseover', base));
    anchor.dispatchEvent(new PointerEvent('pointermove', { ...base, pointerId: 1, pointerType: 'mouse' }));
    anchor.dispatchEvent(new MouseEvent('mousemove', base));
    await sleep(60);
    return { ok: true };
  }

  async function doScroll(params) {
    if (typeof params.ref === 'string' || typeof params.selector === 'string') {
      const el = resolveTarget(params);
      el.scrollIntoView({ block: params.block ?? 'center', behavior: 'instant' });
    } else if (Number.isFinite(params.to)) {
      window.scrollTo({ top: Number(params.to), behavior: 'instant' });
    } else {
      const dy = Number.isFinite(params.dy) ? Number(params.dy) : 400;
      window.scrollBy({ top: dy, behavior: 'instant' });
    }
    await raf2();
    return { ok: true, scrollY: Math.round(window.scrollY) };
  }

  async function doSelect(params) {
    const el = resolveTarget(params);
    if (!(el instanceof HTMLSelectElement)) throw err('NOT_EDITABLE', '目标不是 select');
    const value = String(params.value ?? params.text ?? '');
    const option = [...el.options].find((o) => o.value === value || o.textContent?.trim() === value);
    if (!option) throw err('SELECTOR_TIMEOUT', `没有匹配的选项：${value}`);
    el.focus();
    el.value = option.value;
    fireInput(el);
    await sleep(40);
    return { ok: true, value: el.value, text: option.textContent?.trim() ?? '' };
  }

  async function doWaitFor(params) {
    const timeoutMs = Number.isInteger(params.timeoutMs) ? Math.min(params.timeoutMs, 60000) : 10000;
    const deadline = Date.now() + timeoutMs;
    const text = typeof params.text === 'string' ? params.text : '';
    const selector = typeof params.selector === 'string' ? params.selector : '';
    while (Date.now() < deadline) {
      if (selector) {
        const el = document.querySelector(selector);
        if (el && isVisible(el)) return { ok: true, matched: 'selector', waitedMs: timeoutMs - (deadline - Date.now()) };
      }
      if (text) {
        const body = document.body?.innerText ?? '';
        if (body.includes(text)) return { ok: true, matched: 'text' };
      }
      if (!selector && !text && document.readyState === 'complete') return { ok: true, matched: 'load' };
      await sleep(150);
    }
    throw err('SELECTOR_TIMEOUT', `等待超时（${timeoutMs}ms）：${selector || text || '页面加载'}`);
  }

  function doText(params) {
    const root = params.selector ? document.querySelector(params.selector) : document.body;
    if (!root) throw err('SELECTOR_TIMEOUT', `找不到 ${params.selector}`);
    return { text: clip(root.innerText ?? root.textContent ?? '', MAX_TEXT), url: location.href, title: document.title };
  }

  function doHtml(params) {
    const root = params.selector ? document.querySelector(params.selector) : document.documentElement;
    if (!root) throw err('SELECTOR_TIMEOUT', `找不到 ${params.selector}`);
    const html = root.outerHTML ?? '';
    return { html: html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html, truncated: html.length > MAX_HTML };
  }

  const HANDLERS = {
    ping: async () => ({ pong: true, url: location.href }),
    'page.snapshot': async (p) => snapshot(p),
    'page.text': async (p) => doText(p),
    'page.html': async (p) => doHtml(p),
    'page.click': doClick,
    'page.fill': doFill,
    'page.type': doType,
    'page.press': doPress,
    'page.hover': doHover,
    'page.scroll': doScroll,
    'page.select': doSelect,
    'page.waitFor': doWaitFor,
    'page.historyBack': async () => {
      history.back();
      return { ok: true };
    },
    'page.historyForward': async () => {
      history.forward();
      return { ok: true };
    },
    'page.evaluate': async () => {
      throw err('EVAL_BLOCKED', 'page.evaluate 默认关闭');
    },
  };

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.channel !== 'dbb') return false;
    const handler = HANDLERS[msg.method];
    if (!handler) {
      sendResponse({ ok: false, error: { code: 'INTERNAL', message: `未知方法 ${msg.method}` } });
      return false;
    }
    Promise.resolve()
      .then(() => handler(msg.params ?? {}))
      .then((result) => sendResponse({ ok: true, result }))
      .catch((e) => {
        sendResponse({
          ok: false,
          error: { code: e?.code ?? 'INTERNAL', message: e?.message ?? String(e) },
        });
      });
    return true;
  });

  // 暴露给调试（content script 的 isolated world）
  window.__dbb = { snapshot, refs: () => refMap };
})();
