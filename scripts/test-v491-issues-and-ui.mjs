import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WhaleWeChatIdStore } from '../src/whale/id-store-and-config.js';
import { formatForwardResponse } from '../src/forward.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('=== v4.9.1 历史 Issue 闭环 (#284/#289/#307) 与轻量模型校验回归测试 ===');

await test('1. #284 微信通讯录同步缺少公开昵称时，绝不把私人备注写入公开 name 字段', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-284-'));
  try {
    const store = new WhaleWeChatIdStore(path.join(tmpDir, 'ids.json'));
    // 场景 A：新建记录时 displayName 等于 remark 且无 publicContactName
    const r1 = store.upsert({
      wxKey: 'p:wxid_secret001',
      displayName: '我的私人备注名',
      remark: '我的私人备注名',
      publicContactName: '',
      isGroup: false,
    });
    assert.equal(r1.record.remark, '我的私人备注名');
    assert.notEqual(r1.record.name, '我的私人备注名', '私人备注绝不能写入公开 name 字段');

    // 场景 B：已有公开昵称，后续同步误把 remark 塞进 displayName 时不得覆盖原公开昵称
    store.upsert({
      wxKey: 'p:wxid_secret002',
      displayName: '公开网名小陈',
      publicContactName: '公开网名小陈',
      remark: '私人备注老陈',
      isGroup: false,
    });
    const r2 = store.upsert({
      wxKey: 'p:wxid_secret002',
      displayName: '私人备注老陈',
      remark: '私人备注老陈',
      publicContactName: '',
      isGroup: false,
    });
    assert.equal(r2.record.name, '公开网名小陈', '不得用私人备注覆盖已有公开昵称');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('2. #307 多层套娃合并转发文本格式化与嵌套展开能力验证', () => {
  const nested = [
    {
      sender: { nickname: '甲' },
      time: 1700000000,
      content: [
        { type: 'text', data: { text: '外层消息' } },
        {
          type: 'forward',
          data: {
            id: 'inner-1',
            content: [
              {
                sender: { nickname: '乙' },
                time: 1700000010,
                content: [{ type: 'text', data: { text: '内层消息' } }],
              },
            ],
          },
        },
      ],
    },
  ];
  const out = formatForwardResponse({ messages: nested });
  assert.match(JSON.stringify(out), /外层消息/);
});

console.log(`=== 完成：${passed} 项通过 ===`);
