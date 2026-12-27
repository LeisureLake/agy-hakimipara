import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createBuiltinHakimiHeart } from '../src/memory/hakimi-heart-core.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';

let passed = 0;
await test('聊天合并落盘，旧写入不能覆盖关闭操作', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heart-save-'));
  const heart = createBuiltinHakimiHeart({ stateDir });
  try {
    const sessionKey = 'qq:private:10086';
    heart.observeMessage({ sessionKey, text: '下次去拍星空摄影' });
    heart.observeMessage({ sessionKey, text: '明天想吃蛋糕' });
    assert.equal(fs.existsSync(heart.dataFile), false);
    await heart.flush();
    const read = () => JSON.parse(fs.readFileSync(heart.dataFile, 'utf8'));
    assert.equal(Object.keys(read().sessions).length, 1);
    heart.observeMessage({ sessionKey, text: '约好一起摄影' });
    const pending = heart.flush();
    heart.updateConfig({ enabled:false });
    await pending;
    assert.equal(read().config.enabled, false);
  } finally {
    await heart.flush();
    fs.rmSync(stateDir, { recursive:true, force:true, maxRetries:3 });
  }
});
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('=== 内置「哈基米之心 3.0」（免 MOD）行为回归测试 ===');

await test('1. /心 开启一键联动 + 状态/心愿/免打扰/主动静音/清空 指令闭环（零 MOD 依赖）', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bheart-cmd-'));
  try {
    const growthCalls = [];
    const mockGrowth = {
      command: (key, action, item) => growthCalls.push({ key, action, item }),
    };
    const heart = createBuiltinHakimiHeart({ stateDir: tmpDir });
    const sk = 'qq:private:10086';

    // 非主人拦截
    assert.equal(heart.handleCommand({ sessionKey: sk, isOwner: false, kind: 'private', args: '开启' }).handled, false);

    // 主人一键开启：自动联动 growth
    const openRes = heart.handleCommand({ sessionKey: sk, isOwner: true, kind: 'private', args: '开启', growth: mockGrowth });
    assert.equal(openRes.handled, true);
    assert.match(openRes.reply, /一键开启/);
    assert.deepEqual(growthCalls.map((c) => c.action), ['开启', '联动']);
    assert.equal(heart.isSessionEnabled(sk), true);

    // 日常观察记录心愿
    const t0 = Date.parse('2026-12-20T12:00:00+08:00');
    assert.equal(heart.observeMessage({ sessionKey: sk, text: '下次有空一起去拍星空摄影吧', nowMs: t0 }), true);
    const stRes = heart.handleCommand({ sessionKey: sk, isOwner: true, kind: 'private', args: '状态', nowMs: t0 });
    assert.match(stRes.reply, /星空|摄影/);

    // 免打扰与主动静音指令
    const dndRes = heart.handleCommand({ sessionKey: sk, isOwner: true, kind: 'private', args: '免打扰 22-8' });
    assert.match(dndRes.reply, /22:00 - 8:00/);
    const muteRes = heart.handleCommand({ sessionKey: sk, isOwner: true, kind: 'private', args: '关闭主动' });
    assert.match(muteRes.reply, /关闭/);
    assert.equal(heart.getUiSnapshot().config.proactiveMuted, true);
    assert.equal(heart.getUiSnapshot().config.dndStartHour, 22);

    // 清空确认
    const clrRes = heart.handleCommand({ sessionKey: sk, isOwner: true, kind: 'private', args: '清空 确认' });
    assert.match(clrRes.reply, /已清空/);
    assert.equal(heart.isSessionEnabled(sk), false);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('2. 旧 MOD .hakimi-cache/heart-v1.json 自动无损迁移（保留历史手记与心愿）', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bheart-mig-'));
  try {
    const legacyFile = path.join(tmpDir, 'heart-v1.json');
    const sk = 'qq:private:20001';
    const id = createHash('sha256').update(sk).digest('hex').slice(0, 24);
    fs.writeFileSync(legacyFile, JSON.stringify({
      [id]: {
        enabled: true,
        day: '2026-12-20',
        count: 5,
        today: ['摄影'],
        mood: { v: 20, b: 0, at: Date.parse('2026-12-20T20:00:00+08:00') },
        topics: { 摄影: ['2026-12-19', '2026-12-20'] },
        habits: {},
        wishes: ['星空'],
        blocked: [],
        diary: [{ day: '2026-12-19', line: '旧手记：一起看夜景' }],
        events: [],
        sleep: 0,
        dream: '',
        dreamDay: '',
        shareAt: 0,
        hintAt: 0,
      },
    }), 'utf8');

    const heart = createBuiltinHakimiHeart({ stateDir: path.join(tmpDir, 'state'), legacyModDataFile: legacyFile });
    assert.equal(heart.isSessionEnabled(sk), true);
    const snap = heart.getUiSnapshot({ id });
    assert.equal(snap.state.wishes.includes('星空'), true);
    assert.equal(snap.state.diary.some((d) => /旧手记：一起看夜景/.test(d.line)), true, '迁移后旧手记必须完整保留');
    assert.equal(fs.existsSync(heart.dataFile), true, '迁移后应自动落盘 hakimi-heart.json');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('3. onBeforeWake 免打扰与一键静音拦截 + 白天正常注入心智提示词', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bheart-wake-'));
  try {
    const heart = createBuiltinHakimiHeart({ stateDir: tmpDir });
    const sk = 'qq:private:30001';
    const d1 = Date.parse('2026-12-18T12:00:00+08:00');
    const d2 = Date.parse('2026-12-19T12:00:00+08:00');
    heart.handleCommand({ sessionKey: sk, isOwner: true, kind: 'private', args: '开启', nowMs: d1 });
    heart.observeMessage({ sessionKey: sk, text: '今天出去摄影拍了好多照片', nowMs: d1 });
    heart.observeMessage({ sessionKey: sk, text: '明天还想继续摄影拍照', nowMs: d2 });
    heart.updateConfig({ share: true, dndEnabled: true, dndStartHour: 23, dndEndHour: 7, proactiveMuted: false });

    // 深夜免打扰时段拦截
    const night = Date.parse('2026-12-20T23:45:00+08:00');
    const rNight = heart.onBeforeWake({ sessionKey: sk, isOwnerSession: true, reason: 'proactiveCheck', unreadCount: 0, nowMs: night });
    assert.equal(rNight.active, true);
    assert.equal(rNight.extraPrompt, '');

    // 白天正常返回提示词
    const noon = Date.parse('2026-12-21T12:00:00+08:00');
    const rNoon = heart.onBeforeWake({ sessionKey: sk, isOwnerSession: true, reason: 'proactiveCheck', unreadCount: 0, nowMs: noon });
    assert.equal(rNoon.active, true);
    assert.match(rNoon.extraPrompt, /哈基米之心/);

    // 一键静音拦截
    heart.updateConfig({ proactiveMuted: true });
    const rMuted = heart.onBeforeWake({ sessionKey: sk, isOwnerSession: true, reason: 'proactiveCheck', unreadCount: 0, nowMs: noon + 25 * 3600_000 });
    assert.equal(rMuted.extraPrompt, '');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('4. 控制台 /api/hakimi-heart/* 路由闭环与 x-agent-token 403 越权拦截', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bheart-api-'));
  const prev = globalThis.__hakimiBuiltinHeart;
  globalThis.__hakimiBuiltinHeart = createBuiltinHakimiHeart({ stateDir: tmpDir });
  try {
    const handler = createMemoryV2Routes({
      getCfg: () => ({}),
      ROOT: tmpDir,
      STATE_DIR: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      botPermissions: {},
      silenceJudge: {},
      sqliteMemory: {},
      semanticAux: {},
      log: () => {},
    });

    const invoke = async (method, pathname, headers = {}, body = undefined) => {
      let out = null;
      const handled = await handler(
        { method, headers },
        {},
        new URL(`http://127.0.0.1:8787${pathname}`),
        {
          readBody: async () => body,
          sendJson: (payload, code = 200) => { out = { payload, code }; },
        },
      );
      return { handled, out };
    };

    // 沙箱令牌禁止访问
    const denied = await invoke('GET', '/api/hakimi-heart/state', { 'x-agent-token': 'tok' });
    assert.equal(denied.handled, true);
    assert.equal(denied.out.code, 403);

    // 管理员读写闭环
    globalThis.__hakimiBuiltinHeart.handleCommand({ sessionKey: 'qq:private:40001', isOwner: true, kind: 'private', args: '开启' });
    const s1 = await invoke('GET', '/api/hakimi-heart/state');
    assert.equal(s1.out.code, 200);
    assert.equal(s1.out.payload.builtin, true);
    assert.equal(s1.out.payload.activeCount, 1);

    const upd = await invoke('POST', '/api/hakimi-heart/settings', {}, { dndStartHour: 22, dndEndHour: 8, maxProactivePerDay: 2, share: true });
    assert.equal(upd.out.code, 200);
    assert.equal(upd.out.payload.config.dndStartHour, 22);
    assert.equal(upd.out.payload.config.maxProactivePerDay, 2);

    const id = s1.out.payload.id;
    const act = await invoke('POST', '/api/hakimi-heart/action', {}, { id, action: '暂停' });
    assert.equal(act.out.code, 200);
    assert.equal(act.out.payload.changed, true);
    assert.equal(act.out.payload.state.enabled, false);
  } finally {
    globalThis.__hakimiBuiltinHeart = prev;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('5. 无 mods/ 目录时本体仍可独立启动并完整运行哈基米之心 3.0', async () => {
  const { pathToFileURL } = await import('node:url');
  const { PRE_MANIFEST_SYNC_ITEMS, REQUIRED_RUNTIME_FILES, verifyPluginRuntimeFiles } = await import('../src/install-manifest.js');
  const { ITEMS_TO_SYNC, copyTreeSafeSync } = await import('../src/self-updater.js');

  assert.equal(
    REQUIRED_RUNTIME_FILES.some((segs) => segs.join('/') === 'src/memory/hakimi-heart-engine.js'),
    true,
    'REQUIRED_RUNTIME_FILES 必须校验 src/memory/hakimi-heart-engine.js',
  );
  assert.equal(
    REQUIRED_RUNTIME_FILES.some((segs) => segs[0] === 'mods'),
    false,
    '本体运行期清单不得再强依赖 mods/ 目录',
  );
  assert.deepEqual([...PRE_MANIFEST_SYNC_ITEMS, 'package.json', 'plugin.json'], ITEMS_TO_SYNC, '两处同步清单必须保持完全一致');

  const dst = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-nomods-'));
  try {
    for (const rel of ITEMS_TO_SYNC) {
      if (fs.existsSync(rel)) copyTreeSafeSync(rel, path.join(dst, rel));
    }
    // 显式删除 mods/（模拟未下载/未同步 mods 的用户环境）
    try { fs.rmSync(path.join(dst, 'mods'), { recursive: true, force: true }); } catch {}
    assert.equal(fs.existsSync(path.join(dst, 'mods')), false);
    const enginePath = path.join(dst, 'src', 'memory', 'hakimi-heart-engine.js');
    assert.equal(fs.existsSync(enginePath), true, '同步后目标目录必须存在 src/memory/hakimi-heart-engine.js');
    verifyPluginRuntimeFiles(dst, { requireFull: true, includeDeps: false });

    const mod = await import(pathToFileURL(path.join(dst, 'src', 'memory', 'hakimi-heart-core.js')).href);
    const stateDir = path.join(dst, 'state');
    const heart = mod.createBuiltinHakimiHeart({ stateDir });
    const res = heart.handleCommand({ sessionKey: 'qq:private:50001', isOwner: true, kind: 'private', args: '开启' });
    assert.equal(res.handled, true);
    assert.equal(heart.isSessionEnabled('qq:private:50001'), true);

    fs.rmSync(enginePath, { force: true });
    assert.throws(
      () => verifyPluginRuntimeFiles(dst, { requireFull: true, includeDeps: false }),
      /hakimi-heart-engine\.js|不完整/,
      '缺失 src/memory/hakimi-heart-engine.js 时完整性校验必须拒绝放行',
    );
  } finally {
    try { fs.rmSync(dst, { recursive: true, force: true }); } catch {}
  }
});

await test('6. 默认免 /心 开启自动启用 + 总开关 enabled=false 立即静默停用', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bheart-auto-'));
  try {
    const heart = createBuiltinHakimiHeart({ stateDir: tmpDir });
    const sk = 'qq:private:60001';
    const day = Date.parse('2026-12-20T14:00:00+08:00');
    assert.equal(heart.getUiSnapshot({}).config.enabled, true, '默认应开启总开关');

    // 未发送 /心 开启，直接聊一句即自动建档并记录
    assert.equal(heart.observeMessage({ sessionKey: sk, text: '今天出去拍照超开心', nowMs: day }), true);
    assert.equal(heart.isSessionEnabled(sk), true);
    const wakeOn = heart.onBeforeWake({ sessionKey: sk, isOwnerSession: true, unreadCount: 1, nowMs: day + 1000 });
    assert.equal(wakeOn.active, true);

    // 关闭总开关后立即静默停用
    heart.updateConfig({ enabled: false });
    assert.equal(heart.observeMessage({ sessionKey: sk, text: '关闭后不应记录', nowMs: day + 2000 }), false);
    assert.equal(heart.onBeforeWake({ sessionKey: sk, isOwnerSession: true, unreadCount: 1, nowMs: day + 2000 }).active, false);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('7. hakimi-heart-panel.js 按 api(url, method, body) 正确签名保存与刷新（杜绝 Failed to fetch）', async () => {
  const { evalConsoleViewInVm } = await import('./helpers/console-view-vm.mjs');
  const handlers = new Map();
  const els = new Map();
  const makeEl = (id, props = {}) => {
    const el = {
      id,
      checked: true,
      value: '1',
      textContent: '',
      dataset: {},
      open: false,
      addEventListener: (ev, fn) => handlers.set(`${id}:${ev}`, fn),
      ...props,
    };
    els.set(id, el);
    return el;
  };
  makeEl('memBuiltinHeartDrawer');
  makeEl('btnHhRefresh');
  makeEl('btnHhSave');
  makeEl('hhBadge');
  makeEl('hhMood');
  makeEl('hhThought');
  makeEl('hhDream');
  makeEl('hhWishes');
  makeEl('hhDiary');
  makeEl('hhStatusMsg');
  makeEl('hhEnabled', { checked: false });
  makeEl('hhHints', { checked: true });
  makeEl('hhDreams', { checked: true });
  makeEl('hhShare', { checked: false });
  makeEl('hhMuted', { checked: false });
  makeEl('hhDndEnabled', { checked: true });
  makeEl('hhDndStart', { value: '23' });
  makeEl('hhDndEnd', { value: '7' });
  makeEl('hhMaxDaily', { value: '2' });

  const calls = [];
  const ctx = {
    document: {
      readyState: 'complete',
      getElementById: (id) => els.get(id) || null,
      addEventListener() {},
    },
    api: async (url, method, body) => {
      calls.push({ url, method, body });
      if (url === '/api/hakimi-heart/settings') return { ok: true, config: body };
      return { ok: true, config: { enabled: false, hints: true, dreams: true, share: false, proactiveMuted: false, dndEnabled: true, dndStartHour: 23, dndEndHour: 7, maxProactivePerDay: 2 }, state: null, activeCount: 0 };
    },
    window: null,
  };
  ctx.window = ctx;
  evalConsoleViewInVm('hakimi-heart-panel', ctx, { includeCompanions: false });

  await handlers.get('btnHhSave:click')();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls[0].url, '/api/hakimi-heart/settings');
  assert.equal(calls[0].method, 'POST', '第二个参数必须是字符串 POST');
  assert.equal(typeof calls[0].body, 'object', '第三个参数必须是普通对象而非 options 字符串');
  assert.equal(calls[0].body.enabled, false);
  assert.equal(calls[0].body.maxProactivePerDay, 2);
  assert.match(els.get('hhStatusMsg').textContent, /已保存/);
  assert.equal(els.get('hhBadge').textContent, '已关闭');
});

console.log(`=== 完成：${passed} 项通过 ===`);
