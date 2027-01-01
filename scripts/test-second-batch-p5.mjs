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
import vm from 'node:vm';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { readBridgeSourceTree } from './helpers/read-bridge-source.mjs';
import {
  applySystemProxyToEnv,
  parseWindowsProxyServer,
  proxyAwareFetch,
  shouldBypassProxy,
} from '../src/system-proxy.js';
import { createBotPermissionsManager } from '../src/bot-permissions.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createDouyinWatchManager } from '../src/douyin-watch.js';
import {
  DEFAULT_SEMANTIC_AUX_CONFIG,
  createSemanticAuxClient,
  maskSemanticAuxConfig,
  normalizeSemanticAuxConfig,
} from '../src/semantic-backend.js';
import { buildMcpConsoleHtml } from '../src/mcp-console-app.js';
import { createConsoleAdminRoutes } from '../src/routes/console-admin.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { createAgyDailySchedule, getBeijingParts } from '../src/agy-daily-schedule.js';
import { buildResearchPrompt, parseExtractionJson, parseResearchJson } from '../src/slang-learner.js';
import { createExtensionManager } from '../src/extensions-loader.js';
import { buildStickerContext, formatStickerList } from '../src/sticker-lib.js';
import { createExtensionsAndStickersRoutes } from '../src/routes/extensions-and-stickers.js';
import {
  DEFAULT_STUDIO_CONFIG,
  OUTFIT_EXTRACT_STYLES,
  buildComfyUiWorkflow,
  buildOutfitExtractionPrompt,
  createRefImageStore,
  generateImageViaComfyUi,
  generateImageViaOpenAiCompat,
  probeLocalComfyUi,
  probeOpenAiCompatModels,
  validateLocalComfyUiUrl,
} from '../src/ref-image-lib.js';
import { Readable } from 'node:stream';
import { isPrivateIp } from '../src/safe-fetch.js';
import { AgyApiClient, buildAgyCliEnv } from '../src/agy-client.js';
import { buildStickerStrategyHint } from '../src/sticker-lib.js';
import { decide as guardDecide } from '../cat-workspace/.agents/plugins/qq-cat-runtime/guard-hook.mjs';

// 第二批核心能力并发分片套件 (5/6，共 30 组测试)
test('qq_list_stickers: compact 精简字段/预算防截断与 pack 分组筛选', () => {
  const longUrl = 'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=' + 'a'.repeat(280);
  const sampleEntries = [];
  for (let i = 0; i < 80; i += 1) {
    sampleEntries.push({
      id: `qq_${i}`,
      resId: `res_${i}`,
      md5: `ABCDEF00000000${String(i).padStart(2, '0')}`,
      url: longUrl,
      source: 'qq',
      pack: 'qq',
      desc: `QQ表情说明_${i}_${'长描述'.repeat(18)}`,
      localNote: `本地笔记_${i}_${'备注文本'.repeat(18)}`,
      tags: ['标签1', '标签2', '标签3', '标签4', '标签5', '标签6', '标签7'],
      usage: `使用场景_${i}_${'说明'.repeat(20)}`,
    });
    sampleEntries.push({
      id: `local:gemini-neko/cat_${i}.png`,
      source: 'manual',
      pack: 'gemini-neko',
      desc: `猫娘表情_${i}`,
      tags: ['猫娘', '可爱'],
    });
    sampleEntries.push({
      id: `local:hakimi/hkm_${i}.png`,
      source: 'manual',
      pack: 'hakimi',
      desc: `哈基米表情_${i}`,
      tags: ['哈基米'],
    });
  }

  // 1. 240 条超长 URL 表情开启 compact + maxChars=6000，总序列化体积严格小于 7000 字符且不含冗长字段
  const compactRes = formatStickerList(sampleEntries, '', 100, 'qq:group:12345', { compact: true, maxChars: 6000 });
  assert.equal(compactRes.total, 240);
  assert.equal(compactRes.matched, 240);
  assert.equal(compactRes.truncated, true);
  assert.ok(compactRes.stickers.length >= 1);
  assert.equal(compactRes.packs.qq, 80);
  assert.equal(compactRes.packs['gemini-neko'], 80);
  assert.equal(compactRes.packs.hakimi, 80);
  assert.ok(JSON.stringify(compactRes).length < 7000, 'compact 输出应控制在预算内防宿主截断');
  const firstCompact = compactRes.stickers[0];
  assert.ok(firstCompact.id);
  assert.ok(firstCompact.pack);
  assert.equal('url' in firstCompact, false);
  assert.equal('md5' in firstCompact, false);
  assert.equal('resId' in firstCompact, false);

  // 2. pack 分组筛选精确过滤
  const qqOnly = formatStickerList(sampleEntries, '', 20, 'qq:group:12345', { pack: 'qq', compact: true });
  assert.equal(qqOnly.matched, 80);
  assert.equal(qqOnly.pack, 'qq');
  assert.ok(qqOnly.stickers.length > 0 && qqOnly.stickers.every((s) => s.pack === 'qq'));

  const nekoOnly = formatStickerList(sampleEntries, '', 20, 'qq:group:12345', { pack: 'gemini-neko', compact: true });
  assert.equal(nekoOnly.matched, 80);
  assert.equal(nekoOnly.pack, 'gemini-neko');
  assert.ok(nekoOnly.stickers.length > 0 && nekoOnly.stickers.every((s) => s.pack === 'gemini-neko'));

  // 3. MCP 与路由接线验证
  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  assert.match(mcpSrc, /'qq_list_stickers'[\s\S]{0,1200}pack:\s*z\.string\(\)\.optional\(\)/);
  assert.match(mcpSrc, /'qq_list_stickers'[\s\S]{0,1800}compact:\s*true/);
  const mediaSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'social-v2-media.js'), 'utf8');
  const routeSlice = mediaSrc.slice(mediaSrc.indexOf("'/api/socialV2/sticker-list'"), mediaSrc.indexOf("'/api/stickers'"));
  assert.match(routeSlice, /pack/);
  assert.match(routeSlice, /maxChars:\s*6000/);
});

test('live.js: 内部动作挂载到工具列表容器且提取 qq_send_message 多条消息到思考结果框', () => {
  const livePath = path.join(process.cwd(), 'public', 'views', 'live.js');
  const liveSrc = fs.readFileSync(livePath, 'utf8');
  const cssSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'styles', 'components.css'), 'utf8');

  // 1. 布局顺序：decisionEl -> toolsSummaryEl -> toolsListEl -> footerEl，且工具卡挂载到 view.toolsListEl
  assert.match(liveSrc, /card\.append\(head,\s*promptEl,\s*bodyEl,\s*activityEl,\s*decisionEl,\s*toolsSummaryEl,\s*toolsListEl,\s*footerEl\)/);
  assert.match(liveSrc, /\(view\.toolsListEl \|\| view\.bodyEl\)\.appendChild\(card\)/);
  assert.match(cssSrc, /\.live-tools-list\s*\{/);

  // 2. 通过 vm 实测 extractLiveSpokenEntries 对 qq_send_message / qq_send_sticker / 非说话工具的提取结果
  const noopEl = () => ({ addEventListener: () => {}, classList: { add: () => {}, remove: () => {}, toggle: () => {} }, dataset: {}, style: {}, appendChild: () => {}, append: () => {}, replaceChildren: () => {}, children: [] });
  const ctx = vm.createContext({
    document: { getElementById: () => noopEl(), querySelectorAll: () => [] },
    window: { addEventListener: () => {} },
    localStorage: { getItem: () => '', setItem: () => {} },
    requestAnimationFrame: (fn) => fn(),
    setInterval: () => 0,
    clearInterval: () => {},
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    JSON,
    Date,
  });
  vm.runInContext(liveSrc, ctx, { filename: 'live.js' });

  const multiMsgs = [...ctx.extractLiveSpokenEntries('qq_send_message', {
    messages: ['哥哥', '在吗', '哇这娃好大一只，放车后座带出门兜风呢？'],
    gapMode: 'auto',
  })];
  assert.deepEqual(multiMsgs, ['哥哥', '在吗', '哇这娃好大一只，放车后座带出门兜风呢？']);

  const jsonStrMsgs = [...ctx.extractLiveSpokenEntries('qq_send_message', JSON.stringify({
    messages: JSON.stringify(['第一条', '第二条']),
    stickerId: 'local:hakimi/01_wave.png',
  }))];
  assert.deepEqual(jsonStrMsgs, ['第一条', '第二条', '🖼️ 附带表情：local:hakimi/01_wave.png']);

  const stickerMsg = [...ctx.extractLiveSpokenEntries('qq_send_sticker', { stickerId: 'local:hakimi/01.png' })];
  assert.deepEqual(stickerMsg, ['🖼️ 发送表情：local:hakimi/01.png']);

  const nonSpeech = [...ctx.extractLiveSpokenEntries('read_file', { Path: 'a.png' })];
  assert.deepEqual(nonSpeech, []);
});

