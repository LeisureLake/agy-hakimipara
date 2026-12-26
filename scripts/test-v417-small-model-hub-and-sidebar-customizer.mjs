/**
 * v4.1.7 回归单测：
 * 1. 小模型与唤醒预判统一中枢：judgeDriver 三档（hybrid / llm-all / rule-only）行为、硬触发 100% 零浪费直通、总览内嵌双栏面板与记忆页向量通道解耦
 * 2. 左侧功能栏全项自定义：全部 15 个内置功能项均可自由选择隐藏（含保底至少保留 1 项防空屏）、极简纯聊预设及 normalizeUiSidebar 持久化校验
 */
import test from 'node:test';
import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSilenceJudge,
  normalizeSilenceJudgeConfig,
} from '../src/silence-judge.js';
import {
  DEFAULT_UI_SIDEBAR,
  normalizeUiSidebar,
} from '../src/routes/console-admin.js';
import {
  assembleConsoleTemplate,
} from '../src/console-template-assembler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function loadSidebarLogic() {
  const code = readConsoleViewSource('sidebar-nav-logic', { includeCompanions: false });
  const scope = {};
  const fn = new Function('globalThis', 'window', code);
  fn(scope, scope);
  return scope.SidebarNavLogic;
}

test('silence-judge: 问号、句尾疑问、主动求助与讨论邀请只加分一次', () => {
  const judge = createSilenceJudge({ mode: 'active', judgeDriver: 'rule-only' });
  const questions = [
    '明天上线？', '能一起去吗?', '今天开会吗', '在吗～', '那你呢', '例会改到哪天了呢…',
    '为什么又断线了', '这次为啥没更新', '这件事你怎么看', '这个怎么办啊', '忘带钥匙咋办',
    '周末去爬山好不好', '这样行不行', '能不能换一个', '要不要一起去', '有没有人愿意组队',
    '这个是不是坏了', '这么写对不对', '求推荐一款键盘', '推荐一下入门教程', '帮我看看报错',
    '麻烦大家帮忙看下', '请问几点关门', '大家觉得要改吗', '你们觉得哪种好',
    '有人知道怎么设置路由器', '谁知道附近哪有修电脑的地方', '这个词是什么意思', '这是啥意思',
    '大家周末推荐玩什么联机游戏比较好', '前面的问题解决了，帮我看看这个', '我不知道，你们觉得呢',
    '能不能帮我看看配置', '要不要试试这个办法', '这个问题有谁知道', '有人能帮忙查一下',
    '我还在路上，你呢', '这个怎么用', '我想请问一下时间', '周末推荐吃什么', '这道题怎么解',
    '这个报错怎么处理', '能否帮我找一下', '给我推荐一下小说', '能不能试试这个', '这是怎么回事',
    '今天开会吗。时间要定下来', '那你呢，明天我再来', '我还在路上呢。你们到了吗！我快到了',
    '我不知道为啥大家觉得咋办', '我不知道为什么但大家觉得该怎么做', '看看有没有新消息你们觉得如何',
    '群里有人知道哪里能修电脑', '有人知道答案吗', '你在哪里', '谁来负责', '怎么会这样',
    '今天开会吗.时间要定下来', '我不知道为啥不过要不要试一试', '我不清楚细节但各位觉得如何',
    '他只说了一句话吗', '他问了一句为什么但大家觉得该怎么做',
    '我想问怎么修电脑', '问一下怎么办', '我想问能不能换时间', '他刚才说了句实话吗',
    '正在吃饭的你呢', '还在路上的你们呢', '他说了句“行”吗', '他问了句“在吗”就走了吗',
  ];
  for (const text of questions) {
    const { score, reason } = judge.evaluate({ text });
    assert.match(reason, /包含讨论\/提问信号/, text);
    assert.equal(score, text.length >= 16 ? 0.78 : text.length >= 8 ? 0.64 : 0.50, text);
  }
});

