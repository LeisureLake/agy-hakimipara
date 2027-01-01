import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGeneratedImageArchive, resolveCodexReferenceBuffers } from '../src/generated-image-archive.js';
import { createMediaPipeline, getImageDimensions } from '../src/bridge/media-pipeline.js';
import { createSocialV2MediaRoutes } from '../src/routes/social-v2-media.js';
import { createWaitAndInspectRoutes } from '../src/routes/social-v2-wait-and-inspect.js';
import { createSocialV2WakeAndWaitRoutes } from '../src/routes/social-v2-wake-and-wait.js';
import { compressImageForSticker } from '../src/media-normalize.js';
import { resolveFfmpeg } from '../src/voice-core.js';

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
  assert.match(normalizeSrc, /gifMaxEdge > 360 \? \[\{ edge: gifMaxEdge, fps: 14, colors: 128 \}\] : \[\]/);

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
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
