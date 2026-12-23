import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { buildFirstTurnSystemEnvelope } from '../src/client-ls/model-catalog-and-bootstrap.js';
import { isWhaleProtocolPath } from '../src/whale/id-store-and-config.js';
import { createWhaleOutboxAndTransport } from '../src/whale/outbox-and-transport.js';
import { dispatchWhaleExtensionInbound } from '../src/whale/extension-and-admin-dispatch.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { createSocialV2WakeAndWaitRoutes } from '../src/routes/social-v2-wake-and-wait.js';
import { buildMcpConsoleHtml } from '../src/mcp-console-app.js';
import { REQUIRED_RUNTIME_FILES, verifyPluginRuntimeFiles } from '../src/install-manifest.js';

const DUMMY_ORIGIN = ['ht' + 'tp:', '', 'local' + 'host'].join('/');

// 1. Issue #229-1: buildFirstTurnSystemEnvelope must NOT inject QQ fast protocol for WeChat/Pet/Generic channels
{
  const wxPrompt = buildFirstTurnSystemEnvelope('/tmp', '【微信私聊（好友：小明）】\n小明：你好呀');
  assert.ok(!wxPrompt.includes('QQ 聊天极速省流协议'), '微信/非QQ渠道不应注入 QQ 极速省流协议');
  assert.ok(!wxPrompt.includes('qq_send_message'), '微信/非QQ渠道不应注入 qq_send_message 引导');
  assert.ok(wxPrompt.includes('小明：你好呀'), '应保留原始消息正文');

  const qqPrompt = buildFirstTurnSystemEnvelope('/tmp', '【会话令牌】abc\n请用 qq_send_message 回复');
  assert.ok(qqPrompt.includes('QQ 聊天极速省流协议'), 'QQ V2 会话应正常注入极速省流协议');
}