test('silence-judge: 陈述、感叹、转述与句中语气词不加提问分', () => {
  const judge = createSilenceJudge();
  const statements = [
    '我人生中第一个不及格是高二上政治', '我感觉我有可能超过他', '啥也没记住', '没意思', '好吧',
    '我要主观题大扯特扯了', '今天天气真好', '我觉得不太行', '我也觉得', '这个画面真好看！',
    '刚才看了一遍', '我再去试试', '我想看看结果', '我收到了系统推送', '这是昨天推荐的电影',
    '我来推荐一下这本书', '他帮我修好了电脑', '谢谢大家帮忙', '我还在写呢，先不去了',
    '他问了句在吗就走了', '我正在吃饭呢', '我还没看完呢', '我不知道为什么会这样',
    '我也不知道怎么办', '我没有想好要不要报名', '我还不确定能不能到', '看看有没有新消息',
    '没有人知道答案', '我怎么也睡不着', '啥都没发生', '谁都能学会', '哪有那么简单',
    '这图怎么看都像假的', '我终于知道为什么了', '我先看看有没有更新', '帮忙的人已经到了',
    '他还在忙着呢', '我想了半天也没想好要不要试试', '你们觉得的好看和我理解的不一样',
    '最近没怎么用这个软件', '我知道为什么要这样写了', '他说在吗然后就下线了', '今天我来帮忙',
    '有人知道真相却保持沉默', '群里有人知道了这件事', '有人知道答案也不说', '我不知道为什么',
    '我正在吃饭呢。稍等一会', '他还没回来呢，等等吧', '我怎么会知道', '我知道你在哪里',
    '我还没决定谁来负责', '我也不清楚怎么会这样', '看看有没有更新再试试能不能用',
    '我不知道有没有人知道怎么做', '我不知道为什么会有人问怎么办', '我不知道大家觉得能不能去',
    '我还没想好要不要问大家觉得怎样', '他问了句在吗，就回去了', '他问我为什么又要这么做',
    '有人问我怎么修电脑', '她问能不能换时间', '我还在等你呢', '他们正在等你们呢',
    '他说了句“你还好吗”就走了', '他问了句“你还好吗”，就回去了', '他问了一句在吗',
  ];
  for (const text of statements) assert.doesNotMatch(judge.evaluate({ text }).reason, /包含讨论\/提问信号/, text);
  assert.doesNotMatch(judge.evaluate({ text: '看看有没有'.repeat(10_000) }).reason, /包含讨论\/提问信号/);
  assert.doesNotMatch(judge.evaluate({ text: '好不怎么也没啥'.repeat(10_000) + '呢，后来试试' }).reason, /包含讨论\/提问信号/);
});

test('silence-judge: 近期对话流中的中等长度陈述留在 hybrid 灰区，真实提问直放', async () => {
  const judge = createSilenceJudge({ mode: 'active', judgeDriver: 'hybrid' });
  const seen = [];
  const evaluate = text => judge.evaluateAsync({
    text, key: 'group:test', reason: 'random', nowMs: 100_000,
    recentMessages: [{ isSelf: true, time: 90_000 }],
    llmJudge: async ({ text }) => { seen.push(text); return { speak: false, confidence: 0.9 }; },
  });
  const statement = '我感觉我有可能超过他';
  const review = await evaluate(statement);
  assert.equal(review.score, 0.67);
  assert.equal(review.llmUsed, true);
  assert.equal(review.blocked, true);
  const question = await evaluate('这件事你们怎么看');
  assert.equal(question.score, 0.89);
  assert.equal(question.blocked, false);
  assert.deepEqual(seen, [statement]);
});

