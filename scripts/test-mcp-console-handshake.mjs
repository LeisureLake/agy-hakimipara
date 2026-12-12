import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  buildMcpConsoleHtml,
  createConsoleMcpServer,
  STABLE_HAKIMI_APP_URI,
} from '../src/mcp-console-app.js';
import {
  CONSOLE_MCP_SERVER_NAME,
  PENDING_CONSOLE_MCP_REFRESH_REL,
  markPendingConsoleMcpRefresh,
  consumePendingConsoleMcpRefresh,
  refreshConsoleMcpServer,
} from '../src/self-updater.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function bootEmbeddedMcpPanel(html, { respondInitialize = true, respondOpenBrowserTool = false, allowPopup = false, initialHash = '' } = {}) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  assert.equal(scripts.length, 4, '打包后的 MCP HTML 应保持 4 个 IIFE 隔离的内联 <script> 块');
  assert.doesNotMatch(html, /app\.close\(\)/, '严禁调用 app.close() 以免破坏原地热重载');

  let nowMs = 1000;
  let timerSeq = 0;
  const timers = new Map();
  const winListeners = new Map();
  const elements = new Map();
  const toasts = [];
  const copiedTexts = [];
  const popups = [];

  const makeEl = (id = '') => {
    const clickHandlers = [];
    const cls = new Set();
    const styleMap = new Map();
    const styleProxy = new Proxy({
      display: '',
      cssText: '',
      colorScheme: '',
      setProperty(k, v) { styleMap.set(k, String(v)); },
      removeProperty(k) { styleMap.delete(k); },
      getPropertyValue(k) { return styleMap.get(k) || ''; },
    }, {
      get(t, p) { return p in t ? t[p] : (styleMap.get(p) || ''); },
      set(t, p, v) { t[p] = v; return true; },
    });

    const node = new Proxy(function () { return node; }, {
      get(t, prop) {
        if (prop === Symbol.toPrimitive) return () => '';
        if (prop === 'then') return undefined;
        if (prop === 'id') return id;
        if (prop === 'tagName') return 'DIV';
        if (prop === 'textContent') return t._text ?? '';
        if (prop === 'innerHTML') return t._html ?? '';
        if (prop === 'value') return t._val ?? '';
        if (prop === 'className') return t._className ?? [...cls].join(' ');
        if (prop === 'hidden') return Boolean(t._hidden);
        if (prop === 'disabled') return Boolean(t._disabled);
        if (prop === 'checked' || prop === 'open') return Boolean(t['_' + String(prop)]);
        if (prop === 'style') return styleProxy;
        if (prop === 'dataset') return t._dataset || (t._dataset = {});
        if (prop === 'classList') {
          return {
            add: (...cs) => cs.forEach((c) => cls.add(c)),
            remove: (...cs) => cs.forEach((c) => cls.delete(c)),
            toggle: (c, force) => {
              const on = force === undefined ? !cls.has(c) : Boolean(force);
              if (on) cls.add(c); else cls.delete(c);
              return on;
            },
            contains: (c) => cls.has(c),
          };
        }
        if (prop === 'addEventListener') {
          return (type, fn) => {
            if (type === 'click') clickHandlers.push(fn);
          };
        }
        if (prop === 'removeEventListener') return () => {};
        if (prop === 'click') {
          return async () => {
            for (const fn of clickHandlers) {
              await fn.call(node, { preventDefault() {}, target: node, button: 0 });
            }
          };
        }
        if (prop === 'options' || prop === 'children' || prop === 'childNodes' || prop === 'files' || prop === 'labels') return [];
        if (prop === 'querySelectorAll' || prop === 'getClientRects') return () => [];
        if (prop === 'querySelector') return () => makeEl();
        if (prop === 'closest' || prop === 'previousElementSibling' || prop === 'nextElementSibling') return () => null;
        if (prop === 'getBoundingClientRect') return () => ({ top: 0, left: 0, width: 120, height: 32, right: 120, bottom: 32 });
        if (prop === 'getContext') return () => null;
        if (prop === 'matches' || prop === 'hasAttribute') return () => false;
        if (prop === 'getAttribute') return () => '';
        if (prop === 'setAttribute' || prop === 'removeAttribute' || prop === 'append' || prop === 'appendChild' || prop === 'prepend' || prop === 'remove' || prop === 'select' || prop === 'focus') return () => node;
        return node;
      },
      set(t, prop, val) {
        if (prop === 'textContent') t._text = String(val ?? '');
        else if (prop === 'innerHTML') t._html = String(val ?? '');
        else if (prop === 'value') t._val = String(val ?? '');
        else if (prop === 'className') t._className = String(val ?? '');
        else if (prop === 'hidden') t._hidden = Boolean(val);
        else if (prop === 'disabled') t._disabled = Boolean(val);
        else t['_' + String(prop)] = val;
        return true;
      },
    });
    return node;
  };

  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };
  getEl('statusText').textContent = '正在连接…';
  getEl('smTitle').textContent = '检测中';
  getEl('metricOnebot').textContent = '读取中';
  getEl('metricOverviewRoleHint').textContent = '读取中 · 切换角色 ↗';
  getEl('metricOverviewCostHint').textContent = '累计花费读取中';
  getEl('ovStatFfmpeg').textContent = '检测中';
  getEl('connectionAlert').hidden = true;

  const docEl = makeEl('html');
  const bodyEl = makeEl('body');
  const sliderHost = makeEl('sliderHost');
  const realRangeInput = makeEl('v2TestSlider');
  realRangeInput.className = 'lg-slider';
  realRangeInput.value = '50';
  realRangeInput.min = '0';
  realRangeInput.max = '100';
  realRangeInput.parentNode = sliderHost;
  realRangeInput.parentElement = sliderHost;
  const doc = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'documentElement') return docEl;
      if (prop === 'body' || prop === 'head' || prop === 'activeElement') return bodyEl;
      if (prop === 'hidden') return false;
      if (prop === 'getElementById') return (id) => getEl(String(id));
      if (prop === 'createElement' || prop === 'createTextNode' || prop === 'querySelector') return () => makeEl();
      if (prop === 'querySelectorAll') {
        return (sel) => (typeof sel === 'string' && sel.includes('.lg-slider') ? [realRangeInput] : []);
      }
      if (prop === 'addEventListener' || prop === 'removeEventListener' || prop === 'open' || prop === 'close' || prop === 'write') return () => {};
      return makeEl();
    },
    set() { return true; },
  });

  const emitHostMessage = (payload, sourceRef) => {
    const handlers = winListeners.get('message');
    if (!handlers) return;
    for (const fn of [...handlers]) {
      fn({ data: payload, source: sourceRef });
    }
  };

  const hostParent = {
    postMessage(msg) {
      if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;
      if (msg.method === 'ui/initialize') {
        if (!respondInitialize) return;
        queueMicrotask(() => {
          emitHostMessage({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: msg.params?.protocolVersion || '2026-01-26',
              hostInfo: { name: 'AntigravityHost', version: '1.0.0' },
              hostCapabilities: {},
              hostContext: { theme: 'dark' },
            },
          }, hostParent);
        });
        return;
      }
      if (msg.method === 'tools/call') {
        const toolName = msg.params?.name;
        if (toolName === 'qq_cat_open_browser' && !respondOpenBrowserTool) return;
        queueMicrotask(() => {
          if (toolName === 'qq_cat_api_proxy') {
            emitHostMessage({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                content: [{ type: 'text', text: '{}' }],
                structuredContent: {
                  ok: true,
                  status: 200,
                  json: {
                    ok: true,
                    mode: 'reserved2',
                    role: '哈基米',
                    roleMode: 'normal',
                    onebot: { connected: true, self: { nickname: '猫猫', user_id: 10001 } },
                    agy: { backend: 'client-ls', engineReady: true },
                  },
                },
              },
            }, hostParent);
          } else if (toolName === 'qq_cat_open_browser') {
            emitHostMessage({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                content: [{ type: 'text', text: '{}' }],
                structuredContent: { ok: true, openedByServer: true },
              },
            }, hostParent);
          }
        });
      }
    },
  };

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(nowMs);
      else super(...args);
    }
    static now() { return nowMs; }
  }

  const win = {
    document: doc,
    parent: hostParent,
    top: hostParent,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    __catMcpRestorePage: initialHash ? initialHash.replace(/^#/, '') : '',
    location: { protocol: 'about:', hostname: '', origin: 'null', pathname: '/', href: 'about:srcdoc' + initialHash, search: '', hash: initialHash },
    history: { replaceState() {}, pushState() {} },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    navigator: {
      clipboard: {
        writeText: async (txt) => { copiedTexts.push(String(txt)); },
      },
    },
    open: (u, target) => {
      if (!allowPopup) return null;
      const ref = { url: u, target, opener: null };
      popups.push(ref);
      return ref;
    },
    CSS: { escape: (s) => String(s), supports: () => true },
    HTMLElement: class {},
    HTMLSelectElement: class {},
    HTMLInputElement: class {},
    MessageEvent: class { constructor(t, init = {}) { this.type = t; Object.assign(this, init); } },
    Event: class { constructor(t) { this.type = t; } },
    CustomEvent: class { constructor(t) { this.type = t; } },
    URL, URLSearchParams, Promise, Map, Set, WeakMap, WeakSet, Array, Object, Number, String, Boolean, Math,
    Date: FakeDate,
    RegExp, Error, TypeError, JSON, parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
    queueMicrotask,
    setTimeout: (fn, ms = 0) => {
      const id = ++timerSeq;
      timers.set(id, { fn, due: nowMs + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout: (id) => { timers.delete(id); },
    setInterval: () => ++timerSeq,
    clearInterval: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      winListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    performance: { now: () => nowMs },
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
  };
  win.window = win;
  win.globalThis = win;
  win.self = win;

  const ctx = vm.createContext(win);
  for (const code of scripts) vm.runInContext(code, ctx);
  const origToast = win.showConsoleToast;
  win.showConsoleToast = (msg) => {
    toasts.push(String(msg));
    if (typeof origToast === 'function') origToast(msg);
  };

  const flushMicrotasks = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) {
      await new Promise((r) => setImmediate(r));
    }
  };

  const advanceTime = async (deltaMs) => {
    const target = nowMs + deltaMs;
    while (true) {
      let nextId = null;
      let nextEntry = null;
      for (const [id, entry] of timers.entries()) {
        if (entry.due <= target && (!nextEntry || entry.due < nextEntry.due)) {
          nextId = id;
          nextEntry = entry;
        }
      }
      if (!nextEntry) break;
      timers.delete(nextId);
      nowMs = nextEntry.due;
      try { nextEntry.fn(); } catch {}
      await flushMicrotasks(5);
    }
    nowMs = target;
    await flushMicrotasks(6);
  };

  return { win, getEl, toasts, copiedTexts, popups, flushMicrotasks, advanceTime };
}

test('MCP 内嵌面板真实协议握手：MCP Server 资源拉取与 ext-apps ui/initialize 秒连验证', async () => {
  const mcpServer = createConsoleMcpServer();
  const mcpClient = new Client({ name: 'antigravity-host-verify', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    mcpServer.connect(serverTransport),
    mcpClient.connect(clientTransport),
  ]);
  try {
    const resRead = await mcpClient.readResource({ uri: STABLE_HAKIMI_APP_URI });
    const html = resRead?.contents?.[0]?.text || '';
    assert.match(html, /<!doctype html>/i);

    const panel = bootEmbeddedMcpPanel(html, { respondInitialize: true, respondOpenBrowserTool: true });
    await panel.flushMicrotasks(12);
    assert.equal(panel.win.__catMcpConnected, true, '真实 ext-apps App 应完成 ui/initialize 秒连');
    assert.equal(panel.getEl('connectionAlert').hidden, true);
    assert.notEqual(panel.getEl('statusText').textContent, '正在连接…');
    assert.notEqual(panel.getEl('smTitle').textContent, '检测中');
  } finally {
    await Promise.allSettled([mcpClient.close(), mcpServer.close()]);
  }
});

test('MCP 内嵌面板 app.connect() 4s 硬超时与 🌐 独立 3s 解耦恢复：绝不永久卡在正在连接或锁死按钮', async () => {
  const html = buildMcpConsoleHtml();

  // 1) 模拟宿主未返回 ui/initialize 响应：4 秒内清理实例、更新顶栏/告警栏明确引导点击右上角 🌐
  const hangPanel = bootEmbeddedMcpPanel(html, { respondInitialize: false, respondOpenBrowserTool: false, allowPopup: false });
  await hangPanel.flushMicrotasks(6);
  await hangPanel.advanceTime(4050);

  assert.equal(hangPanel.win.__catMcpAppInstance, null, '握手超时后必须清理 __catMcpAppInstance');
  assert.equal(hangPanel.win.__catMcpReadyPromise, null, '握手超时后必须清理 __catMcpReadyPromise');
  assert.match(hangPanel.getEl('statusText').textContent, /内嵌通道未响应.*🌐/);
  assert.equal(hangPanel.getEl('smTitle').textContent, '离线');
  assert.equal(hangPanel.getEl('metricOnebot').textContent, '未知');
  assert.equal(hangPanel.getEl('metricOverviewRoleHint').textContent, '等待连接恢复');
  assert.equal(hangPanel.getEl('metricOverviewCostHint').textContent, '等待连接恢复');
  assert.equal(hangPanel.getEl('ovStatFfmpeg').textContent, '未知');
  assert.equal(hangPanel.getEl('connectionAlert').hidden, false);
  assert.match(hangPanel.getEl('connectionAlert').textContent, /客户端内嵌通道未响应.*🌐.*127\.0\.0\.1:/);

  // 点击右上角 🌐：不挂死在 queue / readyPromise，立即回退复制地址、弹 Toast 并恢复 disabled=false
  const openBtn = hangPanel.getEl('openExternalBrowser');
  const clickP = openBtn.click();
  await hangPanel.advanceTime(100);
  await clickP;
  assert.equal(openBtn.disabled, false, '右上角 🌐 按钮绝不能锁死在 disabled 状态');
  assert.ok(hangPanel.copiedTexts.some((u) => u.includes('127.0.0.1:')), '弹窗受阻时应自动复制本地桥接地址');
  assert.equal(hangPanel.getEl('consoleToast').hidden, false, '应显示 #consoleToast 提示条');
  assert.match(hangPanel.getEl('consoleToast').textContent, /127\.0\.0\.1:/, 'Toast 应包含明确的本地桥接可访问地址');

  // 2) 模拟 ui/initialize 已就绪但 3 个普通 API 占满队列且 callServerTool 卡死：🌐 仍走独立通道在 3s 内回退拉起窗口并解锁按钮
  const busyPanel = bootEmbeddedMcpPanel(html, { respondInitialize: true, respondOpenBrowserTool: false, allowPopup: true });
  await busyPanel.flushMicrotasks(10);
  busyPanel.win.parent.postMessage = () => {};
  void busyPanel.win.__catMcpApiCall('api/slow-1', 'GET');
  void busyPanel.win.__catMcpApiCall('api/slow-2', 'GET');
  void busyPanel.win.__catMcpApiCall('api/slow-3', 'GET');

  const openBtn2 = busyPanel.getEl('openExternalBrowser');
  const clickP2 = openBtn2.click();
  await busyPanel.advanceTime(3800);
  await clickP2;
  assert.equal(openBtn2.disabled, false, 'callServerTool 超时后 🌐 按钮必须在 3s 后解锁');
  assert.equal(busyPanel.popups.length, 1);
  assert.match(busyPanel.popups[0].url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
});

test('在线热更新重启衔接：新版桥接上线后自动调用宿主 RefreshMcpServers 刷新 agy-hakimipara_console', async () => {
  const usageSysSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/routes/usage-and-system.js'), 'utf8');
  const serverRuntimeSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/bridge/console-server-runtime.js'), 'utf8');
  assert.match(usageSysSrc, /markPendingConsoleMcpRefresh\(/);
  assert.match(usageSysSrc, /refreshConsoleMcpServer\(/);
  assert.match(serverRuntimeSrc, /consumePendingConsoleMcpRefresh\(/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mcp-console-refresh-'));
  try {
    assert.equal(markPendingConsoleMcpRefresh(tmpDir, { version: '3.5.0-beta.8', shortSha: 'deadbee' }), true);
    assert.equal(fs.existsSync(path.join(tmpDir, PENDING_CONSOLE_MCP_REFRESH_REL)), true);

    const calls = [];
    const res = await consumePendingConsoleMcpRefresh({
      dataDir: tmpDir,
      delayMs: 10,
      discoverClientLanguageServer: async () => ({ address: '127.0.0.1:51234' }),
      callClientLsRpc: async (_ep, method, payload) => {
        calls.push({ method, payload });
        return {};
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.consumed, true);
    assert.equal(fs.existsSync(path.join(tmpDir, PENDING_CONSOLE_MCP_REFRESH_REL)), false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'exa.language_server_pb.LanguageServerService/RefreshMcpServers');
    assert.deepEqual(calls[0].payload, { serverName: CONSOLE_MCP_SERVER_NAME });

    // 无标记文件场景（从旧版或 beta.7/beta.8 在线升级后首次启动新版桥接）：按 currentVersion 变更自动补刷一次，同版本二次启动不重复刷
    const verUpgradeRes = await consumePendingConsoleMcpRefresh({
      dataDir: tmpDir,
      currentVersion: '3.5.0-beta.9',
      delayMs: 10,
      discoverClientLanguageServer: async () => ({ address: '127.0.0.1:51234' }),
      callClientLsRpc: async (_ep, method, payload) => {
        calls.push({ method, payload });
        return {};
      },
    });
    assert.equal(verUpgradeRes.consumed, true);
    assert.equal(verUpgradeRes.reason, 'version_change');
    assert.equal(calls.length, 2);

    const sameVerRes = await consumePendingConsoleMcpRefresh({
      dataDir: tmpDir,
      currentVersion: '3.5.0-beta.9',
      delayMs: 10,
      discoverClientLanguageServer: async () => ({ address: '127.0.0.1:51234' }),
      callClientLsRpc: async (_ep, method, payload) => {
        calls.push({ method, payload });
        return {};
      },
    });
    assert.equal(sameVerRes.consumed, false, '同版本二次启动不应重复刷新控制台 MCP');
    assert.equal(calls.length, 2);

    // 无重启模式直接调用 refreshConsoleMcpServer 同样刷新 agy-hakimipara_console
    const directRes = await refreshConsoleMcpServer({
      discoverClientLanguageServer: async () => ({ address: '127.0.0.1:51234' }),
      callClientLsRpc: async (_ep, method, payload) => {
        calls.push({ method, payload });
        return {};
      },
    });
    assert.equal(directRes.ok, true);
    assert.equal(calls.length, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 验证客户端内嵌面板（window.__CAT_MCP_APP__ = true）自动旁路全部多通道 SVG ReferenceFilterOperation，走原生 GPU Kawase 快路径
  const html = buildMcpConsoleHtml();
  const panel = bootEmbeddedMcpPanel(html, { respondInitialize: true, respondOpenBrowserTool: true });
  await panel.flushMicrotasks(10);
  const rootStyle = panel.win.document.documentElement.style;
  for (const prop of ['--lg-card-filter', '--lg-bar-filter', '--lg-capsule-filter', '--lg-pill-filter', '--lg-seg-droplet-filter', '--lg-thumb-filter']) {
    const val = rootStyle.getPropertyValue(prop);
    assert.ok(val.length > 0, `内嵌面板应写入硬件模糊变量 ${prop}`);
    assert.doesNotMatch(val, /url\(#lg-/, `内嵌面板 ${prop} 严禁挂载引发 Electron OOPIF 合成器卡死的 SVG url(#lg-...) 滤镜: ${val}`);
  }
});

test('MCP 单文件合并 IIFE 防 TDZ 回归校验：真实 .lg-slider 提前升级与全量子页面直达启动均零 ReferenceError', async () => {
  const html = buildMcpConsoleHtml();
  const pages = [...new Set([...html.matchAll(/data-page="([a-z0-9-]+)"/gi)].map((m) => m[1]))];
  assert.ok(pages.length >= 15, '应解析出全部控制台子页面 data-page');

  for (const hash of ['', ...pages.map((p) => `#${p}`)]) {
    const panel = bootEmbeddedMcpPanel(html, { respondInitialize: true, respondOpenBrowserTool: true, initialHash: hash });
    await panel.flushMicrotasks(12);
    assert.equal(panel.win.__allViewsBootstrapped, true, `入口 ${hash || '(default)'} 必须完整执行完 16 个合并视图脚本且不因 TDZ 中断`);
    assert.equal(typeof panel.win.showConsoleToast, 'function', `入口 ${hash || '(default)'} 必须成功挂载 showConsoleToast`);
    assert.notEqual(panel.getEl('statusText').textContent, '正在连接…', `入口 ${hash || '(default)'} 首轮 refresh() 必须成功刷新状态栏`);
  }
});
