import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  LOCAL_VIDEO_POLICY_DEFAULTS,
  lookupLocalVideoCacheByMessage,
  prepareLocalVideoWithCache,
  saveLocalVideoWatchNote,
} from '../src/native-media.js';
import { createWaitAndInspectRoutes } from '../src/routes/social-v2-wait-and-inspect.js';
import { hasExplicitLocalVideoWatchIntent, hasLocalVideoInMessages } from '../src/v2-hybrid-speedup.js';
import { resolveFfmpeg } from '../src/voice-core.js';

// 1) 本地视频明确指向性意图门控测试
{
  assert.equal(
    hasLocalVideoInMessages([{ plain: '[视频]', media: [{ kind: 'video', file: 'a.mp4' }] }], []),
    true,
    '应识别未读消息中的本地视频',
  );

  // 群友互发本地视频闲聊，未 @ 或点名猫猫 -> 绝不引导看片
  assert.equal(
    hasExplicitLocalVideoWatchIntent({
      unreadMessages: [
        { plain: '[视频]', media: [{ kind: 'video', file: 'cat.mp4' }] },
        { plain: '哈哈哈哈笑死我了' },
      ],
      wakeReason: 'probability',
      isPrivate: false,
      isOwner: false,
      directedWake: false,
      selfNames: ['氖基米'],
    }),
    false,
    '群友随手互发本地视频未指向猫猫时不应触发看片引导',
  );

  // 群友 @猫猫 看视频 -> 放行
  assert.equal(
    hasExplicitLocalVideoWatchIntent({
      unreadMessages: [
        { plain: '[@氖基米] 帮我看看这个视频好笑不 [视频]', media: [{ kind: 'video', file: 'cat.mp4' }] },
      ],
      wakeReason: 'at',
      isPrivate: false,
      isOwner: false,
      directedWake: true,
      selfNames: ['氖基米'],
    }),
    true,
    '群友 @猫猫 看本地视频时应放行',
  );

  // 群友先发视频，下一条点名总结 -> 放行
  assert.equal(
    hasExplicitLocalVideoWatchIntent({
      unreadMessages: [{ plain: '氖基米帮我总结一下上面那个视频讲了啥' }],
      recentMessages: [{ plain: '[视频]', media: [{ kind: 'video', file: 'cat.mp4' }] }],
      wakeReason: 'name',
      isPrivate: false,
      isOwner: false,
      directedWake: true,
      selfNames: ['氖基米'],
    }),
    true,
    '群友点名要求总结刚发出的本地视频时应放行',
  );

  // 私聊 / 主人发本地视频 -> 放行
  assert.equal(
    hasExplicitLocalVideoWatchIntent({
      unreadMessages: [{ plain: '[视频]', media: [{ kind: 'video', file: 'owner.mp4' }] }],
      wakeReason: 'private',
      isPrivate: true,
      isOwner: true,
      directedWake: true,
      selfNames: ['氖基米'],
    }),
    true,
    '私聊或主人发本地视频时应放行',
  );
}

// 2) 1 天本地视频缓存 + 3 天看片笔记缓存 + 跨消息去重 + 分级时长权限（群友 10m / 主人 30m / 头尾拼接与升级）
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-local-vid-v448-test-'));
const stateDir = path.join(tmpRoot, 'state');
const cacheDir = path.join(stateDir, 'media-cache');
fs.mkdirSync(cacheDir, { recursive: true });