test('security P0 batch (P0-1 ~ P0-6): 全量钩子、会话隔离、防隐式提权、日报穿越、生图SSRF、通用通道超时止血', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p0-sec-'));
  try {
    // P0-1: 根目录 hooks.json 必须全匹配 *
    const rootHooks = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'hooks.json'), 'utf8'));
    const preMatcher = rootHooks?.['qq-cat-client-sandbox']?.PreToolUse?.[0]?.matcher;
    assert.equal(preMatcher, '*');

    // P0-2: guard-hook.mjs 跨会话 brain 读取拒止 + AbsolutePath/Path 遮蔽拒止
    const cidA = '11111111-2222-3333-4444-555555555555';
    const cidB = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const myBrainImg = path.join(os.homedir(), '.gemini', 'antigravity', 'brain', cidA, 'cat.png');
    const otherBrainImg = path.join(os.homedir(), '.gemini', 'antigravity', 'brain', cidB, 'secret.png');
    assert.equal(guardDecide({
      conversationId: cidA,
      toolCall: { name: 'read_file', args: { Path: myBrainImg } },
    }).decision, 'allow');
    assert.equal(guardDecide({
      conversationId: cidA,
      toolCall: { name: 'read_file', args: { Path: otherBrainImg } },
    }).decision, 'deny');
    assert.equal(guardDecide({
      toolCall: { name: 'read_file', args: { Path: myBrainImg } },
    }).decision, 'deny');
    assert.equal(guardDecide({
      conversationId: cidA,
      toolCall: {
        name: 'read_file',
        args: { AbsolutePath: myBrainImg, Path: path.join(process.cwd(), 'package.json') },
      },
    }).decision, 'deny');

    // P0-3: mcp-onebot-safe.js (+ runtime-config-and-http.js) 通用 agentHeaders 不得隐式带 x-desktop-token；bridge.js 补齐三盲区
    const mcpSrc = [
      fs.readFileSync(path.join(process.cwd(), 'src', 'onebot-mcp', 'runtime-config-and-http.js'), 'utf8'),
      fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8'),
    ].join('\n');
    const agentHeadersBlock = mcpSrc.slice(mcpSrc.indexOf('function agentHeaders('), mcpSrc.indexOf('function agentApiLongPoll('));
    assert.equal(/readDesktopOwnerToken|x-desktop-token/.test(agentHeadersBlock), false);
    assert.match(mcpSrc, /function desktopOwnerHeaders\(/);
    const dListSlice = mcpSrc.slice(mcpSrc.indexOf("'desktop_hakimi_memory_list'"), mcpSrc.indexOf("'desktop_hakimi_memory_add'"));
    assert.match(dListSlice, /desktopOwnerHeaders\(\)/);

    const bridgeSrc = readBridgeSourceTree(process.cwd());
    assert.match(bridgeSrc, /if \(activeSemanticAuxTurns > 0\) return true;/);
    assert.equal(bridgeSrc.includes('if (sid === slangLearnerSessionId) continue;'), false);
    assert.match(bridgeSrc, /biliRuntime\.activeTurns\.clear\(\);/);

    // P0-4: 抖音日报严格校验 YYYY-MM-DD，GET 只读不写盘
    const dw = createDouyinWatchManager({
      stateDir: path.join(tmpDir, 'dw'),
      getConfig: () => ({ enabled: true }),
      cdp: {},
      decideFn: async () => ({ action: 'next' }),
    });
    assert.throws(() => dw.generateDailyReport('../../cat-workspace/AGENTS'), /YYYY-MM-DD/);
    const roReport = dw.generateDailyReport('2026-12-09', Date.now(), { persist: false });
    assert.equal(roReport.ok, true);
    assert.equal(roReport.path, '');
    assert.equal(fs.existsSync(path.join(tmpDir, 'dw', 'douyin-reports', '2026-12-09.md')), false);

    // P0-5: OpenAI 兼容生图 item.url 禁止私网/环回 SSRF
    let ssrfFetched = false;
    await assert.rejects(
      generateImageViaOpenAiCompat({
        baseUrl: 'https://img.example.test',
        apiKey: 'k1',
        prompt: 'test',
        outputDir: path.join(tmpDir, 'img-out'),
        fetchImpl: async (urlStr) => {
          const u = String(urlStr);
          if (u.endsWith('/images/generations')) {
            return new Response(JSON.stringify({ data: [{ url: 'http://127.0.0.1:3120/api/status' }] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          ssrfFetched = true;
          return new Response(Buffer.from([1, 2, 3]), { status: 200 });
        },
      }),
      /内网|回环|禁止|Private|loopback/i,
    );
    assert.equal(ssrfFetched, false);

    // P0-6: 通用通道超时中止底层回合且 pumpMux 仅在无等待者时清理 listener
    assert.match(bridgeSrc, /await api\.stopSessionWork\?\.\(sessionId\)/);
    assert.match(bridgeSrc, /frame\.sessionId !== slangLearnerSessionId && !\(learnerWaiters\.get\(frame\.sessionId\)\?\.length > 0\)/);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('security P1 batch-1: 跨平台前缀闭环、client-guard主人兼容、B站/日程/音视频鉴权、NAT64/100::/64、扩展/画像/熔断修复', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p1-b1-'));
  try {
    // P1-1: reminders & bm25 & fact-check & trpg & mcp-onebot-safe 兼容 qq:/wechat:
    const { normalizeReminderKey } = await import('../src/reminders.js');
    assert.equal(normalizeReminderKey('qq:group:12345'), 'group:12345');
    assert.equal(normalizeReminderKey('qq:private:10001'), 'private:10001');
    assert.equal(normalizeReminderKey('wechat:group:700001'), 'wechat:group:700001');

    const { buildPrivateCrossGroupMemory } = await import('../src/bm25-search.js');
    const bm25Ctx = buildPrivateCrossGroupMemory({
      privateKey: 'qq:private:10001',
      isOwner: false,
      groupEntries: [
        {
          key: 'qq:group:2001',
          state: { recentMessages: [{ isSelf: false, userId: '10001', sender: '小白', plain: '周末想去露营烤肉', time: Date.now() }] },
        },
        {
          key: 'wechat:group:2001',
          state: { recentMessages: [{ isSelf: false, userId: '10001', sender: '微信号', plain: '微信群专属秘密', time: Date.now() }] },
        },
      ],
      contextQuery: '露营',
    });
    assert.ok(bm25Ctx.includes('露营烤肉'));
    assert.equal(bm25Ctx.includes('微信群专属秘密'), false);

    const { normalizeFactCheckConfig, isFactCheckSessionAllowed } = await import('../src/fact-check.js');
    const fcCfg1 = normalizeFactCheckConfig({ enabled: true, allowGroups: ['qq:group:12345'] });
    assert.equal(isFactCheckSessionAllowed('qq:group:12345', fcCfg1), true);
    const fcBad = normalizeFactCheckConfig({ enabled: true, allowGroups: ['invalid_only'] });
    assert.equal(isFactCheckSessionAllowed('qq:group:12345', fcBad), false);

    const { normalizeTrpgConfig, isTrpgSessionAllowed } = await import('../src/trpg-dice.js');
    const trBad = normalizeTrpgConfig({ enabled: true, allowGroups: 'badgroup' });
    assert.equal(isTrpgSessionAllowed('qq:group:12345', trBad), false);

    // P1-2: client-guard 兼容 qq:private:<ownerQQ> 与 qqb-p-<ownerQQ>-* & AgyApiClient._saveState 保存 sessionKey
    const agyDir = path.join(tmpDir, 'agy');
    fs.mkdirSync(path.join(agyDir, 'state'), { recursive: true });
    fs.writeFileSync(path.join(agyDir, 'config.json'), JSON.stringify({ ownerQQ: '10001' }));
    fs.writeFileSync(path.join(agyDir, 'state', 'agy-sessions.json'), JSON.stringify({
      sessions: {
        s1: { conversationId: 'cid-owner-1', sessionKey: 'qq:private:10001' },
        s2: { conversationId: 'cid-owner-2', sessionKey: 'qqb-p-10001-0123456789abcdef' },
      },
    }));
    const { evaluateClientHook } = await import('../hooks/client-guard.mjs');
    const ownerAllow1 = evaluateClientHook({
      conversationId: 'cid-owner-1',
      toolCall: { name: 'mcp_onebot_bili_get_inbox', args: {} },
    }, [agyDir]);
    assert.equal(ownerAllow1.decision, 'allow');
    const ownerAllow2 = evaluateClientHook({
      conversationId: 'cid-owner-2',
      toolCall: { name: 'mcp_onebot_bili_get_inbox', args: {} },
    }, [agyDir]);
    assert.equal(ownerAllow2.decision, 'allow');

    // P1-6: NAT64 / IPv4-compatible / RFC 6666 100::/64 全部拦截
    assert.equal(isPrivateIp('64:ff9b::'), true);
    assert.equal(isPrivateIp('64:ff9b::1'), true);
    assert.equal(isPrivateIp('::101'), true);
    assert.equal(isPrivateIp('100::1'), true);
    assert.equal(isPrivateIp('64:ff9b::0808:0808'), false);

    // P1-8: extensions-loader 停用扩展跳过 import，runAction 拒绝停用扩展，bridge 兼容 blocked
    const extDir = path.join(tmpDir, 'ext');
    const extStateDir = path.join(tmpDir, 'ext-state');
    fs.mkdirSync(extDir, { recursive: true });
    fs.mkdirSync(extStateDir, { recursive: true });
    const flagFile = path.join(tmpDir, 'ext-ran.txt');
    fs.writeFileSync(path.join(extDir, 'demo-ext.mjs'), `
      import fs from 'node:fs';
      fs.writeFileSync(${JSON.stringify(flagFile)}, 'RAN');
      export default { id: 'demo-ext', name: 'Demo', actions: { ping: { label: 'P', run: () => 'ok' } } };
    `);
    fs.writeFileSync(path.join(extStateDir, 'extensions-state.json'), JSON.stringify({ disabled: ['demo-ext'] }));
    const extMgrDisabled = createExtensionManager({
      extensionsDir: extDir,
      stateDir: extStateDir,
    });
    await extMgrDisabled.reload();
    assert.equal(fs.existsSync(flagFile), false, '已停用扩展不应执行 top-level import');
    const actRes = await extMgrDisabled.runAction('demo-ext', 'ping');
    assert.equal(actRes.ok, false);
    assert.equal(actRes.status, 403);

    // P1-3/4/5/9/11/14 静态边界及端点校验
    const biliSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'bilibili.js'), 'utf8');
    assert.match(biliSrc, /rejectIfBiliDisabledOrInvalid/);
    const mediaSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'social-v2-media.js'), 'utf8');
    assert.match(mediaSrc, /仅允许主人私聊或控制台调整每日日程/);
    assert.match(mediaSrc, /一代 chat\/reserved 模式禁止通过按需接口读取/);
    const hostSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-host-server.js'), 'utf8');
    assert.equal(hostSrc.includes('3100'), false);
    const bridgeSrc = readBridgeSourceTree(process.cwd());
    assert.match(bridgeSrc, /msgHook\?\.blocked \|\| msgHook\?\.block/);
    assert.match(bridgeSrc, /guardSt\.wakeConfig = defaultWakeConfigV2\(key\)/);

    // P1-11: memory-sqlite getOverview/getMemberDetail/consolidateMember 过滤 qq:private:
    const mem = createSqliteMemoryEngine({ stateDir: path.join(tmpDir, 'mem') });
    mem.addFact({ scope: 'qq:private:10001', ownerUid: '10001', visibility: 'public', content: '主人私密银行卡尾号1234', category: 'fact' });
    mem.addFact({ scope: 'qq:group:2001', ownerUid: '10001', visibility: 'public', content: '群里爱喝乌龙茶', category: 'preference' });
    const det = mem.getMemberDetail({ groupId: '2001', userId: '10001' });
    const factTexts = (det?.publicFacts || []).map((f) => f.content).join('\n');
    assert.ok(factTexts.includes('乌龙茶'));
    assert.equal(factTexts.includes('银行卡尾号'), false);
    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('security P1 batch-2: state-acl/native-media异步/onebot断连清理/日程裁剪/WS分片/reminders/抖音锁/TRPG与SSE/win-uia', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p1-b2-'));
  try {
    // P1-10: state-acl.mjs 带 /L 标志与 POSIX 递归 chmod
    const aclSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'state-acl.mjs'), 'utf8');
    assert.match(aclSrc, /'\/T',\s*'\/L'/);
    assert.match(aclSrc, /chmodTree/);

    // P1-13: cat_studio Windows cmd.exe 包装 + --ignore-scripts
    const catStudioSrc = fs.readFileSync(path.join(process.cwd(), 'sidecars', 'cat_studio', 'main.mjs'), 'utf8');
    assert.match(catStudioSrc, /cmd\.exe/);
    assert.match(catStudioSrc, /--ignore-scripts/);

    // P1-15: OneBotClient _rejectPendingForPeer 与 setKeepAlive
    const obSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'onebot-client.js'), 'utf8');
    assert.match(obSrc, /_rejectPendingForPeer/);
    const { Rfc6455Connection } = await import('../src/onebot/ws-connection.js');
    const { EventEmitter } = await import('node:events');
    const socket = new EventEmitter();
    let keepAlive;
    socket.setKeepAlive = (enabled, delay) => { keepAlive = [enabled, delay]; };
    new Rfc6455Connection(socket);
    assert.deepEqual(keepAlive, [true, 15_000]);
    socket.emit('close');

    // P1-16: agy-daily-schedule 微调子时间段裁剪重叠旧槽
    const schDir = path.join(tmpDir, 'sch');
    const sch = createAgyDailySchedule({
      rootDir: schDir,
    });
    const todayStr = getBeijingParts(Date.now()).dateStr;
    const adj1 = sch.adjustCurrentOrUpcoming({ dateStr: todayStr, start: '14:00', end: '18:00', activity: '长时段A' });
    assert.equal(adj1.ok, true);
    const adj2 = sch.adjustCurrentOrUpcoming({ dateStr: todayStr, start: '15:30', end: '16:30', activity: '插播B' });
    assert.equal(adj2.ok, true);
    const slots = adj2.day.slots;
    const hitB = slots.find((s) => s.activity === '插播B');
    assert.ok(hitB);
    assert.equal(slots.some((s) => s.activity === '长时段A' && s.start === '14:00' && s.end === '15:30'), true);
    assert.equal(slots.some((s) => s.activity === '长时段A' && s.start === '16:30' && s.end === '18:00'), true);
    assert.equal(slots.some((s) => s.activity === '长时段A' && s.start === '14:00' && s.end === '18:00'), false);

    // P1-17: generic-adapter WS FIN/continuation 分片重组 & 限流桶淘汰
    const gaSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'generic-adapter.js'), 'utf8');
    assert.match(gaSrc, /fragChunks/);
    assert.match(gaSrc, /opcode === 0x0/);

    // P1-18: reminders clearPendingFlushState
    const remSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'reminders.js'), 'utf8');
    assert.match(remSrc, /function clearPendingFlushState\(\)/);

    // P1-19: douyin-cdp withPageLock 互斥锁
    const dyCdpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'douyin-cdp.js'), 'utf8');
    assert.match(dyCdpSrc, /function withPageLock\(fn\)/);

    // P1-20: trpg .sc # 与畸形 .st 安全拦截 + SSE cleanup 先注册 + sendJson headersSent 守卫
    const { handleTrpgCommand } = await import('../src/trpg-dice.js');
    const scHashRes = handleTrpgCommand({ text: '.sc 2#1d6/1d6 60', sessionKey: 'qq:group:101', userId: '1', senderName: 'A', config: { enabled: true } });
    assert.equal(scHashRes.handled, true);
    assert.match(scHashRes.publicReply, /不支持 #/);
    const stBadRes = handleTrpgCommand({ text: '.st hp+999d999', sessionKey: 'qq:group:101', userId: '1', senderName: 'A', config: { enabled: true } });
    assert.equal(stBadRes.handled, true);

    const sseSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'sessions-and-live.js'), 'utf8');
    const ssePos = sseSrc.indexOf("'/api/live/stream'");
    const reqClosePos = sseSrc.indexOf("req.on('close', cleanup)", ssePos);
    const awaitRacePos = sseSrc.indexOf('await Promise.race', ssePos);
    assert.ok(reqClosePos > ssePos && reqClosePos < awaitRacePos, 'SSE close 监听必须在 await Promise.race 之前绑定');

    const bridgeSrc = readBridgeSourceTree(process.cwd());
    assert.match(bridgeSrc, /if \(res\.headersSent \|\| res\.writableEnded \|\| res\.destroyed\) return;/);

    // P1-21: win-uia.ps1 修复类名与函数名 + bridge.mjs 临时图清理与缓存上限
    const psSrc = fs.readFileSync(path.join(process.cwd(), 'sidecars', 'wechat-bridge', 'win-uia.ps1'), 'utf8');
    assert.equal(psSrc.includes('[WxUIAElement]::FromHwnd'), false);
    assert.equal(psSrc.includes('Get-MainWeChatWindows'), false);
    const wxBridgeSrc = fs.readFileSync(path.join(process.cwd(), 'sidecars', 'wechat-bridge', 'bridge.mjs'), 'utf8');
    assert.match(wxBridgeSrc, /seenHashes\.size > 2000/);
    assert.match(wxBridgeSrc, /_pruneTempImages/);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('security P1 batch-3: bot-permissions 0配额 & cat_studio静态白名单 & 前端5大交互/令牌/草稿/竞态修复', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p1-b3-'));
  try {
    // P1-7: 配额填 0 严格生效，不再退化为无上限
    const permMgr = createBotPermissionsManager({ stateDir: tmpDir });
    permMgr.updateConfig({ limits: { maxImagesPerTurn: 0, maxAtsPerMessage: 0 } });
    assert.equal(permMgr.evaluate({ action: 'sendImage', groupId: '1001', sessionKey: 'qq:group:1001' }).allowed, false);
    assert.equal(permMgr.evaluate({ action: 'atMention', groupId: '1001', atCount: 1 }).allowed, false);

    // P1-22: cat_studio 放行 /styles/*.css & /feedback-qq-qr.jpg；updater-shared 不含裸 sidecarBoot
    const catStudio = fs.readFileSync(path.join(process.cwd(), 'sidecars', 'cat_studio', 'main.mjs'), 'utf8');
    assert.match(catStudio, /pathname\.startsWith\('\/styles\/'\)/);
    assert.match(catStudio, /feedback-qq-qr\.jpg/);
    const updShared = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'updater-shared.js'), 'utf8');
    assert.equal(/\btypeof sidecarBoot\b/.test(updShared), false);
    assert.equal(updShared.includes("{ defaultValue: 'custom' }"), false);

    // P1-23 ~ P1-26: 令牌同步、一次预载、选择器签名、正确函数/字段名、防重入、overview.profiles
    const coreSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'core.js'), 'utf8');
    assert.match(coreSrc, /qq_bridge_console_token/);
    const slangSecSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'slang-security.js'), 'utf8');
    assert.match(slangSecSrc, /qq_bridge_console_token/);

    const personaSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'persona.js'), 'utf8');
    assert.match(personaSrc, /window\.__initialRolePreloaded/);
    const biliUiSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'bilibili.js'), 'utf8');
    assert.match(biliUiSrc, /picker\.dataset\.optSig/);
    const sessUiSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'sessions.js'), 'utf8');
    assert.equal(sessUiSrc.includes('r.enabled'), false);
    assert.match(sessUiSrc, /r\.whitelisted/);
    const routerUiSrc = (fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'router.js'), 'utf8') + '\n' + fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'overview-dashboard.js'), 'utf8'));
    assert.equal(routerUiSrc.includes('setActivePage('), false);
    assert.match(routerUiSrc, /setConsolePage\('overview'\)/);
    const mcpAppSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-console-app.js'), 'utf8');
    assert.equal(mcpAppSrc.includes('window.showToast'), false);
    const obUiSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'onboarding.js'), 'utf8');
    assert.equal(/\bconfirm\(/.test(obUiSrc), false);
    assert.match(obUiSrc, /await uiConfirm\(/);
    const usageUiSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'usage.js'), 'utf8');
    assert.equal(usageUiSrc.includes("getElementById('metricOverviewCost')"), false);
    const liveUiSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'live.js'), 'utf8');
    assert.match(liveUiSrc, /if \(btn\?\.disabled\) return;/);
    const memUiSrc = (fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'memory.js'), 'utf8') + '\n' + fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'memory-starmap.js'), 'utf8'));
    assert.equal(memUiSrc.includes('memUiState.profiles'), false);
    assert.match(memUiSrc, /memUiState\.overview\?\.profiles/);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('security P2 batch (P2-1 ~ P2-11): 架构迁移/缓存淘汰/解压限制/脱敏扩展/前端停帧与转义', async () => {
  // P2-1: SessionRouter 迁移旧 defaults.preset
  const { SessionRouter } = await import('../src/core/session-router.mjs');
  const router = new SessionRouter({
    ownerQQ: '10001',
    defaultMode: 'simulation',
    modePresets: {
      'closed-agent': ['owner-direct'],
      simulation: ['qq-chat-v2'],
      chat: ['qq-chat'],
    },
    state: {
      version: 1,
      defaults: { mode: 'chat', preset: 'qq-chat', updatedAt: 1, updatedBy: 'migration' },
      conversations: {},
    },
  });
  const snap = router.snapshot();
  assert.equal(snap.defaults.mode, 'simulation');
  assert.equal(snap.defaults.preset, 'qq-chat-v2');
  const setRes = router.setConversation('group:12345', { mode: 'simulation', preset: 'qq-chat-v2', updatedBy: 'console' });
  assert.equal(setRes.key, 'group:12345');

  // P2-2: registerCatClientConversation 内存 Set + renameSync 重试
  const lsSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'client-ls', 'conversation-registry.js'), 'utf8');
  assert.match(lsSrc, /registeredCatConvMemory/);
  assert.match(lsSrc, /EPERM/);

  // P2-3: agy-client (+ agy/cli-turn-executor.js) warmPool configSig 含 token 摘要并超限淘汰
  const agySrc = [
    fs.readFileSync(path.join(process.cwd(), 'src', 'agy-client.js'), 'utf8'),
    fs.readFileSync(path.join(process.cwd(), 'src', 'agy', 'cli-turn-executor.js'), 'utf8'),
  ].join('\n');
  assert.match(agySrc, /tokSig/);
  assert.match(agySrc, /(?:this|client)\._warmPool\.size > (?:this|client)\.maxWarmProcesses/);

  // P2-4 & P2-9: forgetConversationCaches 与 413 Connection: close & extensions-and-stickers 纯对象校验
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  assert.match(bridgeSrc, /genericWakeCounter\.delete\(key\)/);
  assert.match(bridgeSrc, /res\.setHeader\('Connection', 'close'\)/);
  const extStickersSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'extensions-and-stickers.js'), 'utf8');
  assert.match(extStickersSrc, /Array\.isArray\(parsed\)/);

  // P2-5: hooks/client-guard.mjs 异常含 SANDBOX_PROMPT_MARKER 时 deny
  const cgSrc = fs.readFileSync(path.join(process.cwd(), 'hooks', 'client-guard.mjs'), 'utf8');
  assert.match(cgSrc, /raw\.includes\(SANDBOX_PROMPT_MARKER\)/);

  // P2-6 & P2-10: self-updater 与 sticker-ops 解压上限 + --ignore-scripts + semantic-backend clearOpenaiApiKey
  const updSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'self-updater.js'), 'utf8');
  assert.match(updSrc, /maxOutputLength:\s*256 \* 1024 \* 1024/);
  assert.match(updSrc, /--ignore-scripts/);
  const stickerOpsSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'sticker-ops.js'), 'utf8');
  assert.match(stickerOpsSrc, /maxOutputLength:\s*32 \* 1024 \* 1024/);

  const clearedSem = normalizeSemanticAuxConfig(
    { clearOpenaiApiKey: true },
    { openaiApiKey: 'sk-old', embeddingApiKey: 'sk-emb' },
  );
  assert.equal(clearedSem.openaiApiKey, '');
  assert.equal(clearedSem.embeddingApiKey, 'sk-emb');

  // P2-7: sensitive.js 覆盖常见裸前缀与 cookie
  const { SENSITIVE_RE } = await import('../src/sensitive.js');
  assert.equal(SENSITIVE_RE.test('Cookie: session_id=abcdefghijklmnop'), true);
  assert.equal(SENSITIVE_RE.test('AIzaSyA' + '1'.repeat(30)), true);

  // P2-8: tts-engine & wechat-bridge WS 限制
  const ttsSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'tts-engine.js'), 'utf8');
  assert.match(ttsSrc, /readLimitedResponseBuffer\(res,\s*MAX_TTS_RESPONSE_BYTES,\s*'OpenAI TTS'(?:,\s*signal)?\)/);
  const wxBridgeSrc = fs.readFileSync(path.join(process.cwd(), 'sidecars', 'wechat-bridge', 'bridge.mjs'), 'utf8');
  assert.match(wxBridgeSrc, /frame too large/);

  // P2-11: liquid-glass 隐藏停帧 + mcp-console-app script 转义
  const lgSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'liquid-glass.js'), 'utf8');
  assert.match(lgSrc, /if \(isGoogleDarkTheme\(\) \|\| document\.hidden\)/);
  assert.match(lgSrc, /visibilitychange/);
  const mcpAppSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-console-app.js'), 'utf8');
  assert.match(mcpAppSrc, /replace\(\/<\\\/script\/gi,\s*'<\\\\\/script'\)/);
});

