/**
 * v4.6.2 全链路 Bug 清零、去屎山重构与响应提速综合回归测试
 * (scripts/test-v462-audit-bugfixes-and-speedup.mjs)
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';

import { ITEMS_TO_SYNC as UPDATER_ITEMS_TO_SYNC } from '../src/self-updater.js';
import {
  ITEMS_TO_SYNC as MANIFEST_ITEMS_TO_SYNC,
  REQUIRED_RUNTIME_FILES,
  verifyPluginRuntimeFiles,
} from '../src/install-manifest.js';
import {
  acquireSelfUpdateLock,
  extractTarGzBufferSync,
  normalizeUpdaterConfig,
  releaseSelfUpdateLock,
  sameDependencies,
} from '../src/self-updater.js';
import {
  attachRequestDisconnectGuard,
  logNonFatalError,
  notifySessionUnreadAdvancement,
  waitForSessionActivityOrBudget,
} from '../src/routes/http-abort-and-error-helpers.js';
import { createSocialV2WakeAndWaitRoutes } from '../src/routes/social-v2-wake-and-wait.js';
import { createRemoteTaskRunner } from '../src/remote-task-runner.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createRuntimeDb } from '../src/runtime-db.js';
import { buildMcpConsoleHtml, getConsoleUiHash } from '../src/mcp-console-app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('1. install-manifest 全量覆盖校验：包含 friend-proactive 与全部新拆解子模块，且 self-updater ITEMS_TO_SYNC 零漂移', () => {
  assert.doesNotThrow(() => verifyPluginRuntimeFiles(ROOT));

  const requiredSet = new Set(REQUIRED_RUNTIME_FILES.map((parts) => parts.join('/')));
  for (const mustHave of [
    'src/friend-proactive.js',
    'src/extension-zip.js',
    'src/whale/send-permission-and-status.js',
    'src/routes/http-abort-and-error-helpers.js',
    'public/views/console-search.js',
  ]) {
    assert.equal(requiredSet.has(mustHave), true, `REQUIRED_RUNTIME_FILES 必须包含 ${mustHave}`);
  }

  // 扫描全部 src/**/*.js（排除 *.test.*），确保没有任何运行期模块被遗漏在 REQUIRED_RUNTIME_FILES 之外
  const walkSrc = (dir, prefix = 'src') => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = `${prefix}/${ent.name}`;
      if (ent.isDirectory()) out.push(...walkSrc(full, rel));
      else if (ent.isFile() && /\.(?:js|mjs)$/.test(ent.name) && !/\.test\.(?:js|mjs)$/.test(ent.name)) out.push(rel);
    }
    return out;
  };
  for (const srcRel of walkSrc(path.join(ROOT, 'src'))) {
    assert.equal(requiredSet.has(srcRel), true, `发现未注册进 REQUIRED_RUNTIME_FILES 的运行期模块: ${srcRel}`);
  }

  assert.deepEqual([...UPDATER_ITEMS_TO_SYNC], [...MANIFEST_ITEMS_TO_SYNC]);
});

test('2. 扩展市场三模块去环验证：extension-market / extension-publisher / market-remote-import / extension-zip 构成严格 DAG 无环图', () => {
  const targetFiles = [
    'src/extension-zip.js',
    'src/extension-market.js',
    'src/extension-publisher.js',
    'src/market-remote-import.js',
  ];
  const adj = new Map();
  for (const rel of targetFiles) {
    const abs = path.join(ROOT, rel);
    const code = fs.readFileSync(abs, 'utf8');
    const deps = [];
    for (const im of code.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const resolved = path.relative(ROOT, path.resolve(path.dirname(abs), im[1])).replace(/\\/g, '/');
      if (targetFiles.includes(resolved)) deps.push(resolved);
    }
    adj.set(rel, deps);
  }
  assert.deepEqual(adj.get('src/extension-zip.js'), [], 'extension-zip.js 必须是零业务依赖的纯叶子模块');

  const state = new Map();
  const dfs = (node, stack = []) => {
    state.set(node, 1);
    for (const nxt of adj.get(node) || []) {
      if (state.get(nxt) === 1) {
        assert.fail(`检测到循环 import: ${[...stack, node, nxt].join(' -> ')}`);
      }
      if (!state.get(nxt)) dfs(nxt, [...stack, node]);
    }
    state.set(node, 2);
  };
  for (const f of targetFiles) {
    if (!state.get(f)) dfs(f);
  }
});