try {
  let sampleMp4 = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom'),
    Buffer.from([0x00, 0x00, 0x02, 0x00]),
    Buffer.from('isommp41'),
    Buffer.alloc(2048, 0x00),
  ]);
  const candidateFfmpeg = resolveFfmpeg();
  const liveFfmpeg = (candidateFfmpeg && spawnSync(candidateFfmpeg, ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0)
    ? candidateFfmpeg
    : '';
  if (liveFfmpeg) {
    const genPath = path.join(tmpRoot, 'fixture.mp4');
    execFileSync(liveFfmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=green:s=160x90:d=10:r=8',
      '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono',
      '-t', '10',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '32k',
      '-movflags', '+faststart',
      genPath,
    ], { windowsHide: true });
    sampleMp4 = fs.readFileSync(genPath);
  }

  let fakeNow = Date.now();

  // A) 首次原生观看（4 分钟视频，群友身份 -> full，<=28MB 零转码直存，1 天视频缓存 + 3 天笔记缓存）
  const first = await prepareLocalVideoWithCache({
    buffer: sampleMp4,
    stateDir,
    cacheDir,
    sessionKey: 'qq:group:100',
    messageId: 'msg-1',
    isOwner: false,
    durationSec: 240,
    nowMs: fakeNow,
  });
  assert.equal(first.ok, true);
  assert.equal(first.mode, 'native');
  assert.equal(first.clipMode, 'full');
  assert.equal(first.transcoded, false, '完整模式下 <=28MB MP4 应零转码直存');
  assert.equal(first.alreadyWatched, false);
  assert.ok(first.filePath && fs.existsSync(first.filePath), '首次应写入本地 mp4 缓存');
  assert.match(path.basename(first.filePath), /^vid_[0-9a-f]{16}\.mp4$/i);

  // 验证 guard-hook 放行 vid_*.mp4 且拒绝读取 state/local-video-cache.json
  const guardHookPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..', 'cat-workspace', '.agents', 'plugins', 'qq-cat-runtime', 'guard-hook.mjs',
  );
  const guardEnv = { ...process.env, QQ_CAT_DATA_DIR: tmpRoot };
  const allowOut = JSON.parse(
    execFileSync(process.execPath, [guardHookPath], {
      env: guardEnv,
      input: JSON.stringify({ tool_name: 'read_file', tool_input: { Path: first.filePath } }),
      encoding: 'utf8',
    }),
  );
  assert.equal(allowOut.decision, 'allow', 'guard-hook 必须免弹窗放行 media-cache 下的 vid_*.mp4');

  const denyOut = JSON.parse(
    execFileSync(process.execPath, [guardHookPath], {
      env: guardEnv,
      input: JSON.stringify({ tool_name: 'read_file', tool_input: { Path: path.join(stateDir, 'local-video-cache.json') } }),
      encoding: 'utf8',
    }),
  );
  assert.equal(denyOut.decision, 'deny', 'guard-hook 必须拒绝读取 state 下的 local-video-cache.json');

  // B) 通过路由 POST /api/images/video-note 保存 3 天看片笔记
  let fetchCount = 0;
  let lastFetchMaxBytes = 0;
  const routes = createWaitAndInspectRoutes({
    STATE_DIR: stateDir,
    now: () => fakeNow,
    currentMode: 'reserved2',
    cfg: { socialV2: { tools: { getImages: true } } },
    canonicalV2Key: (k) => k,
    agentTokenOk: (_k, tok) => tok === 'group-tok' || tok === 'owner-tok',
    isOwnerAgentToken: (tok) => tok === 'owner-tok',
    isOwnerChatSessionKey: (k) => k === 'qq:private:1',
    modeAllowed: () => true,
    v2ToolEnabled: () => true,
    findMessageMedia: () => [{ kind: 'video', file: 'demo.mp4' }],
    fetchOneBotAvBuffer: async (_item, opts) => {
      fetchCount += 1;
      lastFetchMaxBytes = opts?.maxBytes || 0;
      return { buffer: sampleMp4 };
    },
    log: () => {},
  });

  let noteResp = null;
  await routes(
    { method: 'POST', headers: { 'x-agent-token': 'group-tok' } },
    null,
    new URL('http://localhost/api/images/video-note'),
    {
      readBody: async () => ({
        key: 'qq:group:100',
        messageId: 'msg-1',
        note: '绿色测试片段，猫猫已看完并记住核心梗点。',
      }),
      sendJson: (data) => { noteResp = data; },
    },
  );
  assert.equal(noteResp?.ok, true);
  assert.match(noteResp?.watchNote, /猫猫已看完并记住核心梗点/);

  // C) 2 小时后通过路由再次拉取同一消息 -> 零 OneBot 拉流命中 3 天看片笔记缓存，不返回 filePath
  fakeNow += 2 * 3600 * 1000;
  const hitByMsg = lookupLocalVideoCacheByMessage({
    stateDir,
    sessionKey: 'qq:group:100',
    messageId: 'msg-1',
    isOwner: false,
    forceRewatch: false,
    nowMs: fakeNow,
  });
  assert.equal(hitByMsg?.[0]?.alreadyWatched, true);
  assert.equal(hitByMsg?.[0]?.mode, 'cached-watched');
  assert.equal(hitByMsg?.[0]?.filePath, undefined);
  assert.match(hitByMsg?.[0]?.watchNote, /猫猫已看完并记住核心梗点/);

  let routeSecondResp = null;
  await routes(
    { method: 'GET', headers: { 'x-agent-token': 'group-tok' } },
    null,
    new URL('http://localhost/api/images/video?key=qq:group:100&messageId=msg-1'),
    {
      readBody: async () => ({}),
      sendJson: (data) => { routeSecondResp = data; },
    },
  );
  assert.equal(routeSecondResp?.ok, true);
  assert.equal(routeSecondResp?.videos?.[0]?.alreadyWatched, true);
  assert.equal(routeSecondResp?.videos?.[0]?.filePath, undefined);
  assert.equal(fetchCount, 0, '命中 3 天看片缓存时不应触发 OneBot 拉流');

  // D) 另一个群/另一条消息发了同一个视频（内容相同）-> 跨消息内容哈希去重，直接命中 3 天笔记且不返回 filePath
  const crossMsg = await prepareLocalVideoWithCache({
    buffer: sampleMp4,
    stateDir,
    cacheDir,
    sessionKey: 'qq:group:200',
    messageId: 'msg-999',
    isOwner: false,
    nowMs: fakeNow,
  });
  assert.equal(crossMsg.alreadyWatched, true);
  assert.equal(crossMsg.mode, 'cached-watched');
  assert.equal(crossMsg.filePath, undefined);
  assert.match(crossMsg.watchNote, /猫猫已看完并记住核心梗点/);

  // E) 1 天内显式 forceRewatch=true -> 零拉流复用 1 天本地缓存文件
  const rewatchWithin1d = lookupLocalVideoCacheByMessage({
    stateDir,
    sessionKey: 'qq:group:100',
    messageId: 'msg-1',
    isOwner: false,
    forceRewatch: true,
    nowMs: fakeNow,
  });
  assert.equal(rewatchWithin1d?.[0]?.cached, true);
  assert.equal(rewatchWithin1d?.[0]?.rewatching, true);
  assert.equal(rewatchWithin1d?.[0]?.filePath, first.filePath);

  // F) 26 小时后（超过 1 天视频缓存，未超 3 天笔记缓存）-> 本地视频文件被自动清理，但 3 天笔记仍在
  fakeNow += 25 * 3600 * 1000;
  const after1d = lookupLocalVideoCacheByMessage({
    stateDir,
    sessionKey: 'qq:group:100',
    messageId: 'msg-1',
    isOwner: false,
    forceRewatch: false,
    nowMs: fakeNow,
  });
  assert.equal(fs.existsSync(first.filePath), false, '超过 1 天后本地视频文件应自动清理释放空间');
  assert.equal(after1d?.[0]?.alreadyWatched, true, '1~3 天内仍应命中 3 天看片笔记去重缓存');
  assert.equal(after1d?.[0]?.fileCached, false);
  assert.equal(after1d?.[0]?.filePath, undefined);
  assert.match(after1d?.[0]?.watchNote, /猫猫已看完并记住核心梗点/);

  // G) 超过 3 天后（+74h）-> 整条缓存过期，重新落盘观看
  fakeNow += 74 * 3600 * 1000;
  const after3dMiss = lookupLocalVideoCacheByMessage({
    stateDir,
    sessionKey: 'qq:group:100',
    messageId: 'msg-1',
    isOwner: false,
    forceRewatch: false,
    nowMs: fakeNow,
  });
  assert.equal(after3dMiss, null, '超过 3 天后缓存应彻底过期');
  const after3d = await prepareLocalVideoWithCache({
    buffer: sampleMp4,
    stateDir,
    cacheDir,
    sessionKey: 'qq:group:100',
    messageId: 'msg-1',
    isOwner: false,
    durationSec: 240,
    nowMs: fakeNow,
  });
  assert.equal(after3d.alreadyWatched, false);
  assert.ok(after3d.filePath && fs.existsSync(after3d.filePath));

  // H) 验证路由原片拉取上限按群友 90MB / 主人 120MB 透传
  await routes(
    { method: 'GET', headers: { 'x-agent-token': 'owner-tok' } },
    null,
    new URL('http://localhost/api/images/video?key=qq:private:1&messageId=msg-owner-new'),
    {
      readBody: async () => ({}),
      sendJson: () => {},
    },
  );
  assert.equal(lastFetchMaxBytes, LOCAL_VIDEO_POLICY_DEFAULTS.ownerRawMaxBytes, '主人拉取上限应为 120MB');

  // I) 分级时长权限与真实 FFmpeg 头尾拼接及主人升级测试
  const vidBufA = Buffer.concat([sampleMp4, Buffer.from('A1')]);
  const vidBufB = Buffer.concat([sampleMp4, Buffer.from('B2')]);
  const group10m = await prepareLocalVideoWithCache({
    buffer: vidBufA,
    stateDir,
    cacheDir,
    sessionKey: 'qq:group:100',
    messageId: 'msg-10m',
    isOwner: false,
    durationSec: 600,
    nowMs: fakeNow,
  });
  assert.equal(group10m.ok, true);
  assert.equal(group10m.clipMode, 'full', '群友点播 10 分钟（含）以内应完整直看');
  assert.equal(group10m.fullLimitSec, 600);

  const owner25m = await prepareLocalVideoWithCache({
    buffer: vidBufB,
    stateDir,
    cacheDir,
    sessionKey: 'qq:private:1',
    messageId: 'msg-25m',
    isOwner: true,
    durationSec: 1500,
    nowMs: fakeNow,
  });
  assert.equal(owner25m.ok, true);
  assert.equal(owner25m.clipMode, 'full', '主人点播 25 分钟（<=30 分钟）应完整直看');
  assert.equal(owner25m.fullLimitSec, 1800);

  if (liveFfmpeg) {
    const longBuf1 = Buffer.concat([sampleMp4, Buffer.from('LONG01')]);
    const scaleOpts = { groupFullMaxSec: 6, ownerFullMaxSec: 15, groupHeadTailSec: 3, ownerHeadTailSec: 4 };
    const groupLong = await prepareLocalVideoWithCache({
      buffer: longBuf1,
      stateDir,
      cacheDir,
      sessionKey: 'qq:group:100',
      messageId: 'msg-long-1',
      isOwner: false,
      durationSec: 10,
      nowMs: fakeNow,
      ...scaleOpts,
    });
    assert.equal(groupLong.ok, true);
    assert.equal(groupLong.clipMode, 'head-tail-5m', '群友点播超限视频应自动拼接头尾各5分钟档');
    assert.equal(groupLong.headSec, 3);
    assert.equal(groupLong.tailStartSec, 7);
    assert.ok(groupLong.filePath && fs.existsSync(groupLong.filePath));

    // 主人点播同一个视频（在主人完整限额内）-> 自动升级为完整版
    const ownerFull = await prepareLocalVideoWithCache({
      buffer: longBuf1,
      stateDir,
      cacheDir,
      sessionKey: 'qq:private:1',
      messageId: 'msg-long-1-owner',
      isOwner: true,
      durationSec: 10,
      nowMs: fakeNow,
      ...scaleOpts,
    });
    assert.equal(ownerFull.ok, true);
    assert.equal(ownerFull.clipMode, 'full', '主人点播限额内视频应从头尾版升级为完整版');
    assert.ok(ownerFull.filePath && fs.existsSync(ownerFull.filePath));

    // 群友再聊同一个视频 -> 主人已看过完整版，直接命中缓存免重看
    const groupAfterOwner = await prepareLocalVideoWithCache({
      buffer: longBuf1,
      stateDir,
      cacheDir,
      sessionKey: 'qq:group:100',
      messageId: 'msg-long-1-again',
      isOwner: false,
      durationSec: 10,
      nowMs: fakeNow,
      ...scaleOpts,
    });
    assert.equal(groupAfterOwner.alreadyWatched, true);
    assert.equal(groupAfterOwner.clipMode, 'full');
    assert.equal(groupAfterOwner.filePath, undefined);

    // 群友先点播超长视频（head-tail-5m）-> 主人再点播超 30m 上限视频自动升级为 head-tail-15m
    const longBuf2 = Buffer.concat([sampleMp4, Buffer.from('LONG02')]);
    const overScaleOpts = { groupFullMaxSec: 4, ownerFullMaxSec: 8, groupHeadTailSec: 2, ownerHeadTailSec: 4 };
    const groupOver = await prepareLocalVideoWithCache({
      buffer: longBuf2,
      stateDir,
      cacheDir,
      sessionKey: 'qq:group:100',
      messageId: 'msg-long-2',
      isOwner: false,
      durationSec: 10,
      nowMs: fakeNow,
      ...overScaleOpts,
    });
    assert.equal(groupOver.clipMode, 'head-tail-5m');
    assert.equal(groupOver.headSec, 2);
    assert.equal(groupOver.tailStartSec, 8);

    const ownerOverLimit = await prepareLocalVideoWithCache({
      buffer: longBuf2,
      stateDir,
      cacheDir,
      sessionKey: 'qq:private:1',
      messageId: 'msg-long-2-owner',
      isOwner: true,
      durationSec: 10,
      nowMs: fakeNow,
      ...overScaleOpts,
    });
    assert.equal(ownerOverLimit.ok, true);
    assert.equal(ownerOverLimit.clipMode, 'head-tail-15m', '主人点播超 30 分钟上限视频应升级拼接头尾各 15 分钟');
    assert.equal(ownerOverLimit.headSec, 4);
    assert.equal(ownerOverLimit.tailStartSec, 6);

    // 群友再聊同一个超长视频 -> 命中主人更长的 head-tail-15m 缓存，免重看
    const groupAfterOwner15m = await prepareLocalVideoWithCache({
      buffer: longBuf2,
      stateDir,
      cacheDir,
      sessionKey: 'qq:group:100',
      messageId: 'msg-long-2-again',
      isOwner: false,
      durationSec: 10,
      nowMs: fakeNow,
      ...overScaleOpts,
    });
    assert.equal(groupAfterOwner15m.alreadyWatched, true);
    assert.equal(groupAfterOwner15m.clipMode, 'head-tail-15m');
    assert.equal(groupAfterOwner15m.filePath, undefined);

    // 额外验证 saveLocalVideoWatchNote 按 videoKey 写入
    const savedByKey = saveLocalVideoWatchNote({
      stateDir,
      sessionKey: 'qq:private:1',
      videoKey: ownerOverLimit.videoKey,
      note: '超长视频头尾15分钟看片笔记测试。',
      nowMs: fakeNow,
    });
    assert.equal(savedByKey.ok, true);
    assert.match(savedByKey.watchNote, /头尾15分钟/);
  }

  console.log('ALL LOCAL NATIVE VIDEO (v4.4.8) TESTS PASSED!');
} finally {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
}
