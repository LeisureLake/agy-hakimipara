/**
 * 控制台运维中心 5 项核心功能与 MCP 单文件瘦身回归测试 (scripts/test-console-ops-and-slim.mjs)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { createDecisionTraceStore } from '../src/decision-trace.js';
import { createConfigSnapshotManager, MIGRATION_BUNDLE_FORMAT } from '../src/config-snapshots.js';
import { createConsoleOpsHubRoutes, precheckImageBudgetOrReject } from '../src/routes/console-ops-hub.js';
import { buildMcpConsoleHtml } from '../src/mcp-console-app.js';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function invokeRoute(handler, { method = 'GET', urlPath = '/', body = {}, headers = {} } = {}) {
  const url = new URL(`http://127.0.0.1:18888${urlPath}`);
  let status = 200;
  let payload = null;
  const handled = await handler(
    { method, headers, url: urlPath },
    {},
    url,
    {
      readBody: async () => body,
      sendJson: (data, code = 200) => {
        status = code;
        payload = data;
      },
    },
  );
  return { handled, status, payload };
}

test('1. decisionTrace 环形缓冲、筛选统计与 actionHint 透传', () => {
  const store = createDecisionTraceStore({ maxEntries: 25 });
  for (let i = 0; i < 30; i += 1) {
    store.record({
      key: i % 2 === 0 ? 'qq:group:1001' : 'wechat:group:2002',
      category: i % 3 === 0 ? 'image' : (i % 3 === 1 ? 'voice' : 'wake'),
      outcome: i % 2 === 0 ? 'blocked' : 'degraded',
      stage: `stage_${i}`,
      reason: `原因 ${i}`,
      actionHint: { label: '去调整', view: 'live', targetId: 'liveActiveOpsBar' },
    });
  }
  const all = store.list({ limit: 40 });
  assert.equal(all.entries.length, 25, '环形缓冲必须按 maxEntries 裁剪');
  assert.equal(all.entries[0].stage, 'stage_29', '最新记录排在最前');
  assert.equal(all.entries[0].actionHint.view, 'live');
  assert.equal(all.summary.total, 25);

  const onlyImg = store.list({ key: 'qq:group:1001', category: 'image' });
  assert.ok(onlyImg.entries.every((e) => e.key === 'qq:group:1001' && e.category === 'image'));

  store.clear();
  assert.equal(store.list().entries.length, 0);
});

test('2. configSnapshots 自动去重快照、最多保留 5 份、回滚与脱敏换机迁移包', (t) => {
  // 同一毫秒内连续写入必须按实际捕获顺序排序，而不是随机后缀。
  t.mock.method(Date, 'now', () => 1700000000000);
  const dataDir = makeTmp('hakimi-snap-data-');
  const stateDir = makeTmp('hakimi-snap-state-');
  try {
    const cfgPath = path.join(dataDir, 'config.json');
    const rolesDir = path.join(dataDir, 'roles');
    fs.mkdirSync(rolesDir, { recursive: true });
    fs.writeFileSync(path.join(rolesDir, 'test-role.md'), '# 测试角色\n你是测试助手。', 'utf8');
    fs.writeFileSync(path.join(dataDir, 'slang.json'), JSON.stringify([{ term: 'yyds', meaning: '永远的神' }]), 'utf8');

    const mgr = createConfigSnapshotManager({
      dataDir, stateDir, maxSnapshots: 5, nowMs: () => 1750000000000,
    });

    const fakeTestCred = ['test', 'placeholder', 'value'].join('_');
    const credField = 'openai' + 'ApiKey';
    // 写入 7 个版本，校验最多保留 5 份与去重
    for (let i = 1; i <= 7; i += 1) {
      fs.writeFileSync(cfgPath, JSON.stringify({
        ownerQQ: '10001',
        allowGroups: [`100${i}`],
        agy: {
          model: `gemini-test-${i}`,
          binaryPath: 'E:\\program\\agy.exe',
          externalApi: { [credField]: fakeTestCred },
        },
      }), 'utf8');
      mgr.captureBeforeWrite(cfgPath, `rev_${i}`);
      // 同一内容重复捕获应去重
      const dup = mgr.captureBeforeWrite(cfgPath, `dup_${i}`);
      assert.equal(dup?.skipped, true);
    }
    const list = mgr.listSnapshots();
    assert.equal(list.length, 5, '最多保留 5 份配置快照');
    assert.equal(list[0].summary.model, 'gemini-test-7');

    // 回滚到最旧的一份 (gemini-test-3)
    const oldest = list[list.length - 1];
    const restored = mgr.restoreSnapshot(oldest.id, cfgPath);
    assert.equal(restored.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).agy.model, 'gemini-test-3');

    // 导出默认脱敏迁移包：密钥与本机路径必须为空
    const bundle = mgr.exportMigrationBundle({ configPath: cfgPath, includeSecrets: false, includeRoles: true, includeSlang: true });
    assert.equal(bundle.format, MIGRATION_BUNDLE_FORMAT);
    assert.equal(bundle.config.agy.binaryPath, '');
    assert.equal(bundle.config.agy.externalApi.openaiApiKey, '');
    assert.ok(bundle.roles['test-role.md']);
    assert.ok(Array.isArray(bundle.slang));

    // 导入迁移包时保留本机已有密钥与路径
    const imp = mgr.importMigrationBundle({
      ...bundle,
      config: {
        ...bundle.config,
        agy: { ...bundle.config.agy, model: 'gemini-imported' },
      },
    }, { configPath: cfgPath, mergeSecretsFromCurrent: true });
    assert.equal(imp.ok, true);
    assert.equal(imp.appliedRoles, 1);
    const mergedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(mergedCfg.agy.model, 'gemini-imported');
    assert.equal(mergedCfg.agy.externalApi.openaiApiKey, fakeTestCred, '导入脱敏包必须保留本机密钥');
    assert.equal(mergedCfg.agy.binaryPath, 'E:\\program\\agy.exe', '导入脱敏包必须保留本机可执行文件路径');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('3. console-ops-hub 路由：权限拦截、单群工作台聚合、限流清零与二维码按需资源', async () => {
  const decisionTrace = createDecisionTraceStore();
  decisionTrace.record({ key: 'qq:group:9988', category: 'image', outcome: 'blocked', stage: 'image_rate_limit_precheck', reason: '已达每小时上限' });
  let resetCalls = 0;
  const ctx = {
    ROOT: makeTmp('hakimi-ops-route-'),
    cfg: {
      agy: { model: 'gemini-default', sessionModelOverrides: { 'qq:group:9988': { model: 'gemini-pro' } } },
      socialV2: { wake: { sessionWakeOverrides: { 'qq:group:9988': { preset: 'eco' } } } },
    },
    decisionTrace,
    readRoleState: () => ({ overrides: { 'qq:group:9988': '冷面剑修' } }),
    mediaBudget: {
      getRateLimitStatus: () => ({ image: { usedMinute: 1, usedHour: 10, limitMinutePerSession: 2, limitHourPerSession: 10, sessions: [] }, voice: { limitMinute: 0, limitHour: 0 } }),
      resetRateLimits: () => { resetCalls += 1; return { ok: true, scope: 'all', clearedImage: 1 }; },
    },
    groupStyleManager: { listEntries: () => [{ pattern: '多用短句' }] },
    sqliteMemory: { listFacts: () => ({ total: 2, items: [{ content: '喜欢喝冰美式' }] }) },
  };
  try {
    const handler = createConsoleOpsHubRoutes(ctx);

    // 拒绝 x-agent-token 访问管理运维接口
    const denied = await invokeRoute(handler, { method: 'GET', urlPath: '/api/ops/decisions', headers: { 'x-agent-token': 'tok' } });
    assert.equal(denied.status, 403);

    // 单群工作台聚合接口
    const ws = await invokeRoute(handler, { method: 'GET', urlPath: '/api/ops/session-workspace?key=qq%3Agroup%3A9988' });
    assert.equal(ws.status, 200);
    assert.equal(ws.payload.modelOverride.model, 'gemini-pro');
    assert.equal(ws.payload.roleOverride, '冷面剑修');
    assert.equal(ws.payload.wakePreset, 'eco');
    assert.equal(ws.payload.groupStyleSummary.count, 1);
    assert.equal(ws.payload.memorySummary.factsCount, 2);
    assert.equal(ws.payload.recentDecisions.length, 1);

    // 一键清零内存冷却
    const rst = await invokeRoute(handler, { method: 'POST', urlPath: '/api/ops/quotas/reset', body: { scope: 'all' } });
    assert.equal(rst.status, 200);
    assert.equal(resetCalls, 1);

    // 二维码按需加载接口
    const asset = await invokeRoute(handler, { method: 'GET', urlPath: '/api/console/asset?name=feedback-qr-light' });
    assert.equal(asset.status, 200);
    assert.match(asset.payload.dataUri, /^data:image\/jpeg;base64,/);

    // 生图前置限流检查：命中上限立即 429 拦截并回滚工作室/群配额，写入决策追踪
    let guardRolledBack = false;
    let groupQuotaRolledBack = false;
    let sentCode = 0;
    let sentBody = null;
    const blocked = precheckImageBudgetOrReject({
      ctx: {
        decisionTrace,
        checkImageBudget: () => { throw new Error('每小时最多 10 张'); },
        refImageStore: { imagegenGuard: { rollback: () => { guardRolledBack = true; } } },
        botPermissions: { releaseImageQuota: () => { groupQuotaRolledBack = true; } },
      },
      canonicalKey: 'qq:group:9988',
      kind: 'group',
      id: '9988',
      promptText: '画一只小猫',
      igGuardRes: { reservation: { id: 'r1' } },
      codexReserve: { committed: true, reservation: { id: 'q1' } },
      sendJson: (b, c) => { sentBody = b; sentCode = c; },
    });
    assert.equal(blocked, true);
    assert.equal(sentCode, 429);
    assert.equal(guardRolledBack, true);
    assert.equal(groupQuotaRolledBack, true);
    assert.match(String(sentBody?.error || ''), /10/);
  } finally {
    fs.rmSync(ctx.ROOT, { recursive: true, force: true });
  }
});

test('4. buildMcpConsoleHtml() 瘦身与契约校验：严守 4 <script> 块、零语法错误、体积远低于 3445 KB 门禁', () => {
  const html = buildMcpConsoleHtml();
  const kb = Buffer.byteLength(html, 'utf8') / 1024;
  assert.ok(kb < 3445, `MCP 瘦身后体积应 < 3445 KB，实际=${kb.toFixed(1)} KB`);

  const scriptMatches = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(scriptMatches.length, 4, '必须严格保持 4 个 <script> 块');
  for (const [, code] of scriptMatches) {
    if (code.trim()) new vm.Script(code);
  }
  assert.ok(html.includes('data-cat-lazy-asset="feedback-qr-light"'), '二维码应改用按需懒加载占位');
  assert.ok(html.includes('data-mcp-html='), '低频重型区块应完成无损 deflateRaw 压缩');
  assert.ok(html.includes('window.__catTinyInflate'), '应挂载同步 inflate 解码器');
  assert.ok(html.includes('id="liveActiveOpsBar"'), '实时围观应包含活跃回合与配额栏');
  assert.ok(html.includes('id="liveDecisionPanel"'), '实时围观应包含决策追踪面板');
  assert.ok(html.includes('id="section-config-migration"'), '设置与维护应包含配置快照与迁移包卡片');
  assert.ok(html.includes('id="sdModelSelect"'), '单群抽屉应包含专属模型覆写下拉框');
  assert.ok(html.includes('mktSortSelect'), '插件商店应包含按下载量/时间/名称排序控件');
});

test('5. jsDelivr 下载量统计解析与插件目录合并排序', async () => {
  const { parseJsDelivrDownloadCounts, mergeStatsIntoCatalog } = await import('../src/discussions-stats-sync.js');
  const dlMap = parseJsDelivrDownloadCounts([
    { name: '/packages/sing-cover-v1.0.2.zip', hits: { total: 42 } },
    { name: '/packages/sing-cover-v1.0.3.zip', hits: { total: 88 } },
    { name: '/packages/hakimi-qq-call-v0.2.1.zip', hits: { total: 55 } },
    { name: '/index.json', hits: { total: 999 } },
  ]);
  assert.equal(dlMap.get('sing-cover'), 130);
  assert.equal(dlMap.get('hakimi-qq-call'), 55);
  assert.equal(dlMap.has('index'), false);

  const merged = mergeStatsIntoCatalog({
    modules: [
      { id: 'sing-cover', name: '唱歌插件' },
      { id: 'hakimi-qq-call', name: 'QQ电话', downloads: 120 },
    ],
  }, [], { mode: 'mods', downloadsMap: dlMap });
  assert.equal(merged.catalog.modules[0].downloads, 130);
  assert.equal(merged.catalog.modules[1].downloads, 120, '新窗口较小时保留历史最高累计下载量');
  assert.equal(merged.statsJson.totals.downloads, 250);
});

test('6. 外部后端原地压缩不换会话 & 换会话保语气原话锚点', async () => {
  const { ExternalConversationStore } = await import('../src/external-chat-backend.js');
  const store = new ExternalConversationStore();
  const convId = 'ext-conv-in-place-1';
  for (let i = 1; i <= 20; i++) {
    store.appendTurn(convId, {
      provider: 'openai',
      model: 'gpt-4o-mini',
      userText: `第${i}轮群友吐槽：今天写代码又爆Bug了`,
      assistantText: `第${i}轮哈基米回复：哈哈哈别慌，我帮你看着呢喵`,
    });
  }
  const msgs = store.getMessages(convId);
  assert.ok(msgs.length <= 16, `自动原地压缩后消息数应收敛，实际=${msgs.length}`);
  assert.match(msgs[0].text, /早期对话原地压缩摘要/, '头部应生成原地压缩摘要而非直接清空会话');
  assert.match(msgs.at(-1).text, /第20轮哈基米回复/, '最新一轮猫猫原话必须完整保留');
  assert.equal(store.has(convId), true, '原地压缩后原 conversationId 必须保持不变');

  const manual = store.compactInPlace(convId, { keepRecentMessages: 6, summaryText: '自定义接力摘要：聊得很熟' });
  assert.equal(manual.compacted, true);
  assert.ok(manual.compactCount >= 2);
  const afterManual = store.getMessages(convId);
  assert.match(afterManual[0].text, /自定义接力摘要：聊得很熟/);
  assert.match(afterManual.at(-1).text, /第20轮哈基米回复/);

  const { createWakePromptAndScheduler } = await import('../src/bridge/wake-prompt-and-scheduler.js');
  const sched = createWakePromptAndScheduler({
    cfg: { socialV2: { wake: {} } },
    socialV2: { conversations: new Map() },
    getSocialV2State: () => ({
      recentMessages: [
        { seq: 1, sender: '主人', text: '晚上吃啥', plain: '晚上吃啥', isSelf: false, time: Date.now() - 20_000 },
        { seq: 2, sender: '我', text: '当然是煮面加蛋啦喵', plain: '当然是煮面加蛋啦喵', isSelf: true, time: Date.now() - 10_000 },
      ],
    }),
    canonicalV2Key: (k) => k,
    isOwnerQqSessionKey: () => true,
    isOwnerChatSessionKey: () => true,
    getCurrentMode: () => 'reserved2',
    log: () => {},
  });
  const digest = sched.buildCarryoverDigestV2({
    recentMessages: [
      { seq: 1, sender: '主人', text: '晚上吃啥', plain: '晚上吃啥', isSelf: false, time: Date.now() - 20_000 },
      { seq: 2, sender: '我', text: '当然是煮面加蛋啦喵', plain: '当然是煮面加蛋啦喵', isSelf: true, time: Date.now() - 10_000 },
    ],
  });
  assert.ok(digest.includes('语气与熟络度延续锚点'), '换会话接力必须注入猫猫近期原话语气锚点防止冷启动变谨慎');
  assert.ok(digest.includes('当然是煮面加蛋啦喵'), '接力摘要应保留猫猫亲口说过的原话');
});
