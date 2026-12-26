#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installSplitSourceTestShim } from './helpers/split-source-test-shim.mjs';
installSplitSourceTestShim(path.resolve(import.meta.dirname, '..'));
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('P2-1: test-second-batch 12091 行单文件已拆分为 6 个均衡并发分片并全量注册至 package.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const testScript = String(pkg.scripts?.test || '');
  const shards = [
    'scripts/test-second-batch.mjs',
    'scripts/test-second-batch-p2.mjs',
    'scripts/test-second-batch-p3.mjs',
    'scripts/test-second-batch-p4.mjs',
    'scripts/test-second-batch-p5.mjs',
    'scripts/test-second-batch-p6.mjs',
  ];

  let totalTopLevelTests = 0;
  for (const rel of shards) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `${rel} 必须存在`);
    assert.ok(testScript.includes(rel), `${rel} 必须注册在 package.json scripts.test 中`);
    const src = fs.readFileSync(abs, 'utf8');
    const lines = src.split('\n');
    assert.ok(lines.length <= 2600, `${rel} 行数必须控制在 2600 行以内（当前 ${lines.length} 行）`);
    assert.ok(
      lines.slice(0, 4).join('\n').includes('installSplitSourceTestShim'),
      `${rel} 前 4 行必须保留 installSplitSourceTestShim`
    );
    const matches = src.match(/^test\(/gm) || [];
    assert.ok(matches.length >= 15, `${rel} 至少包含 15 个顶层 test()（当前 ${matches.length}）`);
    totalTopLevelTests += matches.length;
  }
  assert.equal(totalTopLevelTests, 137, '6 个分片的顶层 test() 总数必须精确保持 137 个');
});

test('P2-2: liquid-glass / base / components 样式表收敛重复模糊变量、剥离常驻嵌套 backdrop-filter 并按需限定 will-change', () => {
  const lgCss = fs.readFileSync(path.join(ROOT, 'public/styles/liquid-glass.css'), 'utf8');
  const baseCss = fs.readFileSync(path.join(ROOT, 'public/styles/base.css'), 'utf8');
  const compCss = fs.readFileSync(path.join(ROOT, 'public/styles/components.css'), 'utf8');

  // 1) CSS 花括号平衡与行数上限
  for (const [name, src] of [['liquid-glass.css', lgCss], ['base.css', baseCss], ['components.css', compCss]]) {
    let depth = 0;
    for (const ch of src) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      assert.ok(depth >= 0, `${name} 出现多余右花括号`);
    }
    assert.equal(depth, 0, `${name} 花括号必须严格平衡`);
  }
  assert.ok(lgCss.split('\n').length < 7000, 'liquid-glass.css 行数必须低于 7000');

  // 2) :root 共享毛玻璃变量定义与引用
  assert.match(lgCss, /--lg-blur-surface:\s*blur\(22px\)\s+saturate\(185%\)\s+brightness\(1\.04\);/);
  assert.match(lgCss, /--lg-blur-popover:\s*blur\(24px\)\s+saturate\(195%\);/);
  assert.match(lgCss, /--lg-blur-control:\s*blur\(14px\)\s+saturate\(180%\);/);
  assert.ok(lgCss.includes('var(--lg-blur-surface)'), '顶层表面规则应复用 --lg-blur-surface');
  assert.ok(lgCss.includes('var(--lg-blur-popover)'), '浮层/抽屉/提示框应复用 --lg-blur-popover');
  assert.ok(lgCss.includes('var(--lg-blur-control)'), '独立控件应复用 --lg-blur-control');

  // 3) .apple-help-tip::after 仅在 hover / focus-visible 挂载 backdrop-filter，静默隐藏态零模糊层
  const baseTipMatch = lgCss.match(/\.apple-help-tip::after\s*\{([^}]*)\}/);
  assert.ok(baseTipMatch, '必须存在 .apple-help-tip::after 基础规则');
  assert.doesNotMatch(baseTipMatch[1], /backdrop-filter/, '隐藏态 .apple-help-tip::after 不得常驻 backdrop-filter');
  assert.match(
    lgCss,
    /\.apple-help-tip:hover::after,\s*\.apple-help-tip:focus-visible::after\s*\{[^}]*backdrop-filter:\s*var\(--lg-blur-popover\)/,
    'hover/focus-visible 态 .apple-help-tip::after 必须按需挂载 backdrop-filter'
  );

  // 4) 剥离非合成属性 will-change: transform, left 以及隐藏覆盖层常驻 will-change
  assert.doesNotMatch(lgCss, /will-change:\s*transform,\s*left/, '严禁声明非合成属性 left 的 will-change');
  const veilBase = baseCss.match(/\.theme-fade-veil\s*\{([^}]*)\}/);
  assert.ok(veilBase && !/will-change/.test(veilBase[1]), '隐藏态 .theme-fade-veil 不得常驻 will-change');
  assert.match(baseCss, /\.theme-fade-veil\.is-active\s*\{[^}]*will-change:\s*opacity/, '激活态 .theme-fade-veil.is-active 按需启用 will-change');

  const toggleBase = lgCss.match(/\.lg-toggle-lens\s*\{([^}]*)\}/);
  assert.ok(toggleBase && !/will-change/.test(toggleBase[1]), '静默态 .lg-toggle-lens 不得常驻 will-change');
  assert.match(lgCss, /\.v2-switch\.lg-toggle-live\s*>\s*\.lg-toggle-lens\s*\{[^}]*will-change:\s*transform,\s*opacity/);

  // 5) 卡片内常驻嵌套容器不再声明冗余基础 backdrop-filter
  const roleEditorBase = compCss.match(/\.role-editor-wrap\s*\{([^}]*)\}/);
  assert.ok(roleEditorBase && !/backdrop-filter/.test(roleEditorBase[1]), '.role-editor-wrap 不得常驻嵌套 backdrop-filter');
});