test('silence-judge: 二审期间切到 off 或 shadow 时不拦截，降级与清空统计也遵循当前模式', async () => {
  for (const mode of ['off', 'shadow']) {
    for (const scenario of ['veto', 'alreadyBlocked', 'lowConfidence', 'error', 'reset']) {
      const judge = createSilenceJudge({ mode: 'active', judgeDriver: 'hybrid' });
      const pending = Promise.withResolvers();
      const result = judge.evaluateAsync({
        text: '我感觉我有可能超过他', nowMs: 100_000, llmJudge: () => pending.promise,
        recentMessages: scenario === 'veto' ? [{ isSelf: true, time: 90_000 }] : [],
      });
      assert.equal(judge.getStats().llmEvaluated, 1);
      judge.updateConfig({ mode });
      if (scenario === 'reset') judge.resetStats();
      if (scenario === 'error') pending.reject(new Error('offline'));
      else pending.resolve({ speak: false, confidence: scenario === 'lowConfidence' ? 0.1 : 1 });
      const verdict = await result;
      assert.equal(verdict.blocked, false, mode + '/' + scenario);
      assert.equal(verdict.speak, true);
      const stats = judge.getStats();
      assert.equal(stats.actuallyBlocked, 0);
      assert.equal(stats.estimatedSavedTokens, 0);
      if (scenario === 'reset') {
        assert.deepEqual(stats, createSilenceJudge({ mode }).getStats());
      } else {
        assert.equal(stats.wouldSkip + stats.passed, 1);
        assert.notEqual(stats.recentDecisions[0].verdict, 'blocked');
      }
    }
  }
});

test('Small-Model Hub: silenceJudge supports hybrid, llm-all, and rule-only while bypassing all hard triggers', async () => {
  assert.deepEqual(normalizeSilenceJudgeConfig({ mode: 'active', threshold: 0.5, judgeDriver: 'llm-all' }), {
    mode: 'active',
    threshold: 0.5,
    judgeDriver: 'llm-all',
  });
  assert.equal(normalizeSilenceJudgeConfig({ judgeDriver: 'invalid' }).judgeDriver, 'hybrid');

  // 1) Hard triggers (@ / name / pat / private) NEVER call llmJudge even in llm-all mode
  let llmCalls = 0;
  const judgeLlmAll = createSilenceJudge({ mode: 'active', threshold: 0.45, judgeDriver: 'llm-all' });
  const mockLlm = async ({ text }) => {
    llmCalls += 1;
    return { speak: text.includes('接话'), confidence: 0.9, reason: 'mock_verdict' };
  };

  const hardAt = await judgeLlmAll.evaluateAsync({
    key: 'qq:group:10001',
    reason: 'atMention',
    text: '哈哈',
    isDirect: true,
    llmJudge: mockLlm,
  });
  assert.equal(hardAt.speak, true);
  assert.equal(hardAt.bypassed, true);
  assert.equal(llmCalls, 0, 'Hard @ trigger must bypass without spending small-model tokens');

  const hardPriv = await judgeLlmAll.evaluateAsync({
    key: 'qq:private:20002',
    reason: 'private_msg',
    text: '666',
    isDirect: false,
    llmJudge: mockLlm,
  });
  assert.equal(hardPriv.speak, true);
  assert.equal(hardPriv.bypassed, true);
  assert.equal(llmCalls, 0, 'Private chat must bypass without spending small-model tokens');

  // 2) In llm-all mode, soft triggers outside gray zone (e.g. pure short noise score < 0.20) ARE sent to llmJudge
  const softNoiseOverride = await judgeLlmAll.evaluateAsync({
    key: 'qq:group:10001',
    reason: 'random_prob',
    text: '哈哈',
    isDirect: false,
    llmJudge: async () => {
      llmCalls += 1;
      return { speak: true, confidence: 0.88, reason: '气氛正好接话' };
    },
  });
  assert.equal(llmCalls, 1, 'llm-all mode sends all soft triggers to small model');
  assert.equal(softNoiseOverride.speak, true);
  assert.equal(softNoiseOverride.llmUsed, true);

  // 3) In hybrid mode, pure noise (< 0.20) is blocked at 0 Token without calling llmJudge, while gray-zone [0.20, 0.68] calls llmJudge
  let hybridLlmCalls = 0;
  const judgeHybrid = createSilenceJudge({ mode: 'active', threshold: 0.45, judgeDriver: 'hybrid' });
  const pureWater = await judgeHybrid.evaluateAsync({
    key: 'qq:group:10001',
    reason: 'random_prob',
    text: '哈哈',
    isDirect: false,
    llmJudge: async () => {
      hybridLlmCalls += 1;
      return { speak: true, confidence: 0.9 };
    },
  });
  assert.equal(pureWater.blocked, true);
  assert.equal(hybridLlmCalls, 0, 'hybrid mode blocks pure water at 0 Token without calling small model');

  const grayZoneMsg = await judgeHybrid.evaluateAsync({
    key: 'qq:group:10001',
    reason: 'random_prob',
    text: '今天中午食堂新出的咖喱饭还行',
    isDirect: false,
    llmJudge: async () => {
      hybridLlmCalls += 1;
      return { speak: false, confidence: 0.85, reason: '普通陈述无需插嘴' };
    },
  });
  assert.equal(hybridLlmCalls, 1, 'hybrid mode invokes small model in gray zone');
  assert.equal(grayZoneMsg.blocked, true);

  // 4) In rule-only mode, gray-zone message never calls llmJudge
  let ruleOnlyCalls = 0;
  const judgeRuleOnly = createSilenceJudge({ mode: 'active', threshold: 0.45, judgeDriver: 'rule-only' });
  await judgeRuleOnly.evaluateAsync({
    key: 'qq:group:10001',
    reason: 'random_prob',
    text: '今天中午食堂新出的咖喱饭还行',
    isDirect: false,
    llmJudge: async () => {
      ruleOnlyCalls += 1;
      return { speak: true, confidence: 0.95 };
    },
  });
  assert.equal(ruleOnlyCalls, 0, 'rule-only mode must never call llmJudge');
});