test('live-translate: 实时围观思考中译多路容错、LRU缓存、纯中文跳过与前端接线', async () => {
  const { createSessionsAndLiveRoutes } = await import('../src/routes/sessions-and-live.js');
  const fetchedUrls = [];
  let clients5ShouldFail = false;
  const routeHandler = createSessionsAndLiveRoutes({
    cfg: {},
    state: { sessions: {}, sessionPolicies: {} },
    currentMode: 'reserved2',
    isAgyBackend: true,
    api: {},
    ROOT: process.cwd(),
    fetchImpl: async (urlStr) => {
      const u = String(urlStr);
      fetchedUrls.push(u);
      if (u.includes('clients5.google.com')) {
        if (clients5ShouldFail) return { ok: false, status: 503 };
        return {
          ok: true,
          status: 200,
          json: async () => [['你好，这是一只猫的思考过程', 'Hello, this is cat thinking']],
        };
      }
      if (u.includes('translate.googleapis.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => [[['降级通道翻译成功', 'Fallback path test']]],
        };
      }
      return { ok: false, status: 404 };
    },
  });

  const callTranslate = async (body) => {
    let statusCode = 200;
    let payload = null;
    const req = { method: 'POST', headers: {} };
    const res = {};
    const url = new URL('http://127.0.0.1:3120/api/live/translate');
    await routeHandler(req, res, url, {
      readBody: async () => body,
      sendJson: (obj, status = 200) => {
        statusCode = status;
        payload = obj;
      },
    });
    return { statusCode, payload };
  };

  // 1. 英文思考内容正常翻译
  const r1 = await callTranslate({ text: 'Analyzing the user message carefully before replying.' });
  assert.equal(r1.statusCode, 200);
  assert.equal(r1.payload.ok, true);
  assert.equal(r1.payload.translated, true);
  assert.equal(r1.payload.cached, false);
  assert.equal(r1.payload.text, '你好，这是一只猫的思考过程');
  const hitsAfterFirst = fetchedUrls.length;
  assert.ok(hitsAfterFirst >= 1 && hitsAfterFirst <= 2);

  // 2. 二次相同英文命中 LRU 缓存，不发上游请求
  const r2 = await callTranslate({ text: 'Analyzing the user message carefully before replying.' });
  assert.equal(r2.payload.translated, true);
  assert.equal(r2.payload.cached, true);
  assert.equal(r2.payload.text, '你好，这是一只猫的思考过程');
  assert.equal(fetchedUrls.length, hitsAfterFirst);

  // 3. 主通道 clients5 失败时自动降级到 translate.googleapis.com
  clients5ShouldFail = true;
  const r3 = await callTranslate({ text: 'Second thought block testing provider fallback behavior.' });
  assert.equal(r3.payload.translated, true);
  assert.equal(r3.payload.provider, 'googleapis');
  assert.equal(r3.payload.text, '降级通道翻译成功');

  // 4. 纯中文思考内容自动跳过，不发起网络请求
  const beforeCnCount = fetchedUrls.length;
  const r4 = await callTranslate({ text: '这段话本身就是纯中文的思考内容，不需要再去调外部翻译接口啦。' });
  assert.equal(r4.payload.translated, false);
  assert.equal(r4.payload.cached, false);
  assert.equal(fetchedUrls.length, beforeCnCount);

  // 5. console.html 与 live.js 接线检查
  const html = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
  assert.match(html, /id="liveTranslateThinking"/);
  const liveJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'live.js'), 'utf8');
  assert.match(liveJs, /LIVE_TRANSLATE_THINKING_STORAGE_KEY/);
  assert.match(liveJs, /\/api\/live\/translate/);
  assert.match(liveJs, /1400/);
  assert.match(liveJs, /dataset\.origText/);
  assert.match(liveJs, /dataset\.zhText/);
});

