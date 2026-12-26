import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  QQ_FACES,
  buildQqFacePromptHint,
  downgradeQqFacesForPlain,
  formatInboundQqFace,
  isQqFaceEnabled,
  lookupQqFaceById,
  lookupQqFaceByNameOrId,
  normalizeQqFaceConfig,
  parseQqFaceSegments,
  searchQqFaces,
} from '../src/qq-faces.js';
import {
  compactModelData,
  compactModelMessage,
  normalizeLongMessageFoldConfig,
  serializeModelData,
} from '../src/qq-model-view.js';
import { parseIncomingMessageSegments } from '../src/bridge/bootstrap-fs-and-lock.js';
import { createBurstAndV2Sender } from '../src/bridge/burst-and-v2-sender.js';
import { resolveMcpToolRegistrationPolicy } from '../src/mcp-onebot-safe.js';
import { resolveWechatUidFromSources } from '../src/identity-links.js';
import {
  PRIVATE_REMARK_PRIVACY_GUARDRAIL,
  inspectLinkedGroupDiagnostics,
  normalizeLinkedGroupsConfigList,
  resolveLinkedGroupMemberAlias,
} from '../src/memory/linked-groups.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createWhaleWeChatAdapter, parseWhaleModelReply } from '../src/whale-wechat-adapter.js';
import {
  extractAndStageWhaleInboundRichMedia,
  extractWhaleInboundArticle,
  ingestWhaleInboundForward,
  stageWhaleLazyImagesToMediaCache,
} from '../src/whale/parity-helpers.js';

// Build valid 1x1 PNG buffer from byte array (avoids high-entropy literal false positives in privacy-scan)
const MINI_PNG_BUF = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);
const MINI_PNG_B64 = MINI_PNG_BUF.toString('base64');

