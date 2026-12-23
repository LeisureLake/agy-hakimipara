import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
  extractFirstVideoCandidateUrl,
  extractVideoFromSocialUrl,
  parseDirectVideoExtractCommand,
  parseWeiboUrlIdentifiers,
  sniffVideoContainer,
  validatePublicTargetUrl,
} from '../src/social-video-extractor.js';
import { handleExtractAndSendVideoRoute } from '../src/routes/social-v2-wechat-file.js';
import {
  evaluateScopedMcpAccess,
  resolveTurnReadOnlyPolicy,
  sniffWakePromptIntents,
} from '../src/v2-hybrid-speedup.js';
import { sniffExternalToolIntents } from '../src/external-chat-tools.js';
import { buildBuiltinMenuCatalogEntries } from '../src/extensions/menu-metadata.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createSnapshotAndNoticesRuntime } from '../src/bridge/social-v2-snapshot-and-notices.js';
import { createIncomingCommandAndChatHandler } from '../src/bridge/incoming-command-and-chat-handler.js';
import { isSendToolName } from '../src/bridge/bootstrap-fs-and-lock.js';
import { createDeliveryCursorManager } from '../src/bridge/delivery-cursors.js';
import { createMuxAndNoticeRuntime } from '../src/bridge/mux-and-notice-runtime.js';
import { createExtensionManager } from '../src/extensions-loader.js';
import { createExtensionScheduler } from '../src/extensions/scheduler.js';
import { compactModelMessage } from '../src/qq-model-view.js';
import { isGroupSessionKey, parsePlatformKey } from '../src/platform-key.js';

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function buildFakeMp4Buffer(label = 'mp4-video-payload') {
  // Valid ISO BMFF MP4 header: [size:24][ftyp][isom][00000200][isomiso2] + payload > 300 bytes
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x69, 0x73, 0x6f, 0x6d, // 'isom'
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
    0x69, 0x73, 0x6f, 0x32,
  ]);
  const body = Buffer.from(label.repeat(24), 'utf8');
  return Buffer.concat([header, body]);
}

const PUBLIC_DNS_LOOKUP = async (host) => {
  if (host.includes('evil-rebind')) {
    return [{ address: '10.0.0.8', family: 4 }];
  }
  return [{ address: '93.184.216.34', family: 4 }];
};