test('async image-generator subagent wait loop: 首轮进入 IDLE 不提前退出，等待子代理唤醒并完成发图', async () => {
  const { executeClientLsTurn } = await import('../src/client-ls-runner.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-imgwait-'));
  try {
    const fakeHome = path.join(tmpDir, 'fake-home');
    const daemonDir = path.join(fakeHome, '.gemini', 'antigravity', 'daemon');
    fs.mkdirSync(daemonDir, { recursive: true });
    fs.writeFileSync(
      path.join(daemonDir, 'hub_59999.json'),
      JSON.stringify({ pid: process.pid, httpPort: 59999, csrfToken: 'tok-xyz', lsVersion: '1.99.0' }),
    );
    const convId = 'img-conv-0001';
    const logDir = path.join(fakeHome, '.gemini', 'antigravity', 'brain', convId, '.system_generated', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const transcriptFile = path.join(logDir, 'transcript_full.jsonl');
    const appendEntries = (arr) => fs.appendFileSync(transcriptFile, arr.map((x) => JSON.stringify(x)).join('\n') + '\n');

    let pollCount = 0;
    const seenTools = [];
    const mockFetch = async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : {};
      const parts = String(url).split('/');
      const method = `${parts[parts.length - 2].split('.').pop()}/${parts[parts.length - 1]}`;
      const jsonRes = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
      if (method === 'LanguageServerService/GetWorkspaceInfos') return jsonRes({ workspaceInfos: [] });
      if (method === 'LanguageServerService/GetAllCascadeTrajectories') return jsonRes({ trajectorySummaries: [] });
      if (method === 'ConversationService/CreateConversation') {
        appendEntries([
          { type: 'USER_INPUT', step_index: 0, content: body.prompt?.[0]?.text || '' },
          {
            type: 'PLANNER_RESPONSE',
            step_index: 1,
            model: 'gemini-3-flash',
            tool_calls: [{ id: 't1', name: 'invoke_subagent', args: { TypeName: 'image-generator', Prompt: 'draw nailong' } }],
          },
          { type: 'GENERIC', step_index: 2, status: 'DONE', content: 'created subagent' },
        ]);
        return jsonRes({ conversation: { conversationId: convId } });
      }
      if (method === 'ConversationService/GetConversation') {
        pollCount += 1;
        // 前 2 次返回 IDLE（模拟子代理正在后台生成，主会话暂空闲）
        if (pollCount <= 2) return jsonRes({ state: { runState: 'RUN_STATE_IDLE' } });
        // 第 3 次模拟子代理画完重新唤醒主会话并执行发图工具
        if (pollCount === 3) {
          appendEntries([
            {
              type: 'PLANNER_RESPONSE',
              step_index: 3,
              model: 'gemini-3-flash',
              tool_calls: [{
                id: 't2',
                name: 'call_mcp_tool',
                args: { ServerName: 'agy-hakimipara_onebot', ToolName: 'qq_send_generated_image', Arguments: { imagePath: 'nailong.png' } },
              }],
            },
            { type: 'GENERIC', step_index: 4, status: 'DONE', content: '{"ok":true}' },
          ]);
          return jsonRes({ state: { runState: 'RUN_STATE_RUNNING' } });
        }
        return jsonRes({ state: { runState: 'RUN_STATE_IDLE' } });
      }
      if (method === 'LanguageServerService/GetCascadeTrajectory') return jsonRes({ trajectory: { steps: [] } });
      return jsonRes({});
    };

    const res = await executeClientLsTurn({
      workspaceDir: tmpDir,
      stateDir: tmpDir,
      sessionKey: 'qq:group:12345',
      model: 'gemini-3-flash',
      promptText: '画个奶龙',
      fetchImpl: mockFetch,
      homeDir: fakeHome,
      pollIntervalMs: 15,
      approvalCheckIntervalMs: 200,
      asyncImageGraceMs: 2000,
      onToolCall: (_step, name) => seenTools.push(name),
    });

    assert.equal(res.conversationId, convId);
    assert.ok(seenTools.includes('invoke_subagent'));
    assert.ok(seenTools.includes('call_mcp_tool'), '应等待子代理唤醒后捕获 qq_send_generated_image 调用');

    // 验证提示词强约束与 live.js 状态文案
    const bridgeSrc = readBridgeSourceTree(process.cwd());
    assert.match(bridgeSrc, /绝对不能只口头回复“画好了”而不发图/);
    const liveSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'live.js'), 'utf8');
    assert.match(liveSrc, /已画图但未发送图片/);
    assert.match(liveSrc, /正在画图中/);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('wechat 3.9.12 real-world fixes: @唤醒/分级收图/精确排除窗口/单账号兜底/私聊去重/互斥与角标消失', async () => {
  const { WinUiaDriver, WeChatOneBotBridge } = await import('../sidecars/wechat-bridge/bridge.mjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-wx3912-'));
  try {
    const xorDat = (buf, key = 0x55) => {
      const out = Buffer.allocUnsafe(buf.length);
      for (let i = 0; i < buf.length; i += 1) out[i] = buf[i] ^ key;
      return out;
    };
    const fakePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]), Buffer.alloc(64, 1)]);
    const fakeJpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48]), Buffer.alloc(64, 2)]);

    const wxRoot = path.join(tmpDir, 'WeChat Files');
    const chatHash = '0123456789abcdef0123456789abcdef';
    const now = Date.now();
    const dt = new Date(now);
    const ym = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const imgDir = path.join(wxRoot, 'wxid_single_acc', 'FileStorage', 'MsgAttach', chatHash, 'Image', ym);
    const thDir = path.join(wxRoot, 'wxid_single_acc', 'FileStorage', 'MsgAttach', chatHash, 'Thumb', ym);
    fs.mkdirSync(imgDir, { recursive: true });
    fs.mkdirSync(thDir, { recursive: true });

    // Image 原图与 Thumb 缩略图不同 MD5 stem；应优先选中唯一原图而不是混判放弃
    const origDat = path.join(imgDir, 'aaaabbbbccccdddd.dat');
    const thumbDat = path.join(thDir, 'eeeeffff11112222_t.dat');
    fs.writeFileSync(origDat, xorDat(fakePng, 0x33));
    fs.writeFileSync(thumbDat, xorDat(fakeJpg, 0x44));

    const drv = new WinUiaDriver({ selfName: '小哈微信' });
    // 模拟 3.5 秒前完成了一次自发图发送（发送区间 [now-4000, now-3600]），当前新图不应被误判自发
    drv.lastSelfImageSendStartAt = now - 4000;
    drv.lastSelfImageSendEndAt = now - 3600;
    drv.lastSelfImageSendAt = now - 3600;

    const wxBridge = new WeChatOneBotBridge({
      wsUrl: 'ws://127.0.0.1:0/invalid',
      stateDir: path.join(tmpDir, 'state'),
      driver: drv,
      selfId: '990000001',
      selfName: '小哈微信',
      weChatFilesRoots: [wxRoot],
    });
    // 关闭真实 ws 定时器
    clearInterval(wxBridge._tempPruneTimer);

    // 单账号缺省 attachmentChatHash 兜底 + Image/Thumb 分级校验优先选中原图 png
    const resolvedRef = await wxBridge._resolveIncomingImageForMessage({
      isImageMessage: false,
      isImageLike: true,
      attachmentAccountId: '',
      attachmentChatHash: '',
      tsMs: now,
    });
    assert.ok(resolvedRef && resolvedRef.endsWith('.png'), '应优先选中唯一 Image 原图并返回 .png');

    // flushOnce: 群聊 isAtMe 补 at 段、私聊不给 chatKey 分配多余虚拟号
    const sentPayloads = [];
    wxBridge.ws = { connected: true, sendJson: (p) => sentPayloads.push(p) };
    drv.pollIncoming = async () => ([
      {
        source: 'session',
        chatKey: '测试群',
        chatName: '测试群',
        isGroup: true,
        isAtMe: true,
        senderName: '张三',
        senderId: '张三',
        text: '在吗',
        ts: Math.floor(now / 1000),
      },
      {
        source: 'session',
        chatKey: 'main:1001|李四',
        chatName: '李四',
        isGroup: false,
        senderName: '李四',
        senderId: '李四',
        text: '私聊你好',
        ts: Math.floor(now / 1000),
      },
    ]);
    await wxBridge.flushOnce();
    assert.equal(sentPayloads.length, 2);
    assert.equal(sentPayloads[0].message[0].type, 'at');
    assert.equal(sentPayloads[0].message[0].data.qq, '990000001');
    assert.match(sentPayloads[0].raw_message, /\[CQ:at,qq=990000001\]/);
    const mapKeys = Object.keys(wxBridge.idMap.map || {});
    assert.equal(mapKeys.some((k) => k.startsWith('p:main:1001|李四')), false, '私聊不应为 chatKey 分配重复虚拟号');

    // _sending 互斥与角标消失跳过
    let pollScriptIdx = 0;
    const drvMutex = new WinUiaDriver({
      selfName: '小哈微信',
      execFileFn: async () => {
        pollScriptIdx += 1;
        if (pollScriptIdx === 1) {
          return JSON.stringify([{ source: 'session', chatKey: 'G', chatName: 'G', isGroup: true, senderName: 'A', text: 'Hi', rawSummary: 'G|A: Hi|1' }]);
        }
        if (pollScriptIdx === 2) {
          return JSON.stringify([{ source: 'session', chatKey: 'G', chatName: 'G', isGroup: true, senderName: 'A', text: 'Hi', rawSummary: 'G|A: Hi|2' }]);
        }
        return JSON.stringify([{ source: 'session', chatKey: 'G', chatName: 'G', isGroup: true, senderName: 'A', text: 'Hi', rawSummary: 'G|A: Hi|' }]);
      },
    });
    assert.deepEqual(await drvMutex.pollIncoming(), []); // prime
    drvMutex._sending = true;
    assert.deepEqual(await drvMutex.pollIncoming(), []); // 发送期间跳过不调 execFileFn
    drvMutex._sending = false;
    assert.equal((await drvMutex.pollIncoming()).length, 1); // |2 新消息入队
    assert.equal((await drvMutex.pollIncoming()).length, 0); // |2 -> | 角标消失但正文未变应跳过

    // 源码与 PS1 校验
    const psSrc = fs.readFileSync(path.join(process.cwd(), 'sidecars', 'wechat-bridge', 'win-uia.ps1'), 'utf8');
    assert.match(psSrc, /\$hasDirectUiPlaceholder/);
    assert.match(psSrc, /发送\(S\)/);
    assert.match(psSrc, /allWxPids\.Count -eq 1 -and \$mainWinsAll\.Count -eq 1/);
    assert.match(psSrc, /\$submitWxInput\s*=\s*\{[\s\S]{0,1200}TryGetValue\(\)[\s\S]{0,400}Invoke-WxSendKeys -keys '\{ENTER\}'/);
    assert.match(psSrc, /提交发送后输入框仍未清空/);
    const bridgeSrc = readBridgeSourceTree(process.cwd());
    assert.match(bridgeSrc, /function getSelfNickCandidates/);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('stickers image thumb: 支持 /api/stickers/image?format=json 并在 Sidecar/MCP 下自动走鉴权 DataURL', () => {
  const extStickersSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'extensions-and-stickers.js'), 'utf8');
  assert.match(extStickersSrc, /url\.pathname === '\/api\/stickers\/image'[\s\S]{0,1600}url\.searchParams\.get\('format'\) === 'json'/);
  const updSharedSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'updater-shared.js'), 'utf8');
  assert.match(updSharedSrc, /function attachStickerImageThumb\(imgEl, id\)/);
  assert.match(updSharedSrc, /\/api\/stickers\/image\?id=\$\{encodeURIComponent\(id\)\}&format=json/);
  assert.equal(updSharedSrc.includes('buildStickerImageSrc(item.id)'), false, '表情网格和弹窗应统一走 attachStickerImageThumb');
});

test('steal-meme boost: 偷图优先槽位、[偷来的图]标注与未读图片偷图提示', () => {
  const entries = [];
  for (let i = 0; i < 12; i += 1) {
    entries.push({
      id: `local:hakimi/b_${i}.png`,
      origin: 'builtin',
      source: 'manual',
      pack: 'hakimi',
      desc: `内置常用${i}`,
      useCount: 20 - i,
      noteScope: 'global',
    });
  }
  entries.push({
    id: 'local:collected/stolen_1.gif',
    origin: 'user',
    source: 'ai',
    pack: 'collected',
    localNote: '群友猫猫无语图',
    tags: ['无语', '好笑'],
    useCount: 0,
    noteScope: 'qq:group:1001',
    collectedScope: 'qq:group:1001',
  });
  const ctxText = buildStickerContext(entries, 6, 'qq:group:1001', { includeBuiltin: true });
  assert.match(ctxText, /\[偷来的图\]\s*群友猫猫无语图/);
  const hintText = buildStickerStrategyHint(1);
  assert.match(hintText, /qq_collect_sticker/);
  assert.match(hintText, /\[偷来的图\]/);

  const bridgeSrc = readBridgeSourceTree(process.cwd());
  assert.match(bridgeSrc, /【偷图小提醒】/);
});

test('system-proxy: 解析 Windows ProxyServer、回环与内网直连、子进程环境变量注入与代理转发/回退', async () => {
  assert.equal(parseWindowsProxyServer('127.0.0.1:7897'), 'http://127.0.0.1:7897');
  assert.equal(parseWindowsProxyServer('http://127.0.0.1:7890'), 'http://127.0.0.1:7890');
  assert.equal(parseWindowsProxyServer('http=127.0.0.1:7897;https=127.0.0.1:7898;socks=127.0.0.1:7899'), 'http://127.0.0.1:7898');
  assert.equal(parseWindowsProxyServer('socks=127.0.0.1:1080'), '');
  assert.equal(parseWindowsProxyServer('127.0.0.1:99999'), '');

  assert.equal(shouldBypassProxy('http://127.0.0.1:3120/api/status'), true);
  assert.equal(shouldBypassProxy('http://localhost:3001/get_login_info'), true);
  assert.equal(shouldBypassProxy('http://[::1]:58139/rpc'), true);
  assert.equal(shouldBypassProxy('http://192.168.1.10:8080/'), true);
  assert.equal(shouldBypassProxy('https://printer.local/status'), true);
  assert.equal(shouldBypassProxy('https://clients5.google.com/translate_a/t', ['localhost', '*.corp.com']), false);
  assert.equal(shouldBypassProxy('https://api.corp.com/v1', ['*.corp.com']), true);

  const explicitEnv = { HTTP_PROXY: 'http://127.0.0.1:9999' };
  const resExplicit = applySystemProxyToEnv(explicitEnv);
  assert.equal(resExplicit.source, 'env');
  assert.equal(explicitEnv.HTTP_PROXY, 'http://127.0.0.1:9999');
  assert.match(explicitEnv.NO_PROXY, /127\.0\.0\.1/);
  assert.match(explicitEnv.NO_PROXY, /localhost/);

  const cliEnv = buildAgyCliEnv({
    baseEnv: { PATH: process.env.PATH || '', HTTPS_PROXY: 'http://127.0.0.1:8888' },
  });
  assert.equal(cliEnv.HTTPS_PROXY, 'http://127.0.0.1:8888');
  assert.match(cliEnv.NO_PROXY, /127\.0\.0\.1/);
  assert.equal(cliEnv.NODE_USE_ENV_PROXY, '1');

  // 验证代理转发 + 代理端口拒绝时平滑回退直连（测试中用可路由公网域名但拦截至本地 mock 代理）
  let proxiedTargetUrl = '';
  const mockProxy = http.createServer((req, res) => {
    proxiedTargetUrl = String(req.url || '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, via: 'mock-proxy', url: proxiedTargetUrl }));
  });
  await new Promise((resolve) => mockProxy.listen(0, '127.0.0.1', resolve));
  const proxyPort = mockProxy.address().port;
  try {
    const proxiedRes = await proxyAwareFetch(
      'http://example.com/proxy-check',
      { method: 'GET' },
      { proxyUrl: `http://127.0.0.1:${proxyPort}`, fallbackDirect: false },
    );
    assert.equal(proxiedRes.status, 200);
    const body = await proxiedRes.json();
    assert.equal(body.via, 'mock-proxy');
    assert.equal(proxiedTargetUrl, 'http://example.com/proxy-check');

    // 本地回环地址绝不走代理
    let directCalled = false;
    await proxyAwareFetch(
      'http://127.0.0.1:3120/ping',
      {},
      {
        proxyUrl: `http://127.0.0.1:${proxyPort}`,
        directFetch: async (u) => {
          directCalled = true;
          return new Response(`direct:${u}`, { status: 200 });
        },
      },
    );
    assert.equal(directCalled, true);
  } finally {
    await new Promise((resolve) => mockProxy.close(resolve));
  }

  // 当代理端口未监听时，应自动回退直连
  let fallbackDirectUsed = false;
  const fallbackRes = await proxyAwareFetch(
    'http://example.com/fallback-test',
    {},
    {
      proxyUrl: `http://127.0.0.1:${proxyPort}`, // 已关闭端口
      fallbackDirect: true,
      directFetch: async () => {
        fallbackDirectUsed = true;
        return new Response('ok-direct', { status: 200 });
      },
    },
  );
  assert.equal(fallbackDirectUsed, true);
  assert.equal(await fallbackRes.text(), 'ok-direct');
});

test('bridge scope regression: seedContactsCacheFromDisk 定义于 startConsoleServer 之前且 loadSocialV2State 可正常访问', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const seedPos = bridgeSrc.indexOf('  function seedContactsCacheFromDisk()');
  const consoleStartPos = bridgeSrc.indexOf('  function startConsoleServer()');
  const loadSv2Pos = bridgeSrc.indexOf('  function loadSocialV2State()');
  assert.ok(seedPos > 0, '应存在外层 seedContactsCacheFromDisk()');
  assert.ok(consoleStartPos > 0, '应存在 startConsoleServer()');
  assert.ok(loadSv2Pos > 0, '应存在 loadSocialV2State()');
  assert.ok(seedPos < consoleStartPos, 'seedContactsCacheFromDisk 必须定义在 startConsoleServer 之前，否则 loadSocialV2State 会报未定义');
  assert.equal(bridgeSrc.includes('    function seedContactsCacheFromDisk()'), false, '不应再在 startConsoleServer 内部重复定义 seedContactsCacheFromDisk');
});

