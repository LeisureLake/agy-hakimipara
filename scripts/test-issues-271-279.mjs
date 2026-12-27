import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

import { createConfigAndTokenGuard, formatOwnerLabel } from '../src/bridge/config-and-token-guard.js';
import { createContactsAndSessionRunner } from '../src/bridge/contacts-and-session-runner.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { createAgyDailySchedule } from '../src/agy-daily-schedule.js';
import { detectModelRefusalOutput, isDefaultInternalSummaryOutput } from '../src/v2-hybrid-speedup.js';
import {
  DEFAULT_SMART_CHIME_CONFIG,
  evaluateGroupRhythmGuardrails,
  evaluateGroupSmartChime,
  normalizeSmartChimeConfig,
  observeSmartChimeIncoming,
  recordSmartChimeReply,
} from '../src/group-enhancements.js';

test('Issue #275: loadConfig 正确透传 agy.autoCleanupArchivedHours（0/正数/非法值边界）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-275-'));
  const file = path.join(root, 'config.json');
  try {
    const loadWith = (val) => {
      fs.writeFileSync(file, JSON.stringify(val === undefined ? {} : { agy: { autoCleanupArchivedHours: val } }), 'utf8');
      return createConfigAndTokenGuard({
        ROOT: root,
        CONFIG_PATH: file,
        log() {},
        safeResolveAgyBinary: () => '',
        setRoleInjectMaxChars() {},
      }).loadConfig().agy.autoCleanupArchivedHours;
    };
    assert.equal(loadWith(undefined), 0);
    assert.equal(loadWith(0), 0);
    assert.equal(loadWith(-5), 0);
    assert.equal(loadWith('bad'), 0);
    assert.equal(loadWith(8), 8);
    assert.equal(loadWith(720), 720);
    assert.equal(loadWith(99999), 8760);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Issue #278: formatOwnerLabel 支持自定义 ownerTitle / subAdminTitle 并默认向后兼容', () => {
  assert.equal(formatOwnerLabel({ ownerQQ: '10001' }, { key: 'qq:group:1', userId: '10001', isOwner: true }), '管理员（ownerQQ 10001）');
  assert.equal(formatOwnerLabel({ ownerQQ: '10001' }, { key: 'qq:group:1', userId: '20002', isOwner: true }), '副管理员（adminQQ 20002）');
  assert.equal(formatOwnerLabel({ ownerQQ: '10001', ownerTitle: '主人\n' }, { key: 'qq:group:1', userId: '10001', isOwner: true }), '主人（ownerQQ 10001）');
  assert.equal(formatOwnerLabel({ ownerQQ: '10001', ownerTitle: '哥哥' }, { key: 'wechat:private:8001', userId: '8001', isOwner: true }), '哥哥（微信 8001）');
  assert.equal(formatOwnerLabel({ ownerQQ: '10001', subAdminTitle: '管家' }, { key: 'qq:group:1', userId: '20002', isOwner: true }), '管家（adminQQ 20002）');
  assert.equal(formatOwnerLabel({ ownerQQ: '10001', ownerTitle: '主人' }, { key: 'qq:group:1', userId: '30003', isOwner: false }), '');
});

