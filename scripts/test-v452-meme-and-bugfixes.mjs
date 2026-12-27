/**
 * v4.5.2 回归测试套件：
 * - Task A：通用疑似梗识别、本地优先 + 三层联网查梗级联与防装懂/直接接梗提示
 * - Task B：11 项问题修复（mdToPlain 乘号/双下划线、TRPG 骰子乘法/括号、新建闹钟防立即误响、
 *           侧栏抖音开关恢复私信轮询、AI 编曲标记已发送、侧栏跳转刷新联系人、微信相对路径发文件、
 *           重新进群首条消息不丢失、HTTP 响应中途断连防挂起、macOS 微信自动发现会话、凭据同步时间持久化）
 */
import assert from 'node:assert/strict';
import { Duplex } from 'node:stream';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { mdToPlain } from '../src/md-to-plain.js';
import { handleTrpgCommand, rollDiceExpression } from '../src/trpg-dice.js';
import { resolveRollExprWithSheet } from '../src/trpg-dice-pools-and-copy.js';
import { createReminderStore, evaluateDueReminders } from '../src/reminders.js';
import { inspectBotAgyHomeCredentials, syncBotAgyHomeCredentials } from '../src/agy/bot-home-isolation.js';
import { postOneBotJsonKeepAlive } from '../src/onebot-client.js';
import { createSocialV2MediaRoutes } from '../src/routes/social-v2-media.js';
import { createConsoleAdminRoutes } from '../src/routes/console-admin.js';
import { createSnapshotAndNoticesRuntime } from '../src/bridge/social-v2-snapshot-and-notices.js';
import {
  buildMemeCascadePlan,
  buildSuspectedMemeTurnHint,
  detectSuspectedMeme,
  hasConfirmedLocalSlangMatch,
} from '../src/meme-suspect.js';
import { buildMemeSearchQuery, lookupMemeOnline } from '../src/web-search.js';
import { executeHostLookupAsync, sniffWakePromptIntents } from '../src/v2-hybrid-speedup.js';
import { sniffExternalToolIntents } from '../src/external-chat-tools.js';
import { MacAxDriver, WeChatOneBotBridge, WinUiaDriver } from '../sidecars/wechat-bridge/bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

