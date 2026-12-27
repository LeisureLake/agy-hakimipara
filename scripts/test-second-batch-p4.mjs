import { fileURLToPath as __shimFileUrl } from 'node:url';
import { dirname as __shimDir, resolve as __shimResolve } from 'node:path';
import { installSplitSourceTestShim as __installSplitShim } from './helpers/split-source-test-shim.mjs';
__installSplitShim(__shimResolve(__shimDir(__shimFileUrl(import.meta.url)), '..'));
import { assembleConsoleTemplate } from '../src/console-template-assembler.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readBridgeSourceTree } from './helpers/read-bridge-source.mjs';
import { createBotPermissionsManager } from '../src/bot-permissions.js';
import { createSqliteMemoryEngine, extractMemberFactsFromTexts } from '../src/memory-sqlite.js';
import { createBiliClient, parseExactJson } from '../src/bili-client.js';
import { createDouyinWatchManager } from '../src/douyin-watch.js';
import { buildMcpConsoleHtml, normalizeBridgeProxyPath } from '../src/mcp-console-app.js';
import { createConsoleAdminRoutes } from '../src/routes/console-admin.js';
import { createAgyDailySchedule, getBeijingParts } from '../src/agy-daily-schedule.js';
import { createSharedMemoryAndGenericRoutes } from '../src/routes/shared-memory.js';
import { createSocialV2CoreRoutes } from '../src/routes/social-v2-core.js';
import { clearLocalVersionInfoCache, getLocalVersionInfo, performOnlineUpdate } from '../src/self-updater.js';
import { createTokenLedger } from '../src/token-ledger.js';
import { loadSlang, normalizeSlangScope, slangScopeVisible } from '../src/slang-learner.js';
import { createExtensionManager } from '../src/extensions-loader.js';
import {
  filterStickerEntries,
  loadStickerStore,
  normalizeNoteScope,
  noteScopeVisible,
  stickerForScope,
} from '../src/sticker-lib.js';
import { createExtensionsAndStickersRoutes } from '../src/routes/extensions-and-stickers.js';
import {
  DEFAULT_STUDIO_CONFIG,
  buildRefImagePromptHint,
  createRefImageStore,
  generateImageViaOpenAiCompat,
  shouldAttachSelfRefForMessage,
} from '../src/ref-image-lib.js';
import { buildSafeImageGenEnvelope } from '../src/codex-imagegen.js';
import { Readable } from 'node:stream';
import { AgyApiClient, normalizeAgyUsage } from '../src/agy-client.js';

