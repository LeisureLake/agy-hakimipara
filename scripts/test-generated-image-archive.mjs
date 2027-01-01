import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGeneratedImageArchive } from '../src/generated-image-archive.js';
import { createMediaPipeline } from '../src/bridge/media-pipeline.js';
import { createSocialV2MediaRoutes } from '../src/routes/social-v2-media.js';
import { createSocialV2WakeAndWaitRoutes } from '../src/routes/social-v2-wake-and-wait.js';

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

test('generated image archive: 30-day retention, session isolation, restart reload, pruning & CLI', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-genimg-archive-test-'));
  const stateDir = path.join(tmpDir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  try {
    const liveCfg = { socialV2: { media: {} } };
    const archive = createGeneratedImageArchive({ stateDir, getCfg: () => liveCfg });
    const DAY = 24 * 60 * 60 * 1000;
    const now = Date.parse('2027-01-31T08:00:00Z');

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
    const oldTmpDate = new Date(now - 2 * 60 * 60 * 1000);
    fs.utimesSync(staleTmp, oldTmpDate, oldTmpDate);

    const pruneRes = archive.pruneExpired({ nowMs: now, force: true });
    assert.equal(pruneRes.removed, 1);
    assert.equal(pruneRes.removedOrphans, 1);
    assert.equal(pruneRes.remaining, 3);
    assert.equal(fs.existsSync(path.join(archive.archiveDir, mDay31.archiveFile)), false);
    assert.equal(fs.existsSync(orphanOld), false);
    assert.equal(fs.existsSync(staleTmp), false);
    assert.equal(fs.existsSync(path.join(archive.archiveDir, mDay29.archiveFile)), true);

    // Config override via CLI --prune --json + cross-process disk reload
    const cfgPath = path.join(tmpDir, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ socialV2: { media: { generatedImageArchive: { retentionDays: 7 } } } }));
    const realOld = archive.record({
      key: 'qq:private:100000001',
      messageId: '-9990001',
      buffer: PNG_1X1,
      mimeType: 'image/png',
      nowMs: Date.now() - 10 * DAY,
    });
    assert.ok(fs.existsSync(path.join(archive.archiveDir, realOld.archiveFile)));
    const cliOut = execFileSync(process.execPath, [
      path.resolve('src/generated-image-archive.js'),
      '--prune',
      '--state-dir', stateDir,
      '--config', cfgPath,
      '--json',
    ], { encoding: 'utf8' });
    const cliJson = JSON.parse(cliOut.trim());
    assert.equal(cliJson.retentionDays, 7);
    assert.equal(cliJson.removed, 1);
    assert.equal(fs.existsSync(path.join(archive.archiveDir, realOld.archiveFile)), false);
    assert.equal(restartedArchive.findMedia('qq:private:100000001', '-9990001').length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('codex-generate-image cancels blind draw and rolls back quota when referenced message has no image', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-genimg-route-test-'));
  try {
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

    // Agent calls must be rejected with 403
    let st = 0;
    let payload = null;
    await mediaRoutes(
      { method: 'GET', headers: { 'x-agent-token': 't' } },
      {},
      new URL('http://127.0.0.1/api/socialV2/generated-image-archive/status'),
      { readBody: async () => ({}), sendJson: (p, s = 200) => { payload = p; st = s; } },
    );
    assert.equal(st, 403);

    // Console admin status & prune succeed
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

    // POST /api/socialV2/config validates & clamps media + generatedImageArchive + sticker.collect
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
            maxBytes: 99 * 1024 * 1024, // clamped to 20MB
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
    // Sibling sticker.collect fields preserved
    assert.equal(cfg.socialV2.sticker.collect.enabled, true);

    // WebUI partial & tab wiring checks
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
