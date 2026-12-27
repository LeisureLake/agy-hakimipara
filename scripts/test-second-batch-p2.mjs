import { fileURLToPath as __shimFileUrl } from 'node:url';
import { dirname as __shimDir, resolve as __shimResolve } from 'node:path';
import { installSplitSourceTestShim as __installSplitShim } from './helpers/split-source-test-shim.mjs';
__installSplitShim(__shimResolve(__shimDir(__shimFileUrl(import.meta.url)), '..'));
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readBridgeSourceTree } from './helpers/read-bridge-source.mjs';
import { createBotPermissionsManager } from '../src/bot-permissions.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createSocialV2CoreRoutes } from '../src/routes/social-v2-core.js';
import { createReminderStore, dispatchDueReminders } from '../src/reminders.js';
import { createReminderRoutes } from '../src/routes/reminders.js';
import {
  computeMessageMergeDelay,
  normalizeMessageMergeConfig,
  resolveExistingWakeUpdate,
  shouldApplyMessageMerge,
} from '../src/message-merge.js';
import { checkPluginUpdate, performOnlineUpdate } from '../src/self-updater.js';
import { getImageDimensions, mimeFromBuffer } from '../src/bridge/media-pipeline.js';
import {
  buildStickerContext,
  filterStickerEntries,
  formatStickerList,
  getStickerPrivacyScope,
  inferStickerPack,
  isBuiltinStickerEntry,
  mergeStickerLibrary,
  stickerForScope,
} from '../src/sticker-lib.js';
import { createExtensionsAndStickersRoutes } from '../src/routes/extensions-and-stickers.js';
import { isPrivateIp } from '../src/safe-fetch.js';
import { AgyApiClient } from '../src/agy-client.js';
import {
  buildStickerStrategyHint,
  evaluateStickerTurnGate,
  normalizeStickerSendProbability,
} from '../src/sticker-lib.js';

// 第二批核心能力并发分片套件 (2/6，共 15 组测试)
test('media-pipeline imports & helpers: bridge.js and social-v2-media.js import mimeFromBuffer/getImageDimensions cleanly', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const mediaRouteSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'social-v2-media.js'), 'utf8');
  for (const [label, src] of [['src/bridge.js', bridgeSrc], ['src/routes/social-v2-media.js', mediaRouteSrc]]) {
    assert.match(src, /import\s*\{[^}]*\bmimeFromBuffer\b[^}]*\}\s*from\s*['"][^'"]*media-pipeline\.js['"]/s, `${label} must import mimeFromBuffer`);
    assert.match(src, /import\s*\{[^}]*\bgetImageDimensions\b[^}]*\}\s*from\s*['"][^'"]*media-pipeline\.js['"]/s, `${label} must import getImageDimensions`);
  }
  const png1x1 = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
  assert.equal(mimeFromBuffer(png1x1), 'image/png');
  assert.deepEqual(getImageDimensions(png1x1), { width: 1, height: 1 });
});

test('sticker sub_type: 1, sendProbability gate & config clamping', async () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const extractFnSlice = (startMarker, endMarker) => {
    const start = bridgeSrc.indexOf(startMarker);
    const end = bridgeSrc.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start, `missing slice ${startMarker}..${endMarker}`);
    return bridgeSrc.slice(start, end);
  };
  const stickerFn = extractFnSlice('async function sendStickerV2(', 'function resolveSelfAvatarPath(');
  const selfImgFn = extractFnSlice('async function sendSelfImageV2(', 'const genImageSendTimes');
  const genImgFn = extractFnSlice('async function sendGeneratedImageV2(', 'async function sendWebImageV2(');
  const webImgFn = extractFnSlice('async function sendWebImageV2(', '// 更新本地 AI 认知');

  assert.match(stickerFn, /sub_type:\s*1/);
  assert.match(stickerFn, /subType:\s*1/);
  assert.match(stickerFn, /summary:\s*'\[动画表情\]'/);
  for (const [label, body] of [['sendSelfImageV2', selfImgFn], ['sendGeneratedImageV2', genImgFn], ['sendWebImageV2', webImgFn]]) {
    assert.ok(!/sub_type\s*:/.test(body), `${label} must not set sub_type: 1`);
  }

  assert.equal(normalizeStickerSendProbability(undefined, 1), 1);
  assert.equal(normalizeStickerSendProbability(-0.5, 1), 0);
  assert.equal(normalizeStickerSendProbability(1.8, 1), 1);
  assert.equal(normalizeStickerSendProbability(0.35, 1), 0.35);

  const stZero = {};
  assert.equal(evaluateStickerTurnGate(stZero, 0).allowed, false);
  const stFull = {};
  assert.equal(evaluateStickerTurnGate(stFull, 1).allowed, true);

  let rolls = 0;
  const seq = [0.2, 0.9];
  const mockRng = () => seq[rolls++] ?? 0.9;
  const stMid = {};
  const g1 = evaluateStickerTurnGate(stMid, 0.5, { forceNew: true, nowMs: 1000, ttlMs: 45000, rng: mockRng });
  const g2 = evaluateStickerTurnGate(stMid, 0.5, { forceNew: false, nowMs: 20_000, ttlMs: 45000, rng: mockRng });
  assert.equal(g1.allowed, true);
  assert.equal(g1.rolledNow, true);
  assert.equal(g2.allowed, true);
  assert.equal(g2.rolledNow, false);
  assert.equal(rolls, 1);

  const g3 = evaluateStickerTurnGate(stMid, 0.5, { forceNew: true, nowMs: 25_000, ttlMs: 45000, rng: mockRng });
  assert.equal(g3.allowed, false);
  assert.equal(g3.rolledNow, true);
  assert.equal(rolls, 2);

  // buildStickerStrategyHint(1) 必须保持无额外尾部提示，确保既有预算测试零漂移
  assert.equal(buildStickerStrategyHint(1), buildStickerStrategyHint());
  assert.match(buildStickerStrategyHint(0.3), /30%/);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sticker-prob-'));
  try {
    const cfgObj = { socialV2: { sticker: { enabled: true, sendProbability: 1 } } };
    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention'],
      readConfigObject: () => ({ socialV2: cfgObj.socialV2 }),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations: new Map() },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: () => null,
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => {},
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      log: () => {},
    });
    for (const [input, expected] of [[-0.5, 0], [1.8, 1], [0.35, 0.35]]) {
      let resp = null;
      const handled = await handle(
        { method: 'POST', headers: {} },
        {},
        new URL('http://127.0.0.1:3120/api/socialV2/config'),
        { readBody: async () => ({ sticker: { sendProbability: input } }), sendJson: (o) => { resp = o; } },
      );
      assert.equal(handled, true);
      assert.equal(resp?.ok, true);
      assert.equal(cfgObj.socialV2.sticker.sendProbability, expected);
    }
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('maxConcurrentTurns: 默认 2、支持 0 无限制与 1~16 clamp、运行时热放行排队与路由持久化', async () => {
  const defApi = new AgyApiClient({});
  assert.equal(defApi.maxConcurrentTurns, 2);
  assert.equal(new AgyApiClient({ maxConcurrentTurns: 0 }).maxConcurrentTurns, 0);
  assert.equal(new AgyApiClient({ maxConcurrentTurns: -3 }).maxConcurrentTurns, 2);
  assert.equal(new AgyApiClient({ maxConcurrentTurns: 99 }).maxConcurrentTurns, 16);
  assert.equal(new AgyApiClient({ maxConcurrentTurns: 12 }).maxConcurrentTurns, 12);

  // 验证 0 = 无限制并发时直接放行，且运行中调用 setMaxConcurrentTurns(0) 可立即唤醒全部等待队列
  const unlimApi = new AgyApiClient({ maxConcurrentTurns: 0 });
  for (let i = 0; i < 5; i += 1) {
    assert.equal(await unlimApi._acquireGlobalSlot(), true);
  }
  for (let i = 0; i < 5; i += 1) unlimApi._releaseGlobalSlot();

  const qApi = new AgyApiClient({ maxConcurrentTurns: 1 });
  assert.equal(await qApi._acquireGlobalSlot(), true);
  let secondGranted = false;
  let thirdGranted = false;
  const p2 = qApi._acquireGlobalSlot().then((ok) => { secondGranted = ok; return ok; });
  const p3 = qApi._acquireGlobalSlot().then((ok) => { thirdGranted = ok; return ok; });
  await Promise.resolve();
  assert.equal(secondGranted, false);
  assert.equal(thirdGranted, false);
  assert.equal(qApi.setMaxConcurrentTurns(0), 0);
  assert.equal(await p2, true);
  assert.equal(await p3, true);
  assert.equal(secondGranted, true);
  assert.equal(thirdGranted, true);
  qApi._releaseGlobalSlot();
  qApi._releaseGlobalSlot();
  qApi._releaseGlobalSlot();

  // 验证 POST/GET /api/socialV2/config 持久化与实时同步
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-conc-cfg-'));
  try {
    const cfgObj = { agy: { maxConcurrentTurns: 2 }, socialV2: {} };
    let applied = null;
    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      api: { setMaxConcurrentTurns: (v) => { applied = v; return v; } },
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention'],
      readConfigObject: () => ({ agy: cfgObj.agy, socialV2: cfgObj.socialV2 }),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations: new Map() },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: () => null,
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => {},
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      log: () => {},
    });

    for (const [input, expected] of [[99, 16], [6, 6], [0, 0], [-3, 2]]) {
      let postResp = null;
      await handle(
        { method: 'POST', headers: {} },
        {},
        new URL('http://127.0.0.1:3120/api/socialV2/config'),
        { readBody: async () => ({ maxConcurrentTurns: input }), sendJson: (o) => { postResp = o; } },
      );
      assert.equal(postResp?.ok, true);
      assert.equal(postResp?.maxConcurrentTurns, expected);
      assert.equal(cfgObj.agy.maxConcurrentTurns, expected);
      assert.equal(applied, expected);
    }

    let getResp = null;
    await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      { readBody: async () => ({}), sendJson: (o) => { getResp = o; } },
    );
    assert.equal(getResp?.ok, true);
    assert.equal(getResp?.maxConcurrentTurns, 2);

    // 验证 GET /api/socialV2/config 对 0 也能正确回显而不退回 2
    cfgObj.agy.maxConcurrentTurns = 0;
    let getZeroResp = null;
    await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      { readBody: async () => ({}), sendJson: (o) => { getZeroResp = o; } },
    );
    assert.equal(getZeroResp?.maxConcurrentTurns, 0);
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('sticker includeBuiltinStickers toggle & anti-Matthew rotation sampling', () => {
  const now = 1_796_650_000_000;
  const entries = [
    { id: 'local:hakimi/01_wave.png', desc: '哈基米招手', source: 'manual', useCount: 30, lastUsedAt: now - 30_000 },
    { id: 'local:gemini-neko/02_wink.png', desc: '猫娘眨眼（按需下载扩展包）', source: 'manual', useCount: 15, lastUsedAt: now - 3_600_000 },
    { id: 'local:gemini-flash/03_ok.png', desc: 'Flash比心（按需下载扩展包）', source: 'manual', useCount: 0 },
    { id: 'local:custom/01_taffy.gif', desc: '塔菲唐笑', source: 'manual', useCount: 26, lastUsedAt: now - 60_000 },
    { id: 'local:custom/02_sleep.jpg', desc: '奶龙睡觉', source: 'manual', useCount: 8, lastUsedAt: now - 7_200_000 },
    { id: 'local:custom/03_tea.jpg', desc: '喝茶吃瓜', source: 'manual', useCount: 0 },
    { id: 'qq_1001', desc: '熊猫头吃瓜摸鱼', source: 'qq', useCount: 0 },
    { id: 'qq_1002', desc: '小猫震惊', source: 'qq', useCount: 0 },
    { id: 'qq_1003', desc: '晚安盖被子', source: 'qq', useCount: 0 },
    { id: 'qq_1004', desc: '打工人下班快乐', source: 'qq', useCount: 0 },
  ];

  // v3.4.4 起主包仅内置 hakimi；按需下载至用户目录的 gemini-neko / gemini-flash 均作为用户扩展包保留
  assert.equal(isBuiltinStickerEntry(entries[0]), true);
  assert.equal(isBuiltinStickerEntry(entries[1]), false);
  assert.equal(isBuiltinStickerEntry(entries[2]), false);
  assert.equal(isBuiltinStickerEntry(entries[3]), false);
  assert.equal(isBuiltinStickerEntry(entries[6]), false);

  // 关闭内置表情包：严格排除内置 hakimi/，保留用户已下载的扩展包、custom/ 与 QQ 收藏
  const customOnly = filterStickerEntries(entries, { includeBuiltin: false });
  assert.equal(customOnly.length, 9);
  assert.ok(customOnly.every((e) => !isBuiltinStickerEntry(e)));

  // 验证 buildStickerContext（禁内置 + 冷却去重 + 语境匹配 + 打破常用垄断）
  const ctx = buildStickerContext(entries, 6, 'group:123456', {
    includeBuiltin: false,
    contextQuery: '下班了大家一起吃瓜摸鱼吧',
    nowMs: now,
    rng: () => 0.42,
  });
  assert.match(ctx, /仅用户自存与 QQ 收藏/);
  assert.doesNotMatch(ctx, /local:hakimi\//);
  // 语境命中的 qq_1001（吃瓜摸鱼）和 qq_1004（下班）应被优先选中，且 6 格里包含未使用的新图（不止高频旧图）
  assert.match(ctx, /\(qq_1001\)/);
  assert.match(ctx, /\(qq_1004\)/);
  // 冷却期内的 local:custom/01_taffy.gif 不应在 fresh 足额时立刻霸榜复读
  assert.doesNotMatch(ctx, /\(local:custom\/01_taffy\.gif\)/);
});

test('socialV2 prompt hints: global & per-session participationHintEnabled / proactiveHintEnabled overrides', async () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  assert.match(bridgeSrc, /adminOnlyV2Paths\s*=\s*\[[^\]]*'\/api\/socialV2\/session-hints'/);

  const startIdx = bridgeSrc.indexOf('function normalizeSessionHintOverrideEntry(');
  const endIdx = bridgeSrc.indexOf('function suggestQuietMsV2(', startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const helperSrc = bridgeSrc.slice(startIdx, endIdx);

  const wakeIdx = bridgeSrc.indexOf('function buildWakePromptV2(');
  const wakeEnd = bridgeSrc.indexOf('function buildWakeReminderPromptV2(', wakeIdx);
  assert.ok(wakeIdx > 0 && wakeEnd > wakeIdx);
  const wakeSlice = bridgeSrc.slice(wakeIdx, wakeEnd);
  assert.match(wakeSlice, /const promptHints = resolveSessionPromptHintsV2\(key\)/);
  assert.match(wakeSlice, /promptHints\.participationHintEnabled \? formatParticipationV2\(scopedSt, key\) : ''/);
  assert.match(wakeSlice, /const proactiveLine = !isPrivWakeNow && promptHints\.proactiveHintEnabled/);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-session-hints-'));
  try {
    const cfgObj = {
      agy: { maxConcurrentTurns: 2 },
      socialV2: {
        wake: {
          participationHintEnabled: true,
          proactiveHintEnabled: true,
          sessionHintOverrides: {},
        },
      },
    };
    const buildHelpers = new Function(
      'cfg',
      'canonicalV2Key',
      'isDirectedAtAi',
      'isPrivateSessionKey',
      `${helperSrc}\nreturn { resolveSessionPromptHintsV2, formatParticipationV2 };`,
    );
    const { resolveSessionPromptHintsV2, formatParticipationV2 } = buildHelpers(
      cfgObj,
      (k) => {
        const m = /^(group|private):(\d+)$/.exec(String(k ?? '').trim());
        return m ? `${m[1]}:${Number(m[2])}` : null;
      },
      () => false,
      (k) => /^(?:(?:qq|wechat):)?private:/i.test(String(k ?? '').trim()),
    );

    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      api: { setMaxConcurrentTurns: () => {} },
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention'],
      canonicalV2Key: (k) => {
        const m = /^(group|private):(\d+)$/.exec(String(k ?? '').trim());
        return m ? `${m[1]}:${Number(m[2])}` : null;
      },
      readConfigObject: (fp) => {
        try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return { agy: cfgObj.agy, socialV2: cfgObj.socialV2 }; }
      },
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations: new Map() },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: () => null,
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => {},
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      resolveSessionPromptHintsV2,
      formatParticipationV2,
      log: () => {},
    });

    const now = Date.now();
    const st = {
      key: 'group:1001',
      lastAiReplyAt: now - 30000,
      unread: [],
      recentMessages: Array.from({ length: 6 }, (_, i) => ({
        isSelf: true,
        time: now - (i + 1) * 300000,
      })),
    };

    // 1) 默认开启：返回【参与度参考】
    assert.match(formatParticipationV2(st, 'group:1001'), /【参与度参考】/);
    assert.match(formatParticipationV2(st, 'group:1002'), /【参与度参考】/);

    // 2) 单群关闭 group:1001
    let r1 = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/session-hints'),
      {
        readBody: async () => ({ key: 'group:1001', participationHintEnabled: false, proactiveHintEnabled: false }),
        sendJson: (o) => { r1 = o; },
      },
    );
    assert.equal(r1?.ok, true);
    assert.equal(r1?.effective?.participationHintEnabled, false);
    assert.equal(r1?.effective?.proactiveHintEnabled, false);
    assert.equal(formatParticipationV2(st, 'group:1001'), '');
    assert.match(formatParticipationV2(st, 'group:1002'), /【参与度参考】/);

    // 3) 全局关闭后，保存 /api/socialV2/config 不得丢弃既有 sessionHintOverrides
    let rCfg = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      {
        readBody: async () => ({ wake: { participationHintEnabled: false, proactiveHintEnabled: false } }),
        sendJson: (o) => { rCfg = o; },
      },
    );
    assert.equal(rCfg?.ok, true);
    assert.equal(cfgObj.socialV2.wake.participationHintEnabled, false);
    assert.equal(cfgObj.socialV2.wake.sessionHintOverrides['group:1001']?.participationHintEnabled, false);
    assert.equal(formatParticipationV2(st, 'group:1002'), '');

    // 4) 单群覆写强制开启 group:1001（优先于全局关闭）
    let r2 = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/session-hints'),
      {
        readBody: async () => ({ key: 'group:1001', participationHintEnabled: true }),
        sendJson: (o) => { r2 = o; },
      },
    );
    assert.equal(r2?.ok, true);
    assert.equal(r2?.effective?.participationHintEnabled, true);
    assert.equal(r2?.effective?.proactiveHintEnabled, false);
    assert.match(formatParticipationV2(st, 'group:1001'), /【参与度参考】/);

    // 5) 恢复 inherit（清除覆写，回退全局关闭）
    let r3 = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/session-hints'),
      {
        readBody: async () => ({ key: 'group:1001', participationHintEnabled: null, proactiveHintEnabled: 'inherit' }),
        sendJson: (o) => { r3 = o; },
      },
    );
    assert.equal(r3?.ok, true);
    assert.equal(r3?.override, null);
    assert.equal(r3?.effective?.participationHintEnabled, false);
    assert.equal(formatParticipationV2(st, 'group:1001'), '');

    // 6) 非法参数返回 400
    let errStatus = 200;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/session-hints'),
      {
        readBody: async () => ({ key: 'bad-key', participationHintEnabled: true }),
        sendJson: (_o, sc = 200) => { errStatus = sc; },
      },
    );
    assert.equal(errStatus, 400);
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('loadConfig(): loads bilibili, updater, sharedMemory, genericChannel, companion, groupStyle without dropping on restart', () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const startIdx = bridgeSrc.indexOf('function loadConfig() {');
  const endIdx = bridgeSrc.indexOf('return cfg;\n}', startIdx);
  const altEndIdx = endIdx > 0 ? endIdx : bridgeSrc.indexOf('return cfg;\r\n}', startIdx);
  assert.ok(startIdx > 0 && altEndIdx > startIdx, '应能在 src/bridge.js 中定位到完整 loadConfig() 函数体');
  const loadConfigBody = bridgeSrc.slice(startIdx, altEndIdx);

  for (const key of ['bilibili', 'qzone', 'updater', 'sharedMemory', 'genericChannel', 'companion', 'groupStyle']) {
    assert.match(loadConfigBody, new RegExp(`\\bfile\\.${key}\\b`), `loadConfig() 遗漏读取 file.${key}`);
  }

  // 防未来再次漏读：所有路由中持久化到 config.json (file.<prop> =) 的顶层键均应在 loadConfig() 中读取
  const routesDir = path.join(process.cwd(), 'src', 'routes');
  const persistedKeys = new Set();
  for (const name of fs.readdirSync(routesDir)) {
    if (!name.endsWith('.js')) continue;
    const content = fs.readFileSync(path.join(routesDir, name), 'utf8');
    for (const m of content.matchAll(/\b(?:file|fileObj)\.([A-Za-z0-9_]+)\s*=/g)) {
      persistedKeys.add(m[1]);
    }
  }
  assert.ok(persistedKeys.size >= 15, '应至少扫描到 15 个路由持久化顶层配置键');
  for (const key of persistedKeys) {
    assert.match(loadConfigBody, new RegExp(`\\bfile\\.${key}\\b`), `路由写入了 file.${key}，但 loadConfig() 未读取它`);
  }
});