test('Issue #279: AGY 每日日程 LLM 超时默认放宽至 75s 且支持 llmTimeoutMs 配置与失败原因回传', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-279-'));
  try {
    let capturedTimeout = 0;
    const store = createAgyDailySchedule({
      rootDir: dir,
      stateDir: dir,
      log() {},
      chatJsonFn: async (opts) => {
        capturedTimeout = opts.timeoutMs;
        throw new Error('upstream timeout simulated');
      },
    });
    const day = await store.generateDay({
      dateStr: '2026-12-26',
      force: true,
    });
    assert.equal(capturedTimeout, 75_000, '默认 LLM 日程生成超时应放宽至 75s');
    assert.equal(day.source, 'local');
    assert.match(String(day.llmFallbackReason || ''), /upstream timeout simulated/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Issue #274: detectModelRefusalOutput 精准拦截中英文上游拒答模板且绝不误杀正常口语', () => {
  assert.ok(detectModelRefusalOutput('I cannot fulfill this request due to safety policies.'));
  assert.ok(detectModelRefusalOutput('As an AI language model, I cannot assist with that.'));
  assert.ok(detectModelRefusalOutput('我无法满足此请求。根据我的安全准则，我不能提供该内容。'));
  assert.ok(detectModelRefusalOutput('PROHIBITED_CONTENT'));
  assert.equal(isDefaultInternalSummaryOutput('As an AI language model, I cannot fulfill this request.'), true);

  // 正常角色口语绝不误杀
  assert.equal(detectModelRefusalOutput('我不能去吃了，刚点完外卖'), null);
  assert.equal(detectModelRefusalOutput('哼我才不帮你写作业呢'), null);
  assert.equal(detectModelRefusalOutput('我无法理解你的脑回路哈哈'), null);
  assert.equal(isDefaultInternalSummaryOutput('我不能去吃了，刚点完外卖'), false);
});

test('Issue #271 & #273: noOwnerBrakeWindowSec 滑动窗口自动衰减恢复，以及 SmartChime 发言后余温窗口 Follow-up Boost', () => {
  const now = Date.UTC(2026, 11, 25, 6, 0, 0); // 北京时间 14:00，非夜间静默
  const cfg = normalizeSmartChimeConfig({
    ...DEFAULT_SMART_CHIME_CONFIG,
    chimeProbability: 0.12,
    chimeCooldownSec: 30,
    topicRelevanceThreshold: 0.35,
    noOwnerStreakBrake: 3,
    noOwnerBrakeWindowSec: 600,
    followUpWindowSec: 180,
    followUpCooldownSec: 4,
    followUpBoostProb: 0.75,
  });

  // 1) #271: 窗口内连续 3 次无主人回复触发 no_owner_brake；超过 600s 自动恢复；主人发言立刻清零
  const st = {};
  recordSmartChimeReply(st, { now: now - 120_000 });
  recordSmartChimeReply(st, { now: now - 60_000 });
  recordSmartChimeReply(st, { now: now - 10_000 });
  assert.equal(evaluateGroupRhythmGuardrails({ st, config: cfg, isOwner: false, now }).blockedReason, 'no_owner_brake');
  assert.equal(evaluateGroupRhythmGuardrails({ st, config: cfg, isOwner: false, now: now + 601_000 }).allowed, true, '超过 noOwnerBrakeWindowSec 后应自动恢复');
  observeSmartChimeIncoming(st, { isOwner: true, now });
  assert.equal(evaluateGroupRhythmGuardrails({ st, config: cfg, isOwner: false, now }).allowed, true);

  // 2) #273: 刚发言 10s 后群友短句接茬，余温期缩短冷却至 4s、抬高概率至 0.75 且放宽短句门槛
  const st2 = { smartChimeLastAt: now - 10_000 };
  const recentWithSelf = [
    { isSelf: true, sender: '我', text: '今天这天气适合喝奶茶', time: now - 10_000 },
    { isSelf: false, sender: '群友A', text: '我也想去买一杯奶茶', time: now - 2_000 },
  ];
  const resFollow = evaluateGroupSmartChime({
    st: st2,
    config: cfg,
    isOwner: false,
    plainContent: '真的假的我也想去',
    recentMessages: recentWithSelf,
    now,
    rng: () => 0.5, // 0.5 > 常规 0.12，但 < 余温 0.75
  });
  assert.equal(resFollow.allowed, true);
  assert.equal(resFollow.reason, 'follow_up_boost');
  assert.equal(resFollow.followUpActive, true);

  // 3) chimeProbability = 0 时尊重关闭语义，不触发余温加成
  const resZero = evaluateGroupSmartChime({
    st: { smartChimeLastAt: now - 10_000 },
    config: { ...cfg, chimeProbability: 0 },
    isOwner: false,
    plainContent: '真的假的我也想去',
    recentMessages: recentWithSelf,
    now,
    rng: () => 0.01,
  });
  assert.equal(resZero.allowed, false);
  assert.equal(resZero.blockedReason, 'zero_probability');
});

test('Issue #272: guard-hook.mjs 默认拒绝外部 MCP，配置 security.allowedExternalMcpServers 后精确放行调用与 schema 读取', () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-272-data-'));
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-272-home-'));
  const guardPath = path.join(process.cwd(), 'cat-workspace/.agents/plugins/qq-cat-runtime/guard-hook.mjs');
  const schemaFile = path.join(tmpHome, '.gemini', 'antigravity', 'mcp', 'story-mcp', 'search_story.json');
  fs.mkdirSync(path.dirname(schemaFile), { recursive: true });
  fs.writeFileSync(schemaFile, '{"name":"search_story"}', 'utf8');
  const runHook = (toolCall) => {
    const out = execFileSync(process.execPath, [guardPath], {
      input: JSON.stringify({ conversationId: 'conv-group-test', cwd: path.join(process.cwd(), 'cat-workspace'), toolCall }),
      env: { ...process.env, QQ_CAT_DATA_DIR: tmpData, USERPROFILE: tmpHome, HOME: tmpHome },
      encoding: 'utf8',
    });
    return JSON.parse(out.trim());
  };
  try {
    // 默认 fail-closed：未配置白名单时拒绝 story-mcp 调用与 schema 读取
    fs.writeFileSync(path.join(tmpData, 'config.json'), JSON.stringify({}), 'utf8');
    const denyCall = runHook({ name: 'call_mcp_tool', args: { ServerName: 'story-mcp', ToolName: 'search_story', Arguments: {} } });
    assert.equal(denyCall.decision, 'deny');
    const denySchema = runHook({ name: 'read_file', args: { Path: schemaFile } });
    assert.equal(denySchema.decision, 'deny');

    // 配置 security.allowedExternalMcpServers: ['story-mcp'] 后全部精确放行，未列出的其他外部 MCP 仍拒绝
    fs.writeFileSync(path.join(tmpData, 'config.json'), JSON.stringify({ security: { allowedExternalMcpServers: ['story-mcp'] } }), 'utf8');
    const allowCall = runHook({ name: 'call_mcp_tool', args: { ServerName: 'story-mcp', ToolName: 'search_story', Arguments: {} } });
    assert.equal(allowCall.decision, 'allow');
    const allowDirect = runHook({ name: 'mcp_story-mcp_search_story', args: {} });
    assert.equal(allowDirect.decision, 'allow');
    const allowSchema = runHook({ name: 'read_file', args: { Path: schemaFile } });
    assert.equal(allowSchema.decision, 'allow');
    const stillDenyOther = runHook({ name: 'call_mcp_tool', args: { ServerName: 'evil-mcp', ToolName: 'exec', Arguments: {} } });
    assert.equal(stillDenyOther.decision, 'deny');
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Issue #283: 人物档案手动修改公开昵称后自动锁定 nickname_locked，不被下次群名片发言覆盖，清空即恢复自动同步', async () => {
  const { createSqliteMemoryEngine } = await import('../src/memory-sqlite.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-283-'));
  const mem = createSqliteMemoryEngine({ stateDir: dir, log() {} });
  try {
    mem.recordEvent({ scope: 'qq:group:888', userId: '10086', nickname: '原群名片', text: '大家好', isSelf: false });
    assert.equal(mem.getMemberDetail({ groupId: '888', userId: '10086' }).profile.nickname, '原群名片');

    // 手动修改公开昵称 -> 自动锁定，后续群发言不覆盖
    mem.upsertProfile({ groupId: '888', userId: '10086', nickname: '阿明' });
    mem.recordEvent({ scope: 'qq:group:888', userId: '10086', nickname: '新群名片会被拦', text: '又说话了', isSelf: false });
    assert.equal(mem.getMemberDetail({ groupId: '888', userId: '10086' }).profile.nickname, '阿明');

    // 清空公开昵称（或显式解锁）-> 恢复自动同步群名片
    mem.upsertProfile({ groupId: '888', userId: '10086', nickname: '' });
    mem.recordEvent({ scope: 'qq:group:888', userId: '10086', nickname: '恢复同步后的名片', text: '再说一句', isSelf: false });
    assert.equal(mem.getMemberDetail({ groupId: '888', userId: '10086' }).profile.nickname, '恢复同步后的名片');
  } finally {
    mem.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Issue #281: ownerProactive 聚合白名单群聊近期主人互动时间与片段，避免群里刚聊完私聊误判失联', async () => {
  const { createOwnerProactiveScheduler } = await import('../src/bridge/owner-proactive-scheduler.js');
  const now = Date.now();
  const sixHoursAgo = now - 6 * 3600_000;
  const fiveMinAgo = now - 5 * 60_000;
  const socialV2 = {
    conversations: new Map([
      ['qq:private:10001', { lastIncomingAt: sixHoursAgo, lastAiReplyAt: sixHoursAgo, recentMessages: [{ isOwner: true, sender: '主人', text: '早安', time: sixHoursAgo }] }],
      ['qq:group:9001', { lastIncomingAt: fiveMinAgo, lastAiReplyAt: fiveMinAgo + 1000, recentMessages: [{ isOwner: true, sender: '主人', text: '群里刚聊完副本', time: fiveMinAgo }, { isSelf: true, sender: '我', text: '哈哈下把继续', time: fiveMinAgo + 1000 }] }],
    ]),
  };
  const sched = createOwnerProactiveScheduler({
    rootDir: process.cwd(),
    cfg: { ownerQQ: '10001', socialV2: { context: { privateReadGroupMemory: true } } },
    socialV2,
    convKey: (k) => k,
    boundedTimerDelay: (ms) => ms,
    readConfigObject: () => ({}),
    atomicWriteJson: () => {},
    getCurrentMode: () => 'reserved2',
    getDshReady: () => true,
    isOnebotOnline: () => true,
    isOwnerQqSessionKey: (k) => k === 'qq:private:10001',
    proactiveTargetEnabled: () => true,
    getSocialV2State: (k) => socialV2.conversations.get(k),
    saveSocialV2State: () => {},
    ensureWakeableV2: () => true,
    scheduleSocialReply: () => {},
    log: () => {},
  });
  const combined = sched.getCombinedOwnerContextV2();
  assert.equal(combined.lastOwnerAt, fiveMinAgo, 'lastOwnerAt 必须感知 5 分钟前在群聊的主人发言');
  assert.equal(combined.lastOwnerGroupActiveAt, fiveMinAgo);
  assert.equal(combined.lastOwnerGroupSnippet, '群里刚聊完副本');
  assert.ok(combined.recentMessages.some((m) => String(m.text || '').includes('[群聊] 群里刚聊完副本')));
});

test('Issue #280: QQ 空间支持楼中楼回复参数、追踪近期互动说说与 repliedCommentIds 去重持久化', async () => {
  const { createQzoneClient, normalizeQzoneConfig } = await import('../src/qzone-client.js');
  assert.equal(normalizeQzoneConfig({}).replyToCommentsEnabled, false);
  assert.equal(normalizeQzoneConfig({ replyToCommentsEnabled: true, maxRepliesPerFeed: 9 }).maxRepliesPerFeed, 5);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-280-'));
  const webhookCalls = [];
  try {
    const client = createQzoneClient({
      stateDir: dir,
      getConfig: () => ({
        enabled: true,
        cookieMode: 'webhook',
        webhookUrl: 'http://127.0.0.1:18999/qzone',
        replyToCommentsEnabled: true,
        maxRepliesPerFeed: 2,
      }),
      getSelfUserId: () => '469508057',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body || '{}');
        webhookCalls.push(body);
        const payload = { ok: true, tid: 'tid_self_001', comments: [] };
        return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
      },
      log: () => {},
    });

    // 1) 一级评论自动纳入近期追踪列表
    const c1 = await client.commentFeed({ tid: 'feed_abc123', targetUin: '10002', content: '这个好看呀', feedContentPreview: '今天买了新键盘' });
    assert.equal(c1.ok, true);
    assert.equal(client.getTrackedFeeds().length, 1);

    // 2) 楼中楼回复透传 commentId / replyUin 并持久化记录 repliedCommentIds 与 replyCount
    const r1 = await client.commentFeed({ tid: 'feed_abc123', targetUin: '10002', content: '对呀我也想买同款', commentId: 'cmt_99', replyUin: '10002' });
    assert.equal(r1.ok, true);
    assert.equal(webhookCalls[1].action, 'reply_comment');
    assert.equal(webhookCalls[1].commentId, 'cmt_99');
    assert.equal(webhookCalls[1].replyUin, '10002');
    assert.equal(client.hasRepliedComment('cmt_99'), true);
    assert.equal(client.getTrackedFeeds()[0].replyCount, 1);

    // 3) 控制台前端面板暴露 replyToCommentsEnabled 开关与 maxRepliesPerFeed 输入框，并分别验证回填、提交与自动保存绑定
    const socialHtml = fs.readFileSync(new URL('../public/partials/07-social-engine.html', import.meta.url), 'utf8');
    const addonsJs = fs.readFileSync(new URL('../public/views/social-v2-addons.js', import.meta.url), 'utf8');
    const runtimeJs = fs.readFileSync(new URL('../src/bridge/companion-and-slow-runtime.js', import.meta.url), 'utf8');
    assert.ok(socialHtml.includes('id="qzReplyToCommentsEnabled"'), 'QQ 空间面板应包含楼中楼二次回复开关');
    assert.ok(socialHtml.includes('id="qzMaxRepliesPerFeed"'), 'QQ 空间面板应包含单条动态二次回复上限输入框');
    assert.ok(addonsJs.includes("setChk('qzReplyToCommentsEnabled', cfg.replyToCommentsEnabled === true)"), 'renderQzoneSnapshot 应回填 replyToCommentsEnabled');
    assert.ok(addonsJs.includes("setVal('qzMaxRepliesPerFeed', cfg.maxRepliesPerFeed ?? 2)"), 'renderQzoneSnapshot 应回填 maxRepliesPerFeed');
    assert.ok(addonsJs.includes("replyToCommentsEnabled: Boolean(document.getElementById('qzReplyToCommentsEnabled')?.checked)"), 'saveQzoneConfigFromUi 应提交 replyToCommentsEnabled');
    assert.ok(addonsJs.includes('maxRepliesPerFeed: maxRepliesRaw ==='), 'saveQzoneConfigFromUi 应提交 maxRepliesPerFeed');
    const autoSaveListMatch = addonsJs.match(/for\s*\(const id of \[([^\]]*'qzEnabled'[^\]]*)\]\)/);
    assert.ok(autoSaveListMatch, '应存在 QQ 空间自动保存监听列表');
    assert.ok(autoSaveListMatch[1].includes("'qzReplyToCommentsEnabled'"), '自动保存监听列表应包含 qzReplyToCommentsEnabled');
    assert.ok(autoSaveListMatch[1].includes("'qzMaxRepliesPerFeed'"), '自动保存监听列表应包含 qzMaxRepliesPerFeed');
    assert.ok(runtimeJs.includes('candidates.length === 0 && qCfg.replyToCommentsEnabled !== true'), '无新好友动态时若已开启二次回复，不应提前跳过追踪评论检查');
    assert.equal(runtimeJs.includes('semanticAux?.isEnabled?.()'), false, '不应使用不存在的 semanticAux.isEnabled() 方法');
    assert.ok(runtimeJs.includes("!auxReady || typeof semanticAux?.chatJson !== 'function'"), '应基于 auxReady 与 chatJson 判断模型就绪并在未就绪时保留重试');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Issue #284: 微信群撤回通知未携带昵称时回退使用原消息发言人，不暴露原始 wxid', async () => {
  const { handleWhaleInboundRecallNotice, isRawWxidLike } = await import('../src/whale/parity-helpers.js');
  assert.equal(isRawWxidLike('wxid_abc123456'), true);
  assert.equal(isRawWxidLike('阿明', 'wxid_abc123456'), false);

  const st = {
    unread: [],
    recentMessages: [
      { seq: 1, messageId: '8435593142224009275', sender: '阿明', senderNamePublic: true, text: '发错了', plain: '发错了' },
    ],
    lastUnreadSeq: 1,
  };
  handleWhaleInboundRecallNotice({
    body: { event_type: 'recall', recalled_msg_id: '8435593142224009275' },
    sessionKey: 'wechat:group:700001',
    st,
    senderName: 'wxid_abc123456',
    rawSenderId: 'wxid_abc123456',
  });
  const notice = st.recentMessages.at(-1);
  assert.equal(notice.kind, 'recall_notice');
  assert.match(notice.text, /阿明 撤回了一条消息/);
  assert.doesNotMatch(notice.text, /wxid_abc123456/);
});