// 2. Issue #229-2, #229-3 & #230: Whale WeChat adapter split headroom, guard order & extension hook contract
{
  const adapterSrc = fs.readFileSync(path.resolve('src/whale-wechat-adapter.js'), 'utf8');
  const extDispatchSrc = fs.readFileSync(path.resolve('src/whale/extension-and-admin-dispatch.js'), 'utf8');
  const adapterLines = adapterSrc.split('\n').length;
  assert.ok(adapterLines <= 2100, `whale-wechat-adapter.js 拆分后应保留充足净空，当前=${adapterLines} 行`);
  assert.ok(
    !adapterSrc.includes("senderName: isOwnerPrivate ? '主人' : senderName,"),
    '不应再在 recordConversationHistory / trpgStore 中硬编码主人昵称为「主人」',
  );
  assert.ok(
    adapterSrc.includes("const isBlacklist = mode === 'blacklist';"),
    'isCandidateAllowedByWhitelist 必须在黑名单模式下要求全部候选 ID 通过检查',
  );
  assert.ok(
    adapterSrc.includes('extensionManager = null,'),
    'createWhaleWeChatAdapter 必须支持注入 extensionManager',
  );
  assert.ok(
    adapterSrc.includes('linkedGroups: cfg.socialV2?.memoryV2?.linkedGroups || []'),
    'Whale 微信适配器调用 buildPromptInjection 时必须传入 linkedGroups',
  );
  const idxWhitelistGuard = adapterSrc.indexOf("reason: 'not_in_whitelist'");
  const idxExtDispatch = adapterSrc.indexOf('dispatchWhaleExtensionInbound(');
  assert.ok(
    idxWhitelistGuard > 0 && idxExtDispatch > idxWhitelistGuard,
    '扩展斜杠命令与 onMessage 钩子必须在暂停/封闭模式/白名单准入守卫之后执行',
  );
  assert.ok(
    extDispatchSrc.includes('extensionManager.runCommand') && extDispatchSrc.includes("extensionManager.runHook('onMessage'"),
    'extension-and-admin-dispatch 子模块必须接入 runCommand 与 onMessage 钩子',
  );

  // Functional test of dispatchWhaleExtensionInbound: { blocked: true, replies, historyRecords } & non-owner unknown /cmd
  const historyLogged = [];
  const fakeRecordHistory = (entry) => historyLogged.push(entry);
  const baseDeps = {
    rememberMsgId: () => {},
    recordConversationHistory: fakeRecordHistory,
    enqueueAsyncTextMessage: () => {},
    appendActivity: () => {},
    runtimeState: { totalReplied: 0 },
    log: () => {},
  };
  const blockedRes = await dispatchWhaleExtensionInbound({
    extensionManager: {
      runCommand: async () => ({ handled: false }),
      runHook: async (hookName, ctx) => {
        assert.equal(hookName, 'onMessage');
        assert.equal(ctx.platform, 'wechat');
        return {
          blocked: true,
          replies: [{ extensionId: 'demo', reply: '钩子拦截回复', recordToHistory: true }],
          historyRecords: [],
          extraPrompts: [],
        };
      },
    },
    extCtx: {
      platform: 'wechat',
      sessionKey: 'wechat:group:5001',
      isGroup: true,
      groupId: '5001',
      userId: '7001',
      senderName: '小李',
      isOwner: false,
      text: '触发钩子',
      rawText: '触发钩子',
      msgId: 'm_1',
    },
    effectiveText: '触发钩子',
    msgId: 'm_1',
    isGroup: true,
    groupNumId: 5001,
    senderNumId: 7001,
    senderName: '小李',
    isOwnerSpeaker: false,
    activeChatRecord: { id: 5001, name: '测试微信群', wxid: '5001@chatroom' },
    cfg: { wechat: { selfName: '哈基米' } },
  }, baseDeps);
  assert.equal(blockedRes.handled, true);
  assert.equal(blockedRes.outcome?.payload?.reply, '钩子拦截回复');
  assert.equal(historyLogged.length, 2, 'recordToHistory=true 时应记录用户消息与扩展回复');

  const extraRes = await dispatchWhaleExtensionInbound({
    extensionManager: {
      runCommand: async () => ({ handled: false }),
      runHook: async () => ({
        blocked: false,
        replies: [],
        historyRecords: [],
        extraPrompts: ['【扩展上下文补充】今日天气晴'],
      }),
    },
    extCtx: {
      platform: 'wechat',
      sessionKey: 'wechat:group:5001',
      isGroup: true,
      groupId: '5001',
      userId: '7001',
      senderName: '小李',
      isOwner: false,
      text: '普通聊天',
      rawText: '普通聊天',
      msgId: 'm_2',
    },
    effectiveText: '普通聊天',
    msgId: 'm_2',
    isGroup: true,
    groupNumId: 5001,
    senderNumId: 7001,
    senderName: '小李',
    isOwnerSpeaker: false,
    activeChatRecord: { id: 5001, name: '测试微信群' },
    cfg: {},
  }, { ...baseDeps, recordConversationHistory: () => {} });
  assert.equal(extraRes.handled, false);
  assert.ok(extraRes.extraPromptText.includes('今日天气晴'));

  const unknownNonOwnerSlash = await dispatchWhaleExtensionInbound({
    extensionManager: {
      runCommand: async () => ({ handled: false }),
      runHook: async () => ({ blocked: false }),
    },
    extCtx: {
      platform: 'wechat',
      sessionKey: 'wechat:group:5001',
      isGroup: true,
      groupId: '5001',
      userId: '7001',
      senderName: '小李',
      isOwner: false,
      text: '/unknown_plugin_cmd',
      rawText: '/unknown_plugin_cmd',
      msgId: 'm_3',
    },
    effectiveText: '/unknown_plugin_cmd',
    msgId: 'm_3',
    isGroup: true,
    groupNumId: 5001,
    senderNumId: 7001,
    senderName: '小李',
    isOwnerSpeaker: false,
    activeChatRecord: { id: 5001, name: '测试微信群' },
    cfg: {},
  }, { ...baseDeps, recordConversationHistory: () => {} });
  assert.equal(unknownNonOwnerSlash.handled, true);
  assert.equal(unknownNonOwnerSlash.outcome?.payload?.reason, 'non_owner_slash_ignored');
}

