import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn, spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { crc32, deflateSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGeneratedImageArchive, resolveCodexReferenceBuffers } from '../src/generated-image-archive.js';
import { createMediaPipeline, getImageDimensions } from '../src/bridge/media-pipeline.js';
import { createSocialV2MediaRoutes } from '../src/routes/social-v2-media.js';
import { createWaitAndInspectRoutes } from '../src/routes/social-v2-wait-and-inspect.js';
import { createSocialV2WakeAndWaitRoutes } from '../src/routes/social-v2-wake-and-wait.js';
import { compressImageForSticker, sniffImage } from '../src/media-normalize.js';
import { importStickerBatch } from '../src/sticker-ops.js';
import { createStickerLibraryRuntime } from '../src/bridge/sticker-library-runtime.js';
import { resolveFfmpeg } from '../src/voice-core.js';
import { createGroupMemberAndReplyResolver } from '../src/bridge/group-member-reply-resolver.js';

// Minimal valid 1x1 transparent PNG built from raw bytes (avoids base64 high-entropy false positives in privacy-scan).
const PNG_1X1 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x04, 0x00, 0x00, 0x00, 0xb5, 0x1c, 0x0c,
  0x02, 0x00, 0x00, 0x00, 0x0b, 0x49, 0x44, 0x41,
  0x54, 0x78, 0xda, 0x63, 0xfc, 0xff, 0x1f, 0x00,
  0x03, 0x03, 0x02, 0x00, 0xee, 0xaa, 0x5b, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