function memoryPanel(overview) {
  const elements = {};
  for (const id of ['memGroupFilter', 'memEventsGroupFilter', 'affGroupFilter', 'affTableWrap', 'memV2ProfileList']) {
    elements[id] = { innerHTML: '', querySelectorAll: () => [], addEventListener() {} };
  }
  const requests = [];
  const panel = vm.createContext({
    window: {}, URLSearchParams,
    document: { getElementById: (id) => elements[id] },
    memAffReqSeq: 0, memAffConfigLoaded: true,
    AFF_UI_STAGES: Array(6).fill({ label: '普通', icon: '', color: '#ccc' }),
    esc: (s) => String(s ?? '').replaceAll('<', '&lt;'),
    patchHtmlIfChanged(el, html) { el.innerHTML = html; return true; },
    api: async (path) => {
      requests.push(new URL(path, 'http://localhost'));
      return { ok: true, ...overview };
    },
  });
  const source = fs.readFileSync(new URL('../public/views/memory-formatters.js', import.meta.url), 'utf8') + '\n' + fs.readFileSync(new URL('../public/views/memory-avatars.js', import.meta.url), 'utf8') + '\n' + fs.readFileSync(new URL('../public/views/memory.js', import.meta.url), 'utf8');
  vm.runInContext(source + '\nthis.state = memUiState;', panel);
  panel.state.overview = overview;
  return { panel, elements, requests };
}

test('Issue #285: 记忆、事件与好感度使用相同的去重范围，并保留微信筛选值', async () => {
  const overview = {
    groups: ['123450001', 'qq:group:123450001', 'wechat:group:700000001', 'wechat:700000001'],
    groupNames: { 123450001: '群A', 700000001: '微信群B', 'wechat:group:77777': '群C' },
    profiles: [{
      userId: '800000001', groupId: 'wechat:700000001', platform: null,
      mergedScopes: [{ groupId: 'wechat:private' }, { groupId: 'private' }, { groupId: 'wechat:77777' }],
    }],
  };
  const { panel, elements, requests } = memoryPanel(overview);
  Object.assign(panel.state, { groupId: 'wechat:group:700000001', eventsGroup: 'wechat:private', affGroupId: 'wechat:group:700000001' });
  panel.syncMemGroupDropdowns(overview);
  await panel.loadMemAffectionTab();
  for (const id of ['memGroupFilter', 'memEventsGroupFilter', 'affGroupFilter']) {
    const html = elements[id].innerHTML;
    assert.deepEqual([...html.matchAll(/value="([^"]+)"/g)].map((m) => m[1]).sort(),
      ['123450001', 'private', 'wechat:700000001', 'wechat:77777', 'wechat:private']);
    assert.match(html, /value="private">QQ 私聊/);
    assert.match(html, /value="wechat:private">微信私聊/);
    assert.match(html, /\[QQ群\] 群A \(123450001\)/);
    assert.match(html, /\[微信群\] 微信群B \(700000001\)/);
    assert.match(html, /\[微信群\] 群C \(77777\)/);
  }
  assert.equal(elements.memEventsGroupFilter.value, 'wechat:private');
  assert.equal(elements.memGroupFilter.value, 'wechat:700000001');
  assert.equal(elements.affGroupFilter.value, 'wechat:700000001');
  assert.equal(requests[0].searchParams.get('groupId'), 'wechat:700000001');
  assert.match(elements.affTableWrap.innerHTML, /微信私聊 \+ QQ 私聊 \+ \[微信群\] 群C/);
  assert.doesNotMatch(elements.affTableWrap.innerHTML, /群 wechat:private|<img/);
  assert.equal(panel.formatMemScopeOption('wechat:12345', { 'wechat:12345': '微信', 12345: 'QQ' }), '[微信群] 微信 (12345)');
  const memHtml = fs.readFileSync(path.join(process.cwd(), 'public/partials/06-cat-memory.html'), 'utf8');
  assert.ok(memHtml.includes('data-mem-filter="wechat_friends"'));
  assert.ok(memHtml.includes('data-mem-filter="qq_groups"'));
  assert.ok(memHtml.includes('data-mem-filter="wechat_groups"'));

  const whaleSrc = fs.readFileSync(path.join(process.cwd(), 'src/whale-wechat-adapter.js'), 'utf8');
  assert.ok(whaleSrc.includes('[observed?.card, observed?.nickname, rec.publicContactName]') && whaleSrc.includes(': [rec.remark, rec.name]'), '微信群聊缺少昵称时严禁回退读取私人通讯录备注 remark');
});

