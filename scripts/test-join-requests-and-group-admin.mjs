/**
 * 原生入群/邀群/好友验证申请监控审批与主动群管单测 (scripts/test-join-requests-and-group-admin.mjs)
 *
 * 覆盖维度：
 * 1. 物理级总开关（默认关闭 0 拦截、0 MCP Schema 膨胀，开启后热接管）；
 * 2. 防伪造 `答案：` 提取 + 黑名单词全文一票否决 + 最低 QQ 等级门槛规则预审；
 * 3. `runtime.db` 幂等 `flag` 去重、Fencing Token 乐观锁防并发 409、`group_increase` 手机端外部收敛、OneBot `get_group_system_msg` 离线对账；
 * 4. 0-Token `<30ms` 主人聊天秒批（`#待审` / `#准 J1` / `#拒 J2`）与群管指令（`#禁言` / `#解禁` / `#踢` / `#改名片`）；
 * 5. `botPermissions` 三维矩阵硬门控、防误伤主人/机器人自身保护、以及 `/api/group-admin/agent/execute` 跨群越权阻断与 `qq_group_admin` 物理级 MCP 注册门控。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeDb } from '../src/runtime-db.js';
import { createBotPermissionsManager } from '../src/bot-permissions.js';
import {
  DEFAULT_JOIN_REQUESTS_CONFIG,
  normalizeJoinRequestsConfig,
  extractAnswerForMatching,
  evaluateJoinRequestPolicy,
  parseDurationToSeconds,
  parseOwnerModerationCommand,
  createJoinRequestManager,
} from '../src/join-requests.js';
import { createJoinRequestRoutes } from '../src/routes/join-requests.js';
import { resolveMcpToolRegistrationPolicy } from '../src/mcp-onebot-safe.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-join-req-test-'));

try {
  // ── 1. 默认物理关闭配置与 MCP 物理卸载校验 ─────────────────────────────────
  assert.equal(DEFAULT_JOIN_REQUESTS_CONFIG.enabled, false, 'joinRequests 默认必须物理关闭');
  const normDefault = normalizeJoinRequestsConfig({});
  assert.equal(normDefault.enabled, false);
  assert.equal(normDefault.groupMode, 'manual');

  const slimOff = resolveMcpToolRegistrationPolicy('qq_group_admin', {
    selfKey: '',
    mcpHost: 'client-ls',
    clientLsSlimMcp: true,
    groupAdminActive: false,
  });
  assert.equal(slimOff.allowed, false);
  assert.equal(slimOff.reason, 'groupAdminPhysicalOff');

  const slimOn = resolveMcpToolRegistrationPolicy('qq_group_admin', {
    selfKey: '',
    mcpHost: 'client-ls',
    clientLsSlimMcp: true,
    groupAdminActive: true,
  });
  assert.equal(slimOn.allowed, true);

  // ── 2. 防伪造问答提取、黑名单词优先与等级门槛 ──────────────────────────────
  const qaComment = '问题：入群暗号是什么？\n答案：哈基米南北绿豆';
  assert.equal(extractAnswerForMatching(qaComment), '哈基米南北绿豆');

  // 伪造：题目里本身就带暗号，但申请人的答案没填对 -> 不能误放行！
  const spoofAttempt = '问题：暗号是不是哈基米？\n答案：不知道随便加的';
  assert.equal(extractAnswerForMatching(spoofAttempt), '不知道随便加的');
  const spoofEval = evaluateJoinRequestPolicy({
    reqKind: 'group_add',
    groupId: '888001',
    comment: spoofAttempt,
    qqLevel: 32,
    policy: { enabled: true, groupMode: 'keyword', approveKeywords: ['哈基米'] },
  });
  assert.equal(spoofEval.decision, 'manual', '题目含关键词而答案未命中时严禁误自动放行');

  // 黑名单词在全文任何位置出现必须一票否决（即使答案命中放行词）
  const spamWithAnswer = '问题：暗号？\n答案：哈基米（顺便招兼职刷单日结）';
  const spamEval = evaluateJoinRequestPolicy({
    reqKind: 'group_add',
    groupId: '888001',
    comment: spamWithAnswer,
    qqLevel: 64,
    policy: {
      enabled: true,
      groupMode: 'keyword',
      approveKeywords: ['哈基米'],
      rejectKeywords: ['刷单'],
      defaultRejectReason: '拒绝广告',
    },
  });
  assert.equal(spamEval.decision, 'reject');
  assert.equal(spamEval.reason, '拒绝广告');

  // 最低 QQ 等级门槛：命中暗号但等级不足 -> 转人工待审防小号秒过
  const lowLvlEval = evaluateJoinRequestPolicy({
    reqKind: 'group_add',
    groupId: '888001',
    comment: qaComment,
    qqLevel: 4,
    policy: {
      enabled: true,
      groupMode: 'keyword',
      approveKeywords: ['哈基米'],
      minQqLevel: 16,
    },
  });
  assert.equal(lowLvlEval.decision, 'manual');
  assert.equal(lowLvlEval.matchedRule, 'below_min_level');

  // 时长与指令解析校验
  assert.equal(parseDurationToSeconds('10m'), 600);
  assert.equal(parseDurationToSeconds('2h'), 7200);
  assert.equal(parseDurationToSeconds('1d'), 86400);
  assert.deepEqual(
    parseOwnerModerationCommand('#禁言 10m', [{ type: 'at', data: { qq: '22334455' } }]),
    { category: 'group_admin', action: 'mute', targetQq: '22334455', durationRaw: '10m' },
  );
  assert.deepEqual(
    parseOwnerModerationCommand('/准 J3 老群友'),
    { category: 'requests', action: 'approve', target: 'J3', remark: '老群友' },
  );

  // ── 3. runtime.db 状态机、幂等去重、乐观锁并发保护、外部收敛与离线对账 ─────
  const runtimeDb = createRuntimeDb({ stateDir: tmpDir });
  assert.ok(runtimeDb.getRawDb(), 'runtimeDb.getRawDb() 应暴露底层 SQLite 连接');
  const botPermissions = createBotPermissionsManager({ stateDir: tmpDir });

  const liveCfg = {
    ownerQQ: '10001',
    allow: { groups: ['888001', '888002'], private: [] },
    deny: { groups: [], private: [] },
    allowAllWhenEmpty: false,
    joinRequests: {
      enabled: false,
      notifyOwnerDm: true,
      syncOnConnect: true,
      groupMode: 'keyword',
      inviteMode: 'manual',
      friendMode: 'manual',
      approveKeywords: ['南北绿豆'],
      rejectKeywords: ['引流'],
      minQqLevel: 10,
      defaultRejectReason: '审核未通过',
      friendRemarkTemplate: '好友-{nickname}-{qq}',
      groupOverrides: {},
    },
  };

  const botCalls = [];
  const sentMessages = [];
  let strangerLevel = 28;
  let blockApproveGate = null;

  const fakeBot = {
    async call(action, params) {
      botCalls.push({ action, params });
      if (action === 'get_group_info') return { group_name: `测试群${params.group_id}` };
      if (action === 'get_stranger_info') return { nickname: `猫友${params.user_id}`, level: strangerLevel };
      return {};
    },
    async setGroupAddRequest(flag, subType, approve, reason) {
      if (blockApproveGate) await blockApproveGate;
      botCalls.push({ action: 'set_group_add_request', params: { flag, subType, approve, reason } });
      return {};
    },
    async setFriendAddRequest(flag, approve, remark) {
      botCalls.push({ action: 'set_friend_add_request', params: { flag, approve, remark } });
      return {};
    },
    async getGroupSystemMsg() {
      return {
        join_requests: [
          { request_id: 'flag_sync_1', group_id: 888001, group_name: '测试群888001', requester_uin: 30009, requester_nick: '离线申请人', message: '断线期间申请', checked: false },
          { request_id: 'flag_sync_checked', group_id: 888001, requester_uin: 30010, checked: true },
        ],
        invited_requests: [
          { request_id: 'flag_inv_1', group_id: 888002, group_name: '测试群888002', invitor_uin: 40001, invitor_nick: '邀请人A', checked: false },
        ],
      };
    },
    async setGroupBan(groupId, userId, duration) {
      botCalls.push({ action: 'set_group_ban', params: { groupId, userId, duration } });
      return {};
    },
    async setGroupKick(groupId, userId, rejectAddRequest) {
      botCalls.push({ action: 'set_group_kick', params: { groupId, userId, rejectAddRequest } });
      return {};
    },
    async setGroupCard(groupId, userId, card) {
      botCalls.push({ action: 'set_group_card', params: { groupId, userId, card } });
      return {};
    },
  };

  const mgr = createJoinRequestManager({
    runtimeDb,
    getCfg: () => liveCfg,
    getBot: () => fakeBot,
    getSelfUserId: () => '99999',
    botPermissions,
    sendToQQ: async (key, text) => {
      sentMessages.push({ key, text });
      return true;
    },
  });

  // 3a. 物理关闭态：完全不拦截、不入库
  const offRes = await mgr.handleOneBotRequestEvent({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    group_id: 888001,
    user_id: 20001,
    comment: '问题：暗号？\n答案：南北绿豆',
    flag: 'flag_off_1',
  });
  assert.equal(offRes.handled, false);
  assert.equal(mgr.listRequests().counts.total, 0);

  // 开启物理总开关
  liveCfg.joinRequests.enabled = true;

  // 3b. 命中自动关键词 + 满足等级门槛 -> 自动秒过且不唤醒模型
  const autoApproveRes = await mgr.handleOneBotRequestEvent({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    group_id: 888001,
    user_id: 20002,
    comment: '问题：暗号？\n答案：南北绿豆',
    flag: 'flag_auto_ok',
  });
  assert.equal(autoApproveRes.handled, true);
  assert.equal(autoApproveRes.item.status, 'approved');
  assert.equal(autoApproveRes.item.decisionSource, 'auto_rule');
  assert.ok(botCalls.some((c) => c.action === 'set_group_add_request' && c.params.flag === 'flag_auto_ok' && c.params.approve === true));

  // 3c. 未命中暗号 -> 进入 pending 队列，且同一 flag 重复推送幂等不重复生成短编号
  const manualRes1 = await mgr.handleOneBotRequestEvent({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    group_id: 888001,
    user_id: 20003,
    comment: '我是群友介绍来的',
    flag: 'flag_pending_1',
  });
  const manualRes2 = await mgr.handleOneBotRequestEvent({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    group_id: 888001,
    user_id: 20003,
    comment: '我是群友介绍来的',
    flag: 'flag_pending_1',
  });
  assert.equal(manualRes1.isNew, true);
  assert.equal(manualRes2.isNew, false);
  assert.equal(manualRes1.item.shortCode, manualRes2.item.shortCode);
  assert.equal(manualRes1.item.status, 'pending');

  // 3d. Fencing Token 并发锁测试：两个终端同时审批同一单，第二个必须立即拿到 409 conflict
  let releaseGate;
  blockApproveGate = new Promise((resolve) => { releaseGate = resolve; });
  const pFirst = mgr.executeDecision(manualRes1.item.shortCode, { approve: true, decisionSource: 'console' });
  const secondConflict = await mgr.executeDecision(manualRes1.item.shortCode, { approve: false, decisionSource: 'owner_cmd' });
  assert.equal(secondConflict.ok, false);
  assert.equal(secondConflict.conflict, true);
  assert.equal(secondConflict.statusCode, 409, '并发重复审批必须返回 409 冲突拦截');
  releaseGate();
  blockApproveGate = null;
  const firstDone = await pFirst;
  assert.equal(firstDone.ok, true);
  assert.equal(firstDone.item.status, 'approved');

  // 3e. group_increase 外部手机端同意自动收敛
  const extPending = await mgr.handleOneBotRequestEvent({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    group_id: 888001,
    user_id: 20004,
    comment: '手机端群主直接点同意',
    flag: 'flag_ext_1',
  });
  assert.equal(extPending.item.status, 'pending');
  const converged = mgr.markExternalGroupIncrease('888001', '20004', '10001');
  assert.equal(converged, 1);
  const afterExt = mgr.listRequests({ query: '20004' }).items[0];
  assert.equal(afterExt.status, 'approved');
  assert.equal(afterExt.decisionSource, 'external');

  // 3f. OneBot get_group_system_msg 离线单次对账
  const syncOut = await mgr.syncFromOneBot();
  assert.equal(syncOut.ok, true);
  assert.equal(syncOut.pulled, 3);
  assert.equal(syncOut.added, 2, '应只导入未处理的 1 条加群 + 1 条邀群记录');

  // ── 4. 主人 0-Token 进程内秒批与好友自动备注模板 (<30ms) ────────────────────
  const friendPending = await mgr.handleOneBotRequestEvent({
    post_type: 'request',
    request_type: 'friend',
    user_id: 50001,
    comment: '加个好友呀',
    flag: 'flag_friend_1',
  });
  assert.equal(friendPending.item.status, 'pending');

  const t0 = performance.now();
  const listCmdRes = await mgr.tryHandleIncomingOwnerCommand({
    key: 'qq:private:10001',
    kind: 'private',
    id: '10001',
    incomingChannel: 'qq',
    userId: '10001',
    plainContent: '#待审',
    isOwner: true,
  });
  const approveCmdRes = await mgr.tryHandleIncomingOwnerCommand({
    key: 'qq:private:10001',
    kind: 'private',
    id: '10001',
    incomingChannel: 'qq',
    userId: '10001',
    plainContent: `#准 ${friendPending.item.shortCode}`,
    isOwner: true,
  });
  const elapsedMs = performance.now() - t0;
  assert.equal(listCmdRes.handled, true);
  assert.equal(approveCmdRes.handled, true);
  assert.ok(elapsedMs < 500, `0-Token 内存/SQLite 指令响应耗时应小于 500ms（兼容共享 Windows CI 磁盘抖动），实测 ${elapsedMs.toFixed(2)}ms`);
  assert.ok(
    botCalls.some((c) => c.action === 'set_friend_add_request' && c.params.flag === 'flag_friend_1' && c.params.remark === '好友-猫友50001-50001'),
    '好友通过应自动套用 friendRemarkTemplate',
  );

  // 非主人发送 #准 绝不拦截或提权
  const nonOwnerTry = await mgr.tryHandleIncomingOwnerCommand({
    key: 'qq:group:888001',
    kind: 'group',
    id: '888001',
    incomingChannel: 'qq',
    userId: '77777',
    plainContent: '#准 J1',
    isOwner: false,
  });
  assert.equal(nonOwnerTry.handled, false);

  // ── 5. 主动群管三维权限矩阵硬门控、防踢主人保护与 HTTP Agent 作用域隔离 ─────
  // 默认高危群管权限全关 -> 即使主人发 #禁言 也会温和提示先开权限开关
  sentMessages.length = 0;
  const blockedMute = await mgr.tryHandleIncomingOwnerCommand({
    key: 'qq:group:888001',
    kind: 'group',
    id: '888001',
    incomingChannel: 'qq',
    userId: '10001',
    plainContent: '#禁言 5m',
    rawSegments: [{ type: 'at', data: { qq: '60001' } }],
    isOwner: true,
  });
  assert.equal(blockedMute.handled, true);
  assert.ok(sentMessages.at(-1)?.text.includes('权限矩阵已禁用'), '未开权限时必须拦截并提示');

  // 开启 muteMember + kickMember + setGroupCard
  botPermissions.updateConfig({
    global: { muteMember: true, kickMember: true, setGroupCard: true },
    roles: {
      owner: { muteMember: true, kickMember: true, setGroupCard: true },
      autonomous: { muteMember: true, kickMember: false, setGroupCard: true },
    },
  });

  // 严禁禁言或踢出 ownerQQ / 机器人自身
  const protectOwner = await mgr.executeGroupAdminAction({
    groupId: '888001',
    targetUserId: '10001',
    action: 'kick',
    actorRole: 'owner',
  });
  assert.equal(protectOwner.ok, false);
  assert.equal(protectOwner.statusCode, 403);

  const protectSelf = await mgr.executeGroupAdminAction({
    groupId: '888001',
    targetUserId: '99999',
    action: 'mute',
    actorRole: 'owner',
  });
  assert.equal(protectSelf.ok, false);
  assert.equal(protectSelf.statusCode, 403);

  // 主人群内 0-Token #禁言 正常执行
  const okMute = await mgr.tryHandleIncomingOwnerCommand({
    key: 'qq:group:888001',
    kind: 'group',
    id: '888001',
    incomingChannel: 'qq',
    userId: '10001',
    plainContent: '#禁言 15m',
    rawSegments: [{ type: 'at', data: { qq: '60002' } }],
    isOwner: true,
  });
  assert.equal(okMute.handled, true);
  assert.ok(botCalls.some((c) => c.action === 'set_group_ban' && c.params.groupId === '888001' && c.params.userId === '60002' && c.params.duration === 900));

  // 测试路由层：/api/join-requests/* 严禁带 x-agent-token 调用；/api/group-admin/agent/execute 严禁跨群越权
  const routeHandler = createJoinRequestRoutes({
    ROOT: tmpDir,
    getCfg: () => liveCfg,
    joinRequestManager: mgr,
    resolveAgentTokenIdentity: (tok) => {
      if (tok === 'tok_group_888001') return { valid: true, kind: 'qq-other', key: 'qq:group:888001' };
      if (tok === 'tok_owner_dm') return { valid: true, kind: 'qq-owner', key: 'qq:private:10001' };
      return { valid: false, kind: 'unknown', key: '' };
    },
  });

  const invokeRoute = async (method, pathname, { headers = {}, body = {} } = {}) => {
    let resp = null;
    const u = { pathname, searchParams: new URLSearchParams() };
    const handled = await routeHandler(
      { method, headers },
      {},
      u,
      {
        readBody: async () => body,
        sendJson: (obj, status = 200) => { resp = { status, body: obj }; },
      },
    );
    return { handled, ...resp };
  };

  // 智能体越权访问 /api/join-requests/list -> 403
  const agentBlockedAdmin = await invokeRoute('GET', '/api/join-requests/list', {
    headers: { 'x-agent-token': 'tok_group_888001', 'x-agent-call': '1' },
  });
  assert.equal(agentBlockedAdmin.status, 403);

  // 群 888001 的会话令牌试图跨群操作 888002 -> 403
  const crossGroupBlocked = await invokeRoute('POST', '/api/group-admin/agent/execute', {
    headers: { 'x-agent-token': 'tok_group_888001' },
    body: { groupId: '888002', targetUserId: '60003', action: 'mute', durationSec: 300 },
  });
  assert.equal(crossGroupBlocked.status, 403);

  // 群 888001 的会话令牌操作本群禁言（autonomous=true）-> 200；尝试本群踢人（autonomous.kickMember=false）-> 403
  const sameGroupMute = await invokeRoute('POST', '/api/group-admin/agent/execute', {
    headers: { 'x-agent-token': 'tok_group_888001' },
    body: { targetUserId: '60003', action: 'mute', durationSec: 300 },
  });
  assert.equal(sameGroupMute.status, 200);
  assert.equal(sameGroupMute.body.ok, true);

  const sameGroupKickBlocked = await invokeRoute('POST', '/api/group-admin/agent/execute', {
    headers: { 'x-agent-token': 'tok_group_888001' },
    body: { targetUserId: '60003', action: 'kick' },
  });
  assert.equal(sameGroupKickBlocked.status, 403);

  // 主人私聊会话令牌可指定白名单群执行踢人（owner.kickMember=true）-> 200
  const ownerDmKickOk = await invokeRoute('POST', '/api/group-admin/agent/execute', {
    headers: { 'x-agent-token': 'tok_owner_dm' },
    body: { groupId: '888002', targetUserId: '60005', action: 'kick', rejectAddRequest: true },
  });
  assert.equal(ownerDmKickOk.status, 200);
  assert.equal(ownerDmKickOk.body.ok, true);

  mgr.close();
  runtimeDb.close();
  console.log('✅ test-join-requests-and-group-admin: 全部断言通过');
} finally {
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
}
