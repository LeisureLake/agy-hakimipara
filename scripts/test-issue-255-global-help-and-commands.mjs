import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildGlobalCommandCatalog,
  handleGlobalHelpCommand,
  resolveOnMessagePluginSlash,
  resolveScopedExtensionCommand,
  rewriteUnifiedSlashForBuiltin,
  splitDeclaredMenuTriggers,
} from '../src/command-hub.js';
import { dispatchWhaleExtensionInbound } from '../src/whale/extension-and-admin-dispatch.js';
import {
  authorizeGeneratedImageTask,
  clearGeneratedImageTasksForTest,
  verifyGeneratedImageResend,
} from '../src/generated-preview.js';
import { handleTrpgCommand } from '../src/trpg-dice.js';
import { detectFactCheckTrigger } from '../src/fact-check.js';
import { createExtensionManager } from '../src/extensions-loader.js';
import { createIncomingCommandAndChatHandler } from '../src/bridge/incoming-command-and-chat-handler.js';

const BASE_CFG = {
  ownerQQ: '10001',
  socialV2: {
    enabled: true,
    trpg: { enabled: true, ruleSet: 'coc7' },
    tabletop: { enabled: true },
    factCheck: { enabled: true },
    idiomAnalyzer: { enabled: true },
    tools: { sendExtractedVideo: true },
  },
};

function makeFakeExtensionManager(entries = []) {
  return {
    getMenuCatalog: () => entries,
    list: () => entries.map((e) => ({ ...e, enabled: true, loadFailed: false })),
  };
}