test('Issue #285: platform 为空时按原始范围筛选，互通档案从匹配的平台打开', () => {
  const linkedIdentity = { qq: '1234567', wechat: '800000001', label: '双端' };
  const profiles = ['123450001', 'wechat:700000001', 'private', 'wechat:private'].map((groupId) => ({
    userId: groupId.startsWith('wechat:') ? linkedIdentity.wechat : linkedIdentity.qq,
    groupId, platform: null, isFriend: true, linkedIdentity, dmSummary: groupId,
  }));
  const { panel } = memoryPanel({ profiles });
  const filter = (filter, groupId = '') => {
    Object.assign(panel.state, { filter, groupId });
    return panel.getFilteredMemProfiles();
  };
  assert.equal(filter('all').length, 1);
  for (const [key, gid] of [['friends', 'private'], ['wechat_friends', 'wechat:private'],
    ['qq_groups', '123450001'], ['wechat_groups', 'wechat:700000001']]) {
    const rows = filter(key);
    assert.deepEqual(Array.from(rows, (p) => p.groupId), [gid]);
    assert.equal(rows[0].dmSummary, gid);
    assert.equal(filter('all', gid)[0].groupId, gid);
  }
  assert.equal(filter('friends', 'wechat:private').length, 0);
  assert.equal(filter('wechat_friends', 'private').length, 0);
  assert.equal(filter('wechat_groups', 'wechat:private').length, 0);
  assert.equal(filter('qq_groups', 'private').length, 0);
  assert.equal(filter('wechat_friends', 'wechat:group:700000001')[0].userId, linkedIdentity.wechat);
  assert.equal(filter('dm').length, 0, '通讯录补齐的空私聊卡片没有私聊记忆');
  profiles[3].hasDm = true;
  assert.equal(filter('dm')[0].groupId, 'wechat:private');
  assert.equal(filter('dm', 'private').length, 0);
  panel.state.overview.profiles = profiles.slice(0, 2).map((p) => ({ ...p, userId: '800000001', linkedIdentity: null }));
  assert.equal(filter('all').length, 2, '同号未绑定时保持独立');
  assert.equal(filter('friends')[0].groupId, '123450001');
  assert.equal(filter('wechat_friends')[0].groupId, 'wechat:700000001');
  panel.state.overview.profiles.push({ groupId: 'qq:private', userId: '800000001', dmSummary: 'QQ 私聊' });
  assert.equal(filter('friends')[0].groupId, 'qq:private', '旧版显式 QQ 私聊键仍优先于群档案');
  assert.equal(filter('friends')[0].dmSummary, 'QQ 私聊');
});

test('Issue #285: 虚拟微信号不请求或复用 QQ 头像，已绑定时使用对应 QQ 号', async () => {
  const wx = { userId: '800000001', groupId: 'wechat:private', nickname: '小明', platform: null };
  const { panel, elements } = memoryPanel({ profiles: [wx] });
  vm.runInContext("memAvatarDataUriCache.set('800000001', 'cached-qq')", panel);
  panel.renderMemMemberList({ skipDetailRender: true });
  assert.match(elements.memV2ProfileList.innerHTML, /<span>小<\/span>/);
  assert.doesNotMatch(elements.memV2ProfileList.innerHTML, /<img|cached-qq/);
  wx.linkedIdentity = { qq: '1234567', wechat: wx.userId };
  panel.renderMemMemberList({ skipDetailRender: true });
  await panel.loadMemAffectionTab();
  for (const el of [elements.memV2ProfileList, elements.affTableWrap]) {
    assert.match(el.innerHTML, /avatar\?uid=1234567/);
    assert.doesNotMatch(el.innerHTML, /cached-qq|avatar\?uid=800000001/);
  }
  assert.match(panel.renderMemAvatarHtml('1234567', 'Q'), /avatar\?uid=1234567/);
  panel.window.__CAT_SIDECAR__ = { mcpApp: true };
  assert.doesNotMatch(panel.renderMemAvatarHtml(wx.userId, '明', true, { groupId: 'wechat:700000001' }), /<img|data-avatar-uid/);
  assert.match(panel.renderMemAvatarHtml(wx.userId, '明', true, wx), /data-avatar-uid="1234567"/);
});

test('Issue #285: 双平台同号时，通讯录补齐、隐藏与恢复、群名按平台隔离', async () => {
  const uid = '800000001';
  const friends = ['qq', 'wechat'].map((platform) => ({ platform, user_id: uid, nickname: platform }));
  const profiles = ['700000001', 'wechat:700000001'].map((groupId) => ({ groupId, userId: uid, nickname: '私聊' }));
  const dismissedFriendUids = new Set();
  const groupMap = new Map();
  const groupPlatformMap = new Map([['qq:700000001', '群A'], ['wechat:700000001', '微信群B']]);
  let saves = 0;
  const handler = createMemoryV2Routes({
    getCfg: () => ({}), sanitizeDisplayName: (s) => String(s || ''),
    sqliteMemory: {
      getOverview: ({ groupId }) => ({ profiles: groupId ? [] : profiles }),
      getAffectionOverview: () => ({ profiles }),
      deleteProfile: () => false, upsertProfile: () => { saves++; return true; },
    },
    getMemContactsCached: async () => ({
      friends, dismissedFriendUids, friendMap: new Map(), groupMap, groupPlatformMap,
      friendPlatformMap: new Map(friends.map((f) => [f.platform + ':' + uid, f])),
    }),
    dismissFriendProfile: (key) => Boolean(dismissedFriendUids.add(key)),
    undismissFriendProfile: (key) => dismissedFriendUids.delete(key),
  });
  async function request(path, body) {
    let result;
    await handler({ method: body ? 'POST' : 'GET', headers: {} }, null, new URL(path, 'http://localhost/api/memory-v2/'),
      { sendJson: (r) => { result = r; }, readBody: async () => body });
    return result;
  }
  for (const path of ['overview', 'affection']) {
    const result = await request(path);
    assert.deepEqual(result.profiles.slice(0, 2).map((p) => [p.platform, p.nickname, p.groupName, p.isFriend]),
      [['qq', 'qq', '群A', true], ['wechat', 'wechat', '微信群B', true]]);
  }
  const { panel } = memoryPanel({});
  for (const [platform, index] of [['qq', 1], ['wechat', 0]]) {
    groupMap.set('700000001', '唯一在线群');
    groupPlatformMap.clear();
    groupPlatformMap.set(platform + ':700000001', '唯一在线群');
    const result = await request('overview');
    assert.equal(result.profiles[index].groupName, '');
    assert.doesNotMatch(panel.formatMemScopeOption(profiles[index].groupId, result.groupNames), /唯一在线群/);
    assert.match(panel.formatMemScopeOption(profiles[index].groupId, { '700000001': '旧群' }), /旧群/);
  }
  const privateIds = async (query = '') => (await request('overview' + query)).profiles.map((p) => p.groupId).filter((g) => g.endsWith('private'));
  assert.deepEqual(await privateIds(), ['private', 'wechat:private']);
  assert.deepEqual(await privateIds('?groupId=wechat:private'), ['wechat:private']);
  const wx = { groupId: 'wechat:private', userId: uid };
  await request('profile-delete', wx);
  assert.deepEqual(await privateIds(), ['private']);
  assert.equal((await request('profile', { ...wx, autoSave: true, tags: ['过期'] })).ok, false);
  assert.equal((await request('profile', { ...wx, jokes: ['旧页面'] })).ok, false);
  assert.equal((await request('profile', { ...wx, aliases: ['旧页面'] })).ok, false);
  assert.equal(saves, 0);
  dismissedFriendUids.add(uid).add('qq:' + uid);
  await request('profile', { groupId: 'private', userId: uid, restorePrivate: true });
  assert.deepEqual([...dismissedFriendUids], ['wechat:' + uid]);
  await request('profile', { ...wx, restorePrivate: true });
  assert.deepEqual(await privateIds(), ['private', 'wechat:private']);
});