// 3. Issue #230 & P1-2: Whale cross-machine / Docker streaming file routes, HEAD support & staging dir boundary
{
  assert.equal(isWhaleProtocolPath('/api/stickers/file'), true, '/api/stickers/file 应注册在 WHALE_PROTOCOL_EXACT_PATHS');
  assert.equal(
    isWhaleProtocolPath('/api/wechat/whale/bridge-actions/file'),
    true,
    '/api/wechat/whale/bridge-actions/file 应注册在 WHALE_PROTOCOL_EXACT_PATHS',
  );
  const outboxSrc = fs.readFileSync(path.resolve('src/whale/outbox-and-transport.js'), 'utf8');
  assert.ok(outboxSrc.includes('createReadStream'), 'serveSafeStagedFile 必须使用流式 createReadStream');
  assert.ok(outboxSrc.includes('isWithinAllowedStagingDirs'), 'serveSafeStagedFile 必须校验暂存目录边界');

  const tmpWhale = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-230-stream-'));
  try {
    const stickerDir = path.join(tmpWhale, 'sticker-outbox');
    const fileDir = path.join(tmpWhale, 'file-outbox');
    const outsideFile = path.join(tmpWhale, 'secret.txt');
    fs.mkdirSync(stickerDir, { recursive: true });
    fs.mkdirSync(fileDir, { recursive: true });
    fs.writeFileSync(outsideFile, 'top-secret', 'utf8');
    const insideFile = path.join(fileDir, 'hello.txt');
    fs.writeFileSync(insideFile, 'streamed-payload-ok', 'utf8');

    const transport = createWhaleOutboxAndTransport({
      idStore: { getBySessionKey: () => null, counts: () => ({ total: 0 }) },
      launcher: { stickerOutboxDir: stickerDir, fileOutboxDir: fileDir },
      runtimeState: { totalStickersSent: 0, totalFilesSent: 0, totalPatsSent: 0 },
      readWhaleConfig: () => ({ enabled: true }),
      isOnline: () => true,
      verifyAuth: () => ({ ok: true }),
      recordConversationHistory: () => {},
    });

    transport.bridgeActionQueue.set('act_ok', {
      id: 'act_ok',
      kind: 'send_file',
      stagedFilePath: insideFile,
      fileName: 'hello.txt',
      createdAt: Date.now(),
    });
    transport.bridgeActionQueue.set('act_escape', {
      id: 'act_escape',
      kind: 'send_file',
      stagedFilePath: outsideFile,
      fileName: 'secret.txt',
      createdAt: Date.now(),
    });

    // HEAD request returns headers with Content-Length and empty body
    let headStatus = 0;
    let headHeaders = {};
    let headEnded = false;
    await transport.handleOutboxHttpRoutes(
      { method: 'HEAD', headers: {} },
      new URL('/api/wechat/whale/bridge-actions/file?id=act_ok', DUMMY_ORIGIN),
      '/api/wechat/whale/bridge-actions/file',
      { enabled: true },
      {
        res: {
          writeHead(st, hdrs) { headStatus = st; headHeaders = hdrs; },
          end() { headEnded = true; },
        },
        readBody: async () => ({}),
        sendJson: () => { throw new Error('HEAD should not call sendJson'); },
      },
    );
    assert.equal(headStatus, 200);
    assert.equal(headEnded, true);
    assert.equal(headHeaders['Content-Length'], String(Buffer.byteLength('streamed-payload-ok')));

    // GET request streams via Node Writable pipe
    let getStatus = 0;
    const pipeRes = new PassThrough();
    const pipedChunks = [];
    pipeRes.on('data', (c) => pipedChunks.push(c));
    pipeRes.writeHead = (st) => { getStatus = st; };
    await transport.handleOutboxHttpRoutes(
      { method: 'GET', headers: {} },
      new URL('/api/wechat/whale/bridge-actions/file?id=act_ok', DUMMY_ORIGIN),
      '/api/wechat/whale/bridge-actions/file',
      { enabled: true },
      {
        res: pipeRes,
        readBody: async () => ({}),
        sendJson: () => { throw new Error('GET act_ok should stream'); },
      },
    );
    assert.equal(getStatus, 200);
    assert.equal(Buffer.concat(pipedChunks).toString('utf8'), 'streamed-payload-ok');

    // Out-of-bounds staged path rejected with 403 outside_staging_dir
    let escStatus = 0;
    let escOut = null;
    await transport.handleOutboxHttpRoutes(
      { method: 'GET', headers: {} },
      new URL('/api/wechat/whale/bridge-actions/file?id=act_escape', DUMMY_ORIGIN),
      '/api/wechat/whale/bridge-actions/file',
      { enabled: true },
      {
        res: { writeHead() {}, end() {} },
        readBody: async () => ({}),
        sendJson: (p, st) => { escOut = p; escStatus = st; },
      },
    );
    assert.equal(escStatus, 403);
    assert.equal(escOut?.error, 'outside_staging_dir');
  } finally {
    fs.rmSync(tmpWhale, { recursive: true, force: true });
  }
}