test('Task A: 通用疑似梗识别（无“梗”字短句/人名+异常事件/缩写/追问纠偏）与日常误触防护', () => {
  // 1. “康神开播了” —— 人名/尊称 + 突发事件，未出现“梗”字也应识别为疑似梗
  const ks = detectSuspectedMeme({
    unreadMessages: [{ plain: '康神开播了', sender: '主人', userId: '10001' }],
    isPrivate: true,
    isOwner: true,
    directedWake: true,
  });
  assert.equal(ks.suspected, true);
  assert.equal(ks.category, 'entity_abnormal_event');
  assert.equal(ks.candidate, '康神开播了');
  assert.equal(ks.entityHint, '康神');
  assert.ok(ks.plan);
  assert.equal(ks.plan.webCascade[0].tier, 'full_meme');
  assert.match(ks.plan.webCascade[0].query, /^"康神开播了" 是什么梗/);
  assert.equal(ks.plan.webCascade[1].tier, 'raw_or_abbrev');
  assert.equal(ks.plan.webCascade[1].coreTerm, '康神开播了');
  assert.equal(ks.plan.webCascade[ks.plan.webCascade.length - 1].tier, 'entity_only');
  assert.equal(ks.plan.webCascade[ks.plan.webCascade.length - 1].coreTerm, '康神');

  // 2. 首字母缩写 “kskbl”
  const abbrev = detectSuspectedMeme({
    unreadMessages: [{ plain: 'kskbl', sender: '群友A', userId: '20002' }],
    directedWake: true,
  });
  assert.equal(abbrev.suspected, true);
  assert.equal(abbrev.category, 'abbrev_or_alias');
  assert.match(abbrev.plan.webCascade[0].query, /^"kskbl" 是什么梗/);
  assert.equal(abbrev.plan.webCascade[1].query, 'kskbl');

  // 3. 用户追问“不是梗吗”：自动回溯上一条人类原话“康神开播了”
  const followup = detectSuspectedMeme({
    unreadMessages: [{ plain: '不是梗吗', sender: '主人', userId: '10001' }],
    recentMessages: [
      { plain: '康神开播了', sender: '主人', isSelf: false },
      { plain: '去哪看呀，今天打排位吗？', sender: '猫猫', isSelf: true },
      { plain: '不是梗吗', sender: '主人', isSelf: false },
    ],
    isPrivate: true,
    isOwner: true,
    directedWake: true,
  });
  assert.equal(followup.suspected, true);
  assert.equal(followup.category, 'followup_meme_correction');
  assert.equal(followup.candidate, '康神开播了');

  // 4. 群聊复读刷梗
  const rep = detectSuspectedMeme({
    unreadMessages: [
      { plain: '神人操作', userId: '1' },
      { plain: '神人操作', userId: '2' },
    ],
    directedWake: false,
  });
  assert.equal(rep.suspected, true);
  assert.equal(rep.category, 'repeat_chain');

  // 5. 普通日常问候、生活状态与任务请求绝不误判为梗
  for (const plain of ['早上好呀', '今天中午吃什么', '我去洗澡了', '帮我写一段Python代码']) {
    const res = detectSuspectedMeme({
      unreadMessages: [{ plain, sender: '主人', userId: '10001' }],
      isPrivate: true,
      isOwner: true,
      directedWake: true,
    });
    assert.equal(res.suspected, false, `普通日常语句不应误触发疑似梗: ${plain}`);
  }

  // 6. 工具意图唤醒同步解锁
  const sniffLazy = sniffWakePromptIntents({
    unreadMessages: [{ plain: '康神开播了', sender: '主人', userId: '10001' }],
    isPrivate: true,
    isOwner: true,
    directedWake: true,
    lazyEnabled: true,
  });
  assert.equal(sniffLazy.needsMemeCheck, true);
  assert.equal(sniffLazy.suspectedMeme.candidate, '康神开播了');

  const extSniff = sniffExternalToolIntents('康神开播了');
  assert.equal(extSniff.matchedTools.has('web_search'), true);

  const hintText = buildSuspectedMemeTurnHint(ks, { hasNativeSearchWeb: true });
  assert.match(hintText, /"康神开播了" 是什么梗/);
  assert.match(hintText, /命中梗就直接顺着接/);
});

test('Task A: 本地黑话优先 + 联网三层查梗级联（完整原话+梗 → 原话/缩写 → 人名兜底防编造）', async () => {
  // 保持既有 buildMemeSearchQuery 契约兼容
  assert.equal(buildMemeSearchQuery('老吴 哈基米 是什么梗', { mode: 'web' }).searchQuery, '"老吴" 是什么梗 表情包 意思');
  assert.match(buildMemeSearchQuery('哈基米叮咚鸡南北绿豆', { mode: 'slang' }).searchQuery, /^哈基米叮咚鸡南北绿豆 是什么梗/);
  assert.equal(hasConfirmedLocalSlangMatch('康神开播了', [{ content: '康神开播了', meaning: '无畏契约直播切片梗' }]), true);

  // 1) 本地黑话已命中时，即使模型请求 type="web" 也直接零联网秒回本地释义
  let webCalledOnLocalHit = 0;
  const localFirstRes = await executeHostLookupAsync({
    lookupEnv: { lookupType: 'web', query: '"康神开播了" 是什么梗' },
    key: 'qq:private:10001',
    querySlangFn: () => [{ content: '康神开播了', meaning: '无畏契约 EDG 康康与主播 cxy0714 直播切片定型文' }],
    webLookupFn: async () => {
      webCalledOnLocalHit += 1;
      return { results: [] };
    },
  });
  assert.equal(localFirstRes.hitCount, 1);
  assert.equal(localFirstRes.source, 'local');
  assert.equal(webCalledOnLocalHit, 0);
  assert.match(localFirstRes.continuationPrompt, /cxy0714/);

  // 2) 本地未命中 -> 严格按 Tier 1 ("完整原话" 是什么梗) -> Tier 2 (原话/缩写) -> Tier 3 (人名实体) 顺序查询
  const seenQueries = [];
  const tier2Hit = await lookupMemeOnline('康神开播了 (kskbl)', {
    searchFn: async (query) => {
      seenQueries.push(query);
      if (seenQueries.length === 1) {
        return { results: [{ title: '无关网页', snippet: '今日天气晴朗温度适宜' }] };
      }
      return {
        results: [{
          title: 'cxy0714 康神开播了 kskbl 直播切片原话',
          snippet: '无畏契约圈热门梗，源自 EDG 选手 ZmjjKK（康神）与主播 cxy0714 的经典直播切片台词。',
        }],
      };
    },
  });
  assert.equal(tier2Hit.ok, true);
  assert.equal(tier2Hit.matchedTier, 'raw_or_abbrev');
  assert.match(seenQueries[0], /^"康神开播了" 是什么梗/);
  assert.match(seenQueries[1], /kskbl|康神开播了/);
  assert.equal(seenQueries.some((q) => /^康神(?:\s+梗)?$/.test(q)), false, '前序层级已命中梗释义时不得退化到仅搜人名');

  // 3) 仅最后兜底命中人名实体（未查到整句梗出处）时，提示词必须明确警告不得装懂硬编梗
  const entityOnlyQueries = [];
  const tier3Res = await executeHostLookupAsync({
    lookupEnv: { lookupType: 'web', query: '康神今天开播了' },
    key: 'qq:private:10001',
    querySlangFn: () => [],
    webLookupFn: (q, opts) => lookupMemeOnline(q, {
      ...opts,
      searchFn: async (query) => {
        entityOnlyQueries.push(query);
        if (/^康神(?:\s+梗)?$/.test(query)) {
          return {
            results: [{
              title: 'ZmjjKK（郑永康 / 康神）无畏契约直播选手资料',
              snippet: 'EDG 无畏契约分部职业选手，常用外号康康、康神，经常在直播切片中出现。',
            }],
          };
        }
        return { results: [] };
      },
    }),
  });
  assert.equal(tier3Res.matchedTier, 'entity_only');
  assert.match(entityOnlyQueries[entityOnlyQueries.length - 1], /^康神/);
  assert.match(tier3Res.continuationPrompt, /请勿强行装懂编梗/);
});

