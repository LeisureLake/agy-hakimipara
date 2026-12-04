/**
 * 专项单元测试：
 * 1. BM25 中英文二元分词与跨端共享记忆混合三路精准召回 (src/bm25-search.js + src/shared-memory.js)
 * 2. QQ JSON (Ark 小程序/链接/合并转发) 与 XML 分享卡片安全解析及 XXE/伪造头防御 (src/qq-card-parser.js + src/forward.js)
 * 3. 纯 Node.js 原生 PAX UTF-8 中文/Emoji `.tar.gz` 解包器 (src/self-updater.js extractTarGzBufferSync，彻底修复中文 Windows tar.exe GBK 报错)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { rankByBm25, selectHybridMemories, tokenizeMultilingual } from '../src/bm25-search.js';
import { parseQqJsonCard, parseQqXmlCard } from '../src/qq-card-parser.js';
import { extractForwardIds } from '../src/forward.js';
import { createSharedMemoryStore, normalizeSharedMemoryConfig } from '../src/shared-memory.js';
import { extractTarGzBufferSync } from '../src/self-updater.js';

// ── 1. BM25 分词与混合记忆精准召回测试 ────────────────────────────────────────
const toks = tokenizeMultilingual('主人最喜欢吃潮汕牛肉火锅，也爱玩 Genshin Impact!');
assert.ok(toks.includes('潮汕'));
assert.ok(toks.includes('牛肉'));
assert.ok(toks.includes('火锅'));
assert.ok(toks.includes('genshin'));
assert.ok(toks.includes('impact'));

const docs = [
  { id: 1, content: '去年冬天主人在哈尔滨看冰雕冻感冒了', updatedAt: 100 },
  { id: 2, content: '主人养了一只叫汤圆的布偶猫，特别喜欢吃冻干', updatedAt: 200 },
  { id: 3, content: '群友推荐的潮汕牛肉火锅蘸沙茶酱一绝', updatedAt: 300 },
];
const ranked = rankByBm25(docs, '你们家的布偶猫平时吃什么冻干呀', { getText: (d) => d.content });
assert.equal(ranked[0]?.item.id, 2, 'BM25 should rank ragdoll cat memory #1');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bm25-cards-'));
try {
  // 测试共享记忆账本攒满 30 条时，凭当前话题精准捞回第 1 条老记忆（不被后面 25 条新日常淹没！）
  const smFile = path.join(tmpDir, 'sm.json');
  const smStore = createSharedMemoryStore({
    filePath: smFile,
    getConfig: () => normalizeSharedMemoryConfig({ enabled: true, maxEntries: 100, promptInjectMax: 6 }),
  });
  smStore.upsert({
    content: '主人对芒果严重过敏，千万不能提醒他点杨枝甘露',
    visibility: 'owner',
    category: 'preference',
    canWriteOwner: true,
  });
  for (let i = 1; i <= 20; i += 1) {
    smStore.upsert({
      content: `普通无关日常流水账记录第 ${i} 条：今天天气晴朗去散步`,
      visibility: 'owner',
      category: 'note',
      canWriteOwner: true,
    });
  }
  const injected = smStore.buildPromptInjection({
    isOwnerSession: true,
    isGroupSession: false,
    contextQuery: '夏天好热啊我想点一杯杨枝甘露或者芒果冰沙喝',
  });
  assert.ok(
    injected.includes('芒果严重过敏'),
    'BM25 hybrid recall must surface old relevant memory even when buried under 20 newer unrelated notes',
  );

  const selected = selectHybridMemories(
    [
      { id: 'pin', content: '置顶约定', pinned: true, updatedAt: 1 },
      ...Array.from({ length: 15 }, (_, idx) => ({ id: `n${idx}`, content: `普通记录 ${idx}`, pinned: false, updatedAt: idx + 10 })),
      { id: 'hit', content: '专门讨论赛博朋克边缘行者露西月球之旅', pinned: false, updatedAt: 2 },
    ],
    { queryText: '刚刚又重温了一遍边缘行者露西', limit: 5 },
  );
  assert.ok(selected.some((x) => x.id === 'pin'), 'Pinned item must be included');
  assert.ok(selected.some((x) => x.id === 'hit'), 'Topic-matched old item must be recalled by BM25');

  // ── 2. QQ Ark JSON / XML 分享卡片与合并转发解析测试 ──────────────────────────
  const biliMiniAppCard = JSON.stringify({
    app: 'com.tencent.miniapp_01',
    prompt: '[QQ小程序]哔哩哔哩',
    meta: {
      detail_1: {
        title: '哔哩哔哩',
        desc: '【哈基米】南北绿豆交响曲百万调音！',
        qqdocurl: 'https://www.bilibili.com/video/BV1xx411c7mD',
      },
    },
  });
  const parsedBili = parseQqJsonCard({ data: biliMiniAppCard });
  assert.equal(parsedBili.isMultiMsg, false);
  assert.ok(parsedBili.text.includes('来源: 哔哩哔哩'));
  assert.ok(parsedBili.text.includes('南北绿豆交响曲'));
  assert.ok(parsedBili.text.includes('https://www.bilibili.com/video/BV1xx411c7mD'));
  // 确保伪造系统括号被安全圆括号化
  assert.equal(parsedBili.text.includes('【哈基米】'), false);

  const multiMsgJsonCard = JSON.stringify({
    app: 'com.tencent.multimsg',
    prompt: '[聊天记录]',
    meta: {
      detail: {
        resid: 'Forward_Res_Id_Abc123',
        source: '群聊的聊天记录',
        summary: '查看3条转发消息',
        news: [{ text: '小明: 卧槽这也太顶了' }, { text: '小红: 哈哈哈哈笑死' }],
      },
    },
  });
  const parsedMultiJson = parseQqJsonCard({ data: multiMsgJsonCard });
  assert.equal(parsedMultiJson.isMultiMsg, true);
  assert.equal(parsedMultiJson.forwardId, 'Forward_Res_Id_Abc123');
  assert.ok(parsedMultiJson.text.includes('小明: 卧槽这也太顶了'));

  const multiMsgXmlCard = `<?xml version='1.0' encoding='UTF-8'?><msg serviceID="35" action="viewMultiMsg" m_resid="Xml_Res_9988"><item><title>群聊的聊天记录</title><title>路人甲: 今晚开黑吗</title><summary>查看转发消息</summary></item></msg>`;
  const parsedMultiXml = parseQqXmlCard({ data: multiMsgXmlCard });
  assert.equal(parsedMultiXml.isMultiMsg, true);
  assert.equal(parsedMultiXml.forwardId, 'Xml_Res_9988');
  assert.ok(parsedMultiXml.text.includes('路人甲: 今晚开黑吗'));

  // extractForwardIds 同步识别 forward / json multimsg / xml viewMultiMsg
  const fids = extractForwardIds([
    { type: 'json', data: { data: multiMsgJsonCard } },
    { type: 'xml', data: { data: multiMsgXmlCard } },
  ]);
  assert.deepEqual(fids, ['Forward_Res_Id_Abc123', 'Xml_Res_9988']);

  // XXE 安全拒绝断言
  const xxePayload = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><msg><title>&xxe;</title></msg>`;
  assert.equal(parseQqXmlCard({ data: xxePayload }).text, '[卡片消息]');

  // ── 3. 纯 Node.js PAX UTF-8 中文/Emoji/特殊符号 `.tar.gz` 解包器测试 ─────────
  function makeTarBlock(headerFields, bodyBuf = Buffer.alloc(0)) {
    const header = Buffer.alloc(512, 0);
    header.write(headerFields.name || 'pax_entry', 0, 100, 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(bodyBuf.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156); // checksum spaces
    header[156] = (headerFields.typeFlag || '0').charCodeAt(0);
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');

    const padLen = (512 - (bodyBuf.length % 512)) % 512;
    return Buffer.concat([header, bodyBuf, Buffer.alloc(padLen, 0)]);
  }

  function makePaxRecord(key, value) {
    const kv = `${key}=${value}\n`;
    // 计算包含十进制字节长度前缀本身的总字节数
    let digits = 2;
    while (true) {
      const candidate = `${digits} ${kv}`;
      const byteLen = Buffer.byteLength(candidate, 'utf8');
      if (String(byteLen).length === digits) {
        return Buffer.from(`${byteLen} ${kv}`, 'utf8');
      }
      digits = String(byteLen).length;
    }
  }

  // 复现用户截图中令 Windows bsdtar 崩溃的真实文件名（含 `…`、`·`、全角感叹号与 4 字节 Emoji `🥳`）
  const trickyFiles = [
    ['repo-root/package.json', '{"name":"agy-hakimipara","version":"1.0.0"}'],
    ['repo-root/assets/stickers/gemini-flash/002-极其极其极其….png', 'PNG_DATA_1'],
    ['repo-root/assets/stickers/gemini-flash/003-你说得太对了！.png', 'PNG_DATA_2'],
    ['repo-root/assets/stickers/gemini-flash/007-北美大豆包 · 哈基米表情版.png', 'PNG_DATA_3'],
    ['repo-root/assets/stickers/hakimi/48_欢庆派对_🥳.png', 'PNG_DATA_EMOJI'],
  ];

  const tarChunks = [];
  for (const [fullEntryPath, contentStr] of trickyFiles) {
    const paxBody = makePaxRecord('path', fullEntryPath);
    tarChunks.push(makeTarBlock({ name: 'PaxHeader/entry', typeFlag: 'x' }, paxBody));
    tarChunks.push(makeTarBlock({ name: 'fallback.bin', typeFlag: '0' }, Buffer.from(contentStr, 'utf8')));
  }
  tarChunks.push(Buffer.alloc(1024, 0)); // EOF blocks
  const gzArchive = zlib.gzipSync(Buffer.concat(tarChunks));

  const unpackDir = path.join(tmpDir, 'unpacked');
  const unpackRes = extractTarGzBufferSync(gzArchive, unpackDir, { stripComponents: 1 });
  assert.equal(unpackRes.extractedFiles, 5);
  assert.equal(
    fs.readFileSync(path.join(unpackDir, 'assets/stickers/gemini-flash/002-极其极其极其….png'), 'utf8'),
    'PNG_DATA_1',
  );
  assert.equal(
    fs.readFileSync(path.join(unpackDir, 'assets/stickers/gemini-flash/007-北美大豆包 · 哈基米表情版.png'), 'utf8'),
    'PNG_DATA_3',
  );
  assert.equal(
    fs.readFileSync(path.join(unpackDir, 'assets/stickers/hakimi/48_欢庆派对_🥳.png'), 'utf8'),
    'PNG_DATA_EMOJI',
  );

  // Zip-Slip 越界路径防御断言
  const evilPax = makePaxRecord('path', 'repo-root/../../evil.txt');
  const evilGz = zlib.gzipSync(
    Buffer.concat([
      makeTarBlock({ name: 'PaxHeader/evil', typeFlag: 'x' }, evilPax),
      makeTarBlock({ name: 'evil.txt', typeFlag: '0' }, Buffer.from('pwn', 'utf8')),
      Buffer.alloc(1024, 0),
    ]),
  );
  assert.throws(
    () => extractTarGzBufferSync(evilGz, path.join(tmpDir, 'evil-out'), { stripComponents: 1 }),
    /不安全路径段|越界/,
  );
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('✅ test-bm25-and-cards: BM25 混合召回、QQ JSON/XML 卡片解析与纯 Node UTF-8 TarGz 解包测试全部通过');