// 第二批核心能力并发分片套件 (4/6，共 16 组测试)
test('跨平台显式命名空间：QQ/微信同数字 ID 撞号不混淆、重启迁移隔离与防跨平台伪造', async () => {
  const { createConsoleAdminRoutes } = await import('../src/routes/console-admin.js');
  const { createSocialV2MediaRoutes } = await import('../src/routes/social-v2-media.js');
  const { createMediaPipeline } = await import('../src/bridge/media-pipeline.js');
  const { WeChatIdMap } = await import('../sidecars/wechat-bridge/bridge.mjs');
  const {
    SUPPORTED_PLATFORMS,
    parsePlatformKey,
    makePlatformKey,
    canonicalPlatformSessionKey,
    contactCompositeKey,
    resolveLegacyBareKey,
    isGroupSessionKey,
    isPrivateSessionKey,
  } = await import('../src/platform-key.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ns-e2e-'));
  const tinyPngB64 = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
    0x54, 0x78, 0xda, 0x63, 0xfc, 0xcf, 0xc0, 0x50,
    0x0f, 0x00, 0x04, 0x85, 0x01, 0x80, 0x84, 0xa9,
    0x8c, 0x21, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
    0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]).toString('base64');
  try {
    const qqCalls = [];
    const wxCalls = [];
    const qqMediaCalls = [];
    const wxMediaCalls = [];

    const qqBot = {
      isConnected: true,
      selfInfo: { user_id: '10001', nickname: 'QQ猫' },
      getFriendList: async () => [{ user_id: '800000001', nickname: 'QQ好友Alice', remark: 'Alice' }],
      getGroupList: async () => [{ group_id: '700000001', group_name: 'QQ测试群', member_count: 10 }],
      sendPrivateMessage: async (uid, seg) => { qqCalls.push({ action: 'send_private_msg', uid, seg }); return { message_id: 101 }; },
      sendGroupMessage: async (gid, seg) => { qqCalls.push({ action: 'send_group_msg', gid, seg }); return { message_id: 102 }; },
      getImage: async (params) => {
        qqMediaCalls.push(params);
        return { base64: tinyPngB64 };
      },
      call: async (action, params) => {
        qqCalls.push({ action, params });
        if (action === 'get_image') {
          qqMediaCalls.push(params);
          return { file: '' };
        }
        if (action === 'get_msg') {
          return { message_id: params.message_id, group_id: 700000001, sender: { user_id: 800000001, nickname: 'QQAlice' }, message: [{ type: 'text', data: { text: 'qq msg' } }] };
        }
        return { message_id: 103 };
      },
      getMessage: async (id) => {
        qqCalls.push({ action: 'get_msg', id });
        return { message_id: id, group_id: 700000001, sender: { user_id: 800000001, nickname: 'QQAlice' }, message: [{ type: 'text', data: { text: 'qq receipt' } }] };
      },
    };
    const wechatBot = {
      isConnected: true,
      selfInfo: { user_id: '990000001', nickname: '微信猫' },
      getFriendList: async () => [{ user_id: '800000001', nickname: '微信好友Bob', remark: 'Bob' }],
      getGroupList: async () => [{ group_id: '700000001', group_name: '微信工作群', member_count: 8 }],
      sendPrivateMessage: async (uid, seg) => { wxCalls.push({ action: 'send_private_msg', uid, seg }); return { message_id: 201 }; },
      sendGroupMessage: async (gid, seg) => { wxCalls.push({ action: 'send_group_msg', gid, seg }); return { message_id: 202 }; },
      getImage: async (params) => {
        wxMediaCalls.push(params);
        return { base64: tinyPngB64 };
      },
      call: async (action, params) => {
        wxCalls.push({ action, params });
        if (action === 'get_image') {
          wxMediaCalls.push(params);
          // 1x1 PNG base64
          return { base64: tinyPngB64 };
        }
        return { message_id: 203 };
      },
      getMessage: async (id) => {
        wxCalls.push({ action: 'get_msg', id });
        return { message_id: id, group_id: 700000001, sender: { user_id: 800000001, nickname: 'WxBob' }, message: [{ type: 'text', data: { text: 'wx receipt' } }] };
      },
    };

    const qqEntityIds = { groups: new Set(), friends: new Set() };
    const wechatEntityIds = { groups: new Set(), friends: new Set() };
    const sessionTransportMap = new Map();
    const botPermissions = createBotPermissionsManager({ stateDir: tmpDir });
    // 同群号下仅禁掉 wechat 700000001 的 sendText，qq 700000001 放行
    botPermissions.updateConfig({
      groups: {
        'wechat:700000001': { sendText: false },
        'qq:700000001': { sendText: true },
      },
    });

    const convs = new Map();
    const mkState = (token) => ({
      wakeConfig: { mode: 'diving', infinite: true, triggers: { atMention: true, probability: 0.05, speakerIds: [] }, noActionCount: 0 },
      recentMessages: [{ seq: 1, messageId: '501', sender: 'Tester', text: 'hi', plain: 'hi', userId: '800000001', isSelf: false }],
      unread: [],
      agentToken: token,
      sendTimes: [],
      wakeTimes: [],
    });
    convs.set('qq:private:800000001', mkState('tok-qq-priv'));
    convs.set('wechat:private:800000001', mkState('tok-wx-priv'));
    convs.set('qq:group:700000001', mkState('tok-qq-grp'));
    convs.set('wechat:group:700000001', mkState('tok-wx-grp'));

    const cfg = {
      ownerQQ: '10001',
      allow: { groups: ['700000001'], private: ['800000001'] },
      deny: { groups: [], private: [] },
      socialV2: { enabled: true, send: { maxMessageChars: 500, maxSendPerMinute: 20, maxSendPerHour: 100 } },
    };

    function resolveSessionPlatform(key) {
      const parsed = parsePlatformKey(key);
      if (!parsed) return { ok: false, status: 'invalid', platform: '', key: null };
      if (parsed.explicit) return { ok: true, status: 'explicit', platform: parsed.platform, key: parsed.key, parsed };
      return resolveLegacyBareKey(key, {
        qqGroups: qqEntityIds.groups,
        qqFriends: qqEntityIds.friends,
        wechatGroups: wechatEntityIds.groups,
        wechatFriends: wechatEntityIds.friends,
      });
    }
    function getBotForKey(key) {
      const res = resolveSessionPlatform(key);
      if (!res.ok) throw new Error(`拒绝未明确归属会话: ${key} (${res.status})`);
      return res.platform === 'wechat' ? wechatBot : qqBot;
    }

    const memContactsCache = {
      at: 0,
      friends: [],
      groups: [],
      friendMap: new Map(),
      groupMap: new Map(),
      friendPlatformMap: new Map(),
      groupPlatformMap: new Map(),
      dismissedFriendUids: new Set(),
    };
    const sharedCtx = {
      cfg,
      getCfg: () => cfg,
      ROOT: tmpDir,
      STATE_DIR: tmpDir,
      bot: qqBot,
      wechatBot,
      qqEntityIds,
      wechatEntityIds,
      sessionTransportMap,
      botPermissions,
      memContactsCache,
      currentMode: 'reserved2',
      socialV2: { paused: false, conversations: convs },
      canonicalV2Key: (k) => canonicalPlatformSessionKey(k),
      resolveSessionPlatform,
      getBotForKey,
      isWechatKey: (k) => resolveSessionPlatform(k).platform === 'wechat',
      allowed: () => true,
      modeAllowed: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      shouldBlockSilentReply: () => false,
      agentTokenOk: (k, tok) => convs.get(k)?.agentToken === tok,
      getSocialV2State: (k) => {
        const st = convs.get(canonicalPlatformSessionKey(k));
        if (!st) throw new Error(`missing state ${k}`);
        return st;
      },
      saveSocialV2State: () => {},
      sendWakePromptV2: async () => {},
      computeGapsV2: () => [],
      captureSendGuard: () => () => {},
      escapeCqText: (s) => s,
      redactKnownTokensOnly: (s) => s,
      log: () => {},
      appendActivity: () => {},
      normalizeSpeakerIdsV2: (x) => Array.isArray(x) ? x : [],
      defaultWakeConfigV2: () => ({ mode: 'diving', infinite: true, triggers: { atMention: true } }),
      isSleepingConfigV2: () => false,
      preSleepWaitBlockedV2: () => false,
      acknowledgeMessagesV2: () => 0,
      ensureWakeableV2: () => {},
      cancelReplyCheckV2: () => {},
      scheduleReplyCheckV2: () => {},
      recordSentMessagesV2: (k, msgs) => {
        const st = convs.get(k);
        for (const m of msgs) st.recentMessages.push({ seq: st.recentMessages.length + 1, sender: '我', text: m, plain: m, isSelf: true });
      },
      sendMessagesV2: async (k, msgs) => {
        const p = parsePlatformKey(k);
        const tb = getBotForKey(k);
        for (const m of msgs) {
          if (p.kind === 'private') await tb.sendPrivateMessage(Number(p.id), m);
          else await tb.sendGroupMessage(Number(p.id), m);
        }
        return msgs;
      },
      applyContactsSnapshot: ({ friends, groups }) => {
        if (friends) memContactsCache.friends = friends;
        if (groups) memContactsCache.groups = groups;
      },
      resolveReplyInfo: async (kind, convId, msgId, _selfId, platform = '') => {
        const sKey = platform ? makePlatformKey(platform, kind, convId) : `${kind}:${convId}`;
        const raw = await getBotForKey(sKey).getMessage(Number(msgId));
        return { sender: raw?.sender?.nickname || '', text: raw?.message?.[0]?.data?.text || '', userId: String(raw?.sender?.user_id || '') };
      },
      findMessageMedia: (k, mid) => {
        if (k === 'wechat:group:700000001' && mid === '801') return [{ kind: 'image', file: 'wximg_only_wx.png' }];
        if (k === 'qq:group:700000001' && mid === '801') return [{ kind: 'image', file: 'wximg_cross_leak.png' }];
        return [];
      },
      markReadCalledKeys: new Set(),
      state: { sessions: {} },
      requestedReadThroughSeqV2: (_st, b) => Number(b?.throughSeq || 0),
      findCjkSpaceWarning: () => null,
      findSplitBoundaryWarning: () => null,
      unquoteJsonString: (s) => s,
      withTimeout: (p) => p,
    };

    const mediaPipeline = createMediaPipeline({
      getCfg: () => cfg,
      getCurrentMode: () => 'reserved2',
      getBot: () => qqBot,
      getBotForMedia: (media, opts) => {
        const fileRef = String(media?.file || '');
        const resolved = opts?.sessionKey ? resolveSessionPlatform(opts.sessionKey) : null;
        if (opts?.sessionKey && !resolved?.ok) return null;
        if (fileRef.startsWith('wximg_')) {
          if (resolved && resolved.platform !== 'wechat') return null;
          return wechatBot || null;
        }
        if (resolved && resolved.platform === 'wechat') return wechatBot || null;
        return qqBot;
      },
      getSocialV2: () => sharedCtx.socialV2,
      getSocialV2State: (k) => sharedCtx.getSocialV2State(k),
      getMessageMediaStore: () => new Map(),
      extractMediaFromSegments: () => [],
      log: () => {},
    });
    sharedCtx.fetchMediaData = mediaPipeline.fetchMediaData;

    const adminHandler = createConsoleAdminRoutes(sharedCtx);
    const v2CoreHandler = createSocialV2CoreRoutes(sharedCtx);
    const v2MediaHandler = createSocialV2MediaRoutes(sharedCtx);

    const callRoute = async (handler, method, reqPath, bodyObj = null, headers = {}) => {
      let status = 200;
      let payload = null;
      const req = {
        method,
        headers,
        [Symbol.asyncIterator]: async function* () {
          if (bodyObj !== null) yield Buffer.from(JSON.stringify(bodyObj), 'utf8');
        },
      };
      const url = new URL(`http://127.0.0.1${reqPath}`);
      const handled = await handler(req, { statusCode: 200, setHeader() {}, end() {} }, url, {
        readBody: async () => bodyObj ?? {},
        sendJson: (obj, code = 200) => { status = code; payload = obj; },
      });
      return { handled, status, payload };
    };

    // (1) QQ 与微信好友同数字 ID 800000001：联系人列表必须同时保留，且消息按命名空间分流
    const contactsRes = await callRoute(adminHandler, 'GET', '/api/onebot/contacts');
    assert.equal(contactsRes.status, 200);
    assert.equal(contactsRes.payload.friends.length, 2, '同数字 ID 800000001 的 QQ 与微信好友必须全部保留');
    assert.ok(contactsRes.payload.friends.some((f) => f.platform === 'qq' && f.sessionKey === 'qq:private:800000001'));
    assert.ok(contactsRes.payload.friends.some((f) => f.platform === 'wechat' && f.sessionKey === 'wechat:private:800000001'));
    assert.equal(contactsRes.payload.groups.length, 2, '同数字 ID 700000001 的 QQ 与微信群必须全部保留');
    assert.ok(contactsRes.payload.groups.some((g) => g.platform === 'qq' && g.sessionKey === 'qq:group:700000001'));
    assert.ok(contactsRes.payload.groups.some((g) => g.platform === 'wechat' && g.sessionKey === 'wechat:group:700000001'));

    const sendQqPriv = await callRoute(
      v2CoreHandler, 'POST', '/api/socialV2/send-message',
      { key: 'qq:private:800000001', messages: ['给QQ好友'], throughSeq: 1 },
      { 'x-agent-token': 'tok-qq-priv' },
    );
    const sendWxPriv = await callRoute(
      v2CoreHandler, 'POST', '/api/socialV2/send-message',
      { key: 'wechat:private:800000001', messages: ['给微信好友'], throughSeq: 1 },
      { 'x-agent-token': 'tok-wx-priv' },
    );
    assert.equal(sendQqPriv.status, 200);
    assert.equal(sendWxPriv.status, 200);
    assert.deepEqual(qqCalls.filter((c) => c.action === 'send_private_msg').map((c) => c.seg), ['给QQ好友']);
    assert.deepEqual(wxCalls.filter((c) => c.action === 'send_private_msg').map((c) => c.seg), ['给微信好友']);

    // (2) QQ 群与微信群同数字 ID 700000001：权限、会话历史与发送目标互不交叉
    const sendQqGrp = await callRoute(
      v2CoreHandler, 'POST', '/api/socialV2/send-message',
      { key: 'qq:group:700000001', messages: ['发QQ群'], throughSeq: 1 },
      { 'x-agent-token': 'tok-qq-grp' },
    );
    const sendWxGrp = await callRoute(
      v2CoreHandler, 'POST', '/api/socialV2/send-message',
      { key: 'wechat:group:700000001', messages: ['发微信群'], throughSeq: 1 },
      { 'x-agent-token': 'tok-wx-grp' },
    );
    assert.equal(sendQqGrp.status, 200, 'qq:group:700000001 应放行到 QQ bot');
    assert.equal(sendWxGrp.status, 403, 'wechat:group:700000001 的独立权限禁止应生效，且不串入 QQ 群');
    assert.equal(convs.get('qq:group:700000001').recentMessages.some((m) => m.text === '发QQ群'), true);
    assert.equal(convs.get('wechat:group:700000001').recentMessages.some((m) => m.text === '发QQ群'), false);

    // (3) 重启并恢复旧 contacts-cache、wechat-id-map 和 socialV2 状态：唯一项正确迁移，撞号/不确定项隔离
    const migrateDir = path.join(tmpDir, 'migrate-state');
    fs.mkdirSync(migrateDir, { recursive: true });
    const wxMapPath = path.join(migrateDir, 'wechat-id-map.json');
    const wxIdMap = new WeChatIdMap(wxMapPath);
    const clashNum = wxIdMap.toNumeric('p:wx_clash_friend', 'WxClash', { isGroup: false });
    const wxOnlyNum = wxIdMap.toNumeric('p:wx_only_friend', 'WxOnly', { isGroup: false });
    assert.equal(typeof wxOnlyNum, 'number');
    assert.notEqual(wxOnlyNum, clashNum);
    // 模拟重启重新从磁盘加载 wechat-id-map.json
    const wxIdMapReloaded = new WeChatIdMap(wxMapPath);
    const wxFriendsAfterReload = wxIdMapReloaded.listFriends();
    assert.equal(wxFriendsAfterReload.length, 2);
    assert.ok(wxFriendsAfterReload.every((item) => item.platform === 'wechat' && item.session_key === `wechat:private:${item.user_id}`));

    const qqOnlyId = '800000093';
    const clashId = String(clashNum);
    const unknownId = '899999999';
    const migratedConvs = new Map();
    const quarantinedConvs = new Map();
    const legacySet = {
      qqGroups: new Set(['700000001']),
      qqFriends: new Set([qqOnlyId, clashId]),
      wechatGroups: new Set(['700000001']),
      wechatFriends: new Set(wxFriendsAfterReload.map((f) => String(f.user_id))),
    };
    const legacyConvsInput = {
      [`private:${wxOnlyNum}`]: { recentMessages: [{ text: 'old wx' }] },
      [`private:${qqOnlyId}`]: { recentMessages: [{ text: 'old qq' }] },
      [`private:${clashId}`]: { recentMessages: [{ text: 'ambiguous old' }] },
      [`group:${unknownId}`]: { recentMessages: [{ text: 'unknown old' }] },
    };
    for (const [rawK, v] of Object.entries(legacyConvsInput)) {
      const mRes = resolveLegacyBareKey(rawK, legacySet);
      if (mRes.ok) migratedConvs.set(mRes.key, v);
      else quarantinedConvs.set(rawK, { reason: mRes.status, rawState: v });
    }
    assert.ok(migratedConvs.has(`wechat:private:${wxOnlyNum}`), '仅存在于 wechat-id-map 的旧会话应迁移为 wechat:private:<id>');
    assert.ok(migratedConvs.has(`qq:private:${qqOnlyId}`), '仅存在于 QQ 的旧会话应迁移为 qq:private:<id>');
    assert.equal(migratedConvs.has(`private:${clashId}`), false);
    assert.equal(migratedConvs.has(`qq:private:${clashId}`), false);
    assert.equal(migratedConvs.has(`wechat:private:${clashId}`), false);
    assert.equal(quarantinedConvs.get(`private:${clashId}`)?.reason, 'ambiguous', '撞号旧裸 key 必须被安全隔离');
    assert.equal(quarantinedConvs.get(`group:${unknownId}`)?.reason, 'unknown', '无法确定平台的旧裸 key 必须被安全隔离');

    // (4) 错误平台 namespace、缺少 namespace、伪造 platform 参数均被拒绝
    const badNsRes = await callRoute(v2CoreHandler, 'POST', '/api/socialV2/wake', { key: 'tg:group:700000001' });
    assert.equal(badNsRes.status, 400);
    const missingNsClashRes = await callRoute(v2CoreHandler, 'POST', '/api/socialV2/wake', { key: 'group:700000001' });
    assert.equal(missingNsClashRes.status, 400);
    const missingNsUnknownRes = await callRoute(v2CoreHandler, 'POST', '/api/socialV2/wake', { key: 'group:799999999' });
    assert.equal(missingNsUnknownRes.status, 400);
    const forgedPlatWake = await callRoute(v2CoreHandler, 'POST', '/api/socialV2/wake', { key: 'qq:group:700000001', platform: 'wechat' });
    assert.equal(forgedPlatWake.status, 403);
    const forgedPlatSend = await callRoute(
      v2CoreHandler, 'POST', '/api/socialV2/send-message',
      { key: 'qq:group:700000001', platform: 'wechat', messages: ['伪造平台发送'], throughSeq: 1 },
      { 'x-agent-token': 'tok-qq-grp' },
    );
    assert.equal(forgedPlatSend.status, 403);
    const forgedAdminTestSend = await callRoute(
      adminHandler, 'POST', '/api/test-send',
      { key: 'qq:group:700000001', platform: 'wechat', message: 'admin forged' },
    );
    assert.equal(forgedAdminTestSend.status, 403);

    // (5) 跨平台消息回执与图片/附件引用不能跨平台复用
    qqMediaCalls.length = 0;
    wxMediaCalls.length = 0;
    const crossImgLeak = await callRoute(
      v2MediaHandler, 'GET', '/api/images/message?key=qq:group:700000001&messageId=801',
      null,
      { 'x-agent-token': 'tok-qq-grp' },
    );
    assert.equal(crossImgLeak.status, 200);
    assert.equal(crossImgLeak.payload.images.some((im) => Boolean(im?.data)), false, 'QQ 会话不得拉取或解码微信 wximg_* 图片引用');
    assert.equal(wxMediaCalls.length, 0, 'QQ 会话查询 wximg_* 不得调用 wechatBot');
    assert.equal(qqMediaCalls.length, 0, 'QQ 会话遇到 wximg_* 必须 fail-closed 拒绝，不得回落到 qqBot');

    const sameWxImg = await callRoute(
      v2MediaHandler, 'GET', '/api/images/message?key=wechat:group:700000001&messageId=801',
      null,
      { 'x-agent-token': 'tok-wx-grp' },
    );
    assert.equal(sameWxImg.status, 200);
    assert.equal(sameWxImg.payload.images.filter((im) => Boolean(im?.data)).length, 1, '微信会话应正常读取自身 wximg_* 图片');
    assert.equal(wxMediaCalls.length, 1);

    qqCalls.length = 0;
    wxCalls.length = 0;
    await callRoute(
      v2MediaHandler, 'GET', '/api/socialV2/message-detail?key=qq:group:700000001&messageId=777',
      null,
      { 'x-agent-token': 'tok-qq-grp' },
    );
    assert.ok(qqCalls.some((c) => c.action === 'get_msg' && c.id === 777), 'QQ 回执查询只能走 qqBot');
    assert.equal(wxCalls.some((c) => c.action === 'get_msg'), false, 'QQ 回执查询绝不能走到 wechatBot');
    assert.equal(isGroupSessionKey('wechat:group:700000001') && isPrivateSessionKey('qq:private:800000001'), true);
    assert.equal(contactCompositeKey('wechat', '800000001'), 'wechat:800000001');
    assert.ok(SUPPORTED_PLATFORMS.includes('qq') && SUPPORTED_PLATFORMS.includes('wechat'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('updater 嵌套 Windows junction 防护：更新成功与 finalize 失败回滚均不穿越写入外部目录', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-nested-junction-'));
  try {
    const prodDir = path.join(tmpDir, 'prod');
    const upDir = path.join(tmpDir, 'up');
    const externalDir = path.join(tmpDir, 'external-profile-secret');
    fs.mkdirSync(path.join(externalDir, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(externalDir, 'keep.md'), 'EXTERNAL_PROFILE_ORIG', 'utf8');
    fs.writeFileSync(path.join(externalDir, 'nested', 'deep.txt'), 'EXTERNAL_DEEP_ORIG', 'utf8');

    for (const base of [prodDir, upDir]) {
      fs.mkdirSync(path.join(base, 'src'), { recursive: true });
      fs.mkdirSync(path.join(base, 'public'), { recursive: true });
      fs.mkdirSync(path.join(base, 'roles'), { recursive: true });
      fs.mkdirSync(path.join(base, 'sidecars', 'cat_studio'), { recursive: true });
      fs.mkdirSync(path.join(base, 'hooks'), { recursive: true });
      fs.mkdirSync(path.join(base, 'node_modules', '@modelcontextprotocol', 'sdk'), { recursive: true });
      fs.writeFileSync(path.join(base, 'package.json'), JSON.stringify({
        name: 'agy-hakimipara',
        version: base === prodDir ? '2.8.0' : '2.8.1',
        dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' },
      }), 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'bridge.js'), base === prodDir ? '// old_v1' : '// new_v2', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'codex-imagegen.js'), '// codex', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'mcp-onebot-safe.js'), '// mcp', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'mcp-console-app.js'), '// app', 'utf8');
      fs.writeFileSync(path.join(base, 'sidecars', 'cat_studio', 'main.mjs'), '// studio', 'utf8');
      fs.writeFileSync(path.join(base, 'public', 'console.html'), '<h1>v</h1>', 'utf8');
      fs.writeFileSync(path.join(base, 'hooks', 'hooks.json'), '{}', 'utf8');
    }
    fs.mkdirSync(path.join(prodDir, 'state'), { recursive: true });

    const junctionPath = path.join(prodDir, 'roles', 'profile');
    try {
      fs.symlinkSync(externalDir, junctionPath, 'junction');
    } catch (err) {
      t.skip(`当前平台/权限无法创建 junction，跳过嵌套 junction 防护测试: ${err?.code || err?.message}`);
      return;
    }
    assert.equal(fs.lstatSync(junctionPath).isSymbolicLink() || process.platform === 'win32', true);

    // 更新源在 roles/profile 下放置同路径文件与更深层目录，尝试诱导 updater 穿越写入
    fs.mkdirSync(path.join(upDir, 'roles', 'profile', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(upDir, 'roles', 'profile', 'keep.md'), 'HIJACKED_BY_UPDATE', 'utf8');
    fs.writeFileSync(path.join(upDir, 'roles', 'profile', 'nested', 'deep.txt'), 'HIJACKED_DEEP', 'utf8');
    fs.writeFileSync(path.join(upDir, 'roles', 'profile', 'nested', 'injected.txt'), 'SHOULD_NOT_EXIST', 'utf8');

    // 1) 更新成功场景：外部目录保持原状、junction 未被替换、结果明确记录 skippedProtected
    const okRes = await performOnlineUpdate({
      codeRoot: prodDir,
      targetPluginDir: prodDir,
      sourceTarballDir: upDir,
    });
    assert.equal(okRes.ok, true);
    assert.equal(fs.readFileSync(path.join(externalDir, 'keep.md'), 'utf8'), 'EXTERNAL_PROFILE_ORIG');
    assert.equal(fs.readFileSync(path.join(externalDir, 'nested', 'deep.txt'), 'utf8'), 'EXTERNAL_DEEP_ORIG');
    assert.equal(fs.existsSync(path.join(externalDir, 'nested', 'injected.txt')), false);
    assert.equal(fs.realpathSync.native(junctionPath).toLowerCase(), fs.realpathSync.native(externalDir).toLowerCase(), 'roles/profile junction 不得被替换');
    assert.ok(Array.isArray(okRes.skippedProtected) && okRes.skippedProtected.some((x) => x.rel === 'roles/profile'), '必须明确记录被跳过的嵌套 junction 路径');

    // 2) finalize 失败触发回滚场景：外部目录同样不得被修改/删除，junction 保持完好，且 src/bridge.js 回滚到上一版
    let rollbackErr = null;
    try {
      await performOnlineUpdate({
        codeRoot: prodDir,
        targetPluginDir: prodDir,
        sourceTarballDir: upDir,
        _beforeFinalizeTestHook: async () => {
          throw new Error('simulated finalize failure');
        },
      });
    } catch (e) {
      rollbackErr = e;
    }
    assert.ok(rollbackErr, 'finalize 钩子抛错应触发失败回滚');
    assert.match(String(rollbackErr.message || ''), /simulated finalize failure/);
    assert.equal(fs.readFileSync(path.join(externalDir, 'keep.md'), 'utf8'), 'EXTERNAL_PROFILE_ORIG');
    assert.equal(fs.readFileSync(path.join(externalDir, 'nested', 'deep.txt'), 'utf8'), 'EXTERNAL_DEEP_ORIG');
    assert.equal(fs.existsSync(path.join(externalDir, 'nested', 'injected.txt')), false);
    assert.equal(fs.realpathSync.native(junctionPath).toLowerCase(), fs.realpathSync.native(externalDir).toLowerCase(), '回滚后 roles/profile junction 仍应完好');
    assert.ok(Array.isArray(rollbackErr.skippedProtected) && rollbackErr.skippedProtected.some((x) => x.rel === 'roles/profile'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('ref-image-lib & routes: 本地画图参考图库上传校验、标签自动匹配、Codex提示词注入与权限隔离', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-refimg-'));
  const makePng = (tagByte = 1) => Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    tagByte, 0x00, 0x00, 0x01,
  ]);
  try {
    const store = createRefImageStore({ rootDir: tmpRoot });
    // 默认生图接口为原生 AGY 生图
    assert.equal(store.getStudioConfig().provider, 'agy-native');

    // 1. 非法魔数应被拒绝
    assert.throws(
      () => store.add({
        name: '坏文件',
        tags: '测试',
        dataBase64: Buffer.from('not-an-image-text-payload').toString('base64'),
      }),
      /仅支持 PNG、JPEG、WEBP/,
    );

    // 2. 添加三张不同标签与优先级的参考图
    const neko = store.add({
      name: '蓝毛猫娘设定',
      tags: '哈基米, 蓝毛猫娘, 双马尾',
      note: '保持冰蓝色双马尾与红围巾',
      priority: 10,
      dataBase64: `data:image/png;base64,${makePng(1).toString('base64')}`,
      fileName: 'neko.png',
    });
    const scarf = store.add({
      name: '红围巾细节',
      tags: ['哈基米', '围巾', '猫'],
      note: '毛线编织围巾',
      priority: 1,
      dataBase64: makePng(2).toString('base64'),
    });
    const disabledItem = store.add({
      name: '草稿废案',
      tags: '哈基米, 草稿',
      enabled: false,
      dataBase64: makePng(3).toString('base64'),
    });

    assert.equal(store.list().length, 3);
    assert.equal(fs.existsSync(path.join(store.refDir, neko.file)), true);

    // 3. 标签匹配：多标签命中排前、停用项排除、单字「猫」不随意匹配含猫的子串但不作为独立词时若无多词命中不误触
    const hits1 = store.matchByText('帮我画一张哈基米戴着蓝毛猫娘双马尾去逛街', { maxCount: 3 });
    assert.equal(hits1.length, 2);
    assert.equal(hits1[0].id, neko.id);
    assert.ok(hits1[0].matchedTags.includes('哈基米'));
    assert.ok(hits1[0].matchedTags.includes('蓝毛猫娘'));
    assert.equal(hits1.some((h) => h.id === disabledItem.id), false, '停用参考图不得命中');

    // 单字「猫」在普通句子里未独立分词且无其他命中时不误触发
    assert.equal(store.matchByText('今天天气不错，熊猫很可爱', { maxCount: 3 }).length, 0);
    // 作为独立词出现时可以命中
    const singleHit = store.matchByText('请画一只 猫 在窗台上晒太阳', { maxCount: 3 });
    assert.equal(singleHit.length, 1);
    assert.equal(singleHit[0].id, scarf.id);

    // 4. 提示词与 Codex Envelope 注入
    assert.equal(buildRefImagePromptHint([]), '');
    const hintText = buildRefImagePromptHint([hits1[0]]);
    assert.match(hintText, /AGY 生图工作室·本地参考图/);
    assert.match(hintText, /\[人物\] 蓝毛猫娘设定/);
    assert.match(hintText, /保持冰蓝色双马尾与红围巾/);

    const envText = buildSafeImageGenEnvelope({
      prompt: '画一个冬日街景',
      refFiles: [{ filePath: 'ref_1.png', label: neko.name, note: neko.note }],
    });
    assert.match(envText, /ref_1\.png — reference image 1 \(蓝毛猫娘设定：保持冰蓝色双马尾与红围巾\)/);

    // 5. 路由端校验（含管理员隔离、试测脱敏、图片二进制与删除清理）
    const handle = createExtensionsAndStickersRoutes({ refImageStore: store });
    const callRoute = async (method, urlPath, bodyObj = null, headers = {}) => {
      let statusCode = 200;
      let jsonOut = null;
      let rawHeaders = null;
      let rawBuf = null;
      const req = bodyObj !== null
        ? Object.assign(Readable.from([Buffer.from(JSON.stringify(bodyObj), 'utf8')]), { method, headers })
        : { method, headers };
      const res = {
        writeHead: (code, hdrs) => { statusCode = code; rawHeaders = hdrs; },
        end: (buf) => { rawBuf = buf; },
      };
      const handled = await handle(req, res, new URL(`http://127.0.0.1:3120${urlPath}`), {
        readBody: async () => bodyObj || {},
        sendJson: (o, code = 200) => { statusCode = code; jsonOut = o; },
      });
      return { handled, statusCode, jsonOut, rawHeaders, rawBuf };
    };

    const agentDenied = await callRoute('GET', '/api/ref-images', null, { 'x-agent-token': 'tok-1' });
    assert.equal(agentDenied.handled, true);
    assert.equal(agentDenied.statusCode, 403);

    const listRes = await callRoute('GET', '/api/ref-images');
    assert.equal(listRes.jsonOut?.ok, true);
    assert.equal(listRes.jsonOut?.total, 3);
    assert.equal(listRes.jsonOut?.enabledCount, 2);

    const matchRes = await callRoute('POST', '/api/ref-images/test-match', { text: '画个哈基米和双马尾' });
    assert.equal(matchRes.jsonOut?.ok, true);
    assert.equal(matchRes.jsonOut?.items?.[0]?.id, neko.id);
    assert.equal(matchRes.jsonOut?.items?.[0]?.filePath, undefined, '试测接口不得暴露宿主机本地磁盘路径');

    const imgJson = await callRoute('GET', `/api/ref-images/image?id=${encodeURIComponent(neko.id)}&format=json`);
    assert.equal(imgJson.jsonOut?.ok, true);
    assert.match(String(imgJson.jsonOut?.dataUrl || ''), /^data:image\/png;base64,/);

    const delRes = await callRoute('POST', '/api/ref-images/delete', { id: scarf.id });
    assert.equal(delRes.jsonOut?.ok, true);
    assert.equal(delRes.jsonOut?.removedFile, true);
    assert.equal(fs.existsSync(path.join(store.refDir, scarf.file)), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('batch-1 bugfixes: launcher persistence, send-burst kaomoji, desktop shared-memory auth, mcp proxy traversal & token usage', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b1-'));
  try {
    // 1. POST /api/onebot/config 与 POST /api/onebot/reset 不得抹除已保存的 onebot.launcher
    const cfgPath = path.join(tmpRoot, 'config.json');
    const savedLauncher = {
      enabled: true,
      executablePath: 'D:\\SnowLuma\\node.exe',
      args: './index.mjs',
      cwd: 'D:\\SnowLuma',
      autoRestart: true,
    };
    fs.writeFileSync(cfgPath, JSON.stringify({
      onebot: { preset: 'napcat-reverse', mode: 'ws-reverse', reversePath: '/onebot/v11/ws', launcher: savedLauncher },
    }, null, 2), 'utf8');

    const adminCfg = {
      onebot: { preset: 'napcat-reverse', mode: 'ws-reverse', reversePath: '/onebot/v11/ws' },
      onebotLauncher: savedLauncher,
      wechat: { reversePath: '/onebot/v11/wechat' },
    };
    const adminHandle = createConsoleAdminRoutes({
      cfg: adminCfg,
      ROOT: tmpRoot,
      STATE_DIR: path.join(tmpRoot, 'state'),
      bot: {
        isConnected: true,
        selfInfo: { user_id: 10001, nickname: '哈基米' },
        peerImplementation: null,
        reconfigure: async () => ({ mode: 'ws-reverse', connected: true }),
        resetConnection: () => ({
          onebot: { preset: 'napcat-reverse', mode: 'ws-reverse', reversePath: '/onebot/v11/ws', accessToken: '', httpAccessToken: '', wsUrl: 'ws://127.0.0.1:3001', httpUrl: '', tokenInQuery: false, silenceWarnMs: 600_000 },
          transport: { mode: 'ws-reverse', connected: false },
        }),
      },
      onebotHealth: { connected: false, lastPacketAt: 0, lastPacketKind: '', accountOnline: null, good: null, goodSource: '', goodError: '', goodCheckedAt: 0, degraded: false, reason: '' },
      onebotHealthSnapshot: () => ({ connected: true }),
      readConfigObject: (p) => JSON.parse(fs.readFileSync(p, 'utf8')),
      atomicWriteJson: (p, obj) => fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8'),
      log: () => {},
      boundBridgePort: 3120,
      selfUserId: '10001',
      selfNickname: '哈基米',
      selfDisplayName: '哈基米',
    });

    let obSaveOut = null;
    await adminHandle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/onebot/config'),
      {
        readBody: async () => ({ preset: 'napcat-reverse', mode: 'ws-reverse', reversePath: '/onebot/v11/ws', accessToken: 'tok-xyz' }),
        sendJson: (o) => { obSaveOut = o; },
      },
    );
    assert.equal(obSaveOut?.ok, true);
    const afterSaveFile = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.deepEqual(afterSaveFile.onebot?.launcher, savedLauncher, '保存 OneBot 连接配置不得清空 onebot.launcher');

    let obResetOut = null;
    await adminHandle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/onebot/reset'),
      {
        readBody: async () => ({}),
        sendJson: (o) => { obResetOut = o; },
      },
    );
    assert.equal(obResetOut?.ok, true);
    const afterResetFile = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.deepEqual(afterResetFile.onebot?.launcher, savedLauncher, '重置 OneBot 连接配置不得清空 onebot.launcher');

    // 2. POST /api/socialV2/send-burst 在颜文字开启与关闭下均正常发送不崩
    const makeBurstCtx = (kaomojiEnabled) => {
      const sentPayloads = [];
      const st = {
        sendTimes: [],
        wakeConfig: { noActionCount: 1 },
        recentMessages: [],
      };
      const v2Handle = createSocialV2CoreRoutes({
        cfg: {
          socialV2: {
            kaomoji: { enabled: kaomojiEnabled, sendProbability: 1 },
            send: { burstEnabled: true, maxMessageChars: 500, burstMaxMessages: 8 },
          },
        },
        currentMode: 'reserved2',
        agentTokenOk: () => true,
        v2SessionAllowed: () => true,
        v2ToolEnabled: () => true,
        modeAllowed: () => true,
        shouldBlockSilentReply: () => false,
        botPermissions: { evaluate: () => ({ allowed: true }) },
        getSocialV2State: () => st,
        computeGapsV2: (msgs) => msgs.map(() => 0),
        sendMessagesV2: async (_k, msgs) => {
          sentPayloads.push([...msgs]);
          return msgs;
        },
        recordSentMessagesV2: () => {},
        saveSocialV2State: () => {},
        scheduleReplyCheckV2: () => {},
        findCjkSpaceWarning: () => '',
        findSplitBoundaryWarning: () => '',
        canonicalV2Key: (k) => k,
        log: () => {},
        appendActivity: () => {},
      });
      return { v2Handle, sentPayloads };
    };

    for (const flag of [true, false]) {
      const { v2Handle, sentPayloads } = makeBurstCtx(flag);
      let burstRes = null;
      let burstStatus = 200;
      await v2Handle(
        { method: 'POST', headers: { 'x-agent-token': 'tok' } },
        {},
        new URL('http://127.0.0.1:3120/api/socialV2/send-burst'),
        {
          readBody: async () => ({
            key: 'qq:group:123456',
            messages: ['第一句', '第二句 (=^･ω･^=)'],
            kaomoji: '(｡･ω･｡)ﾉ♡',
          }),
          sendJson: (o, code = 200) => { burstRes = o; burstStatus = code; },
        },
      );
      assert.equal(burstStatus, 200);
      assert.equal(burstRes?.ok, true);
      assert.equal(sentPayloads.length, 1);
    }

    // 3. /api/shared-memory/desktop/* 必须校验桌面主人身份，拒绝无桌面令牌的 x-agent-call 与 x-agent-token
    const smHandle = createSharedMemoryAndGenericRoutes({
      getCfg: () => ({}),
      ROOT: tmpRoot,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      sharedMemory: {
        query: ({ canReadOwner }) => ({ ok: true, canReadOwner, items: [] }),
      },
      verifyDesktopOwnerCall: (reqObj) => reqObj.headers?.['x-desktop-token'] === 'desktop-ok',
      log: () => {},
      appendActivity: () => {},
    });
    const callSm = async (headers) => {
      let status = 200;
      let json = null;
      await smHandle(
        { method: 'GET', headers },
        {},
        new URL('http://127.0.0.1:3120/api/shared-memory/desktop/list'),
        { readBody: async () => ({}), sendJson: (o, code = 200) => { json = o; status = code; } },
      );
      return { status, json };
    };
    assert.equal((await callSm({ 'x-agent-call': '1' })).status, 403);
    assert.equal((await callSm({ 'x-agent-token': 'qq-tok' })).status, 403);
    assert.equal((await callSm({ 'x-agent-call': '1', 'x-desktop-token': 'desktop-ok' })).status, 200);

    // 4. normalizeBridgeProxyPath 拦截归一化路径穿越与跨源企图
    assert.equal(normalizeBridgeProxyPath('onebot/v11/ws').ok, false);
    assert.equal(normalizeBridgeProxyPath('api/../onebot/v11/ws').ok, false);
    assert.equal(normalizeBridgeProxyPath('foo/bar/../../OneBot/status').ok, false);
    assert.equal(normalizeBridgeProxyPath('//evil.com/x').ok, false);
    assert.equal(normalizeBridgeProxyPath('http://evil.com/x').ok, false);
    const okProxy = normalizeBridgeProxyPath('/api/status?full=1');
    assert.equal(okProxy.ok, true);
    assert.equal(okProxy.cleanPath, 'api/status?full=1');

    // 5. client-ls total_tokens 含 cache_read_tokens 后 normalizeAgyUsage 不得二次扣减 inputTokens
    const normUsage = normalizeAgyUsage({
      input_tokens: 1500,
      cache_read_tokens: 1000,
      output_tokens: 200,
      total_tokens: 1500 + 1000 + 200,
    }, 'claude-sonnet-4');
    assert.equal(normUsage.inputTokens, 1500);
    assert.equal(normUsage.cacheReadTokens, 1000);
    assert.equal(normUsage.outputTokens, 200);

    // 6. bridge.js 核心逻辑回归断言
    const bridgeSrc = readBridgeSourceTree(process.cwd());
    assert.match(bridgeSrc, /if\s*\(\s*sub\s*===\s*'lift_ban'\s*\|\|\s*\(\s*sub\s*!==\s*'ban'\s*&&\s*duration\s*<=\s*0\s*\)\s*\)/, '全员禁言 duration=-1 不得误入解禁分支');
    assert.match(bridgeSrc, /scheduleProactiveCheckV2\(convKey\('private',\s*cfg\.ownerQQ,\s*'qq'\)\)/, '管理员主动私聊应使用带平台前缀 key');
    assert.match(bridgeSrc, /const privTarget = convKey\('private',\s*event\.user_id,\s*incomingChannel\)/, 'TRPG 暗骰应使用与消息通道一致的带平台前缀 key');
    assert.match(bridgeSrc, /else if \(onebotHealth\.hint\)\s*\{\s*hint = onebotHealth\.hint;\s*\}/, 'onebotHealthSnapshot 应透出 onebotHealth.hint');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('batch-2 bugfixes: sqlite fact negation & like escape, bili 16-digit int & redirect guard, whitelist/social validation, sticker fail-closed & douyin stop race', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b2-'));
  try {
    // 1. memory-sqlite: 否定词范围、LIKE 通配转义、关闭好感度时不补写 24 分
    const factsPos = extractMemberFactsFromTexts(['我不出门了，我喜欢吃火锅']);
    assert.ok(factsPos.some((f) => f.content === '爱吃 火锅'), `应提取为「爱吃 火锅」，实际=${JSON.stringify(factsPos)}`);
    const factsNeg = extractMemberFactsFromTexts(['我不太喜欢吃香菜']);
    assert.ok(factsNeg.some((f) => f.content === '不太吃 香菜'));

    const mem = createSqliteMemoryEngine({ stateDir: path.join(tmpRoot, 'mem') });
    mem.setAffectionConfig({ enabled: false });
    const nowTs = Date.now();
    mem.recordEvent({ scope: 'group:9001', userId: '1001', nickname: 'User_A', text: '折扣达到 100% 啦', isSelf: false, ts: nowTs - 1000 });
    mem.recordEvent({ scope: 'group:9001', userId: '1002', nickname: 'User_B', text: '普通消息不含百分号', isSelf: false, ts: nowTs });
    const likeRes = mem.searchHistory({ scope: 'group:9001', query: '%' });
    assert.equal(likeRes.items.length, 1, 'LIKE 查询中的 % 不得退化为通配匹配全部消息');
    assert.equal(likeRes.items[0].userId, '1001');

    const backfill = mem.backfillFromSocialV2({
      'qq:private:777': {
        recentMessages: [{ isSelf: false, sender: '七七', plain: '你好呀', time: new Date(nowTs).toISOString() }],
      },
    });
    assert.equal(backfill.profilesAdded, 1);
    const prof777 = mem.listProfiles({ groupId: 'private' }).find((p) => p.userId === '777');
    assert.equal(prof777?.affinity ?? 0, 0, '好感度关闭时冷启动补录不得写入非 0 热身好感分');
    mem.close?.();

    // 2. bili-client: 16 位安全整数保持 number；fetchSafeBiliBytes 拦截跳转非白名单域名
    const parsedInt = parseExactJson('{"safe":1000000000000000,"maxSafe":9007199254740991,"overflow":9007199254740992}');
    assert.equal(typeof parsedInt.safe, 'number');
    assert.equal(parsedInt.safe, 1000000000000000);
    assert.equal(typeof parsedInt.maxSafe, 'number');
    assert.equal(parsedInt.maxSafe, 9007199254740991);
    assert.equal(typeof parsedInt.overflow, 'string');
    assert.equal(parsedInt.overflow, '9007199254740992');

    const bili = createBiliClient({
      dataDir: path.join(tmpRoot, 'bili'),
      throttleGapMs: 0,
      fetchImpl: async () => new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example.com/payload.jpg' },
      }),
    });
    await assert.rejects(
      () => bili.fetchSafeBiliBytes('https://i0.hdslb.com/bfs/archive/test.jpg'),
      /非 B 站官方媒体域名/,
    );

    // 3. console-admin & social-v2-core: whitelist/social 参数清洗与字段过滤
    const cfgPath = path.join(tmpRoot, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ allow: { groups: [], private: [] }, deny: { groups: [], private: [] }, social: { triggerProbability: 0.2, contextWindow: 20 } }, null, 2), 'utf8');
    const adminCfg = { allow: { groups: [], private: [] }, deny: { groups: [], private: [] }, ownerQQ: null, social: { triggerProbability: 0.2, contextWindow: 20 } };
    const adminHandle = createConsoleAdminRoutes({
      cfg: adminCfg,
      ROOT: tmpRoot,
      STATE_DIR: path.join(tmpRoot, 'state'),
      readConfigObject: (p) => JSON.parse(fs.readFileSync(p, 'utf8')),
      atomicWriteJson: (p, o) => fs.writeFileSync(p, JSON.stringify(o, null, 2), 'utf8'),
      reconcileSessionPolicies: () => {},
      normalizeOwnerQQ: (v) => v,
      log: () => {},
    });

    let wlRes = null;
    await adminHandle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/whitelist'),
      {
        readBody: async () => ({ allow: { groups: ['', '  ', '-5', '1.5', '123456'] } }),
        sendJson: (o) => { wlRes = o; },
      },
    );
    assert.deepEqual(wlRes?.allow?.groups, [123456]);

    let socRes = null;
    await adminHandle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/social'),
      {
        readBody: async () => ({ triggerProbability: 'not-a-num', contextWindow: 'bad', evilInjected: 'oops' }),
        sendJson: (o) => { socRes = o; },
      },
    );
    assert.equal(socRes?.ok, true);
    const savedFile = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(savedFile.social.triggerProbability, 0.2);
    assert.equal(savedFile.social.contextWindow, 20);
    assert.equal(savedFile.social.evilInjected, undefined);

    // POST /api/socialV2/config 不污染 forceSyncSessions / maxConcurrentTurns
    const v2CfgPath = path.join(tmpRoot, 'v2', 'config.json');
    fs.mkdirSync(path.dirname(v2CfgPath), { recursive: true });
    fs.writeFileSync(v2CfgPath, JSON.stringify({ socialV2: {} }, null, 2), 'utf8');
    const v2CfgObj = { socialV2: { wake: {} }, agy: { maxConcurrentTurns: 2 } };
    const v2Handle = createSocialV2CoreRoutes({
      cfg: v2CfgObj,
      ROOT: path.join(tmpRoot, 'v2'),
      readConfigObject: (p) => JSON.parse(fs.readFileSync(p, 'utf8')),
      atomicWriteJson: (p, o) => fs.writeFileSync(p, JSON.stringify(o, null, 2), 'utf8'),
      refreshAllDefaultWakeConfigsV2: () => {},
      log: () => {},
    });
    await v2Handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      {
        readBody: async () => ({ forceSyncSessions: true, maxConcurrentTurns: 3, wake: { maxWakePerHour: 15 } }),
        sendJson: () => {},
      },
    );
    const savedV2File = JSON.parse(fs.readFileSync(v2CfgPath, 'utf8'));
    assert.equal(savedV2File.socialV2.forceSyncSessions, undefined);
    assert.equal(savedV2File.socialV2.maxConcurrentTurns, undefined);
    assert.equal(savedV2File.agy?.maxConcurrentTurns, 3);

    // 4. sticker-lib: 未传 currentKey 时 fail-closed 保护私有 noteScope
    const privSticker = {
      id: 'local:hakimi/01_wave.png',
      origin: 'builtin',
      localNote: '秘密梗备注',
      tags: ['秘密'],
      usage: '只在群A用',
      noteScope: 'qq:group:111',
    };
    const safeOut = stickerForScope(privSticker, '');
    assert.equal(safeOut.localNote, '');
    assert.deepEqual(safeOut.tags, []);
    assert.equal(safeOut.usage, '');

    // 5. douyin-watch: 停止观看后进行中的步骤不得再触发 nextVideo / play
    let nextCalled = 0;
    let resolveObserve = null;
    const dw = createDouyinWatchManager({
      stateDir: path.join(tmpRoot, 'dw'),
      getConfig: () => ({ enabled: true, allowedStartHour: 0, allowedEndHour: 23, sessionMinutes: 30, stepIntervalSec: 30 }),
      cdp: {
        ensureBrowserReady: async () => ({ ok: true }),
        play: async () => ({ ok: true }),
        pause: async () => ({ ok: true }),
        observeVideo: () => new Promise((r) => { resolveObserve = r; }),
        nextVideo: async () => { nextCalled += 1; },
      },
      decideFn: async () => ({ action: 'next' }),
    });
    await dw.startAutonomousWatch();
    await new Promise((r) => setTimeout(r, 20));
    await dw.stopAutonomousWatch('手动中止', { pauseBrowser: true });
    resolveObserve?.({ state: { title: '测试视频', url: 'https://www.douyin.com/video/1' }, storyboardBase64: '' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(nextCalled, 0, '停止观看后在途 observe 返回不得继续切下一条视频');
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('chineseThinkingEnabled: 默认开启、配置持久化与前端/提示词接线校验', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-cnthink-'));
  try {
    const cfgPath = path.join(tmpRoot, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ socialV2: { wake: {} } }, null, 2), 'utf8');
    const cfgObj = { socialV2: { wake: { chineseThinkingEnabled: true } }, agy: {} };
    const handle = createSocialV2CoreRoutes({
      cfg: cfgObj,
      ROOT: tmpRoot,
      readConfigObject: (p) => JSON.parse(fs.readFileSync(p, 'utf8')),
      atomicWriteJson: (p, o) => fs.writeFileSync(p, JSON.stringify(o, null, 2), 'utf8'),
      refreshAllDefaultWakeConfigsV2: () => {},
      log: () => {},
    });

    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      { readBody: async () => ({ wake: { chineseThinkingEnabled: false } }), sendJson: () => {} },
    );
    assert.equal(cfgObj.socialV2.wake.chineseThinkingEnabled, false);
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).socialV2.wake.chineseThinkingEnabled, false);

    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      { readBody: async () => ({ wake: { chineseThinkingEnabled: true } }), sendJson: () => {} },
    );
    assert.equal(cfgObj.socialV2.wake.chineseThinkingEnabled, true);
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).socialV2.wake.chineseThinkingEnabled, true);

    const bridgeSrc = readBridgeSourceTree(process.cwd());
    const htmlSrc = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
    const v2JsSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'social-v2.js'), 'utf8');
    assert.match(bridgeSrc, /chineseThinkingEnabled:\s*true/);
    assert.match(bridgeSrc, /【思考语言】.*简体中文/);
    assert.match(htmlSrc, /id="v2ChineseThinkingEnabled"/);
    assert.match(v2JsSrc, /v2ChineseThinkingEnabled/);
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('batch-3 slang autoConfirm & performance optimizations: ledger hysteresis, updater/mcp cache, sqlite indexes & sleep tx, slang corrupt throttle', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b3-'));
  try {
    // 1. 黑话全自动配置持久化 + 完整模式联动接线
    const cfgPath = path.join(tmpRoot, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ slang: {} }, null, 2), 'utf8');
    const adminCfg = { slang: { enabled: true, autoExtract: false, autoResearch: false, autoConfirm: false } };
    const adminHandle = createConsoleAdminRoutes({
      cfg: adminCfg,
      ROOT: tmpRoot,
      STATE_DIR: path.join(tmpRoot, 'state'),
      readConfigObject: (p) => JSON.parse(fs.readFileSync(p, 'utf8')),
      atomicWriteJson: (p, o) => fs.writeFileSync(p, JSON.stringify(o, null, 2), 'utf8'),
      invalidateSlangLearnerSession: () => {},
      log: () => {},
    });
    let slangRes = null;
    await adminHandle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/slang/config'),
      {
        readBody: async () => ({ enabled: true, autoExtract: true, autoResearch: true, autoConfirm: true }),
        sendJson: (o) => { slangRes = o; },
      },
    );
    assert.equal(slangRes?.ok, true);
    assert.equal(adminCfg.slang.autoConfirm, true);
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).slang.autoConfirm, true);

    const bridgeSrc = readBridgeSourceTree(process.cwd());
    const htmlSrc = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
    const obSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'onboarding.js'), 'utf8');
    const slangJsSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'slang-security.js'), 'utf8');
    const v2JsSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'social-v2.js'), 'utf8');
    assert.match(bridgeSrc, /autoConfirm:\s*false/);
    assert.match(bridgeSrc, /entry\.status\s*=\s*SLANG_STATUS\.CONFIRMED/);
    assert.match(htmlSrc, /id="slangAutoConfirm"/);
    assert.match(obSrc, /autoConfirm:\s*true/);
    assert.match(slangJsSrc, /slangAutoConfirm/);
    assert.match(v2JsSrc, /slangAutoConfirm/);

    // 2. token-ledger 迟滞水位淘汰：超过 maxLines=10 时一次压回 8 条（0.85），下条不再立即压缩且累计总量精确
    let fakeNow = 1_700_000_000_000;
    const ledgerFile = path.join(tmpRoot, 'ledger.jsonl');
    const ledger = createTokenLedger({
      file: ledgerFile,
      maxLines: 10,
      now: () => fakeNow,
      resolveKey: () => 'qq:group:1',
    });
    for (let i = 1; i <= 11; i += 1) {
      fakeNow += 1000;
      ledger.ingestEvent({
        sessionId: 'sid-1',
        event: {
          seq: i,
          time: fakeNow,
          type: 'assistant/message',
          data: { turn: i, step: 1, model: 'claude-sonnet-4', usage: { inputTokens: 80, outputTokens: 20 } },
        },
      });
    }
    assert.equal(ledger.stats().samples, 8, '超限时应一次性迟滞淘汰到 85% 水位');
    const compactedAtFirst = ledger.stats().lastCompactedAt;
    fakeNow += 1000;
    ledger.ingestEvent({
      sessionId: 'sid-1',
      event: {
        seq: 12,
        time: fakeNow,
        type: 'assistant/message',
        data: { turn: 12, step: 1, model: 'claude-sonnet-4', usage: { inputTokens: 80, outputTokens: 20 } },
      },
    });
    assert.equal(ledger.stats().samples, 9);
    assert.equal(ledger.stats().lastCompactedAt, compactedAtFirst, '下条采样不得再次触发全量压缩');
    assert.equal(ledger.summary().totals.totalTokens, 1200, '淘汰明细不得丢失累计总量');

    // 3. getLocalVersionInfo 60s 缓存及 force 刷新；buildMcpConsoleHtml 缓存命中
    const verRoot = path.join(tmpRoot, 'ver');
    fs.mkdirSync(verRoot, { recursive: true });
    fs.writeFileSync(path.join(verRoot, 'package.json'), JSON.stringify({ version: '2.8.0' }), 'utf8');
    clearLocalVersionInfoCache(verRoot);
    const v1 = getLocalVersionInfo(verRoot);
    assert.equal(v1.version, '2.8.0');
    fs.writeFileSync(path.join(verRoot, 'package.json'), JSON.stringify({ version: '2.9.9' }), 'utf8');
    assert.equal(getLocalVersionInfo(verRoot).version, '2.8.0', 'TTL 内应命中缓存');
    assert.equal(getLocalVersionInfo(verRoot, { force: true }).version, '2.9.9', 'force 应重读最新版本号');
    clearLocalVersionInfoCache(verRoot);

    const h1 = buildMcpConsoleHtml();
    const h2 = buildMcpConsoleHtml();
    assert.equal(h1, h2);
    assert.ok(h1.length > 1000);

    // 4. memory-sqlite 去除 COALESCE(archived) 与 runSleepConsolidation 事务化正常运作
    const mem = createSqliteMemoryEngine({ stateDir: path.join(tmpRoot, 'mem') });
    mem.addFact({ scope: 'group:500', category: '喜好', ownerUid: '1', content: '每天喝拿铁咖啡提神', importance: 4 });
    const f2 = mem.addFact({ scope: 'group:500', category: '喜好', ownerUid: '1', content: '晚上喜欢看科幻电影', importance: 3 });
    mem.updateFact({ id: f2.id, content: '每天喝拿铁咖啡提神醒脑' });
    const sleepRes = mem.runSleepConsolidation();
    assert.equal(sleepRes.mergedFacts, 1);
    const recalled = mem.recall({ scope: 'group:500', query: '拿铁咖啡', speakerId: '1' });
    assert.equal(recalled.length, 1);
    mem.close();

    // 5. slang-learner 连续读取损坏文件 60s 内不无限产生 .corrupt-* 备份
    const slangDir = path.join(tmpRoot, 'slang');
    fs.mkdirSync(slangDir, { recursive: true });
    const slangFile = path.join(slangDir, 'slang.json');
    fs.writeFileSync(slangFile, '{bad json', 'utf8');
    assert.throws(() => loadSlang(slangFile), /JSON 解析失败/);
    assert.throws(() => loadSlang(slangFile), /JSON 解析失败/);
    const corruptFiles = fs.readdirSync(slangDir).filter((n) => n.startsWith('slang.json.corrupt-'));
    assert.equal(corruptFiles.length, 1, '短时间连续读取损坏黑话库不得重复堆积副本');
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('extensions-loader & routes: 插件设置持久化、密钥脱敏留空保留、调试动作与试跑命令', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ext-cfg-'));
  const extDir = path.join(tmpDir, 'extensions');
  const stateDir = path.join(tmpDir, 'state');
  let mgr = null;
  let mgrReload = null;
  try {
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(
      path.join(extDir, 'weather.mjs'),
      `let lastChangedCfg = null;
      export default {
        id: 'weather-ext',
        name: '天气调试插件',
        version: '1.2.0',
        settings: [
          { key: 'city', label: '城市', type: 'text', default: '北京' },
          { key: 'weatherSecret', label: '访问密钥', type: 'password', default: '' },
          { key: 'days', label: '预报天数', type: 'number', default: 3, min: 1, max: 7 },
          { key: 'brief', label: '精简输出', type: 'boolean', default: true },
        ],
        commands: {
          '/tq': async ({ args, config }) => ({
            handled: true,
            reply: \`[\${args || config.city}] days=\${config.days} brief=\${config.brief} hasKey=\${Boolean(config.weatherSecret)} lastChanged=\${Boolean(lastChangedCfg)}\`,
          }),
        },
        actions: {
          checkCfg: {
            label: '检查当前配置',
            run: async ({ config }) => ({ city: config.city, hasKey: Boolean(config.weatherSecret), days: config.days }),
          },
        },
        hooks: {
          onConfigChange: async ({ config }) => { lastChangedCfg = config; },
        },
      };`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(extDir, 'legacy.mjs'),
      `export default {
        id: 'legacy-ext',
        defaultConfig: { greeting: 'hello', retryCount: 2, authToken: '' },
        commands: { '/hi': async ({ config }) => ({ handled: true, reply: config.greeting }) },
      };`,
      'utf8',
    );

    mgr = createExtensionManager({ extensionsDir: extDir, stateDir });
    await mgr.init();
    const list1 = mgr.list();
    assert.equal(list1.length, 2);

    const legacyMeta = list1.find((x) => x.id === 'legacy-ext');
    assert.equal(legacyMeta.settings.some((s) => s.key === 'greeting' && s.type === 'text'), true);
    assert.equal(legacyMeta.settings.some((s) => s.key === 'authToken' && s.type === 'password' && s.secret === true), true);

    const handle = createExtensionsAndStickersRoutes({ extensionManager: mgr });
    const callExt = async (method, urlPath, bodyObj = null, headers = {}) => {
      let status = 200;
      let json = null;
      const handled = await handle(
        { method, headers },
        {},
        new URL(`http://127.0.0.1:3120${urlPath}`),
        { readBody: async () => bodyObj || {}, sendJson: (o, code = 200) => { json = o; status = code; } },
      );
      return { handled, status, json };
    };

    // 1. 管理员权限拦截
    assert.equal((await callExt('POST', '/api/extensions/config', { id: 'weather-ext', config: { city: '上海' } }, { 'x-agent-token': 'tok' })).status, 403);

    // 2. 更新设置并加密密钥：返回值中 password 字段脱敏，secretConfigured=true，onConfigChange 触发
    const save1 = await callExt('POST', '/api/extensions/config', {
      id: 'weather-ext',
      config: { city: '上海', weatherSecret: 'mock-1', days: 99, brief: false },
    });
    assert.equal(save1.status, 200);
    assert.equal(save1.json?.ok, true);
    assert.equal(save1.json?.config?.city, '上海');
    assert.equal(save1.json?.config?.days, 7, '数字字段应受 max=7 夹紧保护');
    assert.equal(save1.json?.config?.brief, false);
    assert.equal(save1.json?.config?.weatherSecret, '', '接口响应必须脱敏密钥');
    assert.equal(save1.json?.secretConfigured?.weatherSecret, true);

    // 3. 再次保存时不传/传空 weatherSecret 应保留旧密钥
    const save2 = await callExt('POST', '/api/extensions/config', {
      id: 'weather-ext',
      config: { city: '杭州', weatherSecret: '', days: 2 },
    });
    assert.equal(save2.json?.secretConfigured?.weatherSecret, true);

    // 4. 调试动作与试跑命令应读到完整含密钥的持久化配置（跨重启验证）
    mgrReload = createExtensionManager({ extensionsDir: extDir, stateDir });
    await mgrReload.init();
    const handle2 = createExtensionsAndStickersRoutes({ extensionManager: mgrReload });
    let actOut = null;
    await handle2(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/extensions/action'),
      { readBody: async () => ({ id: 'weather-ext', action: 'checkCfg' }), sendJson: (o) => { actOut = o; } },
    );
    assert.equal(actOut?.ok, true);
    assert.deepEqual(actOut?.result, { city: '杭州', hasKey: true, days: 2 });

    let testOut = null;
    await handle2(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/extensions/test-command'),
      { readBody: async () => ({ id: 'weather-ext', text: '/tq 深圳' }), sendJson: (o) => { testOut = o; } },
    );
    assert.equal(testOut?.ok, true);
    assert.equal(testOut?.handled, true);
    assert.match(testOut?.reply || '', /\[深圳\] days=2 brief=false hasKey=true/);
  } finally {
    await mgrReload?.close();
    await mgr?.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('phase-1 agy-image-studio: 四分类参考库、主角自设图省Token门控、OpenAI兼容生图与工作室配置路由', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-studio-p1-'));
  const makePng = (tagByte = 1) => Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    tagByte, 0x00, 0x00, 0x01,
  ]);
  try {
    const store = createRefImageStore({ rootDir: tmpRoot });
    // 默认生图接口为原生 AGY 生图
    assert.equal(store.getStudioConfig().provider, 'agy-native');

    // 1. 四分类参考图与主角自设图互斥切换/清空
    const c1 = store.add({
      name: '猫猫主设1',
      category: 'character',
      isSelf: true,
      tags: '哈基米, 自拍',
      dataBase64: makePng(1).toString('base64'),
    });
    const c2 = store.add({
      name: '猫猫冬季私服',
      category: 'outfit',
      isSelf: true, // 非人物分类不得设为本人主角
      tags: '冬装, 毛衣',
      dataBase64: makePng(2).toString('base64'),
    });
    const c3 = store.add({
      name: '猫猫第二立绘',
      category: 'character',
      tags: '双马尾',
      dataBase64: makePng(3).toString('base64'),
    });
    assert.equal(c1.isSelf, true);
    assert.equal(c2.category, 'character'); // add() 指定 isSelf=true 时强制归入 character 且互斥切换
    assert.equal(store.getSelfEntry()?.id, c2.id);

    const switched = store.setSelf(c3.id);
    assert.equal(switched.selfId, c3.id);
    assert.equal(store.getSelfEntry()?.id, c3.id);
    assert.equal(store.list().filter((x) => x.isSelf).length, 1);

    const thumb = await store.getSelfThumbCache();
    assert.ok(thumb?.data);
    assert.equal(thumb.mimeType, 'image/png');

    // 2. 纯本地零 Token 看图秒认门控
    const imgSquare = [{ data: 'AA==', mimeType: 'image/png', width: 256, height: 256 }];
    const imgWideShot = [{ data: 'AA==', mimeType: 'image/png', width: 1920, height: 1080 }];
    const imgTallShot = [{ data: 'AA==', mimeType: 'image/png', width: 800, height: 2400 }];
    assert.equal(shouldAttachSelfRefForMessage({ images: imgSquare, contextText: '看看这图', alreadySentInSession: true }), false);
    assert.equal(shouldAttachSelfRefForMessage({ images: imgWideShot, contextText: '帮我看下报错' }), false);
    assert.equal(shouldAttachSelfRefForMessage({ images: imgTallShot, contextText: '长聊天记录' }), false);
    assert.equal(shouldAttachSelfRefForMessage({ images: imgWideShot, contextText: '哈基米这截图里画的是你吗', roleNames: ['哈基米'] }), true);
    assert.equal(shouldAttachSelfRefForMessage({ images: imgSquare, contextText: '新表情包' }), true);

    // 3. 路由测试：set-self 与 studio-config 脱敏保存与留空保留
    let clearedCount = 0;
    const handle = createExtensionsAndStickersRoutes({
      refImageStore: store,
      clearSelfRefShownSessions: () => { clearedCount += 1; },
    });
    const callRoute = async (method, urlPath, bodyObj = null, headers = {}) => {
      let status = 200;
      let json = null;
      await handle(
        { method, headers },
        {},
        new URL(`http://127.0.0.1:3120${urlPath}`),
        { readBody: async () => bodyObj || {}, sendJson: (o, code = 200) => { json = o; status = code; } },
      );
      return { status, json };
    };

    assert.equal((await callRoute('GET', '/api/ref-images/studio-config', null, { 'x-agent-token': 't' })).status, 403);
    const saveCfg1 = await callRoute('POST', '/api/ref-images/studio-config', {
      provider: 'openai-compat',
      apiBaseUrl: 'https://img.example.test',
      apiKey: 'm1',
      model: 'gpt-image-1',
      proactiveStrategy: 'contextual',
    });
    assert.equal(saveCfg1.status, 200);
    assert.equal(saveCfg1.json?.config?.apiKey, '');
    assert.equal(saveCfg1.json?.config?.hasApiKey, true);
    assert.ok(clearedCount >= 1);

    // 留空保存不清空原有密钥
    const saveCfg2 = await callRoute('POST', '/api/ref-images/studio-config', {
      provider: 'openai-compat',
      apiBaseUrl: 'https://img.example.test',
      apiKey: '',
    });
    assert.equal(saveCfg2.json?.config?.hasApiKey, true);

    // 切换为 agy-native（AGY 原生生图）并检查提示词输出
    const saveCfgNative = await callRoute('POST', '/api/ref-images/studio-config', {
      provider: 'agy-native',
      proactiveStrategy: 'contextual',
    });
    assert.equal(saveCfgNative.status, 200);
    assert.equal(saveCfgNative.json?.config?.provider, 'agy-native');
    const nativeHint = buildRefImagePromptHint([c3], { provider: 'agy-native' });
    assert.match(nativeHint, /AGY 原生 `image-generator` 子代理/);
    assert.match(nativeHint, /qq_send_generated_image/);

    // 恢复内置默认形象
    const resetSelfRes = await callRoute('POST', '/api/ref-images/set-self', { id: '' });
    assert.equal(resetSelfRes.json?.ok, true);
    assert.equal(store.getSelfEntry(), null);

    // 4. OpenAI 兼容生图 + 多参考图编辑 (mock fetchImpl)
    const calledUrls = [];
    const pngB64 = makePng(9).toString('base64');
    const mockFetch = async (urlStr) => {
      calledUrls.push(String(urlStr));
      return new Response(JSON.stringify({ data: [{ b64_json: pngB64 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const out1 = await generateImageViaOpenAiCompat({
      baseUrl: 'https://img.example.test',
      apiKey: 'm1',
      prompt: '画一只小猫',
      outputDir: path.join(tmpRoot, 'out'),
      fetchImpl: mockFetch,
    });
    assert.equal(fs.existsSync(out1.outputPath), true);
    assert.equal(calledUrls[0], 'https://img.example.test/v1/images/generations');

    const out2 = await generateImageViaOpenAiCompat({
      baseUrl: 'https://img.example.test/v1',
      apiKey: 'm1',
      prompt: '参考图重绘',
      referenceImages: [{ buffer: makePng(5), mimeType: 'image/png' }],
      shape: '16:9 landscape',
      outputDir: path.join(tmpRoot, 'out'),
      fetchImpl: mockFetch,
    });
    assert.equal(fs.existsSync(out2.outputPath), true);
    assert.equal(calledUrls[1], 'https://img.example.test/v1/images/edits');
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('phase-2 agy-daily-schedule: 动态人设日程生成、工作室穿搭场景联动、/life 开关、临时改计划与前后端接口', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sch-p2-'));
  const makePng = (tagByte = 1) => Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    tagByte, 0x00, 0x00, 0x01,
  ]);
  try {
    const studio = createRefImageStore({ rootDir: tmpRoot });
    studio.add({ name: '藏青毛衣', category: 'outfit', tags: '藏青毛衣, 私服', dataBase64: makePng(1).toString('base64') });
    studio.add({ name: '窗边猫窝', category: 'scene', tags: '窗边猫窝, 房间', dataBase64: makePng(2).toString('base64') });

    const sch = createAgyDailySchedule({
      rootDir: tmpRoot,
      getRoleName: () => '小橘猫',
      getRoleText: () => '一只爱喝冰美式的技术宅小橘猫',
      getStudioItems: () => studio.list(),
    });

    // 1. 离线平滑生成全天日程并对齐 AGY 生图工作室素材
    const fixedNow = Date.parse('2026-12-09T15:30:00+08:00');
    const todayStr = getBeijingParts(fixedNow, 0).dateStr;
    const genDay = await sch.generateDay({ dateStr: todayStr, specialRequest: '下午晒太阳写代码', force: true });
    assert.equal(genDay.date, todayStr);
    assert.ok(genDay.slots.length >= 6);

    const cur = sch.getCurrentSlot(fixedNow);
    assert.ok(cur.current);
    assert.equal(cur.current.start, '14:30');
    assert.match(cur.current.activity, /晒太阳写代码/);

    // 2. 注入文本含自然引导，/life off 后返回空串
    const promptOn = sch.buildPromptInjection('qq:group:888', fixedNow);
    assert.match(promptOn, /【此刻生活（AGY 每日日程）】/);
    assert.match(promptOn, /说话方式/);
    sch.setSessionEnabled('qq:group:888', false);
    assert.equal(sch.buildPromptInjection('qq:group:888', fixedNow), '');
    assert.ok(sch.buildPromptInjection('qq:private:999', fixedNow).length > 0);

    // 3. AI 临时调整计划（对齐工作室衣柜/场景），并发自拍生图能取出联动文本
    const adj = sch.adjustCurrentOrUpcoming({
      dateStr: todayStr,
      activity: '临时出门买草莓蛋糕',
      outfit: '藏青毛衣',
      scene: '窗边猫窝',
      reason: '群友馋甜品',
      nowMs: fixedNow,
    });
    assert.equal(adj.ok, true);
    assert.equal(adj.slot.adjusted, true);
    assert.equal(adj.slot.outfit, '藏青毛衣');
    assert.match(sch.getActiveStudioLinkText(fixedNow), /藏青毛衣/);
    assert.match(sch.getActiveStudioLinkText(fixedNow), /窗边猫窝/);
    assert.ok(studio.matchByText(sch.getActiveStudioLinkText(fixedNow), { maxCount: 3 }).length >= 2);

    // 4. 路由测试：管理员 /api/agy-schedule/* 与 MCP /api/socialV2/schedule-*
    const adminHandle = createConsoleAdminRoutes({
      cfg: {},
      ROOT: tmpRoot,
      STATE_DIR: path.join(tmpRoot, 'state'),
      agyDailySchedule: sch,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      log: () => {},
    });
    let stOut = null;
    let stCode = 200;
    await adminHandle(
      { method: 'GET', headers: { 'x-agent-token': 't' } },
      {},
      new URL('http://127.0.0.1:3120/api/agy-schedule/status'),
      { readBody: async () => ({}), sendJson: (o, code = 200) => { stOut = o; stCode = code; } },
    );
    assert.equal(stCode, 403);
    await adminHandle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/agy-schedule/status'),
      { readBody: async () => ({}), sendJson: (o, code = 200) => { stOut = o; stCode = code; } },
    );
    assert.equal(stOut?.ok, true);
    assert.equal(stOut?.today?.date, getBeijingParts(Date.now(), 0).dateStr);

    const { createSocialV2MediaRoutes } = await import('../src/routes/social-v2-media.js');
    const mediaHandle = createSocialV2MediaRoutes({
      cfg: {},
      ROOT: tmpRoot,
      agyDailySchedule: sch,
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      log: () => {},
    });
    let v2View = null;
    await mediaHandle(
      { method: 'GET', headers: { 'x-agent-token': 'ok' } },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/schedule-view?key=qq%3Agroup%3A888&day=today'),
      { readBody: async () => ({}), sendJson: (o) => { v2View = o; } },
    );
    assert.equal(v2View?.ok, true);
    assert.equal(v2View?.day?.date, getBeijingParts(Date.now(), 0).dateStr);
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('per-group sessionWakeOverrides: 分群仅@唤醒持久化、全局配置不覆盖、防模型篡改与UI接线', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-session-wake-'));
  try {
    const cfgObj = {
      allow: {
        groups: ['qq:group:777', 'qq:group:999'],
      },
      socialV2: {
        wake: {
          activePreset: 'balanced',
          sessionWakeOverrides: {},
        },
      },
    };
    const st = {
      wakeConfig: {
        mode: 'active',
        triggers: {
          atMention: true,
          nameMention: true,
          speakerIds: [],
          keywords: [],
          question: false,
          poke: true,
          anyMessage: true,
          probability: 0.25,
        },
      },
    };
    const appliedKeys = [];
    const overridesLookup = (key) => {
      const ov = cfgObj.socialV2.wake.sessionWakeOverrides[key];
      if (!ov || !ov.preset) return null;
      return { preset: ov.preset, proactiveDisabled: ov.preset === 'at_only' || ov.preset === 'eco' };
    };
    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention', 'nameMention', 'speakerIds', 'keywords', 'question', 'poke', 'anyMessage', 'probability'],
      readConfigObject: () => ({ socialV2: JSON.parse(JSON.stringify(cfgObj.socialV2)) }),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      canonicalV2Key: (k) => String(k || '').trim(),
      defaultWakeConfigV2: (k) => (cfgObj.socialV2.wake.sessionWakeOverrides[k]?.preset === 'at_only'
        ? { mode: 'sleep', triggers: { atMention: true, nameMention: false, probability: 0 } }
        : { mode: 'diving', triggers: { atMention: true, nameMention: true, probability: 0.05 } }),
      resolveSessionWakeOverrideV2: overridesLookup,
      applySessionWakeOverrideNowV2: (k) => {
        appliedKeys.push(k);
        const ov = overridesLookup(k);
        if (ov?.preset === 'at_only') {
          st.wakeConfig = {
            mode: 'sleep',
            triggers: {
              atMention: true,
              nameMention: false,
              speakerIds: [],
              keywords: [],
              question: false,
              poke: false,
              anyMessage: false,
              probability: 0,
            },
          };
        }
        return st.wakeConfig;
      },
      agentTokenOk: (_key, token) => token === 'tok',
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      getSocialV2State: () => st,
      pickWakeTriggersV2: (obj) => obj,
      normalizeSpeakerIdsV2: (arr) => (Array.isArray(arr) ? arr : []),
      isSleepingConfigV2: () => true,
      preSleepWaitBlockedV2: () => false,
      requestedReadThroughSeqV2: (_st, body) => body?.throughSeq ?? null,
      acknowledgeMessagesV2: (_st, seq) => (seq ? 1 : 0),
      saveSocialV2State: () => {},
      wakeConfigUpdatedKeys: new Set(),
      wakeConfigMissCount: new Set(),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: {
        conversations: new Map([
          ['qq:group:777', { wakeConfig: st.wakeConfig, unread: [], recentMessages: [], wakeTimes: [] }],
        ]),
      },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      refreshAllDefaultWakeConfigsV2: () => {},
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      log: () => {},
    });

    const invoke = async (urlPath, method, body, headers = {}) => {
      let status = 200;
      let resp = null;
      const handled = await handle(
        { method, headers },
        {},
        new URL(`http://127.0.0.1:3120${urlPath}`),
        {
          readBody: async () => body,
          sendJson: (o, code = 200) => {
            status = code;
            resp = o;
          },
        },
      );
      assert.equal(handled, true);
      return { status, resp };
    };

    // 1. 分群设为「仅 @ 唤醒」，持久化落盘并立即生效
    const setRes = await invoke('/api/socialV2/session-wake', 'POST', {
      key: 'qq:group:777',
      preset: 'at_only',
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.resp?.ok, true);
    assert.equal(setRes.resp?.preset, 'at_only');
    assert.deepEqual(appliedKeys, ['qq:group:777']);
    const persisted = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'config.json'), 'utf8'));
    assert.equal(persisted.socialV2?.wake?.sessionWakeOverrides?.['qq:group:777']?.preset, 'at_only');

    // 1.5 GET /api/socialV2/states 应返回 sessionWakePreset 与全量 sessionWakeOverrides，同时包含尚未收到消息的待机白名单群
    const statesRes = await invoke('/api/socialV2/states', 'GET', {});
    assert.equal(statesRes.status, 200);
    assert.equal(statesRes.resp?.ok, true);
    assert.equal(statesRes.resp?.sessionWakeOverrides?.['qq:group:777']?.preset, 'at_only');
    assert.equal(statesRes.resp?.conversations?.[0]?.sessionWakePreset, 'at_only');
    const idleGroup = (statesRes.resp?.conversations || []).find((c) => c.key === 'qq:group:999');
    assert.ok(idleGroup, '待机白名单群 qq:group:999 也应在各群唤醒状态列表中可见');
    assert.equal(idleGroup.idle, true);
    assert.equal(idleGroup.wakeConfig?.triggers?.atMention, true);
    const idleQuotaRes = await invoke('/api/socialV2/wake-quota-reset', 'POST', { key: 'qq:group:999' });
    assert.equal(idleQuotaRes.status, 200);
    assert.equal(idleQuotaRes.resp?.ok, true);
    assert.equal(idleQuotaRes.resp?.alreadyZero, true);

    // 2. 全局切换发言档位时，不得冲掉分群覆盖配置
    const cfgRes = await invoke('/api/socialV2/config', 'POST', {
      wake: { activePreset: 'lively' },
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.resp?.ok, true);
    assert.equal(cfgObj.socialV2.wake.sessionWakeOverrides['qq:group:777']?.preset, 'at_only');

    // 3. 模型通过 x-agent-token 调用 wake-config 试图改写已被分群锁定的群时必须被锁定拒绝篡改，同时仍允许已读回执
    const agentRes = await invoke(
      '/api/socialV2/wake-config',
      'POST',
      {
        key: 'qq:group:777',
        mode: 'active',
        triggers: { anyMessage: true, probability: 0.8 },
        throughSeq: 5,
      },
      { 'x-agent-token': 'tok' },
    );
    assert.equal(agentRes.status, 200);
    assert.equal(agentRes.resp?.ok, true);
    assert.equal(agentRes.resp?.lockedBySessionPreset, 'at_only');
    assert.equal(agentRes.resp?.markedRead, 1);
    assert.equal(st.wakeConfig.triggers.atMention, true);
    assert.equal(st.wakeConfig.triggers.anyMessage, false);
    assert.equal(st.wakeConfig.triggers.probability, 0);

    // 4. 切回 inherit 后直接清理该群覆盖项并落盘
    const clearRes = await invoke('/api/socialV2/session-wake', 'POST', {
      key: 'qq:group:777',
      preset: 'inherit',
    });
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.resp?.ok, true);
    assert.equal(clearRes.resp?.preset, '');
    assert.equal('qq:group:777' in (clearRes.resp?.overrides || {}), false);
    const persistedAfter = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'config.json'), 'utf8'));
    assert.equal('qq:group:777' in (persistedAfter.socialV2?.wake?.sessionWakeOverrides || {}), false);

    // 5. 静态源码接线断言：bridge 拦截主动冒泡 + 前端存在选择器与状态同步
    const bridgeSrc = readBridgeSourceTree(process.cwd());
    const consoleHtml = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
    const sessionsJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'sessions.js'), 'utf8');
    assert.match(bridgeSrc, /resolveSessionWakeOverrideV2\(key\)\?\.proactiveDisabled/);
    assert.match(consoleHtml, /id="sdWakePresetSelect"/);
    assert.match(sessionsJs, /sdWakePresetSelect/);
    assert.match(sessionsJs, /\/api\/socialV2\/session-wake/);

    // 6. 各群唤醒状态卡片：支持 qq:/wechat: 命名空间判群、原地预设切换及跳转群详情
    const onboardingJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'onboarding.js'), 'utf8');
    assert.ok(onboardingJs.includes('/^(?:(?:qq|wechat):)?group:/.test'), 'onboarding.js 应兼容 qq:/wechat: 群命名空间');
    assert.match(onboardingJs, /data-group-wake-preset/);
    assert.match(onboardingJs, /\/api\/socialV2\/session-wake/);
    assert.match(onboardingJs, /data-wake-open-detail/);
    assert.match(onboardingJs, /openSessionDetailDrawer/);

    // 7. 「仅 @ 唤醒 (at_only)」保持纯粹，基米求真统一由全局基米求真开关控制，不再在群聊卡片重复放置单群求真开关
    const atOnlyBlockMatch = /at_only:\s*Object\.freeze\(\{[\s\S]*?\}\)/.exec(bridgeSrc);
    assert.ok(atOnlyBlockMatch, '应存在 at_only 预设定义');
    assert.equal(atOnlyBlockMatch[0].includes('factCheckEnabled'), false, 'at_only 不应捆绑 factCheckEnabled');
    assert.equal(bridgeSrc.includes('resolveSessionFcOverrideV2'), false);
    assert.match(bridgeSrc, /const fcCfg = cfg\.socialV2\?\.factCheck \?\? \{\};/);
    assert.equal(consoleHtml.includes('id="sdFactCheckToggle"'), false);
    assert.equal(sessionsJs.includes('sdFactCheckToggle'), false);
    assert.equal(onboardingJs.includes('data-group-fact-check'), false);
    const { detectFactCheckTrigger } = await import('../src/fact-check.js');
    const fcHitGlobalOn = detectFactCheckTrigger({
      plainContent: '基米求真 明天微信开始收费了吗',
      textContent: '基米求真 明天微信开始收费了吗',
      hasForward: false,
      hasMedia: false,
      sessionKey: 'qq:group:777',
      config: { enabled: true, allowGroups: [] },
      now: Date.now(),
      lastAutoAt: 0,
    });
    assert.equal(fcHitGlobalOn.triggered, true);
    assert.equal(fcHitGlobalOn.mode, 'manual');
    const fcMissGlobalOff = detectFactCheckTrigger({
      plainContent: '基米求真 明天微信开始收费了吗',
      textContent: '基米求真 明天微信开始收费了吗',
      hasForward: false,
      hasMedia: false,
      sessionKey: 'qq:group:777',
      config: { enabled: false, allowGroups: ['777'] },
      now: Date.now(),
      lastAutoAt: 0,
    });
    assert.equal(fcMissGlobalOff.triggered, false);

    // 8. 仅 @ 唤醒硬护栏：拦截首次 bootstrap、跟风复读、拍一拍、入群欢迎并清理残留定时器
    assert.match(bridgeSrc, /evaluateWakeTriggerV2[\s\S]*?sessionOv\?\.preset === 'at_only'[\s\S]*?\(explicitAtSelf \|\| quoteTargetIsSelf\) \? 'atMention' : null/);
    assert.match(bridgeSrc, /isAtOnlyGroup = kind === 'group' && resolveSessionWakeOverrideV2\(key\)\?\.preset === 'at_only'/);
    assert.match(bridgeSrc, /if \(!st\.bootstrapSent && !isAtOnlyGroup\)/);
    assert.match(bridgeSrc, /ensureWakeableV2[\s\S]*?defaultWakeConfigV2\(key\)/);
    assert.match(bridgeSrc, /refreshDefaultWakeConfigV2\(st, key\)/);
    assert.match(bridgeSrc, /if \(!welcomeCfg\?\.enabled\) return;\s*if \(resolveSessionWakeOverrideV2\(key\)\?\.preset === 'at_only'\) return;/);
    assert.match(bridgeSrc, /if \(kind === 'group' && resolveSessionWakeOverrideV2\(key\)\?\.preset === 'at_only'\) return;/);
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('studio default provider agy-native & live-watch decision box UI wiring', async () => {
  const { DEFAULT_STUDIO_CONFIG, normalizeStudioConfig } = await import('../src/ref-image-lib.js');
  assert.equal(DEFAULT_STUDIO_CONFIG.provider, 'agy-native');
  assert.equal(normalizeStudioConfig({}).provider, 'agy-native');
  assert.equal(normalizeStudioConfig({ provider: 'unknown-x' }).provider, 'agy-native');

  const updaterSharedJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'updater-shared.js'), 'utf8');
  assert.equal(/studioProvider['"`]\)\?\.value\s*\|\|\s*'codex'/.test(updaterSharedJs), false);
  assert.ok(updaterSharedJs.includes("|| 'agy-native'"));

  const liveJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'live.js'), 'utf8');
  const consoleHtml = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
  const componentsCss = fs.readFileSync(path.join(process.cwd(), 'public', 'styles', 'components.css'), 'utf8');
  assert.match(liveJs, /function extractLiveSpokenEntry\(/);
  assert.match(liveJs, /function renderLiveDecisionBox\(/);
  assert.match(liveJs, /function translateLiveToolName\(/);
  assert.match(liveJs, /function formatLivePromptPreview\(/);
  assert.match(liveJs, /function updateLiveToolsSummary\(/);
  assert.match(liveJs, /function updateLiveOutcomeCounts\(/);
  assert.ok(liveJs.includes('决定说话'));
  assert.ok(liveJs.includes('决定不说话'));
  assert.ok(liveJs.includes('正在决定是否说话'));
  assert.ok(liveJs.includes('live-decision-box'));
  assert.match(liveJs, /\(\?:qq\|bili\|douyin\|web\|desktop\)_\[a-z0-9_\]\+/);
  assert.match(liveJs, /renderLiveDecisionBox\(view,\s*\{\s*final:\s*true\s*\}\)/);
  assert.ok(consoleHtml.includes('id="liveViewModeGroup"'));
  assert.ok(consoleHtml.includes('id="liveOutcomeBar"'));
  assert.ok(consoleHtml.includes('data-view-mode="simple"'));
  assert.ok(componentsCss.includes('.live-decision-box.is-spoke'));
  assert.ok(componentsCss.includes('.live-decision-box.is-silent'));
  assert.ok(componentsCss.includes('.live-decision-box.is-pending'));
  assert.ok(componentsCss.includes('#liveTimeline[data-view-mode="simple"]'));
  assert.ok(componentsCss.includes('.live-tools-summary'));
});

test('hot-update MCP race fix, live watch liquid slider & overflow polish, private long-session contextGuard', async () => {
  const { normalizeContextGuardConfig, resolveEffectiveContextGuard } = await import('../src/agy-client.js');
  const norm = normalizeContextGuardConfig({
    enabled: true,
    maxContextTokens: 80000,
    maxTurnsPerConv: 25,
    privateOverride: { enabled: true, maxContextTokens: 130000, maxTurnsPerConv: 40, carryoverMessages: 20, compressMode: 'auto' },
  });
  assert.equal(norm.privateOverride.enabled, true);
  assert.equal(norm.privateOverride.maxContextTokens, 130000);
  assert.equal(norm.privateOverride.maxTurnsPerConv, 40);
  assert.equal(norm.privateOverride.carryoverMessages, 20);
  assert.equal(norm.privateOverride.compressMode, 'auto');

  const groupEff = resolveEffectiveContextGuard(norm, 'qq:group:888');
  assert.equal(groupEff.isPrivateOverride, false);
  assert.equal(groupEff.maxContextTokens, 80000);

  const privEff = resolveEffectiveContextGuard(norm, 'qq:private:10001');
  assert.equal(privEff.isPrivateOverride, true);
  assert.equal(privEff.maxContextTokens, 130000);
  assert.equal(privEff.carryoverMessages, 20);

  // 用真实 AgyApiClient 验证私聊与群聊独立阈值轮换触发
  const cgApi = new AgyApiClient({ contextGuard: norm });
  const now = Date.now();
  cgApi._sessions.set('qq:group:888', {
    conversationId: 'c-grp', lastPromptTokens: 90000, convTurns: 10, updatedAt: now, lastTurnEndedAt: now, queue: [],
  });
  cgApi._sessions.set('qq:private:10001', {
    conversationId: 'c-prv', lastPromptTokens: 90000, convTurns: 10, updatedAt: now, lastTurnEndedAt: now, queue: [],
  });
  assert.equal(cgApi.checkAndRotateIfNeeded('qq:group:888', now).rotated, true);
  assert.equal(cgApi.checkAndRotateIfNeeded('qq:private:10001', now).rotated, false);
  cgApi._sessions.get('qq:private:10001').lastPromptTokens = 135000;
  const privRot = cgApi.checkAndRotateIfNeeded('qq:private:10001', now);
  assert.equal(privRot.rotated, true);
  assert.match(privRot.reason, /私聊长会话/);

  // 静态接线断言：热更新先 sendJson 后刷新且不刷新 console MCP；实时围观去横滚与液态滑块；私聊长会话前后端接线
  const usageSysSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'usage-and-system.js'), 'utf8');
  assert.equal(usageSysSrc.includes("'agy-hakimipara_console'"), false, '热更新不得强杀控制台自身 MCP');
  assert.ok(usageSysSrc.indexOf('sendJson({') < usageSysSrc.indexOf('RefreshMcpServers'), '必须先 sendJson 再异步刷新后台 MCP');

  const lgJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'liquid-glass.js'), 'utf8');
  const css = fs.readFileSync(path.join(process.cwd(), 'public', 'styles', 'components.css'), 'utf8');
  const html = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
  const liveJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'live.js'), 'utf8');
  const sessionsJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'sessions.js'), 'utf8');
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  assert.ok(lgJs.includes(':not(.live-tools-summary)'));
  assert.match(css, /\.live-timeline\s*\{[\s\S]*?overflow-x:\s*hidden/);
  assert.match(css, /\.live-turn\s*\{[\s\S]*?flex:\s*0\s+0\s+auto/);
  assert.ok(css.includes('.v2-main-tabs.live-mode-switch'));
  assert.ok(html.includes('id="liveViewModeGroup" class="v2-main-tabs live-mode-switch"'));
  assert.ok(liveJs.includes('mountLiquidSegmented(modeGroup'));
  assert.ok(html.includes('id="cgPrivateEnabled"') && html.includes('id="cgPrivCompressMode"'));
  assert.ok(sessionsJs.includes('cgPrivMaxTokens'));
  assert.ok(bridgeSrc.includes('compressPrivateSessionSummaryV2'));
});