test('generated image archive: 30-day retention, session isolation, restart reload, dynamic interval & pruning', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-genimg-archive-test-'));
  const stateDir = path.join(tmpDir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  try {
    const liveCfg = { socialV2: { media: { generatedImageArchive: { retentionDays: 30, cleanupIntervalHours: 24 } } } };
    const archive = createGeneratedImageArchive({ stateDir, getCfg: () => liveCfg });
    const DAY = 24 * 60 * 60 * 1000;
    const HOUR = 60 * 60 * 1000;
    const now = Date.now();

    const mRecent = archive.record({
      key: 'qq:private:100000001',
      messageId: '-100001',
      buffer: PNG_1X1,
      mimeType: 'image/png',
      nowMs: now - 2 * DAY,
    });
    const mDay29 = archive.record({
      key: 'qq:private:100000001',
      messageId: '-29000001',
      buffer: PNG_1X1,
      mimeType: 'image/png',
      nowMs: now - 29 * DAY,
    });
    const mDay31 = archive.record({
      key: 'qq:private:100000001',
      messageId: '-31000001',
      buffer: PNG_1X1,
      mimeType: 'image/png',
      nowMs: now - 31 * DAY,
    });
    const mOtherGroup = archive.record({
      key: 'qq:group:200000002',
      messageId: '-100001',
      buffer: PNG_1X1,
      mimeType: 'image/png',
      nowMs: now - 1 * DAY,
    });
    assert.ok(mRecent && mDay29 && mDay31 && mOtherGroup);

    // Session isolation & canonical key match
    assert.equal(archive.findMedia('qq:private:100000001', '-100001', { nowMs: now }).length, 1);
    assert.equal(archive.findMedia('private:100000001', '-100001', { nowMs: now }).length, 1);
    assert.equal(archive.findMedia('qq:private:100000009', '-100001', { nowMs: now }).length, 0);
    assert.equal(archive.findMedia('qq:group:200000009', '-100001', { nowMs: now }).length, 0);
    assert.equal(archive.findMedia('qq:private:100000001', '-29000001', { nowMs: now }).length, 1);
    assert.equal(archive.findMedia('qq:private:100000001', '-31000001', { nowMs: now }).length, 0);
    assert.equal(archive.isMediaAvailable(mDay31, { nowMs: now }), false);
    assert.equal(archive.readImageBuffer(mDay31.archiveFile, 1024 * 1024, { nowMs: now }), null);
    assert.equal(archive.getStats({ nowMs: now }).count, 3);

    // Path traversal & symlink protection
    const secretFile = path.join(tmpDir, 'secret.png');
    fs.writeFileSync(secretFile, PNG_1X1);
    assert.equal(archive.readImageBuffer('../secret.png'), null);
    const symName = 'gen_20270130_1798788000000_999_deadbeef.png';
    try {
      fs.symlinkSync(secretFile, path.join(archive.archiveDir, symName));
      assert.equal(archive.readImageBuffer(symName), null);
    } catch (err) {
      if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
    }

    // Restart persistence + media-pipeline integration
    const restartedArchive = createGeneratedImageArchive({ stateDir, getCfg: () => liveCfg });
    const pipeline = createMediaPipeline({
      rootDir: tmpDir,
      getCfg: () => liveCfg,
      getCurrentMode: () => 'reserved2',
      getBot: () => null,
      getSocialV2: () => ({ conversations: new Map() }),
      getSocialV2State: () => ({ recentMessages: [], unread: [] }),
      getMessageMediaStore: () => new Map(),
      generatedImageArchive: restartedArchive,
      extractMediaFromSegments: () => [],
    });
    const foundMedia = pipeline.findMessageMedia('qq:private:100000001', '-100001');
    assert.equal(foundMedia.length, 1);
    assert.equal(foundMedia[0].archiveFile, mRecent.archiveFile);
    const fetched = await pipeline.fetchMediaData(foundMedia);
    assert.equal(fetched.length, 1);
    assert.ok(fetched[0].data && Buffer.from(fetched[0].data, 'base64').length > 0);

    // Prune >30d entry + >30d orphan + stale .tmp
    const orphanOld = path.join(archive.archiveDir, 'gen_20261101_1761955200000_old_12345678.png');
    fs.writeFileSync(orphanOld, PNG_1X1);
    const oldDate = new Date(now - 35 * DAY);
    fs.utimesSync(orphanOld, oldDate, oldDate);

    const staleTmp = path.join(archive.archiveDir, 'index.json.9999.abcd1234.tmp');
    fs.writeFileSync(staleTmp, '{}');
    const oldTmpDate = new Date(now - 2 * HOUR);
    fs.utimesSync(staleTmp, oldTmpDate, oldTmpDate);

    const pruneRes = archive.pruneExpired({ nowMs: now, force: true });
    assert.equal(pruneRes.removed, 1);
    assert.equal(pruneRes.removedOrphans, 1);
    assert.equal(pruneRes.remaining, 3);
    assert.equal(fs.existsSync(path.join(archive.archiveDir, mDay31.archiveFile)), false);
    assert.equal(fs.existsSync(orphanOld), false);
    assert.equal(fs.existsSync(staleTmp), false);
    assert.equal(fs.existsSync(path.join(archive.archiveDir, mDay29.archiveFile)), true);

    // Dynamic cleanupIntervalHours update (24h -> 1h) works without recreating timer
    const skippedAt2h = archive.pruneExpired({ nowMs: now + 2 * HOUR, force: false });
    assert.equal(skippedAt2h.skipped, true);
    liveCfg.socialV2.media.generatedImageArchive.cleanupIntervalHours = 1;
    const ranAt2h = archive.pruneExpired({ nowMs: now + 2 * HOUR, force: false });
    assert.equal(ranAt2h.skipped, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('generated image archive CLI: fail-closed on missing/corrupt config, explicit override & cross-process lock serialization', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-genimg-cli-test-'));
  const cliStateDir = path.join(tmpDir, 'cli-state');
  fs.mkdirSync(cliStateDir, { recursive: true });
  const DAY = 24 * 60 * 60 * 1000;
  const scriptPath = path.resolve('src/generated-image-archive.js');

  try {
    const archive = createGeneratedImageArchive({
      stateDir: cliStateDir,
      getCfg: () => ({ socialV2: { media: { generatedImageArchive: { retentionDays: 90 } } } }),
    });
    const mDay40 = archive.record({
      key: 'qq:private:100000001',
      messageId: '-4000001',
      buffer: PNG_1X1,
      mimeType: 'image/png',
      nowMs: Date.now() - 40 * DAY,
    });
    const mDay10 = archive.record({
      key: 'qq:private:100000001',
      messageId: '-1000001',
      buffer: PNG_1X1,
      mimeType: 'image/png',
      nowMs: Date.now() - 10 * DAY,
    });
    const mDay40Path = path.join(archive.archiveDir, mDay40.archiveFile);
    const mDay10Path = path.join(archive.archiveDir, mDay10.archiveFile);

    // 1) Missing explicit --config without --retention-days must fail non-zero and NOT delete files
    const missingRes = spawnSync(process.execPath, [
      scriptPath, '--prune', '--state-dir', cliStateDir, '--config', path.join(tmpDir, 'does-not-exist.json'),
    ], { encoding: 'utf8' });
    assert.notEqual(missingRes.status, 0);
    assert.equal(fs.existsSync(mDay40Path), true);

    // 2) Corrupt JSON --config without --retention-days must fail non-zero and NOT delete files
    const corruptCfgPath = path.join(tmpDir, 'corrupt.json');
    fs.writeFileSync(corruptCfgPath, '{ broken json', 'utf8');
    const corruptRes = spawnSync(process.execPath, [
      scriptPath, '--prune', '--state-dir', cliStateDir, '--config', corruptCfgPath,
    ], { encoding: 'utf8' });
    assert.notEqual(corruptRes.status, 0);
    assert.equal(fs.existsSync(mDay40Path), true);

    // 3) Valid 90-day config preserves 40-day-old image
    const cfg90Path = path.join(tmpDir, 'config90.json');
    fs.writeFileSync(cfg90Path, JSON.stringify({ socialV2: { media: { generatedImageArchive: { retentionDays: 90 } } } }));
    const keep90Out = execFileSync(process.execPath, [
      scriptPath, '--prune', '--state-dir', cliStateDir, '--config', cfg90Path, '--json',
    ], { encoding: 'utf8' });
    const keep90Json = JSON.parse(keep90Out.trim());
    assert.equal(keep90Json.retentionDays, 90);
    assert.equal(keep90Json.removed, 0);
    assert.equal(fs.existsSync(mDay40Path), true);

    // 4) Cross-process lock serialization: hold lock while CLI --prune starts, record a fresh entry before unlock, verify fresh entry survives CLI prune
    const lockPath = path.join(archive.archiveDir, '.index.lock');
    fs.writeFileSync(lockPath, 'external-holder:1\n', { flag: 'wx', mode: 0o600 });
    const child = spawn(process.execPath, [
      scriptPath, '--prune', '--state-dir', cliStateDir, '--config', corruptCfgPath, '--retention-days', '7', '--json',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let childStdout = '';
    child.stdout.on('data', (chunk) => { childStdout += String(chunk); });

    // Wait briefly so child hits the lock, then release lock and immediately write a concurrent fresh entry
    await new Promise((r) => setTimeout(r, 90));
    // Simulate concurrent bridge write finishing before CLI acquires lock
    const freshBuf = PNG_1X1;
    const freshNow = Date.now();
    const freshFile = `gen_20270101_${freshNow}_-7770001_concurrent.png`.replace('concurrent', 'abcdef12');
    fs.writeFileSync(path.join(archive.archiveDir, freshFile), freshBuf, { mode: 0o600 });
    const idxData = JSON.parse(fs.readFileSync(archive.indexPath, 'utf8'));
    idxData.entries.push({
      key: 'qq:private:100000001',
      messageId: '-7770001',
      fileName: freshFile,
      mimeType: 'image/png',
      bytes: freshBuf.length,
      createdAt: freshNow,
    });
    fs.writeFileSync(archive.indexPath, JSON.stringify(idxData, null, 2) + '\n', { mode: 0o600 });
    fs.unlinkSync(lockPath);

    const exitCode = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(exitCode, 0);
    const cliJson = JSON.parse(childStdout.trim());
    assert.equal(cliJson.retentionDays, 7);
    assert.equal(cliJson.removed, 2); // mDay40 + mDay10 removed; fresh entry preserved!
    assert.equal(cliJson.remaining, 1);
    assert.equal(fs.existsSync(mDay40Path), false);
    assert.equal(fs.existsSync(mDay10Path), false);
    assert.equal(archive.findMedia('qq:private:100000001', '-7770001').length, 1);

    // 5) Stale lock (>30s old) recovers cleanly
    fs.writeFileSync(lockPath, 'dead-pid:1\n', { flag: 'wx', mode: 0o600 });
    const staleDate = new Date(Date.now() - 60 * 1000);
    fs.utimesSync(lockPath, staleDate, staleDate);
    const recovered = archive.record({
      key: 'qq:private:100000001',
      messageId: '-8880001',
      buffer: PNG_1X1,
      mimeType: 'image/png',
    });
    assert.ok(recovered);
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('remote reply fallback passes selfId=null to prevent cross-DM disclosure & codex-generate-image cancels blind draw', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-genimg-route-test-'));
  try {
    // 1) Verify resolveCodexReferenceBuffers passes null as selfId even when ctx.selfUserId is set
    const seenCodexSelfIds = [];
    const codexRefs = await resolveCodexReferenceBuffers({
      selfUserId: '999999',
      findMessageMedia: () => [],
      resolveReplyInfo: async (_kind, _id, _refId, selfId) => {
        seenCodexSelfIds.push(selfId);
        return null;
      },
      fetchMediaData: async () => [],
    }, { key: 'qq:private:100000001', kind: 'private', id: '100000001', platform: 'qq', refIds: ['-555555'] });
    assert.equal(codexRefs.length, 0);
    assert.deepEqual(seenCodexSelfIds, [null]);

    // 2) Verify GET /api/images/message passes null as selfId even when ctx.selfUserId is set
    const seenInspectSelfIds = [];
    const inspectRoutes = createWaitAndInspectRoutes({
      currentMode: 'reserved2',
      cfg: { socialV2: {} },
      selfUserId: '999999',
      agentTokenOk: () => true,
      modeAllowed: () => true,
      v2ToolEnabled: () => true,
      findMessageMedia: () => [],
      resolveReplyInfo: async (_kind, _id, _msgId, selfId) => {
        seenInspectSelfIds.push(selfId);
        return null;
      },
      socialV2: { conversations: new Map() },
      log: () => {},
    });
    let inspectPayload = null;
    await inspectRoutes(
      { method: 'GET', headers: { 'x-agent-token': 'tok' } },
      {},
      new URL('http://127.0.0.1/api/images/message?key=qq:private:100000001&messageId=-555555'),
      { readBody: async () => ({}), sendJson: (p) => { inspectPayload = p; } },
    );
    assert.equal(inspectPayload?.ok, true);
    assert.deepEqual(seenInspectSelfIds, [null]);

    // 3) Verify codex-generate-image cancels blind draw and rolls back guard + group quota
    let rolledBackGuard = false;
    let releasedQuota = false;
    let sentStatus = 0;
    let sentPayload = null;
    const routes = createSocialV2MediaRoutes({
      ROOT: tmpDir,
      STATE_DIR: path.join(tmpDir, 'state'),
      currentMode: 'reserved2',
      cfg: { socialV2: {} },
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      findMessageMedia: () => [],
      resolveReplyInfo: async () => null,
      fetchMediaData: async () => [],
      refImageStore: {
        imagegenGuard: {
          reserve: () => ({ allowed: true, reservation: { id: 'r1' } }),
          rollback: () => { rolledBackGuard = true; },
        },
      },
      botPermissions: {
        evaluate: () => ({ allowed: true, reservation: { id: 'q1' } }),
        releaseImageQuota: () => { releasedQuota = true; },
      },
      log: () => {},
    });
    const handled = await routes(
      { method: 'POST', headers: { 'x-agent-token': 'tok' } },
      {},
      new URL('http://127.0.0.1/api/socialV2/codex-generate-image'),
      {
        readBody: async () => ({
          key: 'qq:group:200000001',
          prompt: '在顶部加一行字',
          referenceMessageIds: ['-99999999'],
          disableAutoRef: true,
        }),
        sendJson: (payload, status = 200) => { sentPayload = payload; sentStatus = status; },
      },
    );
    assert.equal(handled, true);
    assert.equal(sentStatus, 400);
    assert.equal(sentPayload.ok, false);
    assert.match(sentPayload.error, /取消本次生图以避免盲画/);
    assert.equal(rolledBackGuard, true);
    assert.equal(releasedQuota, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WebUI media/archive/sticker-collect routes clamp config, block agent tokens, and expose UI controls', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-webui-media-test-'));
  const stateDir = path.join(tmpDir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  try {
    const cfg = {
      socialV2: {
        media: { maxBytes: 8 * 1024 * 1024, maxLongEdge: 1280, gifFrames: 6 },
        sticker: { collect: { enabled: true, maxPerMinute: 2, maxPerHour: 10, maxRemarkChars: 20 } },
      },
    };
    const archive = createGeneratedImageArchive({ stateDir, getCfg: () => cfg });
    archive.record({ key: 'qq:private:100000001', messageId: '-200001', buffer: PNG_1X1, mimeType: 'image/png' });

    const mediaRoutes = createSocialV2MediaRoutes({
      ROOT: tmpDir,
      STATE_DIR: stateDir,
      currentMode: 'reserved2',
      cfg,
      generatedImageArchive: archive,
      log: () => {},
    });

    let st = 0;
    let payload = null;
    await mediaRoutes(
      { method: 'GET', headers: { 'x-agent-token': 't' } },
      {},
      new URL('http://127.0.0.1/api/socialV2/generated-image-archive/status'),
      { readBody: async () => ({}), sendJson: (p, s = 200) => { payload = p; st = s; } },
    );
    assert.equal(st, 403);

    await mediaRoutes(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1/api/socialV2/generated-image-archive/status'),
      { readBody: async () => ({}), sendJson: (p, s = 200) => { payload = p; st = s; } },
    );
    assert.equal(st, 200);
    assert.equal(payload.ok, true);
    assert.equal(payload.count, 1);

    await mediaRoutes(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1/api/socialV2/generated-image-archive/prune'),
      { readBody: async () => ({}), sendJson: (p, s = 200) => { payload = p; st = s; } },
    );
    assert.equal(st, 200);
    assert.equal(payload.ok, true);
    assert.equal(payload.stats.count, 1);

    const diskConfig = {};
    const wakeRoutes = createSocialV2WakeAndWaitRoutes({
      ROOT: tmpDir,
      cfg,
      socialV2: { conversations: new Map() },
      readConfigObject: () => ({ ...diskConfig }),
      atomicWriteJson: (_fp, data) => { Object.assign(diskConfig, data); },
      refreshAllDefaultWakeConfigsV2: () => {},
      syncProactiveTimersV2: () => {},
      log: () => {},
    });
    await wakeRoutes(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1/api/socialV2/config'),
      {
        readBody: async () => ({
          media: {
            maxBytes: 99 * 1024 * 1024,
            maxLongEdge: 1600,
            gifFrames: 8,
            generatedImageArchive: { enabled: true, retentionDays: 45, cleanupIntervalHours: 12 },
          },
          sticker: {
            collect: { maxEdge: 1280, maxBytes: 2 * 1024 * 1024, gifMaxEdge: 480 },
          },
        }),
        sendJson: (p, s = 200) => { payload = p; st = s; },
      },
    );
    assert.equal(st, 200);
    assert.equal(payload.ok, true);
    assert.equal(cfg.socialV2.media.maxBytes, 20 * 1024 * 1024);
    assert.equal(cfg.socialV2.media.maxLongEdge, 1600);
    assert.equal(cfg.socialV2.media.gifFrames, 8);
    assert.equal(cfg.socialV2.media.generatedImageArchive.retentionDays, 45);
    assert.equal(cfg.socialV2.media.generatedImageArchive.cleanupIntervalHours, 12);
    assert.equal(cfg.socialV2.sticker.collect.maxEdge, 1280);
    assert.equal(cfg.socialV2.sticker.collect.maxBytes, 2 * 1024 * 1024);
    assert.equal(cfg.socialV2.sticker.collect.gifMaxEdge, 480);
    assert.equal(cfg.socialV2.sticker.collect.enabled, true);
    assert.equal(cfg.socialV2.sticker.collect.gifMaxBytes, undefined);

    const saveCollect = async (collect) => {
      await wakeRoutes(
        { method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1/api/socialV2/config'),
        {
          readBody: async () => ({ sticker: { collect } }),
          sendJson: (p) => { payload = p; },
        },
      );
      assert.equal(payload.ok, true);
      return payload.config.sticker.collect;
    };
    const inherited = await saveCollect({ maxBytes: 12 * 1024 * 1024, gifMaxBytes: 0 });
    assert.equal(inherited.maxBytes, 6 * 1024 * 1024);
    assert.equal(inherited.gifMaxBytes, inherited.maxBytes);
    const capped = await saveCollect({ maxEdge: 9000, gifMaxEdge: 5000, gifMaxBytes: 12 * 1024 * 1024 });
    assert.equal(capped.maxEdge, 7680);
    assert.equal(capped.gifMaxEdge, 3840);
    assert.equal(capped.gifMaxBytes, 10 * 1024 * 1024);
    assert.equal((await saveCollect({ gifMaxBytes: 'invalid' })).gifMaxBytes, capped.gifMaxBytes);
    const minimum = await saveCollect({ maxEdge: 1, gifMaxEdge: 1, maxBytes: 1, gifMaxBytes: 1 });
    assert.equal(minimum.maxEdge, 128);
    assert.equal(minimum.gifMaxEdge, 128);
    assert.equal(minimum.maxBytes, 64 * 1024);
    assert.equal(minimum.gifMaxBytes, 64 * 1024);

    const personaHtml = fs.readFileSync(path.resolve('public/partials/05-persona-studio.html'), 'utf8');
    const opsHtml = fs.readFileSync(path.resolve('public/partials/08-access-ops-market.html'), 'utf8');
    const tabsJs = fs.readFileSync(path.resolve('public/views/social-v2-proactive-and-groups.js'), 'utf8');
    assert.ok(personaHtml.includes('id="studioGenImgArchiveDetails"') && personaHtml.includes('id="studioGenArchiveSaveBtn"') && personaHtml.includes('id="studioGenArchivePruneBtn"'));
    assert.ok(personaHtml.includes('id="stickerCollectQualityBox"') && personaHtml.includes('id="stickerCollectQualitySaveBtn"'));
    assert.ok(opsHtml.includes('id="section-media-limits"') && opsHtml.includes('id="v2MediaMaxBytesMb"') && opsHtml.includes('id="v2MediaLimitsSaveBtn"'));
    assert.ok(tabsJs.includes("'section-media-limits'"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('compressImageForSticker uses configured gifMaxEdge (>360) as first compression tier', async (t) => {
  // Always assert tier-construction contract even on CI runners without ffmpeg.
  const normalizeSrc = fs.readFileSync(new URL('../src/media-normalize.js', import.meta.url), 'utf8');
  assert.match(normalizeSrc, /gifMaxEdge > 720 \? \[\{ edge: gifMaxEdge, fps: 14, colors: 128 \}\] : \[\]/);
  assert.match(normalizeSrc, /gifMaxEdge > 480 \? \[\{ edge: Math\.min\(gifMaxEdge, 720\), fps: 14, colors: 128 \}\] : \[\]/);
  assert.match(normalizeSrc, /gifMaxEdge > 360 \? \[\{ edge: Math\.min\(gifMaxEdge, 480\), fps: 14, colors: 128 \}\] : \[\]/);
  assert.match(normalizeSrc, /scale='min\(\$\{tier\.edge\},iw\)':'min\(\$\{tier\.edge\},ih\)':force_original_aspect_ratio=decrease/);

  const ffmpegPath = resolveFfmpeg({ ffmpegPath: process.env.FFMPEG_PATH || null });
  const probe = ffmpegPath ? spawnSync(ffmpegPath, ['-version'], { stdio: 'ignore' }) : null;
  if (!probe || probe.error || probe.status !== 0) {
    const fallbackRes = await compressImageForSticker(PNG_1X1, {
      force: true,
      maxBytes: 2 * 1024 * 1024,
      gifMaxEdge: 480,
      ffmpegPath: '/nonexistent-ffmpeg-binary',
    });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.compressed, false);
    t.diagnostic('ffmpeg not executable in test environment; verified tier config and graceful fallback');
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-gif-tier-test-'));
  try {
    const gifPath = path.join(tmpDir, 'anim600.gif');
    execFileSync(ffmpegPath, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=0.4:size=600x600:rate=10',
      gifPath,
    ], { stdio: 'ignore' });
    const rawGif = fs.readFileSync(gifPath);

    const comp480 = await compressImageForSticker(rawGif, {
      force: true,
      maxBytes: 2 * 1024 * 1024,
      gifMaxEdge: 480,
      ffmpegPath,
    });
    assert.equal(comp480.ok, true);
    assert.equal(comp480.compressed, true);
    const dims480 = getImageDimensions(comp480.buffer);
    assert.equal(dims480?.width, 480);

    const comp360 = await compressImageForSticker(rawGif, {
      force: true,
      maxBytes: 2 * 1024 * 1024,
      gifMaxEdge: 360,
      ffmpegPath,
    });
    assert.equal(comp360.ok, true);
    const dims360 = getImageDimensions(comp360.buffer);
    assert.equal(dims360?.width, 360);

    // Portrait GIF (600x1200): must scale by long edge (height), not width-only
    const portraitGifPath = path.join(tmpDir, 'portrait600x1200.gif');
    execFileSync(ffmpegPath, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=0.2:size=600x1200:rate=10',
      portraitGifPath,
    ], { stdio: 'ignore' });
    const rawPortrait = fs.readFileSync(portraitGifPath);

    const p480 = await compressImageForSticker(rawPortrait, {
      force: true,
      maxBytes: 2 * 1024 * 1024,
      gifMaxEdge: 480,
      ffmpegPath,
    });
    assert.equal(p480.ok, true);
    assert.equal(p480.compressed, true);
    const pDims480 = getImageDimensions(p480.buffer);
    assert.equal(pDims480?.width, 240);
    assert.equal(pDims480?.height, 480);

    const p360 = await compressImageForSticker(rawPortrait, {
      force: true,
      maxBytes: 2 * 1024 * 1024,
      gifMaxEdge: 360,
      ffmpegPath,
    });
    assert.equal(p360.ok, true);
    const pDims360 = getImageDimensions(p360.buffer);
    assert.equal(pDims360?.width, 180);
    assert.equal(pDims360?.height, 360);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('generated image archive lock fails fast on stat/unlink errors and bounds ENOENT retries', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-lock-fault-'));
  const stateDir = path.join(tmpDir, 'state');
  const archiveDir = path.join(stateDir, 'generated-images');
  const lockPath = path.join(archiveDir, '.index.lock');
  const origStatSync = fs.statSync;
  const origUnlinkSync = fs.unlinkSync;
  const origOpenSync = fs.openSync;
  try {
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(lockPath, '99999:0\n', 'utf8');
    const archive = createGeneratedImageArchive({ stateDir, lockTimeoutMs: 120 });

    // 1. statSync non-ENOENT (EACCES) must fail fast instead of spinning past deadline
    fs.statSync = (target, ...rest) => {
      if (path.resolve(String(target)) === path.resolve(lockPath)) {
        const err = new Error('EACCES: permission denied');
        err.code = 'EACCES';
        throw err;
      }
      return origStatSync.call(fs, target, ...rest);
    };
    const t0 = Date.now();
    assert.throws(() => {
      archive.record({ key: 'qq:group:1001', messageId: '9001', buffer: PNG_1X1, mimeType: 'image/png' });
    }, /EACCES/);
    assert.ok(Date.now() - t0 < 500);
    fs.statSync = origStatSync;

    // 2. Stale lock unlinkSync EPERM must fail fast instead of spinning forever
    const staleDate = new Date(Date.now() - 120_000);
    fs.utimesSync(lockPath, staleDate, staleDate);
    fs.unlinkSync = (target, ...rest) => {
      if (path.resolve(String(target)) === path.resolve(lockPath)) {
        const err = new Error('EPERM: operation not permitted');
        err.code = 'EPERM';
        throw err;
      }
      return origUnlinkSync.call(fs, target, ...rest);
    };
    const t1 = Date.now();
    assert.throws(() => {
      archive.record({ key: 'qq:group:1001', messageId: '9002', buffer: PNG_1X1, mimeType: 'image/png' });
    }, /EPERM/);
    assert.ok(Date.now() - t1 < 500);
    fs.unlinkSync = origUnlinkSync;

    // 3. Repeated EEXIST + ENOENT race must still obey lockTimeoutMs deadline
    fs.openSync = (target, flags, ...rest) => {
      if (path.resolve(String(target)) === path.resolve(lockPath) && flags === 'wx') {
        const err = new Error('EEXIST: lock exists');
        err.code = 'EEXIST';
        throw err;
      }
      return origOpenSync.call(fs, target, flags, ...rest);
    };
    fs.statSync = (target, ...rest) => {
      if (path.resolve(String(target)) === path.resolve(lockPath)) {
        const err = new Error('ENOENT: disappeared');
        err.code = 'ENOENT';
        throw err;
      }
      return origStatSync.call(fs, target, ...rest);
    };
    const t2 = Date.now();
    assert.throws(() => {
      archive.record({ key: 'qq:group:1001', messageId: '9003', buffer: PNG_1X1, mimeType: 'image/png' });
    }, /获取归档索引锁超时/);
    const elapsed = Date.now() - t2;
    assert.ok(elapsed >= 100 && elapsed < 2000, `expected bounded timeout, got ${elapsed}ms`);
  } finally {
    fs.statSync = origStatSync;
    fs.unlinkSync = origUnlinkSync;
    fs.openSync = origOpenSync;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('generated image archive CLI rejects missing values for --config and --retention-days without deleting files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-cli-missing-opt-'));
  const stateDir = path.join(tmpDir, 'state');
  const cfgPath = path.join(tmpDir, 'config.json');
  const scriptPath = path.resolve(process.cwd(), 'src/generated-image-archive.js');
  const DAY = 24 * 60 * 60 * 1000;
  try {
    fs.writeFileSync(cfgPath, JSON.stringify({
      socialV2: { media: { generatedImageArchive: { retentionDays: 90 } } },
    }), 'utf8');
    const archive = createGeneratedImageArchive({ stateDir });
    const rec = archive.record({
      key: 'qq:private:100001',
      messageId: '55001',
      buffer: PNG_1X1,
      mimeType: 'image/png',
      nowMs: Date.now() - 40 * DAY,
    });
    assert.ok(rec?.archiveFile);
    const archivedFile = path.join(stateDir, 'generated-images', rec.archiveFile);
    assert.equal(fs.existsSync(archivedFile), true);

    const badArgCases = [
      ['--prune', '--state-dir', stateDir, '--config'],
      ['--prune', '--state-dir', stateDir, '--config', '--json'],
      ['--prune', '--state-dir', stateDir, '--config='],
      ['--prune', '--state-dir', stateDir, '--retention-days'],
      ['--prune', '--state-dir', stateDir, '--retention-days='],
      ['--prune', '--state-dir'],
    ];
    for (const cliArgs of badArgCases) {
      const r = spawnSync(process.execPath, [scriptPath, ...cliArgs], { encoding: 'utf8' });
      assert.notEqual(r.status, 0, `CLI should fail for args: ${cliArgs.join(' ')}`);
      assert.equal(fs.existsSync(archivedFile), true, `file must remain untouched for args: ${cliArgs.join(' ')}`);
    }

    // Valid 90-day config preserves the 40-day-old image cleanly (both space and = syntax)
    const okSpace = spawnSync(process.execPath, [scriptPath, '--prune', '--state-dir', stateDir, '--config', cfgPath, '--json'], { encoding: 'utf8' });
    assert.equal(okSpace.status, 0);
    assert.equal(JSON.parse(okSpace.stdout.trim()).removed, 0);
    assert.equal(fs.existsSync(archivedFile), true);

    const okEq = spawnSync(process.execPath, [scriptPath, `--state-dir=${stateDir}`, `--config=${cfgPath}`, '--prune', '--json'], { encoding: 'utf8' });
    assert.equal(okEq.status, 0);
    assert.equal(JSON.parse(okEq.stdout.trim()).removed, 0);
    assert.equal(fs.existsSync(archivedFile), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveReplyInfo isolates private cache by selfId so unscoped warm lookups match cold authorization', async () => {
  const BOT_SELF_ID = '999999';
  const USER_A = '100001';
  const fakeMessages = new Map([
    [777001, {
      message_id: 777001,
      user_id: BOT_SELF_ID,
      sender: { user_id: BOT_SELF_ID, nickname: 'Bot' },
      message: [{ type: 'image', data: { url: 'https://example.invalid/other-dm-secret.png' } }],
    }],
    [777002, {
      message_id: 777002,
      user_id: USER_A,
      sender: { user_id: USER_A, nickname: 'UserA' },
      message: [{ type: 'image', data: { url: 'https://example.invalid/user-a-own.png' } }],
    }],
  ]);
  const fakeBot = {
    getMessage: async (id) => fakeMessages.get(Number(id)) || null,
  };
  const resolver = createGroupMemberAndReplyResolver({
    getBotForKey: () => fakeBot,
    makePlatformKey: (platform, kind, id) => `${platform}:${kind}:${id}`,
    sanitizeDisplayName: (s) => String(s || ''),
    segmentsToText: async () => '[图片]',
    extractForwardIds: () => [],
    sanitizeForwardId: (x) => String(x || ''),
    extractMediaFromSegments: (segs) => (Array.isArray(segs) ? segs.filter(s => s.type === 'image').map(s => ({ type: 'image', url: s.data.url })) : []),
    rememberSeenForwardIds: () => {},
    incomingPeer: () => ({ tag: 'peer-1' }),
    incomingRead: async (_scope, _sKey, _op, fn) => fn(fakeBot, {}),
    log: () => {},
  });

  // 1. Cold unscoped lookup (selfId=null) rejects bot-authored private message 777001
  const coldUnscoped = await resolver.resolveReplyInfo('private', USER_A, '777001', null, 'qq');
  assert.equal(coldUnscoped, null);

  // 2. Scoped incoming lookup (selfId=BOT_SELF_ID) resolves 777001 and commits to replyInfoCache
  resolver.replyInfoCache.clear();
  const effects = [];
  const scopedIncoming = await resolver.resolveReplyInfo('private', USER_A, '777001', BOT_SELF_ID, 'qq', {
    active: () => true,
    effects,
  });
  assert.ok(scopedIncoming);
  assert.equal(scopedIncoming.media.length, 1);
  for (const fn of effects) fn();

  // 3. Warm unscoped lookup (selfId=null) MUST NOT reuse the selfId-scoped cache entry
  const warmUnscoped = await resolver.resolveReplyInfo('private', USER_A, '777001', null, 'qq');
  assert.equal(warmUnscoped, null);

  // 4. resolveCodexReferenceBuffers also gets 0 buffers when referencing 777001 in private:USER_A
  const refBufs = await resolveCodexReferenceBuffers({
    findMessageMedia: () => [],
    resolveReplyInfo: resolver.resolveReplyInfo,
    fetchMediaData: async (items) => items.map(() => ({ data: PNG_1X1.toString('base64'), mimeType: 'image/png' })),
  }, { key: `qq:private:${USER_A}`, kind: 'private', id: USER_A, platform: 'qq', refIds: ['777001'] });
  assert.equal(refBufs.length, 0);

  // 5. Peer-authored message 777002 succeeds on both cold and warm unscoped lookups
  const peerCold = await resolver.resolveReplyInfo('private', USER_A, '777002', null, 'qq');
  assert.ok(peerCold);
  assert.equal(peerCold.media.length, 1);
  const peerWarm = await resolver.resolveReplyInfo('private', USER_A, '777002', null, 'qq');
  assert.ok(peerWarm);
  assert.equal(peerWarm.media.length, 1);
});

test('generated image archive aborts record and pruneExpired when forced disk index refresh fails', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-index-eio-'));
  const stateDir = path.join(tmpDir, 'state');
  const indexPath = path.join(stateDir, 'generated-images', 'index.json');
  const origReadFileSync = fs.readFileSync;
  const origStatSync = fs.statSync;
  try {
    const archiveB = createGeneratedImageArchive({ stateDir });
    const archiveA = createGeneratedImageArchive({ stateDir });

    const r1 = archiveB.record({ key: 'qq:group:1001', messageId: '101', buffer: PNG_1X1, mimeType: 'image/png' });
    assert.ok(r1?.archiveFile);
    const r2 = archiveA.record({ key: 'qq:group:1001', messageId: '102', buffer: PNG_1X1, mimeType: 'image/png' });
    assert.ok(r2?.archiveFile);

    const diskBefore = origReadFileSync.call(fs, indexPath, 'utf8');
    const filesBefore = fs.readdirSync(path.dirname(indexPath)).sort();

    // 1. Inject EIO on readFileSync(index.json): both record() and pruneExpired() must fail without overwriting disk
    fs.readFileSync = (target, ...rest) => {
      if (path.resolve(String(target)) === path.resolve(indexPath)) {
        const err = new Error('EIO: i/o error, read');
        err.code = 'EIO';
        throw err;
      }
      return origReadFileSync.call(fs, target, ...rest);
    };
    assert.throws(() => {
      archiveB.record({ key: 'qq:group:1001', messageId: '103', buffer: PNG_1X1, mimeType: 'image/png' });
    }, /EIO/);
    assert.throws(() => {
      archiveB.pruneExpired({ force: true });
    }, /EIO/);
    assert.equal(origReadFileSync.call(fs, indexPath, 'utf8'), diskBefore);
    assert.deepEqual(fs.readdirSync(path.dirname(indexPath)).sort(), filesBefore);
    fs.readFileSync = origReadFileSync;

    // 2. Inject EACCES on statSync(index.json): record() & pruneExpired() must fail; non-strict findMedia must not wipe cache
    fs.statSync = (target, ...rest) => {
      if (path.resolve(String(target)) === path.resolve(indexPath)) {
        const err = new Error('EACCES: permission denied, stat');
        err.code = 'EACCES';
        throw err;
      }
      return origStatSync.call(fs, target, ...rest);
    };
    assert.equal(archiveB.findMedia('qq:group:1001', '101').length, 1);
    assert.throws(() => {
      archiveB.record({ key: 'qq:group:1001', messageId: '104', buffer: PNG_1X1, mimeType: 'image/png' });
    }, /EACCES/);
    assert.throws(() => {
      archiveB.pruneExpired({ force: true });
    }, /EACCES/);
    assert.equal(origReadFileSync.call(fs, indexPath, 'utf8'), diskBefore);
    fs.statSync = origStatSync;

    // 3. After disk recovers, message 102 written by archiveA is intact and queryable from archiveB
    assert.equal(archiveB.findMedia('qq:group:1001', '102').length, 1);
  } finally {
    fs.readFileSync = origReadFileSync;
    fs.statSync = origStatSync;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

const MiB = 1024 * 1024;

// One grayscale row and a private ancillary chunk keep the exact byte boundary cheap to test.
function stickerPng(width, bytes) {
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length);
    out.write(type, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  const row = chunk('IDAT', deflateSync(Buffer.alloc(width + 1)));
  const padding = chunk('paDd', Buffer.alloc(bytes - 8 - 25 - row.length - 12 - 12));
  return Buffer.concat([PNG_1X1.subarray(0, 8), chunk('IHDR', header), padding, row, chunk('IEND', Buffer.alloc(0))]);
}

function stickerGif() {
  // Two 1×1 frames on a 600×600 canvas, followed by 255-byte GIF comment sub-blocks.
  const frame = (pixel) => Buffer.from([
    0x21, 0xf9, 4, 0, 10, 0, 0, 0,
    0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0,
    2, 2, pixel, 1, 0,
  ]);
  const comments = Buffer.alloc(22_000 * 256, 0x41);
  for (let i = 0; i < comments.length; i += 256) comments[i] = 255;
  return Buffer.concat([
    Buffer.from('GIF89a'),
    Buffer.from([0x58, 2, 0x58, 2, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]),
    frame(0x44), frame(0x4c), Buffer.from([0x21, 0xfe]), comments, Buffer.from([0, 0x3b]),
  ]);
}

test('sticker collection applies separate 8K/6MB and 4K/10MB limits without requiring ffmpeg', async (t) => {
  const filters = [];
  const mockSpawn = t.mock.method(childProcess, 'spawn', (_bin, args) => {
    filters.push(args[args.indexOf('-vf') + 1]);
    throw new Error('ffmpeg unavailable');
  });
  syncBuiltinESMExports();
  try {
    const png = stickerPng(7680, 6 * MiB);
    const opts = { maxEdge: 7680, maxBytes: 6 * MiB, ffmpegPath: process.execPath };
    const passed = await compressImageForSticker(png, opts);
    assert.equal(passed.compressed, false);
    assert.equal(passed.buffer, png);
    assert.equal(passed.note, '');
    const over = { ...opts, maxEdge: 9000, maxBytes: 12 * MiB };
    const wide = await compressImageForSticker(stickerPng(7681, 6 * MiB), over);
    assert.equal(wide.ok, true);
    assert.ok(wide.note); // Fallback after compression attempts, not a direct pass.
    assert.equal(filters.length, 4);
    filters.length = 0;
    assert.equal((await compressImageForSticker(stickerPng(3000, 6 * MiB + 1), over)).ok, false);
    assert.equal(filters.length, 4);
    assert.match(filters[1], /^scale=2160:/);

    const gif = stickerGif();
    assert.equal(sniffImage(gif).frames, 2);
    assert.ok(gif.length > 5 * MiB && gif.length < 6 * MiB);
    const animated = { ...opts, maxBytes: 2 * MiB, gifMaxEdge: 3840 };
    filters.length = 0;
    const original = await compressImageForSticker(gif, { ...animated, gifMaxBytes: 10 * MiB });
    assert.equal(original.buffer, gif);
    assert.equal(original.compressed, false);
    assert.equal(original.note, '');
    assert.equal(filters.length, 0);
    assert.equal((await compressImageForSticker(gif, animated)).ok, false);
    assert.deepEqual(filters.map((vf) => Number(/min\((\d+),iw/.exec(vf)[1])), [600, 480, 360, 280, 220]);
  } finally {
    mockSpawn.mock.restore();
    syncBuiltinESMExports();
  }
});

test('sticker import accepts a 5.4MB GIF and local reads allow 10MB even with an 8MB media limit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sticker-limits-'));
  try {
    const gif = stickerGif();
    const result = importStickerBatch({
      userStickersDir: dir,
      files: [{ name: 'anim.gif', buffer: gif }, { name: 'large.gif', buffer: Buffer.alloc(10 * MiB + 1) }],
    });
    assert.equal(result.importedCount, 1);
    assert.deepEqual(result.skipped, [{ name: 'large.gif', reason: 'too_large' }]);
    const cfg = { socialV2: { media: { maxBytes: 8 * MiB } } };
    const { readStickerImageBuffer } = createStickerLibraryRuntime({
      cfg, userStickersDir: dir, builtinStickersDir: dir, maxMediaBytes: 8 * MiB,
    });
    const [entry] = result.imported;
    assert.ok((await readStickerImageBuffer(entry)).buffer.equals(gif));
    const file = path.join(dir, entry.url.slice('local://'.length));
    fs.truncateSync(file, 10 * MiB);
    assert.equal((await readStickerImageBuffer(entry)).buffer.length, 10 * MiB);
    fs.truncateSync(file, 10 * MiB + 1);
    await assert.rejects(readStickerImageBuffer(entry), /10MB/);
    cfg.socialV2.media.maxBytes = 12 * MiB;
    assert.equal((await readStickerImageBuffer(entry)).buffer.length, 10 * MiB + 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sticker quality controls match the route and local read ceilings', () => {
  const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const html = read('public/partials/05-persona-studio.html');
  assert.doesNotMatch(html, /<script\b/i);
  assert.ok(html.includes('id="stickerCollectEffectiveLine"'));
  for (const [field, max] of [['MaxEdge', 7680], ['MaxBytesMb', 6], ['GifMaxEdge', 3840], ['GifMaxBytesMb', 10]]) {
    assert.match(html, new RegExp('<input[^>]*id="stickerCollect' + field + '"[^>]*max="' + max + '"'));
  }
  for (const field of ['MaxBytesMb', 'GifMaxBytesMb']) {
    assert.match(html, new RegExp('<input[^>]*id="stickerCollect' + field + '"[^>]*min="0\\.0625"[^>]*step="any"'));
  }
  const route = read('src/routes/social-v2-wake-and-wait.js');
  assert.ok(route.includes("['maxBytes', 64 * 1024, 6 * 1024 * 1024,"));
  assert.ok(route.includes("['gifMaxBytes', 64 * 1024, 10 * 1024 * 1024,"));
  assert.ok(route.includes("['maxEdge', 128, 7680, 1280]"));
  assert.ok(route.includes("['gifMaxEdge', 128, 3840, 480]"));
  assert.ok(read('src/bridge/sticker-library-runtime.js').includes('Math.max(liveMediaMaxBytes, 10 * 1024 * 1024)'));
});

test('WebUI loads inherited sticker limits and echoes authoritative saves for all three forms', async () => {
  const source = fs.readFileSync(new URL('../public/views/studio-and-shared-ops.js', import.meta.url), 'utf8');
  assert.ok(source.includes('renderStickerCollectEffective(saved)') && source.includes('gifMaxBytes'));
  const elements = {};
  const document = {
    readyState: 'loading',
    addEventListener() {},
    getElementById(id) {
      return elements[id] ??= { addEventListener(event, handler) { this[event] = handler; } };
    },
  };
  let posted;
  let config = { sticker: { collect: { maxBytes: 2.5 * MiB } } };
  const api = async (url, method, body) => {
    if (url.endsWith('/status')) return { ok: true, enabled: true, retentionDays: 30 };
    if (method === 'POST') posted = body;
    return { ok: true, config };
  };
  const window = {};
  const start = source.indexOf('(function initMediaAndArchiveSettingsUi()');
  assert.ok(start >= 0);
  runInNewContext(source.slice(start, source.indexOf('})();', start) + 5), { window, document, api });
  await window.loadMediaAndStickerQualityConfig();
  const fields = ['stickerCollectMaxEdge', 'stickerCollectMaxBytesMb', 'stickerCollectGifMaxEdge', 'stickerCollectGifMaxBytesMb'];
  const values = (ids) => ids.map((id) => elements[id].value);
  assert.deepEqual(values(fields), ['1280', '2.5', '480', '2.5']);
  assert.match(elements.stickerCollectEffectiveLine.textContent, /1920px.*2\.5MB.*720px.*2\.5MB/);
  fields.forEach((id, i) => { elements[id].value = ['9999', '8', '5000', '14'][i]; });
  config = { sticker: { collect: { maxBytes: 5 * MiB, gifMaxBytes: 9 * MiB } } };
  await elements.stickerCollectQualitySaveBtn.click();
  assert.deepEqual({ ...posted.sticker.collect }, { maxEdge: 7680, maxBytes: 6 * MiB, gifMaxEdge: 3840, gifMaxBytes: 10 * MiB });
  assert.deepEqual(values(fields), ['7680', '5', '3840', '9']);
  assert.match(elements.stickerCollectEffectiveLine.textContent, /7680px.*5MB.*3840px.*9MB/);
  assert.match(elements.stickerCollectQualityMsg.textContent, /7680px\/5MB.*3840px\/9MB.*超范围项已自动收敛/);

  config = { media: {
    maxBytes: 12 * MiB, maxLongEdge: 1600, gifFrames: 7,
    generatedImageArchive: { enabled: false, retentionDays: 60, cleanupIntervalHours: 8 },
  } };
  await elements.v2MediaLimitsSaveBtn.click();
  assert.deepEqual(values(['v2MediaMaxBytesMb', 'v2MediaMaxLongEdge', 'v2MediaGifFrames']), ['12', '1600', '7']);
  await elements.studioGenArchiveSaveBtn.click();
  assert.equal(elements.studioGenArchiveEnabled.checked, false);
  assert.deepEqual(values(['studioGenArchiveDays', 'studioGenArchiveIntervalH']), ['60', '8']);
});

const P10_CONFIG_URL = '/api/socialV2/config';
const P10_STATUS_URL = '/api/socialV2/generated-image-archive/status';
const P10_SAVE_BUTTONS = ['studioGenArchiveSaveBtn', 'stickerCollectQualitySaveBtn', 'v2MediaLimitsSaveBtn'];
const P10_PREFILLED = {
  stickerCollectMaxBytesMb: '4',
  stickerCollectGifMaxBytesMb: '5',
  v2MediaMaxBytesMb: '12',
  studioGenArchiveDays: '45',
};
const p10GoodConfig = () => ({
  ok: true,
  config: {
    sticker: { collect: { maxBytes: 4 * MiB, gifMaxBytes: 65537 } },
    media: {
      maxBytes: 12 * MiB,
      maxLongEdge: 1600,
      gifFrames: 6,
      generatedImageArchive: { enabled: true, retentionDays: 45, cleanupIntervalHours: 12 },
    },
  },
});

/**
 * Boots the media/archive settings IIFE from the real WebUI source inside a vm
 * context with a minimal DOM + scripted `api()`. `click()` on an element invokes
 * the registered click handler directly, so it also exercises handler-level
 * guards (a real disabled <button> would swallow the click; the mock does not).
 */
function createP10ConfigUi() {
  const source = fs.readFileSync(new URL('../public/views/studio-and-shared-ops.js', import.meta.url), 'utf8');
  const start = source.indexOf('(function initMediaAndArchiveSettingsUi()');
  assert.ok(start >= 0, 'settings IIFE not found');

  const elements = {};
  const requests = [];
  const ui = {
    elements,
    requests,
    window: {},
    // Status mirrors server-side defaults; deliberately differs from P10_PREFILLED so a
    // status sync after a failed config load would be caught clobbering user input.
    status: { ok: true, enabled: true, retentionDays: 30, cleanupIntervalHours: 24, count: 0, totalBytes: 0 },
    getConfig: async () => p10GoodConfig(),
    respondWith(value) { this.getConfig = async () => value; },
    rejectWith(message) { this.getConfig = async () => { throw new Error(message); }; },
    configPosts: () => requests.filter((r) => r.method === 'POST' && r.url === P10_CONFIG_URL),
    load: () => ui.window.loadMediaAndStickerQualityConfig(),
    fill(values) { for (const [id, value] of Object.entries(values)) elements[id].value = value; },
    values: (ids) => ids.map((id) => elements[id].value),
  };
  const document = {
    readyState: 'loading', // no auto-load; tests drive loadMediaAndStickerQualityConfig()
    addEventListener() {},
    getElementById(id) {
      return elements[id] ??= {
        value: '', textContent: '', className: '', disabled: false, checked: true,
        addEventListener(event, handler) { this[event] = handler; },
      };
    },
  };
  const api = async (url, method = 'GET', body) => {
    requests.push({ url, method, body });
    if (url === P10_STATUS_URL) return ui.status;
    if (url === P10_CONFIG_URL && method === 'GET') return ui.getConfig();
    if (url === P10_CONFIG_URL && method === 'POST') return { ok: true, config: body }; // authoritative echo
    throw new Error(`unexpected api call: ${method} ${url}`);
  };
  runInNewContext(source.slice(start, source.indexOf('})();', start) + 5), { window: ui.window, document, api });
  // Touch every element up front so tests can read/prefill them before the first load.
  for (const id of [
    ...P10_SAVE_BUTTONS, ...Object.keys(P10_PREFILLED),
    'stickerCollectEffectiveLine', 'stickerCollectQualityMsg',
  ]) document.getElementById(id);
  return ui;
}

/** While a config load is failed: inputs untouched, line shows error, saves blocked even via click(). */
async function assertP10SavesBlocked(ui, expectedValues) {
  const { elements } = ui;
  const postsBefore = ui.configPosts().length;
  // Not overwritten by defaults ('2' / '8' / '30') nor by the status endpoint's retentionDays (30).
  assert.deepEqual(ui.values(Object.keys(expectedValues)), Object.values(expectedValues));
  const line = elements.stickerCollectEffectiveLine;
  assert.doesNotMatch(line.textContent, /当前(实际)?生效/);
  assert.match(line.textContent, /backend unavailable/);
  assert.match(line.className, /\bu-mt-6\b/);
  assert.match(line.className, /\berr\b/);
  for (const id of P10_SAVE_BUTTONS) assert.equal(elements[id].disabled, true, `${id} should be disabled`);
  for (const id of P10_SAVE_BUTTONS) {
    // Also test the !cfgLoaded handler-level guard independently of btn.disabled.
    elements[id].disabled = false;
    await elements[id].click();
    elements[id].disabled = true;
  }
  assert.equal(ui.configPosts().length, postsBefore, 'no POST may be sent while config load is failed');
}

const P10_FAILURES = [
  ['{ ok: false } response', (ui) => ui.respondWith({ ok: false, error: 'backend unavailable' })],
  ['rejected api() promise', (ui) => ui.rejectWith('backend unavailable')],
];

for (const [label, fail] of P10_FAILURES) {
  test(`P0010 failed config load (${label}) keeps inputs, shows error, blocks every save, and recovers`, async () => {
    const ui = createP10ConfigUi();
    const { elements } = ui;
    ui.fill(P10_PREFILLED);
    fail(ui);
    await ui.load();

    await assertP10SavesBlocked(ui, P10_PREFILLED);

    // Recovery: a successful load re-enables saves and hydrates cleanly.
    ui.respondWith(p10GoodConfig());
    ui.status = { ...ui.status, retentionDays: 45, cleanupIntervalHours: 12 };
    await ui.load();
    for (const id of P10_SAVE_BUTTONS) assert.equal(elements[id].disabled, false, `${id} should re-enable`);
    assert.deepEqual(
      ui.values(['stickerCollectMaxBytesMb', 'stickerCollectGifMaxBytesMb', 'v2MediaMaxBytesMb', 'v2MediaMaxLongEdge',
        'v2MediaGifFrames', 'studioGenArchiveDays', 'studioGenArchiveIntervalH']),
      ['4', '0.0625', '12', '1600', '6', '45', '12'],
    );
    assert.equal(elements.studioGenArchiveEnabled.checked, true);
    assert.match(elements.stickerCollectEffectiveLine.textContent, /当前(实际)?生效/);
    assert.doesNotMatch(elements.stickerCollectEffectiveLine.className, /\berr\b/);

    // Saves work again after recovery.
    await elements.v2MediaLimitsSaveBtn.click();
    assert.equal(ui.configPosts().length, 1);
    assert.equal(ui.configPosts()[0].body.media.maxBytes, 12 * MiB);
  });
}

for (const [label, fail] of P10_FAILURES) {
  test(`P0010 reload failure (${label}) after a successful load preserves inputs and blocks saves until reload succeeds`, async () => {
    const ui = createP10ConfigUi();
    const { elements } = ui;
    ui.status = { ...ui.status, retentionDays: 45, cleanupIntervalHours: 12 };
    await ui.load();
    for (const id of P10_SAVE_BUTTONS) assert.equal(elements[id].disabled, false);

    // User edits after the good load; the failing reload must not discard them.
    const edited = { stickerCollectMaxBytesMb: '3', stickerCollectGifMaxBytesMb: '5', v2MediaMaxBytesMb: '10', studioGenArchiveDays: '60' };
    ui.fill(edited);
    ui.status = { ...ui.status, retentionDays: 30, cleanupIntervalHours: 24 };
    fail(ui);
    await ui.load();
    await assertP10SavesBlocked(ui, edited);

    ui.respondWith(p10GoodConfig());
    ui.status = { ...ui.status, retentionDays: 45, cleanupIntervalHours: 12 };
    await ui.load();
    for (const id of P10_SAVE_BUTTONS) assert.equal(elements[id].disabled, false, `${id} should re-enable`);
    assert.deepEqual(ui.values(Object.keys(P10_PREFILLED)), ['4', '0.0625', '12', '45']);
    await elements.stickerCollectQualitySaveBtn.click();
    assert.equal(ui.configPosts().length, 1);
  });
}

test('P0010 sticker limits round-trip byte-exactly: untouched saves never rewrite the stored threshold', async () => {
  const cases = [
    { bytes: 65537, shown: '0.0625' }, // not representable in 4 decimals → needs the exact-bytes cache
    { bytes: 65536, shown: '0.0625' },
    { bytes: 1.5 * MiB, shown: '1.5' },
  ];
  for (const { bytes, shown } of cases) {
    const ui = createP10ConfigUi();
    const { elements } = ui;
    ui.respondWith({ ok: true, config: { sticker: { collect: { maxBytes: bytes, gifMaxBytes: bytes } } } });
    await ui.load();
    assert.deepEqual(ui.values(['stickerCollectMaxBytesMb', 'stickerCollectGifMaxBytesMb']), [shown, shown], `display of ${bytes}`);

    await elements.stickerCollectQualitySaveBtn.click();
    const [post] = ui.configPosts();
    assert.equal(ui.configPosts().length, 1);
    assert.equal(post.body.sticker.collect.maxBytes, bytes, `maxBytes ${bytes}`);
    assert.equal(post.body.sticker.collect.gifMaxBytes, bytes, `gifMaxBytes ${bytes}`);
    assert.doesNotMatch(elements.stickerCollectQualityMsg.textContent, /超范围项已自动收敛/, `bytes ${bytes} falsely reported as clamped`);
    assert.equal(elements.stickerCollectQualityMsg.className.includes('err'), false);
  }
});

test('P0010 editing a byte-exact sticker limit discards the exact cache', async () => {
  const load = async () => {
    const ui = createP10ConfigUi();
    ui.respondWith({ ok: true, config: { sticker: { collect: { maxBytes: 65537, gifMaxBytes: 65537 } } } });
    await ui.load();
    assert.equal(ui.elements.stickerCollectGifMaxBytesMb.value, '0.0625');
    return ui;
  };

  // Changing the value: the new number wins; the untouched static limit stays exact.
  let ui = await load();
  ui.elements.stickerCollectGifMaxBytesMb.value = '3';
  await ui.elements.stickerCollectQualitySaveBtn.click();
  assert.equal(ui.configPosts()[0].body.sticker.collect.gifMaxBytes, 3 * MiB);
  assert.equal(ui.configPosts()[0].body.sticker.collect.maxBytes, 65537);

  // Touching the field via its `input` listener without changing the text: the user now owns
  // the displayed '0.0625' (= 65536 bytes), so the cached 65537 must no longer be sent.
  ui = await load();
  assert.equal(typeof ui.elements.stickerCollectGifMaxBytesMb.input, 'function', 'input listener registered');
  ui.elements.stickerCollectGifMaxBytesMb.value = '0.0625';
  ui.elements.stickerCollectGifMaxBytesMb.input({ target: ui.elements.stickerCollectGifMaxBytesMb });
  await ui.elements.stickerCollectQualitySaveBtn.click();
  assert.equal(ui.configPosts()[0].body.sticker.collect.gifMaxBytes, 65536);
  assert.equal(ui.configPosts()[0].body.sticker.collect.maxBytes, 65537, 'other fields keep their exact value');
});

test('P0010 effective line frames sizes as a compression target with fallback retention, not a hard cap', async () => {
  const ui = createP10ConfigUi();
  ui.respondWith({ ok: true, config: { sticker: { collect: { maxEdge: 1280, maxBytes: 2 * MiB, gifMaxEdge: 480, gifMaxBytes: 5 * MiB } } } });
  await ui.load();
  const text = ui.elements.stickerCollectEffectiveLine.textContent;
  assert.match(text, /压缩目标/);
  assert.match(text, /压缩失败.*可能兜底保留超目标原图/);
  assert.doesNotMatch(text, /压缩至\s*≤/);
  assert.match(text, /1920px.*2MB.*720px.*5MB/, 'pass-through thresholds still rendered');

  // Verify 1.5x pass-through caps at 8K (7680px) for static and 4K (3840px) for GIF.
  ui.respondWith({ ok: true, config: { sticker: { collect: { maxEdge: 6000, maxBytes: 4 * MiB, gifMaxEdge: 3000, gifMaxBytes: 8 * MiB } } } });
  await ui.load();
  assert.match(ui.elements.stickerCollectEffectiveLine.textContent, /7680px.*4MB.*3840px.*8MB/);
});

test('P0010 in-flight reload during save neither fails the save nor overwrites freshly saved values', async () => {
  const source = fs.readFileSync(new URL('../public/views/studio-and-shared-ops.js', import.meta.url), 'utf8');
  const start = source.indexOf('(function initMediaAndArchiveSettingsUi()');
  const els = {};
  const doc = {
    readyState: 'loading',
    addEventListener() {},
    getElementById(id) {
      return els[id] ??= {
        value: '', textContent: '', className: '', disabled: false, checked: true,
        addEventListener(event, handler) { this[event] = handler; },
      };
    },
  };
  let getCount = 0;
  let resolvePost;
  let resolveOverlapGet;
  const raceWin = {};
  const raceApi = (url, method = 'GET', body) => {
    if (url === P10_STATUS_URL) return Promise.resolve({ ok: true, enabled: true, retentionDays: 30, count: 0, totalBytes: 0 });
    if (method === 'GET') {
      getCount += 1;
      if (getCount === 1) return Promise.resolve(p10GoodConfig());
      return new Promise((resolve) => { resolveOverlapGet = resolve; });
    }
    return new Promise((resolve) => { resolvePost = () => resolve({ ok: true, config: body }); });
  };
  runInNewContext(source.slice(start, source.indexOf('})();', start) + 5), { window: raceWin, document: doc, api: raceApi });
  await raceWin.loadMediaAndStickerQualityConfig();
  els.stickerCollectMaxBytesMb.value = '5';
  const savePromise = els.stickerCollectQualitySaveBtn.click();
  const overlapReload = raceWin.loadMediaAndStickerQualityConfig();
  resolvePost();
  await savePromise;
  assert.match(els.stickerCollectQualityMsg.textContent, /已保存/);
  assert.equal(els.stickerCollectMaxBytesMb.value, '5');
  assert.equal(els.stickerCollectQualitySaveBtn.disabled, false);
  // Resolving the older overlapping GET with stale 4 MiB must be ignored.
  resolveOverlapGet({ ok: true, config: { sticker: { collect: { maxBytes: 4 * MiB, gifMaxBytes: 65537 } } } });
  await overlapReload;
  assert.equal(els.stickerCollectMaxBytesMb.value, '5', 'stale reload must not clobber freshly saved 5MB');
});
