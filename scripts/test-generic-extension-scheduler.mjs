import { startBridgeTransportLaunchers } from '../src/bridge/bootstrap-fs-and-lock.js';
import test from 'node:test';
import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExtensionManager } from '../src/extensions-loader.js';
import {
  MAX_SCHEDULED_EXTENSIONS,
  normalizeSchedulerSettings,
  scheduledTextAllowlist,
  sanitizeTickDeliveries,
} from '../src/extensions/scheduled-text-policy.js';
import { createExtensionScheduler } from '../src/extensions/scheduler.js';
import { createExtensionsAndStickersRoutes } from '../src/routes/extensions-and-stickers.js';
import vm from 'node:vm';

test('tick authorizations are strict, bounded and text-only', () => {
  const cfg = (enabled, allowedExtensions) => ({ extensions: { scheduler: { enabled, allowedExtensions } } });
  assert.deepEqual(scheduledTextAllowlist(cfg('true', ['safe-plugin'])), []);
  assert.deepEqual(scheduledTextAllowlist(cfg(true, 'safe-plugin')), []);
  assert.deepEqual(scheduledTextAllowlist(cfg(true, ['safe-plugin', 'safe-plugin', '*'])), ['safe-plugin']);
  for (const item of [{ target: 'qq:group:123', text: 'drop' }, { text: 'drop', imagePath: '/demo.png' }, { extraPrompt: 'drop' }]) {
    assert.deepEqual(sanitizeTickDeliveries([item]), []);
  }
  assert.deepEqual(sanitizeTickDeliveries([{ text: ' hello\nworld\u202E ' }, { text: 'drop' }]), [
    { target: 'owner_private', text: 'hello world' },
  ]);
  assert.equal(sanitizeTickDeliveries([{ text: 'a'.repeat(600) }])[0].text.length, 500);
});