test('Issue #285: 群成员修改私聊字段先检查同平台隐藏状态，公开字段和另一平台不受影响', async (t) => {
  const { createSqliteMemoryEngine } = await import('../src/memory-sqlite.js');
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-285-'));
  const db = createSqliteMemoryEngine({ stateDir, log() {} });
  t.after(() => { db.close(); fs.rmSync(stateDir, { recursive: true, force: true }); });
  const uid = '800000001';
  const hidden = new Set();
  const handler = createMemoryV2Routes({
    getCfg: () => ({}), sqliteMemory: db, memContactsCache: { hydrated: true, dismissedFriendUids: hidden },
    undismissFriendProfile: key => hidden.delete(key),
  });
  async function save(groupId, fields, opts = { autoSave: true }) {
    let result;
    await handler({ method: 'POST', headers: {} }, null, new URL('http://localhost/api/memory-v2/profile'), {
      readBody: async () => ({ groupId, userId: uid, ...fields, ...opts }),
      sendJson: (r, status = 200) => { result = { ...r, status }; },
    });
    return result;
  }
  for (const [platform, groupId, priv, other] of [
    ['wechat', 'wechat:group:700000001', 'wechat:private', '123450001'],
    ['qq', '123450001', 'private', 'wechat:700000001'],
  ]) {
    hidden.add(platform + ':' + uid);
    db.deleteProfile({ groupId: priv, userId: uid });
    assert.equal((await save(groupId, { summary: '公开资料' })).status, 200);
    for (const key of ['dmNickname', 'dmRelation', 'dmSummary']) {
      const blocked = await save(groupId, { [key]: '过期内容', summary: '不能写入' });
      assert.equal(blocked.status, 409);
      assert.equal(db.listProfiles({ groupId })[0].summary, '公开资料');
      assert.equal(db.listProfiles({ groupId: priv }).length, 0);
    }
    assert.equal((await save(groupId, { dmSummary: '旧页面' }, {})).status, 409);
    assert.equal((await save(other, { dmSummary: '另一平台' })).status, 200);
    assert.equal(db.listProfiles({ groupId: priv }).length, 0);
    assert.equal((await save(groupId, { dmSummary: '明确恢复' }, { restorePrivate: true })).status, 200);
    assert.equal(db.listProfiles({ groupId: priv })[0].dmSummary, '明确恢复');
    assert.equal(hidden.size, 0);
  }
});

test('Issue #285: 私聊星图用绑定的对端账号查询，不借用同号联系人', async () => {
  const qq = '1234567', wechat = '800000001';
  const handler = createMemoryV2Routes({
    getCfg: () => ({}), getMemContactsCached: async () => ({}),
    resolveLinkedPeer: (uid, platform) => {
      if (platform === 'qq' && uid === qq) return { peerUid: wechat, peerPlatform: 'wechat' };
      if (platform === 'wechat' && uid === wechat) return { peerUid: qq, peerPlatform: 'qq' };
      return null;
    },
    sqliteMemory: {
      getStarMapGraph: () => ({ nodes: ['private', 'wechat:private'].map(groupId => ({ type: 'group', groupId })) }),
      listProfiles: ({ groupId }) => [qq, wechat].map(userId => ({
        userId, nickname: (groupId === 'private') === (userId === qq) ? groupId + '本人' : '同号他人',
      })),
    },
  });
  for (const scope of ['private:' + qq, 'wechat:private:' + wechat]) {
    let nodes;
    await handler({ method: 'GET', headers: {} }, null, new URL('http://localhost/api/memory-v2/starmap?scope=' + scope),
      { sendJson: (r) => { nodes = r.nodes; } });
    assert.deepEqual(nodes.map(n => n.label.split(' · ').at(-1)), ['private本人', 'wechat:private本人']);
  }
});

test('Issue #285: 联系人持续离线时隐藏写盘失败可原样重试', async (t) => {
  const mem = { hydrated: true, dismissedFriendUids: new Set(), friendMap: new Map(), friendPlatformMap: new Map() };
  const ids = { friends: new Set(), groups: new Set() };
  let snapshot, fail = true;
  const controls = createContactsAndSessionRunner({
    memContactsCache: mem, qqEntityIds: ids, wechatEntityIds: ids,
    atomicWriteJson(_, next) { if (fail) throw new Error('disk full'); snapshot = next; },
  });
  const { createSqliteMemoryEngine } = await import('../src/memory-sqlite.js');
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-285-offline-'));
  const sqliteMemory = createSqliteMemoryEngine({ stateDir, log() {} });
  t.after(() => { sqliteMemory.close(); fs.rmSync(stateDir, { recursive: true, force: true }); });
  const profile = { groupId: 'wechat:private', userId: '800000001' };
  assert.ok(sqliteMemory.upsertProfile({ ...profile, nickname: '离线' }));
  const handler = createMemoryV2Routes({
    ...controls, getCfg: () => ({}), sqliteMemory,
  });
  const remove = async () => {
    let result;
    await handler({ method: 'POST', headers: {} }, null, new URL('http://localhost/api/memory-v2/profile-delete'), {
      readBody: async () => profile, sendJson: r => { result = r; },
    });
    return result;
  };
  const partial = await remove();
  assert.equal(partial.deletedRow, false);
  assert.equal(sqliteMemory.hasProfile(profile), true, '快照失败保留数据库行以便重试');
  assert.equal(partial.ok, false);
  assert.equal(mem.dismissedFriendUids.size, 0);
  fail = false;
  assert.equal((await remove()).dismissed, true);
  assert.equal(sqliteMemory.hasProfile(profile), false);
  assert.equal(mem.friendPlatformMap.size, 0);
  assert.deepEqual(snapshot.dismissedFriendUids, ['wechat:800000001']);
  controls.undismissFriendProfile('wechat:800000001');
  assert.equal((await remove()).dismissed, false, '没有档案或联系人时不创建隐藏键');
  assert.deepEqual(snapshot.dismissedFriendUids, []);
});

test('Issue #285: 双键恢复只提交一次快照，写入失败时不留下半恢复状态', async () => {
  const uid = '800000001';
  const keys = [uid, 'qq:' + uid, 'wechat:' + uid];
  const mem = { hydrated: true, dismissedFriendUids: new Set(keys) };
  const ids = { friends: new Set(), groups: new Set() };
  let fail = true;
  const writes = [];
  const controls = createContactsAndSessionRunner({
    memContactsCache: mem, qqEntityIds: ids, wechatEntityIds: ids,
    atomicWriteJson(_, next) {
      if (fail) throw new Error('disk full');
      writes.push(next.dismissedFriendUids);
    },
  });
  assert.throws(() => controls.undismissFriendProfile(uid), /disk full/);
  assert.deepEqual([...mem.dismissedFriendUids], keys);
  fail = false;
  const handler = createMemoryV2Routes({
    ...controls, getCfg: () => ({}), memContactsCache: mem,
    getMemContactsCached() { throw new Error('自动保存不应发起通讯录同步'); },
    sqliteMemory: { upsertProfile: () => true },
  });
  const save = async (groupId, autoSave) => {
    let status;
    await handler({ method: 'POST', headers: {} }, null, new URL('http://localhost/api/memory-v2/profile'), {
      readBody: async () => ({ groupId, userId: uid, autoSave, restorePrivate: !autoSave }), sendJson: (_r, code = 200) => { status = code; },
    });
    return status;
  };
  assert.equal(await save('qq:private', false), 200);
  assert.deepEqual(writes, [['wechat:' + uid]]);
  assert.equal(await save('private', true), 200);
  assert.equal(await save('wechat:private', true), 409);
});

test('Issue #285: 解除隐藏失败不吞掉已提交的保存或事实索引', async () => {
  const indexed = [];
  const handler = createMemoryV2Routes({
    getCfg: () => ({}), memContactsCache: { hydrated: true, dismissedFriendUids: new Set(['wechat:800000001']) },
    undismissFriendProfile() { throw new Error('disk full'); },
    embedSingleFactQuietly: id => indexed.push(id),
    sqliteMemory: {
      upsertProfile: () => true,
      consolidateMemberAsync: async () => ({ ok: true, factsAdded: 1, addedFacts: [{ id: 42, content: '新事实' }] }),
    },
  });
  for (const name of ['profile', 'member-consolidate']) {
    let response;
    await handler({ method: 'POST', headers: {} }, null, new URL('http://localhost/api/memory-v2/' + name), {
      readBody: async () => ({ groupId: 'wechat:private', userId: '800000001', restorePrivate: true }),
      sendJson: r => { response = r; },
    });
    assert.ok(response.ok);
    assert.match(response.warning, /解除隐藏/);
  }
  assert.deepEqual(indexed, [42]);
});