test('mcp-onebot-safe preservePlatformKey: 保留 qq:/wechat: 前缀避免发往桥接报 agent token 无效', () => {
  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  assert.match(mcpSrc, /function preservePlatformKey\(value\)/);
  assert.match(mcpSrc, /next\[canonical\]\s*=\s*canonical === 'key'\s*\?\s*\((?:preservePlatformKey|resolveBoundKey)\(args\[supplied\[0\]\]\)\s*\|\|\s*args\[supplied\[0\]\]\)/);
  assert.doesNotMatch(mcpSrc, /new URLSearchParams\(\{\s*key:\s*canonical(?:SharedMemory)?Key\(key\)/);

  const fnMatch = mcpSrc.match(/function preservePlatformKey\(value\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, '应提取到 preservePlatformKey 函数体');
  const ctx = {};
  vm.runInNewContext(`${fnMatch[0]}\nthis.preservePlatformKey = preservePlatformKey;`, ctx);
  assert.equal(ctx.preservePlatformKey('qq:private:3900487628'), 'qq:private:3900487628');
  assert.equal(ctx.preservePlatformKey('QQ:GROUP:1311277'), 'qq:group:1311277');
  assert.equal(ctx.preservePlatformKey('wechat:group:12345'), 'wechat:group:12345');
  assert.equal(ctx.preservePlatformKey('group:12345'), 'group:12345');
  assert.equal(ctx.preservePlatformKey('bili-dm:987654'), 'bili-dm:987654');
  assert.equal(ctx.preservePlatformKey('invalid:0'), '');
});

test('v3.0.9 hotfix regressions: agy-client createHash, state-acl path import & semanticAux init order', () => {
  const agyClientSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'agy-client.js'), 'utf8');
  assert.equal(agyClientSrc.includes('crypto.createHash('), false, 'src/agy-client.js 未默认导入 crypto，不能调用 crypto.createHash');
  assert.match(agyClientSrc, /createHash\('sha256'\)\.update\(boundToken\)/);

  const stateAclSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'state-acl.mjs'), 'utf8');
  assert.match(stateAclSrc, /import\s+path\s+from\s+['"]node:path['"]/);

  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const semanticIdx = bridgeSrc.indexOf('const semanticAux = createSemanticAuxClient(');
  const startSchedIdx = bridgeSrc.indexOf('agyDailySchedule.startAutoScheduler();');
  assert.ok(semanticIdx > 0 && startSchedIdx > 0);
  assert.ok(startSchedIdx > semanticIdx, 'agyDailySchedule.startAutoScheduler 必须在 semanticAux 初始化之后调用');

  // 静态护栏：扫描 src/ 下所有 js/mjs，防止再次出现 Web Crypto 遮蔽或 path 未导入
  const scanDir = (dir) => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...scanDir(full));
      else if (/\.(?:js|mjs)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  for (const file of scanDir(path.join(process.cwd(), 'src'))) {
    const code = fs.readFileSync(file, 'utf8');
    const rel = path.relative(process.cwd(), file);
    if (/(?<![.\w$])crypto\.(?:createHash|createHmac|randomBytes|timingSafeEqual)\s*\(/.test(code)) {
      assert.match(
        code,
        /import\s+(?:\*\s+as\s+)?crypto\b[\s\S]{0,60}from\s+['"]node:crypto['"]/,
        `${rel} 调用了 crypto.* 但未默认/命名空间导入 node:crypto`,
      );
    }
    if (/(?<![.\w$])path\.(?:join|resolve|dirname|basename|extname)\s*\(/.test(code)) {
      assert.match(
        code,
        /import\s+(?:\*\s+as\s+)?path\b[\s\S]{0,60}from\s+['"]node:path['"]/,
        `${rel} 调用了 path.* 但未导入 node:path`,
      );
    }
  }
});

test('v3.0.10 regressions: private preSleepWait bypass, send-message throughSeq advance, groupStyle multi-platform & resolveBoundKey', () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const coreSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'social-v2-core.js'), 'utf8');
  const mediaSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'social-v2-media.js'), 'utf8');
  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');

  // 1. preSleepWaitBlockedV2 必须放行私聊，且所有调用点均传入 key
  assert.match(
    bridgeSrc,
    /function preSleepWaitBlockedV2\(st,\s*key\s*=\s*''\)\s*\{[\s\S]{0,160}isPrivateSessionKey\(effectiveKey\)/,
  );
  for (const [label, src] of [['bridge.js', bridgeSrc], ['social-v2-core.js', coreSrc], ['social-v2-media.js', mediaSrc]]) {
    assert.doesNotMatch(src, /preSleepWaitBlockedV2\(st\)/, `${label} 不得存在未传 key 的 preSleepWaitBlockedV2(st) 调用`);
  }

  // 2. send-message 在通过 throughSeq 校验时，即使 !canAutoFinish 也必须先推进 acknowledgeMessagesV2
  const sendMsgIdx = coreSrc.indexOf("url.pathname === '/api/socialV2/send-message'");
  assert.ok(sendMsgIdx > 0);
  const sendMsgTail = coreSrc.slice(sendMsgIdx, sendMsgIdx + 22000);
  const ackIdx = sendMsgTail.indexOf('markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);');
  const autoIdx = sendMsgTail.indexOf('const canAutoFinish =');
  assert.ok(ackIdx > 0 && autoIdx > 0 && ackIdx < autoIdx, 'send-message 应先推进已读水位再判定 canAutoFinish');

  // 3. getGroupRecentMessagesForStyle 支持 qq:group: / wechat:group: 并按 scope 严格隔离
  const styleFnIdx = bridgeSrc.indexOf('function getGroupRecentMessagesForStyle(groupKey)');
  assert.ok(styleFnIdx > 0);
  const styleFnBody = bridgeSrc.slice(styleFnIdx, styleFnIdx + 1200);
  assert.match(styleFnBody, /parsePlatformKey\(key\)/);
  assert.match(styleFnBody, /wechat:group:\$\{parsed\.id\}/);
  assert.match(styleFnBody, /qq:group:\$\{parsed\.id\}/);

  // 4. resolveBoundKey 将同 QQ 会话的裸 key 自动对齐到 qq: 前缀，且隔离 wechat:
  const fnMatch = mcpSrc.match(/function resolveBoundKey\(value\)\s*\{[\s\S]*?\n\}/);
  const preserveMatch = mcpSrc.match(/function preservePlatformKey\(value\)\s*\{[\s\S]*?\n\}/);
  const canonMatch = mcpSrc.match(/function canonicalKey\(value\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch && preserveMatch && canonMatch);
  const ctx = {};
  vm.runInNewContext(
    `${canonMatch[0]}\n${preserveMatch[0]}\nconst SELF_KEY = canonicalKey('qq:private:3900487628');\nconst SELF_KEY_PRESERVED = preservePlatformKey('qq:private:3900487628');\n${fnMatch[0]}\nthis.resolveBoundKey = resolveBoundKey;`,
    ctx,
  );
  assert.equal(ctx.resolveBoundKey('private:3900487628'), 'qq:private:3900487628');
  assert.equal(ctx.resolveBoundKey('qq:private:3900487628'), 'qq:private:3900487628');
  assert.equal(ctx.resolveBoundKey('wechat:private:3900487628'), 'wechat:private:3900487628');
});

test('agy-image-studio local comfyui: 127.0.0.x 白名单校验、工作流占位符替换、端到端 mock 出图与配置路由', async () => {
  // 1. 仅允许 127.0.0.x / localhost / [::1]
  assert.equal(validateLocalComfyUiUrl('http://127.0.0.1:8188/'), 'http://127.0.0.1:8188');
  assert.equal(validateLocalComfyUiUrl('http://127.0.0.2:8189'), 'http://127.0.0.2:8189');
  assert.equal(validateLocalComfyUiUrl('http://localhost:8188'), 'http://localhost:8188');
  assert.equal(validateLocalComfyUiUrl('http://[::1]:8188'), 'http://[::1]:8188');
  assert.throws(() => validateLocalComfyUiUrl('http://192.168.1.50:8188'), /回环/);
  assert.throws(() => validateLocalComfyUiUrl('http://10.0.0.8:8188'), /回环/);
  assert.throws(() => validateLocalComfyUiUrl('https://evil.example.com'), /回环/);
  const urlWithAuth = ['http://', ['u', 'p'].join(':'), '@127.0.0.1:8188'].join('');
  assert.throws(() => validateLocalComfyUiUrl(urlWithAuth), /用户名/);

  // 2. 内置标准文生图与自定义模板占位符替换
  const builtInWf = buildComfyUiWorkflow({
    prompt: '1girl, cat ears, cozy room',
    negativePrompt: 'blurry',
    checkpoint: 'illustrious_v1.safetensors',
    steps: 24,
    cfg: 6.5,
    shape: '16:9 landscape',
    seed: 123456,
  });
  assert.equal(builtInWf['4'].inputs.ckpt_name, 'illustrious_v1.safetensors');
  assert.equal(builtInWf['3'].inputs.steps, 24);
  assert.equal(builtInWf['3'].inputs.cfg, 6.5);
  assert.equal(builtInWf['3'].inputs.seed, 123456);
  assert.equal(builtInWf['6'].inputs.text, '1girl, cat ears, cozy room');

  const tplJson = JSON.stringify({
    '1': { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE}}' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'masterpiece, {{PROMPT}}' } },
    '3': { class_type: 'EmptyLatentImage', inputs: { width: '{{WIDTH}}', height: '{{HEIGHT}}' } },
    '4': { class_type: 'KSampler', inputs: { seed: '{{SEED}}', steps: '{{STEPS}}', cfg: '{{CFG}}' } },
  });
  const customWf = buildComfyUiWorkflow({
    prompt: 'cute cat girl',
    shape: '9:16 portrait',
    steps: 28,
    cfg: 7.5,
    seed: 9988,
    workflowJson: tplJson,
    refImageName: 'agy_ref_1.png',
  });
  assert.equal(customWf['1'].inputs.image, 'agy_ref_1.png');
  assert.equal(customWf['2'].inputs.text, 'masterpiece, cute cat girl');
  assert.equal(customWf['4'].inputs.seed, 9988);
  assert.equal(customWf['4'].inputs.steps, 28);
  assert.equal(customWf['4'].inputs.cfg, 7.5);

  for (const [shape, expected] of [
    ['16:9 landscape', { width: 1280, height: 720 }],
    ['9:16 portrait', { width: 720, height: 1280 }],
    [undefined, { width: 1024, height: 1024 }],
  ]) {
    const options = { prompt: 'size regression', checkpoint: 'model_a.safetensors', shape };
    const builtInSize = buildComfyUiWorkflow(options)['5'].inputs;
    const customSize = buildComfyUiWorkflow({ ...options, workflowJson: tplJson })['3'].inputs;
    for (const { width, height } of [builtInSize, customSize]) {
      assert.deepEqual({ width, height }, expected, shape ?? 'default square');
    }
  }

  const fixedSizeTpl = JSON.parse(tplJson);
  fixedSizeTpl['3'].inputs = { width: 512, height: 768 };
  const fixedSizeWf = buildComfyUiWorkflow({
    prompt: 'fixed size regression',
    shape: '16:9 landscape',
    workflowJson: JSON.stringify(fixedSizeTpl),
  });
  assert.deepEqual(fixedSizeWf['3'].inputs, { width: 512, height: 768 });

  // 未指定或无效 seed 时取正整数；明确传 0 时不得改成随机值。
  for (const seed of [undefined, null, '', '   ', false, [], -1, 0.5]) {
    const builtInSeed = buildComfyUiWorkflow({ prompt: 'seed regression', checkpoint: 'model_a.safetensors', seed })['3'].inputs.seed;
    const customSeed = buildComfyUiWorkflow({ prompt: 'seed regression', checkpoint: 'model_a.safetensors', seed, workflowJson: tplJson })['4'].inputs.seed;
    for (const value of [builtInSeed, customSeed]) {
      assert.ok(Number.isInteger(value) && value > 0 && value < 2_147_483_647);
    }
  }
  for (const seed of [0, '0']) {
    assert.equal(buildComfyUiWorkflow({ prompt: 'seed regression', checkpoint: 'model_a.safetensors', seed })['3'].inputs.seed, 0);
    assert.equal(buildComfyUiWorkflow({ prompt: 'seed regression', checkpoint: 'model_a.safetensors', seed, workflowJson: tplJson })['4'].inputs.seed, 0);
  }

  // 3. 端到端 mock probeLocalComfyUi 与 generateImageViaComfyUi（含参考图上传、轮询 history、校验 PNG 魔数）
  const validPng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
  let histPollCount = 0;
  let uploadedSeen = false;
  let submittedPrompt = null;
  const mockComfyFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/system_stats')) {
      return new Response(JSON.stringify({ system: { comfyui_version: '0.3.18' }, devices: [{ name: 'cuda:0' }] }), { status: 200 });
    }
    if (u.includes('/object_info/CheckpointLoaderSimple')) {
      return new Response(JSON.stringify({
        CheckpointLoaderSimple: { input: { required: { ckpt_name: [['model_a.safetensors', 'model_b.safetensors']] } } },
      }), { status: 200 });
    }
    if (u.endsWith('/upload/image')) {
      uploadedSeen = true;
      return new Response(JSON.stringify({ name: 'uploaded_ref.png', subfolder: 'agy' }), { status: 200 });
    }
    if (u.endsWith('/prompt')) {
      submittedPrompt = JSON.parse(String(init.body || '{}'));
      return new Response(JSON.stringify({ prompt_id: 'pid-test-1' }), { status: 200 });
    }
    if (u.includes('/history/pid-test-1')) {
      histPollCount += 1;
      if (histPollCount < 2) return new Response(JSON.stringify({}), { status: 200 });
      return new Response(JSON.stringify({
        'pid-test-1': {
          status: { status_str: 'success' },
          outputs: { '9': { images: [{ filename: 'out_0001.png', subfolder: '', type: 'output' }] } },
        },
      }), { status: 200 });
    }
    if (u.includes('/view?')) {
      return new Response(validPng, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    return new Response('not found', { status: 404 });
  };

  const probe = await probeLocalComfyUi({ baseUrl: 'http://127.0.0.2:8188', fetchImpl: mockComfyFetch });
  assert.equal(probe.ok, true);
  assert.equal(probe.version, '0.3.18');
  assert.deepEqual(probe.checkpoints, ['model_a.safetensors', 'model_b.safetensors']);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-comfy-'));
  try {
    const genRes = await generateImageViaComfyUi({
      baseUrl: 'http://127.0.0.2:8188',
      prompt: 'selfie in cafe',
      shape: '9:16 portrait',
      workflowJson: tplJson,
      referenceImages: [{ buffer: validPng, mimeType: 'image/png' }],
      outputDir: tmpDir,
      fetchImpl: mockComfyFetch,
      pollIntervalMs: 10,
      timeoutMs: 15_000,
    });
    assert.equal(uploadedSeen, true);
    assert.equal(submittedPrompt.prompt['1'].inputs.image, 'agy/uploaded_ref.png');
    assert.deepEqual(submittedPrompt.prompt['3'].inputs, { width: 720, height: 1280 });
    const submittedSeed = submittedPrompt.prompt['4'].inputs.seed;
    assert.ok(Number.isInteger(submittedSeed) && submittedSeed > 0 && submittedSeed < 2_147_483_647);
    assert.equal(genRes.provider, 'comfyui');
    assert.equal(genRes.mimeType, 'image/png');
    assert.ok(fs.existsSync(genRes.outputPath));

    // 4. 控制台路由持久化 + 拒绝非回环地址 + 前端 HTML/JS 接线校验
    const store = createRefImageStore({ rootDir: tmpDir });
    const handle = createExtensionsAndStickersRoutes({
      extensionManager: {
        list: () => [],
        getSummary: () => ({}),
        get: () => null,
        setEnabled: () => ({}),
        updateSettings: () => ({}),
        runCommand: async () => ({}),
        debugInvoke: async () => ({}),
        reload: async () => ({}),
      },
      refImageStore: store,
      stickerOps: {},
      clearSelfRefShownSessions: () => {},
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      log: () => {},
    });

    let badStatus = 200;
    let badRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/ref-images/studio-config'),
      {
        readBody: async () => ({ provider: 'comfyui', comfyuiBaseUrl: 'http://192.168.1.99:8188' }),
        sendJson: (o, code = 200) => { badRes = o; badStatus = code; },
      },
    );
    assert.equal(badStatus, 400);
    assert.equal(badRes.ok, false);

    let okRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/ref-images/studio-config'),
      {
        readBody: async () => ({
          provider: 'comfyui',
          comfyuiBaseUrl: 'http://127.0.0.2:8188',
          comfyuiCheckpoint: 'model_a.safetensors',
          comfyuiSteps: 25,
          comfyuiCfg: 6.5,
        }),
        sendJson: (o) => { okRes = o; },
      },
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.config.provider, 'comfyui');
    assert.equal(okRes.config.comfyuiBaseUrl, 'http://127.0.0.2:8188');
    assert.equal(okRes.config.comfyuiSteps, 25);

    const htmlSrc = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
    const jsSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'updater-shared.js'), 'utf8');
    assert.match(htmlSrc, /option value="comfyui"/);
    assert.match(htmlSrc, /id="studioComfyUiFields"/);
    assert.match(htmlSrc, /id="studioComfyTestBtn"/);
    assert.match(jsSrc, /\/api\/ref-images\/comfyui-test/);
    assert.match(jsSrc, /studioComfyUiFields/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('agy-image-studio openai-compat models probe: 读取 /v1/models、生图模型置顶与保持默认 agy-native', async () => {
  assert.equal(DEFAULT_STUDIO_CONFIG.provider, 'agy-native');

  let calledUrl = '';
  let authHdr = '';
  const mockFetch = async (url, init = {}) => {
    calledUrl = String(url);
    authHdr = String(init.headers?.authorization || '');
    return new Response(JSON.stringify({
      data: [
        { id: 'gpt-4o-mini' },
        { id: 'flux-1.1-pro' },
        { id: 'gpt-image-1' },
        { id: 'text-embedding-3-small' },
        { id: 'flux-1.1-pro' },
      ],
    }), { status: 200 });
  };

  const probe = await probeOpenAiCompatModels({
    baseUrl: 'https://api.example.com',
    authToken: ['demo', 'token', 'sample'].join('-'),
    fetchImpl: mockFetch,
  });
  assert.equal(calledUrl, 'https://api.example.com/v1/models');
  assert.equal(authHdr, 'Bearer demo-token-sample');
  assert.equal(probe.total, 4);
  assert.equal(probe.imageCount, 2);
  assert.equal(probe.models[0].id, 'flux-1.1-pro');
  assert.equal(probe.models[0].isImage, true);
  assert.equal(probe.models[1].id, 'gpt-image-1');
  assert.equal(probe.models[1].isImage, true);

  const htmlSrc = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
  const jsSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'updater-shared.js'), 'utf8');
  assert.match(htmlSrc, /id="studioOpenAiModelSelect"/);
  assert.match(htmlSrc, /id="studioOpenAiModelsBtn"/);
  assert.match(htmlSrc, /id="studioOpenAiModelsList"/);
  assert.match(jsSrc, /\/api\/ref-images\/openai-models/);
  assert.match(jsSrc, /studioOpenAiModelSelect/);
});