test('Bug #1: mdToPlain 保留算式乘号与 Python/C++ 双下划线标识符，同时正常清理 Markdown 粗斜体', () => {
  assert.equal(mdToPlain('3*4*5等于60'), '3*4*5等于60');
  assert.equal(mdToPlain('(2+3)*(4+5)*6 = 270'), '(2+3)*(4+5)*6 = 270');
  assert.equal(mdToPlain('类的 __init__ 和 __name__ 方法'), '类的 __init__ 和 __name__ 方法');
  assert.equal(mdToPlain('代码 `3*4*5` 与 `__custom_hook__`'), '代码 3*4*5 与 __custom_hook__');
  assert.equal(mdToPlain('**粗体** *斜体* __强调文本__ ~~删除~~'), '粗体 斜体 强调文本 删除');
  assert.equal(mdToPlain('这是*重点*哦'), '这是重点哦');
});

test('Bug #2: TRPG 骰子引擎支持乘法/除法/括号（.r 3d6*5 与 CoC 车卡 (2d6+6)*5），不再把 *5 误作原因忽略', () => {
  const resolved = resolveRollExprWithSheet('3d6*5', { defaultExpr: '1d100' });
  assert.equal(resolved.expr, '3d6*5');
  assert.equal(resolved.reason, '');

  const resolvedWithReason = resolveRollExprWithSheet('(2d6+6)×5 体型', { defaultExpr: '1d100' });
  assert.equal(resolvedWithReason.expr, '(2d6+6)*5');
  assert.equal(resolvedWithReason.reason, '体型');

  for (let i = 0; i < 20; i += 1) {
    const r = rollDiceExpression('3d6*5');
    const val = r.results[0].total;
    assert.ok(val >= 15 && val <= 90 && val % 5 === 0, `3d6*5 结果必须是 5 的倍数且在 15~90 内，实际=${val}`);
  }

  const cmdRes = handleTrpgCommand({
    text: '.r 3d6*5 力量车卡',
    sessionKey: 'qq:group:9001',
    userId: '1001',
    senderName: '调查员甲',
    store: null,
    config: { enabled: true },
  });
  assert.equal(cmdRes.handled, true);
  assert.match(cmdRes.publicReply, /因为「力量车卡」/);
  assert.match(cmdRes.publicReply, /3d6\*5 = \[\d+\+\d+\+\d+\]\*5 = \d+/);

  const divRes = rollDiceExpression('1d100/2');
  assert.ok(divRes.results[0].total >= 0 && divRes.results[0].total <= 50);
  assert.throws(() => rollDiceExpression('1d6/0'), /除数不能为 0/);
});