test('3. HTTP 真实断连守卫与 0ms 事件唤醒：POST body 读完触发 req.close 绝不误杀请求，真实断连与新消息推进即时响应', async () => {
  const reqNormal = Object.assign(new EventEmitter(), {
    complete: true,
    aborted: false,
    socket: { destroyed: false },
  });
  const resNormal = Object.assign(new EventEmitter(), { writableEnded: false });
  let disconnectCount = 0;
  const unbind1 = attachRequestDisconnectGuard(reqNormal, resNormal, () => {
    disconnectCount += 1;
  });
  reqNormal.emit('close');
  assert.equal(disconnectCount, 0, 'POST body 读完后的正常 req.close 绝不能误判为客户端断连');

  resNormal.emit('close');
  resNormal.emit('close');
  assert.equal(disconnectCount, 1);
  unbind1();

  const st = { lastUnreadSeq: 10 };
  const t0 = performance.now();
  setTimeout(() => {
    st.lastUnreadSeq = 11;
    notifySessionUnreadAdvancement(st);
  }, 8);
  await waitForSessionActivityOrBudget(st, 5000);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 150, `0ms 事件唤醒耗时应显著短于 5000ms 预算（实际 ${elapsed.toFixed(1)}ms）`);

  const logs = [];
  logNonFatalError((m) => logs.push(m), 'test-io', Object.assign(new Error('no file'), { code: 'ENOENT' }));
  assert.equal(logs.length, 0);
  logNonFatalError((m) => logs.push(m), 'test-io', Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
  assert.equal(logs.length, 1);
  assert.match(logs[0], /\[warn:test-io\] disk full/);
});

test('4. POST /api/socialV2/wake 首轮唤醒异步异常回滚：firstWake 抛错时自动回滚 st.bootstrapSent=false，确保重试不丢引导卡', async () => {
  const st = {
    bootstrapSent: false,
    unread: [{ seq: 1, userId: '20002', nickname: '测试群友', content: '你好呀' }],
    lastUnreadSeq: 1,
    lastDeliveredSeq: 0,
    wakeConfig: { lastWakeAt: 0 },
  };
  let savedCount = 0;
  let wakeAttempt = 0;
  const seenReasons = [];
  const handler = createSocialV2WakeAndWaitRoutes({
    cfg: { socialV2: {} },
    currentMode: 'reserved2',
    resolveSessionPlatform: (k) => ({ ok: true, platform: 'qq', kind: 'group', id: '88801', key: k.startsWith('qq:') ? k : `qq:${k}` }),
    modeAllowed: () => true,
    getSocialV2State: () => st,
    saveSocialV2State: () => { savedCount += 1; },
    log: () => {},
    sendWakePromptV2: async (_key, effectiveReason) => {
      wakeAttempt += 1;
      seenReasons.push(effectiveReason);
      if (wakeAttempt === 1) {
        throw new Error('LS 瞬时握手超时');
      }
      st.wakeConfig.lastWakeAt = Date.now();
      return { ok: true };
    },
  });

  const callWake = async () => {
    let out = null;
    await handler(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1/api/socialV2/wake'),
      {
        readBody: async () => ({ key: 'qq:group:88801', reason: 'manual_test' }),
        sendJson: (body, status = 200) => { out = { body, status }; },
      },
    );
    // 等待后台 void Promise.resolve().then(...) 微任务链结算
    await new Promise((r) => setTimeout(r, 15));
    return out;
  };

  const firstRes = await callWake();
  assert.equal(firstRes.status, 200);
  assert.equal(firstRes.body.firstWake, true);
  assert.equal(st.bootstrapSent, false, '首轮异步 sendWakePromptV2 失败后必须回滚 bootstrapSent=false');
  assert.ok(savedCount >= 2, '回滚后必须再次持久化保存状态');

  const secondRes = await callWake();
  assert.equal(secondRes.status, 200);
  assert.equal(secondRes.body.firstWake, true, '第二次重试仍应识别为 firstWake=true');
  assert.equal(st.bootstrapSent, true);
  assert.deepEqual(seenReasons, ['bootstrap', 'bootstrap']);
});