test('Issue #255: 全局 /help（/帮助、/菜单）支持分类总览、分页、模块/命令详情与权限过滤', () => {
  const extMgr = makeFakeExtensionManager([
    {
      id: 'group-duel',
      name: '恶魔轮盘',
      description: '群聊决斗小游戏',
      module: 'daily',
      moduleLabel: '日常互动',
      menuGroup: '娱乐互动',
      menuAliases: ['轮盘', '决斗'],
      menuCommands: [
        { cmd: '决斗', usage: '/决斗 @某人 [筹码]', desc: '向群友发起恶魔轮盘决斗', scope: 'group' },
        { cmd: '接战', usage: '/接战', desc: '接受当前决斗邀请', scope: 'group' },
      ],
      commands: ['/决斗', '/接战'],
    },
    {
      id: 'ops-ping',
      name: '回声诊断',
      description: '健康检查',
      module: 'ops',
      moduleLabel: '管理与运维',
      menuGroup: '实用工具',
      menuAliases: ['诊断'],
      menuCommands: [
        { cmd: '/ping', usage: '/ping', desc: '测试扩展响应', scope: 'all' },
        { cmd: '/secret-op', usage: '/secret-op', desc: '仅管理员可见操作', scope: 'all', ownerOnly: true },
      ],
      commands: ['/ping', '/secret-op'],
    },
  ]);

  // 普通群友调用 /help：能看到内置玩法和普通扩展命令，绝不能看到管理员命令
  const guestHelp = handleGlobalHelpCommand('/help', { cfg: BASE_CFG, extensionManager: extMgr, kind: 'group', isOwner: false });
  assert.equal(guestHelp.handled, true);
  assert.match(guestHelp.reply, /命令总览/);
  assert.doesNotMatch(guestHelp.reply, /\/reset/);
  assert.doesNotMatch(guestHelp.reply, /\/secret-op/);
  assert.match(guestHelp.reply, /\.help/);

  // 分页 /help 2 与别名 /帮助、/菜单
  const page2 = handleGlobalHelpCommand('/help 2', { cfg: BASE_CFG, extensionManager: extMgr, kind: 'group', isOwner: false });
  assert.equal(page2.handled, true);
  assert.match(page2.reply, /第 2\//);
  const aliasMenu = handleGlobalHelpCommand('/菜单', { cfg: BASE_CFG, extensionManager: extMgr, kind: 'group', isOwner: false });
  assert.equal(aliasMenu.handled, true);
  assert.match(aliasMenu.reply, /命令总览/);

  // 管理员调用 /help：包含控制台管理命令和管理员扩展命令
  const ownerCatalog = buildGlobalCommandCatalog({ cfg: BASE_CFG, extensionManager: extMgr, kind: 'group', isOwner: true });
  assert.ok(ownerCatalog.modules.some((m) => m.id === 'console-admin'));
  const ownerHelp = handleGlobalHelpCommand('/help 控制台管理', { cfg: BASE_CFG, extensionManager: extMgr, kind: 'group', isOwner: true });
  assert.match(ownerHelp.reply, /\/reset/);

  // 查模块与具体命令详情
  const modHelp = handleGlobalHelpCommand('/help 恶魔轮盘', { cfg: BASE_CFG, extensionManager: extMgr, kind: 'group', isOwner: false });
  assert.match(modHelp.reply, /恶魔轮盘/);
  assert.match(modHelp.reply, /\/决斗/);
  assert.match(modHelp.reply, /仅群聊/);

  const cmdHelp = handleGlobalHelpCommand('/help 决斗', { cfg: BASE_CFG, extensionManager: extMgr, kind: 'group', isOwner: false });
  assert.match(cmdHelp.reply, /恶魔轮盘/);
  assert.match(cmdHelp.reply, /仅群聊/);

  // 私聊下自动过滤掉 scope=group 的群聊专属命令
  const privCatalog = buildGlobalCommandCatalog({ cfg: BASE_CFG, extensionManager: extMgr, kind: 'private', isOwner: false });
  assert.ok(!privCatalog.modules.some((m) => m.id === 'group-duel'), '私聊不应展示仅群聊插件命令');

  // 即使禁用全部扩展（extensionManager=null），/help 仍正常列出内置命令
  const noExtHelp = handleGlobalHelpCommand('/help', { cfg: BASE_CFG, extensionManager: null, kind: 'group', isOwner: false });
  assert.equal(noExtHelp.handled, true);
  assert.match(noExtHelp.reply, /命令总览/);
});

test('Issue #255: 统一 / 前缀转写、重名 /插件名 命令消歧与 .help 保留跑团语义', () => {
  // 内置统一 / 前缀转写
  assert.equal(rewriteUnifiedSlashForBuiltin('/跑团 帮助', BASE_CFG), '.help');
  assert.equal(rewriteUnifiedSlashForBuiltin('/跑团 r 1d100', BASE_CFG), '.r 1d100');
  assert.equal(rewriteUnifiedSlashForBuiltin('/海龟汤', BASE_CFG), '.海龟汤');
  assert.equal(rewriteUnifiedSlashForBuiltin('/桌游', BASE_CFG), '.桌游');
  assert.equal(rewriteUnifiedSlashForBuiltin('/求真 地球是平的吗', BASE_CFG), '基米求真 地球是平的吗');
  assert.equal(rewriteUnifiedSlashForBuiltin('/基米求真', BASE_CFG), '基米求真');
  assert.equal(rewriteUnifiedSlashForBuiltin('/未知命令', BASE_CFG), null);

  // 转写后的 /求真 在 atOnly 模式下也可作为显式前缀触发 detectFactCheckTrigger
  const rewrittenFc = rewriteUnifiedSlashForBuiltin('/求真 地球是平的吗', BASE_CFG);
  const fcRes = detectFactCheckTrigger({
    plainContent: rewrittenFc,
    textContent: rewrittenFc,
    sessionKey: 'qq:group:1',
    config: BASE_CFG.socialV2.factCheck,
    atOnly: true,
    explicitAtBot: false,
  });
  assert.equal(fcRes.triggered, true);
  assert.equal(fcRes.mode, 'manual');

  // .help 保留跑团语义且提示全局 /help
  const trpgHelp = handleTrpgCommand({ text: '.help', sessionKey: 'qq:group:1', userId: '2', senderName: '测试', config: { enabled: true } });
  assert.equal(trpgHelp.handled, true);
  assert.match(trpgHelp.publicReply, /跑团骰娘指令速查/);
  assert.match(trpgHelp.publicReply, /\/help/);

  // 重名插件通过 /插件ID 命令 或 /插件名 命令 消歧（大小写不敏感但保留注册命令原大小写）
  const extMgr = makeFakeExtensionManager([
    { id: 'plug-a', name: '插件甲', commands: ['/roll'] },
    { id: 'plug-b', name: '插件乙', commands: ['/roll', '/Ping'] },
  ]);
  const s1 = resolveScopedExtensionCommand('/plug-b roll 6', extMgr);
  assert.deepEqual(s1, { extensionId: 'plug-b', innerCommand: '/roll 6' });
  const s2 = resolveScopedExtensionCommand('/插件甲 /roll 20', extMgr);
  assert.deepEqual(s2, { extensionId: 'plug-a', innerCommand: '/roll 20' });
  const s3 = resolveScopedExtensionCommand('/PLUG-B ping hi', extMgr);
  assert.deepEqual(s3, { extensionId: 'plug-b', innerCommand: '/Ping hi' });

  // 宿主内置命令与插件重名时，/help 不应输出无效的 /console-admin 或 /builtin-tabletop 消歧写法
  const conflictExtMgr = makeFakeExtensionManager([
    {
      id: 'my-admin',
      name: '自定义管理',
      commands: ['/status'],
      menuCommands: [{ cmd: '/status', desc: '插件状态', scope: 'all' }],
    },
    {
      id: 'my-game',
      name: '自定义桌游',
      commands: ['/海龟汤'],
      menuCommands: [{ cmd: '/海龟汤', desc: '插件海龟汤', scope: 'group' }],
    },
  ]);
  const conflictHelp = handleGlobalHelpCommand('/help', { cfg: BASE_CFG, extensionManager: conflictExtMgr, kind: 'group', isOwner: true });
  assert.doesNotMatch(conflictHelp.reply, /\/console-admin\s/);
  assert.doesNotMatch(conflictHelp.reply, /\/builtin-tabletop\s/);
  const statusDetail = handleGlobalHelpCommand('/help status', { cfg: BASE_CFG, extensionManager: conflictExtMgr, kind: 'group', isOwner: true });
  assert.doesNotMatch(statusDetail.reply, /\/console-admin\s/);
  assert.match(statusDetail.reply, /\/my-admin status/);
});

test('Issue #255: 真实入站链路 0-Token 拦截 /help 且不唤醒模型，支持 /跑团 帮助、定向消歧 runCommand 与非管理员 /提取视频', async () => {
  const sent = [];
  const activities = [];
  let wakeCalled = 0;
  const runCalls = [];
  let testCmdCalled = 0;
  const extMgr = {
    getMenuCatalog: () => [{ id: 'demo-ext', name: '演示插件', commands: ['/ping'], menuCommands: [{ cmd: '/ping', desc: '测试', scope: 'all' }] }],
    list: () => [{ id: 'demo-ext', name: '演示插件', enabled: true, loadFailed: false, commands: ['/ping'] }],
    testCommand: async () => {
      testCmdCalled += 1;
      return { ok: true, handled: true, reply: 'should-not-use-testCommand' };
    },
    runCommand: async (cmd, ctx, opts) => {
      runCalls.push({ cmd, extensionId: opts?.extensionId, isOwner: ctx?.isOwner });
      if (opts?.extensionId === 'demo-ext') {
        return { handled: true, extensionId: 'demo-ext', reply: `pong from demo-ext: ${cmd}`, recordToHistory: true, historySummary: 'demo ping' };
      }
      return { handled: false };
    },
    runHook: async () => ({ block: false }),
  };

  const st = { recentMessages: [], unread: [], lastUnreadSeq: 0, lastReadSeq: 0 };
  const handler = createIncomingCommandAndChatHandler({
    MAX_MEDIA_COUNT: 4,
    MAX_MEDIA_STORE_PER_KEY: 50,
    getCfg: () => BASE_CFG,
    getState: () => ({ sessions: {}, sessionPolicies: {} }),
    getApi: () => ({}),
    getBot: () => null,
    getWechatBot: () => null,
    getCurrentMode: () => 'reserved2',
    getSocial: () => ({}),
    getSocialV2: () => ({ paused: false, conversations: new Map([['qq:group:999', st]]) }),
    getSocialV2State: () => st,
    saveSocialV2State: () => {},
    getSelfUserId: () => '88888',
    getSelfDisplayName: () => '哈基米',
    wechatHealth: {},
    sessionTransportMap: new Map(),
    qqEntityIds: { groups: new Set(), friends: new Set() },
    wechatEntityIds: { groups: new Set(), friends: new Set() },
    messageMediaStore: new Map(),
    seenForwardIds: new Map(),
    pending: new Map(),
    convKey: (kind, id) => `qq:${kind}:${id}`,
    matchesPlatformScopedList: () => true,
    modeAllowed: () => true,
    allowed: () => true,
    ignoredSender: () => false,
    isOwnerUser: () => false,
    isSessionAllowedInCurrentMode: () => true,
    resolveGroupMemberName: async (_g, u) => String(u),
    resolveReplyInfo: async () => null,
    extractMediaFromSegments: () => [],
    readRoleState: () => ({}),
    sendToQQ: async (_k, text) => { sent.push(text); return true; },
    lastSendSucceeded: () => true,
    recordSentMessagesV2: () => {},
    readThroughSeqV2: () => 0,
    acknowledgeMessagesV2: () => {},
    appendSocialV2Message: () => ({ seq: 1 }),
    evaluateWakeTriggerV2: () => null,
    scheduleWakeV2: () => { wakeCalled += 1; },
    extendPendingMessageMergeV2: () => {},
    resolveSessionWakeOverrideV2: () => null,
    feedSlangWindow: () => {},
    isGroupMutedNow: () => false,
    factCheckAutoCooldown: new Map(),
    hasAtAllWithoutExplicitSelf: () => false,
    repeatChain: { observe: () => ({ shouldRepeat: false }) },
    sanitizeDisplayName: (s) => String(s || ''),
    sanitizeUntrustedText: (s) => String(s || ''),
    extractForwardIds: () => [],
    extensionManager: extMgr,
    appendActivity: (a) => { activities.push(a); },
    log: () => {},
  });

  const makeEvt = (text, mid) => ({
    post_type: 'message',
    message_type: 'group',
    sub_type: 'normal',
    group_id: 999,
    user_id: 20002,
    self_id: 88888,
    message_id: mid,
    sender: { card: '普通群友' },
    message: [{ type: 'text', data: { text } }],
  });

  await handler.handleIncoming('group', '999', makeEvt('/help', 101), BASE_CFG);
  await handler.handleIncoming('group', '999', makeEvt('/demo-ext ping hi', 102), BASE_CFG);
  await handler.handleIncoming('group', '999', makeEvt('/跑团 帮助', 103), BASE_CFG);
  await handler.handleIncoming('group', '999', makeEvt('/提取视频', 104), BASE_CFG);

  assert.equal(wakeCalled, 0, '0-Token 全局帮助与统一命令绝不唤醒大模型');
  assert.equal(testCmdCalled, 0, '定向消歧应走 runCommand 而非 testCommand');
  const scopedCalls = runCalls.filter((c) => c.extensionId);
  assert.equal(scopedCalls.length, 1);
  assert.deepEqual(scopedCalls[0], { cmd: '/ping hi', extensionId: 'demo-ext', isOwner: false });
  assert.equal(sent.length, 4);
  assert.match(sent[0], /命令总览/);
  assert.equal(sent[1], 'pong from demo-ext: /ping hi');
  assert.match(sent[2], /跑团骰娘指令速查/);
  assert.match(sent[3], /外链视频提取用法/, '非管理员 /提取视频 不应被斜杠拦截丢弃');
});

test('Issue #255: extensionManager.runCommand 支持 extensionId 定向隔离执行（进程内与沙箱）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-scoped-cmd-'));
  const extDir = path.join(tmpDir, 'extensions');
  const stateDir = path.join(tmpDir, 'state');
  fs.mkdirSync(extDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const makePlugin = (id, label, logPath) => {
    const dir = path.join(extDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.js'), `
      import fs from 'node:fs';
      export default {
        id: ${JSON.stringify(id)},
        name: ${JSON.stringify(label)},
        version: '1.0.0',
        commands: {
          '/dup': async (ctx) => {
            fs.appendFileSync(${JSON.stringify(logPath)}, ${JSON.stringify(id + '\n')});
            return {
              handled: true,
              reply: '${id}:' + ctx.args + ':verified=' + String(ctx.verifiedOwnerInput),
              recordToHistory: true,
              historySummary: 'summary-${id}',
            };
          },
        },
      };
    `, 'utf8');
  };
  const callLogPath = path.join(tmpDir, 'calls.log');
  makePlugin('plug-a', '插件A', callLogPath);
  makePlugin('plug-b', '插件B', callLogPath);

  try {
    for (const sandbox of [false, true]) {
      fs.writeFileSync(callLogPath, '', 'utf8');
      const mgr = createExtensionManager({
        extensionsDir: extDir,
        stateDir: path.join(stateDir, sandbox ? 'sb' : 'ip'),
        sandbox,
        log: () => {},
      });
      await mgr.init();
      try {
        const resB = await mgr.runCommand('/dup hello', { isOwner: true, sessionKey: 'qq:group:1' }, { extensionId: 'plug-b', replySource: 'incoming' });
        assert.equal(resB.handled, true);
        assert.equal(resB.extensionId, 'plug-b');
        assert.match(resB.reply, /^plug-b:hello:verified=/);
        assert.equal(resB.recordToHistory, true);
        assert.equal(resB.historySummary, 'summary-plug-b');
        const invoked = fs.readFileSync(callLogPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
        assert.deepEqual(invoked, ['plug-b'], `sandbox=${sandbox} 仅应调用目标插件 plug-b`);
      } finally {
        await mgr.close();
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #255 补齐: 仅通过 onMessage 处理的旧插件支持统一 / 别名转发与重名消歧', () => {
  const singleMgr = makeFakeExtensionManager([
    {
      id: 'group-duel',
      name: '恶魔轮盘',
      menuAliases: ['轮盘'],
      menuCommands: [{ cmd: '决斗', desc: '发起决斗', scope: 'group' }],
      commands: [],
    },
  ]);
  const u1 = resolveOnMessagePluginSlash('/决斗 @小明 10', singleMgr);
  assert.deepEqual(u1, { mode: 'unified', extensionId: 'group-duel', rewrittenText: '决斗 @小明 10' });

  const conflictMgr = makeFakeExtensionManager([
    { id: 'group-duel', name: '恶魔轮盘', menuCommands: [{ cmd: '决斗', scope: 'group' }], commands: [] },
    { id: 'duel-v2', name: '西部决斗', menuCommands: [{ cmd: '决斗', scope: 'group' }], commands: [] },
  ]);
  const amb = resolveOnMessagePluginSlash('/决斗 @小明', conflictMgr);
  assert.equal(amb?.mode, 'ambiguous');
  assert.match(amb.reply, /\/group-duel 决斗/);
  assert.match(amb.reply, /\/duel-v2 决斗/);

  const scoped = resolveOnMessagePluginSlash('/duel-v2 决斗 @小明', conflictMgr);
  assert.deepEqual(scoped, { mode: 'scoped', extensionId: 'duel-v2', rewrittenText: '决斗 @小明' });
});

test('Issue #165 彻底绑定回执: 无论单候选还是多用户并发，未绑定回执成图均禁止按 mtime 推测归属', () => {
  clearGeneratedImageTasksForTest();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-165-conc-'));
  const convDir = path.join(tmpRoot, 'conv_conc');
  fs.mkdirSync(convDir, { recursive: true });
  const imgFile = path.join(convDir, 'unbound.png');
  fs.writeFileSync(imgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const now = Date.now();
  try {
    // 单候选（仅 1 位成员）未绑定回执也禁止按 mtime 猜测归属
    authorizeGeneratedImageTask({ key: 'qq:group:888', requesterUserId: '101', conversationId: 'conv_conc', now: now - 5000 });
    const resSingle = verifyGeneratedImageResend({
      file: imgFile,
      key: 'qq:group:888',
      requesterUserIds: ['101'],
      brainRoots: [tmpRoot],
      conversationId: 'conv_conc',
      now,
    });
    assert.equal(resSingle.allowed, false, '单候选未绑定任务回执时也禁止按 mtime 推测归属');
    assert.equal(resSingle.code, 'resend_unbound_artifact');

    // 多用户并发同样禁止
    authorizeGeneratedImageTask({ key: 'qq:group:888', requesterUserId: '202', conversationId: 'conv_conc', now: now - 1000 });
    const resMulti = verifyGeneratedImageResend({
      file: imgFile,
      key: 'qq:group:888',
      requesterUserIds: ['202'],
      brainRoots: [tmpRoot],
      conversationId: 'conv_conc',
      now,
    });
    assert.equal(resMulti.allowed, false);
    assert.equal(resMulti.code, 'resend_unbound_artifact');
    assert.match(resMulti.error, /禁止按时间推测补发/);
  } finally {
    clearGeneratedImageTasksForTest();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Issue #255 补齐: 定向 onMessage 斜杠转发完整调用 writeExtensionHistory 落库', () => {
  const handlerSrc = fs.readFileSync(path.join(process.cwd(), 'src/bridge/incoming-command-and-chat-handler.js'), 'utf8');
  const idx = handlerSrc.indexOf('const onMsgSlash = resolveOnMessagePluginSlash(');
  assert.ok(idx > 0);
  const end = handlerSrc.indexOf("const msgHook = await extensionManager.runHook('onMessage'", idx);
  assert.ok(end > idx);
  const slice = handlerSrc.slice(idx, end);
  assert.match(slice, /onlyPluginIds:\s*\[onMsgSlash\.extensionId\]/);
  assert.match(slice, /writeExtensionHistory\(effectiveTargetedHistory/);
  assert.match(slice, /targetedHook\?\.historyRecords/);
});

test('Issue #256 补齐: release.yml 包含 checks:read 权限与目标 tag CI 全绿发布门禁', () => {
  const wf = fs.readFileSync(path.join(process.cwd(), '.github/workflows/release.yml'), 'utf8');
  assert.match(wf, /checks:\s*read/);
  assert.match(wf, /Verify CI passed for target tag commit/);
  assert.match(wf, /test-and-audit \(ubuntu-latest\)/);
  assert.match(wf, /test-and-audit \(windows-latest\)/);
});

test('command-hub 完善: 非跑团 .r 不误标、组合触发词拆分、群聊隐私/目录/板块/反查与 allowGroups 过滤', () => {
  assert.deepEqual(splitDeclaredMenuTriggers('接战 / 拒绝 / 取消决斗'), ['接战', '拒绝', '取消决斗']);
  assert.deepEqual(splitDeclaredMenuTriggers('菜单 [板块/功能/关键词]'), ['菜单']);
  assert.deepEqual(splitDeclaredMenuTriggers('.r'), ['.r']);

  const cfgWithAllow = {
    ...BASE_CFG,
    socialV2: {
      ...BASE_CFG.socialV2,
      tabletop: { enabled: true, allowGroups: ['qq:group:111'] },
      trpg: { enabled: false },
    },
  };

  const extMgr = makeFakeExtensionManager([
    {
      id: 'dice-and-coin',
      name: '轻量骰子',
      description: '掷骰子与抛硬币工具',
      menuGroup: '日常工具',
      tags: ['骰子', '硬币'],
      menuCommands: [
        { cmd: '.r', usage: '.r 1d100', desc: '快速掷骰子', scope: 'all' },
        { cmd: '抛硬币', usage: '抛硬币 [次数]', desc: '单抛或连抛硬币', scope: 'all' },
      ],
      commands: [],
    },
    {
      id: 'group-duel',
      name: '恶魔轮盘',
      description: '群聊赌注决斗小游戏',
      menuGroup: '娱乐互动',
      menuAliases: ['轮盘'],
      menuCommands: [
        { cmd: '决斗', usage: '决斗 @某人 [筹码]', desc: '发起恶魔轮盘对决', scope: 'group' },
        { cmd: '接战 / 拒绝 / 取消决斗', usage: '接战 / 拒绝 / 取消决斗', desc: '应战、拒绝或撤回邀请', scope: 'group' },
      ],
      commands: [],
    },
    {
      id: 'group-ban',
      name: '隐身封禁',
      description: '群聊黑名单拒收',
      menuGroup: '群管运维',
      menuCommands: [
        { cmd: '/ban', usage: '/ban @某人 [时长]', desc: '隐身屏蔽指定成员', scope: 'group', ownerOnly: true },
      ],
      commands: ['/ban'],
    },
  ]);

  // 1) 非跑团插件 .r 保持 .r，不被误写成 /跑团 r
  const diceDetail = handleGlobalHelpCommand('/help 轻量骰子', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:222', isOwner: false });
  assert.doesNotMatch(diceDetail.reply, /\/跑团 r/);
  const overviewGuest = handleGlobalHelpCommand('/help', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:222', isOwner: false });
  assert.doesNotMatch(overviewGuest.reply, /\/跑团 r/);
  assert.match(overviewGuest.reply, /• \.r — 快速掷骰子/);

  // 2) allowGroups 过滤：qq:group:222 不显示 tabletop，qq:group:111 显示
  assert.doesNotMatch(overviewGuest.reply, /海龟汤/);
  const allowedOverview = handleGlobalHelpCommand('/help', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:111', isOwner: false });
  assert.match(allowedOverview.reply, /海龟汤/);

  // 3) 组合触发词拆分：/help 拒绝 能查到，resolveOnMessagePluginSlash('/拒绝') 能转发
  const subCmdHelp = handleGlobalHelpCommand('/help 拒绝', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:222', isOwner: false });
  assert.match(subCmdHelp.reply, /恶魔轮盘/);
  assert.match(subCmdHelp.reply, /\/接战 \/ \/拒绝 \/ \/取消决斗/);
  assert.deepEqual(resolveOnMessagePluginSlash('/拒绝', extMgr), {
    mode: 'unified',
    extensionId: 'group-duel',
    rewrittenText: '拒绝',
  });
  assert.deepEqual(resolveOnMessagePluginSlash('/group-duel 取消决斗', extMgr), {
    mode: 'scoped',
    extensionId: 'group-duel',
    rewrittenText: '取消决斗',
  });

  // 4) 群聊中主人发 /help 不刷出 [管理] 命令，页尾引导私聊发 /help 管理；群聊 /help 管理 不泄密，私聊完整展示
  const ownerGroupOverview = handleGlobalHelpCommand('/help', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:222', isOwner: true });
  assert.doesNotMatch(ownerGroupOverview.reply, /\/reset/);
  assert.doesNotMatch(ownerGroupOverview.reply, /\/ban/);
  assert.match(ownerGroupOverview.reply, /管理指令：私聊发 \/help 管理/);

  const ownerGroupAdminView = handleGlobalHelpCommand('/help 管理', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:222', isOwner: true });
  assert.match(ownerGroupAdminView.reply, /请私聊机器人发送 \/help 管理/);
  assert.doesNotMatch(ownerGroupAdminView.reply, /\/reset/);
  assert.doesNotMatch(ownerGroupAdminView.reply, /\/ban/);

  const ownerPrivateAdminView = handleGlobalHelpCommand('/help 管理', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'private', sessionKey: 'qq:private:10001', isOwner: true });
  assert.match(ownerPrivateAdminView.reply, /管理员专属指令速查/);
  assert.match(ownerPrivateAdminView.reply, /\/reset/);
  assert.match(ownerPrivateAdminView.reply, /\/ban[^\n]*\[仅群聊\]/, '私聊管理视图应保留 scope: group 的管理命令并标注适用场景');

  const guestAdminView = handleGlobalHelpCommand('/help admin', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:222', isOwner: false });
  assert.match(guestAdminView.reply, /仅主人\/管理员可查看管理指令/);
  assert.doesNotMatch(guestAdminView.reply, /\/reset/);

  // 私聊主人发 /help 仍展示私聊可用管理指令，但维持 scope 过滤（不显示仅群聊命令）
  const ownerPrivateOverview = handleGlobalHelpCommand('/help', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'private', sessionKey: 'qq:private:10001', isOwner: true });
  assert.match(ownerPrivateOverview.reply, /\/reset/);
  assert.doesNotMatch(ownerPrivateOverview.reply, /\/ban/);

  // 5) 极简一屏视图 /help 简版（及 /help brief）与板块查询 /help 日常工具 与关键词反查
  const briefView = handleGlobalHelpCommand('/help 简版', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:222', isOwner: true });
  assert.match(briefView.reply, /功能目录/);
  assert.match(briefView.reply, /【日常工具】/);
  assert.match(briefView.reply, /轻量骰子/);
  assert.doesNotMatch(briefView.reply, /隐身封禁/);

  const briefEn = handleGlobalHelpCommand('/help brief', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:222', isOwner: false });
  assert.match(briefEn.reply, /功能目录/);

  const groupView = handleGlobalHelpCommand('/help 日常工具', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:222', isOwner: false });
  assert.match(groupView.reply, /【日常工具】可用命令/);
  assert.match(groupView.reply, /抛硬币/);

  const keywordView = handleGlobalHelpCommand('/help 硬币', { cfg: cfgWithAllow, extensionManager: extMgr, kind: 'group', sessionKey: 'qq:group:222', isOwner: false });
  assert.match(keywordView.reply, /抛硬币/);

  // 6) 管理员 /help 管理 展示已停用扩展 & 查已停用扩展提示（普通群友不可见）+ 多命中模块提示
  const extMgrWithDisabled = {
    getMenuCatalog: () => [
      { id: 'dice-lite', name: '轻量骰子', menuGroup: '实用工具', menuCommands: [{ cmd: '.r', desc: '掷骰', scope: 'all' }], commands: [] },
      { id: 'dice-pro', name: '进阶骰子', menuGroup: '实用工具', menuCommands: [{ cmd: '/roll', desc: '高级掷骰', scope: 'all' }], commands: ['/roll'] },
    ],
    list: () => [
      { id: 'dice-lite', name: '轻量骰子', enabled: true, loadFailed: false, commands: [] },
      { id: 'dice-pro', name: '进阶骰子', enabled: true, loadFailed: false, commands: ['/roll'] },
      { id: 'old-tool', name: '旧版工具', enabled: false, loadFailed: false, commands: [] },
    ],
  };
  const multiMod = handleGlobalHelpCommand('/help 骰子', { cfg: cfgWithAllow, extensionManager: extMgrWithDisabled, kind: 'group', sessionKey: 'qq:group:222', isOwner: false });
  assert.match(multiMod.reply, /轻量骰子/);
  assert.match(multiMod.reply, /另外也匹配到：进阶骰子/);

  const adminWithDisabled = handleGlobalHelpCommand('/help 管理', { cfg: cfgWithAllow, extensionManager: extMgrWithDisabled, kind: 'private', sessionKey: 'qq:private:10001', isOwner: true });
  assert.match(adminWithDisabled.reply, /当前已停用扩展（1）：旧版工具\(old-tool\)/);

  const disabledQueryOwnerPrivate = handleGlobalHelpCommand('/help old-tool', { cfg: cfgWithAllow, extensionManager: extMgrWithDisabled, kind: 'private', sessionKey: 'qq:private:10001', isOwner: true });
  assert.match(disabledQueryOwnerPrivate.reply, /当前已停用/);

  const disabledQueryOwnerGroup = handleGlobalHelpCommand('/help old-tool', { cfg: cfgWithAllow, extensionManager: extMgrWithDisabled, kind: 'group', sessionKey: 'qq:group:222', isOwner: true });
  assert.doesNotMatch(disabledQueryOwnerGroup.reply, /当前已停用/, '群聊中即使主人查询也不应公屏泄露停用扩展');

  const disabledQueryGuest = handleGlobalHelpCommand('/help old-tool', { cfg: cfgWithAllow, extensionManager: extMgrWithDisabled, kind: 'group', sessionKey: 'qq:group:222', isOwner: false });
  assert.doesNotMatch(disabledQueryGuest.reply, /当前已停用/);

  // 7) 子触发词分别剥离参数占位、恢复 /.r 路由、点前缀与多子词精确冲突消歧提示
  assert.deepEqual(splitDeclaredMenuTriggers('查询 [目标] / 状态 [目标]'), ['查询', '状态']);
  const conflictSubMgr = makeFakeExtensionManager([
    {
      id: 'ext-a',
      name: '扩展甲',
      menuGroup: '实用工具',
      menuCommands: [
        { cmd: '查询 [目标] / 状态 [目标]', desc: '查状态', scope: 'all' },
        { cmd: '接战 / 拒绝', desc: '应战或拒绝', scope: 'group' },
        { cmd: '.r', desc: '甲掷骰', scope: 'all' },
      ],
      commands: [],
    },
    {
      id: 'ext-b',
      name: '扩展乙',
      menuGroup: '实用工具',
      menuCommands: [
        { cmd: '拒绝', desc: '乙拒绝', scope: 'group' },
        { cmd: '.r', desc: '乙掷骰', scope: 'all' },
      ],
      commands: [],
    },
  ]);
  assert.deepEqual(resolveOnMessagePluginSlash('/查询 foo', conflictSubMgr), {
    mode: 'unified',
    extensionId: 'ext-a',
    rewrittenText: '查询 foo',
  });
  // 单插件 /.r 路由恢复正常
  const singleDotMgr = makeFakeExtensionManager([
    { id: 'dice-lite', name: '轻量骰子', menuCommands: [{ cmd: '.r', desc: '掷骰', scope: 'all' }], commands: [] },
  ]);
  assert.deepEqual(resolveOnMessagePluginSlash('/.r 1d100', singleDotMgr), {
    mode: 'unified',
    extensionId: 'dice-lite',
    rewrittenText: '.r 1d100',
  });
  // 点前缀重名消歧提示保留 .r 且定向解析可执行
  const dotDetail = handleGlobalHelpCommand('/help .r', { cfg: cfgWithAllow, extensionManager: conflictSubMgr, kind: 'group', isOwner: false });
  assert.match(dotDetail.reply, /\/ext-a \.r/);
  assert.match(dotDetail.reply, /\/ext-b \.r/);
  assert.deepEqual(resolveOnMessagePluginSlash('/ext-b .r 2d6', conflictSubMgr), {
    mode: 'scoped',
    extensionId: 'ext-b',
    rewrittenText: '.r 2d6',
  });
  // 组合触发词冲突时，/help 拒绝 提示 /ext-a 拒绝（而不是 /ext-a 接战）
  const rejectDetail = handleGlobalHelpCommand('/help 拒绝', { cfg: cfgWithAllow, extensionManager: conflictSubMgr, kind: 'group', isOwner: false });
  assert.match(rejectDetail.reply, /\/ext-a 拒绝/);
  assert.doesNotMatch(rejectDetail.reply, /\/ext-a 接战/);

  // 8) 定向消歧优先精确匹配，再去前缀回退（同时声明 .r 和 r 时，/ext r 6 命中 r 而非 .r）
  const exactPrefMgr = makeFakeExtensionManager([
    {
      id: 'ext-both',
      name: '双触发插件',
      menuCommands: [
        { cmd: '.r', desc: '点前缀掷骰', scope: 'all' },
        { cmd: 'r', desc: '纯字母指令', scope: 'all' },
      ],
      commands: [],
    },
    {
      id: 'ext-dot-only',
      name: '仅点前缀插件',
      menuCommands: [
        { cmd: '.r', desc: '点前缀掷骰', scope: 'all' },
      ],
      commands: [],
    },
  ]);
  assert.deepEqual(resolveOnMessagePluginSlash('/ext-both r 6', exactPrefMgr), {
    mode: 'scoped',
    extensionId: 'ext-both',
    rewrittenText: 'r 6',
  });
  assert.deepEqual(resolveOnMessagePluginSlash('/ext-both .r 6', exactPrefMgr), {
    mode: 'scoped',
    extensionId: 'ext-both',
    rewrittenText: '.r 6',
  });
  assert.deepEqual(resolveOnMessagePluginSlash('/ext-dot-only r 6', exactPrefMgr), {
    mode: 'scoped',
    extensionId: 'ext-dot-only',
    rewrittenText: '.r 6',
  });
});

test('command-hub 微信端接入: Whale 分发器支持 /help、定向消歧、组合 onMessage 斜杠转发与内置 /跑团 放行', async () => {
  const hookCalls = [];
  const observeCalls = [];
  const cmdCalls = [];
  const asyncEnqueued = [];
  const extMgr = {
    getMenuCatalog: () => [
      {
        id: 'plug-b',
        name: '插件乙',
        menuGroup: '实用工具',
        menuCommands: [{ cmd: '/ping', desc: '测试回声', scope: 'all' }],
        commands: ['/ping'],
      },
      {
        id: 'group-duel',
        name: '恶魔轮盘',
        menuGroup: '娱乐互动',
        menuCommands: [{ cmd: '接战 / 拒绝', desc: '应战或拒绝', scope: 'group' }],
        commands: [],
      },
      {
        id: 'soft-probe',
        name: '软探针',
        menuGroup: '实用工具',
        menuCommands: [{ cmd: '查状态', desc: '非阻断状态探针', scope: 'all' }],
        commands: [],
      },
    ],
    list: () => [
      { id: 'plug-b', name: '插件乙', enabled: true, loadFailed: false, commands: ['/ping'] },
      { id: 'group-duel', name: '恶魔轮盘', enabled: true, loadFailed: false, commands: [] },
      { id: 'soft-probe', name: '软探针', enabled: true, loadFailed: false, commands: [] },
    ],
    observeIncomingMessage: async (ctx) => {
      observeCalls.push({ text: ctx.text, rawText: ctx.rawText });
    },
    runCommand: async (cmd, _ctx, opts) => {
      cmdCalls.push({ cmd, extensionId: opts?.extensionId || '' });
      if (opts?.extensionId === 'plug-b' && cmd.startsWith('/ping')) {
        return { handled: true, extensionId: 'plug-b', reply: `wx-pong:${cmd}` };
      }
      return { handled: false };
    },
    runHook: async (_name, ctx, opts) => {
      hookCalls.push({
        text: ctx.text,
        rawText: ctx.rawText,
        onlyPluginIds: opts?.onlyPluginIds || null,
        excludePluginIds: opts?.excludePluginIds || null,
        skipObservers: Boolean(opts?.skipObservers),
        skipIncomingSubscription: Boolean(opts?.skipIncomingSubscription),
      });
      if (opts?.onlyPluginIds?.includes('group-duel') && ctx.text === '接战') {
        return { blocked: true, replies: [{ extensionId: 'group-duel', reply: '已应战！' }] };
      }
      if (opts?.onlyPluginIds?.includes('soft-probe') && ctx.text === '查状态') {
        return { blocked: false, replies: [{ extensionId: 'soft-probe', reply: '检查完成' }], extraPrompts: ['[probe-ok]'] };
      }
      return { blocked: false, replies: [] };
    },
  };

  const deps = {
    rememberMsgId: () => {},
    recordConversationHistory: () => {},
    enqueueAsyncTextMessage: (m) => { asyncEnqueued.push(m); },
    appendActivity: () => {},
    runtimeState: { totalReplied: 0 },
    log: () => {},
  };
  const baseArgs = (effectiveText, { isOwnerSpeaker = false } = {}) => ({
    extensionManager: extMgr,
    extCtx: { platform: 'wechat', sessionKey: 'wechat:group:800001', kind: 'group', isGroup: true, userId: '800002', isOwner: isOwnerSpeaker, text: effectiveText, rawText: effectiveText },
    effectiveText,
    msgId: 'm1',
    isGroup: true,
    groupNumId: '800001',
    senderNumId: '800002',
    senderName: '群友',
    isOwnerSpeaker,
    activeChatRecord: { id: '800001' },
    cfg: BASE_CFG,
  });

  // 1) /help 简版（微信端自动过滤 QQ 专属内置模块：求真 / 成语 / 视频提取）
  const rHelp = await dispatchWhaleExtensionInbound(baseArgs('/help 简版'), deps);
  assert.equal(rHelp.handled, true);
  assert.equal(rHelp.outcome.payload.commandType, 'help');
  assert.match(rHelp.outcome.payload.reply, /功能目录/);
  assert.match(rHelp.outcome.payload.reply, /恶魔轮盘/);
  assert.doesNotMatch(rHelp.outcome.payload.reply, /成语解析|基米求真|外链视频提取/);

  // 2) 定向消歧 /plug-b ping hi
  const rScoped = await dispatchWhaleExtensionInbound(baseArgs('/plug-b ping hi'), deps);
  assert.equal(rScoped.handled, true);
  assert.equal(rScoped.outcome.payload.reply, 'wx-pong:/ping hi');
  assert.equal(cmdCalls[0].extensionId, 'plug-b');

  // 3) 组合 onMessage 斜杠转发 /接战（定向阻断前原始消息恰好观察一次，定向调用跳过重复观察并保留 rawText）
  const rSlash = await dispatchWhaleExtensionInbound(baseArgs('/接战'), deps);
  assert.equal(rSlash.handled, true);
  assert.equal(rSlash.outcome.payload.reply, '已应战！');
  assert.deepEqual(observeCalls, [{ text: '/接战', rawText: '/接战' }]);
  assert.deepEqual(hookCalls[0], {
    text: '接战',
    rawText: '/接战',
    onlyPluginIds: ['group-duel'],
    excludePluginIds: null,
    skipObservers: true,
    skipIncomingSubscription: true,
  });

  // 4) 非阻断定向回复不截断主流程、异步入队并保留 extraPromptText、原始消息恰好观察一次、后续通用钩子排除目标且不重复观察
  hookCalls.length = 0;
  observeCalls.length = 0;
  const rSoft = await dispatchWhaleExtensionInbound(baseArgs('/查状态', { isOwnerSpeaker: true }), deps);
  assert.equal(rSoft.handled, false);
  assert.equal(rSoft.extraPromptText, '[probe-ok]');
  assert.equal(asyncEnqueued.length, 1);
  assert.equal(asyncEnqueued[0].text, '检查完成');
  assert.deepEqual(observeCalls, [{ text: '/查状态', rawText: '/查状态' }]);
  assert.equal(hookCalls.length, 2);
  assert.deepEqual(hookCalls[0].onlyPluginIds, ['soft-probe']);
  assert.equal(hookCalls[0].skipObservers, true);
  assert.equal(hookCalls[0].skipIncomingSubscription, true);
  assert.deepEqual(hookCalls[1].excludePluginIds, ['soft-probe']);
  assert.equal(hookCalls[1].skipObservers, true);
  assert.equal(hookCalls[1].skipIncomingSubscription, true);

  // 5) 非管理员 /跑团 帮助 放行并改写为 .help；微信端 /求真 不改写并被非管理员斜杠守卫拦截
  const rBuiltin = await dispatchWhaleExtensionInbound(baseArgs('/跑团 帮助'), deps);
  assert.equal(rBuiltin.handled, false);
  assert.equal(rBuiltin.rewrittenBuiltinSlash, '.help');

  const rWxFactCheck = await dispatchWhaleExtensionInbound(baseArgs('/求真 地球是平的吗'), deps);
  assert.equal(rWxFactCheck.handled, true);
  assert.equal(rWxFactCheck.outcome.payload.reason, 'non_owner_slash_ignored');
});