// 4. Issue #231: Cross-platform linkedGroups memory sharing (recall, shareSlang via querySlangFn, cooldown, direction, includePeerRecent)
{
  const memLines = fs.readFileSync(path.resolve('src/memory-sqlite.js'), 'utf8').split('\n').length;
  assert.ok(memLines <= 3300, `memory-sqlite.js 拆分后应保留充足净空，当前=${memLines} 行`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-231-'));
  const engine = createSqliteMemoryEngine({
    stateDir: tmpDir,
    querySlangFn: (peerScope) => (peerScope === 'qq:group:1001'
      ? [{ content: '卡皮巴拉行动', meaning: '群友周末去郊外露营吃烤肉火锅的暗号' }]
      : []),
    log: () => {},
  });
  try {
    const now = Date.now();
    engine.addFact({
      scope: 'qq:group:1001',
      content: '阿明周末要去露营吃火锅',
      ownerUid: '90001',
      importance: 0.9,
      nowMs: now - 60_000,
    });
    if (typeof engine.recordEvent === 'function') {
      engine.recordEvent({
        scope: 'qq:group:1001',
        userId: '90001',
        nickname: '阿明',
        text: '帐篷和卡式炉都已经装进后备箱啦',
        isSelf: false,
        nowMs: now - 30_000,
      });
    }

    const rulesBoth = [{
      id: 'link-1',
      enabled: true,
      label: '主群',
      sourceScope: 'qq:group:1001',
      targetScope: 'wechat:group:2002',
      direction: 'both',
      maxPeerFacts: 3,
      maxPeerChars: 340,
      peerRepeatCooldownMin: 30,
      shareSlang: true,
      includePeerRecent: true,
      memberAliases: [{ qqUserId: '90001', wxUserId: 'wx_ming', note: 'QQ群阿明' }],
    }];

    const injected = engine.buildPromptInjection({
      scope: 'wechat:group:2002',
      query: '露营 火锅 卡皮巴拉行动',
      maxChars: 700,
      linkedGroups: rulesBoth,
      nowMs: now,
    });
    assert.ok(injected.includes('[联动群记忆·主群]'), `联动群记忆应带 [联动群记忆·主群] 前缀，实际: ${injected}`);
    assert.ok(injected.includes('露营') || injected.includes('火锅'), '应召回源群关联事实');
    assert.ok(injected.includes('黑话「卡皮巴拉行动」：群友周末去郊外露营吃烤肉火锅的暗号'), `shareSlang=true 应通过 querySlangFn 注入关联群黑话，实际: ${injected}`);
    assert.ok(injected.includes('近期原话[阿明]'), `includePeerRecent=true 时应附带近期原话，实际: ${injected}`);

    // Cooldown suppression: second call right away should skip recently injected peer fact, slang & recent event
    const injectedAgain = engine.buildPromptInjection({
      scope: 'wechat:group:2002',
      query: '露营 火锅 卡皮巴拉行动',
      maxChars: 700,
      linkedGroups: rulesBoth,
      nowMs: now + 5_000,
    });
    assert.ok(!injectedAgain.includes('[联动群记忆·主群]'), `冷却期内不应重复注入联动群事实/黑话/原话，实际: ${injectedAgain}`);

    // Direction control: source_to_target should NOT flow back from target -> source
    const rulesOneWay = [{
      ...rulesBoth[0],
      id: 'link-oneway',
      direction: 'source_to_target',
      sourceScope: 'wechat:group:2002',
      targetScope: 'qq:group:1001',
    }];
    const blocked = engine.buildPromptInjection({
      scope: 'wechat:group:2002',
      query: '露营 火锅 卡皮巴拉行动',
      maxChars: 700,
      linkedGroups: rulesOneWay,
      nowMs: now + 60 * 60_000,
    });
    assert.ok(!blocked.includes('[联动群记忆·主群]'), '单向 source_to_target 不得反向泄漏记忆');
  } finally {
    try { engine.close?.(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 5. Issue #229-4: /api/socialV2/states awaits async getMemContactsCached & enriches idle candidateGroupKeys with WeChat displayName/rawId
{
  const onboardingSrc = fs.readFileSync(path.resolve('public/views/onboarding.js'), 'utf8');
  assert.ok(onboardingSrc.includes('const dn = getName(c.key, c);'), '唤醒监控卡片标题必须传 c 给 getName(c.key, c)');
  assert.ok(onboardingSrc.includes('getName(a.key, a)'), '唤醒监控按名称排序必须传会话对象给 getName');
  const biliSrc = fs.readFileSync(path.resolve('src/routes/bilibili.js'), 'utf8');
  assert.ok(biliSrc.includes('await ctx.getMemContactsCached()'), 'bilibili.js 必须 await ctx.getMemContactsCached()');

  const wakeRoutes = createSocialV2WakeAndWaitRoutes({
    cfg: {
      accessMode: 'whitelist',
      groupAccessMode: 'whitelist',
      allow: { groups: ['wechat:group:9901'], private: [] },
      socialV2: { wake: { maxWakePerHour: 15, recommendedProbability: 0.05 } },
      agy: { model: 'gemini-4-hydrogen', effort: 'low' },
    },
    isAgyBackend: true,
    socialV2: { conversations: new Map(), paused: false },
    canonicalV2Key: (k) => String(k || '').trim(),
    allowed: () => true,
    getMemContactsCached: async () => ({
      groups: [{ platform: 'wechat', group_id: '9901', group_name: '哈基米微信测试群', rawId: '9901@chatroom' }],
      friends: [],
    }),
    log: () => {},
  });
  let statesOut = null;
  await wakeRoutes(
    { method: 'GET', headers: {} },
    {},
    new URL('/api/socialV2/states', DUMMY_ORIGIN),
    { readBody: async () => ({}), sendJson: (p) => { statesOut = p; } },
  );
  assert.equal(statesOut?.ok, true);
  const idleWx = (statesOut?.conversations || []).find((c) => c.key === 'wechat:group:9901');
  assert.ok(idleWx, '待机白名单微信群应出现在 /api/socialV2/states');
  assert.equal(idleWx.displayName, '哈基米微信测试群', '待机微信群应通过 await getMemContactsCached 补齐中文群名');
  assert.equal(idleWx.rawId, '9901@chatroom');
}

// 6. Issue #231: /api/memory-v2/linked-groups CRUD, Console Frontend UI Panel, Bundle Headroom & Runtime Manifest Completeness
{
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-231-api-'));
  let savedConfig = {};
  const cfg = {
    allow: { groups: ['1001'] },
    socialV2: { memoryV2: { enabled: true, linkedGroups: [] } },
  };
  const route = createMemoryV2Routes({
    getCfg: () => cfg,
    ROOT: tmpRoot,
    readConfigObject: () => ({ ...savedConfig }),
    atomicWriteJson: (_fp, data) => { savedConfig = data; },
    botPermissions: { getConfig: () => ({}) },
    silenceJudge: { getStats: () => ({}), getConfig: () => ({}) },
    sqliteMemory: {},
    getMemContactsCached: async () => ({
      groups: [
        { group_id: '1001', group_name: 'QQ测试主群', platform: 'qq' },
        { group_id: '8002', group_name: '微信联动群', platform: 'wechat' },
      ],
      groupMap: new Map(),
      friendMap: new Map(),
    }),
    log: () => {},
  });

  const callApi = async (method, body = null, headers = {}) => {
    let status = 200;
    let out = null;
    const handled = await route(
      { method, headers },
      {},
      new URL('/api/memory-v2/linked-groups', DUMMY_ORIGIN),
      {
        readBody: async () => body,
        sendJson: (p, st = 200) => { out = p; status = st; },
      },
    );
    return { handled, status, out };
  };

  try {
    const denied = await callApi('GET', null, { 'x-agent-token': 'tok' });
    assert.equal(denied.status, 403);

    const up = await callApi('POST', {
      action: 'upsert',
      item: {
        id: 'lg_main',
        label: '双端主群',
        sourceScope: '1001',
        targetScope: 'wechat:group:8002',
        direction: 'source_to_target',
        maxPeerFacts: 5,
        maxPeerChars: 300,
        peerRepeatCooldownMin: 45,
        shareSlang: true,
        includePeerRecent: true,
        memberAliases: [{ qqUserId: '10086', wxUserId: 'wxid_1', note: '阿明' }],
      },
    });
    assert.equal(up.status, 200);
    assert.equal(up.out?.ok, true);
    assert.equal(up.out.linkedGroups.length, 1);
    assert.equal(up.out.linkedGroups[0].sourceScope, 'qq:group:1001');
    assert.equal(up.out.linkedGroups[0].direction, 'source_to_target');
    assert.equal(up.out.availableGroups.length, 2);

    const tog = await callApi('POST', { action: 'toggle', id: 'lg_main' });
    assert.equal(tog.out?.linkedGroups?.[0]?.enabled, false);
    assert.equal(savedConfig.socialV2?.memoryV2?.linkedGroups?.[0]?.enabled, false);

    const del = await callApi('POST', { action: 'delete', id: 'lg_main' });
    assert.equal(del.out?.linkedGroups?.length, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  const html = buildMcpConsoleHtml();
  assert.ok(html.includes('id="memLinkedGroupsDetails"'), '控制台单文件包应包含联动群记忆折叠面板');
  assert.ok(html.includes('id="memLgSourceInput"') && html.includes('id="memLgTargetInput"'), '面板应包含源群与目标群输入框');
  assert.ok(html.includes('loadMemLinkedGroupsPanel'), '面板脚本应包含 loadMemLinkedGroupsPanel');
  const kb = Buffer.byteLength(html, 'utf8') / 1024;
  assert.ok(kb < 3430, `优化后单文件控制台应留足 >= 70 KB 净空 (< 3430 KB)，当前=${kb.toFixed(2)} KB`);

  assert.ok(REQUIRED_RUNTIME_FILES.length >= 330, `REQUIRED_RUNTIME_FILES 应纳管全量运行时模块，当前=${REQUIRED_RUNTIME_FILES.length}`);
  verifyPluginRuntimeFiles(process.cwd(), { requireFull: true, includeDeps: true });
}

console.log('ALL ISSUES #229/#230/#231 + P0/P1 AUDIT & HEADROOM TESTS PASSED!');