test('Sidebar All-Item Customizer: all 17 built-in sidebar items match console.html and every single item can be hidden', () => {
  const logic = loadSidebarLogic();
  const consoleHtml = assembleConsoleTemplate(path.join(ROOT, 'public', 'console.html'));

  // Extract visible built-in nav items from #mainNav (excluding style="display:none" reference item)
  const navMatch = /<nav id="mainNav">([\s\S]*?)<\/nav>/.exec(consoleHtml);
  assert.ok(navMatch, 'console.html must contain #mainNav');
  const htmlViews = [];
  const btnRe = /<button\s+data-view="([^"]+)"([^>]*)>/g;
  let m;
  while ((m = btnRe.exec(navMatch[1])) !== null) {
    if (/display\s*:\s*none/i.test(m[2])) continue;
    htmlViews.push(m[1]);
  }
  assert.equal(htmlViews.length, 17, 'Expected 17 built-in visible sidebar items in #mainNav');

  assert.ok(htmlViews.includes('telegram') && htmlViews.includes('discord'));
  const metaIds = logic.BUILTIN_SIDEBAR_ITEMS.map((x) => x.id);
  assert.deepEqual(metaIds, htmlViews, 'BUILTIN_SIDEBAR_ITEMS must cover all 17 built-in sidebar items in exact order');

  // Every single one of the 17 items (including overview and operations) can be individually hidden!
  for (const vid of htmlViews) {
    const sanitized = logic.sanitizeHiddenViews([vid], htmlViews);
    assert.deepEqual(sanitized, [vid], `Sidebar item "${vid}" should be freely hideable`);
    const visibleAfter = logic.filterOutHiddenViews(htmlViews, sanitized);
    assert.equal(visibleAfter.includes(vid), false);
    assert.equal(visibleAfter.length, htmlViews.length - 1);
  }

  // Hiding ALL 17 items simultaneously keeps 1 fallback page visible so console never blanks out
  const hideAllAttempt = logic.sanitizeHiddenViews(htmlViews, htmlViews);
  assert.equal(hideAllAttempt.length, htmlViews.length - 1);
  const remaining = logic.filterOutHiddenViews(htmlViews, hideAllAttempt);
  assert.deepEqual(remaining, ['overview']);

  // Minimal preset keeps core 6 chat views and hides the other 11 views
  const minimalKeep = new Set(logic.MINIMAL_SIDEBAR_VISIBLE_VIEWS);
  assert.equal(minimalKeep.size, 6);
  const minimalHidden = htmlViews.filter((id) => !minimalKeep.has(id));
  assert.equal(minimalHidden.length, htmlViews.length - minimalKeep.size);

  // Backend normalizeUiSidebar persists hiddenViews and disabledFeatures cleanly
  const normalized = normalizeUiSidebar({
    mode: 'list',
    hiddenViews: ['bilibili', 'douyin', 'ncm', 'overview', 'bilibili', '../bad'],
    disabledFeatures: ['bilibili', 'ncm'],
  }, DEFAULT_UI_SIDEBAR);
  assert.deepEqual(normalized.hiddenViews, ['bilibili', 'douyin', 'ncm', 'overview']);
  assert.deepEqual(normalized.disabledFeatures, ['bilibili', 'ncm']);
});