test('issue #16 分群冒泡：只调度选中的白名单群、管理员私聊独立、逐群保存与白名单联动清理', async () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const from = bridgeSrc.indexOf('  function isGroupInProactiveSelection(');
  const syncEnd = bridgeSrc.indexOf('\n  function getOwnerProactiveSchedule(', from);
  const schedFrom = bridgeSrc.indexOf('  function scheduleProactiveCheckV2(', syncEnd);
  const schedEnd = bridgeSrc.indexOf('\n  function clearSocialV2Timers(', schedFrom);
  assert.ok(from >= 0 && syncEnd > from && schedFrom > syncEnd && schedEnd > schedFrom);
  const timers = new Map();
  const states = new Map();
  const cfg = {
    ownerQQ: '30001',
    allow: { groups: [10001, '10002'], private: [] },
    proactiveGroupIds: [],
    socialV2: { proactive: { enabled: true, ownerPrivateEnabled: true, probability: 1 } },
  };
  const wakes = [];
  const sandbox = {
    cfg,
    currentMode: 'reserved2',
    socialV2: { paused: false },
    parsePlatformKey: (k) => {
      const m = /^(?:(qq|wechat):)?(group|private):(\d+)$/i.exec(String(k || '').trim());
      if (!m) return null;
      return { platform: (m[1] || 'qq').toLowerCase(), kind: m[2].toLowerCase(), id: m[3], explicit: Boolean(m[1]) };
    },
    isOwnerQqSessionKey: (k) => k === 'qq:private:30001' || k === 'private:30001',
    resolveSessionWakeOverrideV2: () => null,
    isSessionAllowedInCurrentMode: (k) => {
      const m = /(?:qq:)?(group|private):(\d+)/.exec(String(k || ''));
      if (!m) return false;
      if (m[1] === 'private') return m[2] === '30001';
      return cfg.allow.groups.some((g) => String(g) === m[2]);
    },
    convKey: (kind, id, platform = 'qq') => `${platform}:${kind}:${id}`,
    getSocialV2State(key) {
      if (!states.has(key)) states.set(key, {});
      return states.get(key);
    },
    setTimeout(cb) { const handle = { unref() {} }; timers.set(handle, cb); return handle; },
    scheduleOwnerProactiveV2(key) {
      if (!sandbox.proactiveTargetEnabled(key) || cfg.socialV2?.enabled === false) return;
      const st = sandbox.getSocialV2State(key);
      if (st.proactiveTimer) return;
      st.proactiveTimer = sandbox.setTimeout(() => {
        st.proactiveTimer = null;
        if (!sandbox.proactiveTargetEnabled(key)) return;
        void sandbox.sendWakePromptV2(key, 'proactiveCheck');
        sandbox.scheduleOwnerProactiveV2(key);
      });
    },
    ensureWakeableV2() {},
    isConversationBusyV2: () => false,
    boundedTimerDelay: (n) => n,
    log() {},
    sendWakePromptV2: async (key) => { wakes.push(key); },
  };
  const combinedCode = `${bridgeSrc.slice(from, syncEnd)}\n${bridgeSrc.slice(schedFrom, schedEnd)}\nMath.random = () => 0;`;
  vm.runInNewContext(combinedCode, sandbox);
  sandbox.syncProactiveTimersV2();
  assert.deepEqual([...states.keys()], ['qq:private:30001']);
  cfg.proactiveGroupIds = ['10001', '99999'];
  sandbox.syncProactiveTimersV2();
  sandbox.scheduleProactiveCheckV2('qq:group:10002');
  sandbox.scheduleProactiveCheckV2('qq:private:30002');
  assert.deepEqual([...states.keys()], ['qq:private:30001', 'qq:group:10001']);
  const groupState = states.get('qq:group:10001');
  timers.get(groupState.proactiveTimer)();
  assert.deepEqual(wakes, ['qq:group:10001']);
  cfg.socialV2.proactive.enabled = false;
  timers.get(groupState.proactiveTimer)();
  assert.equal(groupState.proactiveTimer, null);
  timers.get(states.get('qq:private:30001').proactiveTimer)();
  assert.deepEqual(wakes, ['qq:group:10001', 'qq:private:30001']);
  cfg.socialV2.proactive.enabled = true;
  sandbox.syncProactiveTimersV2();
  cfg.proactiveGroupIds = [];
  timers.get(groupState.proactiveTimer)();
  assert.equal(groupState.proactiveTimer, null);
  assert.equal(wakes.length, 2);

  // 路由逐群保存/撤销/失败回滚/白名单删群联动
  const routeCfg = { allow: { groups: [10001, '10002'], private: [] }, proactiveGroupIds: [], socialV2: { proactive: { enabled: false } } };
  let disk = structuredClone(routeCfg);
  const scheduled = [];
  const cancelled = [];
  let failWrite = false;
  const router = createConsoleAdminRoutes({
    cfg: routeCfg,
    ROOT: '.',
    log() {},
    reconcileSessionPolicies() {},
    seedContactsCacheFromDisk() {},
    resolveSessionDisplayMeta: () => ({ groupName: '测试群' }),
    readConfigObject: () => structuredClone(disk),
    atomicWriteJson(_p, value) {
      if (failWrite) throw new Error('write failed');
      disk = structuredClone(value);
    },
    scheduleProactiveCheckV2: (k) => scheduled.push(k),
    cancelProactiveCheckV2: (k) => cancelled.push(k),
  });
  const call = async (body, endpoint = '/api/whitelist/proactive-groups') => {
    let reply;
    const matched = await router(
      { method: body ? 'POST' : 'GET', headers: {} },
      {},
      new URL(endpoint, 'http://localhost'),
      { readBody: async () => body, sendJson: (val) => { reply = val; } },
    );
    assert.equal(matched, true);
    return reply;
  };
  assert.deepEqual((await call()).groups.map((g) => g.enabled), [false, false]);
  await Promise.all(['10001', '10002'].map((groupId) => call({ groupId, enabled: true })));
  assert.deepEqual(disk.proactiveGroupIds.sort(), ['10001', '10002']);
  assert.equal((await call()).masterEnabled, false);
  await call({ groupId: '10001', enabled: false });
  assert.deepEqual((await call()).groups.map((g) => g.enabled), [false, true]);
  assert.deepEqual(scheduled, ['qq:group:10001', 'qq:group:10002']);
  assert.equal((await call({ groupId: '99999', enabled: true })).ok, false);
  assert.equal((await call({ groupId: '10001', enabled: 'false' })).ok, false);
  failWrite = true;
  await assert.rejects(call({ groupId: '10002', enabled: false }), /write failed/);
  assert.deepEqual(routeCfg.proactiveGroupIds, ['10002']);
  failWrite = false;
  await call({ allow: { groups: [10001] } }, '/api/whitelist');
  assert.deepEqual(disk.proactiveGroupIds, []);
  assert.ok(cancelled.includes('qq:group:10002'));
  assert.deepEqual((await call()).groups.map((g) => g.id), ['10001']);

  const htmlSrc = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
  const socialJs = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'social-v2.js'), 'utf8');
  const routerJs = (fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'router.js'), 'utf8') + '\n' + fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'overview-dashboard.js'), 'utf8'));
  assert.match(htmlSrc, /id="v2GroupProactivePage"/);
  assert.match(socialJs, /data-open-proactive-groups/);
  assert.match(socialJs, /openProactiveGroups/);
  assert.match(routerJs, /closeProactiveGroups/);
});