test('sessions list deduplicates qq:group & group and group-style accepts qq:/wechat: scopes', async () => {
  const { normalizeGroupStyleScope } = await import('../src/group-style.js');
  assert.equal(normalizeGroupStyleScope('1311277'), 'group:1311277');
  assert.equal(normalizeGroupStyleScope('group:1311277'), 'group:1311277');
  assert.equal(normalizeGroupStyleScope('qq:group:1311277'), 'group:1311277');
  assert.equal(normalizeGroupStyleScope('wechat:group:1311277'), 'wechat:group:1311277');
  assert.equal(normalizeGroupStyleScope('private:10001'), '');

  const sessionsJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'sessions.js'), 'utf8');
  assert.match(sessionsJs, /function parseUnifiedSessionKey\(rawKey\)/);
  assert.equal(sessionsJs.includes("key.startsWith('group:')"), false, 'sessions.js 不应再硬写裸 group: 前缀判重');
  assert.equal(sessionsJs.includes("key.startsWith('private:')"), false, 'sessions.js 不应再硬写裸 private: 前缀判重');
  assert.ok(sessionsJs.includes('ensureRow(`${plat}:group:${cleanId}`)'));
});

test('updater preserves existing user roles/custom role cards and runs pre-update snapshot backup', async () => {
  const { performOnlineUpdate } = await import('../src/self-updater.js');
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-roles-preserve-'));
  try {
    const prodDir = path.join(tmpBase, 'prod');
    const upstreamDir = path.join(tmpBase, 'upstream');
    const makeTree = (dir, ver, bridgeMarker) => {
      for (const sub of ['src', 'public/views', 'sidecars/cat_studio', 'hooks', 'roles', 'node_modules/@modelcontextprotocol/sdk']) {
        fs.mkdirSync(path.join(dir, sub), { recursive: true });
      }
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'agy-hakimipara', version: ver, dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' } }));
      fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ name: 'agy-hakimipara', version: ver }));
      for (const fn of ['bridge.js', 'self-updater.js', 'bili-client.js', 'bili-qr.js', 'shared-memory.js', 'bm25-search.js', 'qq-card-parser.js', 'generic-adapter.js', 'group-enhancements.js', 'bot-permissions.js', 'silence-judge.js', 'memory-sqlite.js', 'codex-imagegen.js', 'mcp-onebot-safe.js', 'mcp-console-app.js']) {
        fs.writeFileSync(path.join(dir, 'src', fn), `// ${fn === 'bridge.js' ? bridgeMarker : ver}\n`);
      }
      fs.writeFileSync(path.join(dir, 'sidecars', 'cat_studio', 'main.mjs'), '// ok\n');
      fs.writeFileSync(path.join(dir, 'public', 'console.html'), '<html></html>');
      for (const fn of ['core.js', 'router.js', 'memory.js', 'liquid-glass.js']) {
        fs.writeFileSync(path.join(dir, 'public', 'views', fn), '// ok\n');
      }
      fs.writeFileSync(path.join(dir, 'hooks', 'hooks.json'), '{}');
    };
    makeTree(prodDir, '3.0.4', 'OLD_BRIDGE');
    makeTree(upstreamDir, '3.0.5', 'NEW_BRIDGE');

    fs.writeFileSync(path.join(prodDir, 'roles', '星空猫娘.md'), 'USER_EDITED_NEKO_CARD');
    fs.writeFileSync(path.join(prodDir, 'roles', '我的自建角色.md'), 'MY_CUSTOM_ROLE_CARD');
    fs.writeFileSync(path.join(prodDir, 'roles', '小鲸鱼.md'), 'USER_KEPT_WHALE_CARD');

    fs.writeFileSync(path.join(upstreamDir, 'roles', '星空猫娘.md'), 'UPSTREAM_TEMPLATE_SHOULD_NOT_OVERWRITE');
    fs.writeFileSync(path.join(upstreamDir, 'roles', '新增官方角色.md'), 'NEW_UPSTREAM_ROLE');

    const upd = await performOnlineUpdate({
      codeRoot: prodDir,
      targetPluginDir: prodDir,
      sourceTarballDir: upstreamDir,
    });
    assert.equal(upd.ok, true);
    const tmpBridgeEntry = path.join(prodDir, ...['src', 'bridge.js']);
    assert.match(fs.readFileSync(tmpBridgeEntry, 'utf8'), /NEW_BRIDGE/);
    assert.equal(fs.readFileSync(path.join(prodDir, 'roles', '星空猫娘.md'), 'utf8'), 'USER_EDITED_NEKO_CARD');
    assert.equal(fs.readFileSync(path.join(prodDir, 'roles', '我的自建角色.md'), 'utf8'), 'MY_CUSTOM_ROLE_CARD');
    assert.equal(fs.readFileSync(path.join(prodDir, 'roles', '小鲸鱼.md'), 'utf8'), 'USER_KEPT_WHALE_CARD');
    assert.equal(fs.readFileSync(path.join(prodDir, 'roles', '新增官方角色.md'), 'utf8'), 'NEW_UPSTREAM_ROLE');

    const usageSysSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'usage-and-system.js'), 'utf8');
    assert.match(usageSysSrc, /function backupUserDataBeforeUpdate\(/);
    assert.ok(usageSysSrc.includes('update-backups'));
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('sticker-lib & slang-learner: 兼容 qq:/wechat: 前缀并自动迁移误隔离 invalid:qq: 条目', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-scope-fix-'));
  try {
    // 1. normalizeNoteScope / noteScopeVisible 兼容性与跨平台隔离
    assert.equal(normalizeNoteScope('qq:group:12345'), 'group:12345');
    assert.equal(normalizeNoteScope('group:12345'), 'group:12345');
    assert.equal(normalizeNoteScope('qq:private:10001'), 'private:10001');
    assert.equal(normalizeNoteScope('wechat:group:12345'), 'wechat:group:12345');
    assert.equal(normalizeNoteScope('wechat:private:10001'), 'wechat:private:10001');

    assert.equal(noteScopeVisible('qq:group:12345', 'group:12345'), true);
    assert.equal(noteScopeVisible('group:12345', 'qq:group:12345'), true);
    assert.equal(noteScopeVisible('qq:group:12345', 'qq:group:12345'), true);
    assert.equal(noteScopeVisible('qq:group:12345', 'wechat:group:12345'), false);
    assert.equal(noteScopeVisible('wechat:group:12345', 'qq:group:12345'), false);
    assert.equal(noteScopeVisible('qq:group:12345', 'qq:group:99999'), false);
    assert.equal(noteScopeVisible('invalid:pending-sync-unverified', 'qq:group:12345'), false);
    assert.equal(noteScopeVisible('invalid:bad-scope', 'qq:group:12345'), false);
    assert.equal(normalizeNoteScope('invalid:qq:group:0'), 'invalid:qq:group:0');

    // 2. filterStickerEntries & stickerForScope 在 qq:group:<群号> 下正常命中 QQ 收藏表情
    const entries = [
      { id: 'st_qq_scope', source: 'qq', pack: 'collected', noteScope: 'qq:group:12345', collectedScope: 'qq:group:12345', localNote: 'QQ群收集' },
      { id: 'st_quarantined', source: 'qq', pack: 'collected', noteScope: 'invalid:qq:group:12345', collectedScope: 'invalid:qq:group:12345', localNote: '历史误隔离' },
      { id: 'st_wechat', source: 'qq', pack: 'collected', noteScope: 'wechat:group:12345', collectedScope: 'wechat:group:12345', localNote: '微信群收集' },
      { id: 'st_unverified', source: 'qq', pack: 'collected', noteScope: 'invalid:pending-sync-unverified', collectedScope: 'invalid:pending-sync-unverified' },
    ];
    const visibleIds = filterStickerEntries(entries, { currentKey: 'qq:group:12345' }).map((e) => e.id);
    assert.deepEqual(visibleIds, ['st_qq_scope', 'st_quarantined']);
    assert.ok(stickerForScope(entries[0], 'qq:group:12345'));
    assert.ok(stickerForScope(entries[1], 'qq:group:12345'));
    assert.equal(stickerForScope(entries[2], 'qq:group:12345'), null);
    assert.equal(stickerForScope(entries[3], 'qq:group:12345'), null);

    // 3. loadStickerStore 落盘自动迁移恢复 invalid:qq:* 与 invalid:wechat:*，同时保住真实隔离条目
    const stickerFile = path.join(tmpDir, 'stickers.json');
    fs.writeFileSync(stickerFile, JSON.stringify([
      { id: 's1', source: 'qq', pack: 'collected', noteScope: 'invalid:qq:group:12345', collectedScope: 'invalid:qq:group:12345' },
      { id: 's2', source: 'qq', pack: 'collected', noteScope: 'invalid:qq:private:10001', collectedScope: 'invalid:qq:private:10001' },
      { id: 's3', source: 'qq', pack: 'collected', noteScope: 'invalid:wechat:group:700000001', collectedScope: 'invalid:wechat:group:700000001' },
      { id: 's4', source: 'qq', pack: 'collected', noteScope: 'invalid:pending-sync-unverified', collectedScope: 'invalid:pending-sync-unverified' },
      { id: 's5', source: 'qq', pack: 'collected', noteScope: 'invalid:bad-scope', collectedScope: 'invalid:bad-scope' },
    ], null, 2), 'utf8');

    const loadedStickers = loadStickerStore(stickerFile);
    const byId = new Map(loadedStickers.map((x) => [x.id, x]));
    assert.equal(byId.get('s1').noteScope, 'group:12345');
    assert.equal(byId.get('s1').collectedScope, 'group:12345');
    assert.equal(byId.get('s2').noteScope, 'private:10001');
    assert.equal(byId.get('s2').collectedScope, 'private:10001');
    assert.equal(byId.get('s3').noteScope, 'wechat:group:700000001');
    assert.equal(byId.get('s3').collectedScope, 'wechat:group:700000001');
    assert.equal(byId.get('s4').noteScope, 'invalid:pending-sync-unverified');
    assert.equal(byId.get('s5').noteScope, 'invalid:bad-scope');

    const persistedStickers = JSON.parse(fs.readFileSync(stickerFile, 'utf8'));
    assert.equal(persistedStickers.find((x) => x.id === 's1').noteScope, 'group:12345');
    assert.equal(persistedStickers.find((x) => x.id === 's3').collectedScope, 'wechat:group:700000001');
    assert.equal(persistedStickers.find((x) => x.id === 's4').noteScope, 'invalid:pending-sync-unverified');

    // 4. normalizeSlangScope / slangScopeVisible / loadSlang 同步修复与落盘迁移
    assert.equal(normalizeSlangScope('qq:group:12345'), 'group:12345');
    assert.equal(normalizeSlangScope('wechat:group:12345'), 'wechat:group:12345');
    assert.equal(slangScopeVisible('qq:group:12345', 'group:12345'), true);
    assert.equal(slangScopeVisible('qq:group:12345', 'wechat:group:12345'), false);

    const slangFile = path.join(tmpDir, 'slang.json');
    fs.writeFileSync(slangFile, JSON.stringify([
      { content: '好梗A', scope: 'invalid:qq:group:12345' },
      { content: '微信梗B', scope: 'invalid:wechat:group:700000001' },
      { content: '隔离梗C', scope: 'invalid:bad-slang' },
    ], null, 2), 'utf8');
    const loadedSlang = loadSlang(slangFile);
    assert.equal(loadedSlang.find((x) => x.content === '好梗A').scope, 'group:12345');
    assert.equal(loadedSlang.find((x) => x.content === '微信梗B').scope, 'wechat:group:700000001');
    assert.equal(loadedSlang.find((x) => x.content === '隔离梗C').scope, 'invalid:bad-slang');

    const persistedSlang = JSON.parse(fs.readFileSync(slangFile, 'utf8'));
    assert.equal(persistedSlang.find((x) => x.content === '好梗A').scope, 'group:12345');
    assert.equal(persistedSlang.find((x) => x.content === '隔离梗C').scope, 'invalid:bad-slang');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});
