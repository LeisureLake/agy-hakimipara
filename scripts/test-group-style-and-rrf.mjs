// 按群说话风格学习审核 + RRF/MMR 记忆去重 + 短期 TTL + 注入透视单元测试
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  STYLE_STATUS,
  createGroupStyleManager,
  filterHumanMessagesForStyle,
} from '../src/group-style.js';
import {
  computeMemoryDecayFactor,
  fuseRrfAndMmr,
  isShortTermStateFact,
} from '../src/bm25-search.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';

test('group-style: 过滤噪声、学习去重、待审隔离与按群限长注入', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-test-'));
  try {
    let gsCfg = { enabled: true, maxInjectItems: 6, maxInjectChars: 220 };
    const mgr = createGroupStyleManager({
      stateDir: tmpDir,
      getConfig: () => gsCfg,
    });

    const filtered = filterHumanMessagesForStyle([
      { isSelf: true, sender: '猫猫', text: '我是bot自己说的话' },
      { sender: '群友A', text: '[CQ:image,file=abc.jpg]' },
      { sender: '群友B', text: '{"type":"card"}' },
      { sender: '群友C', text: '真假啊草，别骗我' },
      { sender: '群友D', text: '笑死，这波操作太下饭了' },
      { sender: '群友E', text: '确实确实，哈哈哈哈' },
    ]);
    assert.equal(filtered.length, 3);

    const learned = await mgr.learnFromMessages({
      scope: 'group:123456',
      messages: filtered,
      chatJsonFn: async () => ({
        styles: [
          { situation: '遇到离谱离奇的事', expression: '先惊呼“真假啊草”再追问一句', sample: '真假啊草，别骗我' },
          { situation: '群友翻车搞笑时', expression: '随口调侃一句“这波太下饭了”', sample: '这波操作太下饭了' },
        ],
      }),
    });
    assert.equal(learned.ok, true);
    assert.equal(learned.added.length, 2);
    assert.equal(learned.added[0].status, STYLE_STATUS.PENDING);

    // 未经管理员批准前绝不注入到提示词！
    assert.equal(mgr.buildPromptInjection('group:123456'), '');

    // 批准第一条 -> 仅对 group:123456 生效，对别的群不生效
    const targetId = learned.added[0].id;
    assert.equal(mgr.setStatus(targetId, STYLE_STATUS.APPROVED).ok, true);
    const inj = mgr.buildPromptInjection('group:123456');
    assert.ok(inj.includes('真假啊草'));
    assert.ok(inj.length <= 220);
    assert.equal(mgr.buildPromptInjection('group:999999'), '');

    // 拒绝或撤回后立即停止注入；总开关关闭时也不注入
    assert.equal(mgr.setStatus(targetId, STYLE_STATUS.REJECTED).ok, true);
    assert.equal(mgr.buildPromptInjection('group:123456'), '');

    assert.equal(mgr.setStatus(targetId, STYLE_STATUS.APPROVED).ok, true);
    gsCfg = { ...gsCfg, enabled: false };
    assert.equal(mgr.buildPromptInjection('group:123456'), '');

    assert.equal(mgr.remove(targetId).ok, true);
    assert.equal(mgr.list({ scope: 'group:123456' }).length, 1);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('bm25-search: 短期状态识别、TTL衰减与 RRF+MMR 多样性去重', () => {
  assert.equal(isShortTermStateFact('刚吃完外卖撑死了'), true);
  assert.equal(isShortTermStateFact('好困准备睡了'), true);
  assert.equal(isShortTermStateFact('喜欢每天喝美式咖啡，工作是程序员'), false);

  const nowMs = Date.parse('2026-12-07T12:00:00Z');
  // 短期状态超过 36 小时归零淘汰
  assert.equal(computeMemoryDecayFactor(nowMs - 40 * 3600_000, nowMs, { isTransient: true, importance: 3 }), 0);
  // 短期状态 12 小时内仍保留有效系数
  assert.ok(computeMemoryDecayFactor(nowMs - 6 * 3600_000, nowMs, { isTransient: true, importance: 3 }) > 0.5);
  // 核心置顶 importance >= 5 永不衰减
  assert.equal(computeMemoryDecayFactor(nowMs - 100 * 3600_000, nowMs, { isTransient: true, importance: 5 }), 1);

  // RRF + MMR 去重验证：两句高度重复的咖啡记忆中只先取高分那条，优先保留高区分度的猫猫/程序记忆
  const a1 = { id: 1, content: '张三喜欢喝冰美式咖啡不加糖', imp: 4 };
  const a2 = { id: 2, content: '张三喜欢喝冰美式咖啡而且不加糖', imp: 4 };
  const b1 = { id: 3, content: '张三家里养了两只布偶猫叫团团', imp: 3 };
  const expired = { id: 4, content: '刚才在楼下刚吃完麻辣烫', expired: true };

  const picked = fuseRrfAndMmr(
    [
      { items: [a1, a2, b1, expired], weight: 1.5 },
      { items: [a1, b1, a2], weight: 1.0 },
    ],
    {
      limit: 2,
      mmrLambda: 0.55,
      getDecay: (it) => (it.expired ? 0 : 1),
    },
  );
  assert.equal(picked.length, 2);
  assert.equal(picked[0].id, 1);
  assert.equal(picked[1].id, 3, 'MMR 应跳过高度相似的 id=2，优先选中提供新信息的 id=3');
});

test('memory-sqlite: 短期 TTL 过期过滤、MMR 召回与 listRecentRecalls 注入透视', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-rrf-'));
  let engine = null;
  try {
    engine = createSqliteMemoryEngine({ stateDir: tmpDir });
    const oldTs = Date.now() - 48 * 3600_000;
    const fTransient = engine.addFact({
      scope: 'group:1001',
      category: '生活',
      content: '群友刚才在吃黄焖鸡米饭',
      importance: 3,
      nowMs: oldTs,
    });
    assert.equal(fTransient.ok, true);

    const fLong = engine.addFact({
      scope: 'group:1001',
      category: '喜好',
      content: '群友最爱打羽毛球和骑公路车',
      importance: 4,
      nowMs: oldTs,
    });
    assert.equal(fLong.ok, true);

    const recalled = engine.recall({ scope: 'group:1001', query: '黄焖鸡 羽毛球', limit: 4 });
    assert.equal(recalled.some((f) => f.content.includes('黄焖鸡')), false, '超过 36h 的短期状态记忆应被 TTL 淘汰');
    assert.ok(recalled.some((f) => f.content.includes('羽毛球')), '长期偏好应正常保留召回');

    const inj = engine.buildPromptInjection({
      scope: 'group:1001',
      query: '周末打羽毛球吗',
      speakerId: '88888',
      recordTrace: true,
    });
    assert.ok(inj.includes('羽毛球'));

    const recalls = engine.listRecentRecalls({ scope: 'group:1001', limit: 10 });
    assert.equal(recalls.length, 1);
    assert.equal(recalls[0].scope, 'group:1001');
    assert.equal(recalls[0].speakerId, '88888');
    assert.ok(recalls[0].preview.includes('羽毛球'));
  } finally {
    try { engine?.close?.(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});