test('P2-3: 退役 1467 行 feedback-qr-light.js Base64 脚本并延后 bilibili.js 解析期首屏并发请求风暴', () => {
  const retiredPath = path.join(ROOT, 'public/views/feedback-qr-light.js');
  assert.equal(fs.existsSync(retiredPath), false, 'public/views/feedback-qr-light.js 必须已彻底移除');

  const studioSrc = fs.readFileSync(path.join(ROOT, 'public/views/studio-and-shared-ops.js'), 'utf8');
  assert.equal(studioSrc.includes('feedback-qr-light.js'), false, 'studio-and-shared-ops.js 不得再动态注入 feedback-qr-light.js');
  assert.ok(studioSrc.includes("img.src = '/feedback-qq-qr.jpg'"), '浅色二维码加载异常时应零脚本回退至同源 /feedback-qq-qr.jpg');

  const biliSrc = fs.readFileSync(path.join(ROOT, 'public/views/bilibili.js'), 'utf8');
  assert.ok(biliSrc.includes('window.__allViewsBootstrapped = true;'), '必须同步标记 __allViewsBootstrapped = true');
  assert.ok(biliSrc.includes('function scheduleInitialConsoleBoot()'), '首屏初始化拉取必须封装在幂等 scheduleInitialConsoleBoot 中');
  assert.ok(
    biliSrc.includes("document.readyState === 'loading'") && biliSrc.includes('queueMicrotask(runInitialConsoleBoot)'),
    '解析期应通过 DOMContentLoaded / queueMicrotask 延后首屏请求风暴'
  );
});