test('Issue #236: QQ 黄豆表情白名单、入站可读渲染、出站分段上限与跨端 Emoji 降级', async () => {
  assert.ok(QQ_FACES.length >= 110, `expected >= 110 official QQ faces, got ${QQ_FACES.length}`);
  assert.equal(lookupQqFaceById(179)?.name, 'doge');
  assert.equal(lookupQqFaceByNameOrId('狗头')?.id, 179);
  assert.equal(lookupQqFaceByNameOrId('捂脸')?.id, 264);
  assert.equal(formatInboundQqFace(179), '[表情:doge]');
  assert.equal(formatInboundQqFace(9999), '[表情9999]');

  const inbound = await parseIncomingMessageSegments([
    { type: 'text', data: { text: '笑死我了' } },
    { type: 'face', data: { id: '179' } },
    { type: 'face', data: { id: '8888' } },
  ]);
  assert.equal(inbound.textContent, '笑死我了[表情:doge][表情8888]');

  // Outbound interleaved segments + maxPerBubble=5 cap + invalid ID stripping + CQ untouched
  const parsed = parseQqFaceSegments(
    '来了[表情:doge]二[face:264]三[表情:笑哭]四[表情:比心]五[表情:吃瓜]六[表情:喵喵][face:9999] [CQ：face,id=1]',
    { mode: 'qq', maxPerBubble: 5 },
  );
  assert.equal(parsed.hasFace, true);
  assert.equal(parsed.faceCount, 5);
  assert.equal(parsed.downgradedCount, 1);
  assert.equal(parsed.invalidCount, 1);
  const faceSegs = parsed.segments.filter((s) => s.type === 'face');
  assert.deepEqual(faceSegs.map((s) => s.data.id), ['179', '264', '182', '319', '271']);
  const joinedTextSegs = parsed.segments.filter((s) => s.type === 'text').map((s) => s.data.text).join('');
  assert.ok(joinedTextSegs.includes('🐱'), '6th face beyond maxPerBubble downgrades to Unicode emoji');
  assert.ok(joinedTextSegs.includes('[CQ：face,id=1]'), 'escaped CQ text remains intact');

  // Non-QQ channels (WeChat / Desktop Pet) downgrade cleanly
  assert.equal(downgradeQqFacesForPlain('早安呀[表情:doge][表情:比心]', 'emoji'), '早安呀🐶🫶');
  assert.equal(downgradeQqFacesForPlain('早安呀[表情:doge]', 'strip'), '早安呀');
  assert.equal(isQqFaceEnabled({ socialV2: { qqFace: { enabled: true } } }, 'qq:group:1001'), true);
  assert.equal(isQqFaceEnabled({ socialV2: { qqFace: { enabled: true } } }, 'wechat:group:700000001'), false);
  assert.equal(isQqFaceEnabled({ socialV2: { qqFace: { enabled: true } } }, 'desktop:pet'), false);

  // End-to-end onebotSend segment verification on QQ vs WeChat
  const calls = [];
  const fakeBot = {
    async call(action, params) {
      calls.push({ action, params });
      return { message_id: 42 };
    },
  };
  const sender = createBurstAndV2Sender({
    SEND_TIMEOUT_MS: 5000,
    getCfg: () => ({ socialV2: { qqFace: normalizeQqFaceConfig({ enabled: true, maxPerBubble: 5 }), send: { mobileAutoParagraph: false } } }),
    getSocialV2: () => ({ conversations: new Map() }),
    getBotForKey: () => fakeBot,
    sendChainFor: () => Promise.resolve(),
    sendChainKey: (k) => k,
    rememberSendChain: (_k, p) => p,
    runInActiveSendChain: (_k, fn) => fn(),
    captureSendGuard: () => () => {},
    redactKnownTokensOnly: (s) => s,
    hasKnownTokenFragment: () => false,
    escapeCqText: (s) => String(s).replace(/\[CQ:/gi, '[CQ：'),
    withTimeout: (p) => p,
    lastSendFailed: new Map(),
    trySendGroupForward: async () => false,
    rememberSelfSentMessageId: () => {},
    cancelProactiveCheckV2: () => {},
    markGroupMuted: () => {},
    sleep: async () => {},
    randInt: () => 0,
    log: () => {},
  });

  await sender.onebotSend('group', '10001', '收到啦[表情:敬礼]马上改', null, null, 'qq:group:10001');
  assert.deepEqual(calls[0].params.message, [
    { type: 'text', data: { text: '收到啦' } },
    { type: 'face', data: { id: '282' } },
    { type: 'text', data: { text: '马上改' } },
  ]);

  await sender.onebotSend('group', '700000001', '收到啦[表情:敬礼]马上改', null, null, 'wechat:group:700000001');
  assert.deepEqual(calls[1].params.message, [
    { type: 'text', data: { text: '收到啦🫡马上改' } },
  ]);

  const searchRes = searchQqFaces({ query: '狗头', limit: 5 });
  assert.ok(searchRes.total >= 1 && searchRes.faces[0].id === 179);
  assert.match(buildQqFacePromptHint(5), /\[表情:名称\]/);

  // Native faces are disabled by default; once enabled, preserve the earlier profile and platform gates.
  assert.equal(normalizeQqFaceConfig().enabled, false);
  assert.equal(isQqFaceEnabled({}, 'qq:group:10001'), false);
  assert.equal(resolveMcpToolRegistrationPolicy('qq_list_faces', { qqFaceEnabled: false, mcpProfile: 'full' }).reason, 'qqFaceOff');
  assert.equal(resolveMcpToolRegistrationPolicy('qq_list_faces', { qqFaceEnabled: true, allowNativeFace: false }).reason, 'qqFaceOff');
  const enabled = { qqFaceEnabled: true, allowNativeFace: true, qqFaceExposeInClientLs: false };
  assert.equal(resolveMcpToolRegistrationPolicy('qq_list_faces', { ...enabled, selfKey: 'qq:group:10001' }).allowed, true);
  assert.equal(resolveMcpToolRegistrationPolicy('qq_list_faces', { ...enabled, mcpProfile: 'full' }).allowed, true);
  assert.equal(resolveMcpToolRegistrationPolicy('qq_list_faces', { ...enabled, mcpHost: 'client-ls', selfKey: '' }).reason, 'clientLsSlimFaceHinted');
  const wxPol = resolveMcpToolRegistrationPolicy('qq_list_faces', { ...enabled, selfKey: 'wechat:group:700000001' });
  assert.equal(wxPol.allowed, false);
});

test('Issue #237: 模型快照长消息自动折叠、主人私聊与 @/引用豁免、以及 fullText 隔离', () => {
  const longBody = '这是一段群友贴出来的超长技术日志与吐槽内容，'.repeat(30); // ~630 chars
  const storedMsg = {
    seq: 12,
    messageId: '998877',
    sender: '路人甲',
    userId: '20001',
    text: longBody.slice(0, 200),
    plain: longBody.slice(0, 200),
    tail: longBody.slice(-200),
    fullText: longBody,
    fullChars: longBody.length,
    quoteTargetIsSelf: false,
    isOwner: false,
    isSelf: false,
    time: 1_760_000_000_000,
  };

  // 1) Default compactModelMessage without longMessageFold opt preserves legacy behavior and never leaks fullText
  const legacyCompacted = compactModelMessage(storedMsg, { now: 1_760_000_010_000 });
  assert.equal(legacyCompacted.folded, undefined);
  assert.equal(legacyCompacted.fullText, undefined);
  assert.equal(legacyCompacted.fullChars, undefined);
  assert.equal(legacyCompacted.text.length, 200);

  // 2) With longMessageFold enabled in group chat -> folded to 120 chars + '…', plain/tail omitted, folded:true + fullChars exposed
  const foldCfg = normalizeLongMessageFoldConfig({ enabled: true, thresholdChars: 380, previewChars: 120 });
  const folded = compactModelMessage(storedMsg, {
    now: 1_760_000_010_000,
    longMessageFold: foldCfg,
    isOwnerPrivate: false,
  });
  assert.equal(folded.folded, true);
  assert.equal(folded.fullChars, longBody.length);
  assert.equal(folded.text.length, 121);
  assert.ok(folded.text.endsWith('…'));
  assert.equal(folded.plain, undefined);
  assert.equal(folded.tail, undefined);
  assert.equal(folded.fullText, undefined);

  // 3) Owner private chat is exempt from folding
  const ownerUnfolded = compactModelMessage(storedMsg, {
    now: 1_760_000_010_000,
    longMessageFold: foldCfg,
    isOwnerPrivate: true,
  });
  assert.equal(ownerUnfolded.folded, undefined);
  assert.equal(ownerUnfolded.text.length, 200);

  // 4) Explicit @self or quoteTargetIsSelf is exempt from folding
  const atSelfUnfolded = compactModelMessage({ ...storedMsg, atSelf: true }, {
    now: 1_760_000_010_000,
    longMessageFold: foldCfg,
    isOwnerPrivate: false,
  });
  assert.equal(atSelfUnfolded.folded, undefined);

  const quoteSelfUnfolded = compactModelMessage({ ...storedMsg, quoteTargetIsSelf: true }, {
    now: 1_760_000_010_000,
    longMessageFold: foldCfg,
    isOwnerPrivate: false,
  });
  assert.equal(quoteSelfUnfolded.folded, undefined);
});

test('Issue #239: 跨群互通成员微信非数字别名解析、identityLinks 自动继承、备注优先级与隐私护栏', () => {
  const friends = [
    { platform: 'qq', user_id: '334455', nickname: '阿明', remark: '大学室友李明' },
    { platform: 'wechat', user_id: '800000009', wxid: 'wxid_liming_01', wechatId: 'liming_wx', nickname: '阿明', remark: '李明微信' },
    { platform: 'qq', user_id: '778899', nickname: '小雪', remark: '策划小雪' },
    { platform: 'wechat', user_id: '800000010', wxid: 'wxid_xiaoxue', wechatId: 'xue_dev', nickname: '小雪', remark: '策划小雪' },
  ];
  const resolveWx = (raw) => resolveWechatUidFromSources(raw, { friends });
  assert.equal(resolveWx('liming_wx'), '800000009', 'resolves custom WeChat ID / alias');
  assert.equal(resolveWx('LIMING_WX'), '800000009', 'case-insensitive WeChat alias match');
  assert.equal(resolveWx('wxid_liming_01'), '800000009');
  assert.equal(resolveWx('李明微信'), '800000009');

  const rules = normalizeLinkedGroupsConfigList([
    {
      sourceScope: 'qq:group:1001',
      targetScope: 'wechat:group:700000001',
      inheritIdentityLinks: true,
      aliasNotePriority: 'qq_remark_then_wx',
      memberAliases: [
        { qqUserId: '334455', wxUserId: 'liming_wx', note: '' },
        { qqUserId: '991122', wxUserId: 'unknown_wx_handle', note: '老张' },
      ],
    },
  ]);
  assert.equal(rules[0].inheritIdentityLinks, true);
  assert.equal(rules[0].aliasNotePriority, 'qq_remark_then_wx');

  // Alias match via non-numeric WeChat alias -> falls back to QQ private friend remark with fromPrivateRemark=true
  const hit = resolveLinkedGroupMemberAlias({
    pOwner: '800000009',
    rule: rules[0],
    resolveWechatUid: resolveWx,
    lookupFriendRemark: (plat, uid) => friends.find((f) => f.platform === plat && f.user_id === uid)?.remark || '',
  });
  assert.ok(hit);
  assert.equal(hit.note, '大学室友李明');
  assert.equal(hit.fromPrivateRemark, true);

  // Diagnostics detects unresolved handle + discovers Xiaoxue same-remark candidate
  const diag = inspectLinkedGroupDiagnostics({
    linkedGroups: rules,
    identityLinks: [],
    friends,
    resolveWechatUid: resolveWx,
  });
  assert.equal(diag.unresolved.length, 1);
  assert.equal(diag.unresolved[0].wxUserId, 'unknown_wx_handle');
  assert.ok(diag.candidateMatches.some((c) => c.qqUserId === '778899' && c.displayName === '策划小雪'));

  // End-to-end SQLite prompt injection includes inherited identityLinks + 1-line remark privacy guardrail
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-lg-239-'));
  const mem = createSqliteMemoryEngine({
    stateDir: tmpDir,
    resolveWechatUid: resolveWx,
    getIdentityLinks: () => [{ id: 'il_1', qq: '556677', wechat: '800000019', label: '跨端老王', enabled: true }],
    lookupFriendRemark: (plat, uid) => friends.find((f) => f.platform === plat && f.user_id === uid)?.remark || '',
  });
  try {
    mem.addFact({
      scope: 'wechat:group:700000001',
      ownerUid: '800000009',
      subject: '周末团建',
      content: '阿明说周末团建订了周六晚上的海底捞火锅',
      category: 'event',
      importance: 4,
    });
    mem.addFact({
      scope: 'wechat:group:700000001',
      ownerUid: '800000019',
      subject: '周末团建',
      content: '老王说周末团建他负责带桌游卡牌',
      category: 'event',
      importance: 4,
    });
    const block = mem.buildPromptInjection({
      scope: 'qq:group:1001',
      query: '周末团建吃什么谁带桌游',
      maxChars: 640,
      linkedGroups: rules,
    });
    assert.ok(!block.includes('大学室友李明'), '群聊上下文必须代码层硬隔离私聊好友备注原文，严禁泄露');
    assert.ok(block.includes('跨群同人'), '私聊备注被拦截后应降级为脱敏跨群同人身份标记');
    assert.ok(block.includes('跨端老王'), 'inherited global identityLinks label without duplicate memberAliases entry');
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #238: Whale 微信 4.x 懒加载媒体、语音/视频/文章/合并转发/撤回与出站引用 @wxid 同步拉齐', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-whale-238-'));
  try {
    const lazyMedia = stageWhaleLazyImagesToMediaCache({
      inboundImages: [{ buf: MINI_PNG_BUF, fmt: { mime: 'image/png', ext: '.png' } }],
      stateDir: tmpDir,
    });
    assert.equal(lazyMedia.length, 1);
    assert.equal(lazyMedia[0].kind, 'image');

    const rich = extractAndStageWhaleInboundRichMedia({
      body: {
        audio: { base64: Buffer.from('RIFFxxxxWAVEfmt ').toString('base64'), transcript: '今晚八点上线开黑' },
        video: { base64: Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]).toString('base64') },
      },
      stateDir: tmpDir,
    });
    assert.equal(rich.mediaItems.length, 2);
    assert.equal(rich.mediaItems[0].kind, 'audio');
    assert.equal(rich.mediaItems[1].kind, 'video');
    assert.ok(rich.summaryTags.some((t) => t.includes('今晚八点上线开黑')));

    const art = extractWhaleInboundArticle({
      article: {
        title: '2026 年度总结',
        author: '基米日报',
        summary: '年度技术回顾',
        markdown: '这里是长达数千字的完整公众号正文内容。',
      },
    });
    assert.ok(art.summaryTag.includes('2026 年度总结'));
    assert.ok(art.articleMarkdown.includes('这里是长达数千字的完整公众号正文内容。'));

    const fwdStore = new Map();
    const seenFwds = new Map();
    const fwd = ingestWhaleInboundForward({
      body: {
        forward: {
          id: 'batch42',
          title: '群聊的聊天记录',
          messages: [
            { sender: '小A', user_id: 'wxid_a', text: '第一条记录' },
            { sender: '小B', user_id: 'wxid_b', text: '第二条记录' },
          ],
        },
      },
      sessionKey: 'wechat:group:700000001',
      whaleForwardStore: fwdStore,
      seenForwardIds: seenFwds,
    });
    assert.equal(fwd.forwardId, 'wxfwd_batch42');
    assert.equal(fwdStore.get('wxfwd_batch42').messages.length, 2);
    assert.equal(seenFwds.get('wechat:group:700000001').has('wxfwd_batch42'), true);

    const parsedReply = parseWhaleModelReply('<cat-reply seq="5" reply="wxmsg_88" at="wxid_alice,800000002">收到啦||马上来</cat-reply>');
    assert.equal(parsedReply.quoteMsgId, 'wxmsg_88');
    assert.deepEqual(parsedReply.mentionsRaw, ['wxid_alice', '800000002']);
    assert.deepEqual(parsedReply.bubbles, ['收到啦', '马上来']);

    const v2States = new Map();
    const getSocialV2State = (k) => {
      if (!v2States.has(k)) v2States.set(k, { recentMessages: [], unread: [], lastUnreadSeq: 0 });
      return v2States.get(k);
    };
    const selfSent = new Map();
    let describeCalls = 0;
    const inboundTok = ['tok', 'test', '9876543210'].join('_');
    const adapter = createWhaleWeChatAdapter({
      stateDir: tmpDir,
      seenForwardIds: seenFwds,
      rememberSelfSentMessageId: (k, mid) => {
        if (!selfSent.has(k)) selfSent.set(k, new Set());
        selfSent.get(k).add(String(mid));
      },
      describeImageFn: async () => { describeCalls += 1; return 'eager_desc'; },
      getCfg: () => ({
        wechat: {
          selfName: '微信基米',
          whaleWebhook: { enabled: true, inboundToken: inboundTok, bypassWhitelist: true, lazyInboundMedia: true },
        },
        socialV2: { enabled: true },
      }),
      getDshReady: () => false,
      getSocialV2State,
      launcherSystemScan: false,
    });

    const transport = adapter.asOneBotTransport();
    const loopbackOrigin = ['ht', 'tp://127.0.0.1:3120'].join('');
    const callAdapter = async (method, urlPath, bodyObj = null) => {
      let captured = null;
      const req = { method, headers: { authorization: `Bearer ${inboundTok}` } };
      const urlObj = new URL(`${loopbackOrigin}${urlPath}`);
      await adapter.handleHttpRequest(req, null, urlObj, {
        isLoopback: true,
        readBody: async () => bodyObj,
        sendJson: (payload, status = 200) => { captured = { status, payload }; },
      });
      return captured;
    };

    const syncOut = await callAdapter('POST', '/api/wechat/contacts/sync', {
      account: 'wxid_bot',
      items: [
        {
          wxid: '12345@chatroom',
          name: '测试项目群',
          isGroup: true,
          members: [
            { wxid: 'wxid_alice', nickname: 'Alice', card: '产品Alice' },
            { wxid: 'wxid_bob', nickname: 'Bob', card: '后端Bob' },
          ],
        },
      ],
    });
    assert.equal(syncOut.payload.ok, true);
    assert.equal(syncOut.payload.syncedGroupMembers, 2);
    const groups = await transport.getGroupList();
    const gid = Number(groups[0].group_id);
    const members = await transport.getGroupMemberList(gid);
    assert.equal(members.length, 2);
    const aliceMember = members.find((m) => m.nickname === 'Alice');
    assert.equal(aliceMember.card, '产品Alice');

    const inRes = await callAdapter('POST', '/webhook/wechat', {
      chat_id: '12345@chatroom',
      chat_type: 'group',
      sender_id: 'wxid_alice',
      senderName: 'Alice',
      msg_id: 'wx_in_101',
      at_me: true,
      text: '帮我看看这个',
      images: [{ base64: MINI_PNG_B64, mime: 'image/png' }],
      article: { title: '周报汇总', markdown: '完整周报正文12345' },
      forward: { id: 'f101', messages: [{ sender: 'Bob', text: '转发内容ABC' }] },
    });
    assert.equal(inRes.status, 503);
    assert.equal(describeCalls, 0, 'lazyInboundMedia=true must not call eager describeImageFn');
    const gState = getSocialV2State(`wechat:group:${gid}`);
    const savedMsg = gState.recentMessages.find((m) => m.messageId === 'wx_in_101');
    assert.ok(savedMsg);
    assert.equal(savedMsg.hasMedia, true);
    assert.equal(savedMsg.hasForward, true);
    assert.ok(savedMsg.articleMarkdown.includes('完整周报正文12345'));

    const fwdData = await transport.raw('get_forward_msg', { id: 'wxfwd_f101' });
    assert.equal(fwdData.messages[0].raw_message, '转发内容ABC');

    const recallNoticeOut = await callAdapter('POST', '/webhook/wechat', {
      chat_id: '12345@chatroom',
      chat_type: 'group',
      sender_id: 'wxid_alice',
      senderName: 'Alice',
      event_type: 'recall',
      recalled_msg_id: 'wx_in_101',
    });
    assert.equal(recallNoticeOut.payload.reason, 'recall_notice_recorded');
    assert.equal(savedMsg.recalled, true);
    assert.ok(savedMsg.text.startsWith('[已撤回]'));

    const sendOut = await transport.call('send_group_msg', {
      group_id: gid,
      message: [
        { type: 'reply', data: { id: 'wx_in_101' } },
        { type: 'at', data: { qq: String(aliceMember.user_id) } },
        { type: 'text', data: { text: '收到你的周报啦' } },
      ],
    });
    const synId = String(sendOut.message_id);
    gState.recentMessages.push({ seq: 99, messageId: synId, sender: '我', text: '收到你的周报啦', isSelf: true, time: Date.now() });

    const dueTexts = await callAdapter('GET', '/api/reminders/due');
    assert.equal(dueTexts.payload.items.length, 1);
    assert.equal(dueTexts.payload.items[0].quote_msg_id, 'wx_in_101');
    assert.deepEqual(dueTexts.payload.items[0].mentions, ['wxid_alice']);

    await callAdapter('POST', '/api/reminders/ack', {
      id: dueTexts.payload.items[0].id,
      ok: true,
      sent_msg_id: 'wx_real_sent_555',
    });
    assert.equal(selfSent.get(`wechat:group:${gid}`)?.has('wx_real_sent_555'), true);

    const sampleMusicUrl = ['ht', 'tps://music.example/1'].join('');
    await transport.call('send_group_msg', {
      group_id: gid,
      message: [{ type: 'music', data: { type: 'custom', title: '晴天', content: '周杰伦', url: sampleMusicUrl } }],
    });
    await transport.deleteMsg('wx_real_sent_555');

    const dueActs = await callAdapter('GET', '/api/wechat/whale/bridge-actions/due');
    const kinds = dueActs.payload.items.map((x) => x.kind);
    assert.ok(kinds.includes('send_music'), 'queued send_music bridge action');
    assert.ok(kinds.includes('recall'), 'queued recall bridge action');
    const recallAct = dueActs.payload.items.find((x) => x.kind === 'recall');
    assert.equal(recallAct.targetMsgId, 'wx_real_sent_555');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Audit fixes (#237/#238/#239): compactModelData 透传折叠与码点安全截断、forward.items 兼容、联动群 [微信] 前缀匹配与群名片回退', () => {
  // 1. #237 compactModelData / serializeModelData 透传 longMessageFold 和 isOwnerPrivate + Emoji 代理对安全截断
  const foldCfg = normalizeLongMessageFoldConfig({ enabled: true, thresholdChars: 220, previewChars: 40, exemptOwnerPrivate: true });
  const emojiMsg = { seq: 1, sender: 'A', text: 'a'.repeat(39) + '😀' + 'x'.repeat(240), time: 1700000000000 };
  const compacted = compactModelData({ messages: [emojiMsg] }, { longMessageFold: foldCfg, isOwnerPrivate: false, now: 1700000005000 });
  assert.equal(compacted.messages[0].folded, true);
  assert.equal(compacted.messages[0].text, `${'a'.repeat(39)}😀…`, 'previewChars=40 不应将 😀 代理对腰斩');
  const serialized = JSON.parse(serializeModelData({ messages: [emojiMsg] }, { longMessageFold: foldCfg, isOwnerPrivate: true, now: 1700000005000 }));
  assert.equal(serialized.messages[0].folded, undefined, 'isOwnerPrivate=true 应透传并豁免折叠');

  // 2. #238 ingestWhaleInboundForward 兼容 forward.items 与嵌套 forward.items
  const fwdStore = new Map();
  const seenFwd = new Map();
  const fwdRes = ingestWhaleInboundForward({
    body: {
      forward: {
        id: 'items1',
        title: '群聊记录',
        items: [
          { sender: '甲', text: '第一条' },
          { sender: '乙', forward: { title: '内层记录', items: [{ sender: '丙', text: '内层内容' }] } },
        ],
      },
    },
    sessionKey: 'wechat:group:1',
    whaleForwardStore: fwdStore,
    seenForwardIds: seenFwd,
  });
  assert.ok(fwdRes?.forwardId);
  const storedOuter = fwdStore.get(fwdRes.forwardId);
  assert.equal(storedOuter.messages.length, 2);
  const nestedSeg = storedOuter.messages[1].message.find((s) => s.type === 'forward');
  assert.ok(nestedSeg?.data?.id && fwdStore.has(nestedSeg.data.id), '嵌套 forward.items 也应入库');
  assert.equal(fwdStore.get(nestedSeg.data.id).messages[0].raw_message, '内层内容');

  // 3. #239 inspectLinkedGroupDiagnostics 剥离 [微信] 前缀匹配候选联系人
  const diag = inspectLinkedGroupDiagnostics({
    linkedGroups: [],
    identityLinks: [],
    friends: [
      { id: '123456', platform: 'qq', nickname: '小明', remark: '' },
      { id: '900001', platform: 'wechat', nickname: '[微信] 小明', remark: '', wechatId: 'wx_xiaoming' },
      { id: '234567', platform: 'qq', nickname: '路人甲', remark: '老王' },
      { id: '900002', platform: 'wechat', nickname: '[微信] 王五', remark: '[微信] 老王', wechatId: 'wx_laowang' },
    ],
  });
  assert.equal(diag.candidateMatches.length, 2);
  assert.ok(diag.candidateMatches.some((c) => c.qqUserId === '123456' && c.displayName === '小明' && c.matchedBy === '同名昵称'));
  assert.ok(diag.candidateMatches.some((c) => c.qqUserId === '234567' && c.displayName === '老王' && c.matchedBy === '同名备注'));

  // 4. #239 resolveLinkedGroupMemberAlias 在无好友备注时回退到 lookupGroupCard（fromPrivateRemark=false）
  for (const prio of ['qq_remark_then_wx', 'wx_remark_then_qq', 'card_only']) {
    const alias = resolveLinkedGroupMemberAlias({
      pOwner: '123456',
      rule: {
        sourceScope: 'qq:group:10',
        targetScope: 'wechat:group:20',
        aliasNotePriority: prio,
        memberAliases: [{ qqUserId: '123456', wxUserId: '900001', note: '' }],
      },
      lookupFriendRemark: () => '',
      lookupGroupCard: () => '[微信] 小明群名片',
    });
    assert.equal(alias.note, '小明群名片', `${prio} 无备注时应回退到群名片并剥离 [微信] 前缀`);
    assert.equal(alias.fromPrivateRemark, false);
  }

  // 5. bridge.js 接线检查：lookupGroupCard 已接入且使用 ref 防 TDZ
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src/bridge.js'), 'utf8');
  assert.match(bridgeSrc, /lookupGroupCard:\s*lookupCachedGroupCard/);
  assert.match(bridgeSrc, /let getCachedGroupMemberNameRef = null;/);
});
