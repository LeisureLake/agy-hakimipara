// node --test scripts/test-market-frontend.mjs
// 加载实际的商店页面脚本。用可手动完成的请求/时钟模拟 MCP 和 HTTP 延迟，不启动真实插件。
import assert from 'node:assert/strict';
import { evalConsoleViewInVm, readConsoleViewSource } from './helpers/console-view-vm.mjs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readConsoleViewSource('market');

test('商店读取期间本地安装状态更新，补读一次并保留最新调度授权', async () => {
  const { ctx, calls } = harness();
  const pending = ctx.refreshExtensionMarket();
  ctx.syncInstalledExtensionsData(list('local'));
  calls[0].resolve(list('old'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.deepEqual([...ctx.__installedExtensionsMap.keys()], ['local']);
  ctx.setExtSched({ enabled: true, allowedExtensions: ['local'] });
  calls[1].resolve({ ...list('local'), scheduler: { enabled: false } });
  await pending;
  assert.equal(ctx.__extSchedulerState.enabled, true);
  assert.equal(ctx.marketState.list[0].id, 'local');
});
const flush = () => new Promise((resolve) => setImmediate(resolve));
const list = (id) => ({ ok: true, extensions: [{ id }], list: [{ id }], updatesCount: 1 });

function harness() {
  const events = new Map();
  const timers = new Set();
  const calls = [];
  const notifications = [];
  const elements = {
    marketSourcePill: {},
    marketRefreshBtn: { addEventListener: (type, fn) => events.set(`refresh:${type}`, fn) },
    marketProgressWrap: { hidden: true },
    marketProgressText: {},
    marketProgressPct: {},
    marketProgressFill: { style: {} },
    marketUpdateAllBtn: { addEventListener: (type, fn) => events.set(type, fn) },
  };
  const ctx = {
    currentConsolePage: 'market',
    document: { getElementById: (id) => elements[id], querySelector: () => null, querySelectorAll: () => [] },
    setTimeout(fn, ms) {
      const handle = { fn, ms };
      timers.add(handle);
      return handle;
    },
    clearTimeout: (handle) => timers.delete(handle),
    api(url, method = 'GET', body) {
      const req = Promise.withResolvers();
      calls.push({ url, method, body, ...req });
      return req.promise;
    },
    uiAlert: (text) => notifications.push(text),
    showConsoleToast: (text) => notifications.push(text),
    renderExtensionsTable: (data) => ctx.syncInstalledExtensionsData(data),
  };
  ctx.window = ctx;
  vm.runInNewContext(source, ctx, { filename: 'market.js' });
  const pending = (ms) => [...timers].filter((t) => t.ms === ms);
  const tick = (ms) => {
    const [handle] = pending(ms);
    assert.ok(handle, `missing timer (${ms}ms)`);
    timers.delete(handle);
    return handle.fn();
  };
  return {
    ctx, elements, calls, notifications, pending, tick,
    updateAll: () => events.get('click')(),
    refresh: () => events.get('refresh:click')(),
  };
}

function detailHarness() {
  const { ctx, elements } = harness();
  const listeners = new Map();
  Object.assign(elements, {
    marketDetailDrawer: { dataset: {}, classList: { add() {} } },
    marketDetailBackdrop: { classList: { add() {} } },
    mktDetailBody: {},
  });
  Object.assign(ctx.document, { body: {}, addEventListener(type, fn) { listeners.set(type, fn); } });
  Object.assign(ctx, { URL, setInterval() {}, requestAnimationFrame: (fn) => fn(), esc: (s) => String(s).replaceAll('&', '&amp;') });
  evalConsoleViewInVm('ops-hub', ctx);
  const render = (item, isLocal = false, sourceInfo = {}) => {
    const entry = { id: 'demo', name: '演示', ...item };
    ctx.marketState = { list: isLocal ? [] : [entry], localExtensions: isLocal ? [entry] : [], sourceInfo };
    elements.mktDetailBody.innerHTML = '';
    ctx.__catOpenMarketDetailDrawer(entry.id, { isLocal });
    return elements.mktDetailBody.innerHTML;
  };
  return Object.assign(render, { ctx, listeners });
}

test('商店详情：优先普通触发指令，保留短参数，管理员和斜杠命令不加称呼', () => {
  const render = detailHarness();
  const ban = { cmd: '/ban', usage: '/ban @某人 [时长] [原因]', ownerOnly: true, desc: '禁言成员' };
  const luck = render({ id: 'daily-luck', description: '旧说明 /old', capsuleLabel: '面板',
    menuCommands: [ban, { cmd: '人品', usage: '人品 / jrrp' }] });
  assert.match(luck, /data-mkt-copy-cmd="人品" title="人品 \/ jrrp"/);
  assert.match(luck, /@哈基米 人品/);
  assert.doesNotMatch(luck, /侧边栏直达/);
  const duel = render({ id: 'group-duel', menuCommands: [{ cmd: '决斗', usage: '决斗 @某人 [赌注]' }] }, true);
  assert.match(duel, /data-mkt-copy-cmd="决斗 @某人 \[赌注\]"/);
  assert.match(duel, /market-ribbon-v is-accent is-compact/);
  const admin = render({ id: 'group-ban', menuCommands: [ban, { cmd: '解除', ownerOnly: true }] });
  assert.match(admin, /data-mkt-copy-cmd="\/ban @某人" title="\/ban @某人 \[时长\] \[原因\]"/);
  assert.match(admin, /market-pv-sender">管理员<\/span><div class="market-pv-msg">\/ban @某人</);
  assert.match(admin, /常用指令.*仅管理员.*禁言成员/);
  assert.doesNotMatch(admin, /@哈基米/);
  const fullBan = render({ menuCommands: [{ ...ban, usage: '/ban @某人 [时长如30m/1h30m/1d/永久] [原因]（支持 /ban global）' }] });
  assert.match(fullBan, /data-mkt-copy-cmd="\/ban @某人"/);
  for (const usage of ['!玩 @玩家｜别名', '!玩 @玩家|别名', '!玩 @玩家（示例）', '!玩 @玩家(示例)']) {
    const html = render({ menuCommands: [{ cmd: '!玩', usage }] });
    assert.match(html, /data-mkt-copy-cmd="!玩 @玩家"/);
    assert.doesNotMatch(html, /@哈基米/);
  }
  for (const usage of ['另一条命令', '查 ' + '必填'.repeat(10)]) {
    assert.match(render({ menuCommands: [{ cmd: '查', usage }] }), /data-mkt-copy-cmd="查"/);
  }
});

test('商店详情：仅精简用法后缀，显示和复制保留触发词及原始参数分隔', () => {
  const render = detailHarness();
  for (const [cmd, usage, expected] of [
    ['/天(气)', '/天(气) 城市', '/天(气) 城市'],
    ['/x[1]', '/x[1] 玩家 [很长的可选参数] [原因]', '/x[1] 玩家'],
    ['查（群）', '查（群） @玩家（举例）', '查（群） @玩家'],
    ['A|B｜C', 'A|B｜C 关键词｜别名', 'A|B｜C 关键词'],
    ['接战 / 拒绝', '接战 / 拒绝 / 取消', '接战 / 拒绝'],
    ['!查', '!查:城市 | 别名', '!查:城市'],
    ['人品', '人品 / jrrp', '人品'],
    ['查', '查 1/2 / 别名', '查 1/2'],
    ['查', '查 a/b', '查 a/b'],
    ['查', '查 [甲]/[乙]', '查 [甲]/[乙]'],
    ['查', '查 [很长的可选参数]/[另一个可选参数]', '查'],
  ]) {
    const html = render({ menuCommands: [{ cmd, usage }] });
    assert.ok(html.includes(`data-mkt-copy-cmd="${expected}" title="${usage}"`), usage);
    assert.ok(html.includes(`>${expected}</strong>`), usage);
  }
});

test('商店详情：显示和复制保留斜杠连接的两个必填参数', () => {
  const render = detailHarness();
  const expected = '.sc &lt;成功损耗&gt;/&lt;失败损耗&gt;';
  for (const suffix of ['', ' [备注)', ' [备注', ' [备注（可选]']) {
    const usage = '.sc <成功损耗>/<失败损耗>' + suffix;
    const html = render({ menuCommands: [{ cmd: '.sc', usage }] });
    assert.ok(html.includes(`data-mkt-copy-cmd="${expected}" title="${expected}${suffix}"`), usage);
    assert.ok(html.includes(`>${expected}</strong>`), usage);
  }
});

test('商店详情：必填尖括号枚举保持完整，过长用法只缩去可选部分', () => {
  const render = detailHarness();
  for (const [usage, expected] of [
    ['/cmd <甲|乙> - desc', '/cmd <甲|乙>'],
    ['/cmd <甲｜乙> [很长的可选说明]', '/cmd <甲｜乙>'],
    ['/cmd <甲|乙> / 别名', '/cmd <甲|乙>'],
    ['/cmd <甲/乙> [<可选|枚举>] [详情]', '/cmd <甲/乙>'],
    ['/cmd <甲|乙> [缺损)', '/cmd <甲|乙>'],
    ['/cmd <甲|乙', '/cmd'],
    ['/cmd [<甲]乙>', '/cmd'],
  ]) {
    const html = render({ menuCommands: [{ cmd: '/cmd', usage }] });
    const escaped = expected.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    assert.ok(html.includes(`data-mkt-copy-cmd="${escaped}"`), usage);
    assert.ok(html.includes(`>${escaped}</strong>`), usage);
  }
});

test('商店详情：枚举参数内的分隔符不截断指令，过长或括号残缺时显示与复制都安全回退', () => {
  const render = detailHarness();
  for (const [usage, expected] of [
    ['拼酒 [微醺|狂饮|地狱] [赌注] / 拼酒 @某人 [赌注]', '拼酒'],
    ['拼酒 [微醺|地狱] | 别名', '拼酒 [微醺|地狱]'],
    ['拼酒 [甲｜乙/丙]（说明）', '拼酒 [甲｜乙/丙]'],
    ['拼酒 [甲（乙|丙）/丁]｜别名', '拼酒 [甲（乙|丙）/丁]'],
    ['拼酒 [甲(乙 / 丙)]/别名', '拼酒 [甲(乙 / 丙)]'],
    ['拼酒 @玩家 [甲|[乙|丙]] [很长的可选参数]', '拼酒 @玩家'],
    ['拼酒 [甲|乙', '拼酒'],
    ['拼酒 @玩家 [甲|乙', '拼酒 @玩家'],
    ['拼酒 @玩家 [甲（乙]', '拼酒 @玩家'],
    ['拼酒 [甲(乙] | 别名', '拼酒'],
    ['拼酒 [甲]乙] / 别名', '拼酒'],
  ]) {
    const html = render({ menuCommands: [{ cmd: '拼酒', usage }] });
    assert.ok(html.includes(`data-mkt-copy-cmd="${expected}" title="${usage}"`), usage);
    assert.ok(html.includes(`>${expected}</strong>`), usage);
  }
});

test('商店详情：纯图与图文气泡、独立截图和指令共存，拒绝非法图片并转义所有字段', () => {
  const render = detailHarness();
  const unsafe = ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'http://cdn.invalid/p.jpg', '../p.png', 'https://cdn.invalid/" onerror="oops'];
  const html = render({
    icon: 'https://cdn.invalid/icon.png',
    menuCommands: Array.from({ length: 7 }, (_, i) => ({ cmd: '玩"<' + i, usage: '玩"<' + i + ' <玩家>', desc: '<b>详情</b>' })),
    previewChat: [
      { role: 'system', text: '不应出现' }, ...unsafe.map((image) => ({ role: 'bot', image })),
      { role: 'user', sender: '管理员<&', text: '开局\n第二行', image: unsafe[0] },
      { role: 'bot', image: 'https://cdn.invalid/card.webp?a=1&b=2' },
      { role: 'bot', sender: '裁判', text: '<script>结算</script>', image: 'https://cdn.invalid/result.png' },
      ...Array.from({ length: 5 }, (_, i) => ({ role: 'user', text: '消息' + i })),
    ],
    screenshots: [...unsafe, 'https://cdn.invalid/panel.png?a=1&b=2'],
  });
  assert.equal(html.match(/market-pv-bubble/g).length, 6);
  assert.equal(html.match(/market-pv-chat-img/g).length, 2);
  assert.equal(html.match(/&lt;b&gt;详情/g).length, 5);
  assert.match(html, /market-custom-icon-img.*icon\.png/);
  assert.match(html, /data-mkt-copy-cmd="玩&quot;&lt;0 &lt;玩家&gt;"/);
  assert.match(html, /is-user.*管理员&lt;&amp;.*开局\n第二行/);
  assert.match(html, /is-bot.*哈基米.*market-pv-msg"><img class="market-pv-chat-img" loading="lazy".*card\.webp\?a=1&amp;b=2/);
  assert.match(html, /裁判.*&lt;script&gt;结算&lt;\/script&gt;<img.*result\.png/);
  assert.match(html, /群友.*消息2/);
  assert.match(html, /market-preview-card is-chat[\s\S]*market-preview-shot.*panel\.png\?a=1&amp;b=2.*loading="lazy"[\s\S]*控制台挂载与能力概览/);
  assert.doesNotMatch(html, /不应出现|消息3|<script>|<b>详情|onerror|javascript:|data:image|http:|已响应/);
});

test('商店图片：只接受限定的本地预览接口，鉴权读取并复用请求，图标加载失败回退 SVG', async () => {
  const render = detailHarness();
  const { ctx, listeners } = render;
  const url = '/api/extensions/market/preview-image?source=installed&id=demo&key=' + 'a'.repeat(64);
  const external = 'https://cdn.invalid/online.jpg';
  const html = render({
    icon: url, screenshots: [url, url + '&extra=1', '/api/status', '//cdn.invalid/file.png', external],
    previewChat: [{ role: 'bot', image: url }, { role: 'user', image: '../image.png' }],
  }, true, { allowRemoteImages: false });
  assert.equal(html.match(/data-mkt-preview=/g).length, 3);
  assert.match(html, /market-pv-chat-img.*source=installed&amp;id=demo&amp;key=/);
  assert.doesNotMatch(html, /src="\/api|cdn\.invalid|已响应|extra=1|\.{2}\/image/);
  assert.equal(ctx.renderMarketIconInner({ icon: external }, { svg: '<svg/>' }), '<svg/>');
  const iconHtml = ctx.renderMarketIconInner({ icon: url }, { svg: '<svg/>' });
  assert.match(iconHtml, /market-custom-icon-img.*><svg\/>$/);
  let removed = false;
  listeners.get('error')({ target: { matches: (selector) => selector === 'img.market-custom-icon-img', remove() { removed = true; } } });
  assert.equal(removed, true);

  const images = [url, url, '/api/status'].map((value) => ({ dataset: { mktPreview: value }, isConnected: true }));
  const requests = [];
  const dataUrl = 'data:image/png;base64,AAAA';
  ctx.__catFetchChunkedImageDataUrl = async (src) => { requests.push(src); return { ok: true, dataUrl }; };
  ctx.__catLoadMarketImages({ querySelectorAll: () => images });
  images[1].isConnected = false;
  await flush();
  assert.deepEqual(requests, [url]);
  assert.equal(images[0].src, dataUrl);
  assert.equal(images[1].src, undefined);
  assert.equal(images[2].src, undefined);
});

test('商店详情：仅截图时不虚构对话，旧索引保留描述提取与面板、自动兜底', () => {
  const render = detailHarness();
  const shots = render({ screenshots: Array.from({ length: 5 }, (_, i) => `https://cdn.invalid/${i}.png`) });
  assert.equal(shots.match(/market-preview-shot/g).length, 4);
  assert.match(shots, /控制台挂载与能力概览/);
  assert.doesNotMatch(shots, /market-pv-bubble|已响应/);
  for (const [description, cmd] of [['使用 /ping', '/ping'], ['使用 .roll', '.roll'], ['发送「签到」', '签到']]) {
    const html = render({ description });
    assert.ok(html.includes(`data-mkt-copy-cmd="${cmd}"`));
    assert.ok(html.includes(`已响应「演示」：${description}`));
    assert.doesNotMatch(html, /@哈基米 \/ping|常用指令/);
  }
  const legacy = render({ capsuleLabel: '工具箱', icon: 'data:image/png;base64,AAAA', previewChat: [{ role: 'user', image: 'http://cdn.invalid/a' }] });
  assert.match(legacy, /侧边栏直达/);
  assert.match(legacy, /开启「演示」试试看/);
  assert.doesNotMatch(legacy, /market-custom-icon-img|market-pv-chat-img/);
  assert.match(render({}), /后台静默运行/);
});

test('商店详情：气泡图与独立截图支持悬停提示和点击查看大图，Esc 优先关闭灯箱', async () => {
  const listeners = new Map();
  const drawerListeners = new Map();
  const elements = new Map();
  function makeEl(id = '') {
    const elListeners = new Map();
    const classes = new Set();
    const el = {
      id,
      hidden: false,
      dataset: {},
      style: {},
      innerHTML: '',
      textContent: '',
      isConnected: true,
      attributes: new Map(),
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        contains: (n) => classes.has(n),
      },
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      removeAttribute(k) { this.attributes.delete(k); if (k === 'src') delete this.src; },
      addEventListener(type, fn) { elListeners.set(type, fn); if (this.id === 'marketDetailDrawer') drawerListeners.set(type, fn); },
      querySelector(sel) {
        if (sel === '#mktLightboxImg') return this._img;
        if (sel === '#mktLightboxCaption') return this._caption;
        if (sel === '#mktLightboxCloseBtn') return this._closeBtn;
        return null;
      },
      focus() { this.focused = true; },
      _listeners: elListeners,
    };
    if (id) elements.set(id, el);
    return el;
  }
  const mktDetailBody = makeEl('mktDetailBody');
  makeEl('mktDetailTitle');
  makeEl('mktDetailSub');
  const { ctx } = harness();
  ctx.document = {
    body: {
      append(...nodes) {
        for (const n of nodes) {
          if (n?.id) elements.set(n.id, n);
          if (n?.id === 'marketDetailDrawer') {
            const origAdd = n.addEventListener.bind(n);
            n.addEventListener = (type, fn) => { drawerListeners.set(type, fn); origAdd(type, fn); };
          }
        }
      },
      appendChild(node) {
        if (node?.id) elements.set(node.id, node);
        if (node?.id === 'marketImageLightbox') {
          node._img = makeEl('mktLightboxImg');
          node._caption = makeEl('mktLightboxCaption');
          node._closeBtn = makeEl('mktLightboxCloseBtn');
        }
      },
    },
    getElementById: (id) => elements.get(id) ?? null,
    createElement: () => makeEl(''),
    querySelector: () => null,
    addEventListener(type, fn) { listeners.set(type, fn); },
  };
  Object.assign(ctx, { URL, setInterval() {}, setTimeout: (fn) => { fn(); return 1; }, clearTimeout() {}, requestAnimationFrame: (fn) => fn(), esc: (s) => String(s).replaceAll('&', '&amp;') });
  evalConsoleViewInVm('ops-hub', ctx);

  const entry = {
    id: 'demo', name: '演示插件',
    previewChat: [{ role: 'bot', sender: '哈基米', text: '战况图', image: 'https://cdn.invalid/battle.png' }],
    screenshots: ['https://cdn.invalid/panel.png'],
  };
  ctx.marketState = { list: [entry], localExtensions: [], sourceInfo: {} };
  ctx.__catOpenMarketDetailDrawer('demo');
  const html = mktDetailBody.innerHTML;
  assert.match(html, /class="market-pv-chat-img"[\s\S]*data-mkt-zoomable="1" title="点击查看大图"/);
  assert.match(html, /class="market-preview-shot" data-mkt-zoomable="1" title="点击查看大图"/);

  const bubbleImg = {
    tagName: 'IMG',
    src: 'https://cdn.invalid/battle.png',
    alt: '哈基米发送的图片',
    isConnected: true,
    focus() { this.focused = true; },
    closest: (sel) => (sel === '[data-mkt-zoomable]' ? bubbleImg : null),
  };
  drawerListeners.get('click')({ target: bubbleImg });
  await flush();
  const lightbox = elements.get('marketImageLightbox');
  assert.ok(lightbox && !lightbox.hidden);
  assert.equal(lightbox._img.src, 'https://cdn.invalid/battle.png');
  assert.equal(lightbox._caption.textContent, '哈基米发送的图片');

  const drawer = elements.get('marketDetailDrawer');
  listeners.get('keydown')({ key: 'Escape' });
  assert.equal(lightbox.hidden, true);
  assert.equal(drawer.hidden, false);
  assert.equal(bubbleImg.focused, true);

  const badImg = { tagName: 'IMG', src: 'javascript:alert(1)', alt: 'bad', closest: (sel) => (sel === '[data-mkt-zoomable]' ? badImg : null) };
  drawerListeners.get('click')({ target: badImg });
  await flush();
  assert.equal(lightbox.hidden, true);

  const shotCard = {
    tagName: 'DIV',
    querySelector: (sel) => (sel === 'img' ? { src: 'https://cdn.invalid/panel.png', alt: '演示插件 预览 1' } : null),
    closest: (sel) => (sel === '[data-mkt-zoomable]' ? shotCard : null),
  };
  drawerListeners.get('click')({ target: shotCard });
  await flush();
  assert.equal(lightbox.hidden, false);
  assert.equal(lightbox._img.src, 'https://cdn.invalid/panel.png');

  lightbox._listeners.get('click')({ target: lightbox._img });
  assert.equal(lightbox.hidden, true);

  // Tab 焦点锁定在灯箱关闭按钮内
  drawerListeners.get('click')({ target: shotCard });
  await flush();
  lightbox._closeBtn.focused = false;
  let tabPrevented = false;
  listeners.get('keydown')({ key: 'Tab', preventDefault() { tabPrevented = true; } });
  assert.equal(tabPrevented, true);
  assert.equal(lightbox._closeBtn.focused, true);
  listeners.get('keydown')({ key: 'Escape' });
  assert.equal(lightbox.hidden, true);

  // 等待已开始的本地图片加载完成后打开灯箱；加载期间关闭详情则放弃打开
  const localUrl = '/api/extensions/market/preview-image?source=installed&id=demo&key=' + 'b'.repeat(64);
  const dataUrl = 'data:image/png;base64,BBBB';
  let resolveFetch;
  ctx.__catFetchChunkedImageDataUrl = () => new Promise((r) => { resolveFetch = r; });
  const localImg = { tagName: 'IMG', dataset: { mktPreview: localUrl }, alt: '本地预览', isConnected: true };
  localImg.closest = (sel) => (sel === '[data-mkt-zoomable]' ? localImg : null);
  ctx.__catLoadMarketImages({ querySelectorAll: () => [localImg] });
  assert.equal(localImg.dataset.mktPreview, undefined);
  drawerListeners.get('click')({ target: localImg });
  resolveFetch({ ok: true, dataUrl });
  await flush();
  assert.equal(lightbox.hidden, false);
  assert.equal(lightbox._img.src, dataUrl);
  listeners.get('keydown')({ key: 'Escape' });
  assert.equal(lightbox.hidden, true);

  // 详情在本地图片加载期间被关闭，加载完成后不应再弹出灯箱
  let resolveSlow;
  ctx.__catFetchChunkedImageDataUrl = () => new Promise((r) => { resolveSlow = r; });
  const slowImg = { tagName: 'IMG', dataset: { mktPreview: localUrl }, alt: '慢图', isConnected: true };
  slowImg.closest = (sel) => (sel === '[data-mkt-zoomable]' ? slowImg : null);
  drawerListeners.get('click')({ target: slowImg });
  listeners.get('keydown')({ key: 'Escape' });
  assert.equal(drawer.hidden, true);
  resolveSlow({ ok: true, dataUrl });
  await flush();
  assert.equal(lightbox.hidden, true);

  // 失败的本地预览图恢复 data-mkt-preview，再次点击可重试打开；离开市场页时取消在途打开
  let retryCalls = 0;
  ctx.__catFetchChunkedImageDataUrl = async () => (++retryCalls === 1 ? { ok: false } : { ok: true, dataUrl });
  ctx.__catOpenMarketDetailDrawer('demo');
  const retryImg = { tagName: 'IMG', dataset: { mktPreview: localUrl }, alt: '可重试图', isConnected: true };
  retryImg.closest = (sel) => (sel === '[data-mkt-zoomable]' ? retryImg : null);
  drawerListeners.get('click')({ target: retryImg });
  await flush();
  assert.equal(lightbox.hidden, true);
  assert.equal(retryImg.dataset.mktPreview, localUrl);
  drawerListeners.get('click')({ target: retryImg });
  await flush();
  assert.equal(lightbox.hidden, false);
  assert.equal(lightbox._img.src, dataUrl);
  ctx.__catCloseMarketLightbox();
  assert.equal(lightbox.hidden, true);

  let resolveNav;
  ctx.__catFetchChunkedImageDataUrl = () => new Promise((r) => { resolveNav = r; });
  const navImg = { tagName: 'IMG', dataset: { mktPreview: localUrl }, alt: '切页图', isConnected: true };
  navImg.closest = (sel) => (sel === '[data-mkt-zoomable]' ? navImg : null);
  drawerListeners.get('click')({ target: navImg });
  ctx.__catCloseMarketLightbox();
  resolveNav({ ok: true, dataUrl });
  await flush();
  assert.equal(lightbox.hidden, true);
});

test('并发打开、启动同步只读一次；强制刷新后旧结果与过期错误均不覆盖新视图', async () => {
  const { ctx, calls, tick } = harness();
  const opening = ctx.openExtensionMarket();
  tick(500);
  const normal = ctx.refreshExtensionMarket();
  assert.equal(calls.length, 1);
  const forced = ctx.refreshExtensionMarket({ force: true });
  const joined = ctx.refreshExtensionMarket({ force: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, '/api/extensions/market/list?force=1');
  calls[1].resolve(list('new'));
  await Promise.all([forced, joined]);
  calls[0].resolve(list('old'));
  await Promise.all([normal, opening]);
  assert.deepEqual([...ctx.__installedExtensionsMap.keys()], ['new']);
  assert.equal(ctx.marketState.list[0].id, 'new');

  const late = ctx.refreshExtensionMarket();
  const latest = ctx.refreshExtensionMarket({ force: true });
  calls[2].reject(new Error('旧请求超时'));
  await late;
  assert.equal(ctx.marketLoadError, '');
  calls[3].reject(new Error('无法读取索引'));
  await latest;
  assert.equal(ctx.marketLoadError, '无法读取索引');
  const retried = ctx.refreshExtensionMarket();
  calls[4].resolve(list('retried'));
  await retried;
  assert.equal(ctx.marketLoadError, '');
  assert.equal(ctx.marketState.list[0].id, 'retried');
});

test('过期缓存只标识来源，不循环发请求；手动刷新后清除提示并兼容旧后端', async () => {
  const { ctx, elements, calls, refresh } = harness();
  const pill = elements.marketSourcePill;
  const opening = ctx.openExtensionMarket();
  calls[0].resolve({ ...list('cached'), sourceInfo: { sourceMode: 'gitee', stale: true, refreshing: true } });
  await opening;
  assert.equal(pill.textContent, 'Gitee 镜像源 · 缓存已过期');
  assert.match(pill.title, /已请求后台更新.*刷新索引/);
  assert.equal(calls.length, 1);

  refresh();
  assert.equal(calls[1].url, '/api/extensions/market/list?force=1');
  calls[1].resolve({ ...list('fresh'), sourceInfo: { sourceMode: 'gitee' } });
  await flush();
  assert.equal(pill.textContent, 'Gitee 镜像源');
  assert.equal(pill.title, '');
  assert.equal(calls.length, 2);
});

test('一键更新的部分失败响应仍刷新状态，并阻止失效的引导和列表回写', async () => {
  const { ctx, calls, notifications, updateAll } = harness();
  const oldList = ctx.refreshExtensionMarket({ force: true });
  const guide = ctx.fetchExtensionSetupGuide('a');
  ctx.extGuideCache.set('b', { guide: 'unchanged' });
  const batch = updateAll();
  assert.equal(calls[2].url, '/api/extensions/market/update-all');
  calls[2].resolve({
    ...list('a'), ok: false, message: '更新 1 个，失败 1 个',
    updated: [{ id: 'a' }], failed: [{ id: 'b', message: '加载失败，已回滚' }], skipped: [],
  });
  await flush();
  assert.equal(calls[3].url, '/api/extensions/market/list');
  calls[3].resolve(list('a'));
  await batch;
  calls[0].resolve(list('obsolete'));
  calls[1].resolve({ ok: true, guide: 'stale' });
  await Promise.all([oldList, guide]);
  assert.equal(ctx.marketState.list[0].id, 'a');
  assert.equal(ctx.extGuideCache.has('a'), false);
  assert.equal(ctx.extGuideCache.get('b').guide, 'unchanged');
  assert.match(notifications[0], /更新 1 个，失败 1 个.*b.*已回滚/);
});

test('权限确认覆盖整个安装锁；阶段之间暂停轮询，取消时不再提交', async () => {
  const { ctx, calls, elements, pending, updateAll } = harness();
  const answer = Promise.withResolvers();
  ctx.uiConfirm = () => answer.promise;
  const install = ctx.installMarketExtension('a');
  assert.equal(calls[0].body.confirmCapabilities, false);
  calls[0].resolve({ needConfirm: true, approvalId: 'fixture-id', name: 'a', version: '1.0.0', capabilityDetails: [] });
  await flush();
  assert.equal(pending(350).length, 0);
  assert.equal(elements.marketProgressWrap.hidden, true);
  await updateAll();
  assert.equal(calls.length, 1);
  answer.resolve(true);
  await flush();
  assert.equal(calls[1].body.confirmCapabilities, true);
  assert.equal(calls[1].body.approvalId, 'fixture-id');
  assert.equal(pending(350).length, 1);
  calls[1].resolve({ ok: true });
  await flush();
  assert.equal(pending(350).length, 0);
  calls[2].resolve(list('a'));
  await install;
  ctx.uiConfirm = () => false;
  const cancelled = ctx.installMarketExtension('b');
  calls[3].resolve({ needConfirm: true, name: 'b', capabilityDetails: [] });
  await cancelled;
  assert.equal(calls.length, 4);
  assert.equal(ctx.marketBusy, false);
});

test('安装状态在无 CSS.escape 环境仍可更新；重复点击不会清除进行中的状态', async () => {
  const { ctx, calls } = harness();
  const progress = [];
  const button = { classList: { toggle: (name, value) => progress.push([name, value]) }, setAttribute: (name, value) => progress.push([name, value]) };
  const id = 'fixture-plugin';
  ctx.document.querySelectorAll = selector => {
    assert.equal(selector, '[data-mkt-install="fixture-plugin"]');
    return [button];
  };
  const installing = ctx.installMarketExtension(id);
  await ctx.installMarketExtension(id);
  assert.equal(calls.length, 1);
  assert.deepEqual(progress, [['is-installing', true], ['aria-busy', 'true']]);
  calls[0].resolve({ ok: false, error: '模拟失败' });
  await installing;
  assert.deepEqual(progress.slice(-2), [['is-installing', false], ['aria-busy', 'false']]);
});

test('等待卸载确认时不重复弹窗，也不能同时开始批量更新', async () => {
  const { ctx, calls, updateAll } = harness();
  let prompts = 0;
  const answer = Promise.withResolvers();
  ctx.uiConfirm = () => { prompts++; return answer.promise; };
  const remove = ctx.uninstallMarketExtension('a', { purge: true });
  const duplicate = ctx.uninstallMarketExtension('a');
  await updateAll();
  assert.equal(prompts, 1);
  assert.equal(calls.length, 0);
  answer.resolve(true);
  await flush();
  assert.equal(calls[0].url, '/api/extensions/market/remove');
  assert.equal(calls[0].body.purge, true);
  calls[0].resolve({ ok: false, error: '卸载失败' });
  await Promise.all([remove, duplicate]);
  assert.equal(ctx.marketBusy, false);
});

test('慢进度请求不重叠；网络异常可恢复，旧任务尾包不会覆盖下一任务', async () => {
  const { calls, ctx, elements, tick, pending, notifications, updateAll } = harness();
  const install = ctx.installMarketExtension('a');
  const oldTick = tick(350);
  assert.equal(calls[1].url, '/api/extensions/market/progress');
  assert.equal(pending(350).length, 0);
  calls[0].reject(new Error('安装网络异常'));
  await install;
  assert.match(notifications[0], /安装网络异常/);
  assert.equal(elements.marketProgressWrap.hidden, true);
  assert.equal(elements.marketUpdateAllBtn.disabled, false);

  const batch = updateAll();
  assert.equal(elements.marketProgressPct.textContent, '0%');
  const failedPoll = tick(350);
  calls[3].reject(new Error('暂时离线'));
  await failedPoll;
  const nextPoll = tick(350);
  calls[4].resolve({ progress: { id: 'b', stage: 'start' } });
  await nextPoll;
  calls[1].resolve({ progress: { id: 'a', stage: 'index' } });
  await oldTick;
  assert.equal(elements.marketProgressPct.textContent, '92%');
  assert.match(elements.marketProgressText.textContent, /^b /);
  assert.equal(pending(350).length, 1);
  calls[2].resolve({ ok: true, updated: [] });
  await flush();
  calls[5].resolve(list('b'));
  await batch;
  assert.equal(pending(350).length, 0);
  assert.equal(elements.marketProgressWrap.hidden, true);
});

test('已安装页按 P95 展示诊断，手动刷新仅读取本地统计', async () => {
  const { ctx, calls } = harness();
  ctx.esc = s => String(s).replaceAll('<', '&lt;');
  const diagnostics = { state: 'ready', pending: 0, timeouts: 2, failures: 0, recoveries: 1,
    plugins: [{ id: 'quick', count: 3, errors: 0, p50: 1, p95: 2 },
      { id: '<slow>', count: 5, errors: 1, p50: 20, p95: 90 }] };
  diagnostics.hosts = [
    { name: 'shared', state: 'ready', pid: 12, pending: 0, timeouts: 0, recoveries: 0 },
    { name: 'fluidsynth-composer', state: 'ready', pid: 13, pending: 1, timeouts: 2, recoveries: 1,
      resources: { rss: 10485760, cpuMs: 35 } },
  ];
  const chatDiagnostics = { queued: 4, active: 1, completed: 8, dropped: 2, timeouts: 1, errors: 0,
    stages: [{ name: 'onMessage', count: 11, p50: 0.4, p95: 2.5 }] };
  const hookDiagnostics = [{ id:'<hook>', hookHealth:{stages:[{ name:'onBeforeWake', count:10, p50:3, p95:77 }],
    slowCount:3, timeouts:2, slowRetryAt:Date.now()+60000} }];
  ctx.marketState = { list: [], stats: { diagnostics, chatDiagnostics, hookDiagnostics } };
  const button = {};
  const panelInstalled = { querySelector: selector => selector === '[data-refresh-diagnostics]' ? button : null, querySelectorAll: () => [] };
  ctx.renderMarketInstalledPanel({ panelInstalled });
  assert.match(panelInstalled.innerHTML, /&lt;hook>/);
  assert.match(panelInstalled.innerHTML, /唤醒前 3 \/ 77/);
  assert.match(panelInstalled.innerHTML, /后台冷却剩余/);
  assert.match(panelInstalled.innerHTML, /宿主超时 2/);
  assert.match(panelInstalled.innerHTML, /共享宿主.*编曲工坊.*10.0 MiB · CPU 35 ms/s);
  assert.match(panelInstalled.innerHTML, /消息 0.4 \/ 2.5/);
  assert.match(panelInstalled.innerHTML, /后台观察.*等待 4.*丢弃 2/);
  assert.match(panelInstalled.innerHTML, /&lt;slow>.*quick/s);
  const task = button.onclick();
  assert.equal(calls[0].url, '/api/extensions');
  calls[0].resolve({ ok: true, stats: { diagnostics: { ...diagnostics, state: 'recovering' } } });
  await task;
  assert.match(panelInstalled.innerHTML, /恢复中/);
  assert.equal(button.disabled, false);
  assert.equal(ctx.renderPluginDiagnostics({}), '');
});

test('本地安装经历覆盖确认与权限确认时复用 approvalId，完成后高亮切入已安装页；本地卸载传递 allowLocal', async () => {
  const { ctx, calls, notifications } = harness();
  const confirms = [];
  ctx.uiConfirm = async (msg) => {
    confirms.push(msg);
    return true;
  };
  const task = ctx.installLocalExtension({ localPath: './fixtures/my-local-mod' });
  assert.equal(calls[0].url, '/api/extensions/market/install-local');
  assert.equal(calls[0].body.localPath, './fixtures/my-local-mod');
  assert.equal(calls[0].body.overwrite, false);
  assert.equal(calls[0].body.confirmCapabilities, false);

  calls[0].resolve({
    ok: false,
    needOverwrite: true,
    approvalId: 'local-stage-1',
    id: 'my-local-mod',
    message: '本地已存在扩展「my-local-mod」',
  });
  await flush();
  assert.equal(confirms.length, 1);
  assert.equal(calls[1].url, '/api/extensions/market/install-local');
  assert.equal(calls[1].body.approvalId, 'local-stage-1');
  assert.equal(calls[1].body.overwrite, true);
  assert.equal(calls[1].body.localPath, undefined);

  calls[1].resolve({
    ok: false,
    needConfirm: true,
    approvalId: 'local-stage-1',
    id: 'my-local-mod',
    name: '本地好插件',
    version: '1.0.0',
    capabilityDetails: [{ label: '网络请求', description: '允许访问外部接口' }],
    undeclaredCapabilities: ['network'],
  });
  await flush();
  assert.equal(confirms.length, 2);
  assert.match(confirms[1], /静态扫描自动识别并补齐/);
  assert.equal(calls[2].body.approvalId, 'local-stage-1');
  assert.equal(calls[2].body.overwrite, true);
  assert.equal(calls[2].body.confirmCapabilities, true);

  calls[2].resolve({
    ok: true,
    id: 'my-local-mod',
    message: '本地插件安装成功',
    extensions: [{ id: 'my-local-mod', source: 'local' }],
  });
  await flush();
  assert.equal(calls[3].url, '/api/extensions/market/list');
  calls[3].resolve(list('my-local-mod'));
  await task;
  assert.equal(ctx.marketTab, 'installed');
  assert.equal(ctx.marketHighlightPluginId, 'my-local-mod');
  assert.match(notifications.at(-1), /本地插件安装成功/);

  const rmTask = ctx.uninstallMarketExtension('my-local-mod', { allowLocal: true });
  await flush();
  assert.equal(calls[4].url, '/api/extensions/market/remove');
  assert.equal(calls[4].body.allowLocal, true);
  calls[4].resolve({ ok: true, id: 'my-local-mod', message: '已卸载本地扩展' });
  await flush();
  calls[5].resolve(list('other'));
  await rmTask;
});

test('MOD 发布提交遇到远端同版本冲突时自动引导递增版本号并重试成功', async () => {
  const { ctx, calls, elements, notifications } = harness();
  ctx.esc = (s) => String(s);
  elements.modPubPluginSelect = { value: 'hello-mod' };
  elements.modPubVersion = { value: '1.0.0' };
  elements.modPubMode = { value: 'pr' };
  elements.modPubRepo = { value: 'LeisureLake/agy-hakimipara' };
  elements.modPubResultBox = { hidden: true, querySelector: () => null };
  ctx.uiConfirm = async () => true;

  const pubTask = ctx.submitModToGithub({ allowVersionBumpPrompt: true });
  assert.equal(calls[0].url, '/api/extensions/market/publish-github');
  assert.equal(calls[0].body.id, 'hello-mod');
  assert.equal(calls[0].body.patch.version, '1.0.0');

  calls[0].resolve({
    ok: false,
    status: 409,
    needVersionBump: true,
    suggestedVersion: '1.0.1',
    error: '远端已存在 hello-mod v1.0.0',
  });
  await flush();
  assert.equal(elements.modPubVersion.value, '1.0.1');
  assert.equal(calls[1].url, '/api/extensions/market/publish-github');
  assert.equal(calls[1].body.patch.version, '1.0.1');

  calls[1].resolve({
    ok: true,
    mode: 'pr',
    id: 'hello-mod',
    version: '1.0.1',
    prNumber: 92,
    prUrl: '#pr-92',
    message: '已成功发起 PR #92',
    extensions: [{ id: 'hello-mod', version: '1.0.1' }],
  });
  await flush();
  assert.equal(calls[2].url, '/api/extensions/market/list');
  calls[2].resolve(list('hello-mod'));
  await flush();
  assert.equal(calls[3].url, '/api/extensions/market/publish-inspect');
  calls[3].resolve({ ok: true, zipFileName: 'hello-mod-v1.0.1.zip', audit: { ok: true, errors: [] }, registryEntry: { id: 'hello-mod', version: '1.0.1' } });
  await pubTask;
  assert.match(notifications.at(-1), /PR #92/);
  assert.equal(elements.modPubResultBox.hidden, false);
});