test('socialV2 custom preset: save, apply, preserve across config saves & adminOnly guard', async () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  assert.match(bridgeSrc, /adminOnlyV2Paths\s*=\s*\[[^\]]*'\/api\/socialV2\/custom-preset'/);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-custom-preset-'));
  try {
    const cfgObj = {
      agy: { maxConcurrentTurns: 4 },
      slang: { enabled: true, autoExtract: true, autoResearch: false },
      socialV2: {
        enabled: true,
        provideRecommendations: false,
        wake: {
          defaultMode: 'diving',
          recommendedProbability: 0.06,
          maxWakePerHour: 18,
          preSleepWaitEnabled: false,
          participationHintEnabled: false,
        },
        proactive: { enabled: true, ownerPrivateEnabled: false, probability: 0.25 },
        tools: { sendGroup: true, sendVoice: false },
        customPreset: null,
      },
    };
    let appliedMaxConc = null;
    let refreshedCount = 0;
    const fakeState = { wakeConfig: { confirmedBy: 'custom' }, wakeTimes: [Date.now() - 10_000, Date.now() - 5_000] };
    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      api: { setMaxConcurrentTurns: (v) => { appliedMaxConc = v; return v; } },
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention'],
      readConfigObject: (fp) => {
        try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return JSON.parse(JSON.stringify(cfgObj)); }
      },
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations: new Map([['group:1001', fakeState]]) },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: () => null,
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => { refreshedCount += 1; },
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      log: () => {},
    });

    // 1) 未保存前 apply 返回 400
    let applyEmptyStatus = 200;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/custom-preset'),
      {
        readBody: async () => ({ action: 'apply' }),
        sendJson: (_o, sc = 200) => { applyEmptyStatus = sc; },
      },
    );
    assert.equal(applyEmptyStatus, 400);

    // 2) 保存当前为自定义配置，应落盘且不含嵌套 customPreset
    let saveRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/custom-preset'),
      {
        readBody: async () => ({ action: 'save' }),
        sendJson: (o) => { saveRes = o; },
      },
    );
    assert.equal(saveRes?.ok, true);
    assert.equal(saveRes?.activePreset, 'custom');
    assert.equal(cfgObj.socialV2.activePreset, 'custom');
    assert.equal(saveRes?.customPreset?.socialV2?.customPreset, undefined);
    assert.equal(saveRes?.customPreset?.socialV2?.wake?.recommendedProbability, 0.06);
    assert.equal(saveRes?.customPreset?.maxConcurrentTurns, 4);
    assert.equal(saveRes?.customPreset?.slang?.autoExtract, true);

    // 3) 切换至内置预设参数并显式写 activePreset: 'lively'（POST /api/socialV2/config），不应冲掉既有 customPreset，也不被撞参回弹
    let switchRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      {
        readBody: async () => ({
          activePreset: 'lively',
          maxConcurrentTurns: 2,
          wake: { recommendedProbability: 0, maxWakePerHour: 10, participationHintEnabled: true },
          proactive: { enabled: false, ownerPrivateEnabled: false },
          forceSyncSessions: true,
        }),
        sendJson: (o) => { switchRes = o; },
      },
    );
    assert.equal(switchRes?.ok, true);
    assert.equal(switchRes?.config?.activePreset, 'lively');
    assert.equal(cfgObj.socialV2.activePreset, 'lively');
    let getAfterSwitch = null;
    await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      {
        readBody: async () => ({}),
        sendJson: (o) => { getAfterSwitch = o; },
      },
    );
    assert.equal(getAfterSwitch?.config?.activePreset, 'lively');
    assert.equal(getAfterSwitch?.wakeHourly?.usedMax, 2);
    assert.equal(getAfterSwitch?.wakeHourly?.limit, 10);
    assert.equal(getAfterSwitch?.slang?.autoExtract, true);
    assert.equal(cfgObj.socialV2.wake.recommendedProbability, 0);
    assert.equal(cfgObj.agy.maxConcurrentTurns, 2);
    assert.ok(cfgObj.socialV2.customPreset?.socialV2, '切换内置预设不应清除已保存的 customPreset');
    cfgObj.slang.autoExtract = false;

    // 4) 一键还原自定义配置，所有参数（socialV2 / slang / maxConcurrentTurns）与 activePreset、存量会话均同步恢复
    fakeState.wakeConfig.confirmedBy = 'custom';
    let applyRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/custom-preset'),
      {
        readBody: async () => ({ action: 'apply', forceSyncSessions: true }),
        sendJson: (o) => { applyRes = o; },
      },
    );
    assert.equal(applyRes?.ok, true);
    assert.equal(applyRes?.config?.activePreset, 'custom');
    assert.equal(cfgObj.socialV2.activePreset, 'custom');
    assert.equal(applyRes?.forceSyncedCount, 1);
    assert.equal(fakeState.wakeConfig.confirmedBy, 'default');
    assert.equal(cfgObj.socialV2.wake.recommendedProbability, 0.06);
    assert.equal(cfgObj.socialV2.wake.participationHintEnabled, false);
    assert.equal(cfgObj.socialV2.proactive.enabled, true);
    assert.equal(cfgObj.slang.autoExtract, true);
    assert.equal(cfgObj.agy.maxConcurrentTurns, 4);
    assert.equal(appliedMaxConc, 4);
    assert.ok(refreshedCount >= 2);
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('Issue #8 & memory isolation: BM25 unshorted, Chinese >60 recall, owner tags, no cross-user/cross-group/DM leaks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-issue8-mem-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
    const baseTs = Date.now() - 120_000;

    // 1. 建两个同群群友画像
    mem.upsertProfile({ groupId: '8101', userId: '10001', nickname: '阿泽', summary: '主力后端工程师', nowMs: baseTs });
    mem.upsertProfile({ groupId: '8101', userId: '10002', nickname: '老林', summary: '硬件发烧友', nowMs: baseTs });

    // 2. 先写入 1 条较早的中文事实（老林专属），再写入 65 条更新的普通群事实，模拟 >60 条淹没场景
    mem.addFact({
      scope: 'group:8101',
      category: '装备',
      ownerUid: '10002',
      content: '自组了一把客制化静电容机械键盘专门写代码',
      importance: 3,
      nowMs: baseTs + 10,
    });
    for (let i = 1; i <= 65; i += 1) {
      mem.addFact({
        scope: 'group:8101',
        category: '日常',
        ownerUid: '10002',
        content: `日常打卡吃夜宵烧烤流水记录第 ${i} 次真香`,
        importance: 4,
        nowMs: baseTs + 100 + i,
      });
    }

    // 3. 阿泽在无关键词/日常闲聊发言时：绝不能被老林的 65 条私人事实刷屏锁死 Top 4！
    const idlePrompt = mem.buildPromptInjection({
      scope: 'group:8101',
      speakerId: '10001',
      query: '早上好呀大家',
    });
    assert.doesNotMatch(idlePrompt, /吃夜宵烧烤流水记录/, '无相关话题时不得把其他群友私人事实塞给当前说话人');
    assert.match(idlePrompt, /阿泽/);

    // 4. 阿泽主动聊到「静电容机械键盘」时：中文 LIKE + BM25 跨过 65 条新记录精准捞出老事实，且必须标明 [群友 老林]
    const topicPrompt = mem.buildPromptInjection({
      scope: 'group:8101',
      speakerId: '10001',
      query: '有人懂客制化静电容机械键盘吗',
    });
    assert.match(topicPrompt, /\[群友 老林\] 自组了一把客制化静电容机械键盘/);

    // 5. 跨群隔离：阿泽在甲群 (group:8101) 的专属事实不得穿透到乙群 (group:8102)，但私聊可召回
    mem.addFact({
      scope: 'group:8101',
      category: '外号',
      ownerUid: '10001',
      content: '在甲群被大家叫做甲群老船长',
      importance: 5,
      nowMs: baseTs + 500,
    });
    const otherGroupPrompt = mem.buildPromptInjection({
      scope: 'group:8102',
      speakerId: '10001',
      query: '老船长在吗',
    });
    assert.doesNotMatch(otherGroupPrompt, /甲群老船长/, '甲群专属事实严禁穿透到乙群');
    const dmCrossPrompt = mem.buildPromptInjection({
      scope: 'private:10001',
      speakerId: '10001',
      query: '老船长',
    });
    assert.match(dmCrossPrompt, /\[阿泽\] 在甲群被大家叫做甲群老船长/);

    // 6. 私聊 scope 写入事实未传 visibility 时强制存为 dm，getOverview 与群聊绝不泄露
    const privFact = mem.addFact({
      scope: 'private:10001',
      category: '秘密',
      content: '准备下个月偷偷去冰岛看极光求婚',
      importance: 5,
      nowMs: baseTs + 600,
    });
    assert.equal(privFact.ok, true);
    const ov = mem.getOverview({ factQuery: '冰岛看极光' });
    assert.equal(ov.facts.some((f) => f.content.includes('冰岛看极光')), false, 'getOverview 不得暴露私聊事实');
    const grpLeakCheck = mem.buildPromptInjection({
      scope: 'group:8101',
      speakerId: '10001',
      query: '冰岛看极光求婚',
    });
    assert.doesNotMatch(grpLeakCheck, /冰岛看极光/, '私聊事实严禁泄露至群聊');

    // 7. 同群不同 owner_uid 的相似事实不互相吞噬，同 fact_key 不触发跨人假冲突
    const fA = mem.addFact({
      scope: 'group:8101',
      category: '情感',
      factKey: '情感.状态',
      ownerUid: '10001',
      content: '目前单身正在养一只橘猫陪伴',
      nowMs: baseTs + 700,
    });
    const fB = mem.addFact({
      scope: 'group:8101',
      category: '情感',
      factKey: '情感.状态',
      ownerUid: '10002',
      content: '目前单身正在养一只橘猫陪伴',
      nowMs: baseTs + 710,
    });
    assert.equal(fA.merged, false);
    assert.equal(fB.merged, false, '不同群友的相同表述个人事实不得跨人吞噬');
    const fB2 = mem.addFact({
      scope: 'group:8101',
      category: '情感',
      factKey: '情感.状态',
      ownerUid: '10002',
      content: '已经结婚三年有两个孩子',
      nowMs: baseTs + 720,
    });
    assert.equal(fB2.conflictCreated, true, '同一群友自身同键变更应正常建冲突单');
    const conflicts = mem.listConflicts({ status: 'pending' });
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].ownerUid || conflicts[0].owner_uid, '10002');

    // 8. name:带数字昵称 不截断为错误数字 UID，且支持显式清空 summary
    assert.equal(mem.upsertProfile({ groupId: '8101', userId: 'name:特工007', nickname: '特工007', summary: '神秘群友' }), true);
    assert.equal(mem.getMemberDetail({ groupId: '8101', userId: '007' }).profile, null);
    assert.equal(mem.getMemberDetail({ groupId: '8101', userId: 'name:特工007' }).profile?.summary, '神秘群友');
    assert.equal(mem.upsertProfile({ groupId: '8101', userId: 'name:特工007', summary: '' }), true);
    assert.equal(mem.getMemberDetail({ groupId: '8101', userId: 'name:特工007' }).profile?.summary, '');

    // 9. upsertRelation 同作用域去重更新 & 跨群隔离
    const rel1 = mem.upsertRelation({ scope: 'private:10001', ownerUid: '10001', targetName: '小美', relation: '暗恋对象' });
    const rel2 = mem.upsertRelation({ scope: 'private:10001', ownerUid: '10001', targetName: '小美', relation: '女朋友' });
    assert.equal(rel1.id, rel2.id, '同作用域同目标关系应原地更新而非重复插入');
    const grpRelView = mem.getMemberDetail({ groupId: '8101', userId: '10001' }).relations;
    assert.equal(grpRelView.some((r) => r.target_name === '小美'), false, '单群详情不得混出私聊专属关系');

    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('socialV2 config deep merge & per-session role resolution in qq_get_prompt', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-deep-cfg-'));
  try {
    // 模拟磁盘上仅存有单模块局部 socialV2 配置，而运行时拥有完整默认配置
    const diskFile = { socialV2: { factCheck: { enabled: true } } };
    fs.writeFileSync(path.join(tmpRoot, 'config.json'), JSON.stringify(diskFile), 'utf8');
    const cfgObj = {
      agy: { maxConcurrentTurns: 2 },
      slang: { enabled: true, autoExtract: false, autoResearch: false },
      socialV2: {
        enabled: true,
        tools: { sendGroup: true, reply: true, setStickerRemark: false, sendVoice: false },
        wake: {
          defaultMode: 'diving',
          recommendedProbability: 0.05,
          participationHintEnabled: true,
          proactiveHintEnabled: true,
          sessionHintOverrides: { 'group:2001': { participationHintEnabled: false } },
        },
        voice: {
          enabled: true,
          dir: 'custom-audio',
          ffmpegPath: 'C:/ffmpeg/bin/ffmpeg.exe',
          tts: { enabled: false, engine: 'edge', voice: 'zh-CN-XiaoyiNeural' },
        },
        sticker: { enabled: true, collect: { enabled: true, maxPerHour: 10 } },
      },
    };

    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      api: { setMaxConcurrentTurns: () => {} },
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention'],
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      stickerEnabled: () => true,
      syncStickerLibrary: async () => {},
      readConfigObject: (fp) => JSON.parse(fs.readFileSync(fp, 'utf8')),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations: new Map() },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: () => ({ unread: [], recentMessages: [], wakeConfig: { mode: 'diving' } }),
      readRoleState: () => ({ role: '全局默认猫', overrides: { 'group:2001': '群专属傲娇猫' } }),
      resolveSessionRole: (k) => (k === 'group:2001' ? '群专属傲娇猫' : '全局默认猫'),
      currentRoleHintV2: (k) => (k === 'group:2001' ? '专属傲娇猫二代设定' : '全局默认猫二代设定'),
      currentRoleHint: (k) => (k === 'group:2001' ? '专属傲娇猫一代设定' : '全局默认猫一代设定'),
      selfDisplayName: '哈基米',
      selfUserId: '10000',
      selfIdentityTextV2: () => '【你的身份】哈基米',
      replyTimingV2: () => ({}),
      computeWakeSafetyV2: () => ({ safe: true }),
      formatMemoryV2: () => '',
      formatParticipationV2: () => '',
      confirmedSlangListV2: () => [],
      slangEntries: [],
      stickerEntries: [],
      voiceLibrary: () => [],
      voiceCfg: () => ({ maxSeconds: 30 }),
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => {},
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      log: () => {},
    });

    // 1) 局部修改 tools.reply = false 且开启 voice.tts.enabled = true：
    // 不得把默认 false 的 setStickerRemark/sendVoice 静默打开，也不得丢掉 voice.dir 与 ffmpegPath
    let postRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      {
        readBody: async () => ({
          tools: { reply: false },
          voice: { tts: { enabled: true } },
        }),
        sendJson: (o) => { postRes = o; },
      },
    );
    assert.equal(postRes?.ok, true);
    assert.equal(cfgObj.socialV2.tools.reply, false);
    assert.equal(cfgObj.socialV2.tools.setStickerRemark, false, '默认禁用的 setStickerRemark 不得被静默打开');
    assert.equal(cfgObj.socialV2.tools.sendVoice, false, '默认禁用的 sendVoice 不得被静默打开');
    assert.equal(cfgObj.socialV2.voice.dir, 'custom-audio', '开启 TTS 快捷开关不得抹掉 voice 同级 dir 配置');
    assert.equal(cfgObj.socialV2.voice.ffmpegPath, 'C:/ffmpeg/bin/ffmpeg.exe', '开启 TTS 快捷开关不得抹掉 ffmpegPath');
    assert.equal(cfgObj.socialV2.voice.tts.enabled, true);

    // 2) 保存 customPreset 后新增的单群 sessionHintOverrides，在 apply 自定义预设后必须保留
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/custom-preset'),
      { readBody: async () => ({ action: 'save' }), sendJson: () => {} },
    );
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/session-hints'),
      {
        readBody: async () => ({ key: 'group:3002', proactiveHintEnabled: false }),
        sendJson: () => {},
      },
    );
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/custom-preset'),
      { readBody: async () => ({ action: 'apply' }), sendJson: () => {} },
    );
    assert.equal(cfgObj.socialV2.wake.sessionHintOverrides['group:3002']?.proactiveHintEnabled, false, '切回自定义预设不得抹掉后设的单群提示开关');

    // 3) qq_get_prompt 在 section=config 与默认 section=all 均返回单群专属人设
    let promptCfg = null;
    await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/prompt?key=group:2001&section=config'),
      { readBody: async () => ({}), sendJson: (o) => { promptCfg = o; } },
    );
    assert.equal(promptCfg?.roleName, '群专属傲娇猫');

    let promptAll = null;
    await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/prompt?key=group:2001'),
      { readBody: async () => ({}), sendJson: (o) => { promptAll = o; } },
    );
    assert.equal(promptAll?.role?.name, '群专属傲娇猫');
    assert.equal(promptAll?.role?.hint, '专属傲娇猫二代设定');
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('persistent reminders: disk reload across sessions, Beijing time windows, and route isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-reminders-'));
  try {
    const filePath = path.join(tmpDir, 'reminders.json');
    const store1 = createReminderStore({ filePath });

    // 2026-12-08 07:00:00 北京时间 (周二) = UTC 2026-12-07T23:00:00Z
    const morningTue = Date.parse('2026-12-07T23:00:00Z');
    const rDaily = store1.add({
      key: 'private:84047590',
      scheduleType: 'daily',
      time: '07:30',
      message: '叫主人起床喝温水',
      speakVoice: true,
      createdBy: 'agent',
      nowMs: morningTue,
    });
    assert.equal(rDaily.ok, true);
    assert.equal(rDaily.reminder.time, '07:30');

    const rWeekday = store1.add({
      key: 'group:1001',
      scheduleType: 'weekdays',
      time: '09:00',
      message: '工作日早会提醒',
      nowMs: morningTue,
    });
    assert.equal(rWeekday.ok, true);

    const rOnce = store1.add({
      key: 'private:84047590',
      scheduleType: 'once',
      time: '07:32',
      message: '今天上午去体检',
      nowMs: morningTue,
    });
    assert.equal(rOnce.ok, true);
    assert.equal(rOnce.reminder.date, '2026-12-08');

    // 模拟重开会话/重启服务：重新实例 store2 读取磁盘文件
    const store2 = createReminderStore({ filePath });
    assert.equal(store2.list().length, 3);

    // 07:29 北京时间 (23:29Z) 不应提前触发
    assert.equal(store2.pollDue(Date.parse('2026-12-07T23:29:00Z')).length, 0);

    // 07:33 北京时间 (23:33Z，在 07:30 与 07:32 的 5 分钟容错窗口内) 应命中 daily 和 once
    const dueMorning = store2.pollDue(Date.parse('2026-12-07T23:33:00Z'));
    assert.equal(dueMorning.length, 2);
    assert.ok(dueMorning.some((x) => x.id === rDaily.reminder.id));
    assert.ok(dueMorning.some((x) => x.id === rOnce.reminder.id));

    // 同天 07:34 北京时间 (23:34Z) 再次轮询不得重复触发，且 once 应自动停用
    assert.equal(store2.pollDue(Date.parse('2026-12-07T23:34:00Z')).length, 0);
    assert.equal(store2.get(rOnce.reminder.id).enabled, false);

    // 09:06 超出 09:00 容错窗口（>5 分钟），不应补发
    assert.equal(store2.pollDue(Date.parse('2026-12-08T01:06:00Z')).length, 0);

    // 周六（2026-12-12 07:30 北京时间 = UTC 2026-12-11T23:30:00Z）：daily 触发，09:00 weekdays 不触发
    const satMorning = store2.pollDue(Date.parse('2026-12-11T23:30:00Z'));
    assert.equal(satMorning.length, 1);
    assert.equal(satMorning[0].id, rDaily.reminder.id);
    assert.equal(store2.pollDue(Date.parse('2026-12-12T01:00:00Z')).length, 0);

    // 路由鉴权隔离验证
    let triggeredId = '';
    const routeHandle = createReminderRoutes({
      reminderStore: store2,
      agentTokenOk: (k, tok) => k === 'private:84047590' && tok === 'tok-priv',
      v2SessionAllowed: () => true,
      triggerReminderNow: async (rem) => {
        triggeredId = rem.id;
        return { ok: true };
      },
      log: () => {},
    });

    // 1) agent token 不得访问控制台接口 /api/reminders
    let adminBlockStatus = 200;
    await routeHandle(
      { method: 'GET', headers: { 'x-agent-token': 'tok-priv' } },
      {},
      new URL('http://127.0.0.1:3120/api/reminders'),
      { readBody: async () => ({}), sendJson: (_o, sc = 200) => { adminBlockStatus = sc; } },
    );
    assert.equal(adminBlockStatus, 403);

    // 2) agent token 删除其他会话闹钟必须被拒绝
    let crossRemoveStatus = 200;
    await routeHandle(
      { method: 'POST', headers: { 'x-agent-token': 'tok-priv' } },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/reminders/remove'),
      {
        readBody: async () => ({ key: 'private:84047590', id: rWeekday.reminder.id }),
        sendJson: (_o, sc = 200) => { crossRemoveStatus = sc; },
      },
    );
    assert.equal(crossRemoveStatus, 404);

    // 3) 控制台触发测试回调正常执行
    let trigRes = null;
    await routeHandle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/reminders/trigger'),
      { readBody: async () => ({ id: rDaily.reminder.id }), sendJson: (o) => { trigRes = o; } },
    );
    assert.equal(trigRes?.ok, true);
    assert.equal(triggeredId, rDaily.reminder.id);

    // 4) 当 tools.reminders 开关关闭时，agent 端增删查接口应返回 403
    const gatedRouteHandle = createReminderRoutes({
      reminderStore: store2,
      agentTokenOk: (k, tok) => k === 'private:84047590' && tok === 'tok-priv',
      v2SessionAllowed: () => true,
      v2ToolEnabled: (flag) => flag !== 'reminders',
      log: () => {},
    });
    let gatedStatus = 200;
    await gatedRouteHandle(
      { method: 'POST', headers: { 'x-agent-token': 'tok-priv' } },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/reminders/add'),
      {
        readBody: async () => ({ key: 'private:84047590', scheduleType: 'daily', time: '08:00', message: 'test' }),
        sendJson: (_o, sc = 200) => { gatedStatus = sc; },
      },
    );
    assert.equal(gatedStatus, 403);

    // 5) 两段式领取/失败释放重试/确认落盘（防止投递失败漏闹钟）
    const claimPath = path.join(tmpDir, 'claim-reminders.json');
    const claimStore = createReminderStore({ filePath: claimPath });
    const cAdd = claimStore.add({
      key: 'private:84047590',
      scheduleType: 'once',
      time: '07:32',
      message: '投递失败不该停用',
      nowMs: morningTue,
    });
    assert.equal(cAdd.ok, true);
    const dueAt = Date.parse('2026-12-07T23:33:00Z');
    const claimed1 = claimStore.claimDue(dueAt);
    assert.equal(claimed1.length, 1);
    // 领取并发期间二次领取应返回空（防重入），且未 ack 前记忆体仍为 enabled=true, triggerCount=0
    assert.equal(claimStore.claimDue(dueAt).length, 0);
    assert.equal(claimStore.get(cAdd.reminder.id).enabled, true);
    assert.equal(claimStore.get(cAdd.reminder.id).triggerCount, 0);
    // 模拟分派失败释放锁，下一次轮询仍可重试领取
    claimStore.releaseDue(claimed1[0]._claim);
    const claimed2 = claimStore.claimDue(dueAt);
    assert.equal(claimed2.length, 1);
    // 模拟分派成功确认：写盘后才停用 once 并累计次数，且不再重复触发
    const ackRes = claimStore.ackDue(claimed2[0]._claim, dueAt);
    assert.equal(ackRes.ok, true);
    assert.equal(claimStore.get(cAdd.reminder.id).enabled, false);
    assert.equal(claimStore.get(cAdd.reminder.id).triggerCount, 1);
    assert.equal(claimStore.claimDue(dueAt).length, 0);

    // 6) 写盘失败时不得假成功或污染内存/残留临时文件，路由应返回 500
    const badPath = path.join(tmpDir, 'bad-reminders-dir');
    fs.mkdirSync(badPath, { recursive: true });
    const failStore = createReminderStore({ filePath: badPath });
    const failAdd = failStore.add({
      key: 'private:84047590',
      scheduleType: 'daily',
      time: '08:15',
      message: '写盘失败不得入内存',
      nowMs: morningTue,
    });
    assert.equal(failAdd.ok, false);
    assert.equal(failAdd.status, 500);
    assert.equal(failStore.list().length, 0, '写盘失败后内存列表必须维持为空');
    const leftovers = fs.readdirSync(tmpDir).filter((f) => f.includes('.tmp'));
    assert.equal(leftovers.length, 0, '写盘失败后不得残留 .tmp 临时文件');

    const failRoute = createReminderRoutes({
      reminderStore: failStore,
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      log: () => {},
    });
    let failRouteStatus = 200;
    await failRoute(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/reminders/add'),
      {
        readBody: async () => ({ key: 'private:84047590', scheduleType: 'daily', time: '08:15', message: 'fail test' }),
        sendJson: (_o, sc = 200) => { failRouteStatus = sc; },
      },
    );
    assert.equal(failRouteStatus, 500);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('message-merge: sliding debounce wait, maxWaitMs cap, and immediate system reasons', () => {
  // 1) 默认值与边界归一化
  const def = normalizeMessageMergeConfig({});
  assert.deepEqual(def, { enabled: true, waitMs: 2000, maxWaitMs: 10000 });

  const clamped = normalizeMessageMergeConfig({
    messageMergeEnabled: false,
    messageMergeWaitMs: 200,
    messageMergeMaxWaitMs: 999999,
  });
  assert.deepEqual(clamped, { enabled: false, waitMs: 500, maxWaitMs: 60000 });

  const floorMax = normalizeMessageMergeConfig({
    messageMergeWaitMs: 8000,
    messageMergeMaxWaitMs: 3000,
  });
  assert.equal(floorMax.waitMs, 8000);
  assert.equal(floorMax.maxWaitMs, 8000);

  // 2) 聊天触发原因走合并防抖，系统/闹钟/兜底原因立即触发
  for (const r of ['private', 'atMention@seq12', 'nameMention', 'keyword:猫猫', 'poke', 'question', 'anyMessage', 'probability']) {
    assert.equal(shouldApplyMessageMerge(r), true, `expected ${r} to merge`);
  }
  for (const r of ['', 'bootstrap', 'admin', 'reminder:daily', 'proactiveCheck', 'timeout', 'replyCheck', 'fact_check', 'trpg_crit', 'group_increase']) {
    assert.equal(shouldApplyMessageMerge(r), false, `expected ${r} to bypass merge`);
  }

  // 3) 滑动防抖顺延与 maxWaitMs 封顶收口
  const t0 = 1_000_000;
  const r1 = computeMessageMergeDelay({ nowMs: t0 + 1200, firstMessageAt: t0, waitMs: 2000, maxWaitMs: 6000 });
  assert.deepEqual(r1, { delayMs: 2000, reset: true, capped: false });

  // 距离首条已过去 4800ms，距离 6000ms 上限只剩 1200ms，不能再等满 2000ms
  const r2 = computeMessageMergeDelay({ nowMs: t0 + 4800, firstMessageAt: t0, waitMs: 2000, maxWaitMs: 6000 });
  assert.deepEqual(r2, { delayMs: 1200, reset: true, capped: true });

  // 已达到 maxWaitMs 上限，不再重置等待，尽快触发
  const r3 = computeMessageMergeDelay({ nowMs: t0 + 5980, firstMessageAt: t0, waitMs: 2000, maxWaitMs: 6000 });
  assert.deepEqual(r3, { delayMs: 0, reset: false, capped: true });

  // 4) 已有即时唤醒时，后续普通消息不得推迟其截止时间；防抖中遇到即时唤醒应提前收口
  const keepBoot = resolveExistingWakeUpdate({
    curReason: 'bootstrap',
    nextReason: 'private',
    curPriority: 120,
    nextPriority: 100,
    nowMs: t0 + 100,
    deadlineAt: t0 + 500,
    mergeEnabled: true,
    waitMs: 2000,
    maxWaitMs: 10000,
    normalTargetMs: 500,
    curIsDirect: true,
    nextIsDirect: true,
  });
  assert.equal(keepBoot.action, 'keep');
  assert.equal(keepBoot.finalReason, 'bootstrap');

  const keepReminder = resolveExistingWakeUpdate({
    curReason: 'reminder:daily',
    nextReason: 'keyword:猫猫',
    curPriority: 110,
    nextPriority: 60,
    nowMs: t0 + 100,
    deadlineAt: t0 + 500,
    mergeEnabled: true,
    waitMs: 2000,
    maxWaitMs: 10000,
    normalTargetMs: 2800,
  });
  assert.equal(keepReminder.action, 'keep');
  assert.equal(keepReminder.finalReason, 'reminder:daily');

  const shortenFactCheck = resolveExistingWakeUpdate({
    curReason: 'keyword:猫猫',
    nextReason: 'fact_check',
    curPriority: 60,
    nextPriority: 95,
    nowMs: t0 + 200,
    firstMessageAt: t0,
    deadlineAt: t0 + 2000,
    mergeEnabled: true,
    waitMs: 2000,
    maxWaitMs: 10000,
    normalTargetMs: 2800,
  });
  assert.equal(shortenFactCheck.action, 'shorten');
  assert.equal(shortenFactCheck.finalReason, 'fact_check');
  assert.equal(shortenFactCheck.resetFirstAt, true);
});

