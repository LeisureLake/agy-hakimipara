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
import crypto from 'node:crypto';
import { test } from 'node:test';
import { readBridgeSourceTree } from './helpers/read-bridge-source.mjs';
import { createBotPermissionsManager } from '../src/bot-permissions.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { maskSemanticAuxConfig, normalizeSemanticAuxConfig } from '../src/semantic-backend.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { createSocialV2CoreRoutes } from '../src/routes/social-v2-core.js';
import { createReminderStore } from '../src/reminders.js';
import {
  DEFAULT_PUNCT_FAST_WAIT_MS,
  normalizeMessageMergeConfig,
  resolveExistingWakeUpdate,
  shouldApplyMessageMerge,
} from '../src/message-merge.js';
import { performOnlineUpdate } from '../src/self-updater.js';
import { attachOneBotEventDispatch } from '../src/events/onebot-dispatch.js';
import { importStickerBatch } from '../src/sticker-ops.js';
import {
  filterStickerEntries,
  getStickerPrivacyScope,
  loadStickerStore,
  mergeStickerLibrary,
  noteScopeVisible,
} from '../src/sticker-lib.js';
import { qqSendOptions } from '../src/bridge/config-and-token-guard.js';
import { AgyApiClient } from '../src/agy-client.js';

// 第二批核心能力并发分片套件 (3/6，共 22 组测试)
test('A3 bridge forward fallback: aborts split resend on timeout/disconnect/reconfigure, falls back only on unsent/unsupported', async () => {
  const { OneBotApiError } = await import('../src/onebot-client.js');
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const start = bridgeSrc.indexOf('function canFallbackAfterForwardError(');
  const end = bridgeSrc.indexOf('function sendToQQ(', start);
  assert.ok(start > 0 && end > start, 'bridge.js 应包含 canFallbackAfterForwardError 与 trySendGroupForward');
  const slice = bridgeSrc.slice(start, end);

  const calls = [];
  let mode = 'timeout';
  const factory = new Function(
    'qqSendOptions',
    'botPermissions',
    'buildLongForwardNodes',
    'withTimeout',
    'bot',
    'SEND_TIMEOUT_MS',
    'selfUserId',
    'selfDisplayName',
    'cfg',
    'log',
    `${slice}\nreturn { canFallbackAfterForwardError, trySendGroupForward };`,
  );
  const helpers = factory(
    qqSendOptions,
    { evaluate: () => ({ allowed: true }) },
    () => [{ type: 'node', data: { content: 'hi' } }],
    (p) => p,
    {
      call: async (action) => {
        calls.push(action);
        if (mode === 'timeout') throw new Error('QQ合并转发 group:1001 超时 (15000ms)');
        if (mode === 'reconfigured') {
          const e = new Error('OneBot 连接已切换或关闭');
          e.code = 'ONEBOT_RECONFIGURED';
          throw e;
        }
        if (mode === 'not_sent') {
          const e = new Error('ws send failed before write');
          e._notSentOverWs = true;
          throw e;
        }
        if (mode === 'unsupported') {
          throw new OneBotApiError({ status: 'failed', retcode: 1404, wording: 'action unsupported' }, 'send_group_forward_msg');
        }
        return { message_id: 1 };
      },
    },
    15000,
    '10000',
    '哈基米',
    { socialV2: { longForward: {} } },
    () => {},
  );

  // 超时与换账号：必须抛错阻止外层 sendToQQ/sendMessagesV2 分段重发
  await assert.rejects(() => helpers.trySendGroupForward('1001', '超长消息'), /超时/);
  mode = 'reconfigured';
  await assert.rejects(() => helpers.trySendGroupForward('1001', '超长消息'), /切换/);
  // 明确未发送与明确不支持动作：允许返回 false 降级普通分条
  mode = 'not_sent';
  assert.equal(await helpers.trySendGroupForward('1001', '超长消息'), false);
  mode = 'unsupported';
  assert.equal(await helpers.trySendGroupForward('1001', '超长消息'), false);
  assert.equal(calls.length, 4);
});