test('Social Video Extractor: URL parsing, container magic-byte sniffing, and SSRF hardening', async () => {
  assert.deepEqual(
    parseWeiboUrlIdentifiers('https://weibo.com/tv/show/1034:5112345678901234?from=old_pc_videoshow'),
    { fid: '1034:5112345678901234', statusId: '' },
  );
  assert.deepEqual(
    parseWeiboUrlIdentifiers('https://weibo.com/1888888888/ObCdEfGhI'),
    { fid: '', statusId: 'ObCdEfGhI' },
  );
  assert.deepEqual(
    parseWeiboUrlIdentifiers('https://m.weibo.cn/detail/5112345678909999'),
    { fid: '', statusId: '5112345678909999' },
  );
  assert.deepEqual(
    parseWeiboUrlIdentifiers('https://passport.weibo.com/visitor/visitor?entry=miniblog&a=enter&url=https%3A%2F%2Fweibo.com%2F1888888888%2FObCdEfGhI'),
    { fid: '', statusId: 'ObCdEfGhI' },
  );

  assert.equal(
    extractFirstVideoCandidateUrl('群友发了个打不开的视频 https://t.cn/A6mAbCdE，帮忙提取一下！'),
    'https://t.cn/A6mAbCdE',
  );
  assert.deepEqual(
    parseDirectVideoExtractCommand('.提取视频 https://weibo.com/1888888888/ObCdEfGhI'),
    { matched: true, url: 'https://weibo.com/1888888888/ObCdEfGhI' },
  );
  assert.deepEqual(
    parseDirectVideoExtractCommand('/解析视频', '[分享卡片 | 跳转: https://v.douyin.com/iRNBho6u/]'),
    { matched: true, url: 'https://v.douyin.com/iRNBho6u/' },
  );

  // Magic-byte sniffing: valid MP4 vs WebM vs HTML login wall
  const mp4 = buildFakeMp4Buffer('hello');
  assert.deepEqual(sniffVideoContainer(mp4), { format: 'mp4', ext: '.mp4', needsRemux: false });
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(32, 0x01)]);
  assert.deepEqual(sniffVideoContainer(webm), { format: 'webm', ext: '.webm', needsRemux: true });
  assert.equal(sniffVideoContainer(Buffer.from('<!DOCTYPE html><html><body>新浪微博登录</body></html>')), null);

  // SSRF blocks localhost, private IPv4/IPv6, metadata IP, non-standard ports, and DNS rebinding
  await assert.rejects(() => validatePublicTargetUrl('http://127.0.0.1/video.mp4', { lookupFn: PUBLIC_DNS_LOOKUP }), /安全拦截/);
  await assert.rejects(() => validatePublicTargetUrl('http://169.254.169.254/latest/meta-data', { lookupFn: PUBLIC_DNS_LOOKUP }), /安全拦截/);
  await assert.rejects(() => validatePublicTargetUrl('http://localhost/video.mp4', { lookupFn: PUBLIC_DNS_LOOKUP }), /安全拦截/);
  await assert.rejects(() => validatePublicTargetUrl('https://weibo.com:8443/tv/show/1034:1234567890', { lookupFn: PUBLIC_DNS_LOOKUP }), /安全拦截/);
  await assert.rejects(() => validatePublicTargetUrl('https://evil-rebind.example.com/v.mp4', { lookupFn: PUBLIC_DNS_LOOKUP }), /安全拦截/);

  // Redirect to private IP mid-hop must also be blocked
  const tmpDir = makeTempDir('hakimi-vid-ssrf-');
  try {
    await assert.rejects(
      () => extractVideoFromSocialUrl('https://t.cn/A6ssrfHop', {
        stateDir: tmpDir,
        allowYtDlpFallback: false,
        lookupFn: PUBLIC_DNS_LOOKUP,
        fetchFn: async (u) => {
          if (u === 'https://t.cn/A6ssrfHop') {
            return { statusCode: 302, headers: { location: 'http://192.168.1.10/admin.mp4' }, buffer: Buffer.alloc(0) };
          }
          throw new Error('should not reach private IP');
        },
      }),
      /安全拦截/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Social Video Extractor: pure Node extraction for Weibo (t.cn + visitor redirect + 1034 fid + SUB cookie + quality fallback), XHS, Douyin, Bilibili, X/Twitter, and og:video', async () => {
  const tmpDir = makeTempDir('hakimi-vid-platforms-');
  try {
    const sampleMp4 = buildFakeMp4Buffer('weibo-720p-stream');

    // 1) Weibo t.cn -> passport visitor redirect unwrap -> m.weibo.cn/statuses/show (reposted video) + cache hit
    let fetchCalls = 0;
    const weiboMockFetch = async (u) => {
      fetchCalls += 1;
      if (u === 'https://t.cn/A6weiboShort') {
        return {
          statusCode: 302,
          headers: {
            location: 'https://passport.weibo.com/visitor/visitor?entry=miniblog&a=enter&url=https%3A%2F%2Fweibo.com%2F1888888888%2FObCdEfGhI',
          },
          buffer: Buffer.alloc(0),
        };
      }
      if (u === 'https://m.weibo.cn/statuses/show?id=ObCdEfGhI') {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ok: 1,
            data: {
              text: '转发一条超萌哈基米视频',
              user: { screen_name: '测试博主' },
              retweeted_status: {
                raw_text: '小猫打滚实录 #猫咪#',
                user: { screen_name: '原博猫奴' },
                page_info: {
                  media_info: {
                    duration: 18,
                    mp4_720p_mp4: 'https://f.video.weibocdn.com/000abc_720p.mp4',
                  },
                },
              },
            },
          }),
        };
      }
      if (u === 'https://f.video.weibocdn.com/000abc_720p.mp4') {
        return { statusCode: 200, headers: { 'content-type': 'video/mp4' }, buffer: sampleMp4 };
      }
      throw new Error(`unexpected URL in weibo test 1: ${u}`);
    };

    const wb1 = await extractVideoFromSocialUrl('大家看这个微博打不开 https://t.cn/A6weiboShort', {
      stateDir: tmpDir,
      allowYtDlpFallback: false,
      lookupFn: PUBLIC_DNS_LOOKUP,
      fetchFn: weiboMockFetch,
    });
    assert.equal(wb1.ok, true);
    assert.equal(wb1.cached, false);
    assert.equal(wb1.platform, 'weibo');
    assert.equal(wb1.author, '原博猫奴');
    assert.match(wb1.title, /小猫打滚实录/);
    assert.equal(wb1.durationSec, 18);
    assert.ok(fs.existsSync(wb1.filePath));

    const callsBeforeCache = fetchCalls;
    const wb1Cached = await extractVideoFromSocialUrl('https://t.cn/A6weiboShort', {
      stateDir: tmpDir,
      allowYtDlpFallback: false,
      lookupFn: PUBLIC_DNS_LOOKUP,
      fetchFn: weiboMockFetch,
    });
    assert.equal(wb1Cached.cached, true);
    assert.equal(fetchCalls, callsBeforeCache, 'repeat call must hit local extracted-videos cache');

    // 2) Weibo t.cn HTML meta-refresh -> 1034 fid -> Sina Visitor SUB cookie + Component_Play_Playinfo + oversize stream fallback
    const wb2 = await extractVideoFromSocialUrl('https://t.cn/A6weiboTvFid', {
      stateDir: tmpDir,
      maxVideoBytes: 4096, // Force huge stream to fail over to smaller stream
      allowYtDlpFallback: false,
      lookupFn: PUBLIC_DNS_LOOKUP,
      fetchFn: async (u, opts) => {
        if (u === 'https://t.cn/A6weiboTvFid') {
          return {
            statusCode: 200,
            headers: { 'content-type': 'text/html' },
            body: '<html><head><meta http-equiv="refresh" content="0;url=https://weibo.com/tv/show/1034:5119998887776665"></head></html>',
          };
        }
        if (u === 'https://passport.weibo.com/visitor/genvisitor') {
          return {
            statusCode: 200,
            body: 'window.gen_callback && gen_callback({"retcode":20000000,"data":{"tid":"mock_tid_123"}});',
          };
        }
        if (u.startsWith('https://passport.weibo.com/visitor/visitor?a=incarnate')) {
          return {
            statusCode: 200,
            headers: { 'set-cookie': ['SUB=_2AkMockVisitorSub; Path=/; HttpOnly'] },
            body: 'window.cross_domain && cross_domain({"retcode":20000000,"data":{"sub":"_2AkMockVisitorSub"}});',
          };
        }
        if (u.startsWith('https://weibo.com/tv/api/component?page=')) {
          assert.match(String(opts?.headers?.Cookie || ''), /SUB=_2AkMockVisitorSub/);
          return {
            statusCode: 200,
            body: JSON.stringify({
              code: '100000',
              data: {
                Component_Play_Playinfo: {
                  title: '微博TV高清测试视频',
                  author: '微博视频号',
                  duration_time: 25,
                  urls: {
                    '高清 720P': '//f.video.weibocdn.com/oversize_720p.mp4',
                    '标清 480P': '//f.video.weibocdn.com/compact_480p.mp4',
                  },
                },
              },
            }),
          };
        }
        if (u === 'https://f.video.weibocdn.com/oversize_720p.mp4') {
          return { statusCode: 200, buffer: Buffer.alloc(8192, 0x41) }; // exceeds maxVideoBytes (4096)
        }
        if (u === 'https://f.video.weibocdn.com/compact_480p.mp4') {
          return { statusCode: 200, buffer: buildFakeMp4Buffer('wb-480p') };
        }
        throw new Error(`unexpected URL in weibo test 2: ${u}`);
      },
    });
    assert.equal(wb2.platform, 'weibo');
    assert.equal(wb2.title, '微博TV高清测试视频');
    assert.ok(wb2.sizeBytes < 4096);

    // 3) Xiaohongshu xhslink -> masterUrl
    const xhs = await extractVideoFromSocialUrl('http://xhslink.com/a/abc123XYZ', {
      stateDir: tmpDir,
      allowYtDlpFallback: false,
      lookupFn: PUBLIC_DNS_LOOKUP,
      fetchFn: async (u) => {
        if (u === 'http://xhslink.com/a/abc123XYZ') {
          return {
            statusCode: 200,
            body: '<html><head><meta property="og:title" content="小红书猫咪日常"/></head><script>window.__INITIAL_STATE__={"video":{"masterUrl":"https:\\u002F\\u002Fsns-video-bd.xhscdn.com\\u002Fstream\\u002Fxhs1.mp4"}}</script></html>',
          };
        }
        if (u === 'https://sns-video-bd.xhscdn.com/stream/xhs1.mp4') {
          return { statusCode: 200, buffer: buildFakeMp4Buffer('xhs-mp4') };
        }
        throw new Error(`unexpected XHS URL: ${u}`);
      },
    });
    assert.equal(xhs.platform, 'xiaohongshu');
    assert.equal(xhs.title, '小红书猫咪日常');

    // 4) Douyin v.douyin.com -> iesdouyin _ROUTER_DATA (/playwm/ -> /play/)
    const dy = await extractVideoFromSocialUrl('https://v.douyin.com/iRNBho6u/', {
      stateDir: tmpDir,
      allowYtDlpFallback: false,
      lookupFn: PUBLIC_DNS_LOOKUP,
      fetchFn: async (u) => {
        if (u === 'https://v.douyin.com/iRNBho6u/') {
          return { statusCode: 302, headers: { location: 'https://www.iesdouyin.com/share/video/7399887766554433221/' }, buffer: Buffer.alloc(0) };
        }
        if (u === 'https://www.iesdouyin.com/share/video/7399887766554433221/') {
          const routerJson = JSON.stringify({
            loaderData: {
              'video_(id)/page': {
                videoInfoRes: {
                  item_list: [{
                    desc: '抖音无水印猫咪视频',
                    author: { nickname: '抖音铲屎官' },
                    video: { play_addr: { url_list: ['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=v0200fg1'] } },
                  }],
                },
              },
            },
          });
          return { statusCode: 200, body: `<script>window._ROUTER_DATA = ${routerJson}</script>` };
        }
        if (u === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=v0200fg1') {
          return { statusCode: 200, buffer: buildFakeMp4Buffer('douyin-nowm') };
        }
        throw new Error(`unexpected Douyin URL: ${u}`);
      },
    });
    assert.equal(dy.platform, 'douyin');
    assert.equal(dy.title, '抖音无水印猫咪视频');
    assert.equal(dy.author, '抖音铲屎官');

    // 5) Bilibili b23.tv -> view + playurl
    const bili = await extractVideoFromSocialUrl('https://b23.tv/abcDEF1', {
      stateDir: tmpDir,
      allowYtDlpFallback: false,
      lookupFn: PUBLIC_DNS_LOOKUP,
      fetchFn: async (u) => {
        if (u === 'https://b23.tv/abcDEF1') {
          return { statusCode: 302, headers: { location: 'https://www.bilibili.com/video/BV1xx411c7mD' }, buffer: Buffer.alloc(0) };
        }
        if (u === 'https://www.bilibili.com/video/BV1xx411c7mD') {
          return { statusCode: 200, body: '<html>BV1xx411c7mD</html>' };
        }
        if (u.startsWith('https://api.bilibili.com/x/web-interface/view?bvid=BV1xx411c7mD')) {
          return { statusCode: 200, body: JSON.stringify({ code: 0, data: { bvid: 'BV1xx411c7mD', aid: 1001, cid: 2002, title: 'B站哈基米音乐', duration: 42, owner: { name: 'UP主阿猫' } } }) };
        }
        if (u.startsWith('https://api.bilibili.com/x/player/playurl?')) {
          return { statusCode: 200, body: JSON.stringify({ code: 0, data: { durl: [{ url: 'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/bili.mp4' }] } }) };
        }
        if (u === 'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/bili.mp4') {
          return { statusCode: 200, buffer: buildFakeMp4Buffer('bili-mp4') };
        }
        throw new Error(`unexpected Bili URL: ${u}`);
      },
    });
    assert.equal(bili.platform, 'bilibili');
    assert.equal(bili.title, 'B站哈基米音乐');

    // 6) X/Twitter status -> api.fxtwitter.com highest-bitrate MP4 variant
    const tw = await extractVideoFromSocialUrl('https://x.com/catlover/status/1870001112223334445', {
      stateDir: tmpDir,
      allowYtDlpFallback: false,
      lookupFn: PUBLIC_DNS_LOOKUP,
      fetchFn: async (u) => {
        if (u === 'https://api.fxtwitter.com/status/1870001112223334445') {
          return {
            statusCode: 200,
            body: JSON.stringify({
              tweet: {
                text: 'Cute kitten yawn',
                author: { name: 'Cat Lover' },
                media: {
                  videos: [{
                    duration: 9,
                    variants: [
                      { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/pl.m3u8' },
                      { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/med.mp4' },
                      { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/high.mp4' },
                    ],
                  }],
                },
              },
            }),
          };
        }
        if (u === 'https://video.twimg.com/high.mp4') {
          return { statusCode: 200, buffer: buildFakeMp4Buffer('twitter-high') };
        }
        throw new Error(`unexpected Twitter URL: ${u}`);
      },
    });
    assert.equal(tw.platform, 'twitter');
    assert.equal(tw.title, 'Cute kitten yawn');

    // 7) Reject HTML login wall masquerading as video stream
    await assert.rejects(
      () => extractVideoFromSocialUrl('https://example.com/fake-wall.mp4', {
        stateDir: tmpDir,
        allowYtDlpFallback: false,
        lookupFn: PUBLIC_DNS_LOOKUP,
        fetchFn: async () => ({
          statusCode: 200,
          headers: { 'content-type': 'text/html' },
          body: '<!DOCTYPE html><html><body>Login Required</body></html>',
        }),
      }),
      /非视频内容|未能从该链接提取/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Social Video Extractor: HTTP route /api/socialV2/extract-and-send-video (QQ + WeChat + sendToChat=false + throughSeq), Scoped MCP intent gate, and 0-Token .提取视频 command', async () => {
  const tmpDir = makeTempDir('hakimi-vid-route-');
  try {
    // 1) Scoped Read-Only MCP intent sniffing & gate unlocking
    const idleSniff = sniffWakePromptIntents({
      unreadMessages: [{ plain: '今天天气真不错呀', userId: '1001' }],
    });
    assert.equal(idleSniff.needsVideoExtract, false);
    const idlePolicy = resolveTurnReadOnlyPolicy({
      isGroup: true,
      isOwnerSession: false,
      fastPathEnabled: true,
      scopedReadOnlyMcp: 'auto',
      intentSniff: idleSniff,
    });
    const blockedGate = evaluateScopedMcpAccess({
      boundKey: 'qq:group:654321',
      requestedKey: 'qq:group:654321',
      toolName: '/api/socialV2/extract-and-send-video',
      turnPolicy: idlePolicy,
    });
    assert.equal(blockedGate.allowed, false);
    assert.equal(blockedGate.code, 'scoped_mcp_intent_locked');

    const weiboSniff = sniffWakePromptIntents({
      unreadMessages: [{ plain: '微博这个视频打不开，能提取发群里吗 https://t.cn/A6mTest99', userId: '1001' }],
    });
    assert.equal(weiboSniff.needsVideoExtract, true);
    assert.equal(weiboSniff.needsMemeCheck, false, 'video extract URL must not misfire suspectedMeme');
    const unlockedPolicy = resolveTurnReadOnlyPolicy({
      isGroup: true,
      isOwnerSession: false,
      fastPathEnabled: true,
      scopedReadOnlyMcp: 'auto',
      intentSniff: weiboSniff,
    });
    const allowedGate = evaluateScopedMcpAccess({
      boundKey: 'qq:group:654321',
      requestedKey: 'qq:group:654321',
      toolName: '/api/socialV2/extract-and-send-video',
      turnPolicy: unlockedPolicy,
    });
    assert.equal(allowedGate.allowed, true);

    // External chat provider tool intent sniffing & builtin menu catalog
    const extSniff = sniffExternalToolIntents('帮我提取这个微博视频 https://weibo.com/123456/ObCdEf', { hasBridgeSessionAuth: true });
    assert.ok(extSniff.matchedTools.has('qq_extract_and_send_video'));
    const builtinMenus = buildBuiltinMenuCatalogEntries({ socialV2: { tools: { sendExtractedVideo: true } } });
    assert.ok(builtinMenus.some((e) => e.id === 'builtin-video-extractor'));

    // 2) Route test: sendToChat=true (auto-mark read via throughSeq) & sendToChat=false (inspect-only)
    const sentVideos = [];
    const sentSummaries = [];
    const stConv = {
      unread: [{ seq: 1, plain: '发一下 https://weibo.com/1888888888/VidRoute1' }],
      recentMessages: [],
      lastUnreadSeq: 1,
      lastReadThroughSeq: 0,
      wakeConfig: { infinite: false, noActionCount: 1 },
    };
    const mockCtx = {
      STATE_DIR: tmpDir,
      currentMode: 'reserved2',
      cfg: { socialV2: { tools: { sendExtractedVideo: true } } },
      socialV2: { paused: false },
      state: { sessions: { 'qq:group:654321': 'sid-1' } },
      sendToolSucceededSessions: new Set(),
      markReadCalledKeys: new Set(),
      agentTokenOk: (_k, tok) => tok === 'tok-valid',
      v2SessionAllowed: () => true,
      v2ToolEnabled: (name) => name === 'sendExtractedVideo',
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      shouldAuditKey: () => true,
      hasKnownTokenFragment: () => false,
      getSocialV2State: () => stConv,
      saveSocialV2State: () => {},
      recordSentMessagesV2: (_k, arr) => sentSummaries.push(...arr),
      requestedReadThroughSeqV2: (_st, body) => Number(body.throughSeq) || 0,
      acknowledgeMessagesV2: (st, seq) => {
        const before = st.unread.length;
        st.unread = st.unread.filter((m) => m.seq > seq);
        st.lastReadThroughSeq = seq;
        return before - st.unread.length;
      },
      isSleepingConfigV2: () => false,
      preSleepWaitBlockedV2: () => false,
      ensureWakeableV2: () => {},
      cancelReplyCheckV2: () => {},
      sendExtractedVideoV2: async (k, fp, opts) => {
        sentVideos.push({ key: k, filePath: fp, opts });
        return { messageId: 'msg-vid-888' };
      },
      socialVideoLookupFn: PUBLIC_DNS_LOOKUP,
      socialVideoFetchFn: async (u) => {
        if (u === 'https://m.weibo.cn/statuses/show?id=VidRoute1') {
          return {
            statusCode: 200,
            body: JSON.stringify({
              data: {
                raw_text: '群聊直发微博视频测试',
                user: { screen_name: '阿橘' },
                page_info: { media_info: { duration: 12, mp4_720p_mp4: 'https://f.video.weibocdn.com/route1.mp4' } },
              },
            }),
          };
        }
        if (u === 'https://f.video.weibocdn.com/route1.mp4') {
          return { statusCode: 200, buffer: buildFakeMp4Buffer('route-mp4') };
        }
        throw new Error(`unexpected route fetch URL: ${u}`);
      },
      appendActivity: () => {},
      log: () => {},
    };

    const callRoute = async (payload) => {
      let respCode = 200;
      let respBody = null;
      const req = Object.assign(Readable.from([]), {
        method: 'POST',
        headers: { 'x-agent-token': 'tok-valid' },
      });
      const handled = await handleExtractAndSendVideoRoute(
        mockCtx,
        req,
        new URL('http://local.test/api/socialV2/extract-and-send-video'),
        {
          readBody: async () => payload,
          sendJson: (obj, code = 200) => { respBody = obj; respCode = code; },
          reserveGroupImageQuotaSync: () => ({ allowed: true, committed: false }),
        },
      );
      return { handled, respCode, respBody };
    };

    const inspectRes = await callRoute({
      key: 'qq:group:654321',
      url: 'https://weibo.com/1888888888/VidRoute1',
      sendToChat: false,
    });
    assert.equal(inspectRes.handled, true);
    assert.equal(inspectRes.respCode, 200);
    assert.equal(inspectRes.respBody.ok, true);
    assert.equal(inspectRes.respBody.sent, false);
    assert.equal(sentVideos.length, 0);
    assert.ok(fs.existsSync(inspectRes.respBody.filePath));

    const sendRes = await callRoute({
      key: 'qq:group:654321',
      url: 'https://weibo.com/1888888888/VidRoute1',
      caption: '帮你把微博视频提取出来啦',
      throughSeq: 1,
    });
    assert.equal(sendRes.respCode, 200);
    assert.equal(sendRes.respBody.ok, true);
    assert.equal(sendRes.respBody.sent, true);
    assert.equal(sendRes.respBody.messageId, 'msg-vid-888');
    assert.equal(sendRes.respBody.turnCompleted, true);
    assert.equal(sentVideos.length, 1);
    assert.equal(sentVideos[0].opts.caption, '帮你把微博视频提取出来啦');
    assert.equal(stConv.unread.length, 0);

    // 3) 0-Token quote-reply `.提取视频` command via incoming-command-and-chat-handler
    const zeroTokenVideos = [];
    const stZero = {
      recentMessages: [
        { seq: 1, messageId: '5001', sender: '群友甲', plain: 'https://weibo.com/1888888888/VidRoute1', text: 'https://weibo.com/1888888888/VidRoute1' },
      ],
      unread: [],
      lastUnreadSeq: 1,
      lastReadThroughSeq: 1,
    };
    const cfgZero = { ownerQQ: '99999', socialV2: { tools: { sendExtractedVideo: true } } };
    const handler = createIncomingCommandAndChatHandler({
      ROOT: tmpDir,
      STATE_DIR: tmpDir,
      MAX_MEDIA_COUNT: 4,
      MAX_MEDIA_STORE_PER_KEY: 50,
      getCfg: () => cfgZero,
      getState: () => ({ sessions: {}, sessionPolicies: {} }),
      getApi: () => ({}),
      getBot: () => null,
      getWechatBot: () => null,
      getCurrentMode: () => 'reserved2',
      getSocial: () => ({}),
      getSocialV2: () => ({ paused: false, conversations: new Map([['qq:group:654321', stZero]]) }),
      getSocialV2State: () => stZero,
      saveSocialV2State: () => {},
      getSelfUserId: () => '88888',
      getSelfDisplayName: () => '哈基米',
      wechatHealth: {},
      sessionTransportMap: new Map(),
      qqEntityIds: { groups: new Set(), friends: new Set() },
      wechatEntityIds: { groups: new Set(), friends: new Set() },
      messageMediaStore: new Map(),
      seenForwardIds: new Map(),
      pending: new Map(),
      factCheckAutoCooldown: new Map(),
      pendingFactCheckPrevCooldown: new Map(),
      pendingFactCheckByKey: new Map(),
      pendingIdiomByKey: new Map(),
      pendingWakeKeys: new Set(),
      repeatChain: { observe: () => ({ shouldRepeat: false }) },
      convKey: (kind, id) => `qq:${kind}:${id}`,
      matchesPlatformScopedList: () => true,
      modeAllowed: () => true,
      allowed: () => true,
      ignoredSender: () => false,
      isOwnerUser: () => false,
      isSessionAllowedInCurrentMode: () => true,
      resolveGroupMemberName: async (_gid, qq) => String(qq),
      resolveReplyInfo: async () => ({ sender: '群友甲', text: 'https://weibo.com/1888888888/VidRoute1', media: [], forwardIds: [] }),
      extractMediaFromSegments: () => [],
      readRoleState: () => ({}),
      sendToQQ: async () => true,
      sendExtractedVideoV2: async (k, fp, opts) => {
        zeroTokenVideos.push({ key: k, filePath: fp, opts });
        return { messageId: 'msg-zero-1' };
      },
      socialVideoLookupFn: PUBLIC_DNS_LOOKUP,
      socialVideoFetchFn: mockCtx.socialVideoFetchFn,
      lastSendSucceeded: () => true,
      recordSentMessagesV2: () => {},
      appendSocialV2Message: (_k, sender, text, plain) => {
        stZero.lastUnreadSeq += 1;
        const item = { seq: stZero.lastUnreadSeq, sender, text, plain };
        stZero.unread.push(item);
        return item;
      },
      feedSlangWindow: () => {},
      readThroughSeqV2: (st) => st.lastUnreadSeq,
      acknowledgeMessagesV2: (st, seq) => { st.unread = st.unread.filter((m) => m.seq > seq); return 1; },
      resolveSessionWakeOverrideV2: () => null,
      isGroupMutedNow: () => false,
      hasAtAllWithoutExplicitSelf: () => false,
      isDirectedWakeReason: () => false,
      extendPendingMessageMergeV2: () => false,
      evaluateWakeTriggerV2: () => { throw new Error('must NOT wake LLM on 0-token .提取视频'); },
      scheduleWakeV2: () => { throw new Error('must NOT scheduleWakeV2 on 0-token .提取视频'); },
      sanitizeDisplayName: (s) => String(s || '').trim(),
      sanitizeUntrustedText: (s) => String(s || ''),
      appendActivity: () => {},
      log: () => {},
    });

    await handler.handleIncoming('group', '654321', {
      post_type: 'message',
      message_type: 'group',
      group_id: 654321,
      user_id: 20002,
      self_id: 88888,
      message_id: 5002,
      raw_message: '[CQ:reply,id=5001].提取视频',
      message: [
        { type: 'reply', data: { id: '5001' } },
        { type: 'text', data: { text: '.提取视频' } },
      ],
      sender: { card: '群友乙', nickname: '群友乙' },
    }, cfgZero);

    assert.equal(zeroTokenVideos.length, 1, 'quote-reply .提取视频 must extract and send video with 0 LLM wake');
    assert.match(zeroTokenVideos[0].opts.caption, /weibo视频/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Issue #223: same tool events for live delivery and a reconnect snapshot.
const videoTool = 'mcp__onebot__qq_extract_and_send_video';
const previewResult = '{"ok":true,"sent":false,"filePath":"clip.mp4"}\n[外链视频已提取落盘] 请调用 read_file 观看。';
const replyText = '画面里有一列蓝色火车。';

function videoTurn(calls, text = replyText) {
  const records = [];
  const emit = (type, data) => records.push({ seq: records.length + 1, type, data: { turn: 1, ...data } });
  emit('turn/start');
  for (const [i, { name = videoTool, args, result, isError = false }] of calls.entries()) {
    const callId = String(i);
    emit('tool/call', { name, callId, arguments: args });
    emit('tool/result', { message: { source: { callId }, isError, content: [{ type: 'text', text: result }] } });
  }
  emit('assistant/message', { message: { content: [{ type: 'text', text }] } });
  emit('turn/end', { reason: { kind: 'completed' } });
  return records;
}

async function runVideoTurn(key, calls, text) {
  const sessionId = 'video-turn';
  const sent = [];
  const pendingSends = new Map();
  const pendingAtCall = [];
  const ackAfter = [];
  const st = { unread: [{ seq: 1, plain: '讲的什么？' }], recentMessages: [], sendTimes: [], wakeConfig: { infinite: true } };
  const noop = () => {};
  const mux = createMuxAndNoticeRuntime({
    getCfg: () => ({ socialV2: { fastPath: { enabled: true }, send: { burstEnabled: true }, wake: { preSleepWaitEnabled: false } } }),
    getState: () => ({ sessions: { [key]: sessionId } }), getApi: () => ({ emitLive: noop }),
    getCurrentMode: () => 'reserved2', getIsAgyBackend: () => true,
    defaultWakeConfigV2: () => ({ triggers: { atMention: true } }), isSocialEnabled: () => false,
    cancelReplyCheckV2: noop, scheduleReplyCheckV2: noop,
    getSocial: () => ({ silentTurns: new Map(), exitingSessions: new Set() }),
    getSocialV2: () => ({ conversations: new Map([[key, st]]) }), getSocialV2State: () => st,
    reverse: new Map([[sessionId, key]]), isCurrentSession: () => true, canonicalV2Key: k => k,
    v2TurnStartAt: new Map(), turnLeaseNoted: new Map(), collectors: new Map(), pending: new Map(),
    sendToolSucceededSessions: new Set(), pendingSendToolCalls: pendingSends, toolCallNames: new Map(),
    isSendToolName, appendToolLog: noop, sanitizeToolArgs: x => x, biliRuntime: { activeTurns: new Map() },
    recordSessionUsage: noop, markTurnStarted: noop, markTurnDelivered: noop, getSlangEntries: () => [],
    pendingWakeKeys: new Set([key]), markReadCalledKeys: new Set(), wakeConfigUpdatedKeys: new Set(),
    wakeConfigMissCount: new Map(), activeTurnReadOnlyLeases: new Map(), hostLookupUsedKeys: new Set(),
    disarmPendingWakeLease: noop, onOwnerProactiveTurnEndedV2: noop, replayPendingWakeReasonsV2: noop,
    readThroughSeqV2: () => 1, requestedReadThroughSeqV2: () => 1,
    acknowledgeMessagesV2: () => { ackAfter.push(sent.length); return 1; },
    ensureWakeableV2: noop, saveSocialV2State: noop, computeGapsV2: () => [], recordSentMessagesV2: noop,
    botPermissions: { evaluate: () => ({ allowed: true }), resetTurnCounters: noop },
    runtimeMetrics: { recordTurnOutcome: noop, recordV2FastTurn: noop },
    v2SessionAllowed: () => true, v2ToolEnabled: () => true, isTimerWakeReason: () => false,
    isSilentMarker: () => false, shouldAuditKey: () => false, shouldBlockSilentReply: () => false,
    hasKnownTokenFragment: () => false, isSleepingConfigV2: () => false, lastSendSucceeded: () => true,
    sendMessagesV2: async (_key, msgs) => { sent.push(...msgs); return [...msgs]; },
    sendToQQ: async (_key, msg) => { sent.push(msg); },
    appendActivity: noop, log: noop,
  });
  for (const event of videoTurn(calls, text)) {
    await mux.processMuxEnvelope({ payload: { type: 'session/event', sessionId, event } });
    if (event.type === 'tool/call') pendingAtCall.push(Boolean(pendingSends.get(sessionId)?.has(event.data.callId)));
  }
  return { sent, pendingAtCall, ackAfter };
}

const preview = { args: '{"sendToChat":false}', result: previewResult };
const sentVideo = { args: {}, result: '{"ok":true,"sent":true}' };

test('Issue #223: 仅观看不占用发送队列，群聊 <cat-reply> 正常交付', async () => {
  const turn = await runVideoTurn('qq:group:10001', [preview], `<cat-reply seq="1">${replyText}</cat-reply>`);
  assert.deepEqual(turn.sent, [replyText]);
  assert.deepEqual(turn.pendingAtCall, [false]);
  assert.deepEqual(turn.ackAfter, [1], '发出文字后才能按已回复收尾');
});

test('Issue #223: 私聊只看视频保留文字兜底，实际发送后不再重复回复', async () => {
  const key = 'qq:private:10002';
  const safe = 'mcp__onebot-safe__qq_extract_and_send_video';
  const view = { name: safe, args: { sendToChat: false }, result: '{"ok":true}' };
  assert.deepEqual(await runVideoTurn(key, [view]), { sent: [replyText], pendingAtCall: [false], ackAfter: [1] });
  assert.deepEqual((await runVideoTurn(key, [{ args: {}, result: previewResult }])).sent, [replyText]);
  assert.deepEqual((await runVideoTurn(key, [{ args: {}, result: '{"ok":true}' }])).sent, [replyText]);
  assert.deepEqual((await runVideoTurn(key, [{ args: {}, result: 'failed', isError: true }])).sent, [replyText]);
  assert.deepEqual(await runVideoTurn(key, [sentVideo, preview]), { sent: [], pendingAtCall: [true, false], ackAfter: [] });
});

test('Issue #223: 重连补发仅观看后的文字一次，保留真实发送的去重', async () => {
  const key = 'qq:private:10002';
  for (const [calls, expected] of [
    [[preview], [replyText]],
    [[{ args: { sendToChat: false }, result: '{"ok":true}' }], [replyText]],
    [[{ args: {}, result: previewResult }], [replyText]],
    [[{ args: {}, result: '{"ok":true}' }], [replyText]],
    [[{ args: {}, result: 'not JSON' }], [replyText]],
    [[{ args: {}, result: '{"ok":true,"sent":true}\nDone' }], []],
    [[{ args: { sendToChat: true }, result: '{"ok":false,"sent":true}' }], [replyText]],
    [[{ args: {}, result: '{"ok":true,"sent":true}', isError: true }], [replyText]],
    [[sentVideo], []],
    [[{ name: 'mcp__onebot__qq_reply', args: {}, result: 'ok' }, preview], []],
  ]) {
    const sent = [];
    const manager = createDeliveryCursorManager({
      stateDir: '.', reverse: new Map([['sid', key]]), isSendToolName,
      readJsonSafe: () => null, atomicWriteJson: () => {}, getCurrentMode: () => 'chat',
      isCurrentSession: () => true, mdToPlain: x => x, isSilentMarker: () => false,
      shouldBlockSilentReply: () => false, shouldAuditKey: () => false, appendActivity: () => {},
      sendToQQ: async (_key, msg) => { sent.push(msg); }, lastSendSucceeded: () => true,
    });
    manager.markTurnStarted('sid', 1, 1);
    const records = videoTurn(calls);
    await manager.replayCompletedTurns('sid', records);
    await manager.replayCompletedTurns('sid', records);
    assert.deepEqual(sent, expected, JSON.stringify(calls));
  }
});

test('Issue #205 Supplemental (@evencyan): recordUserMessage:false, >4 unseen extensionEvent snapshot preservation, and onTick recordToHistory', async () => {
  const tmpDir = makeTempDir('hakimi-205-supp-');
  const dbDir = path.join(tmpDir, 'state');
  const extDir = path.join(tmpDir, 'extensions');
  fs.mkdirSync(dbDir, { recursive: true });
  fs.mkdirSync(extDir, { recursive: true });

  const sqliteMemory = createSqliteMemoryEngine({ stateDir: dbDir, log: () => {} });
  try {
    const conversations = new Map();
    const getState = (key) => {
      if (!conversations.has(key)) {
        conversations.set(key, {
          recentMessages: [],
          unread: [],
          modelSeenSeqs: [],
          lastUnreadSeq: 0,
          lastReadThroughSeq: 0,
          lastDeliveredExtSeq: 0,
          wakeConfig: { infinite: true, triggers: {} },
        });
      }
      return conversations.get(key);
    };
    const cfgRef = {
      ownerQQ: '99999',
      allow: { private: ['99999'], groups: ['888001'] },
      extensions: { scheduler: { enabled: true, allowedExtensions: ['tick-ext'] } },
      socialV2: {
        context: { recentLimit: 100, wakeRecentLimit: 4, wakeUnreadLimit: 10 },
        memoryV2: { enabled: true },
      },
    };

    const rt = createSnapshotAndNoticesRuntime({
      getCfg: () => cfgRef,
      getCurrentMode: () => 'reserved2',
      getSocialV2: () => ({ paused: false, conversations }),
      getSelfUserId: () => '88888',
      getSelfDisplayName: () => '哈基米',
      sqliteMemory,
      parsePlatformKey,
      isGroupSessionKey,
      getSocialV2State: getState,
      saveSocialV2State: () => {},
      isOwnerQqSessionKey: (k) => k === 'qq:private:99999',
      onOwnerPrivateIncomingV2: () => {},
      onOwnerPrivateSentV2: () => {},
      recordSmartChimeReply: () => {},
      redactKnownTokensOnly: (s) => String(s ?? ''),
      sanitizeDisplayName: (s) => String(s ?? '').trim(),
      describeAge: () => '1s',
      compactModelMessage,
      v2ToolEnabled: () => true,
      suggestQuietMsV2: () => 3000,
      ownerContext: { isTargetKey: () => false, getActiveScopeId: () => '' },
      appendActivity: () => {},
      log: () => {},
    });

    // 1) Sandbox extension verifying recordUserMessage: false & onTick recordToHistory: true
    fs.writeFileSync(path.join(extDir, 'tick-ext.mjs'), `
export default {
  id: 'tick-ext',
  name: 'Tick & NoUserMsg Ext',
  version: '1.0.0',
  commands: {
    '/secretmove': () => ({
      handled: true,
      reply: '暗置卡牌成功',
      recordToHistory: true,
      recordUserMessage: false,
      historySummary: '[桌游裁判] 玩家完成了一次暗置行动',
    }),
  },
  hooks: {
    onTick() {
      return {
        deliveries: [{
          target: 'owner_private',
          text: '定时早报：今日日程已就绪',
          recordToHistory: true,
          historySummary: '[定时早报] 已向主人播报今日日程',
        }],
      };
    },
  },
};
`, 'utf8');

    const mgr = createExtensionManager({ extensionsDir: extDir, stateDir: dbDir, sandbox: true });
    await mgr.init();
    try {
      const cmdRes = await mgr.runCommand('/secretmove 狼人底牌', { sessionKey: 'qq:group:888001', kind: 'group', id: '888001', userId: '30001' });
      assert.equal(cmdRes.handled, true);
      assert.equal(cmdRes.recordToHistory, true);
      assert.equal(cmdRes.recordUserMessage, false);

      // Simulate handler writeExtensionHistory with includeUserMessage: cmdRes.recordUserMessage !== false (false)
      rt.recordExtensionHistoryV2('qq:group:888001', {
        userMessage: cmdRes.recordUserMessage !== false ? { sender: '阿喵', userId: '30001', text: '/secretmove 狼人底牌', plain: '/secretmove 狼人底牌' } : null,
        replies: [{ extensionId: cmdRes.extensionId, reply: cmdRes.reply, historySummary: cmdRes.historySummary }],
      });
      assert.equal(sqliteMemory.searchHistory({ scope: 'qq:group:888001', query: '狼人底牌', limit: 5 }).items.length, 0, 'recordUserMessage:false must keep secret user command out of SQLite');
      assert.equal(sqliteMemory.searchHistory({ scope: 'qq:group:888001', query: '暗置行动', limit: 5 }).items.length, 1, 'summary must still be recorded');

      // 2) >4 unseen extensionEvent entries (6 rounds) + 3 filler normal recent messages MUST ALL survive wakeRecentLimit=4 in buildWakeSnapshotV2!
      const gKey = 'qq:group:888001';
      for (let i = 1; i <= 6; i += 1) {
        rt.recordExtensionHistoryV2(gKey, {
          userMessage: null,
          replies: [{ extensionId: 'tick-ext', reply: `第${i}轮结算`, historySummary: `[扩展回合${i}] 结算完成` }],
        });
      }
      // Push 3 ordinary already-read messages after the extension events
      const stG = getState(gKey);
      for (let j = 1; j <= 3; j += 1) {
        stG.lastUnreadSeq += 1;
        stG.lastReadThroughSeq = stG.lastUnreadSeq;
        stG.recentMessages.push({
          seq: stG.lastUnreadSeq,
          sender: '路人',
          userId: '40001',
          text: `普通闲聊${j}`,
          plain: `普通闲聊${j}`,
          isSelf: false,
          time: Date.now(),
        });
      }
      // Now a new unread @ message arrives and wakes the AI
      const pushUnread = (text, messageId) => {
        stG.lastUnreadSeq += 1;
        const msg = { seq: stG.lastUnreadSeq, messageId, sender: '阿喵', userId: '30001', text, plain: text, isSelf: false, time: Date.now() };
        stG.unread.push(msg);
        stG.recentMessages.push(msg);
      };
      pushUnread('[@哈基米] 复盘一下刚才几轮游戏', 'm-wake');
      const snapPacket = rt.buildWakeSnapshotV2(gKey, { wakeReason: 'atMention' });
      const snapStr = JSON.stringify(snapPacket);
      for (let i = 1; i <= 6; i += 1) {
        assert.ok(snapStr.includes(`[扩展回合${i}] 结算完成`), `unseen extensionEvent #${i} must not be truncated by wakeRecentLimit=4`);
      }
      // Once acknowledged, lastDeliveredExtSeq advances so subsequent snapshots shrink back to wakeRecentLimit=4
      rt.acknowledgeMessagesV2(stG, stG.lastUnreadSeq);
      assert.equal(stG.lastDeliveredExtSeq, stG.lastReadThroughSeq);
      pushUnread('下一话题', 'm-wake-2');
      const snapAfterAck = JSON.stringify(rt.buildWakeSnapshotV2(gKey, { wakeReason: 'atMention' }));
      assert.ok(!snapAfterAck.includes('[扩展回合1] 结算完成'), 'already-acknowledged old extension events should age out normally');

      // 3) onTick scheduled delivery with recordToHistory: true & historySummary
      const scheduler = createExtensionScheduler({
        extensionManager: mgr,
        getCfg: () => cfgRef,
        getSocialV2: () => ({ paused: false }),
        isOwnerQqSessionKey: (k) => k === 'qq:private:99999',
        allowed: () => true,
        isSessionAllowedInCurrentMode: () => true,
        hasKnownTokenFragment: () => false,
        sendToQQ: async () => true,
        recordExtensionHistoryV2: (k, payload) => rt.recordExtensionHistoryV2(k, payload),
        appendActivity: () => {},
      });
      const sentCount = await scheduler.runTick();
      assert.equal(sentCount, 1);
      const ownerHits = sqliteMemory.searchHistory({ scope: 'qq:private:99999', query: '今日日程', limit: 5 });
      assert.ok(ownerHits.items.some((it) => it.text === '[定时早报] 已向主人播报今日日程'), 'onTick delivery with recordToHistory:true must persist historySummary');
    } finally {
      await mgr.close();
    }
  } finally {
    sqliteMemory.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
