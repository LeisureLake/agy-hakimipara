import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createImagegenGuard,
  normalizeImagegenGuardConfig,
  parsePerGroupUserLimits,
  resolveGroupMemberDailyLimit,
  resolveTurnImageCallerContext,
} from '../src/imagegen-guard.js';
import { createRefImageStore } from '../src/ref-image-lib.js';
import {
  buildThinShellProtocolBlock,
  filterExtensionExtraPromptOnDemand,
  hasQueryRelevanceOverlap,
  isOnDemandPromptProfile,
  isThinShellPromptProfile,
  normalizePromptProfile,
} from '../src/prompt-profile.js';
import { buildSlangContext, SLANG_STATUS } from '../src/slang-learner.js';
import { createSharedMemoryStore } from '../src/shared-memory.js';
import { createContactsAndSessionRunner } from '../src/bridge/contacts-and-session-runner.js';

const ROOT = process.cwd();

test('Workstream B: 生图白名单、主人豁免、四重限流、按群成员精确配额与失败无损回滚', () => {
  let fakeNow = Date.parse('2026-12-20T10:00:00+08:00');
  const guardCfg = normalizeImagegenGuardConfig({
    whitelistEnabled: true,
    ownerExempt: true,
    allowGroups: '123456, wechat:group:765432',
    allowPrivate: '654321',
    sessionCooldownSec: 60,
    sessionHourlyLimit: 3,
    globalDailyLimit: 5,
    groupMemberDailyLimit: 1,
    perGroupUserLimits: '123456:234567=2\n123456:345678=0\n*:456789=0',
  });

  const guard = createImagegenGuard({
    getConfig: () => guardCfg,
    getRootCfg: () => ({ ownerQQ: '100000001' }),
    nowFn: () => fakeNow,
  });

  // 1. 未在白名单内的群直接 403 拦截
  const deniedWl = guard.reserve({ sessionKey: 'qq:group:999999', callerUserId: '234567' });
  assert.equal(deniedWl.allowed, false);
  assert.equal(deniedWl.status, 403);
  assert.equal(deniedWl.code, 'whitelist_denied');

  // 2. 主人在未加白名单的群内发言，开启 ownerExempt 后豁免放行且不占配额
  const ownerPass = guard.reserve({ sessionKey: 'qq:group:999999', callerUserId: '100000001' });
  assert.equal(ownerPass.allowed, true);
  assert.equal(ownerPass.exemptedByOwner, true);
  assert.equal(guard.getStats(fakeNow).globalUsedToday, 0);

  // 3. 精确规则 =0 的群友直接 403 禁止生图
  const forbiddenMember = guard.reserve({ sessionKey: 'qq:group:123456', callerUserId: '345678' });
  assert.equal(forbiddenMember.allowed, false);
  assert.equal(forbiddenMember.status, 403);
  assert.equal(forbiddenMember.code, 'group_member_forbidden');

  const globalBlacklisted = guard.reserve({ sessionKey: 'wechat:group:765432', callerUserId: '456789' });
  assert.equal(globalBlacklisted.allowed, false);
  assert.equal(globalBlacklisted.code, 'group_member_forbidden');

  // 4. 精确规则 =2 的 VIP 群友在白名单群首次生图放行，紧接着触发 60 秒会话冷却
  const firstOk = guard.reserve({ sessionKey: 'qq:group:123456', callerUserId: '234567' });
  assert.equal(firstOk.allowed, true);
  assert.ok(firstOk.reservation);

  fakeNow += 15_000;
  const cdBlocked = guard.reserve({ sessionKey: 'qq:group:123456', callerUserId: '234567' });
  assert.equal(cdBlocked.allowed, false);
  assert.equal(cdBlocked.status, 429);
  assert.equal(cdBlocked.code, 'session_cooldown');
  assert.equal(cdBlocked.retryAfterSeconds, 45);

  // 5. 外部生图 API 报错时无损回滚：冷却与配额立即恢复
  assert.equal(guard.rollback(firstOk.reservation), true);
  assert.equal(guard.getStats(fakeNow).globalUsedToday, 0);
  const retryAfterRollback = guard.reserve({ sessionKey: 'qq:group:123456', callerUserId: '234567' });
  assert.equal(retryAfterRollback.allowed, true);

  // 6. 冷却过后 VIP 群友第 2 张放行，第 3 张命中个人上限 (=2)；普通群友默认上限 (=1)
  fakeNow += 61_000;
  const vipSecond = guard.reserve({ sessionKey: 'qq:group:123456', callerUserId: '234567' });
  assert.equal(vipSecond.allowed, true);

  fakeNow += 61_000;
  const vipThirdBlocked = guard.reserve({ sessionKey: 'qq:group:123456', callerUserId: '234567' });
  assert.equal(vipThirdBlocked.allowed, false);
  assert.equal(vipThirdBlocked.code, 'group_member_daily_limit');

  const normalFirst = guard.reserve({ sessionKey: 'qq:group:123456', callerUserId: '567890' });
  assert.equal(normalFirst.allowed, true);

  // 此时本群 1 小时内已成功 3 张，命中 sessionHourlyLimit = 3
  fakeNow += 61_000;
  const hourlyBlocked = guard.reserve({ sessionKey: 'qq:group:123456', callerUserId: '678901' });
  assert.equal(hourlyBlocked.allowed, false);
  assert.equal(hourlyBlocked.code, 'session_hourly_limit');

  // 7. 跨北京午夜自动清零每日配额
  fakeNow = Date.parse('2026-12-21T00:01:00+08:00');
  assert.equal(guard.getStats(fakeNow).globalUsedToday, 0);
  const nextDayOk = guard.reserve({ sessionKey: 'qq:group:123456', callerUserId: '234567' });
  assert.equal(nextDayOk.allowed, true);
});