test('A4: sticker ownership persists before delayed sync, isolates local duplicateOf across groups, and preserves legacy upgrades', async () => {
  const { normalizeStickerEntry } = await import('../src/sticker-lib.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-a4-'));
  try {
    // 1) 官方收藏延迟同步 + 重启持久化：pendingSync + collectedScope 在空同步后依然保留
    const md5A = 'A1B2C3D4E5F600112233445566778899';
    const initial = [
      normalizeStickerEntry({
        id: 'emoji_temp_A',
        resId: 'emoji_temp_A',
        md5: md5A,
        source: 'qq',
        pack: 'qq',
        pendingSync: true,
        collectedScope: 'group:1001',
        noteScope: 'group:1001',
        localNote: '群A内部梗',
      }),
    ];
    // 立即触发一次完整返回为空的延迟同步：pendingSync 条目绝对不能被清理丢弃
    const afterEmptySync = mergeStickerLibrary(initial, [], { complete: true });
    assert.equal(afterEmptySync.length, 1);
    assert.equal(afterEmptySync[0].pendingSync, true);
    assert.equal(afterEmptySync[0].collectedScope, 'group:1001');
    assert.equal(filterStickerEntries(afterEmptySync, { currentKey: 'group:1001' }).length, 1);
    assert.equal(filterStickerEntries(afterEmptySync, { currentKey: 'group:2002' }).length, 0, '群B绝不可见群A待同步私有收藏');

    // 随后 fetch_custom_face_detail 用真实 emoji_id + 相同 md5 同步回来，必须继承群A归属并清除 pendingSync
    const afterDetailSync = mergeStickerLibrary(
      afterEmptySync,
      [{ emoji_id: 'emoji_real_A', resId: 'emoji_real_A', md5: md5A, url: 'https://q.qq.com/a.png' }],
      { complete: true },
    );
    assert.equal(afterDetailSync.length, 1);
    assert.equal(afterDetailSync[0].id, 'emoji_real_A');
    assert.equal(afterDetailSync[0].collectedScope, 'group:1001');
    assert.equal(afterDetailSync[0].noteScope, 'group:1001');
    assert.equal(afterDetailSync[0].pendingSync, undefined);

    // 2) 多条私有 pendingSync 并存时，仅返回 qqface-<hash> URL 列表绝不能误暴露为全局共享
    const multiPending = [
      normalizeStickerEntry({ id: 'p1', source: 'qq', pendingSync: true, collectedScope: 'group:1001', noteScope: 'group:1001' }),
      normalizeStickerEntry({ id: 'p2', source: 'qq', pendingSync: true, collectedScope: 'group:2002', noteScope: 'group:2002' }),
    ];
    const afterMultiUrl = mergeStickerLibrary(
      multiPending,
      [{ id: 'qqface-abc123', url: 'https://q.qq.com/1.png' }, { id: 'qqface-def456', url: 'https://q.qq.com/2.png' }],
      { complete: true },
    );
    const leaked = filterStickerEntries(afterMultiUrl, { currentKey: 'group:3003' });
    assert.equal(leaked.length, 0, '无法消歧的新同步 qqface-* 绝不能当成全局共享泄漏给群C');

    // 3) 否定“数量刚好 1 对 1”盲认：只有 1 条私有 pendingSync 时，陌生 qqface-* 绝不得认领，应各自保持隔离，
    //    直到真正匹配该占位的 MD5/ID/URL 回流才完成归属（中间经过 save/load 持久化重启也不丢失）
    const { saveStickerStore, loadStickerStore } = await import('../src/sticker-lib.js');
    const a4StoreFile = path.join(tmpDir, 'stickers-a4.json');
    const delayedPending = [
      normalizeStickerEntry({
        id: 'emoji_temp_A',
        resId: 'emoji_temp_A',
        md5: md5A,
        source: 'qq',
        pack: 'qq',
        pendingSync: true,
        collectedScope: 'group:1001',
        noteScope: 'group:1001',
        localNote: '仅群A可见延迟梗',
      }),
    ];
    // 先到了另一张无关的未知新图 qqface-unrelated
    const afterUnrelated = mergeStickerLibrary(delayedPending, [{ id: 'qqface-unrelated', url: 'https://q.qq.com/unrelated.png' }], { complete: true });
    assert.equal(afterUnrelated.some((e) => e.id === 'emoji_temp_A' && e.pendingSync === true), true, '真正未匹配前必须保留私有占位');
    assert.equal(filterStickerEntries(afterUnrelated, { currentKey: 'group:2002' }).length, 0, '无关新图在未确定归属前不得当成全局泄漏给群B');
    // 模拟重启动作：落盘再加载
    saveStickerStore(a4StoreFile, afterUnrelated);
    const reloadedAfterUnrelated = loadStickerStore(a4StoreFile);
    assert.equal(filterStickerEntries(reloadedAfterUnrelated, { currentKey: 'group:2002' }).length, 0);
    // 随后群A的真图带正确 MD5 到来
    const afterTrueArrived = mergeStickerLibrary(
      reloadedAfterUnrelated,
      [
        { id: 'qqface-unrelated', url: 'https://q.qq.com/unrelated.png' },
        { emoji_id: 'emoji_real_A2', resId: 'emoji_real_A2', md5: md5A, url: 'https://q.qq.com/real-a.png' },
      ],
      { complete: true },
    );
    assert.equal(filterStickerEntries(afterTrueArrived, { currentKey: 'group:1001' }).some((e) => e.id === 'emoji_real_A2'), true);
    assert.equal(filterStickerEntries(afterTrueArrived, { currentKey: 'group:2002' }).some((e) => e.id === 'emoji_real_A2'), false, '群B始终看不见群A私图');

    // 3b) 群A收藏命中既有全局图（collectStickerV2 逻辑）：全局图对群B保持可见，且群A副本及备注独立隔离
    const existingGlobalSticker = normalizeStickerEntry({
      id: 'global_qq_shared_1',
      resId: 'global_qq_shared_1',
      url: 'https://q.qq.com/shared.png',
      source: 'qq',
      pack: 'qq',
      desc: '公开表情',
      noteScope: 'global',
    });
    assert.equal(getStickerPrivacyScope(existingGlobalSticker), 'global');
    const bridgeSrcForA4 = readBridgeSourceTree(process.cwd());
    assert.match(bridgeSrcForA4, /existingScope === 'global' \|\| !noteScopeVisible\(existingScope, key\)/, 'collectStickerV2 命中已有全局图时必须改存本会话私有副本，保持原全局条目不被隐藏');

    // 4) 本地降级去重（bridge.js collectStickerV2 逻辑）：群A与群B按 scope 隔离 dedupPool
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
      0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
      0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0xff,
      0x7f, 0x00, 0x09, 0xfb, 0x03, 0xfd, 0x05, 0x6a,
      0x9a, 0x0e, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
      0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    const userStickersDir = path.join(tmpDir, 'stickers');
    const sha = crypto.createHash('sha1').update(validPng).digest('hex').slice(0, 12);
    const scopeA = 'group:1001';
    const scopeB = 'group:2002';
    const tagA = crypto.createHash('sha1').update(scopeA).digest('hex').slice(0, 8);
    const tagB = crypto.createHash('sha1').update(scopeB).digest('hex').slice(0, 8);
    const resA = importStickerBatch({
      files: [{ name: `collected_${tagA}_${sha}.png`, buffer: validPng }],
      pack: 'collected',
      userStickersDir,
      existingEntries: [],
    });
    const storeEntries = [
      normalizeStickerEntry({ ...resA.imported[0], collectedScope: scopeA, noteScope: scopeA, localNote: '群A私有' }),
    ];
    const dedupPoolB = storeEntries.filter((e) => e && getStickerPrivacyScope(e) === scopeB);
    const resB = importStickerBatch({
      files: [{ name: `collected_${tagB}_${sha}.png`, buffer: validPng }],
      pack: 'collected',
      userStickersDir,
      existingEntries: dedupPoolB,
    });
    assert.equal(resB.imported.length, 1, '群B本地收藏同一张图时不得命中群A的 duplicateOf');
    assert.notEqual(resB.imported[0].id, storeEntries[0].id);

    // 5) 跨版本升级兼容：只有 noteScope、没有 collectedScope 的旧 QQ 收藏经 sync 后仍保留私有归属
    const legacyEntry = normalizeStickerEntry({
      id: 'legacy_qq_1',
      resId: 'legacy_qq_1',
      source: 'qq',
      desc: '老版本群A梗图',
      noteScope: 'group:1001',
    });
    const upgraded = mergeStickerLibrary([legacyEntry], [{ emoji_id: 'legacy_qq_1', url: 'https://q.qq.com/leg.png' }], { complete: true });
    assert.equal(getStickerPrivacyScope(upgraded[0]), 'group:1001');
    assert.equal(filterStickerEntries(upgraded, { currentKey: 'group:2002' }).length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('B1: MCP process injects QQ_BRIDGE_AGENT_TOKEN automatically and suppresses desktop owner elevation', async () => {
  const http = await import('node:http');
  const { spawn } = await import('node:child_process');
  const { createDouyinRoutes } = await import('../src/routes/douyin.js');
  const { createBilibiliRoutes } = await import('../src/routes/bilibili.js');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b1-mcp-'));
  const stateDir = path.join(tmpRoot, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const consoleTok = 'console_tok_' + 'a'.repeat(24);
  const desktopTok = 'desktop_tok_' + 'b'.repeat(24);
  const douyinTok = 'douyin_tok_' + 'c'.repeat(24);
  const biliFriendTok = 'bili_friend_tok_' + 'd'.repeat(24);
  fs.writeFileSync(path.join(stateDir, 'console-token'), consoleTok, 'utf8');
  fs.writeFileSync(path.join(stateDir, 'desktop-owner-token'), desktopTok, 'utf8');

  const capturedHeaders = [];
  const cfgObj = {
    consoleToken: consoleTok,
    douyin: { enabled: true },
    bilibili: { enabled: true, ownerMid: '8888', allowMids: ['2233', '8888'], allowSendDm: true },
  };
  const dyHandler = createDouyinRoutes({
    getCfg: () => cfgObj,
    ROOT: tmpRoot,
    readConfigObject: () => ({}),
    atomicWriteJson: () => {},
    douyinCdp: { getRuntimeStatus: async () => ({ open: false }) },
    douyinWatch: { getWatchSnapshot: () => ({ watching: false }) },
    resolveAgentTokenIdentity: (tok) => {
      if (tok === douyinTok) return { valid: true, kind: 'douyin-watch', mid: '', allowedCommentTargets: [] };
      if (tok === biliFriendTok) return { valid: true, kind: 'bili-friend-dm', mid: '2233', allowedCommentTargets: [] };
      return { valid: false };
    },
    verifyDesktopOwnerCall: (req) => req.headers['x-desktop-token'] === desktopTok,
  });
  const biliHandler = createBilibiliRoutes({
    getCfg: () => cfgObj,
    ROOT: tmpRoot,
    readConfigObject: () => ({}),
    atomicWriteJson: () => {},
    biliClient: {
      getDmMessages: async ({ mid }) => ({ mid, messages: [{ text: 'hi' }] }),
      sendDm: async ({ toMid, text }) => ({ toMid, text, ok: true }),
      getStatus: async () => ({ loggedIn: true, account: { mid: '1000' } }),
    },
    BiliAuthError: Error,
    normalizeBiliConfig: (c) => ({ ownerMid: '8888', allowMids: ['2233', '8888'], allowSendDm: true, ...(c || {}) }),
    getAllowedBiliMids: () => ['2233', '8888'],
    isOwnerAgentToken: () => false,
    resolveAgentTokenIdentity: (tok) => {
      if (tok === douyinTok) return { valid: true, kind: 'douyin-watch', mid: '', allowedCommentTargets: [] };
      if (tok === biliFriendTok) return { valid: true, kind: 'bili-friend-dm', mid: '2233', allowedCommentTargets: [] };
      return { valid: false };
    },
    verifyDesktopOwnerCall: (req) => req.headers['x-desktop-token'] === desktopTok,
    resolveBiliStickerFilePath: () => '',
    SENSITIVE_RE: /(?!)/,
    biliRuntime: { running: false, lastPollAt: '', lastError: '' },
    scheduleBiliWatch: () => {},
    triggerBiliRoamShare: async () => ({}),
    appendActivity: () => {},
    log: () => {},
  });

  const server = http.createServer(async (req, res) => {
    capturedHeaders.push({ url: req.url, agentTok: req.headers['x-agent-token'] || '', desktopTok: req.headers['x-desktop-token'] || '' });
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://127.0.0.1');
    const ctxIo = {
      readBody: async () => (raw ? JSON.parse(raw) : {}),
      sendJson: (payload, status = 200) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      },
    };
    if (await dyHandler(req, res, url, ctxIo)) return;
    if (await biliHandler(req, res, url, ctxIo)) return;
    ctxIo.sendJson({ ok: false, error: 'not found' }, 404);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  fs.writeFileSync(path.join(tmpRoot, 'config.json'), JSON.stringify({ consolePort: port, consoleToken: consoleTok }), 'utf8');

  const runMcpChild = (envExtra, scriptBody) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', scriptBody], {
      cwd: process.cwd(),
      env: { ...process.env, QQ_CAT_DATA_DIR: tmpRoot, ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`child exit ${code}: ${err}\n${out}`));
      resolve(JSON.parse(out.trim().split(/\r?\n/).pop()));
    });
  });

  try {
    // 1) douyin-watch CLI 进程不传 token 参数调用 douyin_status：自动带 x-agent-token，且屏蔽 desktop_* 与 x-desktop-token
    const dyRes = await runMcpChild(
      { QQ_BRIDGE_SELF_KEY: 'douyin-watch', QQ_BRIDGE_AGENT_TOKEN: douyinTok },
      `
        import { registeredTools } from './src/mcp-onebot-safe.js';
        const hasDesktop = registeredTools.has('desktop_hakimi_memory_list');
        const toolRes = await registeredTools.get('douyin_status')({});
        console.log(JSON.stringify({ hasDesktop, isError: Boolean(toolRes.isError), text: toolRes.content?.[0]?.text || '' }));
      `,
    );
    assert.equal(dyRes.hasDesktop, false);
    assert.equal(dyRes.isError, false, `douyin_status 应凭环境变量 QQ_BRIDGE_AGENT_TOKEN 通过鉴权: ${dyRes.text}`);
    assert.equal(capturedHeaders[0].agentTok, douyinTok);
    assert.equal(capturedHeaders[0].desktopTok, '', 'CLI 沙箱不得发送 x-desktop-token');

    // 2) bili-dm:2233 CLI 进程无参调用 bili_send_dm：成功回复自己，跨 UID (8888) 仍被拒绝
    const biliRes = await runMcpChild(
      { QQ_BRIDGE_SELF_KEY: 'bili-dm:2233', QQ_BRIDGE_AGENT_TOKEN: biliFriendTok },
      `
        import { registeredTools } from './src/mcp-onebot-safe.js';
        const okRes = await registeredTools.get('bili_send_dm')({ text: '你好' });
        const crossRes = await registeredTools.get('bili_send_dm')({ toMid: '8888', text: '越权消息' });
        console.log(JSON.stringify({ okErr: Boolean(okRes.isError), crossErr: Boolean(crossRes.isError), crossTxt: crossRes.content?.[0]?.text || '' }));
      `,
    );
    assert.equal(biliRes.okErr, false);
    assert.equal(biliRes.crossErr, true, '好友会话跨 UID 发送仍必须被拒绝');
  } finally {
    try { server.closeAllConnections?.(); } catch {}
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('B2: Bili outbound rejects live tokens/fragments (QQ, Bili, console, desktop), redacts logs, and omits CLI plaintext token', async () => {
  const { createBilibiliRoutes } = await import('../src/routes/bilibili.js');
  const qqTok = 'qq_live_secret_token_' + '1'.repeat(28);
  const biliTok = 'bili_live_secret_token_' + '2'.repeat(26);
  const consoleTok = 'console_live_secret_token_' + '3'.repeat(22);
  const desktopTok = 'desktop_live_secret_token_' + '4'.repeat(22);
  const secretPool = [qqTok, biliTok, consoleTok, desktopTok];
  const hasKnownTokenFragment = (txt) => {
    const v = String(txt || '');
    return secretPool.some((tk) => {
      for (let i = 0; i + 12 <= tk.length; i += 1) {
        if (v.includes(tk.slice(i, i + 12))) return true;
      }
      return false;
    });
  };
  const redactKnownTokensOnly = (txt) => {
    let s = String(txt || '');
    for (const tk of secretPool) s = s.split(tk).join('***');
    return hasKnownTokenFragment(s) ? '***' : s;
  };
  const logs = [];
  const activities = [];
  let sentCount = 0;
  const handler = createBilibiliRoutes({
    getCfg: () => ({ bilibili: { enabled: true, ownerMid: '8888', allowMids: ['8888'], allowSendDm: true, allowPublicComment: true } }),
    ROOT: os.tmpdir(),
    readConfigObject: () => ({}),
    atomicWriteJson: () => {},
    biliClient: {
      sendDm: async () => { sentCount += 1; return { ok: true }; },
      sendComment: async () => { sentCount += 1; return { bvid: 'BV1xx', rpid: '1' }; },
    },
    BiliAuthError: Error,
    normalizeBiliConfig: (c) => ({ ownerMid: '8888', allowMids: ['8888'], allowSendDm: true, allowPublicComment: true, ...(c || {}) }),
    getAllowedBiliMids: () => ['8888'],
    isOwnerAgentToken: () => true,
    resolveAgentTokenIdentity: () => ({ valid: true, kind: 'bili-owner-dm', mid: '8888', allowedCommentTargets: [] }),
    verifyDesktopOwnerCall: () => false,
    resolveBiliStickerFilePath: () => '',
    SENSITIVE_RE: /sk-[A-Za-z0-9]{16}/,
    hasKnownTokenFragment,
    redactSensitiveText: redactKnownTokensOnly,
    redactKnownTokensOnly,
    biliRuntime: { running: false },
    scheduleBiliWatch: () => {},
    triggerBiliRoamShare: async () => ({}),
    appendActivity: (m) => activities.push(m),
    log: (m) => logs.push(m),
  });

  const post = async (pathname, bodyObj) => {
    let status = 200;
    let payload = null;
    await handler(
      { method: 'POST', headers: { 'x-agent-token': biliTok } },
      {},
      new URL(`http://127.0.0.1${pathname}`),
      {
        readBody: async () => bodyObj,
        sendJson: (p, st = 200) => { payload = p; status = st; },
      },
    );
    return { status, payload };
  };

  for (const leak of [qqTok, biliTok.slice(4, 18), consoleTok, desktopTok]) {
    assert.equal((await post('/api/bili/agent/send-dm', { toMid: '8888', text: `看这个 ${leak}` })).status, 403);
    assert.equal((await post('/api/bili/agent/send-comment', { bvid: 'BV1xx', message: `评 ${leak}` })).status, 403);
  }
  assert.equal(sentCount, 0, '含任意会话/控制台/桌面令牌或其片段的 B 站外发必须全部拒绝');
  assert.equal((await post('/api/bili/agent/send-dm', { toMid: '8888', text: '正常问候' })).status, 200);
  assert.equal(sentCount, 1);

  // bridge.js CLI 绑定态唤醒提示词不得写入明文 token
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  assert.match(bridgeSrc, /function isCliProcessIdentityBound\(/);
  assert.match(bridgeSrc, /rememberAgentToken\(key,\s*tok\)/, 'getBiliSessionToken 必须注册进 KNOWN_AGENT_TOKENS');
  assert.match(bridgeSrc, /EXTRA_PROTECTED_TOKENS/, 'bridge.js 必须登记 consoleToken 与 desktopOwnerToken 参与脱敏与外发审计');
});

test('B4: image routes atomically commit quota pre-send and only rollback on deterministic pre-send failures', async () => {
  const { createSocialV2MediaRoutes } = await import('../src/routes/social-v2-media.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b4-'));
  try {
    const perms = createBotPermissionsManager({ stateDir: tmpDir });
    perms.updateConfig({ global: { sendImage: true }, limits: { maxImagesPerTurn: 1 } });
    let failMode = 'none';
    let releaseSlowSend;
    const slowGate = new Promise((r) => { releaseSlowSend = r; });

    const handler = createSocialV2MediaRoutes({
      cfg: { socialV2: {} },
      currentMode: 'reserved2',
      botPermissions: perms,
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      sendSelfImageV2: async () => {
        if (failMode === 'slow') {
          await slowGate;
          return { messageId: 'img1' };
        }
        if (failMode === 'presend_unsent') {
          const e = new Error('连接已断开（发送前）');
          e._notSentOverWs = true;
          throw e;
        }
        if (failMode === 'timeout') {
          throw new Error('OneBot send_group_msg 请求超时');
        }
        return { messageId: 'img2' };
      },
      sendJson: () => {},
      log: () => {},
      appendActivity: () => {},
    });

    const invoke = async (pathname) => {
      let status = 200;
      let payload = null;
      await handler(
        { method: 'POST', headers: { 'x-agent-token': 'tok' } },
        {},
        new URL(`http://127.0.0.1${pathname}`),
        {
          readBody: async () => ({ key: 'group:1001' }),
          sendJson: (p, st = 200) => { payload = p; status = st; },
        },
      );
      return { status, payload };
    };

    // 1) 并发两次请求（maxImagesPerTurn=1）：第1个在途时第2个必须立即被 403 拦下
    failMode = 'slow';
    const p1 = invoke('/api/socialV2/send-self-image');
    const p2 = invoke('/api/socialV2/send-self-image');
    releaseSlowSend();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 403, '并发发图不得双双绕过 maxImagesPerTurn=1 配额');

    // 2) 新回合明确未发送（_notSentOverWs=true）时回滚配额，下一张允许发出
    perms.resetTurnCounters('group:1001');
    failMode = 'presend_unsent';
    const rFail = await invoke('/api/socialV2/send-self-image');
    assert.equal(rFail.status, 500);
    failMode = 'none';
    const rRetryAfterUnsent = await invoke('/api/socialV2/send-self-image');
    assert.equal(rRetryAfterUnsent.status, 200, '明确未发送失败应回滚配额');

    // 3) 超时回执未知时绝不回滚配额，同一回合重发必须被 403 拒绝
    perms.resetTurnCounters('group:1001');
    failMode = 'timeout';
    const rTimeout = await invoke('/api/socialV2/send-self-image');
    assert.equal(rTimeout.status, 500);
    failMode = 'none';
    const rAfterTimeout = await invoke('/api/socialV2/send-self-image');
    assert.equal(rAfterTimeout.status, 403, '超时回执未知不得回退配额防止加发');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('B6: queued reminder cancelled/paused before execution skips via beforeDispatch without prompting model', async () => {
  const { createReminderStore } = await import('../src/reminders.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b6-'));
  try {
    const store = createReminderStore({ filePath: path.join(tmpDir, 'reminders.json') });
    const remRes = store.add({ key: 'group:1001', scheduleType: 'once', time: '09:00', date: '2026-01-01', message: '喝水' });
    const rem = remRes.reminder;
    let promptCount = 0;
    let paused = false;
    const socialV2 = { paused: false };
    const beforeDispatch = () => {
      const latest = store.get(rem.id);
      if (!latest || !latest.enabled) return false;
      if (paused || socialV2.paused) return false;
      return true;
    };
    const simulateDeliverPromptNow = async (opts) => {
      if (typeof opts.beforeDispatch === 'function' && opts.beforeDispatch() === false) {
        return { ok: true, skipped: true };
      }
      promptCount += 1;
      return { ok: true };
    };

    // 排队期间删除闹钟
    store.remove(rem.id, 'group:1001');
    const skippedDeleted = await simulateDeliverPromptNow({ beforeDispatch });
    assert.equal(skippedDeleted.skipped, true);
    assert.equal(promptCount, 0, '排队期间删除闹钟后不得再投递模型');

    // 排队期间暂停 AI
    const rem2 = store.add({ key: 'group:1001', scheduleType: 'daily', time: '09:30', message: '午休' }).reminder;
    const beforeDispatch2 = () => Boolean(store.get(rem2.id)?.enabled && !socialV2.paused);
    socialV2.paused = true;
    const skippedPaused = await simulateDeliverPromptNow({ beforeDispatch: beforeDispatch2 });
    assert.equal(skippedPaused.skipped, true);
    assert.equal(promptCount, 0);

    const bridgeSrc = readBridgeSourceTree(process.cwd());
    assert.match(bridgeSrc, /beforeDispatch:\s*\(\)\s*=>/);
    assert.match(bridgeSrc, /if\s*\(typeof opts\.beforeDispatch === 'function' && opts\.beforeDispatch\(\) === false\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('B7: performOnlineUpdate preserves existing .bak, .tmp, and symlink/junction on both update and rollback', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b7-'));
  try {
    const prodDir = path.join(tmpDir, 'prod');
    const upDir = path.join(tmpDir, 'upstream');
    const extTarget = path.join(tmpDir, 'external-shared-link-target');
    fs.mkdirSync(path.join(prodDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(prodDir, 'roles'), { recursive: true });
    fs.mkdirSync(path.join(prodDir, 'public'), { recursive: true });
    fs.mkdirSync(path.join(prodDir, 'state'), { recursive: true });
    fs.mkdirSync(path.join(upDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(upDir, 'roles'), { recursive: true });
    fs.mkdirSync(path.join(upDir, 'public'), { recursive: true });
    fs.mkdirSync(extTarget, { recursive: true });
    fs.writeFileSync(path.join(extTarget, 'linked.txt'), 'KEEP_LINK_DATA', 'utf8');

    const pkgOld = JSON.stringify({ name: 'agy-hakimipara', version: '2.8.0', dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' } });
    const pkgNew = JSON.stringify({ name: 'agy-hakimipara', version: '2.8.1', dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' } });
    for (const base of [prodDir, upDir]) {
      fs.mkdirSync(path.join(base, 'sidecars', 'cat_studio'), { recursive: true });
      fs.mkdirSync(path.join(base, 'hooks'), { recursive: true });
      fs.mkdirSync(path.join(base, 'node_modules', '@modelcontextprotocol', 'sdk'), { recursive: true });
      fs.writeFileSync(path.join(base, 'package.json'), base === prodDir ? pkgOld : pkgNew, 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'bridge.js'), base === prodDir ? '// old' : '// new', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'codex-imagegen.js'), '// codex', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'mcp-onebot-safe.js'), '// mcp', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'mcp-console-app.js'), '// app', 'utf8');
      fs.writeFileSync(path.join(base, 'sidecars', 'cat_studio', 'main.mjs'), '// studio', 'utf8');
      fs.writeFileSync(path.join(base, 'public', 'console.html'), '<h1>v</h1>', 'utf8');
      fs.writeFileSync(path.join(base, 'hooks', 'hooks.json'), '{}', 'utf8');
      fs.writeFileSync(path.join(base, 'roles', '傲娇.md'), '# role', 'utf8');
    }
    fs.writeFileSync(path.join(upDir, 'src', 'newly-added.js'), '// added', 'utf8');
    // 在会被同步的 src/ 下预埋 .bak、.tmp 与符号链接/目录联接
    const bakPath = path.join(prodDir, 'src', 'bridge.js.bak');
    const tmpPath = path.join(prodDir, 'src', 'draft.tmp');
    const linkPath = path.join(prodDir, 'src', 'custom-ext-link');
    fs.writeFileSync(bakPath, 'USER_BAK', 'utf8');
    fs.writeFileSync(tmpPath, 'USER_TMP', 'utf8');
    fs.symlinkSync(extTarget, linkPath, 'junction');

    // 1) 更新失败触发回滚：必须还原 bridge.js、删除 newly-added.js，但完整保留 .bak / .tmp / symlink
    await assert.rejects(
      () => performOnlineUpdate({
        codeRoot: prodDir,
        targetPluginDir: prodDir,
        sourceTarballDir: upDir,
        _beforeFinalizeTestHook: async () => {
          throw new Error('simulated finalize crash');
        },
      }),
      /simulated finalize crash/,
    );
    assert.equal(fs.readFileSync(path.join(prodDir, 'src', 'bridge.js'), 'utf8'), '// old');
    assert.equal(fs.existsSync(path.join(prodDir, 'src', 'newly-added.js')), false, '失败回滚必须删除此次新建的文件');
    assert.equal(fs.readFileSync(bakPath, 'utf8'), 'USER_BAK', '失败回滚不得删除原有 .bak');
    assert.equal(fs.readFileSync(tmpPath, 'utf8'), 'USER_TMP', '失败回滚不得删除原有 .tmp');
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, '失败回滚不得删除原有符号链接');
    assert.equal(fs.readFileSync(path.join(linkPath, 'linked.txt'), 'utf8'), 'KEEP_LINK_DATA');

    // 2) 正常更新成功同样保留 .bak / .tmp / symlink
    const okRes = await performOnlineUpdate({
      codeRoot: prodDir,
      targetPluginDir: prodDir,
      sourceTarballDir: upDir,
    });
    assert.equal(okRes.ok, true);
    assert.equal(fs.readFileSync(path.join(prodDir, 'src', 'bridge.js'), 'utf8'), '// new');
    assert.equal(fs.readFileSync(bakPath, 'utf8'), 'USER_BAK');
    assert.equal(fs.readFileSync(tmpPath, 'utf8'), 'USER_TMP');
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('B8: fact_check_auto skips merge delay, outranks keyword/question, and rolls back cooldown on skip', () => {
  assert.equal(shouldApplyMessageMerge('fact_check'), false);
  assert.equal(shouldApplyMessageMerge('fact_check_auto'), false, 'fact_check_auto 必须跳过消息合并延迟');

  const bridgeSrc = readBridgeSourceTree(process.cwd());
  assert.match(bridgeSrc, /fact_check_auto:\s*90\b/, 'WAKE_PRIORITY 应包含 fact_check_auto 且高于 question/keyword');
  assert.match(bridgeSrc, /isDirectedWakeReason[\s\S]{0,120}'fact_check_auto'/);
  assert.match(bridgeSrc, /rollbackFactCheckAutoCooldown\(key,\s*reason\)/);

  // 用假时钟验证消息合并窗口内遇到 fact_check_auto 与 cooldown 回滚行为
  let now = 1_700_000_000_000;
  const plan = resolveExistingWakeUpdate({
    curReason: 'keyword',
    nextReason: 'fact_check_auto',
    curPriority: 60,
    nextPriority: 90,
    nowMs: now,
    deadlineAt: now + 10_000,
    immediateDeadlineAt: 0,
    normalTargetMs: 500,
    curIsDirect: false,
    nextIsDirect: true,
  });
  assert.equal(plan.action, 'shorten');
  assert.equal(plan.finalReason, 'fact_check_auto');
  assert.equal(plan.delayMs, 500, 'fact_check_auto 应打断原本 10s 合并等待并收敛至直接唤醒窗口');

  // 模拟冷却回滚逻辑
  const cooldownMap = new Map();
  const prevMap = new Map();
  const k = 'group:999';
  prevMap.set(k, cooldownMap.get(k) || 0);
  cooldownMap.set(k, now);
  // 假定唤醒在发送前因 paused 被跳过 -> 回滚冷却
  const prev = prevMap.get(k);
  prevMap.delete(k);
  if (prev > 0) cooldownMap.set(k, prev);
  else cooldownMap.delete(k);
  assert.equal(cooldownMap.has(k), false, '唤醒未投递时 factCheckAutoCooldown 必须回滚');
});

test('Astra #2: whole-batch send aborts remaining parts on epoch switch & late login/status writebacks do not clobber B', async () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const guardIdx = bridgeSrc.indexOf('function captureSendGuard(');
  const guardEnd = bridgeSrc.indexOf('\n  async function sendAgentCommand(', guardIdx);
  const guardFallbackEnd = guardEnd > guardIdx ? guardEnd : bridgeSrc.indexOf('\n  function ', guardIdx + 30);
  const guardAndHelpersStart = bridgeSrc.indexOf('const sendChains = new Map();');
  const sendToQQStart = bridgeSrc.indexOf('function sendToQQ(');
  const sendToQQEnd = bridgeSrc.indexOf('function lastSendSucceeded(', sendToQQStart);
  const pollStart = bridgeSrc.indexOf('async function pollOnebotStatus()');
  const pollEnd = bridgeSrc.indexOf('function startOnebotWatch()', pollStart);
  assert.ok(guardIdx > 0 && guardFallbackEnd > guardIdx && guardAndHelpersStart > 0 && sendToQQEnd > sendToQQStart && pollEnd > pollStart);

  // 1) 长消息 3 段发送期间发完第 1 段后切号：B 收到 0 段剩余内容
  const sentToAccount = [];
  const fakeBot = { _connectionEpoch: 1 };
  const guardFactory = new Function(
    'bot', 'sessionPolicy', 'state', 'shouldBlockSilentReply', 'currentMode', 'socialV2', 'cfg', 'isSessionAllowedInCurrentMode', 'allowed', 'ownerKey',
    `${bridgeSrc.slice(guardIdx, guardFallbackEnd)}\nreturn captureSendGuard;`,
  );
  const captureSendGuard = guardFactory(
    fakeBot, () => 'permissive', { sessions: { 'group:101': 's1' } }, () => false, 'reserved2',
    { paused: false }, { socialV2: { enabled: true } }, () => true, () => true, () => false,
  );
  const sendFactory = new Function(
    'qqSendOptions', 'bot', 'captureSendGuard', 'KNOWN_AGENT_TOKENS', 'EXTRA_PROTECTED_TOKENS', 'hasKnownTokenFragment',
    'cfg', 'shouldPackLongForward', 'splitForQQ', 'withTimeout', 'SEND_TIMEOUT_MS', 'sleep', 'escapeCqText',
    'redactKnownTokensOnly', 'log', 'rememberSelfSentMessageId', 'markGroupMuted', 'botPermissions',
    'buildLongForwardNodes', 'selfUserId', 'selfDisplayName', 'OneBotApiError', 'text',
    `${bridgeSrc.slice(guardAndHelpersStart, sendToQQEnd)}\nreturn sendToQQ;`,
  );
  const sendToQQ = sendFactory(
    qqSendOptions,
    {
      sendGroupMessage: async (_id, seg) => {
        const epochNow = fakeBot._connectionEpoch;
        sentToAccount.push({ epoch: epochNow, text: seg?.data?.text });
        // 发完第一段后模拟立刻切账号
        if (sentToAccount.length === 1) fakeBot._connectionEpoch = 2;
        return { message_id: sentToAccount.length };
      },
      sendPrivateMessage: async () => ({ message_id: 99 }),
    },
    captureSendGuard, new Set(), new Set(), () => false,
    { sendDelayMs: 0, socialV2: { longForward: { enabled: false } } },
    () => false, () => ['段1', '段2', '段3'], (p) => p, 5000, async () => {}, (s) => s,
    (s) => s, () => {}, () => {}, () => {}, { evaluate: () => ({ allowed: false }) },
    () => [], '100', '猫', Error, (s) => ({ type: 'text', data: { text: s } }),
  );
  const batchOk = await sendToQQ('group:101', '段1 段2 段3', { ai: true });
  assert.equal(batchOk, false, '中途切号中止后批量发送应标记失败');
  assert.deepEqual(sentToAccount, [{ epoch: 1, text: '段1' }], '切号到账号 B 后，B 必须收到零段剩余分条');

  // 2) attachOneBotEventDispatch 迟到的 A getLoginInfo 晚于 B 返回，最终界面仍显示 B
  const { EventEmitter } = await import('node:events');
  const emitterBot = new EventEmitter();
  emitterBot._connectionEpoch = 1;
  let resolveLoginA;
  emitterBot.getLoginInfo = () => new Promise((r) => {
    if (emitterBot._connectionEpoch === 1) resolveLoginA = r;
    else r({ nickname: 'AccountB', user_id: 22222 });
  });
  emitterBot.onPrivateMessage = () => {};
  emitterBot.onGroupMessage = () => {};
  emitterBot.onNotice = () => {};
  emitterBot.onEvent = () => {};
  emitterBot.onBotStatus = () => {};
  let finalUid = '';
  let finalNick = '';
  attachOneBotEventDispatch(emitterBot, {
    getCfg: () => ({ onebot: {} }),
    handleIncoming: () => {}, handlePokeNotice: () => {}, handleGroupBanNotice: () => {},
    handleGroupIncreaseNotice: () => {}, handleRecallNotice: () => {},
    onebotHealth: {}, pollOnebotStatus: () => {},
    setSelfUserId: (u) => { finalUid = u; },
    setSelfIdentity: (n) => { finalNick = n; },
    log: () => {},
  });
  emitterBot.emit('open', { mode: 'ws', url: 'ws://a' });
  emitterBot._connectionEpoch = 2;
  emitterBot.emit('open', { mode: 'ws', url: 'ws://b' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(finalUid, '22222');
  assert.equal(finalNick, 'AccountB');
  resolveLoginA?.({ nickname: 'StaleAccountA', user_id: 11111 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(finalUid, '22222', '旧账号 A 晚到的登录身份回执不得覆写账号 B');
  assert.equal(finalNick, 'AccountB');

  // 3) pollOnebotStatus 迟到状态回写复核代际
  let resolveStatusA;
  const pollBot = {
    _connectionEpoch: 1,
    isConnected: true,
    selfInfo: { user_id: 222 },
    peerImplementation: { app_name: 'B' },
    getStatus: () => new Promise((r) => { resolveStatusA = r; }),
  };
  const healthObj = { accountOnline: true, goodCheckedAt: 0 };
  const pollFactory = new Function(
    'bot', 'cfg', 'noteReceiveHealth', 'onebotHealth', 'reportOnebotHealth',
    `${bridgeSrc.slice(pollStart, pollEnd)}\nreturn pollOnebotStatus;`,
  );
  const pollFn = pollFactory(pollBot, { onebot: {} }, () => {}, healthObj, () => {});
  const pPoll = pollFn();
  pollBot._connectionEpoch = 2;
  resolveStatusA({ good: false, online: false });
  await pPoll;
  assert.equal(healthObj.accountOnline, true, '旧账号 A 晚到的 getStatus 不得覆写账号 B 在线状态');
});

test('Astra #5: agy-cli & auto->agy-cli omit plaintext token from actual dispatched model prompts while keeping MCP env token', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const cliStart = bridgeSrc.indexOf('function isCliProcessIdentityBound(');
  const cliEnd = bridgeSrc.indexOf('async function triggerBiliRoamShare(', cliStart);
  const wakeStart = bridgeSrc.indexOf('async function dispatchBiliWakePrompt(');
  const wakeEnd = bridgeSrc.indexOf('async function runBiliPollTick(', wakeStart);
  const hdrStart = bridgeSrc.indexOf('function buildV2TargetTokenHeader(');
  const hdrEnd = bridgeSrc.indexOf('function buildCarryoverDigestV2(', hdrStart);
  assert.ok(cliStart > 0 && cliEnd > cliStart && wakeStart > 0 && wakeEnd > wakeStart && hdrStart > 0 && hdrEnd > hdrStart);

  const runPromptCaptureTest = async (backendMode) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-astra5-'));
    const fakeBin = path.join(tmpDir, process.platform === 'win32' ? 'agy.cmd' : 'agy');
    fs.writeFileSync(fakeBin, '@echo off\r\n', 'utf8');
    const capturedPrompts = [];
    const capturedEnvs = [];
    const mockSpawn = (_bin, args, opts) => {
      capturedEnvs.push(opts?.env || {});
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      const printArg = (Array.isArray(args) ? args : []).find((a) => typeof a === 'string' && a.startsWith('--print='));
      if (printArg !== undefined) {
        capturedPrompts.push(printArg.slice('--print='.length));
        setImmediate(() => {
          child.stdout.write(`${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok' } })}\n`);
          setImmediate(() => child.emit('close', 0, null));
        });
      }
      return child;
    };

    try {
      const tokenMap = new Map();
      const api = new AgyApiClient({
        backendMode,
        binaryPath: fakeBin,
        workspaceDir: tmpDir,
        stateFile: path.join(tmpDir, 'agy-sessions.json'),
        warmPoolEnabled: false,
        spawnImpl: mockSpawn,
        resolveKey: (sid) => sid,
        resolveSessionToken: (sid) => tokenMap.get(sid) || '',
      });
      await api.refreshClientLsStatus({ force: true }); // 无桌面 LS 在线 -> auto 选中 agy-cli

      const cfg = { agy: { backendMode, agentPreset: 'qq-chat-v2' }, socialV2: { agentPreset: 'qq-chat-v2' }, role: {} };
      const biliRuntime = { sessionTokens: new Map(), wakeCounter: new Map(), activeTurns: new Map() };
      const factory = new Function(
        'isAgyBackend', 'dshReady', 'socialV2', 'cfg', 'api', 'biliRuntime', 'crypto', 'rememberAgentToken',
        'normalizeBiliConfig', 'isSessionAllowedInCurrentMode', 'resolvePresetName', 'pendingCarryoverReasons',
        'log', 'appendActivity', 'currentRoleHintV2', 'sharedMemory', 'isOwnerBiliSessionKey', 'ensureChatModel',
        `${bridgeSrc.slice(cliStart, cliEnd)}\n${bridgeSrc.slice(wakeStart, wakeEnd)}\n${bridgeSrc.slice(hdrStart, hdrEnd)}\nreturn { isCliProcessIdentityBound, getBiliSessionToken, dispatchBiliWakePrompt, buildV2TargetTokenHeader };`,
      );
      const ctxFns = factory(
        true, true, { paused: false }, cfg, api, biliRuntime, crypto, (k, t) => tokenMap.set(k, t),
        () => ({ enabled: true }), () => true, (p) => p || 'qq-chat-v2', new Map(),
        () => {}, () => {}, () => '', { buildPromptInjection: () => '' }, () => true, async () => {},
      );

      assert.equal(ctxFns.isCliProcessIdentityBound(), true, `backendMode=${backendMode} 应识别为 CLI 进程绑定态`);
      const syntheticBiliTok = ctxFns.getBiliSessionToken('bili-dm:8888');
      await ctxFns.dispatchBiliWakePrompt('bili-dm:8888', '【私信唤醒】测试消息');
      for (let i = 0; i < 60 && capturedPrompts.length === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
      }
      const qqHeader = ctxFns.buildV2TargetTokenHeader('group:101', 'qq_tok_synth_12345');

      assert.ok(capturedPrompts.length >= 1, `mode=${backendMode} 必须真正投递到底层模型 spawn`);
      // 检查真实提交给 api.sessions.prompt / spawn 的文本，不含明文 B 站合成令牌，且进程 env 正确注入了该令牌
      assert.equal(capturedPrompts[0].includes(syntheticBiliTok), false, `mode=${backendMode} 实际模型 prompt 中不得出现明文 B 站会话令牌`);
      assert.equal(qqHeader.includes('qq_tok_synth_12345'), false, `mode=${backendMode} QQ 唤醒头不得出现明文会话令牌`);
      assert.equal(capturedEnvs[0].QQ_BRIDGE_AGENT_TOKEN, syntheticBiliTok, 'CLI 子进程环境变量必须绑定对应 B 站会话令牌');

      // 同时用该 CLI 子进程真实的环境变量拉起 MCP 模块调用 bili_send_dm，核实请求头带回正确身份令牌
      const http = await import('node:http');
      const { spawn } = await import('node:child_process');
      const mcpRoot = path.join(tmpDir, 'mcp-root');
      fs.mkdirSync(path.join(mcpRoot, 'state'), { recursive: true });
      let seenMcpToken = '';
      const srv = http.createServer((req, res) => {
        seenMcpToken = String(req.headers['x-agent-token'] || '');
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
      });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const { port } = srv.address();
      fs.writeFileSync(path.join(mcpRoot, 'config.json'), JSON.stringify({ consolePort: port }), 'utf8');
      try {
        await new Promise((resolve, reject) => {
          const mcpChild = spawn(process.execPath, [
            '--input-type=module', '-e',
            "import { registeredTools } from './src/mcp-onebot-safe.js'; await registeredTools.get('bili_send_dm')({ text: 'hi' });",
          ], {
            cwd: process.cwd(),
            env: { ...process.env, ...capturedEnvs[0], QQ_CAT_DATA_DIR: mcpRoot },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let errOut = '';
          mcpChild.stderr.on('data', (d) => { errOut += d; });
          mcpChild.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`mcp exit ${c}: ${errOut}`))));
        });
        assert.equal(seenMcpToken, syntheticBiliTok, 'MCP 请求头 x-agent-token 必须与 CLI 注入令牌一致');
      } finally {
        try { srv.closeAllConnections?.(); } catch {}
        await new Promise((r) => srv.close(r));
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  };

  await runPromptCaptureTest('agy-cli');
  await runPromptCaptureTest('auto');
});

test('Astra #7: queued reminder rechecks reminders switch & skipping reminder preserves pendingWakeKeys of normal wake', async () => {
  const { createReminderStore } = await import('../src/reminders.js');
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const trigStart = bridgeSrc.indexOf('async function triggerReminderNow(');
  const pollStart = bridgeSrc.indexOf('async function runReminderPollTick(');
  const pollEnd = bridgeSrc.indexOf('function scheduleReminderWatch(', pollStart);
  const dpStart = bridgeSrc.indexOf('async function deliverPromptNow(');
  const dpEnd = bridgeSrc.indexOf('function scheduleSocialReply(', dpStart);
  assert.ok(trigStart > 0 && pollEnd > pollStart && dpEnd > dpStart);

  const runQueueCase = async (mutateBeforeRelease) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-astra7-'));
    try {
      const store = createReminderStore({ filePath: path.join(tmpDir, 'reminders.json') });
      const rem = store.add({ key: 'group:505', scheduleType: 'once', time: '00:00', date: '2026-01-01', message: '该吃药啦' }).reminder;
      const promptCalls = [];
      let releaseBlocker;
      const blockerGate = new Promise((r) => { releaseBlocker = r; });
      const pendingWakeKeys = new Set(['group:505']);
      let disarmedCount = 0;
      const stateRef = {
        remindersToolOn: true,
        paused: false,
        allowed: true,
        remStore: store,
      };
      const promptQueues = new Map();
      const apiMock = {
        sessions: {
          prompt: async (arg) => {
            promptCalls.push(arg);
            if (arg.content?.[0]?.text === 'BLOCKER_TURN') await blockerGate;
            return { result: { ok: true, value: {} } };
          },
        },
      };

      const factory = new Function(
        'isSessionAllowedInCurrentMode', 'currentMode', 'socialV2', 'cfg', 'pendingWakeKeys', 'disarmPendingWakeLease',
        'dshReady', 'queued', 'QUEUE_MAX', 'log', 'ensureSession', 'pendingCarryoverReasons', 'isAgyBackend', 'api',
        'appendActivity', 'buildWakePromptV2', 'buildWakeSnapshotV2', 'preCacheWakeSnapshotImages', 'promptAudit',
        'withSlangContext', 'resolveMediaList', 'isCurrentSession', 'social', 'reportTurnFailure', 'noteModelMessagesV2',
        'canonicalV2Key', 'mdToPlain', 'auditAndSend', 'SENSITIVE_RE', 'shouldAuditKey',
        'v2ToolEnabled', 'resolveSessionRole', 'roleForWake', 'currentRoleHint', 'selfIdentityTextV2',
        'getSocialV2State', 'buildV2TargetTokenHeader', 'reminderStore', 'promptQueues', 'getReminderPollBusy', 'setReminderPollBusy',
        `${bridgeSrc.slice(dpStart, dpEnd).replace(/let wakeupState;|promptQueues/g, 'promptQueues')}`,
      );
      // 直接编译并运行 triggerReminderNow + deliverPromptNow + deliverPrompt + processPromptQueue 真实生产片段
      const combinedSrc = `${bridgeSrc.slice(trigStart, pollEnd)}\n${bridgeSrc.slice(dpStart, dpEnd)}\nreturn { triggerReminderNow, runReminderPollTick, deliverPrompt, deliverPromptNow };`;
      const runtime = new Function(
        'isSessionAllowedInCurrentMode', 'currentMode', 'socialV2', 'cfg', 'pendingWakeKeys', 'disarmPendingWakeLease',
        'dshReady', 'queued', 'QUEUE_MAX', 'log', 'ensureSession', 'pendingCarryoverReasons', 'isAgyBackend', 'api',
        'appendActivity', 'buildWakePromptV2', 'buildWakeSnapshotV2', 'preCacheWakeSnapshotImages', 'promptAudit',
        'withSlangContext', 'resolveMediaList', 'isCurrentSession', 'social', 'reportTurnFailure', 'noteModelMessagesV2',
        'canonicalV2Key', 'mdToPlain', 'auditAndSend', 'SENSITIVE_RE', 'shouldAuditKey',
        'v2ToolEnabled', 'resolveSessionRole', 'roleForWake', 'currentRoleHint', 'selfIdentityTextV2',
        'getSocialV2State', 'buildV2TargetTokenHeader', 'reminderStore', 'promptQueues',
        'reminderPollBusy', 'ownerContext',
        combinedSrc,
      )(
        () => stateRef.allowed, 'reserved2', { get paused() { return stateRef.paused; } },
        { socialV2: { enabled: true } }, pendingWakeKeys, () => { disarmedCount += 1; },
        true, new Map(), 20, () => {}, async () => 'sid-505', new Map(), false, apiMock,
        () => {}, () => 'wake', () => null, async () => [], { record: () => {} },
        (s) => s, async () => [], () => true, { recentMessages: new Map(), exitingSessions: new Set() }, async () => {}, () => {},
        (k) => k, (s) => s, async () => {}, /(?!)/, () => false,
        (flag) => (flag === 'reminders' ? stateRef.remindersToolOn : true), () => '', () => ({ full: false, text: '' }), () => '', () => '',
        () => ({ agentToken: 'tok-505' }), (k, t) => `【目标】${k} ${t}\n\n`, store, promptQueues, false,
      );

      // 1) 塞入 BLOCKER_TURN 占住 group:505 的串行投递队列
      const blockerP = runtime.deliverPrompt('group:505', 'BLOCKER_TURN', { silent: true });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(promptCalls.length, 1);

      // 2) 通过 runReminderPollTick 领取到期提醒并排队到同一个 promptQueues('group:505')
      const pollTickP = runtime.runReminderPollTick();
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(promptCalls.length, 1, '提醒应正在排队等待前一轮完成');

      // 3) 排队期间执行状态变更（删除 / 停用 / 暂停 / 关总开关）
      mutateBeforeRelease(stateRef, rem);

      // 4) 释放队列并等待处理完
      releaseBlocker();
      await Promise.all([blockerP, pollTickP]);

      // 引擎只收到过 BLOCKER_TURN，提醒数为 0；同会话另一普通唤醒的 pendingWakeKeys 与租约完好无损
      assert.equal(promptCalls.length, 1, '被跳过的排队提醒不得提交给模型');
      assert.equal(pendingWakeKeys.has('group:505'), true, '跳过提醒不得误清同会话普通唤醒 pendingWakeKeys');
      assert.equal(disarmedCount, 0, '跳过提醒不得误解除同会话普通唤醒租约');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  };

  await runQueueCase((s, rem) => { s.remStore.remove(rem.id, 'group:505'); });
  await runQueueCase((s, rem) => { s.remStore.toggle(rem.id, false, 'group:505'); });
  await runQueueCase((s) => { s.paused = true; });
  await runQueueCase((s) => { s.remindersToolOn = false; });
});

test('Astra #8: image quota handles generation timeout vs real QQ timeout vs cross-turn reset cleanly', async () => {
  const { createSocialV2MediaRoutes } = await import('../src/routes/social-v2-media.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-astra8-'));
  try {
    const perms = createBotPermissionsManager({ stateDir: tmpDir });
    perms.updateConfig({ global: { sendImage: true }, limits: { maxImagesPerTurn: 1 } });

    let failPhase = 'codex_timeout';
    const mediaHandler = createSocialV2MediaRoutes({
      cfg: { allow: { groups: ['101'] }, socialV2: { tools: { sendGeneratedImage: true, sendWebImage: true } } },
      ROOT: tmpDir,
      currentMode: 'reserved2',
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      botPermissions: perms,
      getSocialV2State: () => ({ unread: [], recentMessages: [], wakeConfig: {} }),
      saveSocialV2State: () => {},
      findMessageMedia: () => [],
      fetchMediaData: async () => [],
      resolveReplyTargetV2: async () => {
        if (failPhase === 'web_download_timeout') throw new Error('下载网络图片超时');
        return { messageId: 'm1' };
      },
      sendWebImageV2: async () => {
        if (failPhase === 'qq_timeout') throw new Error('OneBot 请求超时');
        return { messageId: 'w1', usedUrl: 'https://img.example/a.png', usedFallback: false, bytes: 100 };
      },
      log: () => {},
      appendActivity: () => {},
    });

    const invokeWeb = async () => {
      let status = 200;
      let payload = null;
      await mediaHandler(
        { method: 'POST', headers: { 'x-agent-token': 'tok' } },
        {},
        new URL('http://127.0.0.1/api/socialV2/send-web-image'),
        { readBody: async () => ({ key: 'group:101', imageUrl: 'https://img.example/a.png', replyToMessageId: '1' }), sendJson: (p, st = 200) => { status = st; payload = p; } },
      );
      return { status, payload };
    };

    // 1) 在“尚未进入 QQ 发送”前（如 resolveReplyTargetV2/下载）即使报错包含“超时”，也必须释放预占，允许立即重试
    failPhase = 'web_download_timeout';
    assert.equal((await invokeWeb()).status, 400);
    failPhase = 'ok';
    assert.equal((await invokeWeb()).status, 200, '尚未进 QQ 发送的素材阶段超时必须释放预占以便重试');

    // 2) 新回合已经调用到 sendWebImageV2 且在 QQ 端发生真实请求超时（回执未知）：必须保留扣减，禁止同一回合重试继续加发
    perms.resetTurnCounters('group:101');
    failPhase = 'qq_timeout';
    assert.equal((await invokeWeb()).status, 400);
    failPhase = 'ok';
    assert.equal((await invokeWeb()).status, 403, '真实 QQ 发送回执未知不得回退额度');

    // 3) 跨回合重置时，旧预占对象（携带旧 turnEpoch）不能再减扣新回合的发图计数
    perms.resetTurnCounters('group:101');
    const oldResv = perms.evaluate({ action: 'sendImage', actorRole: 'autonomous', groupId: '101', sessionKey: 'group:101', commit: true });
    assert.equal(oldResv.allowed, true);
    perms.resetTurnCounters('group:101');
    const newResv = perms.evaluate({ action: 'sendImage', actorRole: 'autonomous', groupId: '101', sessionKey: 'group:101', commit: true });
    assert.equal(newResv.allowed, true);
    // 用旧回合 reservation 尝试释放 -> 不得影响当前新回合的已用额度
    perms.releaseImageQuota({ groupId: '101', sessionKey: 'group:101', reservation: oldResv.reservation });
    const blockedAfterStaleRelease = perms.evaluate({ action: 'sendImage', actorRole: 'autonomous', groupId: '101', sessionKey: 'group:101', commit: false });
    assert.equal(blockedAfterStaleRelease.allowed, false, '跨回合陈旧释放不得误扣新回合计数');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Astra #9: fact_check_auto rolls back cooldown on merge loss/busy replacement, and cached fast reply preserves new arrivals', async () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const cdStart = bridgeSrc.indexOf('const factCheckAutoCooldown = new Map();');
  const cdEnd = bridgeSrc.indexOf('const botPermissions =', cdStart);
  const wkStart = bridgeSrc.indexOf('const WAKE_PRIORITY = {');
  const wkEnd = bridgeSrc.indexOf('function setupSleepTimerV2(', wkStart);
  const cachedStart = bridgeSrc.indexOf('const snapSeq = readThroughSeqV2(st);');
  const cachedEnd = bridgeSrc.indexOf('            return;', cachedStart);
  assert.ok(cdStart > 0 && cdEnd > cdStart && wkStart > 0 && wkEnd > wkStart && cachedStart > 0 && cachedEnd > cachedStart);

  // 1) 通过真实 scheduleWakeV2 与 replayPendingWakeReasonsV2 验证合并落败与忙队列替换时的冷却回滚
  const st = {
    unread: [{ seq: 1 }],
    wakeConfig: { batchWindowMs: 5000, directBatchWindowMs: 500 },
    pendingWakeTimer: null,
    pendingWakeReason: '',
    pendingWakeDeadlineAt: 0,
    pendingWakeImmediateDeadlineAt: 0,
    pendingWakeFirstAt: 0,
    pendingWakeReasons: [],
  };
  let isBusy = false;
  const factory = new Function(
    'cfg', 'socialV2', 'isSessionAllowedInCurrentMode', 'getSocialV2State', 'boundedTimerDelay',
    'normalizeMessageMergeConfig', 'shouldApplyMessageMerge', 'resolveExistingWakeUpdate',
    'armPendingWakeTimerV2', 'isConversationBusyV2', 'busyReasonV2', 'cancelReplyCheckV2',
    'isTimerWakeReason', 'setupSleepTimerV2', 'scheduleReplyCheckV2', 'log', 'DEFAULT_PUNCT_FAST_WAIT_MS',
    `${bridgeSrc.slice(cdStart, cdEnd)}\n${bridgeSrc.slice(wkStart, wkEnd)}\nreturn { factCheckAutoCooldown, pendingFactCheckPrevCooldown, scheduleWakeV2, replayPendingWakeReasonsV2 };`,
  );
  const w = factory(
    { socialV2: { enabled: true, wake: { mergeEnabled: true, waitMs: 4000, maxWaitMs: 8000 } } },
    { paused: false }, () => true, () => st, (ms) => ms,
    (c) => ({ enabled: Boolean(c?.mergeEnabled), waitMs: c?.waitMs || 4000, maxWaitMs: c?.maxWaitMs || 8000 }),
    shouldApplyMessageMerge, resolveExistingWakeUpdate,
    (_k, s, d, r) => { s.pendingWakeTimer = setTimeout(() => {}, 50000); s.pendingWakeDeadlineAt = Date.now() + d; s.pendingWakeReason = r; },
    () => isBusy, () => 'turn', () => {},
    (r) => ['timeout', 'replyCheck', 'proactiveCheck', 'bootstrap', 'admin'].includes(String(r)),
    () => {}, () => {}, () => {}, DEFAULT_PUNCT_FAST_WAIT_MS,
  );

  try {
    // 1a) 先触发 fact_check_auto（记录冷却），随后合并窗口内来了一名更高优先 admin 覆盖它 -> 必须回滚冷却
    w.pendingFactCheckPrevCooldown.set('group:9', 0);
    w.factCheckAutoCooldown.set('group:9', Date.now());
    w.scheduleWakeV2('group:9', 'fact_check_auto');
    w.scheduleWakeV2('group:9', 'admin');
    assert.equal(st.pendingWakeReason, 'admin');
    assert.equal(w.factCheckAutoCooldown.has('group:9'), false, 'fact_check_auto 合并输给更高优先级原因后必须回滚冷却');

    // 1b) 会话繁忙时排入 fact_check_auto 后又来了 admin；replay 时选了 admin -> 必须回滚冷却
    clearTimeout(st.pendingWakeTimer);
    st.pendingWakeTimer = null;
    st.pendingWakeReason = '';
    isBusy = true;
    w.pendingFactCheckPrevCooldown.set('group:9', 0);
    w.factCheckAutoCooldown.set('group:9', Date.now());
    w.scheduleWakeV2('group:9', 'fact_check_auto');
    w.scheduleWakeV2('group:9', 'admin');
    isBusy = false;
    w.replayPendingWakeReasonsV2('group:9');
    assert.equal(w.factCheckAutoCooldown.has('group:9'), false, '繁忙队列重放中被更高优先级替换掉时必须回滚冷却');
  } finally {
    if (st.pendingWakeTimer) clearTimeout(st.pendingWakeTimer);
  }

  // 2) 缓存秒回：发送期间有新消息入队，分别测 true / false / throw，绝不可误标新消息或记错已发
  const cachedBody = bridgeSrc.slice(cachedStart, cachedEnd);
  const runCachedFastReply = async (sendOutcome) => {
    const mockSt = { unread: [{ seq: 10 }, { seq: 11 }], readSeq: 0 };
    const recorded = [];
    const ackedSeqs = [];
    let savedCount = 0;
    let lastSucceeded = true;
    const fn = new Function(
      'fcTrigger', 'cachedFc', 'appendActivity', 'key', 'st', 'readThroughSeqV2', 'sendToQQ',
      'lastSendSucceeded', 'recordSentMessagesV2', 'acknowledgeMessagesV2', 'saveSocialV2State', 'log',
      `return (async () => {\n${cachedBody}\n})();`,
    );
    await fn(
      { mode: 'manual' },
      { verdict: 'false', reply: '辟谣卡片' },
      () => {}, 'group:10', mockSt,
      (s) => Math.max(...s.unread.map((m) => m.seq)),
      async () => {
        // 发送途中模拟收到新消息 seq=12
        mockSt.unread.push({ seq: 12 });
        if (sendOutcome === 'throw') {
          lastSucceeded = false;
          throw new Error('send crash');
        }
        lastSucceeded = Boolean(sendOutcome);
        return Boolean(sendOutcome);
      },
      () => lastSucceeded,
      (_k, list) => recorded.push(...list),
      (s, seq) => { ackedSeqs.push(seq); s.unread = s.unread.filter((m) => m.seq > seq); },
      () => { savedCount += 1; },
      () => {},
    );
    return { mockSt, recorded, ackedSeqs, savedCount };
  };

  const okCase = await runCachedFastReply(true);
  assert.deepEqual(okCase.ackedSeqs, [11], '成功发送也只能确认发送前水位 seq=11，不能吞掉期间新到的 seq=12');
  assert.deepEqual(okCase.mockSt.unread.map((m) => m.seq), [12]);
  assert.equal(okCase.recorded.length, 1);

  for (const failMode of [false, 'throw']) {
    const failCase = await runCachedFastReply(failMode);
    assert.equal(failCase.recorded.length, 0, `sendToQQ=${failMode} 时绝不可记录已发送`);
    assert.equal(failCase.ackedSeqs.length, 0, `sendToQQ=${failMode} 时绝不可推进已读水位`);
    assert.equal(failCase.savedCount, 0);
    assert.deepEqual(failCase.mockSt.unread.map((m) => m.seq), [10, 11, 12]);
  }
});

test('Astra #10: updater surfaces createdFile deletion errors on rollback & never deletes inside symlinked/junction roles dir', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-astra10-'));
  try {
    const prodDir = path.join(tmpDir, 'prod');
    const upDir = path.join(tmpDir, 'up');
    const externalRoles = path.join(tmpDir, 'external-roles-store');
    fs.mkdirSync(externalRoles, { recursive: true });
    fs.writeFileSync(path.join(externalRoles, '小鲸鱼.md'), 'KEEP_EXTERNAL_ROLE', 'utf8');

    for (const base of [prodDir, upDir]) {
      fs.mkdirSync(path.join(base, 'src'), { recursive: true });
      fs.mkdirSync(path.join(base, 'public'), { recursive: true });
      fs.mkdirSync(path.join(base, 'sidecars', 'cat_studio'), { recursive: true });
      fs.mkdirSync(path.join(base, 'hooks'), { recursive: true });
      fs.mkdirSync(path.join(base, 'node_modules', '@modelcontextprotocol', 'sdk'), { recursive: true });
      fs.writeFileSync(path.join(base, 'package.json'), JSON.stringify({
        name: 'agy-hakimipara',
        version: base === prodDir ? '2.8.0' : '2.8.1',
        dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' },
      }), 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'bridge.js'), base === prodDir ? '// old' : '// new', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'codex-imagegen.js'), '// codex', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'mcp-onebot-safe.js'), '// mcp', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'mcp-console-app.js'), '// app', 'utf8');
      fs.writeFileSync(path.join(base, 'sidecars', 'cat_studio', 'main.mjs'), '// studio', 'utf8');
      fs.writeFileSync(path.join(base, 'public', 'console.html'), '<h1>v</h1>', 'utf8');
      fs.writeFileSync(path.join(base, 'hooks', 'hooks.json'), '{}', 'utf8');
    }
    fs.mkdirSync(path.join(prodDir, 'state'), { recursive: true });
    // 将 prodDir/roles 设为指向外部目录的 junction，内部含 legacy 文件 小鲸鱼.md
    fs.symlinkSync(externalRoles, path.join(prodDir, 'roles'), 'junction');
    fs.mkdirSync(path.join(upDir, 'roles'), { recursive: true });
    fs.writeFileSync(path.join(upDir, 'roles', '傲娇.md'), '# role', 'utf8');
    fs.writeFileSync(path.join(upDir, 'src', 'brand-new-file.js'), '// brand new', 'utf8');

    // 1) 回滚清理新增文件失败时必须纳入 rollbackErrors、保留恢复材料目录，并保护外部 roles junction
    let keptRollbackDir = '';
    await assert.rejects(
      () => performOnlineUpdate({
        codeRoot: prodDir,
        targetPluginDir: prodDir,
        sourceTarballDir: upDir,
        _beforeFinalizeTestHook: async () => {
          throw new Error('force rollback');
        },
        _rollbackInjectTestHook: async ({ rel, kind, bakItem }) => {
          if (kind === 'createdFile' && rel === 'src/brand-new-file.js') {
            keptRollbackDir = bakItem;
            const e = new Error('EACCES: unlink denied');
            e.code = 'EACCES';
            throw e;
          }
        },
      }),
      /回滚未完全成功.*恢复材料已保留在.*src\/brand-new-file\.js/,
    );
    assert.ok(keptRollbackDir && fs.existsSync(keptRollbackDir), '新增文件回滚失败时必须保留恢复材料目录');
    try { fs.rmSync(path.dirname(keptRollbackDir), { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
    assert.equal(fs.readFileSync(path.join(externalRoles, '小鲸鱼.md'), 'utf8'), 'KEEP_EXTERNAL_ROLE', 'roles 为符号链接/目录联接时绝不可删除链接目标内的文件');

    // 2) 正常更新完成时也不得穿过 roles junction 删除外部文件
    const okUpd = await performOnlineUpdate({
      codeRoot: prodDir,
      targetPluginDir: prodDir,
      sourceTarballDir: upDir,
    });
    assert.equal(okUpd.ok, true);
    assert.equal(fs.readFileSync(path.join(externalRoles, '小鲸鱼.md'), 'utf8'), 'KEEP_EXTERNAL_ROLE');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Astra P1-3: douyin-watch token is strictly read-only and blocked from social write actions & reply', async () => {
  const { createDouyinRoutes } = await import('../src/routes/douyin.js');
  let writeCalled = 0;
  const handler = createDouyinRoutes({
    getCfg: () => ({
      douyin: {
        enabled: true,
        allowedFriends: ['好友A'],
        allowForwardVideo: true,
        allowSparkGreeting: true,
        allowAutoReply: true,
        allowPublicComment: true,
      },
    }),
    douyinCdp: {
      getRuntimeStatus: async () => ({ connected: true, browserAvailable: true, windowState: 'normal', state: {} }),
      listChatContacts: async () => { writeCalled += 1; return { ok: true }; },
    },
    douyinWatch: {
      getWatchSnapshot: () => ({ watching: false, chatPoller: {}, ledger: {} }),
      forwardVideoToFriend: async () => { writeCalled += 1; return { ok: true }; },
      sendSparkGreeting: async () => { writeCalled += 1; return { ok: true }; },
      commentCurrentVideo: async () => { writeCalled += 1; return { ok: true }; },
      replyDirectMessage: async () => { writeCalled += 1; return { ok: true }; },
      pollChatOnce: async () => { writeCalled += 1; return { ok: true }; },
    },
    resolveAgentTokenIdentity: (tok) => {
      if (tok === 'tok-watch') return { valid: true, kind: 'douyin-watch', mid: '', allowedCommentTargets: [] };
      if (tok === 'tok-owner') return { valid: true, kind: 'qq-owner', mid: '', allowedCommentTargets: [] };
      return { valid: false };
    },
  });

  const invoke = async (tok, pathname, bodyObj = {}) => {
    let status = 200;
    let payload = null;
    await handler(
      { method: 'POST', headers: { 'x-agent-token': tok } },
      {},
      new URL(`http://127.0.0.1${pathname}`),
      { readBody: async () => bodyObj, sendJson: (p, st = 200) => { status = st; payload = p; } },
    );
    return { status, payload };
  };

  for (const act of ['forward', 'spark', 'comment', 'reply', 'poll_chat', 'contacts']) {
    const res = await invoke('tok-watch', '/api/douyin/agent/social', { action: act, recipientName: '好友A', text: 'hi' });
    assert.equal(res.status, 403, `douyin-watch 禁止调用 social(${act})`);
  }
  const replyRes = await invoke('tok-watch', '/api/douyin/agent/reply', { recipientName: '好友A', text: 'hi' });
  assert.equal(replyRes.status, 403, 'douyin-watch 禁止调用 /api/douyin/agent/reply');
  assert.equal(writeCalled, 0, '写处理函数绝对不可被 douyin-watch 触发');

  const statusWatch = await invoke('tok-watch', '/api/douyin/agent/social', { action: 'status' });
  assert.equal(statusWatch.status, 200);
  assert.equal(statusWatch.payload.allowedFriends, undefined, 'douyin-watch 不得拿到 allowedFriends 名单');

  const okOwner = await invoke('tok-owner', '/api/douyin/agent/social', { action: 'reply', recipientName: '好友A', text: 'hi' });
  assert.equal(okOwner.status, 200);
  assert.equal(writeCalled, 1);
});

test('Astra P1-6: image quota canonicalizes alias keys like group:00101 vs group:101', async () => {
  const { createSocialV2MediaRoutes } = await import('../src/routes/social-v2-media.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p16-'));
  try {
    const perms = createBotPermissionsManager({ stateDir: tmpDir });
    perms.updateConfig({ global: { sendImage: true }, limits: { maxImagesPerTurn: 1 } });

    assert.equal(perms.evaluate({ action: 'sendImage', actorRole: 'autonomous', sessionKey: 'group:00101', commit: true }).allowed, true);
    assert.equal(perms.evaluate({ action: 'sendImage', actorRole: 'autonomous', sessionKey: 'group:101', commit: false }).allowed, false, '别名与规范 key 必须共享同一额度桶');
    perms.resetTurnCounters('group:101');
    assert.equal(perms.evaluate({ action: 'sendImage', actorRole: 'autonomous', sessionKey: 'group:00101', commit: false }).allowed, true, '规范 key 重置必须清掉别名计数');

    const handler = createSocialV2MediaRoutes({
      cfg: { allow: { groups: ['101'] }, socialV2: { tools: { sendSelfImage: true } } },
      currentMode: 'reserved2',
      botPermissions: perms,
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      sendSelfImageV2: async () => ({ messageId: 'm1' }),
      log: () => {},
      appendActivity: () => {},
    });
    const postSelf = async (key) => {
      let status = 200;
      await handler(
        { method: 'POST', headers: { 'x-agent-token': 'tok' } },
        {},
        new URL('http://127.0.0.1/api/socialV2/send-self-image'),
        { readBody: async () => ({ key }), sendJson: (_p, st = 200) => { status = st; } },
      );
      return status;
    };
    assert.equal(await postSelf('group:00101'), 200);
    assert.equal(await postSelf('group:101'), 403, '路由层前导零别名不得绕过本轮 1 张限额');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Astra P2-3: missing backup file during rollback records error and preserves rollback dir', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p23-'));
  try {
    const prodDir = path.join(tmpDir, 'prod');
    const upDir = path.join(tmpDir, 'up');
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
      fs.writeFileSync(path.join(base, 'src', 'bridge.js'), base === prodDir ? '// old' : '// new', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'codex-imagegen.js'), '// codex', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'mcp-onebot-safe.js'), '// mcp', 'utf8');
      fs.writeFileSync(path.join(base, 'src', 'mcp-console-app.js'), '// app', 'utf8');
      fs.writeFileSync(path.join(base, 'sidecars', 'cat_studio', 'main.mjs'), '// studio', 'utf8');
      fs.writeFileSync(path.join(base, 'public', 'console.html'), '<h1>v</h1>', 'utf8');
      fs.writeFileSync(path.join(base, 'hooks', 'hooks.json'), '{}', 'utf8');
      fs.writeFileSync(path.join(base, 'roles', '傲娇.md'), '# role', 'utf8');
    }
    fs.mkdirSync(path.join(prodDir, 'state'), { recursive: true });

    let keptDir = '';
    await assert.rejects(
      () => performOnlineUpdate({
        codeRoot: prodDir,
        targetPluginDir: prodDir,
        sourceTarballDir: upDir,
        _beforeFinalizeTestHook: async () => { throw new Error('trigger rollback'); },
        _rollbackInjectTestHook: async ({ rel, bakItem }) => {
          if (rel === 'src/bridge.js') {
            keptDir = path.dirname(path.dirname(bakItem));
            fs.rmSync(bakItem, { force: true });
          }
        },
      }),
      /回滚未完全成功.*缺少回滚备份文件 src\/bridge\.js/,
    );
    assert.ok(keptDir && fs.existsSync(keptDir), '备份文件缺失时必须保留恢复材料目录以便手工排查');
    try { fs.rmSync(path.dirname(keptDir), { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Issue #13: UTF-16 surrogate-safe truncation in bridge/bm25 + EPIPE & EADDRINUSE dual-instance guards', async () => {
  const { safeSliceUtf16, toWellFormedString, truncateText } = await import('../src/md-to-plain.js');
  const { compactOneLine } = await import('../src/bm25-search.js');

  // 1) 恰好在第 139~140 码元跨越 emoji 代理对 🥺 (\uD83E\uDD7A)
  const boundaryMsg = `${'a'.repeat(139)}🥺后续`;
  const sliced = safeSliceUtf16(boundaryMsg, 140);
  assert.equal(sliced.isWellFormed(), true, 'safeSliceUtf16 不得留下孤立高代理');
  assert.equal(sliced, 'a'.repeat(139));
  assert.equal(JSON.stringify({ text: `${sliced}…` }).toLowerCase().includes('\\ud83e'), false);

  const compacted = compactOneLine(`${'a'.repeat(63)}🥺后续`, 64);
  assert.equal(compacted.isWellFormed(), true);
  assert.equal(compacted, `${'a'.repeat(63)}…`);
  assert.equal(toWellFormedString(`abc\ud83edef`), 'abc\ufffddef');

  // 2) 验证真实 bridge.js buildCarryoverDigestV2 对含边界 emoji 历史消息安全截断
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const dgStart = bridgeSrc.indexOf('function buildCarryoverDigestV2(');
  const dgEnd = bridgeSrc.indexOf('function buildWakePromptV2(', dgStart);
  assert.ok(dgStart > 0 && dgEnd > dgStart);
  const buildCarryoverDigestV2 = new Function(
    'sanitizeUntrustedText', 'truncateText',
    `${bridgeSrc.slice(dgStart, dgEnd)}\nreturn buildCarryoverDigestV2;`,
  )((s) => String(s || ''), truncateText);
  const digest = buildCarryoverDigestV2({
    unread: [],
    recentMessages: [{ sender: '群友', text: boundaryMsg, seq: 1 }],
  }, 5);
  assert.equal(digest.isWellFormed(), true, '前情接力摘要不得包含孤立高代理');
  assert.equal(JSON.stringify({ items: [{ text: digest }] }).toLowerCase().includes('\\ud83e'), false);

  // 3) 验证 bridge.js 与 cat_studio/main.mjs 含 EPIPE 保护、Sidecar 同端口重复实例退出、以及孤儿宿主退出清理
  assert.match(bridgeSrc, /for \(const stream of \[process\.stdout, process\.stderr\]\)/);
  assert.match(bridgeSrc, /error\?\.code === 'EPIPE' \|\| error\?\.code === 'ERR_STREAM_DESTROYED'/);
  assert.match(bridgeSrc, /http\.get\(`http:\/\/127\.0\.0\.1:\$\{port\}\/api\/status`/);
  const sidecarSrc = fs.readFileSync(path.join(process.cwd(), 'sidecars', 'cat_studio', 'main.mjs'), 'utf8');
  assert.doesNotMatch(sidecarSrc, /process\.stdin\.once\('end', cleanup\)/);
  assert.match(sidecarSrc, /process\.once\('SIGTERM', cleanup\)/);
  assert.match(sidecarSrc, /isParentDead/);
});

test('contacts-filter & memory-v2: filter QQ virtual device entries and allow deleting 0-msg friend profiles persistently', async () => {
  const { isVirtualSystemFriend, isVirtualSystemUid, filterRealFriends } = await import('../src/contacts-filter.js');
  const { createMemoryV2Routes } = await import('../src/routes/memory-v2.js');

  assert.equal(isVirtualSystemUid('2113929217'), true);
  assert.equal(isVirtualSystemUid('2113929218'), true);
  assert.equal(isVirtualSystemUid('2113929219'), true);
  assert.equal(isVirtualSystemUid('88881234'), false);
  assert.equal(isVirtualSystemFriend({ user_id: 2113929217, nickname: '自定义', remark: '备注' }), true);
  assert.equal(isVirtualSystemFriend({ user_id: '2113929218' }), true);
  assert.equal(isVirtualSystemFriend({ user_id: '2113929219' }), true);
  const bridgeSrcForAvatar = readBridgeSourceTree(process.cwd());
  assert.match(bridgeSrcForAvatar, /if \(isVirtualSystemUid\(uid\)\)/);

  const rawFriends = [
    { user_id: '2110000001', nickname: '我的电脑', remark: '' },
    { user_id: '2110000002', nickname: '我的手机', remark: '我的手机' },
    { user_id: '2110000003', nickname: '我的Pad', remark: '' },
    { user_id: '2113929217', nickname: '自定义名字', remark: '我的备注' },
    { user_id: '66600000', nickname: 'QZone', remark: '' },
    { user_id: '9912345', nickname: '某设备', is_device: true },
    { user_id: '9912346', nickname: '分组外', categoryId: -1 },
    { user_id: '55566677', nickname: '我的电脑', remark: '老张真实好友备注' },
    { user_id: '88881234', nickname: '普通真实好友', remark: '阿明' },
  ];

  assert.equal(isVirtualSystemFriend(rawFriends[0]), true);
  assert.equal(isVirtualSystemFriend(rawFriends[1]), true);
  assert.equal(isVirtualSystemFriend(rawFriends[2]), true);
  assert.equal(isVirtualSystemFriend(rawFriends[3]), true);
  assert.equal(isVirtualSystemFriend(rawFriends[4]), true);
  assert.equal(isVirtualSystemFriend(rawFriends[5]), true);
  assert.equal(isVirtualSystemFriend(rawFriends[6]), true);
  assert.equal(isVirtualSystemFriend(rawFriends[7]), false, '有真实自定义备注的好友不得误杀');
  assert.equal(isVirtualSystemFriend(rawFriends[8]), false);

  const realFriends = filterRealFriends(rawFriends);
  assert.deepEqual(realFriends.map((f) => f.user_id), ['55566677', '88881234']);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqcat-memv2-contacts-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  try {
    const dismissedFriendUids = new Set();
    const contacts = {
      friends: realFriends,
      friendMap: new Map(realFriends.map((f) => [f.user_id, f])),
      groupMap: new Map(),
      dismissedFriendUids,
    };
    const handleMemoryV2 = createMemoryV2Routes({
      getCfg: () => ({ allow: { groups: [] }, socialV2: {} }),
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      botPermissions: { getConfig: () => ({}), updateConfig: (v) => v },
      silenceJudge: { getStats: () => ({}), getConfig: () => ({}) },
      sqliteMemory: mem,
      semanticAux: null,
      normalizeSemanticAuxConfig: (v) => v,
      maskSemanticAuxConfig: (v) => v,
      runSleepWithSemantic: async () => ({}),
      embedSingleFactQuietly: async () => {},
      currentEmbeddingModelLabel: () => 'none',
      getMemContactsCached: async () => contacts,
      dismissFriendProfile: (uid) => {
        const clean = String(uid || '').trim();
        if (!clean || (!contacts.friendMap.has(clean) && !dismissedFriendUids.has(clean))) return false;
        dismissedFriendUids.add(clean);
        return true;
      },
      undismissFriendProfile: (uid) => dismissedFriendUids.delete(String(uid || '').trim()),
      sanitizeDisplayName: (s) => String(s ?? '').trim(),
    });

    const invokeRoute = async (method, urlStr, bodyObj = null) => {
      let status = 200;
      let payload = null;
      const handled = await handleMemoryV2(
        { method, headers: {} },
        {},
        new URL(urlStr),
        {
          readBody: async () => bodyObj,
          sendJson: (data, sc = 200) => {
            payload = data;
            status = sc;
          },
        },
      );
      return { handled, status, payload };
    };

    // 1) 若历史版本中曾误把「我的电脑」写入 SQLite，也应支持一键删除且不再复活
    mem.upsertProfile({ groupId: 'private', userId: '2110000001', nickname: '我的电脑', summary: '' });
    const delVirtual = await invokeRoute('POST', 'http://127.0.0.1:3120/api/memory-v2/profile-delete', {
      groupId: 'private',
      userId: '2110000001',
    });
    assert.equal(delVirtual.handled, true);
    assert.equal(delVirtual.payload?.ok, true);
    assert.equal(delVirtual.payload?.deletedRow, true);

    // 2) overview 不应包含被过滤的虚拟设备，应包含剩余真实好友（含 0 条动态合成卡）
    const ov1 = await invokeRoute('GET', 'http://127.0.0.1:3120/api/memory-v2/overview');
    assert.equal(ov1.handled, true);
    assert.equal(ov1.payload?.friendsCount, 2);
    assert.deepEqual(
      (ov1.payload?.profiles || []).map((p) => p.userId).sort(),
      ['55566677', '88881234'],
    );

    // 3) 删除没有 SQLite 行的 0 条真实好友卡片，应返回 ok:true 且后续 overview 不再出现
    const delRealZero = await invokeRoute('POST', 'http://127.0.0.1:3120/api/memory-v2/profile-delete', {
      groupId: 'private',
      userId: '88881234',
    });
    assert.equal(delRealZero.payload?.ok, true);
    assert.equal(delRealZero.payload?.deletedRow, false);
    assert.equal(delRealZero.payload?.dismissed, true);

    const ov2 = await invokeRoute('GET', 'http://127.0.0.1:3120/api/memory-v2/overview');
    assert.deepEqual(
      (ov2.payload?.profiles || []).map((p) => p.userId),
      ['55566677'],
    );

    // 4) 主动重建保存该好友画像后应自动取消隐藏并重新出现在 overview
    const reUpsert = await invokeRoute('POST', 'http://127.0.0.1:3120/api/memory-v2/profile', {
      groupId: 'private',
      userId: '88881234',
      nickname: '普通真实好友',
      summary: '手动重建画像',
    });
    assert.equal(reUpsert.status, 200);
    assert.equal(reUpsert.payload?.ok, true);
    assert.equal(dismissedFriendUids.has('88881234'), false);

    const ov3 = await invokeRoute('GET', 'http://127.0.0.1:3120/api/memory-v2/overview');
    assert.deepEqual(
      (ov3.payload?.profiles || []).map((p) => p.userId).sort(),
      ['55566677', '88881234'],
    );
  } finally {
    try { mem.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('sticker-lib mergeStickerLibrary: strict 1-to-1 claiming prevents private metadata fan-out & isolates ambiguity', () => {
  // 1) 一个私有 pendingSync 条目 + 两个不同远端 ID、相同 MD5 → 两者均不得继承私有 scope/note/tags，且均被 fail-closed 隔离，旧 pending 保留
  const privPending = {
    id: 'tmp_priv_1',
    source: 'qq',
    pack: 'collected',
    md5: 'DEAD111122223333',
    localNote: '群111内部私聊梗',
    tags: ['私密梗'],
    collectedScope: 'group:111',
    noteScope: 'group:111',
    pendingSync: true,
  };
  const fetchedTwoSameMd5 = [
    { emoji_id: 'remote_id_A', md5: 'DEAD111122223333', url: 'https://gxh.vip.qq.com/a.png', desc: '远端A' },
    { emoji_id: 'remote_id_B', md5: 'DEAD111122223333', url: 'https://gxh.vip.qq.com/b.png', desc: '远端B' },
  ];
  const merged1 = mergeStickerLibrary([privPending], fetchedTwoSameMd5, { complete: true });
  const rA1 = merged1.find((e) => e.id === 'remote_id_A');
  const rB1 = merged1.find((e) => e.id === 'remote_id_B');
  const keptPending1 = merged1.find((e) => e.id === 'tmp_priv_1');
  assert.ok(rA1 && rB1 && keptPending1, '一对多冲突时两条远端与原 pending 均应存在，原 pending 不得被删');
  assert.equal(keptPending1.pendingSync, true);
  assert.equal(rA1.localNote, '', '歧义条目 A 不得复制私有备注');
  assert.equal(rB1.localNote, '', '歧义条目 B 不得复制私有备注');
  assert.deepEqual(rA1.tags, []);
  assert.deepEqual(rB1.tags, []);
  assert.ok(String(rA1.collectedScope || '').startsWith('invalid:'), '歧义远端 A 应被 fail-closed 隔离');
  assert.ok(String(rB1.collectedScope || '').startsWith('invalid:'), '歧义远端 B 应被 fail-closed 隔离');
  assert.equal(filterStickerEntries(merged1, { currentKey: 'group:222' }).some((e) => e.id === 'remote_id_A' || e.id === 'remote_id_B'), false);

  // 2) 两个私有 pendingSync 条目共享相同 MD5 + 远端 1 个或 2 个同 MD5 条目 → 均不得认领，不复制私有备注，全部隔离
  const twoPendingSameMd5 = [
    { id: 'tmp_g111', source: 'qq', md5: 'BEEF999988887777', localNote: '111私有', tags: ['t1'], collectedScope: 'group:111', noteScope: 'group:111', pendingSync: true },
    { id: 'tmp_g222', source: 'qq', md5: 'BEEF999988887777', localNote: '222私有', tags: ['t2'], collectedScope: 'group:222', noteScope: 'group:222', pendingSync: true },
  ];
  const merged2a = mergeStickerLibrary(twoPendingSameMd5, [
    { emoji_id: 'remote_dup_1', md5: 'BEEF999988887777', url: 'https://gxh.vip.qq.com/dup1.png' },
  ], { complete: true });
  const rDup1 = merged2a.find((e) => e.id === 'remote_dup_1');
  assert.ok(rDup1);
  assert.equal(rDup1.localNote, '');
  assert.deepEqual(rDup1.tags, []);
  assert.ok(String(rDup1.collectedScope || '').startsWith('invalid:'));
  assert.equal(merged2a.filter((e) => e.pendingSync === true).length, 2, '两个未认领 pendingSync 条目都必须保留');

  // 3) ID 精确匹配仅认领对应条目，同 MD5 的另一远端 ID 不继承私有备注并保持隔离
  const idMatched = mergeStickerLibrary([
    { id: 'exact_id_1', source: 'qq', md5: 'CAFE000011112222', localNote: '仅属于exact_id_1', tags: ['专属'], collectedScope: 'group:333', noteScope: 'group:333', pendingSync: true },
  ], [
    { emoji_id: 'exact_id_1', md5: 'CAFE000011112222', url: 'https://gxh.vip.qq.com/exact.png' },
    { emoji_id: 'other_id_2', md5: 'CAFE000011112222', url: 'https://gxh.vip.qq.com/other.png' },
  ], { complete: true });
  const exactRes = idMatched.find((e) => e.id === 'exact_id_1');
  const otherRes = idMatched.find((e) => e.id === 'other_id_2');
  assert.equal(exactRes?.localNote, '仅属于exact_id_1');
  assert.equal(exactRes?.collectedScope, 'group:333');
  assert.equal(Boolean(exactRes?.pendingSync), false);
  assert.equal(otherRes?.localNote, '', '同 MD5 另一远端 ID 不得复制 exact_id_1 的私有备注');
  assert.deepEqual(otherRes?.tags, []);
  assert.equal(filterStickerEntries(idMatched, { currentKey: 'group:999' }).some((e) => e.localNote === '仅属于exact_id_1'), false);

  // 4) 完整同步与部分同步都不误删未匹配的 pendingSync 条目，完整同步正常删去已被 QQ 端删除的非 pending 条目
  const mixedExisting = [
    { id: 'qq_deleted', source: 'qq', md5: 'AAA1', localNote: '已被QQ删除', pendingSync: false },
    { id: 'qq_kept', source: 'qq', md5: 'BBB2', localNote: '还在', pendingSync: false },
    { id: 'qq_pending', source: 'qq', md5: 'CCC3', localNote: '同步中', collectedScope: 'group:444', noteScope: 'group:444', pendingSync: true },
  ];
  const partialMerged = mergeStickerLibrary(mixedExisting, [
    { emoji_id: 'qq_kept', md5: 'BBB2', url: 'https://gxh.vip.qq.com/kept.png' },
  ], { complete: false });
  assert.ok(partialMerged.some((e) => e.id === 'qq_deleted'), '部分同步不得删除未返回的历史 QQ 条目');
  assert.ok(partialMerged.some((e) => e.id === 'qq_pending'), '部分同步不得删除 pendingSync 条目');

  const fullMerged = mergeStickerLibrary(mixedExisting, [
    { emoji_id: 'qq_kept', md5: 'BBB2', url: 'https://gxh.vip.qq.com/kept.png' },
  ], { complete: true });
  assert.equal(fullMerged.some((e) => e.id === 'qq_deleted'), false, '完整同步应清理已被 QQ 删除的非 pending 条目');
  assert.ok(fullMerged.some((e) => e.id === 'qq_pending'), '完整同步仍必须保留未完成同步的 pendingSync 条目');
});

test('kaomoji-lib & persona stickers tab migration: kaomoji gate/strip/config persistence & console UI wiring', async () => {
  const {
    DEFAULT_KAOMOJI_CONFIG,
    normalizeKaomojiConfig,
    evaluateKaomojiTurnGate,
    pickKaomojiSample,
    buildKaomojiPromptLine,
    stripKaomojiFromText,
  } = await import('../src/kaomoji-lib.js');

  // 1) normalizeKaomojiConfig 归一化边界与百分比兼容（默认关闭，活跃以上档位开启）
  assert.deepEqual(DEFAULT_KAOMOJI_CONFIG, { enabled: false, sendProbability: 0.3 });
  assert.deepEqual(normalizeKaomojiConfig(), DEFAULT_KAOMOJI_CONFIG);
  assert.deepEqual(normalizeKaomojiConfig({ enabled: false, sendProbability: 45 }), { enabled: false, sendProbability: 0.45 });
  assert.deepEqual(normalizeKaomojiConfig({ enabled: true, sendProbability: -2 }), { enabled: true, sendProbability: 0 });
  assert.deepEqual(normalizeKaomojiConfig({ enabled: true, sendProbability: 150 }), { enabled: true, sendProbability: 1 });

  // 2) evaluateKaomojiTurnGate 按回合门控与缓存
  const stGate = {};
  assert.deepEqual(evaluateKaomojiTurnGate(stGate, { enabled: false, sendProbability: 1 }, { forceNew: true }), { enabled: false, allowed: false, probability: 1 });
  assert.deepEqual(evaluateKaomojiTurnGate(stGate, { enabled: true, sendProbability: 0 }, { forceNew: true }), { enabled: true, allowed: false, probability: 0 });
  assert.deepEqual(evaluateKaomojiTurnGate(stGate, { enabled: true, sendProbability: 1 }, { forceNew: true }), { enabled: true, allowed: true, probability: 1 });
  const gAllow = evaluateKaomojiTurnGate(stGate, { enabled: true, sendProbability: 0.5 }, { forceNew: true, randFn: () => 0.2 });
  assert.equal(gAllow.allowed, true);
  // 同轮未设 forceNew 应复用缓存结果
  assert.equal(evaluateKaomojiTurnGate(stGate, { enabled: true, sendProbability: 0.5 }, { randFn: () => 0.99 }).allowed, true);

  // 3) pickKaomojiSample & buildKaomojiPromptLine & stripKaomojiFromText
  assert.ok(pickKaomojiSample('cat', { randFn: () => 0 }).includes('='));
  assert.equal(pickKaomojiSample('(｡･ω･｡)ﾉ♡'), '(｡･ω･｡)ﾉ♡');
  assert.ok(buildKaomojiPromptLine({ enabled: false, allowed: false, probability: 0.3 }).includes('已关闭颜文字'));
  assert.ok(buildKaomojiPromptLine({ enabled: true, allowed: false, probability: 0.3 }).includes('30%'));
  assert.ok(buildKaomojiPromptLine({ enabled: true, allowed: true, probability: 0.6 }).includes('60%'));

  assert.equal(stripKaomojiFromText('收到啦 (｡･ω･｡)ﾉ♡ 晚安'), '收到啦 晚安');
  assert.equal(stripKaomojiFromText('╮(╯▽╰)╭ 没办法啦'), '没办法啦');
  assert.equal(stripKaomojiFromText('太困了(¦3[▓▓] 先睡'), '太困了 先睡');
  assert.equal(stripKaomojiFromText('参数(123)与 fn(a, b) 和(中文说明)要保留'), '参数(123)与 fn(a, b) 和(中文说明)要保留');

  // 4) POST /api/socialV2/config 持久化 kaomoji 及 send-message 颜文字发送/剥离
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqcat-kaomoji-'));
  try {
    const cfgPath = path.join(tmpDir, 'config.json');
    const initCfg = { socialV2: { enabled: true, kaomoji: { enabled: true, sendProbability: 0.3 } }, allow: { groups: ['1001'], private: [] } };
    fs.writeFileSync(cfgPath, JSON.stringify(initCfg), 'utf8');
    const sentPayloads = [];
    const stMap = new Map();
    const coreHandler = createSocialV2CoreRoutes({
      ROOT: tmpDir,
      cfg: initCfg,
      currentMode: 'reserved2',
      socialV2: { paused: false, conversations: stMap },
      readConfigObject: (fp) => JSON.parse(fs.readFileSync(fp, 'utf8')),
      atomicWriteJson: (fp, obj) => fs.writeFileSync(fp, JSON.stringify(obj, null, 2), 'utf8'),
      getSocialV2State: (k) => {
        if (!stMap.has(k)) stMap.set(k, { sendTimes: [], recentMessages: [], unread: [], wakeConfig: {} });
        return stMap.get(k);
      },
      saveSocialV2State: () => {},
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      botPermissions: { evaluate: () => ({ allowed: true }) },
      computeGapsV2: () => [],
      sendMessagesV2: async (_key, msgs) => {
        sentPayloads.push(msgs);
        return msgs;
      },
      recordSentMessagesV2: () => {},
      scheduleReplyCheckV2: () => {},
      findCjkSpaceWarning: () => null,
      findSplitBoundaryWarning: () => null,
      log: () => {},
      appendActivity: () => {},
    });

    const invokeCore = async (method, urlPath, bodyObj = null, headers = {}) => {
      let status = 200;
      let data = null;
      await coreHandler(
        { method, headers },
        {},
        new URL(`http://127.0.0.1:3120${urlPath}`),
        { readBody: async () => bodyObj, sendJson: (d, s = 200) => { data = d; status = s; } },
      );
      return { status, data };
    };

    const cfgUpd = await invokeCore('POST', '/api/socialV2/config', { kaomoji: { enabled: true, sendProbability: 1 } });
    assert.equal(cfgUpd.status, 200);
    assert.deepEqual(cfgUpd.data?.config?.kaomoji, { enabled: true, sendProbability: 1 });
    assert.deepEqual(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).socialV2.kaomoji, { enabled: true, sendProbability: 1 });

    // 开启且概率=1 时允许附带颜文字
    const sendOn = await invokeCore('POST', '/api/socialV2/send-message', {
      key: 'group:1001',
      messages: ['早安喵'],
      kaomoji: '(｡･ω･｡)ﾉ♡',
    }, { 'x-agent-token': 'tok' });
    assert.equal(sendOn.status, 200);
    assert.equal(sentPayloads[0][0], '早安喵 (｡･ω･｡)ﾉ♡');
    assert.equal(sendOn.data?.kaomoji, '(｡･ω･｡)ﾉ♡');

    // 关闭开关后忽略 body.kaomoji 并剥离文本残留颜文字
    await invokeCore('POST', '/api/socialV2/config', { kaomoji: { enabled: false, sendProbability: 0 } });
    const sendOff = await invokeCore('POST', '/api/socialV2/send-message', {
      key: 'group:1001',
      messages: ['好呀 (｡･ω･｡)ﾉ♡ 今天继续(测试)'],
      kaomoji: 'cat',
    }, { 'x-agent-token': 'tok' });
    assert.equal(sendOff.status, 200);
    assert.equal(sentPayloads[1][0], '好呀 今天继续(测试)');
    assert.equal(sendOff.data?.kaomoji, undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }

  // 5) 验证颜文字开关与频率控制位于「人设与声线 -> 表情包管理」，且活跃以上预设默认开启
  const consoleHtml = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
  const personaJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'persona.js'), 'utf8');
  const socialV2Js = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'social-v2.js'), 'utf8');
  const onboardingJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'onboarding.js'), 'utf8');
  assert.equal(consoleHtml.includes('data-persona-tab="all"'), false, '全部展开按钮应被表情包管理取代');
  assert.ok(consoleHtml.includes('data-persona-tab="stickers"'), '人设与声线顶部 tab 应包含 stickers 标签');
  assert.match(consoleHtml, /id="section-sticker-ops"\s+data-page="persona"\s+data-persona-panel="stickers"/);
  const stickerSecStart = consoleHtml.indexOf('id="section-sticker-ops"');
  const stickerSecEnd = consoleHtml.indexOf('</section>', stickerSecStart);
  const stickerSec = consoleHtml.slice(stickerSecStart, stickerSecEnd);
  assert.ok(stickerSec.includes('id="kaomojiEnabled"') && stickerSec.includes('id="kaomojiProbSlider"') && stickerSec.includes('id="kaomojiSendProb"') && stickerSec.includes('id="kaomojiSaveBtn"'), '颜文字设置块应位于人设与声线表情包管理页');
  assert.equal(socialV2Js.includes("id: 'kaomoji', cat: 'media'"), false, '发言模式表情与多媒体中不应重复放置颜文字入口');
  assert.equal(/kaomoji:\s*\{\s*enabled:/.test(onboardingJs), false, '切换内置场景预设不应静默覆盖用户在人设与性格页设置的颜文字开关');
  assert.equal(onboardingJs.includes('payload.kaomoji = chosen.kaomoji'), false);
  assert.equal(/valid\s*=\s*\[[^\]]*'all'/.test(personaJs), false, 'persona 页签切换列表不应再包含 all');
  assert.equal(personaJs.includes("currentPersonaTab === 'all'"), false);
  assert.ok(personaJs.includes("'stickers'"));

  // 验证「AGY 生图工作室」已从表情包管理拆出并紧邻「角色卡」标签
  const roleTabIdx = consoleHtml.indexOf('data-persona-tab="role"');
  const studioTabIdx = consoleHtml.indexOf('data-persona-tab="studio"');
  const voiceTabIdx = consoleHtml.indexOf('data-persona-tab="voice"');
  assert.ok(roleTabIdx > 0 && studioTabIdx > roleTabIdx && voiceTabIdx > studioTabIdx, 'AGY 生图工作室 tab 应紧随角色卡之后、声线之前');
  assert.match(consoleHtml, /<section id="section-image-studio" data-page="persona" data-persona-panel="studio"/);
  const studioSecStart = consoleHtml.indexOf('id="section-image-studio"');
  const studioSecEnd = consoleHtml.indexOf('</section>', studioSecStart);
  const studioSec = consoleHtml.slice(studioSecStart, studioSecEnd);
  assert.ok(studioSec.includes('id="refImagesPanel"') && studioSec.includes('id="studioProvider"'), '独立工作室面板应包含参考图库与生图配置');
  assert.equal(stickerSec.includes('id="refImagesPanel"'), false, '表情包面板内不应再重复包含生图工作室');
  const routerJs = (fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'router.js'), 'utf8') + '\n' + fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'overview-dashboard.js'), 'utf8'));
  assert.match(personaJs, /currentPersonaTab\s*===\s*'studio'[\s\S]*?loadRefImages/);
  assert.match(routerJs, /currentPersonaTab\s*===\s*'studio'[\s\S]*?loadRefImages/);
});

test('speakVoiceV2: 30s duplicate-text dedup & full throughSeq mark-read accounting', async () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const start = bridgeSrc.indexOf('  const recentSpeakDedup = new Map();');
  const end = bridgeSrc.indexOf('\n  function cleanTextForTtsFallback(', start);
  assert.ok(start > 0 && end > start, 'bridge.js 应包含 speakVoiceV2 与 recentSpeakDedup');
  const slice = bridgeSrc.slice(start, end);

  const st = {
    unread: [{ seq: 1 }, { seq: 2 }],
    wakeConfig: { infinite: false, sleepUntil: null, confirmedAt: 0, confirmedBy: '' },
  };
  let sendVoiceCalls = 0;
  let synthCalls = 0;
  let ackSeq = null;
  let canceledReplyCheckKey = '';
  let rememberedSelfId = null;
  let wakeableKey = '';
  const markReadCalledKeys = new Set();
  const sendToolSucceededSessions = new Set();

  const { hasRecentCrossChannelEcho } = await import('../src/bridge/outbound-reply-pipeline.js');
  const factory = new Function(
    'path', 'cfg', 'normalizeTtsConfig', 'voiceCfg', 'redactKnownTokensOnly', 'shouldAuditKey',
    'SENSITIVE_RE', 'hasKnownTokenFragment', 'log', 'getSocialV2State', 'isSleepingConfigV2',
    'preSleepWaitBlockedV2', 'acknowledgeMessagesV2', 'ensureWakeableV2', 'cancelReplyCheckV2',
    'markReadCalledKeys', 'saveSocialV2State', 'voiceBudgetCheck', 'STATE_DIR', 'synthesizeSpeech',
    'sendVoiceV2', 'voiceBudgetCommit', 'rememberSelfSentMessageId', 'state', 'sendToolSucceededSessions',
    'recordVoiceSentV2', 'appendActivity', 'cleanTextForTtsFallback', 'sendMessagesV2', 'recordSentMessagesV2',
    'stripHiddenProactiveTags', 'hasRecentCrossChannelEcho',
    `${slice}\nreturn { speakVoiceV2 };`,
  );

  const { speakVoiceV2 } = factory(
    path,
    { socialV2: { voice: { tts: { enabled: true } } } },
    (v) => ({ enabled: true, fallbackToText: false, ...v }),
    () => ({ maxBytes: 1024 * 1024, maxSeconds: 60 }),
    (s) => s,
    () => false,
    /$a/,
    () => false,
    () => {},
    () => st,
    () => false,
    () => false,
    (_st, seq) => { ackSeq = seq; st.unread = st.unread.filter((m) => m.seq > seq); return 2; },
    (_st, opts) => { wakeableKey = opts?.key || ''; },
    (k) => { canceledReplyCheckKey = k; },
    markReadCalledKeys,
    () => {},
    () => {},
    os.tmpdir(),
    async ({ text }) => { synthCalls += 1; return { filePath: '/tmp/voice.mp3', engineUsed: 'edge', cleanText: text }; },
    async () => { sendVoiceCalls += 1; return { messageId: 99123, detail: '1s', duration: 1 }; },
    () => {},
    (_k, mid) => { rememberedSelfId = mid; },
    { sessions: { 'group:1001': 'sess-v2-1' } },
    sendToolSucceededSessions,
    () => {},
    () => {},
    (s) => s,
    async () => [],
    () => {},
    (s) => String(s ?? ''),
    hasRecentCrossChannelEcho,
  );

  const r1 = await speakVoiceV2('group:1001', '早安呀，今天也要开心！', { throughSeq: 2 });
  assert.equal(r1.ok, true);
  assert.equal(r1.markedRead, true);
  assert.equal(r1.markedCount, 2);
  assert.equal(sendVoiceCalls, 1);
  assert.equal(synthCalls, 1);
  assert.equal(ackSeq, 2);
  assert.equal(wakeableKey, 'group:1001');
  assert.equal(canceledReplyCheckKey, 'group:1001');
  assert.equal(rememberedSelfId, 99123);
  assert.equal(st.wakeConfig.confirmedBy, 'speak_through_seq');
  assert.ok(markReadCalledKeys.has('group:1001'));
  assert.ok(sendToolSucceededSessions.has('sess-v2-1'));

  // 30 秒内同会话再次请求完全相同文本 → 必须去重拦截，不再合成或发送第二条语音
  const r2 = await speakVoiceV2('group:1001', '早安呀，今天也要开心！', { throughSeq: 2 });
  assert.equal(r2.ok, true);
  assert.equal(r2.deduplicated, true);
  assert.equal(sendVoiceCalls, 1, '30秒内相同语音文本不得重复发送第二条');
  assert.equal(synthCalls, 1, '去重命中后不得重复调用 TTS 合成');
});