test('P2-4: SQLite memory_embeddings 支持 Float32Array vector_blob 双写双读、外部 JSON 更新触发失效、旧行回退与 Worker 历史二进制扫描', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p24-blob-'));
  const mem = createSqliteMemoryEngine({ stateDir });
  const rawDb = new DatabaseSync(mem.dbPath);
  try {
    const cols = rawDb.prepare("PRAGMA table_info('memory_embeddings')").all().map((c) => c.name);
    assert.ok(cols.includes('vector_blob'), 'memory_embeddings 必须包含 vector_blob BLOB 列');

    const scope = 'group:92400';
    const dim = 8;
    const makeVec = (hotIdx) => Array.from({ length: dim }, (_, i) => (i === hotIdx ? 1 : 0.02));

    // 1) 双写校验：upsertFactEmbedding 同时写入 vector_json 与 dim * 4 字节 Float32 vector_blob
    const f1 = mem.addFact({ scope, content: '银河铁道之夜的车票夹在第三页', importance: 4 });
    assert.ok(mem.upsertFactEmbedding({ factId: f1.id, model: 'test-emb', vector: makeVec(0) }));
    const row1 = rawDb.prepare('SELECT dim, length(vector_blob) AS blob_bytes, typeof(vector_blob) AS blob_type FROM memory_embeddings WHERE fact_id = ?').get(f1.id);
    assert.equal(row1.dim, dim);
    assert.equal(row1.blob_type, 'blob');
    assert.equal(row1.blob_bytes, dim * 4);

    // 2) 旧数据兼容：vector_blob = NULL 的历史行无缝回退解析 vector_json
    const fLegacy = mem.addFact({ scope, content: '深海潜艇在马里亚纳海沟采集发光水母', importance: 4 });
    assert.ok(mem.upsertFactEmbedding({ factId: fLegacy.id, model: 'test-emb', vector: makeVec(1) }));
    rawDb.prepare('UPDATE memory_embeddings SET vector_blob = NULL WHERE fact_id = ?').run(fLegacy.id);

    const hitsLegacy = await mem.recallAsync({
      scope,
      query: '潜艇去哪里找海洋生物',
      embedFn: async () => makeVec(1),
      vectorWeight: 0.9,
    });
    assert.ok(hitsLegacy.some((r) => r.id === fLegacy.id), 'vector_blob 为 NULL 的旧记录必须正常通过 vector_json 召回');

    // 3) 触发器一致性：外部连接仅修改 vector_json 时，trg_mem_emb_json_sync 自动将陈旧 vector_blob 置 NULL
    rawDb.prepare('UPDATE memory_embeddings SET vector_json = ? WHERE fact_id = ?').run(JSON.stringify(makeVec(2)), f1.id);
    const afterExternal = rawDb.prepare('SELECT typeof(vector_blob) AS blob_type FROM memory_embeddings WHERE fact_id = ?').get(f1.id);
    assert.equal(afterExternal.blob_type, 'null', '外部单改 vector_json 后触发器必须自动清空失步的 vector_blob');

    const hitsUpdated = await mem.recallAsync({
      scope,
      query: '哪本书里夹着纪念品',
      embedFn: async () => makeVec(2),
      vectorWeight: 0.9,
    });
    assert.equal(hitsUpdated[0]?.id, f1.id, '清空陈旧 blob 后应立即按最新 vector_json 命中第一名');

    // 4) Worker 历史扫描 (> vectorLimit) 二进制 vector_blob 快路径验证
    const now = Date.now();
    const oldTarget = mem.addFact({ scope, content: '北极星观测站地下二层存放着古董天文钟', importance: 3 });
    assert.ok(mem.upsertFactEmbedding({ factId: oldTarget.id, model: 'test-emb', vector: makeVec(5), nowMs: now - 500_000 }));
    for (let i = 0; i < 40; i++) {
      const filler = mem.addFact({ scope, content: `日常闲聊记录编号_${i}_今天天气晴朗微风`, importance: 2 });
      assert.ok(mem.upsertFactEmbedding({ factId: filler.id, model: 'test-emb', vector: makeVec(7), nowMs: now - i * 100 }));
    }

    const timing = {};
    const workerHits = await mem.recallAsync({
      scope,
      query: '地下室藏着什么精密仪器',
      embedFn: async () => makeVec(5),
      vectorLimit: 10,
      historyBudgetMs: 1500,
      vectorWeight: 0.9,
      timing,
    });
    assert.ok(workerHits.some((r) => r.id === oldTarget.id), 'memory-history-worker 必须能从 vector_blob 二进制列跨历史窗口精确召回旧记忆');

    // 5) 2048 容量紧凑 Float32Array 缓存契约检查
    const { createVectorRecall } = await import('../src/memory/vector-recall.js');
    let version = 1;
    const cache = createVectorRecall({
      prepareCached: () => ({
        get: () => ({ data_version: version }),
        all: ids => JSON.parse(ids).map(fact_id => ({ fact_id, vector_json: '[3,4]' })),
      }),
    }, () => false);
    const cacheStats = {};
    cache.loadFactVectors(Array.from({length: 2048}, (_, id) => ({ id })), cacheStats);
    cache.loadFactVectors([{id: 0}], cacheStats);
    assert.equal(cacheStats.vectorHits, 1);
    cache.loadFactVectors([{id: 2048}], cacheStats);
    cache.loadFactVectors([{id: 0}, {id: 1}], cacheStats);
    assert.equal(cacheStats.vectorHits, 1, 'LRU should evict id 1 after touching id 0');
    cache.invalidate(0);
    cache.loadFactVectors([{id: 0}], cacheStats);
    assert.equal(cacheStats.vectorReads, 1);
    version++;
    cache.loadFactVectors([{id: 0}], cacheStats);
    assert.equal(cacheStats.vectorHits, 0, 'external commit invalidates cached vectors');
  } finally {
    rawDb.close();
    mem.close();
    fs.rmSync(stateDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