test('Assembled console HTML includes Small-Model Hub in Overview, decoupled Vector Embedding in Memory, and customizer scripts', () => {
  const assembled = assembleConsoleTemplate(path.join(ROOT, 'public', 'console.html'));
  assert.ok(assembled.includes('id="smallModelHubPanel"'), 'Overview should embed #smallModelHubPanel');
  assert.ok(assembled.includes('id="smhModelSelect"'), 'Overview should include #smhModelSelect');
  assert.ok(assembled.includes('id="smhStrategySelect"'), 'Overview should include #smhStrategySelect');
  assert.ok(assembled.includes('向量 Embedding 检索通道（可选）'), 'Memory section should be refocused on Vector Embedding');
  assert.ok(assembled.includes('/views/small-model-hub.js'), 'console.html should load small-model-hub.js');
  assert.ok(assembled.includes('/views/sidebar-customizer.js'), 'console.html should load sidebar-customizer.js');
});

test('小模型只展示目录返回的 ID，旧选择保留并标记，外部输入不被刷新覆盖', async () => {
  const { runInNewContext } = await import('node:vm');
  const select = { value: 'off' };
  const window = {};
  const document = {readyState: 'loading', addEventListener() {}, getElementById: id => id === 'smhModelSelect' ? select : null};
  runInNewContext(readConsoleViewSource('small-model-hub', { includeCompanions: false }), {window, document});
  window.updateSmallModelCatalog();
  assert.doesNotMatch(select.innerHTML, /value="agy:/);
  window.smhAgyCatalog = [{id: 'example-high'}, {id: 'example-high'}];
  select.value = 'agy:retired';
  window.updateSmallModelCatalog();
  assert.match(select.innerHTML, /retired（已配置，当前列表未确认）/);
  assert.equal(select.innerHTML.match(/value="agy:example-high"/g).length, 1);
  assert.doesNotMatch(select.innerHTML, /example-low/);
  window.smhAgyCatalog.push({id: 'gemini-3.8-flash-tiered'}, {id: 'example-low'});
  select.value = 'agy:gemini-3.8-flash';
  window.updateSmallModelCatalog();
  assert.doesNotMatch(select.innerHTML, /3\.8-flash/);
  assert.equal(select.value, 'reselect');
  assert.match(select.innerHTML, /example-low（推荐）/);
  select.value = 'custom-openai';
  window.updateSmallModelCatalog();
  assert.equal(select.value, 'custom-openai');
});