test('win-uia.ps1 增强: 原生 keybd_event Ctrl+V 重试与实际/期望对照报错', () => {
  const psSrc = fs.readFileSync(path.join(process.cwd(), 'sidecars', 'wechat-bridge', 'win-uia.ps1'), 'utf8');
  assert.match(psSrc, /function Invoke-WxNativeCtrlV/);
  assert.match(psSrc, /keybd_event\(0x11,\s*0,\s*0/);
  assert.match(psSrc, /实际='\$actualPreview'，期望='\$expectPreview'/);
});

test('issue #18 长期记忆 qq: 前缀兼容、L0 历史跨前缀连续、wechat 严格隔离与画像 aliases_json 注入', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-i18-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({ stateDir: tmpDir });
    const now = Date.now();
    // 旧版裸 group:20001 的 L1 事实 + L0 历史
    mem.addFact({ scope: 'group:20001', category: '偏好', ownerUid: '5501', content: '阿明最喜欢冰美式不加糖', importance: 4 });
    mem.recordEvent({ scope: 'group:20001', groupId: '20001', userId: '5501', nickname: '阿明', text: '旧前缀历史消息：今天喝了冰美式', ts: now - 5000 });
    // 新版 qq:group:20001 的 L0 历史
    mem.recordEvent({ scope: 'qq:group:20001', groupId: '20001', userId: '5501', nickname: '阿明', text: '新前缀历史消息：晚上打排位', ts: now - 1000 });
    // 同数字 ID 微信群必须严格隔离
    mem.addFact({ scope: 'wechat:group:20001', category: '偏好', ownerUid: '5501', content: '微信群专属秘密约定不能串到QQ', importance: 5 });
    mem.recordEvent({ scope: 'wechat:group:20001', groupId: '20001', userId: '5501', nickname: '微信阿明', text: '微信群历史隔离测试文本', ts: now - 2000 });
    mem.upsertProfile({
      groupId: '20001',
      userId: '5501',
      nickname: '阿明',
      relation: '熟人',
      aliases: ['明哥', '大明白'],
      summary: '咖啡重度爱好者',
      affinity: 35,
    });

    const recalled = mem.recall({ scope: 'qq:group:20001', query: '冰美式', ownerUid: '5501', limit: 6 });
    assert.ok(recalled.some((f) => f.content.includes('冰美式不加糖')), 'qq:group 应召回旧版 group: 下的 L1 事实');
    assert.equal(recalled.some((f) => f.content.includes('微信群专属')), false, 'wechat:group 不得泄露到 qq:group');

    const asyncRecalled = await mem.recallAsync({ scope: 'qq:group:20001', query: '冰美式', ownerUid: '5501', embedFn: async () => [0.1, 0.2] });
    assert.ok(asyncRecalled.some((f) => f.content.includes('冰美式不加糖')));
    assert.equal(asyncRecalled.some((f) => f.content.includes('微信群专属')), false);

    const histSearch = mem.searchHistory({ scope: 'qq:group:20001', query: '历史消息' });
    assert.equal(histSearch.ok, true);
    assert.equal(histSearch.items.length, 2, 'searchHistory 应连续查到新旧 QQ 前缀下的两条历史');
    assert.equal(histSearch.items.some((x) => x.text.includes('微信群历史')), false);

    const histPage = mem.listHistoryPage({ scope: 'group:20001', limit: 10 });
    assert.equal(histPage.items.length, 2);
    const oldEvent = histPage.items.find((x) => x.text.includes('旧前缀'));
    assert.ok(oldEvent?.id);
    const ctxRes = mem.getHistoryContext({ scope: 'qq:group:20001', eventId: oldEvent.id, before: 2, after: 2 });
    assert.equal(ctxRes.ok, true);
    assert.equal(ctxRes.items.length, 2, 'getHistoryContext 应能跨越新旧 QQ 前缀拼接上下文');

    // 私聊 L0 历史也兼容互通
    mem.recordEvent({ scope: 'qq:private:5501', groupId: 'private', userId: '5501', nickname: '阿明', text: '新私聊记录', ts: now });
    const privHist = mem.listHistoryPage({ scope: 'private:5501', limit: 10 });
    assert.equal(privHist.items.length, 1);

    const inj = mem.buildPromptInjection({ scope: 'qq:group:20001', query: '冰美式', speakerId: '5501' });
    assert.match(inj, /称呼:明哥\/大明白/);
    assert.match(inj, /冰美式不加糖/);
  } finally {
    try { mem?.close?.(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('issue #17 热更新 MCP 刷新顺序、agentTokenOk 裸 key 解析与私聊报错拦截', () => {
  const usageSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'usage-and-system.js'), 'utf8');
  const exitPos = usageSrc.indexOf('process.exit(0);');
  const racePos = usageSrc.indexOf('Promise.race([');
  assert.ok(racePos > 0 && exitPos > racePos, 'process.exit(0) 必须在 await Promise.race([refreshMcp(), ...]) 之后执行');

  const bridgeSrc = readBridgeSourceTree(process.cwd());
  assert.match(bridgeSrc, /const agentTokenOk = \(key, token\) => \{[\s\S]{0,400}(?:resolveSessionPlatform\(key\)|findSocialV2StateReadOnly\(key\))/);
  assert.match(bridgeSrc, /function findSocialV2StateReadOnly\(rawKey\) \{[\s\S]{0,900}resolveSessionPlatform\(bareKey\)/);
  assert.match(bridgeSrc, /looksLikeInternalSummary[\s\S]{0,300}发送失败[\s\S]{0,200}agent\\s\*token/);

  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  assert.equal(mcpSrc.includes("'会话 key，格式 group:群号 或 private:QQ号'"), false, 'MCP schema 应更新为带 qq: 前缀示例');

  // 活跃群聊 lively 概率提升至 0.3，思考中译接入国内 Bing CN 通道
  assert.match(bridgeSrc, /lively:\s*Object\.freeze\(\{[\s\S]{0,220}probability:\s*0\.3,/);
  const liveRouteSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'sessions-and-live.js'), 'utf8');
  assert.match(liveRouteSrc, /function translateChunkViaBingCn/);
  assert.match(liveRouteSrc, /name:\s*'bing-cn'/);
});

test('open-browser windows launcher: 读取系统默认浏览器可执行文件直接拉起并以 PowerShell Start-Process 兜底，绝不调用 explorer.exe', () => {
  const adminSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'console-admin.js'), 'utf8');
  assert.match(adminSrc, /function resolveWindowsDefaultBrowserExe\(\)/);
  const idxLatest = adminSrc.indexOf('UserChoiceLatest');
  const idxLegacy = adminSrc.indexOf("http\\\\UserChoice'");
  assert.ok(idxLatest > 0 && idxLegacy > idxLatest, 'Win11 UserChoiceLatest 必须优先于旧 UserChoice 键');
  const openIdx = adminSrc.indexOf("url.pathname === '/api/open-browser'");
  assert.ok(openIdx > 0);
  const block = adminSrc.slice(openIdx, openIdx + 1200);
  assert.match(block, /resolveWindowsDefaultBrowserExe\(\)/);
  assert.match(block, /Start-Process -FilePath \$env:HAKIMI_OPEN_URL/);
  assert.equal(block.includes('explorer.exe'), false);
  assert.equal(block.includes('windowsVerbatimArguments'), false);
});

test('at_only 仅@唤醒群严禁被 replyCheck、trpg_crit 与基米求真 autoSniff 绕过', () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  assert.match(bridgeSrc, /function scheduleReplyCheckV2\(key\) \{[\s\S]{0,220}resolveSessionWakeOverrideV2\(key\)\?\.preset === 'at_only'/);
  assert.match(bridgeSrc, /if \(trpgCritEvent && !\(kind === 'group' && resolveSessionWakeOverrideV2\(key\)\?\.preset === 'at_only'\)\)/);
  assert.match(bridgeSrc, /isAtOnlyForFc[\s\S]{0,260}autoSniff:\s*false/);
});

test('slang-learner & runSlangResearch: 单字符噪音过滤、轻量化研究提示词、3条分批与超时停转保护', () => {
  const extracted = parseExtractionJson('[{"content":"n","source_id":"1"},{"content":"h","source_id":"2"},{"content":"哈基米","source_id":"3"}]');
  assert.deepEqual(extracted.map((x) => x.content), ['哈基米']);

  const prompt = buildResearchPrompt([{ content: '中转站', evidence: [{ text: '中转站又炸了' }] }]);
  assert.doesNotMatch(prompt, /web_fetch\s*抓取正文阅读/);
  assert.match(prompt, /直接给出清晰解释/);

  const parsedRes = parseResearchJson('[{"content":"中转站","meaning":"AI API 转发代理服务","confirmed":true}]');
  assert.equal(parsedRes.length, 1);
  assert.equal(parsedRes[0].confirmed, true);

  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const rsIdx = bridgeSrc.indexOf('async function runSlangResearch(candidates)');
  assert.ok(rsIdx > 0);
  const block = bridgeSrc.slice(rsIdx, rsIdx + 4600);
  assert.match(block, /MAX_RESEARCH_BATCH = 3/);
  assert.match(block, /waitLearnerTurn\(sessionId,\s*180000\)/);
  assert.match(block, /stopSessionWork\?\.\(sessionId\)/);
  assert.match(block, /normMatchKey/);
});

test('agy-image-studio outfit extraction: 扒衣提示词、上传/库内提取路由自动入库与后续换装命中', async () => {
  assert.ok(OUTFIT_EXTRACT_STYLES.flatlay && OUTFIT_EXTRACT_STYLES.sheet && OUTFIT_EXTRACT_STYLES.mannequin);
  const pFlat = buildOutfitExtractionPrompt({ style: 'flatlay', includeAccessories: true, extraHint: '保留蓝色蝴蝶结' });
  assert.match(pFlat, /flat-lay/);
  assert.match(pFlat, /Completely remove the person/);
  assert.match(pFlat, /保留蓝色蝴蝶结/);
  const pNoAcc = buildOutfitExtractionPrompt({ style: 'mannequin', includeAccessories: false });
  assert.match(pNoAcc, /ghost mannequin/);
  assert.match(pNoAcc, /omit unrelated props/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-outfit-extract-'));
  try {
    const validPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082',
      'hex',
    );
    const store = createRefImageStore({ rootDir: tmpDir });
    const srcChar = store.add({
      name: '小猫日常立绘',
      category: 'character',
      tags: '日常立绘',
      dataBase64: validPng.toString('base64'),
      fileName: 'char.png',
    });

    const extractCalls = [];
    let generatedOutPath = '';
    const handle = createExtensionsAndStickersRoutes({
      extensionManager: {
        list: () => [],
        getSummary: () => ({}),
        get: () => null,
        setEnabled: () => ({}),
        updateSettings: () => ({}),
        runCommand: async () => ({}),
        debugInvoke: async () => ({}),
        reload: async () => ({}),
      },
      refImageStore: store,
      stickerOps: {},
      clearSelfRefShownSessions: () => {},
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      extractImageImpl: async ({ prompt, referenceImages, outputDir, style }) => {
        extractCalls.push({ prompt, refLen: referenceImages?.length || 0, referenceImages, style });
        fs.mkdirSync(outputDir, { recursive: true });
        generatedOutPath = path.join(outputDir, `out-${extractCalls.length}.png`);
        fs.writeFileSync(generatedOutPath, validPng);
        return { outputPath: generatedOutPath, elapsedMs: 120 };
      },
      log: () => {},
    });

    const jsonReq = (payload) => {
      const req = Readable.from([Buffer.from(JSON.stringify(payload))]);
      req.method = 'POST';
      req.headers = {};
      return req;
    };

    // 1) 从上传图直接扒衣并自动入库「👗 服饰」
    let res1 = null;
    await handle(
      jsonReq({
        dataBase64: `data:image/png;base64,${validPng.toString('base64')}`,
        fileName: 'sailor.png',
        style: 'sheet',
        name: '蓝白水手服',
        tags: '水手服, 校服',
        autoSave: true,
      }),
      {},
      new URL('http://127.0.0.1:3120/api/ref-images/extract-outfit'),
      { readBody: async () => ({}), sendJson: (o) => { res1 = o; } },
    );
    assert.equal(res1?.ok, true);
    assert.equal(res1?.saved, true);
    assert.equal(res1?.item?.category, 'outfit');
    assert.equal(res1?.item?.isSelf, false);
    assert.match(res1?.previewDataUrl || '', /^data:image\/png;base64,/);
    assert.equal(fs.existsSync(generatedOutPath), false, '临时出图文件应已被自动清理');
    assert.equal(extractCalls.length, 1);
    assert.equal(extractCalls[0].refLen, 1);
    assert.deepEqual(extractCalls[0].referenceImages, [{ buffer: validPng, mimeType: 'image/png' }]);
    assert.match(extractCalls[0].prompt, /fashion design reference sheet/);

    // 入库后生图匹配直接命中该服饰
    const hits = store.matchByText('穿蓝白水手服自拍', { maxCount: 3 });
    assert.ok(hits.some((h) => h.id === res1.item.id && h.category === 'outfit'));

    // 2) 从库内已有参考图卡片扒衣并仅预览不入库 (autoSave: false)
    let res2 = null;
    await handle(
      jsonReq({
        sourceRefId: srcChar.id,
        style: 'flatlay',
        autoSave: false,
      }),
      {},
      new URL('http://127.0.0.1:3120/api/ref-images/extract-outfit'),
      { readBody: async () => ({}), sendJson: (o) => { res2 = o; } },
    );
    assert.equal(res2?.ok, true);
    assert.equal(res2?.saved, false);
    assert.equal(res2?.suggestedName, '小猫日常立绘·套装');
    assert.equal(extractCalls.length, 2);
    assert.deepEqual(extractCalls[1].referenceImages, [{ buffer: validPng, mimeType: 'image/png' }]);
    assert.equal(store.list().filter((x) => x.category === 'outfit').length, 1);

    // 3) 前端 HTML / JS 接线校验
    const htmlSrc = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
    const uiSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'updater-shared.js'), 'utf8');
    assert.match(htmlSrc, /id="refOutfitExtractDetails"/);
    assert.match(htmlSrc, /id="refOutfitExtractBtn"/);
    assert.match(htmlSrc, /id="refOutfitSaveBtn"/);
    assert.match(uiSrc, /\/api\/ref-images\/extract-outfit/);
    assert.match(uiSrc, /👗 扒衣/);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('preSleep 结束前蹲守卡片内置时长调节 (0.5~30分钟)、即时保存与亚分钟提示词兼容', () => {
  const htmlSrc = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
  const v2JsSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'social-v2.js'), 'utf8');
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  assert.match(htmlSrc, /id="v2PreSleepExtraWrap"/);
  assert.match(htmlSrc, /id="v2PreSleepWaitCardMin"/);
  assert.match(htmlSrc, /id="v2PreSleepWaitCardHint"/);
  assert.match(v2JsSrc, /extra:\s*'preSleep'/);
  assert.match(v2JsSrc, /v2HubMountPreSleepExtra/);
  assert.match(v2JsSrc, /preSleepWaitMs:\s*Math\.round\(minVal \* 60000\)/);
  assert.match(bridgeSrc, /preSleepDurationLabel/);
});

test('semantic-aux 默认 local-hash 向量 + 即时测试表单覆盖 + no_inject 永久不注入记忆卡', async () => {
  assert.equal(DEFAULT_SEMANTIC_AUX_CONFIG.embeddingBackend, 'local-hash');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-vec-noinj-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  try {
    const oldMs = Date.now() - 45 * 24 * 60 * 60 * 1000;
    // 1) 写入 1 条永久不注入记忆卡（故意设为低重要度 + 老时间）和 1 条普通可注入记忆
    const permRes = mem.addFact({
      scope: 'group:4001',
      category: '群规',
      content: '这是永久归档群规卡：绝对不自动注入但永久保留',
      importance: 1,
      noInject: true,
      nowMs: oldMs,
    });
    assert.equal(permRes.ok, true);

    const normRes = mem.addFact({
      scope: 'group:4001',
      category: '喜好',
      content: '管理员最喜欢喝冰美式和撸布偶猫',
      importance: 4,
      noInject: false,
    });
    assert.equal(normRes.ok, true);

    // 2) 自动提示词注入与默认 recall 绝不拉出 no_inject=1 记忆卡（0 自动注入 Token）
    const injected = mem.buildPromptInjection({ scope: 'group:4001', query: '永久归档群规卡', maxChars: 640 });
    assert.doesNotMatch(injected, /永久归档群规卡/);

    const hiddenByDefault = mem.recall({ scope: 'group:4001', query: '永久归档群规卡', limit: 6 });
    assert.equal(hiddenByDefault.some((r) => r.id === permRes.id), false);

    // 3) 开启 includeNoInject: true 按需检索可见，且夜间 Sleep 清理绝不删掉/合并它
    const sleepRes = mem.runSleepConsolidation({ nowMs: Date.now() });
    assert.ok(sleepRes.ranAt > 0);
    const onDemandHits = mem.recall({ scope: 'group:4001', query: '永久归档群规卡', limit: 6, includeNoInject: true });
    assert.equal(onDemandHits.some((r) => r.id === permRes.id && Number(r.no_inject) === 1), true);

    // 4) /api/semantic-aux/test 接收前端未保存覆盖参数并固定返回 HTTP 200 详细诊断
    let savedCfg = { ...DEFAULT_SEMANTIC_AUX_CONFIG };
    const semClient = createSemanticAuxClient({
      getConfig: () => savedCfg,
      antigravityChatFn: async () => '{"pong":true}',
    });
    const route = createMemoryV2Routes({
      getCfg: () => ({ semanticAux: savedCfg }),
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      botPermissions: { getConfig: () => ({}), updateConfig: (x) => x },
      silenceJudge: { getStats: () => ({}), getConfig: () => ({}), updateConfig: (x) => x },
      sqliteMemory: mem,
      semanticAux: semClient,
      normalizeSemanticAuxConfig,
      maskSemanticAuxConfig,
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map() }),
      sanitizeDisplayName: (s) => String(s || '').trim(),
      getRoleName: () => '哈基米',
    });

    // 测试未保存的本地向量覆盖参数 -> HTTP 200 且 dim=256
    let testStatus = 0;
    let testPayload = null;
    await route({ method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/semantic-aux/test'), {
      readBody: async () => ({ enabled: true, backend: 'antigravity', embeddingEnabled: true, embeddingBackend: 'local-hash' }),
      sendJson: (o, code = 200) => { testPayload = o; testStatus = code; },
    });
    assert.equal(testStatus, 200);
    assert.equal(testPayload?.ok, true);
    assert.equal(testPayload?.embedding?.ok, true);
    assert.equal(testPayload?.embedding?.dim, 256);

    // 测试缺少 Base URL 的 openai-compatible -> 仍返回 HTTP 200 带明文诊断（不再抛 502 吞错）
    let errStatus = 0;
    let errPayload = null;
    await route({ method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/semantic-aux/test'), {
      readBody: async () => ({ enabled: true, backend: 'antigravity', embeddingEnabled: true, embeddingBackend: 'openai-compatible', embeddingBaseUrl: '' }),
      sendJson: (o, code = 200) => { errPayload = o; errStatus = code; },
    });
    assert.equal(errStatus, 200);
    assert.equal(errPayload?.ok, false);
    assert.match(errPayload?.embedding?.error || '', /Embedding API Base URL/);

    // 5) 前端 UI 接线校验
    const htmlSrc = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
    const memJsSrc = (fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'memory.js'), 'utf8') + '\n' + fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'memory-starmap.js'), 'utf8'));
    assert.match(htmlSrc, /id="memV2FactNoInject"/);
    assert.match(memJsSrc, /data-fact-noinject/);
    assert.match(memJsSrc, /collectSemanticAuxFormPayload/);
  } finally {
    mem.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('mcp-console-app 原地重载新版界面：qq_cat_get_console_html 工具、__catMcpReloadInPlace 注入、updater-shared 热更直调与同上下文二次重载无词法冲突', async () => {
  const html = buildMcpConsoleHtml();
  assert.match(html, /window\.__catMcpReloadInPlace\s*=\s*function/);
  assert.match(html, /qq_cat_get_console_html/);
  assert.match(html, /reusingConnectedApp/);
  assert.doesNotMatch(html, /app\.close\(\)/, '原地重载严禁调用 app.close() 断开宿主 MCP postMessage 会话');

  const appSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-console-app.js'), 'utf8');
  assert.match(appSrc, /'qq_cat_get_console_html'/);
  assert.match(appSrc, /visibility:\s*\['app'\]/);

  const coreSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'core.js'), 'utf8');
  assert.match(coreSrc, /id\s*=\s*'catUiReloadInPlaceBtn'/);
  assert.match(coreSrc, /__catMcpReloadInPlace/);

  const updaterSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'updater-shared.js'), 'utf8');
  const reloadInPlaceIdx = updaterSrc.indexOf('window.__catMcpReloadInPlace');
  const locReplaceIdx = updaterSrc.indexOf('window.location.replace');
  const locReloadIdx = updaterSrc.indexOf('window.location.reload');
  assert.ok(reloadInPlaceIdx > 0, 'updater-shared.js 应在热更新完成后检测并调用 window.__catMcpReloadInPlace');
  assert.ok(reloadInPlaceIdx < locReplaceIdx && reloadInPlaceIdx < locReloadIdx, '__catMcpReloadInPlace 分支必须优先于 window.location.replace / reload');

  // 在同一个 V8 vm.Context 中模拟完整的初始加载 + window.__catMcpReloadInPlace() 二次 document.write 原地热重载：
  // 1) 验证全部 4 段内联脚本（含 16 个前端视图合并包）二次执行绝不抛 V8 顶层 let/const 重复声明 SyntaxError；
  // 2) 验证 MCP App 实例与已建立的 postMessage transport 被无损复用（connect 仅握手 1 次，close 0 次）；
  // 3) 验证旧页面的 setInterval 轮询定时器在原地重载前被清理干净，且重载后自动恢复原先所在页签。
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  assert.equal(scripts.length, 4, '打包后的 MCP HTML 应仅含 4 个 IIFE 隔离的内联 <script> 块');

  const makeStubEl = () => {
    const fn = function () { return stubEl; };
    const styleObj = new Proxy({
      setProperty() {},
      removeProperty() {},
      getPropertyValue() { return ''; },
    }, { get: (t, p) => (p in t ? t[p] : ''), set: () => true });
    const stubEl = new Proxy(fn, {
      get(_t, prop) {
        if (prop === Symbol.toPrimitive) return () => '';
        if (prop === 'then') return undefined;
        if (prop === 'length') return 0;
        if (prop === Symbol.iterator) return function* () {};
        if (prop === 'classList') return { add() {}, remove() {}, toggle() { return false; }, contains() { return false; } };
        if (prop === 'style') return styleObj;
        if (prop === 'dataset') return new Proxy({}, { get: () => '', set: () => true });
        if (prop === 'value' || prop === 'textContent' || prop === 'innerHTML' || prop === 'id' || prop === 'tagName') return '';
        if (prop === 'hidden' || prop === 'checked' || prop === 'disabled' || prop === 'open') return false;
        if (prop === 'options' || prop === 'children' || prop === 'childNodes' || prop === 'files' || prop === 'labels') return [];
        if (prop === 'getBoundingClientRect') return () => ({ top: 0, left: 0, width: 100, height: 30, right: 100, bottom: 30 });
        if (prop === 'getClientRects') return () => [];
        if (prop === 'getContext') return () => null;
        if (prop === 'querySelectorAll') return () => [];
        if (prop === 'querySelector') return () => stubEl;
        if (prop === 'closest' || prop === 'previousElementSibling' || prop === 'nextElementSibling') return () => null;
        if (prop === 'matches' || prop === 'hasAttribute') return () => false;
        if (prop === 'getAttribute') return () => '';
        return stubEl;
      },
      set() { return true; },
      apply() { return stubEl; },
    });
    return stubEl;
  };

  const el = makeStubEl();
  let connectCount = 0;
  let closeCount = 0;
  let rawIntervalSeq = 0;
  let writtenHtml = '';
  const activeIntervals = new Set();
  const winListeners = new Map();

  const doc = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'documentElement' || prop === 'body' || prop === 'head' || prop === 'activeElement') return el;
      if (prop === 'hidden') return true;
      if (prop === 'getElementById' || prop === 'createElement' || prop === 'createTextNode' || prop === 'querySelector') return () => el;
      if (prop === 'querySelectorAll') return () => [];
      if (prop === 'open' || prop === 'close' || prop === 'addEventListener' || prop === 'removeEventListener') return () => {};
      if (prop === 'write') return (chunk) => { writtenHtml = chunk; };
      return el;
    },
    set() { return true; },
  });

  const win = {
    document: doc,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    location: { protocol: 'https:', hostname: 'mcp.local', href: 'https://mcp.local/', search: '', hash: '' },
    history: { replaceState() {}, pushState() {} },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    navigator: { clipboard: {} },
    CSS: { escape: (s) => String(s), supports: () => true },
    HTMLElement: class {},
    HTMLSelectElement: class {},
    HTMLInputElement: class {},
    Event: class { constructor(t) { this.type = t; } },
    CustomEvent: class { constructor(t) { this.type = t; } },
    URL, URLSearchParams, Promise, Map, Set, WeakMap, WeakSet, Array, Object, Number, String, Boolean, Math, Date, RegExp, Error, TypeError, JSON,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => { const id = ++rawIntervalSeq; activeIntervals.add(id); return id; },
    clearInterval: (id) => { activeIntervals.delete(id); },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      winListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    performance: { now: () => 0 },
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
    __MCP_EXT_APPS__: {
      App: class MockApp {
        constructor(info) { this._appInfo = info; this.transport = null; }
        async connect() {
          connectCount += 1;
          const msgFn = () => {};
          this.transport = { messageListener: msgFn };
          win.addEventListener('message', msgFn);
        }
        async close() { closeCount += 1; this.transport = null; }
        getHostContext() { return {}; }
        async callServerTool({ name }) {
          if (name === 'qq_cat_get_console_html') {
            return { structuredContent: { ok: true, version: '3.2.0', uiHash: 'test3200', html } };
          }
          return { structuredContent: { ok: true, json: { ok: true } } };
        }
      },
    },
  };
  win.window = win;
  win.globalThis = win;
  win.self = win;
  const ctx = vm.createContext(win);

  // 第 1 次加载并切到 operations 页签
  for (const code of scripts) vm.runInContext(code, ctx);
  await new Promise((r) => setImmediate(r));
  win.setConsolePage('operations', { updateHash: false });
  assert.equal(connectCount, 1, '首次加载应建立 1 次 MCP App 连接');
  assert.ok(activeIntervals.size > 0, '首次加载应注册控制台后台轮询定时器');
  assert.equal(win.__catMcpGetCurrentPage(), 'operations');

  // 调用 window.__catMcpReloadInPlace()，并在同一 vm.Context 中执行写回的新 HTML 脚本
  const reloadRes = await win.__catMcpReloadInPlace();
  assert.equal(reloadRes.ok, true);
  assert.equal(writtenHtml, html);
  assert.equal(activeIntervals.size, 0, 'document.write 前应清空旧页面的轮询定时器避免双倍轮询泄漏');
  // 模拟 Chromium document.open 清空 window 事件监听器的场景，验证重载脚本会自动重绑 MCP messageListener
  winListeners.clear();

  for (const code of scripts) vm.runInContext(code, ctx);
  await new Promise((r) => setImmediate(r));
  assert.equal(connectCount, 1, '原地热重载必须复用已连接的 MCP App 实例，不得重复发起 ui/initialize');
  assert.equal(closeCount, 0, '原地热重载不得调用 app.close()');
  assert.equal(winListeners.get('message')?.has(win.__catMcpAppInstance.transport.messageListener), true, '原地热重载后应确保 MCP postMessage 监听器处于挂载状态');
  assert.equal(win.__catMcpGetCurrentPage(), 'operations', '原地热重载后应无缝停留在用户先前的页签');
});