test('Workstream B: createRefImageStore 持久化 imagegenGuard 且调用人识别优先锁定生图消息发起者', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ig-store-'));
  try {
    const store = createRefImageStore({
      rootDir: tmpDir,
      getRootCfg: () => ({ ownerQQ: '100000001' }),
    });
    store.updateStudioConfig({
      imagegenGuard: {
        whitelistEnabled: true,
        allowGroups: '123456',
        sessionCooldownSec: 30,
        perGroupUserLimits: '123456:234567=3',
      },
    });
    const saved = store.getStudioConfig({ maskSecret: true });
    assert.equal(saved.imagegenGuard.whitelistEnabled, true);
    assert.deepEqual(saved.imagegenGuard.allowGroups, ['123456']);
    assert.equal(saved.imagegenGuard.sessionCooldownSec, 30);
    assert.equal(store.imagegenGuard.isSessionWhitelisted({ sessionKey: 'qq:group:123456' }).allowed, true);
    assert.equal(store.imagegenGuard.isSessionWhitelisted({ sessionKey: 'qq:group:654321' }).allowed, false);

    const caller = resolveTurnImageCallerContext({
      st: {
        unread: [
          { messageId: 'm1', userId: '234567', plain: '帮我画一张海边日落写真' },
          { messageId: 'm2', userId: '345678', plain: '哈哈哈哈' },
        ],
      },
      cfg: { ownerQQ: '100000001' },
      sessionKey: 'qq:group:123456',
    });
    assert.equal(caller.userId, '234567');
    assert.equal(caller.isOwner, false);
    assert.equal(parsePerGroupUserLimits('123456:234567=3').exactGroupUser.get('123456::234567'), 3);
    assert.equal(
      resolveGroupMemberDailyLimit({
        guardCfg: saved.imagegenGuard,
        parsedRules: parsePerGroupUserLimits(saved.imagegenGuard.perGroupUserLimits),
        groupId: '123456',
        userId: '234567',
      }).limit,
      3,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Workstream C: 强模型按需召回与薄壳模式 — 黑话表仅命中召回、小本本去无关置顶、扩展长说明按需拦截与极简协议', () => {
  assert.equal(normalizePromptProfile('on-demand'), 'on_demand');
  assert.equal(normalizePromptProfile('thin_shell'), 'thin_shell');
  assert.equal(isOnDemandPromptProfile('on_demand'), true);
  assert.equal(isOnDemandPromptProfile('thin_shell'), true);
  assert.equal(isThinShellPromptProfile('thin_shell'), true);
  assert.equal(isThinShellPromptProfile('on_demand'), false);

  // 1. 黑话表 matchOnly：纯闲聊无命中词时 0 注入，不再硬塞 8 条；出现具体黑话时仅精准注入命中项
  const entries = [
    { content: '大保底', meaning: '抽卡吃满保底', status: SLANG_STATUS.CONFIRMED, scope: 'global', count: 50 },
    { content: '刮痧', meaning: '伤害极低', status: SLANG_STATUS.CONFIRMED, scope: 'global', count: 40 },
    { content: '哈基米南北绿豆', meaning: '群内专属暗号', status: SLANG_STATUS.CONFIRMED, scope: 'global', count: 10 },
  ];
  assert.equal(buildSlangContext(entries, 8, 'qq:group:123456', { contextQuery: '今晚吃什么好呢', matchOnly: true }), '');
  const matchedSlang = buildSlangContext(entries, 8, 'qq:group:123456', { contextQuery: '刚才又触发哈基米南北绿豆了', matchOnly: true });
  assert.match(matchedSlang, /哈基米南北绿豆/);
  assert.doesNotMatch(matchedSlang, /大保底/);
  assert.doesNotMatch(matchedSlang, /刮痧/);

  // 2. 跨端小本本 onlyRelevant：无关闲聊不再每轮堆上置顶条目，聊到相关话题才召回
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sm-rel-'));
  try {
    const sm = createSharedMemoryStore({
      filePath: path.join(tmpDir, 'shared-memory.json'),
      getConfig: () => ({ enabled: true, injectOwnerPrivate: true, injectGroupPublic: true, promptInjectMax: 5 }),
    });
    sm.upsert({ content: '相册编号 A-204 存着去年北海道滑雪照片', visibility: 'owner', category: 'note', pinned: true, canWriteOwner: true });
    const idleOut = sm.buildPromptInjection({ isOwnerSession: true, contextQuery: '中午点个外卖吃面条', onlyRelevant: true });
    assert.equal(idleOut, '');
    const hitOut = sm.buildPromptInjection({ isOwnerSession: true, contextQuery: '帮我找找北海道滑雪那本相册', onlyRelevant: true });
    assert.match(hitOut, /北海道滑雪/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }

  // 3. 鱼缸岛等外部扩展长说明书：纯闲聊 0 注入，聊到养鱼才放行
  const aquariumManual = '【赛博鱼缸岛长说明】\n你拥有一座专属赛博水族馆，群友可以通过钓鱼、喂鱼、换水、购买鱼苗与装饰物互动。当需要查看鱼缸状态或投喂小鱼时请调用对应指令并播报水质温度与稀有鱼种图鉴详情，平时请留意鱼缸生态变化并在合适时机互动。';
  assert.equal(filterExtensionExtraPromptOnDemand(aquariumManual, '今天上班好困啊想喝咖啡'), '');
  assert.match(filterExtensionExtraPromptOnDemand(aquariumManual, '去看看鱼缸里的小鱼喂了没'), /赛博鱼缸岛/);
  assert.equal(hasQueryRelevanceOverlap('北海道滑雪旅行笔记', '今天天气真热'), false);
  assert.equal(hasQueryRelevanceOverlap('北海道滑雪旅行笔记', '冬天去北海道滑雪'), true);

  // 4. 薄壳模式极简发消息规矩
  const thinProto = buildThinShellProtocolBlock({ fastTagEnabled: true, enforceTextReadOnly: true, stickerAllowed: true });
  assert.match(thinProto, /<cat-reply/);
  assert.match(thinProto, /<cat-silent/);
  assert.match(thinProto, /<lookup/);
  assert.ok(thinProto.length < 260);
});

test('Workstream D: OneBot get_group_info 包解包、微信无前缀群号名称回退与双行单排 Gemini 模型卡片', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-grp-meta-'));
  try {
    const idMapFile = path.join(tmpDir, 'wechat-id-map.json');
    const cacheFile = path.join(tmpDir, 'contacts-cache.json');
    fs.writeFileSync(idMapFile, JSON.stringify({
      entries: {
        'g:wx_room_1': { id: 1311277, is_group: true, name: '摸鱼茶水间' },
      },
    }), 'utf8');

    const memContactsCache = {
      at: 0,
      hydrated: false,
      friends: [],
      groups: [],
      friendMap: new Map(),
      groupMap: new Map(),
      friendPlatformMap: new Map(),
      groupPlatformMap: new Map(),
      dismissedFriendUids: new Set(),
      quarantinedContacts: [],
    };
    const qqEntityIds = { groups: new Set(), friends: new Set() };
    const wechatEntityIds = { groups: new Set(), friends: new Set() };

    const runner = createContactsAndSessionRunner({
      ROOT: tmpDir,
      CODE_ROOT: ROOT,
      STATE_DIR: tmpDir,
      CONTACTS_CACHE_FILE: cacheFile,
      WECHAT_ID_MAP_FILE: idMapFile,
      DSH_CONTROL_TIMEOUT_MS: 3000,
      BOUND_SESSION_ID_RE: /^[a-z0-9_-]+$/i,
      getCfg: () => ({ onebot: {} }),
      getState: () => ({ sessions: {} }),
      getApi: () => null,
      getBot: () => ({
        isConnected: true,
        // 模拟 OneBotClient.request 返回完整信封 { status, retcode, data: { group_id, group_name } }
        request: async (_action, params) => ({
          status: 'ok',
          retcode: 0,
          data: { group_id: params.group_id, group_name: '哈基米测试大群' },
        }),
      }),
      getWechatBot: () => null,
      getWechatLauncher: () => null,
      getConsoleServerRef: () => null,
      getCurrentMode: () => 'reserved2',
      getDshPresetIds: () => [],
      getSessionEpoch: () => 0,
      getModelSelectionEpoch: () => 0,
      getSocialV2: () => ({ conversations: new Map() }),
      sqliteMemory: null,
      reverse: null,
      sessionPromises: new Map(),
      modelAppliedSessions: new Set(),
      sessionTransportMap: new Map(),
      qqEntityIds,
      wechatEntityIds,
      wechatHealth: {},
      onebotHealth: {},
      memContactsCache,
      readJsonSafe: (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } },
      atomicWriteJson: (f, d) => fs.writeFileSync(f, JSON.stringify(d)),
      withTimeout: (p) => p,
      encodeSelfKey: (k) => k,
      modePreset: () => '',
      sessionPolicy: () => ({}),
      isSessionAllowedInCurrentMode: () => true,
      isCurrentSession: () => true,
      retireSession: async () => {},
      saveState: () => {},
      hasKnownTokenFragment: () => false,
      shouldAuditKey: () => false,
      sendToQQ: async () => {},
      handleIncoming: async () => {},
      sleep: async () => {},
      appendActivity: () => {},
      log: () => {},
    });

    await runner.ensureMissingGroupNames(['123456']);
    assert.equal(runner.resolveSessionDisplayMetaImpl('qq:group:123456').displayName, '哈基米测试大群');
    assert.equal(runner.resolveSessionPlatform('group:1311277').key, 'wechat:group:1311277');
    assert.equal(runner.resolveSessionDisplayMetaImpl('wechat:group:1311277').displayName, '摸鱼茶水间');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }

  const { readConsoleViewSource } = await import('./helpers/console-view-vm.mjs');
  const modelsJs = readConsoleViewSource('models', { includeCompanions: false });
  assert.match(modelsJs, /function getModelFamilyShortType\(/);
  assert.match(modelsJs, /if \(!isOrch && id\.includes\('helium'\)\) return 15;/);
  assert.match(modelsJs, /grpGrid\.style\.setProperty\('--ms-grid-cols',\s*String\(maxGroupCols\)\)/);
});

test('Issue #323: /api/socialV2/send-generated-image 发图成功后顺带发送可选 caption 配文且配文失败不回滚发图成功', async () => {
  const { createSocialV2MediaRoutes } = await import('../src/routes/social-v2-media.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-imgcap-'));
  const imgFile = path.join(tmpDir, 'out.png');
  fs.writeFileSync(imgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  try {
    const sentTexts = [];
    const sentImages = [];
    let shouldFailCaption = false;
    const handler = createSocialV2MediaRoutes({
      ROOT: tmpDir,
      currentMode: 'reserved2',
      cfg: { socialV2: { enabled: true, tools: { sendGeneratedImage: true } } },
      canonicalV2Key: (k) => k,
      modeAllowed: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      agentTokenOk: () => true,
      getSocialV2State: () => ({ unread: [], activeImageTask: null }),
      shouldBlockSilentReply: () => false,
      isOwnerChatSessionKey: () => true,
      isOwnerUser: () => true,
      botPermissions: { evaluate: () => ({ allowed: true }), releaseImageQuota: () => {} },
      refImageStore: { imagegenGuard: { checkAndReserve: () => ({ allowed: true }), rollback: () => {}, isAllowed: () => true, evaluate: () => ({ allowed: true }) } },
      sendGeneratedImageV2: async (key, filePath) => {
        sentImages.push({ key, filePath });
        return { messageId: 'img-1' };
      },
      sendMessagesV2: async (key, messages) => {
        if (shouldFailCaption) throw new Error('caption send error');
        sentTexts.push({ key, messages });
        return messages;
      },
      recordSentMessagesV2: () => {},
      log: () => {},
      appendActivity: () => {},
    });

    const invoke = async (body) => {
      let out = null;
      const handled = await handler(
        { method: 'POST', headers: { 'x-agent-token': 'test-tok' } },
        {},
        new URL('http://127.0.0.1/api/socialV2/send-generated-image'),
        {
          readBody: async () => body,
          sendJson: (payload, status = 200) => { out = { payload, status }; },
        },
      );
      return { handled, out };
    };

    const r1 = await invoke({ key: 'qq:private:10001', imagePath: imgFile, caption: '画好啦，看看喜不喜欢～' });
    assert.equal(r1.handled, true);
    assert.equal(r1.out.status, 200);
    assert.equal(r1.out.payload.ok, true);
    assert.equal(r1.out.payload.captionSent, true);
    assert.equal(sentImages.length, 1);
    assert.deepEqual(sentTexts, [{ key: 'qq:private:10001', messages: ['画好啦，看看喜不喜欢～'] }]);

    shouldFailCaption = true;
    const r2 = await invoke({ key: 'qq:private:10001', imagePath: imgFile, caption: '失败不回滚' });
    assert.equal(r2.out.status, 200);
    assert.equal(r2.out.payload.ok, true);
    assert.equal(r2.out.payload.captionSent, undefined);
    assert.equal(sentImages.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