test('sticker management (Issue #9): builtin overrides, pack disable, batch actions and persistence', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sticker-mgr-'));
  try {
    const userStickersDir = path.join(tmpDir, 'user-stickers');
    const customDir = path.join(userStickersDir, 'custom');
    fs.mkdirSync(customDir, { recursive: true });
    const userPng = path.join(customDir, 'u1.png');
    const pngBytes = Buffer.from([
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
    fs.writeFileSync(userPng, pngBytes);

    let entries = [
      { id: 'local:hakimi/01_hi.png', url: 'local://hakimi/01_hi.png', desc: '原哈基米', tags: ['哈基米'], source: 'manual', builtin: true },
      { id: 'local:gemini-neko/02_sleep.png', url: 'local://gemini-neko/02_sleep.png', desc: '睡觉猫娘', tags: ['猫娘'], source: 'manual', builtin: true },
      { id: 'local:custom/u1.png', url: 'local://custom/u1.png', desc: '用户图', tags: ['自定义'], source: 'manual', builtin: false },
      { id: 'qq_100', resId: 'qq_100', url: 'https://example.com/100.png', desc: 'QQ原备注', source: 'qq', builtin: false },
    ];
    assert.equal(inferStickerPack('local:hakimi/01_hi.png'), 'hakimi');
    assert.equal(inferStickerPack('qq_100', 'qq'), 'qq');

    // 1) filterStickerEntries 按单张 disabled 与 disabledPacks 过滤，并支持 includeDisabled=true
    const filteredPack = filterStickerEntries(entries, { includeBuiltin: true, disabledPacks: ['gemini-neko'] });
    assert.equal(filteredPack.some((x) => x.id === 'local:gemini-neko/02_sleep.png'), false);
    assert.equal(filteredPack.some((x) => x.id === 'local:hakimi/01_hi.png'), true);
    assert.equal(filterStickerEntries(entries, { includeBuiltin: true, includeDisabled: true, disabledPacks: ['gemini-neko'] }).length, 4);

    // 2) mergeStickerLibrary 保留自定义 descCustomized / disabled / pack，不被 QQ 同步覆写
    const customEdited = entries.map((x) => (x.id === 'qq_100'
      ? { ...x, desc: '用户手改备注', descCustomized: true, disabled: true, pack: 'fav' }
      : x));
    const reSynced = mergeStickerLibrary(customEdited, [{ id: 'qq_100', url: 'https://example.com/100.png', desc: 'QQ上游备注' }], { complete: true });
    const qqHit = reSynced.find((x) => x.id === 'qq_100');
    assert.equal(qqHit.desc, '用户手改备注');
    assert.equal(qqHit.disabled, true);
    assert.equal(qqHit.pack, 'fav');

    // 3) 路由：GET /api/stickers/manage, GET /api/stickers/image, POST /api/stickers/update|delete|batch-action & 403 拦截
    const cfg = { socialV2: { sticker: { includeBuiltinStickers: true, disabledPacks: [] } } };
    let savedCount = 0;
    const handle = createExtensionsAndStickersRoutes({
      getStickerEntries: () => entries,
      setStickerEntries: (next) => { entries = next; },
      syncStickerLibrary: async () => ({ entries }),
      scanLocalStickerEntries: ({ forceIncludeBuiltin } = {}) => (forceIncludeBuiltin
        ? [{ id: 'local:hakimi/01_hi.png', url: 'local://hakimi/01_hi.png', desc: '原哈基米', tags: ['哈基米'], source: 'manual', builtin: true, pack: 'hakimi' }]
        : []),
      saveStickerStoreSafe: () => { savedCount += 1; },
      readStickerImageBuffer: async (e) => (e.id === 'local:custom/u1.png' ? { buffer: pngBytes } : { buffer: pngBytes }),
      USER_STICKERS_DIR: userStickersDir,
      cfg,
      log: () => {},
    });

    // 3.1) 拦截 agent-token 访问管理接口
    let agentStatus = 200;
    await handle(
      { method: 'GET', headers: { 'x-agent-token': 'tok' } },
      {},
      new URL('http://127.0.0.1:3120/api/stickers/manage'),
      { readBody: async () => ({}), sendJson: (_o, sc = 200) => { agentStatus = sc; } },
    );
    assert.equal(agentStatus, 403);

    // 3.2) 分组筛选 + 列表返回
    let manageRes = null;
    await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/stickers/manage?source=builtin&pack=hakimi'),
      { readBody: async () => ({}), sendJson: (o) => { manageRes = o; } },
    );
    assert.equal(manageRes?.ok, true);
    assert.equal(manageRes?.items.length, 1);
    assert.equal(manageRes?.stats.total, 4);

    // 3.3) 单条编辑内置表情备注/标签 + 恢复内置默认
    let updRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/stickers/update'),
      {
        readBody: async () => ({ id: 'local:hakimi/01_hi.png', desc: '改名招手', tags: '开心, 招呼', disabled: true }),
        sendJson: (o) => { updRes = o; },
      },
    );
    assert.equal(updRes?.ok, true);
    assert.equal(updRes?.sticker.desc, '改名招手');
    assert.equal(updRes?.sticker.disabled, true);
    assert.equal(updRes?.sticker.descCustomized, true);
    assert.deepEqual(updRes?.sticker.tags, ['开心', '招呼']);

    let resetRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/stickers/update'),
      { readBody: async () => ({ id: 'local:hakimi/01_hi.png', resetBuiltin: true }), sendJson: (o) => { resetRes = o; } },
    );
    assert.equal(resetRes?.ok, true);
    assert.equal(resetRes?.sticker.desc, '原哈基米');
    assert.equal(resetRes?.sticker.disabled, false);

    // 3.4) 删除内置表情及 QQ 收藏表情均自动转为持久化隐藏（防同步复活）；删除用户导入表情删文件并移出列表
    let delBuiltinRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/stickers/delete'),
      { readBody: async () => ({ id: 'local:hakimi/01_hi.png' }), sendJson: (o) => { delBuiltinRes = o; } },
    );
    assert.equal(delBuiltinRes?.ok, true);
    assert.equal(delBuiltinRes?.mode, 'disabled_builtin');
    assert.equal(entries.find((x) => x.id === 'local:hakimi/01_hi.png')?.disabled, true);

    let delQqRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/stickers/delete'),
      { readBody: async () => ({ id: 'qq_100' }), sendJson: (o) => { delQqRes = o; } },
    );
    assert.equal(delQqRes?.ok, true);
    assert.equal(delQqRes?.mode, 'disabled_qq');
    assert.equal(entries.find((x) => x.id === 'qq_100')?.disabled, true);

    let delUserRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/stickers/delete'),
      { readBody: async () => ({ id: 'local:custom/u1.png' }), sendJson: (o) => { delUserRes = o; } },
    );
    assert.equal(delUserRes?.ok, true);
    assert.equal(delUserRes?.mode, 'deleted');
    assert.equal(delUserRes?.removedFile, true);
    assert.equal(fs.existsSync(userPng), false);

    // 3.5) 整组禁用 togglePack + 批量改组 setPack + 图片二进制读取
    let packRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/stickers/batch-action'),
      { readBody: async () => ({ action: 'togglePack', pack: 'gemini-neko', enabled: false }), sendJson: (o) => { packRes = o; } },
    );
    assert.equal(packRes?.ok, true);
    assert.equal(packRes?.disabled, true);
    assert.deepEqual(cfg.socialV2.sticker.disabledPacks, ['gemini-neko']);

    let setPackRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/stickers/batch-action'),
      { readBody: async () => ({ action: 'setPack', ids: ['qq_100'], pack: 'meme-box' }), sendJson: (o) => { setPackRes = o; } },
    );
    assert.equal(setPackRes?.ok, true);
    assert.equal(entries.find((x) => x.id === 'qq_100')?.pack, 'meme-box');

    let imgHead = null;
    let imgBuf = null;
    await handle(
      { method: 'GET', headers: {} },
      {
        writeHead: (sc, headers) => { imgHead = { sc, headers }; },
        end: (buf) => { imgBuf = buf; },
      },
      new URL('http://127.0.0.1:3120/api/stickers/image?id=qq_100'),
      { readBody: async () => ({}), sendJson: () => {} },
    );
    assert.equal(imgHead?.sc, 200);
    assert.equal(imgHead?.headers?.['content-type'], 'image/png');
    assert.equal(Buffer.isBuffer(imgBuf), true);
    assert.ok(savedCount >= 4);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('backend audit regressions: SSRF 6to4/Teredo zero-compression, reminder cross-midnight & ackDue lock, invalid key filter', () => {
  // 1) IPv6 6to4 零压缩与 Teredo 隧道 SSRF 拦截
  for (const privIp of ['2002:7f00::1', '2002:a00::1', '2002:c0a8::1', '2002:ac10::1', '2001::1']) {
    assert.equal(isPrivateIp(privIp), true, `expected ${privIp} to be treated as private SSRF target`);
  }
  assert.equal(isPrivateIp('2002:0808:0808::1'), false, 'public 6to4 (8.8.8.8) should remain allowed');

  // 2) 闹钟：跨零点容错窗口 + ackDue 写盘失败保锁防 10 连发 + 非法 key 不得返回全站列表
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-rem-reg-'));
  try {
    const rPath = path.join(tmpDir, 'rem.json');
    const store = createReminderStore({ filePath: rPath });
    // 2026-12-08 23:58 北京时间
    const addLate = store.add({
      key: 'private:84047590',
      scheduleType: 'once',
      time: '23:58',
      date: '2026-12-08',
      message: '跨零点单次提醒',
      nowMs: Date.parse('2026-12-08T15:00:00Z'), // BJ 23:00
    });
    assert.equal(addLate.ok, true);
    assert.equal(store.list({ key: 'invalid-non-key' }).length, 0, '传入非法格式 key 时不得泄露出全站闹钟');

    // BJ 2026-12-09 00:01:00 = UTC 2026-12-08T16:01:00Z（晚 3 分钟，仍在 5 分钟容错窗口内）
    const crossMidnightMs = Date.parse('2026-12-08T16:01:00Z');
    const claimed = store.claimDue(crossMidnightMs);
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0]._claim.scheduledDate, '2026-12-08');

    // 破坏文件路径为目录以模拟写盘失败：ackDue 必须保留内存更新与防重入锁，绝不允许后续轮询再重复轰炸
    fs.rmSync(rPath);
    fs.mkdirSync(rPath);
    const ackFail = store.ackDue(claimed[0]._claim, crossMidnightMs);
    assert.equal(ackFail.ok, false);
    assert.equal(store.claimDue(crossMidnightMs + 30_000).length, 0, '写盘失败后同分钟内也不得再次重入轰炸');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('self-updater (Issue #10): GitHub contents API fallback & never spoof local.version on remote fetch failure', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-upd-issue10-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({
      name: 'agy-hakimipara',
      version: '2.7.4',
      repository: { url: 'git+https://github.com/LeisureLake/agy-hakimipara.git' },
    }), 'utf8');
    fs.writeFileSync(path.join(tmpDir, '.install-meta.json'), JSON.stringify({
      version: '2.7.4',
      commitSha: '0e54e3dddc5ab39699ad5475bcfa8322091842e7',
      commitDate: '2026-12-08T13:50:00Z',
      repo: 'LeisureLake/agy-hakimipara',
    }), 'utf8');

    const remoteSha = '7ae46df111111111111111111111111111111111';
    // 1) raw.githubusercontent.com 全部失败，但 api.github.com contents 接口返回 base64 编码的 2.8.0
    const mockFetchWithContents = async (url) => {
      const u = String(url);
      if (u.includes('/commits/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sha: remoteSha,
            commit: { message: 'feat(v2.8.0): test release', committer: { date: '2026-12-08T14:25:00Z' } },
          }),
        };
      }
      if (u.includes('raw.githubusercontent.com')) {
        throw new Error('ECONNRESET raw');
      }
      if (u.includes('/contents/package.json')) {
        const b64 = Buffer.from(JSON.stringify({ version: '2.8.0' }), 'utf8').toString('base64');
        return {
          ok: true,
          status: 200,
          json: async () => ({ encoding: 'base64', content: b64 }),
        };
      }
      return { ok: false, status: 404 };
    };
    const r1 = await checkPluginUpdate({ codeRoot: tmpDir, fetchImpl: mockFetchWithContents });
    assert.equal(r1.ok, true);
    assert.equal(r1.remote.version, '2.8.0');
    assert.equal(r1.remote.shortSha, '7ae46df');
    assert.equal(r1.hasUpdate, true);
    assert.equal(r1.versionBump, true);

    // 2) raw 与 contents 接口均失败时，不得用 local.version (2.7.4) 冒充远端版本
    const mockFetchAllPkgFail = async (url) => {
      const u = String(url);
      if (u.includes('/commits/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sha: remoteSha,
            commit: { message: 'feat(v2.8.0): test release', committer: { date: '2026-12-08T14:25:00Z' } },
          }),
        };
      }
      return { ok: false, status: 502 };
    };
    const r2 = await checkPluginUpdate({ codeRoot: tmpDir, fetchImpl: mockFetchAllPkgFail });
    assert.equal(r2.ok, true);
    assert.equal(r2.remote.version, '');
    assert.equal(r2.remote.displayVersion, '');
    assert.notEqual(r2.remote.version, r2.local.version);
    assert.equal(r2.hasUpdate, true);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
  }
});

