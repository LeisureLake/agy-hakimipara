import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';

function withTempMemory(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mention-recall-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
  try {
    fn(mem);
  } finally {
    try { mem.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); } catch {}
  }
}

withTempMemory((mem) => {
  const gid = '10086';
  const scope = `qq:group:${gid}`;
  mem.upsertProfile({
    groupId: gid,
    userId: '100001',
    nickname: '张三',
    aliases: ['Shabby_fish', '沙冰鱼', 'sby', '甲'],
    summary: '主队：@Shabby_fish',
  });
  mem.upsertProfile({
    groupId: gid,
    userId: '100002',
    nickname: '李四',
    aliases: ['TigerStar', '虎星'],
    summary: '主队：@TigerStar',
  });
  mem.upsertProfile({
    groupId: gid,
    userId: '100003',
    nickname: '王五',
    aliases: ['KODU'],
    summary: '主队：@fAIgFUL',
  });
  mem.upsertProfile({
    groupId: gid,
    userId: '100004',
    nickname: '发言人甲',
    aliases: ['发言人甲别名'],
    summary: '正在说话的人',
  });
  mem.upsertProfile({
    groupId: gid,
    userId: '100005',
    nickname: '点号测试',
    aliases: ['a.b'],
    summary: '带标点的纯 ASCII 别名',
  });

  // 1. 英文简称精确词边界命中，且绝不包含对方 user_id
  const engHit = mem.buildPromptInjection({
    scope,
    speakerId: '100004',
    query: '怎么还说 sby 坏话',
  });
  assert.ok(engHit.includes('- [提及群友] 张三'), `expected 张三 in: ${engHit}`);
  assert.ok(engHit.includes('Shabby_fish/沙冰鱼/sby'), `expected aliases in: ${engHit}`);
  assert.ok(engHit.includes('主队：@Shabby_fish'), `expected summary in: ${engHit}`);
  assert.ok(!engHit.includes('100001'), `must not leak user_id in: ${engHit}`);

  // 2. 中文外号子串命中
  const zhHit = mem.buildPromptInjection({
    scope,
    speakerId: '100004',
    query: '刚才沙冰鱼发了个新号',
  });
  assert.ok(zhHit.includes('- [提及群友] 张三'), `expected zh hit in: ${zhHit}`);
  assert.ok(!zhHit.includes('100001'), `must not leak user_id in: ${zhHit}`);

  // 3. 英文词边界防误触 & 单字别名不触发
  const noFalseHit = mem.buildPromptInjection({
    scope,
    speakerId: '100004',
    query: 'presbyopia 这个英文词和甲骨文',
  });
  assert.ok(!noFalseHit.includes('[提及群友] 张三'), `must not false match in: ${noFalseHit}`);

  // 4. 不重复把发言人自己放进 [提及群友]
  const selfMention = mem.buildPromptInjection({
    scope,
    speakerId: '100004',
    query: '说说发言人甲别名怎么样',
  });
  assert.ok(!selfMention.includes('[提及群友] 发言人甲'), `must skip speaker self in: ${selfMention}`);

  // 5. 同时提及超过 2 人时最多召回 2 条
  const capped = mem.buildPromptInjection({
    scope,
    speakerId: '100004',
    query: 'sby 和 虎星 还有 KODU 今天都上线了',
  });
  const count = (capped.match(/- \[提及群友\]/g) || []).length;
  assert.equal(count, 2, `expected max 2 mentions, got ${count}: ${capped}`);

  // 6. 私聊场景不触发群聊 [提及群友] 召回
  const dmRes = mem.buildPromptInjection({
    scope: 'qq:private:100004',
    speakerId: '100004',
    query: '怎么还说 sby 坏话',
  });
  assert.ok(!dmRes.includes('[提及群友]'), `private chat must not inject group mentions: ${dmRes}`);

  // 7. 带标点的纯 ASCII 别名同样走词边界匹配（a.b 命中独立词，不误命中 xa.by）
  const dottedHit = mem.buildPromptInjection({
    scope,
    speakerId: '100004',
    query: '聊聊 a.b 最近怎么样',
  });
  assert.ok(dottedHit.includes('- [提及群友] 点号测试'), `expected dotted ASCII hit in: ${dottedHit}`);
  assert.ok(!dottedHit.includes('100005'), `must not leak user_id in: ${dottedHit}`);

  const dottedNoFalseHit = mem.buildPromptInjection({
    scope,
    speakerId: '100004',
    query: '聊聊 xa.by 最近怎么样',
  });
  assert.ok(!dottedNoFalseHit.includes('[提及群友] 点号测试'), `must not false match xa.by in: ${dottedNoFalseHit}`);
});

console.log('test-mentioned-member-recall.mjs: all assertions passed');