test('5. remote-task-runner 多轮 /mt 稳定性：跨重启持久化恢复、/mt-continue --flash 模型覆盖与 /mt-new 终止在途旧轮次', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mt-v462-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  let abortedTurn1 = false;
  let releaseTurn1 = null;
  const turnCalls = [];

  const makeRunner = () => createRemoteTaskRunner({
    ROOT: tmpDir,
    stateDir: tmpDir,
    workspaceDir: tmpDir,
    getCfg: () => ({ ownerQQ: '10001', remoteTask: { enabled: true, model: 'pro' } }),
    sendToQQ: async () => true,
    createStandbyCascadeFn: async () => null,
    executeClientLsTurnFn: async (opts) => {
      turnCalls.push({
        model: opts.modelOverride || opts.modelId || opts.model || '',
        promptText: opts.promptText,
        conversationId: opts.conversationId || '',
      });
      if (turnCalls.length === 1) {
        opts.onConversationId?.('conv-mt-persist-01');
        if (opts.turnState) {
          opts.turnState.cancelClientLs = async () => {
            abortedTurn1 = true;
            releaseTurn1?.();
          };
        }
        await new Promise((r) => { releaseTurn1 = r; });
        if (opts.turnState?.aborted || abortedTurn1) return { response: '', conversationId: 'conv-mt-persist-01', aborted: true };
      }
      return {
        response: '处理完毕',
        conversationId: opts.conversationId || `conv-mt-${turnCalls.length}`,
        aborted: false,
      };
    },
  });

  const runner1 = makeRunner();
  await runner1.tryHandleIncomingMessage({
    key: 'qq:private:10001',
    kind: 'private',
    incomingChannel: 'qq',
    userId: '10001',
    plainContent: '/mt 第一轮慢任务',
    isOwner: true,
  });
  for (let i = 0; i < 30 && turnCalls.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(turnCalls.length, 1);

  // 在第一轮仍在运行时直接执行 /mt-new 新话题，必须立即 abort 第一轮任务而不产生并发双跑污染
  await runner1.tryHandleIncomingMessage({
    key: 'qq:private:10001',
    kind: 'private',
    incomingChannel: 'qq',
    userId: '10001',
    plainContent: '/mt-new 切换到全新议题',
    isOwner: true,
  });
  assert.equal(abortedTurn1, true, '/mt-new 必须主动取消旧会话在途运行任务');
  for (let i = 0; i < 40 && turnCalls.length < 2; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(turnCalls.length, 2);

  // 等待第二轮落稳后暂停会话，模拟桥接器进程重启（新建 runner2 读取同一 stateDir）
  await new Promise((r) => setTimeout(r, 25));
  await runner1.tryHandleIncomingMessage({
    key: 'qq:private:10001',
    kind: 'private',
    incomingChannel: 'qq',
    userId: '10001',
    plainContent: '/mt-pause',
    isOwner: true,
  });

  const runner2 = makeRunner();
  const snap2 = runner2.getStatusSnapshot();
  assert.equal(snap2.multiturnSessions.length, 1, '重启后应从持久化状态恢复 /mt 多轮会话');
  assert.equal(snap2.multiturnSessions[0].paused, true);

  await runner2.tryHandleIncomingMessage({
    key: 'qq:private:10001',
    kind: 'private',
    incomingChannel: 'qq',
    userId: '10001',
    plainContent: '/mt-continue --flash 用 flash 模型继续追问',
    isOwner: true,
  });
  for (let i = 0; i < 40 && turnCalls.length < 3; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(turnCalls.length, 3);
  assert.equal(runner2.getStatusSnapshot().multiturnSessions[0].model, 'flash', '/mt-continue --flash 必须生效并更新会话模型');
  assert.match(String(turnCalls[2].promptText), /用 flash 模型继续追问/);
});

test('6. self-updater 安全与一致性加固：原子锁 wx、非法 ./.. 仓库名拦截、乱序键 sameDependencies 与截断 tar.gz 抛错', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-upd-v462-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  assert.equal(normalizeUpdaterConfig({ repo: '../evil' }).repo, '');
  assert.equal(normalizeUpdaterConfig({ repo: './.' }).repo, '');
  assert.equal(normalizeUpdaterConfig({ repo: 'LeisureLake/.. ' }).repo, '');
  assert.equal(normalizeUpdaterConfig({ repo: 'LeisureLake/agy-hakimipara' }).repo, 'LeisureLake/agy-hakimipara');

  const pkgA = path.join(tmpDir, 'pkg-a.json');
  const pkgB = path.join(tmpDir, 'pkg-b.json');
  fs.writeFileSync(pkgA, JSON.stringify({
    dependencies: { zod: '4.6.7', acorn: '8.19.0' },
    overrides: { 'cross-spawn': '^7.1.0' },
  }));
  fs.writeFileSync(pkgB, JSON.stringify({
    overrides: { 'cross-spawn': '^7.1.0' },
    dependencies: { acorn: '8.19.0', zod: '4.6.7' },
  }));
  assert.equal(sameDependencies(pkgA, pkgB), true);

  const header = Buffer.alloc(512, 0);
  header.write('repo-main/src/bridge.js', 0, 'utf8');
  header.write('0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  header.write(`${(200).toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 'ascii');
  header.fill(0x20, 148, 156);
  header[156] = '0'.charCodeAt(0);
  let chksum = 0;
  for (let i = 0; i < 512; i += 1) chksum += header[i];
  header.write(`${chksum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  const truncatedTar = Buffer.concat([header, Buffer.from('0123456789')]);
  const truncatedGz = zlib.gzipSync(truncatedTar);
  const extractDst = path.join(tmpDir, 'extract-dst');
  assert.throws(
    () => extractTarGzBufferSync(truncatedGz, extractDst),
    /截断|损坏/,
  );

  const lockDir = path.join(tmpDir, 'lock-target');
  const lockFile = acquireSelfUpdateLock(lockDir, { version: '4.6.2' });
  assert.equal(fs.existsSync(lockFile), true);
  releaseSelfUpdateLock(lockDir);
  assert.equal(fs.existsSync(lockFile), false);
});

test('7. SQLite 记忆引擎与 RuntimeDB 加固：close() 后 lastSleepTime 安全返回 0、LOWER(scope) 索引就绪与 enqueueTask 原子去重', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sql-v462-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  assert.ok(mem);

  const inspectDb = new DatabaseSync(path.join(tmpDir, 'memory-v2.sqlite'));
  const idxRows = inspectDb.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%_lower_scope%'").all();
  inspectDb.close();
  const idxNames = new Set(idxRows.map((r) => r.name));
  assert.equal(idxNames.has('idx_raw_lower_scope_time'), true);
  assert.equal(idxNames.has('idx_facts_lower_scope_time'), true);

  mem.close();
  assert.equal(mem.lastSleepTime(), 0, 'close() 后调用 lastSleepTime() 绝不抛 ERR_INVALID_STATE');

  const rdb = createRuntimeDb({ stateDir: tmpDir });
  const r1 = rdb.enqueueTask({ taskType: 'slang', dedupeKey: 'group:1001:window1', payload: { a: 1 } });
  const r2 = rdb.enqueueTask({ taskType: 'slang', dedupeKey: 'group:1001:window1', payload: { a: 2 } });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r2.id, r1.id);
  assert.equal(r2.deduplicated, true);
  rdb.close();
});

test('8. 控制台 UI 哈希 1500ms TTL 缓存与 console-search.js 内联完整性验证', () => {
  const h1 = getConsoleUiHash();
  const t0 = performance.now();
  for (let i = 0; i < 50; i += 1) {
    assert.equal(getConsoleUiHash(), h1);
  }
  const elapsed50 = performance.now() - t0;
  assert.ok(elapsed50 < 25, `50 次连续 getConsoleUiHash() 命中 TTL 缓存应 < 25ms（实际 ${elapsed50.toFixed(2)}ms）`);

  const html = buildMcpConsoleHtml();
  assert.ok(html.includes('__catConsoleSearchReposition'), '内联打包后的控制台 HTML 必须包含新抽离的 console-search.js 模块逻辑');
  assert.ok(html.includes('body > #searchResults'), '内联打包后的控制台 HTML 必须包含热重载孤儿弹层清理逻辑');
});