test('fault-injection & security regressions: Bili role isolation, collected sticker scope, reminder ack flush recovery, merge deadline monotonicity & self-updater rollback', async () => {
  const { createBilibiliRoutes } = await import('../src/routes/bilibili.js');
  const { createDouyinRoutes } = await import('../src/routes/douyin.js');
  const { createSocialV2MediaRoutes } = await import('../src/routes/social-v2-media.js');
  const { normalizeBiliConfig } = await import('../src/bili-client.js');
  const { stickerForScope } = await import('../src/sticker-lib.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-fault-reg-'));
  try {
    // 1) B 站与抖音服务端身份隔离：主人 vs 白名单好友 vs 评论通知 vs 漫游 vs 缺少身份/伪造自报身份 vs 活跃非主人回合
    const tokenMap = new Map([
      ['tok-owner-bili', { valid: true, kind: 'bili-owner-dm', key: 'bili-dm:8888', mid: '8888' }],
      ['tok-owner-qq', { valid: true, kind: 'qq-owner', key: 'private:10001', mid: '' }],
      ['tok-friend-bili', { valid: true, kind: 'bili-friend-dm', key: 'bili-dm:2233', mid: '2233' }],
      ['tok-inbox-bili', {
        valid: true,
        kind: 'bili-inbox',
        key: 'bili-inbox:5566',
        mid: '5566',
        allowedCommentTargets: [{ bvid: 'BV1xx', oid: '10001', type: 1, root: 'r100', parent: 'p200', allowTopLevel: false }],
      }],
      ['tok-roam-bili', {
        valid: true,
        kind: 'bili-roam',
        key: 'bili-roam',
        mid: '',
        allowedCommentTargets: [{ bvid: 'BV1roam', oid: '20002', type: 1, root: '', parent: '', allowTopLevel: true }],
      }],
      ['tok-group-qq', { valid: true, kind: 'qq-other', key: 'group:999', mid: '' }],
    ]);
    let nonOwnerTurnActive = false;
    const validDesktopTok = 'desktop-owner-secret-abcdef123456';
    const verifyDesktopMock = (reqObj) => {
      if (reqObj?.headers?.['x-agent-self-key']) return false;
      if (nonOwnerTurnActive) return false;
      return reqObj?.headers?.['x-desktop-token'] === validDesktopTok;
    };
    const dmReads = [];
    const dmSends = [];
    const commentSends = [];
    const cfgBili = {
      ownerQQ: '10001',
      bilibili: { enabled: true, ownerMid: '8888', ownerName: '主人', dmWhitelist: ['2233'], allowSendDm: true, allowPublicComment: true },
      douyin: { enabled: true, allowedFriends: ['抖音密友'] },
    };
    const biliHandler = createBilibiliRoutes({
      getCfg: () => cfgBili,
      ROOT: tmpDir,
      readConfigObject: () => cfgBili,
      atomicWriteJson: () => {},
      biliClient: {
        getStatus: async () => ({ loggedIn: true, account: { mid: '8888', uname: '小猫号', level: 6 }, quota: {}, ban: {} }),
        getInbox: async () => ({ ok: true, items: ['secret-inbox'] }),
        getDmHistory: async (mid) => { dmReads.push(mid); return { ok: true, mid, messages: [] }; },
        sendDm: async ({ toMid, text }) => { dmSends.push({ toMid, text }); return { ok: true, toMid }; },
        sendComment: async ({ bvid, message }) => { commentSends.push({ bvid, message }); return { ok: true, bvid, rpid: 'r1' }; },
      },
      normalizeBiliConfig,
      getAllowedBiliMids: () => ['8888', '2233'],
      resolveAgentTokenIdentity: (tok) => tokenMap.get(tok) || { valid: false, kind: 'unknown', key: '', mid: '' },
      hasActiveNonOwnerCatTurn: () => nonOwnerTurnActive,
      verifyDesktopOwnerCall: verifyDesktopMock,
      resolveBiliStickerFilePath: () => '',
      SENSITIVE_RE: /sk-[a-zA-Z0-9]{20,}/,
      appendActivity: () => {},
      log: () => {},
    });
    const douyinHandler = createDouyinRoutes({
      getCfg: () => cfgBili,
      ROOT: tmpDir,
      douyinCdp: { getRuntimeStatus: async () => ({ running: false }) },
      douyinWatch: { getWatchSnapshot: () => ({ running: false }) },
      resolveAgentTokenIdentity: (tok) => tokenMap.get(tok) || { valid: false, kind: 'unknown', key: '', mid: '' },
      hasActiveNonOwnerCatTurn: () => nonOwnerTurnActive,
      verifyDesktopOwnerCall: verifyDesktopMock,
      log: () => {},
    });
    const invokeHandler = async (h, method, urlPath, headers = {}, body = {}) => {
      let status = 200;
      let payload = null;
      await h(
        { method, headers },
        {},
        new URL(`http://127.0.0.1:3120${urlPath}`),
        {
          readBody: async () => body,
          sendJson: (p, code = 200) => { status = code; payload = p; },
        },
      );
      return { status, payload };
    };

    // 缺少身份与自报身份：即使没人忙碌（nonOwnerTurnActive=false），不带身份或仅自报 x-agent-self-key 也必须 403
    assert.equal((await invokeHandler(biliHandler, 'GET', '/api/bili/agent/inbox', { 'x-agent-call': '1' })).status, 403, '无身份调用不得仅因没人忙就判为主人');
    assert.equal((await invokeHandler(douyinHandler, 'GET', '/api/douyin/agent/status', { 'x-agent-call': '1' })).status, 403, '抖音无身份调用必须 403');
    assert.equal((await invokeHandler(biliHandler, 'GET', '/api/bili/agent/inbox', { 'x-agent-call': '1', 'x-agent-self-key': 'private:10001' })).status, 403, '自报主人会话 key 必须被忽略并拒绝');
    assert.equal((await invokeHandler(douyinHandler, 'GET', '/api/douyin/agent/status', { 'x-agent-call': '1', 'x-agent-self-key': 'bili-dm:8888' })).status, 403);

    // 真正桌面主人（持 desktop-owner-token）与 QQ/B站 主人（持会话 token）：无人忙碌时放行，并能看到白名单
    const desktopBiliSt = await invokeHandler(biliHandler, 'GET', '/api/bili/agent/status', { 'x-agent-call': '1', 'x-desktop-token': validDesktopTok });
    assert.equal(desktopBiliSt.status, 200);
    assert.deepEqual(desktopBiliSt.payload.allowMids, ['8888', '2233']);
    assert.equal((await invokeHandler(biliHandler, 'GET', '/api/bili/agent/inbox', { 'x-agent-call': '1', 'x-desktop-token': validDesktopTok })).status, 200);
    assert.equal((await invokeHandler(douyinHandler, 'GET', '/api/douyin/agent/status', { 'x-agent-call': '1', 'x-desktop-token': validDesktopTok })).status, 200);
    assert.equal((await invokeHandler(biliHandler, 'GET', '/api/bili/agent/inbox', { 'x-agent-token': 'tok-owner-qq' })).status, 200);

    // 白名单好友 token：拒绝 inbox、抖音、读主人私信、发给主人、发公开评论；状态接口不返回完整白名单与 ownerMid
    assert.equal((await invokeHandler(biliHandler, 'GET', '/api/bili/agent/inbox', { 'x-agent-token': 'tok-friend-bili' })).status, 403);
    assert.equal((await invokeHandler(douyinHandler, 'GET', '/api/douyin/agent/status', { 'x-agent-token': 'tok-friend-bili' })).status, 403);
    assert.equal((await invokeHandler(biliHandler, 'GET', '/api/bili/agent/dm-history?mid=8888', { 'x-agent-token': 'tok-friend-bili' })).status, 403);
    assert.equal((await invokeHandler(biliHandler, 'POST', '/api/bili/agent/send-dm', { 'x-agent-token': 'tok-friend-bili' }, { toMid: '8888', text: 'hi' })).status, 403);
    assert.equal((await invokeHandler(biliHandler, 'POST', '/api/bili/agent/send-comment', { 'x-agent-token': 'tok-friend-bili' }, { bvid: 'BV1xx', message: 'hi' })).status, 403);
    const friendBiliSt = await invokeHandler(biliHandler, 'GET', '/api/bili/agent/status', { 'x-agent-token': 'tok-friend-bili' });
    assert.equal(friendBiliSt.status, 200);
    assert.equal(friendBiliSt.payload.allowMids, undefined, '非主人状态接口绝不能泄露完整白名单');
    assert.equal(friendBiliSt.payload.ownerMid, undefined, '非主人状态接口绝不能泄露主人 UID');
    assert.equal(friendBiliSt.payload.selfMid, '2233');
    const friendOwnHist = await invokeHandler(biliHandler, 'GET', '/api/bili/agent/dm-history', { 'x-agent-token': 'tok-friend-bili' });
    assert.equal(friendOwnHist.status, 200);
    assert.equal(dmReads.at(-1), '2233');
    const friendOwnSend = await invokeHandler(biliHandler, 'POST', '/api/bili/agent/send-dm', { 'x-agent-token': 'tok-friend-bili' }, { text: '你好呀' });
    assert.equal(friendOwnSend.status, 200);
    assert.equal(dmSends.at(-1).toMid, '2233');

    // 群聊 QQ token：拒绝 inbox、抖音与私信，status 不返回白名单
    assert.equal((await invokeHandler(biliHandler, 'GET', '/api/bili/agent/inbox', { 'x-agent-token': 'tok-group-qq' })).status, 403);
    assert.equal((await invokeHandler(douyinHandler, 'GET', '/api/douyin/agent/status', { 'x-agent-token': 'tok-group-qq' })).status, 403);
    const grpBiliSt = await invokeHandler(biliHandler, 'GET', '/api/bili/agent/status', { 'x-agent-token': 'tok-group-qq' });
    assert.equal(grpBiliSt.payload.allowMids, undefined);

    // 评论通知 token：必须绑定触发它的稿件与楼层，借通知回复其他视频或其他楼层一律 403
    assert.equal((await invokeHandler(biliHandler, 'POST', '/api/bili/agent/send-comment', { 'x-agent-token': 'tok-inbox-bili' }, {
      bvid: 'BV1xx', root: 'r100', parent: 'p200', message: '收到啦',
    })).status, 200);
    assert.equal(commentSends.length, 1);
    assert.equal((await invokeHandler(biliHandler, 'POST', '/api/bili/agent/send-comment', { 'x-agent-token': 'tok-inbox-bili' }, {
      bvid: 'BV999other', root: 'r100', parent: 'p200', message: '试图跨视频发评',
    })).status, 403, '评论通知不得回复无关稿件');
    assert.equal((await invokeHandler(biliHandler, 'POST', '/api/bili/agent/send-comment', { 'x-agent-token': 'tok-inbox-bili' }, {
      bvid: 'BV1xx', root: 'r100', parent: 'p999wrong', message: '试图跨楼层发评',
    })).status, 403, '评论通知不得回复无关楼层');
    assert.equal((await invokeHandler(biliHandler, 'GET', '/api/bili/agent/inbox', { 'x-agent-token': 'tok-inbox-bili' })).status, 403);

    // 漫游 bili-roam token：命名统一且只能评绑定的漫游视频
    assert.equal((await invokeHandler(biliHandler, 'POST', '/api/bili/agent/send-comment', { 'x-agent-token': 'tok-roam-bili' }, {
      bvid: 'BV1roam', message: '哈哈这片绝了',
    })).status, 200);
    assert.equal((await invokeHandler(biliHandler, 'POST', '/api/bili/agent/send-comment', { 'x-agent-token': 'tok-roam-bili' }, {
      bvid: 'BV1notbound', message: '跨片发评',
    })).status, 403);

    // 覆盖两种活跃回合期间（好友回合已入队仍在运行 / 非主人 QQ 回合正在运行）：无主人 token 的宿主调用被阻断，但带合法主人 token 仍放行
    nonOwnerTurnActive = true;
    assert.equal((await invokeHandler(biliHandler, 'GET', '/api/bili/agent/inbox', { 'x-agent-call': '1', 'x-desktop-token': validDesktopTok })).status, 403);
    assert.equal((await invokeHandler(douyinHandler, 'GET', '/api/douyin/agent/status', { 'x-agent-call': '1', 'x-desktop-token': validDesktopTok })).status, 403);
    assert.equal((await invokeHandler(biliHandler, 'GET', '/api/bili/agent/inbox', { 'x-agent-call': '1', 'x-agent-token': 'tok-owner-bili' })).status, 200);
    assert.equal((await invokeHandler(douyinHandler, 'GET', '/api/douyin/agent/status', { 'x-agent-call': '1', 'x-agent-token': 'tok-owner-qq' })).status, 200);
    nonOwnerTurnActive = false;

    // 2) 会话专属收藏表情隔离 + 删除表情先落盘再删文件故障注入
    const scopedEntries = [
      {
        id: 'local:collected/collected_a1b2c3d4e5f6.png',
        url: 'local://collected/collected_a1b2c3d4e5f6.png',
        desc: 'collected_a1b2c3d4e5f6',
        localNote: '789群阿豪专属暗号备注',
        tags: ['暗号'],
        noteScope: 'group:789',
        collectedScope: 'group:789',
        source: 'ai',
      },
      {
        id: 'local:hakimi/01_开心.png',
        url: 'local://hakimi/01_开心.png',
        desc: '开心',
        tags: ['开心'],
        builtin: true,
        source: 'manual',
      },
    ];
    const ctxOtherGroup = buildStickerContext(scopedEntries, 8, 'group:456', {});
    assert.equal(ctxOtherGroup.includes('789群阿豪'), false, '跨群提示词绝不能出现其他群收藏备注');
    assert.equal(ctxOtherGroup.includes('collected_a1b2c3d4e5f6'), false, '会话归属收藏不应泄露给其他群');
    const ctxSameGroup = buildStickerContext(scopedEntries, 8, 'group:789', {});
    assert.equal(ctxSameGroup.includes('789群阿豪专属暗号备注'), true, '原收藏群应正常可见该表情备注');
    void stickerForScope;

    const userStickersDir = path.join(tmpDir, 'user-stickers');
    fs.mkdirSync(path.join(userStickersDir, 'custom'), { recursive: true });
    const userImgFile = path.join(userStickersDir, 'custom', 'keep_on_fail.png');
    fs.writeFileSync(userImgFile, Buffer.from('89504e470d0a1a0a', 'hex'));
    let memStickers = [{ id: 'local:custom/keep_on_fail.png', url: 'local://custom/keep_on_fail.png', desc: '测试图', source: 'manual' }];
    let simulateDiskFail = true;
    const stickerOpsHandler = createExtensionsAndStickersRoutes({
      getStickerEntries: () => memStickers,
      commitStickerEntries: (next) => {
        if (simulateDiskFail) {
          const e = new Error('ENOSPC: disk full');
          e.statusCode = 500;
          throw e;
        }
        memStickers = next;
      },
      USER_STICKERS_DIR: userStickersDir,
      cfg: { socialV2: { sticker: {} } },
    });
    const delFailRes = await invokeHandler(stickerOpsHandler, 'POST', '/api/stickers/delete', {}, { id: 'local:custom/keep_on_fail.png' });
    assert.equal(delFailRes.status, 500, '写盘失败时 /api/stickers/delete 必须返回失败状态码');
    assert.equal(fs.existsSync(userImgFile), true, '写盘失败时不得提前物理删除用户本地表情文件');
    assert.equal(memStickers.length, 1);
    simulateDiskFail = false;
    const delOkRes = await invokeHandler(stickerOpsHandler, 'POST', '/api/stickers/delete', {}, { id: 'local:custom/keep_on_fail.png' });
    assert.equal(delOkRes.status, 200);
    assert.equal(fs.existsSync(userImgFile), false);
    assert.equal(memStickers.length, 0);

    // 3) 定时提醒故障注入：ackDue 时磁盘阻塞失败 -> 同轮不重入 -> 磁盘恢复后补偿刷盘 -> 重启新实例单次提醒不复发
    const remDir = path.join(tmpDir, 'rem-fault');
    fs.mkdirSync(remDir, { recursive: true });
    const remFile = path.join(remDir, 'reminders.json');
    const store1 = createReminderStore({ filePath: remFile });
    const dueTs = Date.parse('2026-12-09T08:30:10+08:00');
    const addedRem = store1.add({
      key: 'private:10001',
      scheduleType: 'once',
      date: '2026-12-09',
      time: '08:30',
      message: '起床测试',
      nowMs: Date.parse('2026-12-09T07:00:00+08:00'),
    });
    assert.equal(addedRem.ok, true);
    const claimed1 = store1.claimDue(dueTs);
    assert.equal(claimed1.length, 1);

    // 故障注入：用同名目录临时顶替目标文件，使 fs.renameSync 必然失败
    const savedJsonText = fs.readFileSync(remFile, 'utf8');
    fs.unlinkSync(remFile);
    fs.mkdirSync(remFile);
    const ackFail = store1.ackDue(claimed1[0]._claim, dueTs);
    assert.equal(ackFail.ok, false, '磁盘替换失败时 ackDue 应如实报告落盘失败');
    assert.equal(store1.hasPendingFlush, true, 'ackDue 落盘失败后必须标记 pendingFlush 待补偿');
    assert.equal(store1.claimDue(dueTs + 30_000).length, 0, '内存态与 inFlight 锁应阻止窗口期内重复触发轰炸');

    // 恢复正常文件，下一次 claimDue 自动补偿刷盘
    fs.rmdirSync(remFile);
    fs.writeFileSync(remFile, savedJsonText, 'utf8');
    assert.equal(store1.claimDue(dueTs + 60_000).length, 0);
    assert.equal(store1.hasPendingFlush, false, '磁盘恢复后应自动完成补偿刷盘');

    // 模拟进程重启：新建实例读取磁盘，确认单次提醒已持久化为 enabled=false，绝不重发
    const storeReloaded = createReminderStore({ filePath: remFile });
    assert.equal(storeReloaded.claimDue(dueTs + 90_000).length, 0, '重启后单次提醒必须保持已停用，不得重复触发');
    assert.equal(storeReloaded.get(addedRem.reminder.id)?.enabled, false);

    // 4) 消息合并单调截止时间：剩余 50ms 的即时唤醒不得被重置为 500ms；三事件序列锁定即时截止时间
    const nowT = 10_000;
    const planNear = resolveExistingWakeUpdate({
      curReason: 'reminder',
      nextReason: 'atMention',
      curPriority: 4,
      nextPriority: 5,
      nowMs: nowT,
      deadlineAt: nowT + 50,
      immediateDeadlineAt: nowT + 50,
      normalTargetMs: 500,
      curIsDirect: false,
      nextIsDirect: true,
    });
    assert.equal(planNear.action, 'keep', '仅剩 50ms 的即时唤醒绝不能被缩短分支重置回 500ms');
    assert.equal(planNear.finalReason, 'atMention');

    // 三事件序列：immediate(500ms 截止) -> 升级为 private(priority 6) -> 再来一条普通合并消息
    const step2 = resolveExistingWakeUpdate({
      curReason: 'fact_check',
      nextReason: 'private',
      curPriority: 5,
      nextPriority: 6,
      nowMs: nowT + 100,
      deadlineAt: nowT + 500,
      immediateDeadlineAt: nowT + 500,
      normalTargetMs: 500,
      curIsDirect: false,
      nextIsDirect: true,
    });
    assert.equal(step2.lockImmediate, true);
    const step3 = resolveExistingWakeUpdate({
      curReason: step2.finalReason, // 'private'（shouldApplyMessageMerge('private') 为 true）
      nextReason: 'private',
      curPriority: 6,
      nextPriority: 6,
      nowMs: nowT + 200,
      firstMessageAt: nowT,
      deadlineAt: nowT + 500,
      immediateDeadlineAt: nowT + 500,
      mergeEnabled: true,
      waitMs: 2000,
      maxWaitMs: 10000,
      normalTargetMs: 500,
      curIsDirect: true,
      nextIsDirect: true,
    });
    assert.equal(step3.action, 'keep', '曾锁定的即时唤醒升级为 private 后，不得被后续消息顺延至 2000ms');

    // 5) sticker.collect 非对象入参保护 + 发图 + @ 权限预检原子扣减
    const cfgCore = { socialV2: { sticker: { enabled: true, collect: { enabled: true, maxPerMinute: 2 } } } };
    const coreHandler = createSocialV2CoreRoutes({
      ROOT: tmpDir,
      cfg: cfgCore,
      readConfigObject: () => ({ socialV2: cfgCore.socialV2 }),
      atomicWriteJson: () => {},
      socialV2: { conversations: new Map() },
      refreshDefaultWakeConfigV2: () => {},
      rearmAllProactiveV2: () => {},
      log: () => {},
    });
    const badCollectRes = await invokeHandler(coreHandler, 'POST', '/api/socialV2/config', {}, {
      sticker: { collect: 'invalid-string' },
    });
    assert.equal(badCollectRes.status, 200);
    assert.equal(typeof cfgCore.socialV2.sticker.collect, 'object');
    assert.equal(cfgCore.socialV2.sticker.collect.maxPerMinute, 2);

    const permMgr = createBotPermissionsManager({ stateDir: path.join(tmpDir, 'perm-preflight') });
    permMgr.updateConfig({
      global: { sendImage: true, atMention: false },
      limits: { maxImagesPerTurn: 1 },
    });
    const mediaHandler = createSocialV2MediaRoutes({
      cfg: { allow: { groups: ['101'] }, socialV2: { tools: { sendGeneratedImage: true } } },
      currentMode: 'reserved2',
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      botPermissions: permMgr,
      sendGeneratedImageV2: async () => ({ messageId: 'm1' }),
      log: () => {},
      appendActivity: () => {},
    });
    const blockedAtImg = await invokeHandler(
      mediaHandler,
      'POST',
      '/api/socialV2/send-generated-image',
      { 'x-agent-token': 'tok' },
      { key: 'group:101', imagePath: '/tmp/a.png', atUserId: '10002' },
    );
    assert.equal(blockedAtImg.status, 403, '@ 被禁止时应拒绝请求');
    // 去掉 @ 后再次发送图片，验证刚才被拒的请求没有白扣仅有的 1 张图片配额
    const retryImgNoAt = await invokeHandler(
      mediaHandler,
      'POST',
      '/api/socialV2/send-generated-image',
      { 'x-agent-token': 'tok' },
      { key: 'group:101', imagePath: '/tmp/a.png' },
    );
    assert.equal(retryImgNoAt.status, 200, '预检失败的请求不得提前消耗本轮图片发送配额');

    // 5b) 自拍 send-self-image 与 send-generated-image 素材/发送失败时不得提前消耗当轮发图额度
    const permMediaFail = createBotPermissionsManager({ stateDir: path.join(tmpDir, 'perm-media-fail') });
    permMediaFail.updateConfig({
      global: { sendImage: true },
      limits: { maxImagesPerTurn: 1 },
    });
    let shouldSelfFail = true;
    const mediaFailHandler = createSocialV2MediaRoutes({
      cfg: { allow: { groups: ['101'] }, socialV2: { tools: { sendSelfImage: true, sendGeneratedImage: true } } },
      currentMode: 'reserved2',
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      botPermissions: permMediaFail,
      sendSelfImageV2: async () => {
        if (shouldSelfFail) throw new Error('自拍图片损坏或缺失');
        return { messageId: 'self-ok' };
      },
      sendGeneratedImageV2: async () => ({ messageId: 'gen-ok' }),
      log: () => {},
      appendActivity: () => {},
    });
    const failedSelf = await invokeHandler(mediaFailHandler, 'POST', '/api/socialV2/send-self-image', { 'x-agent-token': 'tok' }, { key: 'group:101' });
    assert.equal(failedSelf.status, 500);
    shouldSelfFail = false;
    const okSelf = await invokeHandler(mediaFailHandler, 'POST', '/api/socialV2/send-self-image', { 'x-agent-token': 'tok' }, { key: 'group:101' });
    assert.equal(okSelf.status, 200, '前一次自拍素材校验失败不得消耗本轮仅有 1 张的发图配额');
    const overQuotaGen = await invokeHandler(mediaFailHandler, 'POST', '/api/socialV2/send-generated-image', { 'x-agent-token': 'tok' }, { key: 'group:101', imagePath: '/tmp/b.png' });
    assert.equal(overQuotaGen.status, 403, '真正发出 1 张后第 2 张才触发单轮配额拦截');

    // 5c) 旧版仅带 noteScope（无 collectedScope）的群 A 收藏：控制台只改分组，群 A 可用，群 B 列表/提示词/读图/改备注全部隔离，且仅显式 makePublic 才公开
    const legacyGroupAEntry = {
      id: 'local:collected/群A旧备注_秘密暗号.png',
      url: 'local://collected/群A旧备注_秘密暗号.png',
      desc: '群A旧备注_秘密暗号',
      localNote: '群A私密备注',
      tags: ['群A暗号'],
      usage: '仅群A用',
      noteScope: 'group:111',
      source: 'ai',
      pack: 'collected',
    };
    let legacyEntries = [legacyGroupAEntry];
    const cfgStickerPriv = { socialV2: { sticker: { enabled: true, disabledPacks: [] } } };
    const cfgFilePriv = path.join(tmpDir, 'priv-sticker-cfg.json');
    fs.writeFileSync(cfgFilePriv, JSON.stringify({ socialV2: { sticker: { disabledPacks: [] } } }), 'utf8');
    let failPackDisk = false;
    const privStickerOps = createExtensionsAndStickersRoutes({
      ROOT: tmpDir,
      cfg: cfgStickerPriv,
      getStickerEntries: () => legacyEntries,
      commitStickerEntries: (next) => { legacyEntries = next; },
      USER_STICKERS_DIR: userStickersDir,
      readConfigObject: () => JSON.parse(fs.readFileSync(cfgFilePriv, 'utf8')),
      atomicWriteJson: (_fp, obj) => {
        if (failPackDisk) throw new Error('EIO disk write error');
        fs.writeFileSync(cfgFilePriv, JSON.stringify(obj), 'utf8');
      },
    });
    // 控制台编辑弹窗只改分组（但按页面习惯把原 desc/localNote/tags/usage 一并提交，未传 makePublic）
    const updPackOnly = await invokeHandler(privStickerOps, 'POST', '/api/stickers/update', {}, {
      id: legacyGroupAEntry.id,
      disabled: false,
      pack: 'favorite',
      desc: legacyGroupAEntry.desc,
      localNote: legacyGroupAEntry.localNote,
      tags: legacyGroupAEntry.tags.join(', '),
      usage: legacyGroupAEntry.usage,
    });
    assert.equal(updPackOnly.status, 200);
    assert.equal(getStickerPrivacyScope(legacyEntries[0]), 'group:111', '只改分组或原值提交绝不能把群A收藏变成 global');
    assert.equal(filterStickerEntries(legacyEntries, { currentKey: 'group:111' }).length, 1, '群A仍可正常使用');
    assert.equal(filterStickerEntries(legacyEntries, { currentKey: 'group:222' }).length, 0, '群B列表不可见');
    assert.equal(buildStickerContext(legacyEntries, 8, 'group:222', {}).includes('群A'), false, '群B提示词不可见');
    assert.equal(formatStickerList(legacyEntries, '', 20, 'group:222').matched, 0, '群B搜索列表不可探测');
    assert.equal(stickerForScope(legacyEntries[0], 'group:222'), null, '群B即使直传 ID 也不能读取');

    // 验证 /api/socialV2/sticker-image、sticker-note、sticker-remark 对群B一律拒绝，对群A正常
    const privMediaHandler = createSocialV2MediaRoutes({
      cfg: { allow: { groups: ['111', '222'] }, socialV2: { sticker: { enabled: true }, tools: { getStickerImage: true, stickerNote: true, setStickerRemark: true } } },
      currentMode: 'reserved2',
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      stickerEnabled: () => true,
      getStickerImageData: async (sid, k) => {
        const hit = filterStickerEntries(legacyEntries, { currentKey: k }).find((e) => e.id === sid);
        if (!hit) throw new Error(`找不到表情 ${sid}`);
        return hit;
      },
      readStickerImageBuffer: async () => ({
        buffer: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex'),
      }),
      MAX_MEDIA_PIXELS: 10_000_000,
      toModelMedia: async (b, m) => ({ ok: true, buffer: b, mimeType: m }),
      applyStickerNoteV2: (sid, n, _t, _u, k) => {
        const vis = filterStickerEntries(legacyEntries, { currentKey: k }).find((e) => e.id === sid);
        if (!vis) return null;
        return { ...vis, localNote: n || vis.localNote };
      },
      setStickerRemarkV2: async (sid, rem, k) => {
        const vis = filterStickerEntries(legacyEntries, { currentKey: k }).find((e) => e.id === sid);
        if (!vis) {
          const e = new Error(`找不到表情 ${sid}`);
          e.statusCode = 404;
          throw e;
        }
        return { ...vis, desc: rem };
      },
      log: () => {},
    });
    const bImgRes = await invokeHandler(
      privMediaHandler,
      'GET',
      `/api/socialV2/sticker-image?key=group:222&stickerId=${encodeURIComponent(legacyGroupAEntry.id)}`,
      { 'x-agent-token': 'tok' },
    );
    assert.notEqual(bImgRes.status, 200, '群B即使知道 ID 也不能读取群A收藏图片');
    const bNoteRes = await invokeHandler(privMediaHandler, 'POST', '/api/socialV2/sticker-note', { 'x-agent-token': 'tok' }, {
      key: 'group:222', stickerId: legacyGroupAEntry.id, note: '篡改',
    });
    assert.equal(bNoteRes.status, 404, '群B不能按 ID 修改群A收藏备注');
    const bRemarkRes = await invokeHandler(privMediaHandler, 'POST', '/api/socialV2/sticker-remark', { 'x-agent-token': 'tok' }, {
      key: 'group:222', stickerId: legacyGroupAEntry.id, remark: '篡改desc',
    });
    assert.equal(bRemarkRes.status, 404, '群B不能按 ID 修改群A收藏desc');
    const aNoteRes = await invokeHandler(privMediaHandler, 'POST', '/api/socialV2/sticker-note', { 'x-agent-token': 'tok' }, {
      key: 'group:111', stickerId: legacyGroupAEntry.id, note: '群A更新备注',
    });
    assert.equal(aNoteRes.status, 200, '群A可正常读取和更新自己收藏的备注');

    // 只有用户显式传 makePublic: true 才开放全局可见
    await invokeHandler(privStickerOps, 'POST', '/api/stickers/update', {}, { id: legacyGroupAEntry.id, makePublic: true });
    assert.equal(filterStickerEntries(legacyEntries, { currentKey: 'group:222' }).length, 1);

    // #7 表情分组启停先写盘后改内存：写盘失败时内存 disabledPacks 不变，磁盘恢复后可立即重试成功
    failPackDisk = true;
    const packFailRes = await invokeHandler(privStickerOps, 'POST', '/api/stickers/batch-action', {}, {
      action: 'togglePack', pack: 'favorite', enabled: false,
    });
    assert.equal(packFailRes.status, 500, '配置写盘失败时 togglePack 必须返回失败');
    assert.deepEqual(cfgStickerPriv.socialV2.sticker.disabledPacks, [], '写盘失败不得更新内存中的 disabledPacks');
    failPackDisk = false;
    const packOkRes = await invokeHandler(privStickerOps, 'POST', '/api/stickers/batch-action', {}, {
      action: 'togglePack', pack: 'favorite', enabled: false,
    });
    assert.equal(packOkRes.status, 200);
    assert.deepEqual(cfgStickerPriv.socialV2.sticker.disabledPacks, ['favorite']);

    // #6 消息合并低优即时事件不推迟：atMention 即将到期（剩 120ms）+ group_increase 到达 -> keep
    const tLow = 50_000;
    const immLowRes = resolveExistingWakeUpdate({
      curReason: 'atMention',
      nextReason: 'group_increase',
      curPriority: 80,
      nextPriority: 10,
      nowMs: tLow,
      deadlineAt: tLow + 120,
      immediateDeadlineAt: tLow + 120,
      normalTargetMs: 500,
      curIsDirect: true,
      nextIsDirect: false,
    });
    assert.equal(immLowRes.action, 'keep', '低优先级即时事件绝不可将已排定的唤醒截止时间往后推');
    assert.equal(immLowRes.lockImmediate, true);

    // #9 提醒验收三态验证：桥接暂存（不 ackDue）-> 引擎接单（ackDue 且支持失败补写）-> QQ 发送成功（幂等防重）
    const triDir = path.join(tmpDir, 'rem-tri-state');
    const triStore = createReminderStore({ filePath: path.join(triDir, 'reminders.json') });
    const triDue = Date.parse('2026-12-09T09:00:05+08:00');
    triStore.add({
      key: 'group:888001',
      scheduleType: 'once',
      date: '2026-12-09',
      time: '09:00',
      message: '三态检验提醒',
      nowMs: Date.parse('2026-12-09T08:00:00+08:00'),
    });
    // 1) 桥接暂存：不得确认 ackDue，下轮仍可领取
    const outQueued = await dispatchDueReminders({
      store: triStore,
      nowMs: triDue,
      deliverFn: async () => ({ ok: true, queued: true, deliveryState: 'queued_in_bridge' }),
    });
    assert.equal(outQueued[0].deliveryState, 'queued_in_bridge');
    assert.equal(outQueued[0].acked, false);
    assert.equal(triStore.list()[0].enabled, true);

    // 2) 引擎接单 / QQ 发送成功：确已交办并 ackDue
    const outAccepted = await dispatchDueReminders({
      store: triStore,
      nowMs: triDue + 1000,
      deliverFn: async () => ({ ok: true, deliveryState: 'accepted_by_engine' }),
    });
    assert.equal(outAccepted[0].deliveryState, 'accepted_by_engine');
    assert.equal(outAccepted[0].acked, true);
    assert.equal(triStore.list()[0].enabled, false);
    // 3) 重复调度校验：不会重复投递
    const outDup = await dispatchDueReminders({
      store: triStore,
      nowMs: triDue + 2000,
      deliverFn: async () => ({ ok: true, deliveryState: 'sent_to_qq' }),
    });
    assert.equal(outDup.length, 0);

    // 6) self-updater 故障注入回滚：覆盖生产目录后校验阶段抛错时，必须原子恢复旧版代码与 package.json
    const prodDir = path.join(tmpDir, 'prod-plugin');
    const upstreamDir = path.join(tmpDir, 'upstream-plugin');
    const buildMinimalPluginTree = (dir, ver, marker) => {
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'sidecars', 'cat_studio'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'node_modules', '@modelcontextprotocol', 'sdk'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
        name: 'agy-hakimipara',
        version: ver,
        dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' },
      }), 'utf8');
      fs.writeFileSync(path.join(dir, 'src', 'bridge.js'), `// ${marker}\n`, 'utf8');
      fs.writeFileSync(path.join(dir, 'src', 'codex-imagegen.js'), `// ${marker}\n`, 'utf8');
      fs.writeFileSync(path.join(dir, 'src', 'mcp-onebot-safe.js'), `// ${marker}\n`, 'utf8');
      fs.writeFileSync(path.join(dir, 'src', 'mcp-console-app.js'), `// ${marker}\n`, 'utf8');
      fs.writeFileSync(path.join(dir, 'sidecars', 'cat_studio', 'main.mjs'), `// ${marker}\n`, 'utf8');
      fs.writeFileSync(path.join(dir, 'public', 'console.html'), `<html>${marker}</html>`, 'utf8');
      fs.writeFileSync(path.join(dir, 'hooks', 'hooks.json'), '{}', 'utf8');
    };
    buildMinimalPluginTree(prodDir, '2.8.0', 'OLD_GOOD_BUILD');
    buildMinimalPluginTree(upstreamDir, '2.9.0', 'NEW_BROKEN_BUILD');

    await assert.rejects(
      () => performOnlineUpdate({
        codeRoot: prodDir,
        targetPluginDir: prodDir,
        sourceTarballDir: upstreamDir,
        _beforeFinalizeTestHook: async ({ dstDir }) => {
          // 确认此刻新文件确实已考入 dstDir，然后注入致命损坏触发回滚
          assert.match(fs.readFileSync(path.join(dstDir, 'src', 'bridge.js'), 'utf8'), /NEW_BROKEN_BUILD/);
          fs.unlinkSync(path.join(dstDir, 'src', 'mcp-onebot-safe.js'));
        },
      }),
      /下载的更新包不完整/,
    );
    assert.equal(JSON.parse(fs.readFileSync(path.join(prodDir, 'package.json'), 'utf8')).version, '2.8.0', '更新失败后 package.json 必须回滚至旧版本');
    assert.match(fs.readFileSync(path.join(prodDir, 'src', 'bridge.js'), 'utf8'), /OLD_GOOD_BUILD/, '更新失败后 src/bridge.js 必须恢复为旧版完好代码');
    assert.equal(fs.existsSync(path.join(prodDir, 'src', 'mcp-onebot-safe.js')), true, '更新失败后被破坏的关键文件必须从回滚备份中恢复');

    // 6b) 依赖有变化时模拟旧 node_modules 备份失败：必须中止更新、保留唯一旧依赖并回滚已改源码
    fs.writeFileSync(path.join(prodDir, 'node_modules', '@modelcontextprotocol', 'sdk', 'keep.txt'), 'OLD_DEP', 'utf8');
    fs.writeFileSync(path.join(upstreamDir, 'node_modules', '@modelcontextprotocol', 'sdk', 'new.txt'), 'NEW_DEP', 'utf8');
    fs.writeFileSync(path.join(upstreamDir, 'package.json'), JSON.stringify({
      name: 'agy-hakimipara',
      version: '2.9.0',
      dependencies: { '@modelcontextprotocol/sdk': '^2.0.0' },
    }), 'utf8');
    await assert.rejects(
      () => performOnlineUpdate({
        codeRoot: prodDir,
        targetPluginDir: prodDir,
        sourceTarballDir: upstreamDir,
        _depsBackupTestHook: async () => {
          throw new Error('EPERM: resource busy');
        },
      }),
      /备份旧版 node_modules 失败/,
    );
    assert.equal(fs.readFileSync(path.join(prodDir, 'node_modules', '@modelcontextprotocol', 'sdk', 'keep.txt'), 'utf8'), 'OLD_DEP', '备份失败时绝不能删除唯一可用的旧 node_modules');
    assert.match(fs.readFileSync(path.join(prodDir, 'src', 'bridge.js'), 'utf8'), /OLD_GOOD_BUILD/, '依赖备份失败时已同步的源码必须完整回滚');
    assert.equal(JSON.parse(fs.readFileSync(path.join(prodDir, 'package.json'), 'utf8')).version, '2.8.0');

    // 6c) 依赖替换成功后的最终校验失败：验证旧 node_modules 与旧源码一起完整恢复
    await assert.rejects(
      () => performOnlineUpdate({
        codeRoot: prodDir,
        targetPluginDir: prodDir,
        sourceTarballDir: upstreamDir,
        _beforeFinalizeTestHook: async ({ dstDir }) => {
          assert.equal(fs.existsSync(path.join(dstDir, 'node_modules', '@modelcontextprotocol', 'sdk', 'new.txt')), true);
          fs.unlinkSync(path.join(dstDir, 'src', 'mcp-onebot-safe.js'));
        },
      }),
      /下载的更新包不完整/,
    );
    assert.equal(fs.readFileSync(path.join(prodDir, 'node_modules', '@modelcontextprotocol', 'sdk', 'keep.txt'), 'utf8'), 'OLD_DEP', '依赖更新后失败必须恢复旧版 node_modules');

    // 6d) 回滚本身也发生文件占用失败时，必须报告具体错误并保留恢复材料目录
    let retainedRollbackDir = '';
    await assert.rejects(
      () => performOnlineUpdate({
        codeRoot: prodDir,
        targetPluginDir: prodDir,
        sourceTarballDir: upstreamDir,
        _beforeFinalizeTestHook: async ({ dstDir }) => {
          fs.unlinkSync(path.join(dstDir, 'src', 'mcp-onebot-safe.js'));
        },
        _rollbackInjectTestHook: async ({ rel, bakItem }) => {
          if (rel === 'package.json') {
            retainedRollbackDir = path.dirname(bakItem);
            throw new Error('EBUSY: rollback target locked');
          }
        },
      }),
      /回滚未完全成功.*恢复材料已保留在/,
    );
    assert.ok(retainedRollbackDir && fs.existsSync(retainedRollbackDir), '回滚失败时必须保留恢复材料目录以便人工恢复');
    try { fs.rmSync(path.dirname(retainedRollbackDir), { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
  }
});