test('both real extension-loader modes honor per-extension opt-in and drop wakes before delivery', async () => {
  for (const sandbox of [true, false]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tick-text-'));
    const extensionsDir = path.join(dir, 'extensions');
    fs.mkdirSync(extensionsDir);
    for (const id of ['allow-tick', 'deny-tick']) {
      fs.writeFileSync(path.join(extensionsDir, id + '.mjs'), `
        export default { id: '${id}', name: '${id}', hooks: { onTick: ctx => ({
          wakes: [{ extraPrompt: 'not forwarded' }],
          deliveries: [{ text: ctx.ownerQQ ? 'unexpected owner ID' : '${id}' }, { text: 'not forwarded' }],
        }) }};
      `);
    }
    const manager = createExtensionManager({ extensionsDir, stateDir: dir, sandbox });
    try {
      await manager.init();
      assert.equal(await manager.hasHook('onTick'), false);
      assert.deepEqual(await manager.runHook('onTick', {}), { deliveries: [] });
      const checked = await manager.runHook('onTick', {}, { tickAllowlist: ['allow-tick'] });
      assert.deepEqual(checked, { deliveries: [{ extensionId: 'allow-tick', target: 'owner_private', text: 'allow-tick' }] });
      assert.equal(manager.list().find(item => item.id === 'deny-tick').hitCount || 0, 0);
    } finally {
      await manager.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  }
});

test('scheduler validates a fresh recipient at queued dispatch and bounds attempts globally', async () => {
  const cfg = { ownerQQ: '10001', extensions: { scheduler: { enabled: false, allowedExtensions: ['allow-a', 'allow-b'] } } };
  const social = { paused: false };
  let enabled = true;
  let sent = 0;
  let invoked = 0;
  let nowMs = Date.now();
  let mutation = null;
  const delivered = [];
  const candidates = [{ extensionId: 'allow-a', text: 'safe-a [CQ:face,id=7]' }, { extensionId: 'allow-b', text: 'safe-b' }];
  const scheduler = createExtensionScheduler({
    extensionManager: {
      hasHook: async () => true,
      canRunTick: () => enabled,
      runHook: async (_name, ctx, grant) => {
        invoked++;
        assert.deepEqual(Object.keys(ctx).sort(), ['minuteKey', 'nowMs']);
        assert.deepEqual(grant.tickAllowlist, ['allow-a', 'allow-b']);
        return { deliveries: candidates, wakes: [{ extraPrompt: 'ignore' }] };
      },
    },
    getCfg: () => cfg,
    getSocialV2: () => social,
    isOwnerQqSessionKey: key => key === 'qq:private:' + cfg.ownerQQ,
    allowed: () => !cfg.denied,
    isSessionAllowedInCurrentMode: () => true,
    hasKnownTokenFragment: text => text === 'private-token',
    nowFn: () => nowMs,
    sendToQQ: async (key, raw, opts) => {
      assert.equal(raw, '');
      assert.equal(opts.segments.length, 1);
      assert.equal(opts.segments[0].type, 'text');
      const text = opts.segments[0].data.text;
      if (mutation) mutation();
      if (!opts.checkCurrentTarget()) return false;
      sent++;
      delivered.push({ key, text });
      return true;
    },
  });
  assert.equal(await scheduler.runTick(), 0);
  assert.equal(invoked, 0);
  cfg.extensions.scheduler.enabled = true;
  cfg.denied = true;
  assert.equal(await scheduler.runTick(), 0);
  assert.equal(invoked, 0);
  cfg.denied = false;

  mutation = () => { cfg.ownerQQ = '20002'; };
  assert.equal(await scheduler.runTick(), 0, 'a recipient change before actual transport drops output');
  assert.equal(sent, 0);
  mutation = null;
  nowMs += 3600_001;
  assert.equal(await scheduler.runTick(), 2);
  assert.equal(await scheduler.runTick(), 0, 'global hourly limit across two extensions');
  assert.deepEqual(delivered, [{ key: 'qq:private:20002', text: 'safe-a [CQ:face,id=7]' }, { key: 'qq:private:20002', text: 'safe-b' }]);
  nowMs += 3600_001;
  assert.equal(await scheduler.runTick(), 2);
  nowMs += 3600_001;
  assert.equal(await scheduler.runTick(), 1, 'global daily cap counts failed attempts too');
  nowMs += 24 * 3600_000;
  mutation = () => { enabled = false; };
  assert.equal(await scheduler.runTick(), 0, 'disabled extension cannot flush a queued notification');
  social.paused = true;
  const previous = invoked;
  assert.equal(await scheduler.runTick(), 0);
  assert.equal(invoked, previous);
});


test('transport bootstrap preserves launcher gates and reverse websocket behavior', async () => {
  const calls = [];
  const logs = [];
  const launcher = (name) => ({ start: async opts => { calls.push([name, opts]); } });
  const args = {
    bot: { connect: async () => { calls.push(['connect']); throw new Error('mock error'); } },
    onebotLauncher: launcher('qq'),
    wechatLauncher: launcher('wechat'),
    whaleWechatAdapter: { launcher: launcher('whale') },
    log: msg => logs.push(msg),
  };
  startBridgeTransportLaunchers({ ...args, cfg: { onebot: { mode: 'ws-reverse' } } });
  assert.deepEqual(calls, []);
  assert.match(logs[0], /反向 WebSocket/);
  startBridgeTransportLaunchers({
    ...args, cfg: {
      consolePort: 3120,
      onebot: { mode: 'ws' },
      onebotLauncher: { enabled: true, executablePath: 'fake-path' },
      wechat: { enabled: true, autoStart: true, whaleWebhook: { enabled: true, managedLauncher: { autoStart: true } } },
    },
  });
  await Promise.resolve();
  assert.deepEqual(calls, [['qq', { manual: false }], ['wechat', { manual: false }], ['whale', { manual: false, consolePort: 3120 }], ['connect']]);
  assert.match(logs.at(-1), /mock error/);
});

test('normalizeSchedulerSettings strictly validates, deduplicates, and caps allowlist', () => {
  assert.deepEqual(normalizeSchedulerSettings(null), { enabled: false, allowedExtensions: [] });
  assert.deepEqual(normalizeSchedulerSettings({
    enabled: 'true',
    allowedExtensions: ['cat-farm', 'cat-farm', '*', 'Bad_Id', 'a', 'ext-1', 'ext-2', 'ext-3', 'ext-4', 'ext-5', 'ext-6', 'ext-7', 'ext-8'],
  }), {
    enabled: false,
    allowedExtensions: ['cat-farm', 'ext-1', 'ext-2', 'ext-3', 'ext-4', 'ext-5', 'ext-6', 'ext-7'],
  });
  assert.equal(MAX_SCHEDULED_EXTENSIONS, 8);
});

test('admin scheduler routes persist to config.json, preserve market config, block agent calls, and hot-sync scheduler', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-ui-api-'));
  const extensionsDir = path.join(dir, 'extensions');
  fs.mkdirSync(extensionsDir, { recursive: true });
  fs.writeFileSync(path.join(extensionsDir, 'demo-tick.mjs'), `
    export default {
      id: 'demo-tick',
      name: 'Demo Tick',
      hooks: {
        onTick: () => ({ deliveries: [{ text: 'tick-ok' }] }),
      },
    };
  `);
  const configFile = path.join(dir, 'config.json');
  const initialDisk = {
    ownerQQ: '10001',
    extensions: {
      market: { sourceMode: 'github', registryUrl: 'https://example.com/index.json' },
    },
  };
  fs.writeFileSync(configFile, JSON.stringify(initialDisk, null, 2));
  const cfg = structuredClone(initialDisk);
  const readConfigObject = (fp) => (fs.existsSync(fp) ? JSON.parse(fs.readFileSync(fp, 'utf8')) : {});
  const atomicWriteJson = (fp, data) => fs.writeFileSync(fp, JSON.stringify(data, null, 2));

  const manager = createExtensionManager({ extensionsDir, stateDir: dir, sandbox: false });
  await manager.init();
  const sent = [];
  const scheduler = createExtensionScheduler({
    extensionManager: manager,
    getCfg: () => cfg,
    getSocialV2: () => ({ paused: false }),
    isOwnerQqSessionKey: (k) => k === 'qq:private:10001',
    allowed: () => true,
    isSessionAllowedInCurrentMode: () => true,
    hasKnownTokenFragment: () => false,
    sendToQQ: async (k, _t, opts) => { sent.push({ k, text: opts.segments?.[0]?.data?.text }); return true; },
  });
  const handle = createExtensionsAndStickersRoutes({
    extensionManager: manager,
    cfg,
    ROOT: dir,
    readConfigObject,
    atomicWriteJson,
    log: () => {},
  });

  const callRoute = async (method, pathname, body = null, headers = {}) => {
    let status = 200;
    let payload = null;
    const handled = await handle(
      { method, headers },
      {},
      new URL(`http://127.0.0.1:3120${pathname}`),
      {
        readBody: async () => body ?? {},
        sendJson: (data, code = 200) => { payload = data; status = code; },
      },
    );
    return { handled, status, payload };
  };

  try {
    // 1. Agent calls rejected with 403
    const agentGet = await callRoute('GET', '/api/extensions/scheduler', null, { 'x-agent-call': '1' });
    assert.equal(agentGet.status, 403);
    const agentPost = await callRoute('POST', '/api/extensions/scheduler', { id: 'demo-tick', allowed: true }, { 'x-agent-token': 'tok' });
    assert.equal(agentPost.status, 403);

    // 2. GET /api/extensions includes scheduler snapshot
    const listRes = await callRoute('GET', '/api/extensions');
    assert.equal(listRes.status, 200);
    assert.deepEqual(listRes.payload.scheduler, { enabled: false, allowedExtensions: [], maxAllowed: 8 });
    assert.equal(await scheduler.runTick(), 0);

    // 3. Authorize demo-tick -> persists preserving market config & hot-enables scheduler without restart
    const grantRes = await callRoute('POST', '/api/extensions/scheduler', { id: 'demo-tick', allowed: true });
    assert.equal(grantRes.status, 200);
    assert.deepEqual(grantRes.payload.scheduler, { enabled: true, allowedExtensions: ['demo-tick'], maxAllowed: 8 });
    const savedDisk = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    assert.deepEqual(savedDisk.extensions.market, initialDisk.extensions.market);
    assert.deepEqual(savedDisk.extensions.scheduler, { enabled: true, allowedExtensions: ['demo-tick'] });
    assert.equal(await scheduler.runTick(), 1);
    assert.deepEqual(sent, [{ k: 'qq:private:10001', text: 'tick-ok' }]);

    // 4. Master disable preserves allowlist and blocks execution
    const disableRes = await callRoute('POST', '/api/extensions/scheduler', { enabled: false });
    assert.equal(disableRes.status, 200);
    assert.deepEqual(disableRes.payload.scheduler, { enabled: false, allowedExtensions: ['demo-tick'], maxAllowed: 8 });
    assert.equal(await scheduler.runTick(), 0);

    // 5. Revoke single extension removes it from allowlist
    const revokeRes = await callRoute('POST', '/api/extensions/scheduler', { id: 'demo-tick', allowed: false });
    assert.equal(revokeRes.status, 200);
    assert.deepEqual(revokeRes.payload.scheduler, { enabled: false, allowedExtensions: [], maxAllowed: 8 });

    // 6. Validation guards
    assert.equal((await callRoute('POST', '/api/extensions/scheduler', { id: 'BAD!', allowed: true })).status, 400);
    assert.equal((await callRoute('POST', '/api/extensions/scheduler', { id: 'not-installed', allowed: true })).status, 404);
    assert.equal((await callRoute('POST', '/api/extensions/scheduler', {
      allowedExtensions: ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8', 'e9'],
    })).status, 400);
    assert.equal((await callRoute('POST', '/api/extensions/scheduler', {})).status, 400);
  } finally {
    await manager.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('public/views/market.js renders onTick scheduler toggle only for onTick extensions and persists via API', async () => {
  const marketSrc = readConsoleViewSource('market', { includeCompanions: false });
  const apiCalls = [];
  const toasts = [];
  let schedBtnHandler = null;
  let renderedHtml = '';
  const fakeSchedBtn = {
    dataset: { extCapSched: 'demo-tick', schedNext: '1' },
    disabled: false,
    addEventListener(type, fn) { if (type === 'click') schedBtnHandler = fn; },
  };
  const fakePageEl = {
    set innerHTML(val) { renderedHtml = String(val); },
    get innerHTML() { return renderedHtml; },
    querySelector(sel) {
      if (sel === '[data-ext-cap-sched]') return renderedHtml.includes('data-ext-cap-sched=') ? fakeSchedBtn : null;
      return null;
    },
    querySelectorAll: () => [],
  };
  const ctx = {
    document: {
      getElementById: (id) => (id === 'extCapsulePage' ? fakePageEl : null),
      createElement: () => ({ setAttribute() {}, appendChild() {}, addEventListener() {}, style: {}, dataset: {} }),
      querySelector: () => null,
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    esc: (s) => String(s ?? ''),
    cssAttrEsc: (s) => String(s ?? ''),
    renderMarketEmptyState: ({ title }) => `<div>${title}</div>`,
    showConsoleToast: (m) => toasts.push(m),
    uiAlert: async () => {},
    addEventListener: () => {},
    api: async (url, method, body) => {
      apiCalls.push({ url, method, body });
      if (url === '/api/extensions/scheduler' && method === 'POST') {
        return { ok: true, scheduler: { enabled: true, allowedExtensions: ['demo-tick'], maxAllowed: 8 } };
      }
      return { ok: true };
    },
  };
  ctx.window = ctx;
  ctx.currentConsolePage = 'ext:demo-tick';
  vm.runInNewContext(marketSrc, ctx, { filename: 'market.js' });
  const liveApi = ctx.api;
  let finishRead;
  let reads = 0;
  ctx.api = () => new Promise(resolve => { reads++; finishRead = resolve; });
  const pending = Promise.all([ctx.loadExtSched(), ctx.loadExtSched()]);
  await Promise.resolve();
  assert.equal(reads, 1);
  ctx.api = liveApi;

  ctx.syncInstalledExtensionsData({
    scheduler: { enabled: false, allowedExtensions: [], maxAllowed: 8 },
    extensions: [
      { id: 'demo-tick', name: 'Demo Tick', enabled: true, loadFailed: false, hooks: ['onTick'] },
      { id: 'plain-ext', name: 'Plain Ext', enabled: true, loadFailed: false, hooks: ['onMessage'] },
    ],
  });

  // Plain extension without onTick must NOT show scheduler toggle
  ctx.renderExtensionCapsulePage('plain-ext');
  assert.equal(renderedHtml.includes('data-ext-cap-sched'), false);

  // Extension with onTick MUST show toggle and clicking it posts to /api/extensions/scheduler
  ctx.renderExtensionCapsulePage('demo-tick');
  assert.equal(renderedHtml.includes('data-ext-cap-sched="demo-tick"'), true);
  assert.equal(renderedHtml.includes('定时调度未授权'), true);
  assert.equal(typeof schedBtnHandler, 'function');

  await schedBtnHandler({ currentTarget: fakeSchedBtn });
  finishRead({ ok: true, scheduler: { enabled: false } });
  await pending;
  assert.equal(apiCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(apiCalls[0])), {
    url: '/api/extensions/scheduler',
    method: 'POST',
    body: { id: 'demo-tick', allowed: true },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.__extSchedulerState)), { enabled: true, allowedExtensions: ['demo-tick'], maxAllowed: 8 });
  assert.equal(renderedHtml.includes('定时调度已授权'), true);
  assert.ok(toasts.some((t) => t.includes('demo-tick')));
});