test('Bug #3: 新建闹钟在设定时间刚过去 5 分钟容错窗口内不会立即误触发，次日到点正常触发', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-rem-v452-'));
  try {
    const store = createReminderStore({ filePath: path.join(tmpDir, 'reminders.json') });
    // 北京时间 2026-12-08 08:03:10 = UTC 2026-12-08T00:03:10Z
    const createdAt0803 = Date.parse('2026-12-08T00:03:10Z');
    const added = store.add({
      key: 'private:10001',
      scheduleType: 'daily',
      time: '08:00',
      message: '早八打卡',
      nowMs: createdAt0803,
    });
    assert.equal(added.ok, true);

    // 30 秒后（08:03:40）轮询：绝不能立刻误响
    const due30s = store.pollDue(Date.parse('2026-12-08T00:03:40Z'));
    assert.equal(due30s.length, 0, '08:03 新建的每天 08:00 闹钟不得在当轮 5 分钟宽限期内立即触发');

    // 次日 08:01:00 轮询：正常触发
    const dueNextDay = store.pollDue(Date.parse('2026-12-09T00:01:00Z'));
    assert.equal(dueNextDay.length, 1);
    assert.equal(dueNextDay[0].id, added.reminder.id);

    // 跨零点验证：北京时间 00:02:00 新建 "每天 23:59" 也不得在 00:02:30 误触发
    const crossCreated = Date.parse('2026-12-08T16:02:00Z'); // BJ 2026-12-09 00:02:00
    const crossCheck = evaluateDueReminders([{
      id: 'rem_cross',
      key: 'private:10001',
      scheduleType: 'daily',
      time: '23:59',
      enabled: true,
      createdAt: crossCreated,
      lastTriggeredDate: '',
    }], Date.parse('2026-12-08T16:02:30Z'));
    assert.equal(crossCheck.dueItems.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Bug #4 & Bug #6: 侧栏抖音开关重开恢复 syncChatPoller，且微信白名单跳转调用 fetchContactsQuietly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-dy-v452-'));
  try {
    const cfgFile = path.join(tmpDir, 'config.json');
    fs.writeFileSync(cfgFile, JSON.stringify({ douyin: { enabled: true } }), 'utf8');
    const calls = [];
    const ctx = {
      ROOT: tmpDir,
      STATE_DIR: tmpDir,
      cfg: { douyin: { enabled: true } },
      readConfigObject: (fp) => JSON.parse(fs.readFileSync(fp, 'utf8')),
      readJsonSafe: (fp, def) => { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return def; } },
      atomicWriteJson: (fp, obj) => fs.writeFileSync(fp, JSON.stringify(obj, null, 2), 'utf8'),
      douyinWatch: {
        stopAutonomousWatch: (reason) => calls.push(`stop:${reason}`),
        syncChatPoller: () => calls.push(`sync:${ctx.cfg.douyin.enabled}`),
      },
      log: () => {},
    };
    const handler = createConsoleAdminRoutes(ctx);
    const base = 'http' + '://localhost';

    let resp = null;
    await handler(
      { method: 'POST', headers: {} },
      {},
      new URL('/api/ui-prefs', base),
      {
        readBody: async () => ({ featureToggles: { douyin: false } }),
        sendJson: (payload) => { resp = payload; },
      },
    );
    assert.equal(resp?.ok, true);
    assert.equal(ctx.cfg.douyin.enabled, false);

    await handler(
      { method: 'POST', headers: {} },
      {},
      new URL('/api/ui-prefs', base),
      {
        readBody: async () => ({ featureToggles: { douyin: true } }),
        sendJson: (payload) => { resp = payload; },
      },
    );
    assert.equal(ctx.cfg.douyin.enabled, true);
    assert.deepEqual(calls, ['stop:侧栏关闭抖音开关', 'sync:false', 'sync:true']);

    const { readConsoleViewSource } = await import('./helpers/console-view-vm.mjs');
    const sessionsViewSrc = readConsoleViewSource('sessions', { includeCompanions: false });
    assert.equal(sessionsViewSrc.includes('loadObContacts'), false);
    assert.match(sessionsViewSrc, /fetchContactsQuietly\(\{\s*manual:\s*false\s*\}\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Bug #5 & Bug #7: AI 编曲发歌登记 sendToolSucceededSessions，且微信发文件支持相对路径', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-media-v452-'));
  try {
    const wsDir = path.join(tmpDir, 'cat-workspace');
    const stateDir = path.join(tmpDir, 'state');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(path.join(stateDir, 'media-cache'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'hello.txt'), '猫咪测试笔记内容', 'utf8');

    const succeeded = new Set();
    const sentFiles = [];
    const convState = {
      recentMessages: [],
      unread: [],
      wakeConfig: { noActionCount: 2 },
    };
    const ctx = {
      ROOT: tmpDir,
      STATE_DIR: stateDir,
      cfg: { socialV2: { musicComposer: { enabled: true } } },
      currentMode: 'reserved2',
      socialV2: { paused: false },
      state: { sessions: { 'wechat:private:8801': 'sid_wx_8801', 'qq:group:7701': 'sid_qq_7701' } },
      sendToolSucceededSessions: succeeded,
      canonicalV2Key: (k) => k,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      isGroupMutedNow: () => false,
      getSocialV2State: () => convState,
      saveSocialV2State: () => {},
      appendActivity: () => {},
      log: () => {},
      hasKnownTokenFragment: () => false,
      shouldAuditKey: () => false,
      extensionManager: {
        runAction: async () => ({
          ok: true,
          result: { ok: true, title: '夜曲测试', code: 'ok', durationSec: 12 },
        }),
      },
      whaleWechatAdapter: {
        isTransportReady: () => true,
        enqueueFileSend: async (key, realPath, opts) => {
          sentFiles.push({ key, realPath, fileName: opts?.fileName });
          return { actionId: 'act_file_1', delivery: 'queued', bytes: 24 };
        },
        enqueueAsyncTextMessage: () => {},
      },
    };
    const route = createSocialV2MediaRoutes(ctx);
    const base = 'http' + '://localhost';

    // Bug #5: AI 编曲在真实 ctx.sendToolSucceededSessions (Set) 下正确标记会话已发送
    let composeOut = null;
    await route(
      { method: 'POST', headers: { 'x-agent-token': 'tok' } },
      {},
      new URL('/api/socialV2/compose-music', base),
      {
        readBody: async () => ({ key: 'qq:group:7701', score: { title: '夜曲测试', tracks: [] } }),
        sendJson: (p) => { composeOut = p; },
      },
    );
    assert.equal(composeOut?.ok, true);
    assert.equal(succeeded.has('sid_qq_7701'), true, 'compose-music 成功后必须将会话 ID 记入 sendToolSucceededSessions');

    // Bug #7: 微信相对路径（裸文件名与 cat-workspace/ 前缀）发文件均正常解析，路径穿越仍 403 拦截
    for (const rel of ['hello.txt', 'cat-workspace/hello.txt']) {
      let fileOut = null;
      let code = 200;
      await route(
        { method: 'POST', headers: { 'x-agent-token': 'tok' } },
        {},
        new URL('/api/socialV2/wechat-send-file', base),
        {
          readBody: async () => ({ key: 'wechat:private:8801', filePath: rel }),
          sendJson: (p, status = 200) => { fileOut = p; code = status; },
        },
      );
      assert.equal(code, 200, `相对路径 ${rel} 应发送成功`);
      assert.equal(fileOut?.ok, true);
    }
    assert.equal(sentFiles.length, 2);

    let traversalCode = 200;
    await route(
      { method: 'POST', headers: { 'x-agent-token': 'tok' } },
      {},
      new URL('/api/socialV2/wechat-send-file', base),
      {
        readBody: async () => ({ key: 'wechat:private:8801', filePath: '../outside.txt' }),
        sendJson: (_p, status = 200) => { traversalCode = status; },
      },
    );
    assert.equal(traversalCode, 403);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Bug #8 & Bug #10: 重新进群后第一条消息不丢失（微信 WinUiaDriver + QQ 退群重进重置）且 macOS 微信自动发现生效', async () => {
  // 1) 微信 WinUiaDriver：启动基线完成后，新进群/退群重进的第一条消息必须立即投递，不再被 prev===undefined 吞掉
  let step = 0;
  const discoveredWin = [];
  const winDrv = new WinUiaDriver({
    selfName: '猫猫',
    onDiscoveredChats: (list) => discoveredWin.push(...list),
    execFileFn: async () => {
      step += 1;
      if (step === 1) {
        return JSON.stringify([
          { source: 'session', chatKey: '老群', chatName: '老群', isGroup: true, senderName: '群友A', text: '历史消息', rawSummary: '老群|历史消息|' },
        ]);
      }
      if (step === 2) {
        // 模拟老群被移出
        return JSON.stringify([
          { source: 'session', chatKey: '老群', chatName: '老群', isGroup: true, senderName: '系统', text: '你已被移出群聊', rawSummary: '老群|你已被移出群聊|' },
        ]);
      }
      // step === 3: 重新进老群 + 新进一个全新群，收到第一条消息
      return JSON.stringify([
        { source: 'session', chatKey: '老群', chatName: '老群', isGroup: true, senderName: '群友B', text: '欢迎猫猫回来', rawSummary: '老群|欢迎猫猫回来|1' },
        { source: 'session', chatKey: '新加群', chatName: '新加群', isGroup: true, senderName: '群友C', text: '新人好呀', rawSummary: '新加群|新人好呀|1' },
      ]);
    },
  });
  assert.deepEqual(await winDrv.pollIncoming(), []);
  assert.deepEqual(await winDrv.pollIncoming(), []);
  const rejoinedMsgs = await winDrv.pollIncoming();
  assert.equal(rejoinedMsgs.length, 2, '重进老群与新进群的第一条消息均不得丢失');
  assert.equal(rejoinedMsgs[0].text, '欢迎猫猫回来');
  assert.equal(rejoinedMsgs[1].text, '新人好呀');
  assert.ok(discoveredWin.some((c) => c.chatName === '新加群'));

  // 2) QQ OneBot：被禁言后踢出群再重进群时，handleGroupDecreaseNotice / handleGroupIncreaseNotice 自动清空残留禁言与旧 bootstrapSent
  const convs = new Map();
  const stQq = {
    notInGroup: false,
    bootstrapSent: true,
    mutedUntil: Date.now() + 600_000,
    postMuteWaitExplicitAt: true,
    recentMessages: [],
    unread: [],
  };
  convs.set('qq:group:556677', stQq);
  const snapRt = createSnapshotAndNoticesRuntime({
    STATE_DIR: os.tmpdir(),
    SEND_TIMEOUT_MS: 3000,
    getCfg: () => ({ allowAllWhenEmpty: true }),
    getCurrentMode: () => 'reserved2',
    getSocialV2: () => ({ paused: false, conversations: convs }),
    getSelfUserId: () => '999888',
    wechatHealth: {},
    messageMediaStore: new Map(),
    convKey: (kind, id, ch) => `${ch}:${kind}:${id}`,
    canonicalV2Key: (k) => k,
    isGroupSessionKey: (k) => String(k).includes(':group:'),
    allowed: () => true,
    modeAllowed: () => true,
    shouldBlockSilentReply: () => false,
    getSocialV2State: (k) => convs.get(k),
    clearSocialV2Timers: () => {},
    cancelSocialTimers: () => {},
    drainPromptQueue: () => {},
    saveSocialV2State: () => {},
    appendActivity: () => {},
    log: () => {},
  });
  snapRt.markGroupMuted('qq:group:556677', 600, 'test_ban');
  assert.equal(snapRt.isGroupMutedNow('qq:group:556677'), true);

  snapRt.handleGroupDecreaseNotice({
    notice_type: 'group_decrease',
    sub_type: 'kick_me',
    group_id: 556677,
    user_id: 999888,
    self_id: 999888,
  });
  assert.equal(stQq.notInGroup, true);
  assert.equal(stQq.bootstrapSent, false);
  assert.equal(snapRt.isGroupMutedNow('qq:group:556677'), false);

  await snapRt.handleGroupIncreaseNotice({
    notice_type: 'group_increase',
    group_id: 556677,
    user_id: 999888,
    self_id: 999888,
  });
  assert.equal(stQq.notInGroup, false);
  assert.equal(stQq.postMuteWaitExplicitAt, false);
  assert.equal(stQq.bootstrapSent, false);

  // 3) Bug #10: macOS MacAxDriver 自动发现聊天并接入 WeChatOneBotBridge.idMap，不再抛 discovered 未定义异常
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-macax-v452-'));
  try {
    let macPoll = 0;
    const macDrv = new MacAxDriver({
      selfName: '猫猫',
      execFileFn: async () => {
        macPoll += 1;
        if (macPoll === 1) {
          return JSON.stringify({
            window: '无畏契约开黑群 (5)',
            sessions: ['无畏契约开黑群 (5)', '主人小号'],
            items: ['历史旧消息'],
          });
        }
        return JSON.stringify({
          window: '无畏契约开黑群 (5)',
          sessions: ['无畏契约开黑群 (5)', '主人小号', '新朋友'],
          items: ['历史旧消息', '康神开播了'],
        });
      },
    });
    const wsDummy = 'ws' + '://localhost:65530/ws';
    const bridge = new WeChatOneBotBridge({
      wsUrl: wsDummy,
      stateDir: tmpDir,
      driver: macDrv,
    });
    bridge.ws?.close?.();

    const firstPrime = await macDrv.pollIncoming();
    assert.deepEqual(firstPrime, []);
    assert.ok(bridge.idMap.listGroups().some((g) => g.group_name === '无畏契约开黑群'));
    assert.ok(bridge.idMap.listFriends().some((f) => f.nickname === '主人小号'));

    const secondPoll = await macDrv.pollIncoming();
    assert.equal(secondPoll.length, 1);
    assert.equal(secondPoll[0].chatName, '无畏契约开黑群');
    assert.equal(secondPoll[0].isGroup, true);
    assert.equal(secondPoll[0].text, '康神开播了');
    assert.ok(bridge.idMap.listFriends().some((f) => f.nickname === '新朋友'));
    bridge.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Bug #9: postOneBotJsonKeepAlive 在 HTTP 响应流中途断开（未达 end）时立即报错退出，绝不永久挂起', async () => {
  const { EventEmitter } = await import('node:events');
  const fakeRequestFn = (_url, _opts, onRes) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => {
      setImmediate(() => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.complete = false;
        res.destroy = () => {};
        onRes(res);
        setImmediate(() => {
          res.emit('data', Buffer.from('{"partial":', 'utf8'));
          // 模拟服务端在未发完响应体时直接断开 TCP 连接（触发 close 且 res.complete === false，不触发 end）
          res.emit('close');
          req.emit('close');
        });
      });
    };
    return req;
  };

  const target = 'http' + '://localhost:3000/send_msg';
  await assert.rejects(
    () => postOneBotJsonKeepAlive(target, '{"message":"hi"}', { 'content-type': 'application/json' }, 15_000, { requestFn: fakeRequestFn }),
    /中途断开|aborted/i,
  );
});

test('Bug #11: syncBotAgyHomeCredentials 持久化写入上次同步时间戳，inspectBotAgyHomeCredentials 读回非零值', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-cred-v452-'));
  try {
    const srcHome = path.join(tmpDir, 'desktop-home');
    const dstHome = path.join(tmpDir, 'bot-home');
    const srcCredDir = path.join(srcHome, '.gemini', 'antigravity');
    fs.mkdirSync(srcCredDir, { recursive: true });
    fs.writeFileSync(path.join(srcCredDir, 'oauth_creds.json'), JSON.stringify({ refresh_token: 'dummy_refresh_for_test' }), 'utf8');

    const beforeSync = Date.now();
    const syncRes = syncBotAgyHomeCredentials({
      sourceHomeDir: srcHome,
      targetHomeDir: dstHome,
    });
    assert.equal(syncRes.ok, true);
    assert.ok(syncRes.syncedCount >= 1);

    const inspected = inspectBotAgyHomeCredentials(dstHome);
    assert.equal(inspected.hasCredentials, true);
    assert.ok(inspected.lastSyncedAt >= beforeSync, `期望 lastSyncedAt >= ${beforeSync}，实际为 ${inspected.lastSyncedAt}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