test('Issue #287: 自定义非猫猫角色卡在 Sleep/预洗白/高好感/尾锚 Frontmatter/手账与本地兜底日程中无硬编码猫猫污染', async () => {
  const { extractPersonaCoreAnchor } = await import('../src/turn-micro-tactics.js');
  const { AFFECTION_STAGES } = await import('../src/affection-system.js');
  const { createSemanticAuxClient } = await import('../src/semantic-backend.js');

  // 1) Frontmatter anchor 优先抽取且跳过 YAML 头部元数据
  const fmRole = '---\nname: 凌霜\nanchor: "冷面毒舌剑修，说话简短克制"\n---\n# 简介\n白发红瞳的剑修少女。';
  assert.equal(extractPersonaCoreAnchor(fmRole, '凌霜'), '冷面毒舌剑修，说话简短克制');
  const fmNoAnchor = '---\nname: 凌霜\n---\n白发红瞳的剑修少女，惜字如金。';
  assert.equal(extractPersonaCoreAnchor(fmNoAnchor, '凌霜'), '白发红瞳的剑修少女，惜字如金');

  // 2) 高好感 promptHint 不再包含与冷酷人设冲突的硬编码“撒娇/黏人/心软”指令
  for (const stg of AFFECTION_STAGES) {
    assert.doesNotMatch(stg.promptHint, /适度撒娇|黏人惦记|很快心软/);
  }

  // 3) Sleep 记忆整理与成员画像透传自定义 roleName，不再出现「哈基米(机器人)」/「我(Bot)」
  const seenPrompts = [];
  const aux = createSemanticAuxClient({
    getConfig: () => ({ enabled: true, chatProvider: 'antigravity', sleepLlmEnabled: true }),
    antigravityChatFn: async ({ prompt }) => {
      seenPrompts.push(String(prompt || ''));
      return '{"summary":"ok","facts":[],"relation":"熟人","aliases":[],"tags":[],"jokes":[],"relations":[]}';
    },
  });
  await aux.consolidateEventsWithLlm({
    scope: 'qq:group:1',
    roleName: '凌霜',
    events: [{ isSelf: true, text: '剑法要勤练' }, { isSelf: false, userId: '10086', nickname: '阿明', text: '收到' }],
  });
  assert.match(seenPrompts[0], /\[凌霜\]/);
  assert.doesNotMatch(seenPrompts[0], /我\(Bot\)/);

  await aux.consolidateMemberProfileWithLlm({
    groupId: '1',
    userId: '10086',
    nickname: '阿明',
    roleName: '凌霜',
    dialogueEvents: [{ isSelf: true, text: '别偷懒' }, { isSelf: false, userId: '10086', nickname: '阿明', text: '好嘞' }],
  });
  assert.match(seenPrompts[1], /凌霜/);
  assert.doesNotMatch(seenPrompts[1], /哈基米/);
  assert.doesNotMatch(seenPrompts[1], /哈基米\(机器人\)/);

  // 4) 自定义 fixedBackground 下本地兜底日程不再使用猫猫“赖床/冰美式/夜猫子冲浪”模板
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-287-sched-'));
  try {
    const store = createAgyDailySchedule({ rootDir: dir, stateDir: dir, getRoleName: () => '凌霜', log() {} });
    store.updateConfig({ enabled: true, fixedBackground: '清修山门练剑与研读典籍' });
    const day = await store.generateDay({ dateStr: '2026-12-27', force: true });
    const allText = day.slots.map((s) => `${s.activity} ${s.props}`).join(' ');
    assert.doesNotMatch(allText, /赖会儿床|冰美式|夜猫子冲浪/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 5) 手账与预洗白去硬编码猫猫/管理员
  const diarySrc = fs.readFileSync(path.join(process.cwd(), 'src/memory/role-bond-diary.js'), 'utf8');
  assert.equal(diarySrc.includes('存入猫的记忆'), false);
  const auxWireSrc = fs.readFileSync(path.join(process.cwd(), 'src/bridge/aux-runtime-wiring.js'), 'utf8');
  assert.ok(auxWireSrc.includes('cfg?.ownerTitle'));
  assert.equal(auxWireSrc.includes('与猫猫刚才的态度'), false);
});

test('Issue #289: 桌宠冬装路径/骨骼注入与热更新覆写后 baseline 代码指纹自检', async () => {
  const { resolveCrossPetArtFile } = await import('../sidecars/pet/lib/paths.mjs');
  const { rendererSource } = await import('../sidecars/pet/lib/renderer-source.mjs');
  const { computePetCodeFingerprint, readInstalledUpstreamBaseline } = await import('../sidecars/pet/lib/updater.mjs');

  // 1) winter/rig.json 放行且命中内置文件；rendererSource 注入 outfits.winter
  const winterRig = resolveCrossPetArtFile('winter/rig.json');
  assert.ok(winterRig && winterRig.filePath.endsWith(path.join('winter', 'rig.json')));
  const bundle = rendererSource({ desktop: true });
  assert.ok(bundle.source.includes('outfits: { winter:'));

  // 2) 模拟插件本体热更新覆盖 sidecars/pet/（无 .upstream-version.json 且指纹变化），dataDir/upstream-baseline.json 残留 0.2.10 时应自动回落 0.2.5
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-289-root-'));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-289-data-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'sidecars', 'pet', 'lib'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'sidecars', 'pet', 'renderer'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'sidecars', 'pet', 'main.mjs'), '// v0.2.5 main\n', 'utf8');
    fs.writeFileSync(path.join(tmpRoot, 'sidecars', 'pet', 'lib', 'settings.mjs'), '// v0.2.5 settings\n', 'utf8');
    fs.writeFileSync(path.join(tmpRoot, 'sidecars', 'pet', 'renderer', 'pet.js'), '// v0.2.5 pet\n', 'utf8');

    // dataDir 里留着旧合并写下的 0.2.10（指纹不匹配且 sidecars/pet/.upstream-version.json 已被热更新清除）
    fs.writeFileSync(path.join(tmpData, 'upstream-baseline.json'), JSON.stringify({
      version: '0.2.10',
      codeFingerprint: 'deadbeef00001111',
    }), 'utf8');
    assert.equal(readInstalledUpstreamBaseline({ root: tmpRoot, dataDir: tmpData }), '0.2.5');

    // 指纹一致时正常采信 0.2.10
    const realFp = computePetCodeFingerprint(tmpRoot);
    fs.writeFileSync(path.join(tmpData, 'upstream-baseline.json'), JSON.stringify({
      version: '0.2.10',
      codeFingerprint: realFp,
    }), 'utf8');
    assert.equal(readInstalledUpstreamBaseline({ root: tmpRoot, dataDir: tmpData }), '0.2.10');

    // 旧版记录缺少 codeFingerprint 且 settings.mjs 无上游 outfit 特征时，即使 .upstream-version.json 残留也必须回落 0.2.5
    fs.rmSync(path.join(tmpData, 'upstream-baseline.json'), { force: true });
    fs.writeFileSync(path.join(tmpRoot, 'sidecars', 'pet', '.upstream-version.json'), JSON.stringify({
      version: '0.2.10',
    }), 'utf8');
    assert.equal(readInstalledUpstreamBaseline({ root: tmpRoot, dataDir: tmpData }), '0.2.5');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Issue #284 补修: WhaleWeChatIdStore 严禁将私人 remark 写入公开 name，群聊拒绝回退历史 name===remark 污染缓存', async () => {
  const { WhaleWeChatIdStore } = await import('../src/whale/id-store-and-config.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-284-cache-'));
  try {
    const store = new WhaleWeChatIdStore(path.join(dir, 'contacts.json'));
    const res = store.upsert({ wxKey: 'wxid_secret01', displayName: '', remark: '我的私人小号备注', isGroup: false });
    assert.equal(res.record.remark, '我的私人小号备注');
    assert.notEqual(res.record.name, '我的私人小号备注', '新建记录不得把私人 remark 写进公开 name');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Issue #288: 大群纯围观好感封顶 8 分、未整理画像独立查询与 raw_events 水位线裁剪保护', async () => {
  const { createSqliteMemoryEngine } = await import('../src/memory-sqlite.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-288-mem-'));
  const store = createSqliteMemoryEngine({ stateDir: dir, log() {} });
  try {
    const t0 = Date.now() - 60_000;
    // 1) 纯围观水群（isDirectToBot=false）连发 20 条应封顶在 8 分，不会反超直聊熟人
    for (let i = 0; i < 20; i += 1) {
      store.recordEvent({
        scope: 'qq:group:8888',
        groupId: '8888',
        userId: '20001',
        nickname: '水群路人',
        text: `随便聊聊第${i}条今天天气真不错`,
        isSelf: false,
        isDirectToBot: false,
        nowMs: t0 + i * 1000,
      });
    }
    const ambientAff = store.getMemberDetail({ groupId: '8888', userId: '20001' }).profile;
    assert.ok(ambientAff.affinity <= 8, `纯围观好感不应超过 8，实际=${ambientAff.affinity}`);

    // 直聊熟人（isDirectToBot=true）可以涨超过 8 分
    for (let i = 0; i < 6; i += 1) {
      store.recordEvent({
        scope: 'qq:group:8888',
        groupId: '8888',
        userId: '20002',
        nickname: '真熟人',
        text: `你好呀今天一起写代码第${i}轮`,
        isSelf: false,
        isDirectToBot: true,
        nowMs: t0 + 30_000 + i * 1000,
      });
    }
    const directAff = store.getMemberDetail({ groupId: '8888', userId: '20002' }).profile;
    assert.ok(directAff.affinity > 8, `直聊好感应高于纯围观封顶，实际=${directAff.affinity}`);

    // 2) 未整理画像独立查询：初始两位均未整理，整理后该成员不再出现
    const unconBefore = store.listUnconsolidatedProfiles({ groupId: '8888', limit: 10 });
    assert.equal(unconBefore.length, 2);
    assert.equal(unconBefore[0].userId, '20002', '应优先按双向互动次数排序');
    await store.consolidateMemberAsync({
      groupId: '8888',
      userId: '20002',
      nowMs: Date.now() + 5000,
      llmConsolidate: async () => ({
        summary: '经常一起写代码的真熟人',
        relation: '熟人',
        tags: ['程序员'],
        aliases: [],
        jokes: [],
        facts: [],
        relations: [],
      }),
    });
    const unconAfter = store.listUnconsolidatedProfiles({ groupId: '8888', limit: 10 });
    assert.equal(unconAfter.some((p) => p.userId === '20002'), false);
    assert.equal(unconAfter.some((p) => p.userId === '20001'), true);

    // 3) raw_events 水位线裁剪保护：写入 250 条消息并设置水位线在较早 id，Sleep(maxRawEvents=200) 不可误删水位线之后的未整理消息
    const extraBase = t0 + 100_000;
    for (let i = 0; i < 250; i += 1) {
      store.recordEvent({
        scope: 'qq:group:9999',
        groupId: '9999',
        userId: '30001',
        nickname: '活跃群友',
        text: `第${i}条群聊记录用于测试水位线保护`,
        isSelf: false,
        nowMs: extraBase + i * 100,
      });
    }
    const protectedWm = 30;
    store.setWatermark('qq:group:9999', { lastEventId: protectedWm, nowMs: extraBase + 50_000 });
    const sleepRes = store.runSleepConsolidation({ nowMs: extraBase + 60_000, maxRawEvents: 200 });
    assert.equal(sleepRes.trimmedEvents, 29, `水位线保护下仅应裁剪 id < 30 的 29 条事件，实际 trimmed=${sleepRes.trimmedEvents}`);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Issues #296, #294, #284, #289: Wiki 跨群隔离、级联删档、手账通道提取、bot承诺核销与 ncm/冬装完整性', async () => {
  const { createSqliteMemoryEngine } = await import('../src/memory-sqlite.js');
  const { matchCompletedPromises } = await import('../src/cat-memory-v20.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-296-'));
  const store = createSqliteMemoryEngine({ stateDir: dir, log() {} });
  try {
    const now = Date.now();
    // 1) 非私聊成员 Wiki 严格按群 scope 隔离，不得跨群串线
    store.upsertProfile({ groupId: '1001', userId: '5001', nickname: '阿明', summary: '群A成员', nowMs: now });
    store.upsertProfile({ groupId: '2002', userId: '5001', nickname: '阿明', summary: '群B成员', nowMs: now });
    store.addFact({ scope: 'group:1001', ownerUid: '5001', category: '喜好', content: '阿明在群A喜欢喝拿铁', importance: 4, nowMs: now });
    store.addFact({ scope: 'group:2002', ownerUid: '5001', category: '喜好', content: '阿明在群B养了一只布偶猫', importance: 4, nowMs: now });
    store.rebuildWikiPages(now);
    const wikiA = store.getWikiPage('member:1001:5001');
    assert.ok(wikiA?.markdown?.includes('拿铁'), '群A成员Wiki应包含群A事实');
    assert.equal(wikiA?.markdown?.includes('布偶猫'), false, '群A成员Wiki绝不可混入群B事实');

    // 2) deleteProfile(cascade: true) 事务级联清理事实与成员Wiki
    const delOk = store.deleteProfile({ groupId: '1001', userId: '5001', cascade: true });
    assert.equal(delOk, true);
    assert.equal(store.getWikiPage('member:1001:5001'), null, '级联删档必须同时清理成员Wiki');
    const remFacts = (store.getOverview({ scope: 'group:1001' }).facts || []).filter((f) => String(f.ownerUid || '') === '5001');
    assert.equal(remFacts.length, 0, '级联删档必须同时清理该作用域记忆事实');

    // 3) matchCompletedPromises 在 isSelf(includeBot: true) 时允许核销 actor=bot 的承诺，普通人类发言默认不误核销 bot 承诺
    const matched = matchCompletedPromises('昨天答应你的脚本已经写完了', [
      { id: 77, actor: 'bot', content: '帮你写脚本' },
    ], { includeBot: true });
    assert.deepEqual(matched, [77]);

    // 4) 源码静态校验：#294 ncm-together 移除多余 403 拦截、#284 parity-helpers 不把 remark 写入 displayName、#289 冬装失败保持可重试、#296 极速通道提取手账
    const ncmRoute = fs.readFileSync(new URL('../src/routes/ncm-together.js', import.meta.url), 'utf8');
    assert.ok(ncmRoute.includes('resolveAgentTokenIdentity'));
    const paritySrc = fs.readFileSync(new URL('../src/whale/parity-helpers.js', import.meta.url), 'utf8');
    assert.equal(paritySrc.includes('displayName: name || remark || wxid'), false);
    const petUpdSrc = fs.readFileSync(new URL('../sidecars/pet/lib/updater.mjs', import.meta.url), 'utf8');
    assert.ok(petUpdSrc.includes('outfit_assets_incomplete'));
    const muxSrc = fs.readFileSync(new URL('../src/bridge/mux-and-notice-runtime.js', import.meta.url), 'utf8');
    assert.ok(muxSrc.includes('applyRoleBondTagsForSession'));
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Issue #296: 级联删除仅清理目标成员，保留同群其他成员/平台及死信，拒绝过期回放', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { createSqliteMemoryEngine } = await import('../src/memory-sqlite.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-296-cascade-'));
  const store = createSqliteMemoryEngine({ stateDir: dir, log() {} });
  const db = new DatabaseSync(path.join(dir, 'memory-v2.sqlite'));
  try {
    const now = Date.now();
    for (const [gid, sc, uid] of [['1001', 'group:1001', '5001'], ['1001', 'group:1001', '5002'], ['wechat:1001', 'wechat:group:1001', '5001']]) {
      store.recordEvent({ scope: sc, groupId: gid, userId: uid, nickname: `成员${uid}`, text: `成员${uid}正在学习编程`, ts: now });
    }
    const a = store.addFact({ scope: 'group:1001', ownerUid: '5001', content: '喜欢种植紫色鸢尾花', importance: 4 }).id;
    const b = store.addFact({ scope: 'group:1001', ownerUid: '5002', content: '经常在咖啡馆练习书法', importance: 4 }).id;
    assert.ok(a && b);
    store.upsertFactEmbedding({ factId: a, model: 'test', vector: [1, 0] });
    store.upsertFactEmbedding({ factId: b, model: 'test', vector: [0, 1] });
    db.prepare('INSERT INTO memory_conflicts(scope, owner_uid, left_fact_id, right_fact_id, created_at) VALUES (?, ?, ?, ?, ?)').run('group:1001', '5001', a, b, now);
    db.prepare('INSERT INTO member_relations(scope, owner_uid, target_uid) VALUES (?, ?, ?)').run('group:1001', '5001', '5002');
    db.prepare('INSERT INTO member_relations(scope, owner_uid, target_uid) VALUES (?, ?, ?)').run('group:1001', '5002', '5003');
    const targetDlq = store.enqueueDlq({ taskType: 'member_consolidate_llm', scope: 'group:1001', groupId: '1001', userId: '5001' }).id;
    const otherDlq = store.enqueueDlq({ taskType: 'member_consolidate_llm', scope: 'group:1001', groupId: '1001', userId: '5002' }).id;
    const groupDlq = store.enqueueDlq({ scope: 'group:1001', payload: { scope: 'group:1001', events: [{ userId: '5001', text: '喜欢种植紫色鸢尾花' }, { userId: '5002', text: '经常在咖啡馆练习书法' }] } }).id;
    let resolveModel;
    let started = false;
    const replay = store.replayDlqItem(groupDlq, { llmConsolidate: () => { started = true; return new Promise(resolve => { resolveModel = resolve; }); } });
    assert.equal(started, true);
    assert.equal(store.deleteProfile({ groupId: '1001', userId: '5001', cascade: true }), true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_embeddings WHERE fact_id = ?').get(a).n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_embeddings WHERE fact_id = ?').get(b).n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_conflicts').get().n, 0);
    assert.deepEqual(db.prepare('SELECT owner_uid FROM member_relations').all().map(r => r.owner_uid), ['5002']);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM raw_events WHERE scope=? AND user_id=?').get('group:1001', '5001').n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM raw_events WHERE scope=? AND user_id=?').get('wechat:group:1001', '5001').n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM raw_events WHERE scope=? AND user_id=?').get('group:1001', '5002').n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_dlq WHERE id=?').get(targetDlq).n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_dlq WHERE id=?').get(otherDlq).n, 1);
    const remaining = JSON.parse(db.prepare('SELECT payload_json FROM memory_dlq WHERE id=?').get(groupDlq).payload_json);
    assert.deepEqual(remaining.events.map(e => e.userId), ['5002']);
    resolveModel({ facts: [{ ownerUid: '5001', content: '喜欢种植紫色鸢尾花' }] });
    assert.equal((await replay).error, 'dlq_source_changed_retry');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_facts WHERE scope=? AND owner_uid=?').get('group:1001', '5001').n, 0);
  } finally { db.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Issue #296: 清空的私聊重启后不会被旧 social-v2 回填复活，新消息仍允许建档', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { createSqliteMemoryEngine } = await import('../src/memory-sqlite.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-296-erase-'));
  const open = () => createSqliteMemoryEngine({ stateDir: dir, log() {} });
  let store = open();
  let db;
  try {
    const old = Date.now() - 1000;
    store.recordEvent({ scope: 'private:12345', userId: '12345', nickname: '旧昵称', text: '旧的私聊消息', ts: old });
    assert.equal(store.deleteProfile({ groupId: 'private', userId: '12345', cascade: true }), true);
    store.close();
    store = open();
    db = new DatabaseSync(path.join(dir, 'memory-v2.sqlite'));
    const conversations = new Map([['private:12345', { recentMessages: [{ userId: '12345', sender: '旧昵称', text: '旧的私聊消息', time: old }], activeTopics: ['旧的话题'] }]]);
    store.backfillFromSocialV2(conversations);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM raw_events WHERE scope=?').get('private:12345').n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM member_profiles WHERE group_id=? AND user_id=?').get('private', '12345').n, 0);
    store.recordEvent({ scope: 'private:12345', userId: '12345', nickname: '新昵称', text: '新收到的真实消息', ts: Date.now() });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM raw_events WHERE scope=?').get('private:12345').n, 1);
    assert.equal(db.prepare('SELECT nickname FROM member_profiles WHERE group_id=? AND user_id=?').get('private', '12345').nickname, '新昵称');
  } finally { db?.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Issue #296: 高频私聊增量分页、失败不推进、重启继续、微信隔离及同平台摘要同步', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { createSqliteMemoryEngine } = await import('../src/memory-sqlite.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-296-pages-'));
  const open = () => createSqliteMemoryEngine({ stateDir: dir, log() {} });
  let store = open(), db;
  try {
    const now = Date.now() - 10000;
    store.upsertProfile({ groupId: '1001', userId: '55501', nickname: 'QQ好友' });
    store.upsertProfile({ groupId: 'wechat:1001', userId: '55501', nickname: '微信同号' });
    store.recordEvent({ scope: 'wechat:private:55501', userId: '55501', text: '微信同号的独立内容', ts: now });
    const seen = [];
    for (let i = 0; i < 65; i++) {
      store.recordEvent({ scope: i % 2 ? 'private:55501' : 'qq:private:55501', userId: '55501', nickname: 'QQ好友', text: `历史私聊第${i}条独立消息`, ts: now + i });
      store.recordEvent({ scope: 'qq:private:55501', userId: '99999', isSelf: true, text: '知道啦，期待下次聊聊', ts: now + i });
    }
    const consolidate = fn => store.consolidateMemberAsync({ groupId: 'private', userId: '55501', llmConsolidate: fn, requireLlmEvents: true });
    const capture = async args => {
      assert.ok(args.dialogueEvents.length <= 50);
      assert.ok(!args.dialogueEvents.some(e => e.scope?.startsWith('wechat:')));
      seen.push(args.messages.map(m => m.text));
      return { summary: `逐批摘要 ${seen.length}`, relation: '常聊天好友', facts: [], tags: [], aliases: [], jokes: [], relations: [] };
    };
    const first = await consolidate(capture);
    assert.equal(first.mode, 'llm'); assert.equal(first.processedPrivateEvents, 25); assert.equal(first.pendingPrivateEvents, 40);
    assert.ok(seen[0][0].includes('第0条'));
    assert.ok(store.listStaleProfilesForConsolidation().some(p => p.groupId === 'private' && p.userId === '55501'));
    const failed = await consolidate(async args => { assert.ok(args.messages[0].text.includes('第25条')); throw new Error('offline'); });
    assert.equal(failed.pendingPrivateEvents, 40);
    store.close(); store = open();
    assert.equal((await consolidate(capture)).pendingPrivateEvents, 15);
    assert.ok(seen[1][0].includes('第25条'));
    assert.equal((await consolidate(capture)).pendingPrivateEvents, 0);
    assert.ok(seen[2][0].includes('第50条'));
    assert.equal(new Set(seen.flat()).size, 65);
    assert.equal((await consolidate(() => { throw Error('无新事件不得调用模型'); })).insufficientEvents, true);
    db = new DatabaseSync(path.join(dir, 'memory-v2.sqlite'));
    assert.equal(db.prepare('SELECT dm_summary FROM member_profiles WHERE group_id=? AND user_id=?').get('1001', '55501').dm_summary, '逐批摘要 3');
    assert.notEqual(db.prepare('SELECT dm_summary FROM member_profiles WHERE group_id=? AND user_id=?').get('wechat:1001', '55501').dm_summary, '逐批摘要 3');
  } finally { db?.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Issue #296: 归档/删除事实、彻底删除共同梗与标签不能被相同自动整理恢复；手动恢复仍允许', async () => {
  const { createSqliteMemoryEngine } = await import('../src/memory-sqlite.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-296-forget-'));
  const open = () => createSqliteMemoryEngine({ stateDir: dir, log() {} });
  let store = open();
  try {
    store.upsertProfile({ groupId: 'private', userId: '55502', nickname: '测试好友', tags: ['羽毛球'], jokes: ['绝世羽毛球选手'], archivedJokes: ['天台打球梗'] });
    store.upsertProfile({ groupId: 'private', userId: '55502', tags: [], jokes: [], archivedJokes: [] });
    const a = store.addFact({ scope: 'private:55502', content: '最近喜欢在公园打羽毛球', ownerUid: '55502' }).id;
    const b = store.addFact({ scope: 'private:55502', content: '每天晚上练习弹奏钢琴', ownerUid: '55502' }).id;
    assert.equal(store.archiveFact(a), true); assert.equal(store.deleteFact(b), true);
    store.close(); store = open();
    assert.equal(store.addFact({ scope: 'qq:private:55502', content: '最近喜欢在公园打羽毛球。', ownerUid: '55502', source: 'member_llm' }).reason, 'explicitly_removed_fact');
    assert.equal(store.addFact({ scope: 'qq:private:55502', content: '每天晚上练习弹奏钢琴。', ownerUid: '55502', source: 'sleep_llm' }).reason, 'explicitly_removed_fact');
    assert.equal(store.addFact({ scope: 'private:55502', content: '每天晚上练习弹奏钢琴', ownerUid: '55502' }).ok, true, '手工新增仍然允许');
    assert.equal(store.addFact({ scope: 'wechat:private:55502', content: '每天晚上练习弹奏钢琴', ownerUid: '55502', source: 'sleep_llm' }).ok, true, '隔离的微信同号不受QQ删除记录影响');
    store.recordEvent({ scope: 'private:55502', userId: '55502', text: '最近在公园打羽毛球，绝世羽毛球选手，开玩笑说天台打球梗' });
    const r = await store.consolidateMemberAsync({ groupId: 'private', userId: '55502', llmConsolidate: async () => ({ summary: '朋友喜欢体育运动', tags: ['羽毛球'], jokes: ['绝世羽毛球选手。', '天台打球梗'], facts: [] }) });
    assert.ok(!r.tags.includes('羽毛球')); assert.deepEqual(r.jokes, []);
    store.upsertProfile({ groupId: 'private', userId: '55502', tags: ['羽毛球'], jokes: ['绝世羽毛球选手'] });
    const p = store.listProfiles({ groupId: 'private' }).find(p => p.userId === '55502');
    assert.ok(p.tags.includes('羽毛球')); assert.ok(p.jokes.includes('绝世羽毛球选手'));
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
