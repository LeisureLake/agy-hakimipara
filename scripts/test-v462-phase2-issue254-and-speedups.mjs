/**
 * v4.6.2 二期全量回归测试：#254 sing-cover v1.0.4 鉴权与受控发声闭环、主仓 8 项深水区 Bug、
 * route-guards / manifest-utils 去屎山重构与第二阶段 7 项响应提速验证
 * (scripts/test-v462-phase2-issue254-and-speedups.mjs)
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createExtensionVoiceDeliveryTicket,
  detectSafeAudioExtension,
  evaluateAgentPostBodyScope,
  handleExtDeliverVoiceRoute,
  verifyAgentRouteAuth,
  verifyExtensionVoiceDeliveryTicket,
} from '../src/routes/route-guards.js';
import {
  ALLOWED_HOOK_NAMES,
  extractAllowedExtensionHooks,
} from '../src/extensions/manifest-utils.js';
import { createSandboxedPluginHost } from '../src/plugin-host.js';
import { createMusicRoutes } from '../src/routes/music.js';
import { createNcmTogetherRoutes } from '../src/routes/ncm-together.js';
import { AgyApiClient } from '../src/agy-client.js';
import { OneBotClient } from '../src/onebot-client.js';
import {
  PERSISTED_CONV_BASELINE_CACHE,
  bindTrajectoryBaselineStateDir,
  hydrateTrajectoryBaselinesFromDisk,
  lookupCachedTrajectoryBaseline,
  rememberTrajectoryBaseline,
  forgetTrajectoryBaseline,
} from '../src/client-ls/transcript-and-trajectory.js';

test('overlapping trajectory flushes isolate directories and persist invalidation', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baseline-dirs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = path.join(root, 'a'), b = path.join(root, 'b');
  const read = dir => JSON.parse(fs.readFileSync(path.join(dir, 'client-ls-traj-baselines.json'), 'utf8')).items;
  rememberTrajectoryBaseline('ls', 'same', 12, a);
  rememberTrajectoryBaseline('ls', 'same', 34, b);
  assert.equal(lookupCachedTrajectoryBaseline('ls', 'same', Date.now(), a), 12);
  await new Promise(resolve => setTimeout(resolve, 320));
  assert.equal(read(a).same.rawLen, 12);
  assert.equal(read(b).same.rawLen, 34);
  forgetTrajectoryBaseline('ls', 'same', a);
  await new Promise(resolve => setTimeout(resolve, 320));
  assert.deepEqual(read(a), {});
  assert.equal(read(b).same.rawLen, 34);
});
import { createVoiceAndMusicRuntime } from '../src/bridge/voice-and-music-runtime.js';
import { canonicalPlatformSessionKey } from '../src/platform-key.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function buildMinimalWavBuffer() {
  const buf = Buffer.alloc(60);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(52, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(16, 40);
  return buf;
}

test('1. #254 宿主受控语音投递闭环 (ext-deliver-voice)：HMAC 一次性票据、防跨会话伪造、防重放、静默模式与群配额 7 层门禁全校验', async () => {
  const hmacSeed = Buffer.alloc(32, 7);
  const wavB64 = buildMinimalWavBuffer().toString('base64');
  assert.equal(detectSafeAudioExtension(buildMinimalWavBuffer()), '.wav');
  assert.equal(detectSafeAudioExtension(Buffer.from('not-an-audio-file-at-all')), '');

  const sentVoices = [];
  let silentMode = false;
  let permAllowed = true;
  const mockCtx = {
    extDeliveryHmacKey: hmacSeed,
    currentMode: 'reserved2',
    socialV2: { paused: false },
    cfg: { socialV2: { enabled: true } },
    canonicalV2Key: canonicalPlatformSessionKey,
    voiceCfg: () => ({ enabled: true, maxBytes: 4 * 1024 * 1024 }),
    v2SessionAllowed: (k) => k === 'qq:group:777888',
    shouldBlockSilentReply: () => silentMode,
    resolveSessionPlatform: (k) => ({ ok: true, platform: 'qq', kind: 'group', id: '777888', key: canonicalPlatformSessionKey(k) || k }),
    modeAllowed: () => true,
    botPermissions: {
      evaluate: ({ action }) => (action === 'sendVoice' && permAllowed ? { allowed: true } : { allowed: false, reason: '群每小时语音配额已满' }),
    },
    voiceBudgetCheck: () => {},
    sendVoiceV2: async (key, tmpFile, opts) => {
      assert.equal(fs.existsSync(tmpFile), true);
      sentVoices.push({ key, size: fs.statSync(tmpFile).size, skipFfmpeg: opts.skipProcessingWhenUnity });
      return { messageId: 9527 };
    },
    log: () => {},
    appendActivity: () => {},
  };

  const invokeDeliver = async ({ ticket, sessionKey = 'qq:group:777888', audioBase64 = wavB64, remoteAddress = '127.0.0.1' }) => {
    let out = null;
    await handleExtDeliverVoiceRoute(
      {
        method: 'POST',
        headers: ticket ? { 'x-ext-delivery-ticket': ticket } : {},
        socket: { remoteAddress },
      },
      mockCtx,
      {
        readBody: async () => ({ sessionKey, song: '晴天', audioBase64 }),
        sendJson: (body, status = 200) => { out = { body, status }; },
      },
    );
    return out;
  };

  // (a) 非回环调用直接 403
  const t0 = createExtensionVoiceDeliveryTicket({ sessionKey: 'qq:group:777888', hmacKey: hmacSeed });
  const nonLoop = await invokeDeliver({ ticket: t0.ticket, remoteAddress: '192.168.1.99' });
  assert.equal(nonLoop.status, 403);

  // (b) 跨会话伪造 (IDOR)：拿着 group:777888 的票据企图发往 group:999999 -> 403 cross_session_spoof
  const spoof = await invokeDeliver({ ticket: t0.ticket, sessionKey: 'qq:group:999999' });
  assert.equal(spoof.status, 403);
  assert.equal(spoof.body.code, 'cross_session_spoof');

  // (c) 静默模式开启时拦截异步投递
  silentMode = true;
  const tSilent = createExtensionVoiceDeliveryTicket({ sessionKey: 'qq:group:777888', hmacKey: hmacSeed });
  const blockedSilent = await invokeDeliver({ ticket: tSilent.ticket });
  assert.equal(blockedSilent.status, 403);
  assert.match(blockedSilent.body.error, /静默模式/);
  silentMode = false;

  // (d) 群权限配额矩阵拒绝时拦截异步投递
  permAllowed = false;
  const tQuota = createExtensionVoiceDeliveryTicket({ sessionKey: 'qq:group:777888', hmacKey: hmacSeed });
  const blockedQuota = await invokeDeliver({ ticket: tQuota.ticket });
  assert.equal(blockedQuota.status, 403);
  assert.match(blockedQuota.body.error, /配额/);
  permAllowed = true;

  // (e) 伪造非音频任意文件 base64 -> 魔数校验 400 拒绝
  const tBadMagic = createExtensionVoiceDeliveryTicket({ sessionKey: 'qq:group:777888', hmacKey: hmacSeed });
  const badMagic = await invokeDeliver({ ticket: tBadMagic.ticket, audioBase64: Buffer.from('{"notAudio":true}').toString('base64') });
  assert.equal(badMagic.status, 400);
  assert.match(badMagic.body.error, /魔数校验失败/);

  // (f) 合法票据正常投递成功，且二次重放同一张票据立即 409 拦截
  const tValid = createExtensionVoiceDeliveryTicket({ sessionKey: 'qq:group:777888', extensionId: 'sing-cover', hmacKey: hmacSeed });
  const okRes = await invokeDeliver({ ticket: tValid.ticket });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.ok, true);
  assert.equal(okRes.body.messageId, 9527);
  assert.equal(sentVoices.length, 1);
  assert.equal(sentVoices[0].skipFfmpeg, true);

  const replayRes = await invokeDeliver({ ticket: tValid.ticket });
  assert.equal(replayRes.status, 409);
  assert.equal(replayRes.body.code, 'replayed_ticket');
});

test('2. #254 hakimi_singer.py v1.0.4 真机联调测试：X-Singer-Token 鉴权、参数防注入、软链拦截与异步合成回调宿主闭环', async (t) => {
  const wtSingerPy = path.resolve(ROOT, '..', 'mods-registry-wt', 'extensions', 'sing-cover', 'server', 'hakimi_singer.py');
  const wtSingerMjs = path.resolve(ROOT, '..', 'mods-registry-wt', 'extensions', 'sing-cover', 'index.mjs');
  if (!fs.existsSync(wtSingerPy) || !fs.existsSync(wtSingerMjs)) {
    t.skip('mods-registry worktree not present in standalone CI checkout');
    return;
  }

  // (a) Python 单元测试：验证 build_safe_synth_argv 绝不把含引号/空格的歌名撕裂成额外 CLI 参数，且拦截前导 '-' 与软链
  const pyCheck = spawnSync('python3', [
    '-c',
    `
import importlib.util, pathlib, tempfile, os
spec = importlib.util.spec_from_file_location("hs", ${JSON.stringify(wtSingerPy)})
hs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hs)

argv = hs.build_safe_synth_argv("python3 infer.py --song {song} --mode {mode} --out {output}", song='晴天 " --evil {ref}', mode='cover', output='/tmp/a.wav', ref='/tmp/r.wav')
assert argv == ['python3', 'infer.py', '--song', '晴天 " --evil {ref}', '--mode', 'cover', '--out', '/tmp/a.wav'], f"Unexpected argv: {argv}"

try:
    hs.build_safe_synth_argv("python3 infer.py --song {song}", song="--help", mode="cover", output="/tmp/a.wav", ref="/tmp/r.wav")
    raise AssertionError("Should reject leading dash song")
except ValueError:
    pass

with tempfile.TemporaryDirectory() as td:
    cdir = pathlib.Path(td) / "cache"
    cdir.mkdir()
    outside = pathlib.Path(td) / "outside.wav"
    outside.write_bytes(b"RIFF0000WAVEfmt ")
    link = cdir / "evil.wav"
    link.symlink_to(outside)
    assert hs.is_safe_cached_audio_file(link, cdir) is False, "Symlink must be rejected"
print("PY_UNIT_OK")
`,
  ], { encoding: 'utf8' });
  assert.equal(pyCheck.status, 0, pyCheck.stderr || pyCheck.stdout);
  assert.match(pyCheck.stdout, /PY_UNIT_OK/);

  // (b) 启动真实宿主机回调 HTTP Server + 真实 hakimi_singer.py 子进程，跑通完整异步合成 -> 宿主受控回调闭环
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-singer-v104-'));
  t.after(() => fs.rmSync(tmpCache, { recursive: true, force: true }));

  const hmacSeed = Buffer.alloc(32, 9);
  let deliveredPayloads = [];
  const hostServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    await handleExtDeliverVoiceRoute(
      req,
      {
        extDeliveryHmacKey: hmacSeed,
        currentMode: 'reserved2',
        socialV2: { paused: false },
        cfg: { socialV2: { enabled: true } },
        canonicalV2Key: canonicalPlatformSessionKey,
        voiceCfg: () => ({ enabled: true, maxBytes: 4 * 1024 * 1024 }),
        v2SessionAllowed: (k) => k === 'qq:private:10001',
        shouldBlockSilentReply: () => false,
        resolveSessionPlatform: () => ({ ok: true, platform: 'qq', kind: 'private', id: '10001', key: 'qq:private:10001' }),
        modeAllowed: () => true,
        voiceBudgetCheck: () => {},
        sendVoiceV2: async (key, tmpPath) => {
          deliveredPayloads.push({ key, bytes: fs.statSync(tmpPath).size });
          return { messageId: 8801 };
        },
        log: () => {},
        appendActivity: () => {},
      },
      {
        isLoopback: true,
        readBody: async () => body,
        sendJson: (obj, code = 200) => {
          res.writeHead(code, { 'content-type': 'application/json' });
          res.end(JSON.stringify(obj));
        },
      },
    );
  });
  await new Promise((r) => hostServer.listen(0, '127.0.0.1', r));
  t.after(() => hostServer.close());
  const hostPort = hostServer.address().port;

  // Pick an ephemeral port for hakimi_singer.py
  const probeSrv = http.createServer();
  await new Promise((r) => probeSrv.listen(0, '127.0.0.1', r));
  const singerPort = probeSrv.address().port;
  await new Promise((r) => probeSrv.close(r));

  const singerProc = spawn('python3', [wtSingerPy], {
    env: {
      ...process.env,
      HAKIMI_SINGER_HOST: '127.0.0.1',
      HAKIMI_SINGER_PORT: String(singerPort),
      HAKIMI_SINGER_CACHE_DIR: tmpCache,
      HAKIMI_SINGER_AUTH_TOKEN: 'singer-local-auth-token-999',
      HAKIMI_SINGER_SYNTH_CMD: 'builtin:tone',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { try { singerProc.kill('SIGKILL'); } catch {} });

  // Wait for /healthz
  let health = null;
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${singerPort}/healthz`);
      if (r.ok) {
        health = await r.json();
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.ok(health?.ok, 'hakimi_singer.py v1.0.4 should boot cleanly');
  assert.equal(health.cacheDir, undefined, '/healthz 不得泄露宿主机 cacheDir 绝对路径');
  assert.equal(health.authRequired, true);

  // Unauthenticated POST /jobs/sing must be rejected with 401
  const unauthRes = await fetch(`http://127.0.0.1:${singerPort}/jobs/sing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ song: '稻香' }),
  });
  assert.equal(unauthRes.status, 401);

  // Load sing-cover v1.0.4 ESM plugin and trigger onMessage + onBeforeWake with signed host voiceDelivery ticket
  const singCoverMod = (await import(wtSingerMjs)).default;
  const issued = createExtensionVoiceDeliveryTicket({ sessionKey: 'qq:private:10001', extensionId: 'sing-cover', hmacKey: hmacSeed });
  const extCfg = {
    ownerOnly: true,
    serviceUrl: `http://127.0.0.1:${singerPort}`,
    authToken: 'singer-local-auth-token-999',
    fallbackToMusicShare: true,
  };
  await singCoverMod.hooks.onMessage({
    sessionKey: 'qq:private:10001',
    senderId: '10001',
    plain: '给我唱首稻香吧',
    isOwner: true,
    config: extCfg,
  });
  const wakeOut = await singCoverMod.hooks.onBeforeWake({
    sessionKey: 'qq:private:10001',
    isOwnerSession: true,
    recentUserText: ['给我唱首稻香吧'],
    config: extCfg,
    voiceDelivery: {
      callbackUrl: `http://127.0.0.1:${hostPort}/api/socialV2/ext-deliver-voice`,
      deliveryTicket: issued.ticket,
      expiresAt: issued.expiresAt,
    },
  });
  assert.match(String(wakeOut?.extraPrompt || ''), /后台学唱中/);

  // Wait for async builtin:tone synthesis -> host callback delivery completion
  for (let i = 0; i < 50 && deliveredPayloads.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(deliveredPayloads.length, 1, '异步合成的 WAV 音频应通过宿主受控回调端点成功投递');
  assert.equal(deliveredPayloads[0].key, 'qq:private:10001');
  assert.ok(deliveredPayloads[0].bytes > 1000);
});

test('3. plugin-host 官方资产并发下载扇出竞态修复与重定向私网 SSRF 拦截', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ph-race-'));
  let host = null;
  t.after(async () => {
    await host?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const fakeSf3 = Buffer.alloc(1048600, 0x41);
  fakeSf3.write('RIFF', 0, 'ascii');
  fakeSf3.writeUInt32LE(120, 4);
  fakeSf3.write('sfbk', 8, 'ascii');

  let downloadCalls = 0;
  let shouldRedirectToPrivateIp = false;
  const mockFetch = async (url) => {
    const u = String(url);
    if (shouldRedirectToPrivateIp) {
      return new Response('', { status: 302, headers: { location: 'http://127.0.0.1:6379/secret' } });
    }
    downloadCalls += 1;
    await new Promise((r) => setTimeout(r, 35));
    return new Response(fakeSf3, {
      status: 200,
      headers: { 'content-length': String(fakeSf3.length) },
    });
  };

  fs.writeFileSync(path.join(tmpDir, 'race-ext.mjs'), `
    export default {
      id: 'race-ext',
      name: 'Race Ext',
      hooks: {
        onMessage: async () => ({}),
        evilCustomHook: async () => ({}),
      },
      actions: {
        dl: {
          label: 'dl',
          async run({ downloadOfficialAsset }) {
            const r = await downloadOfficialAsset('musescore-general-sf3');
            return { size: r.sizeBytes, head: r.buffer.subarray(0, 4).toString('ascii') };
          }
        }
      }
    };
  `);

  host = createSandboxedPluginHost({
    extensionsDir: tmpDir,
    sandboxHomeDir: tmpDir,
    fetchImpl: mockFetch,
    callTimeoutMs: 5000,
  });
  const initRes = await host.init();
  // Bug #8 验证：沙箱子进程同样严格执行 ALLOWED_HOOK_NAMES 白名单，过滤 evilCustomHook
  const extMeta = initRes?.plugins?.find?.((p) => p.id === 'race-ext');
  if (extMeta?.hooks) {
    assert.equal(extMeta.hooks.includes('evilCustomHook'), false, '沙箱 Worker 不得注册非白名单 Hook');
  }
  const directHooks = extractAllowedExtensionHooks({ hooks: { onMessage: () => {}, evilCustomHook: () => {} } });
  assert.deepEqual(Object.keys(directHooks), ['onMessage']);
  assert.equal(ALLOWED_HOOK_NAMES.length, 6);

  // Bug #1 验证：两个并发请求复用同一个 inFlightHostAssetDownloads 任务，绝不因提前 unlink 导致第二个失败
  const [r1, r2] = await Promise.all([
    host.runAction('race-ext', 'dl'),
    host.runAction('race-ext', 'dl'),
  ]);
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r1.result.size, fakeSf3.length);
  assert.equal(r2.result.size, fakeSf3.length);
  assert.equal(downloadCalls, 1, '并发同资产下载应合并为 1 次上游拉取');

  // Bug #2 验证：302 重定向跳往 127.0.0.1 私网/回环地址必须立即阻断
  shouldRedirectToPrivateIp = true;
  const ssrfRes = await host.runAction('race-ext', 'dl');
  assert.equal(ssrfRes.ok, false);
  assert.match(String(ssrfRes.error || ''), /安全拦截|回环|私网/);
});

test('4. 路由统一守卫 (route-guards) + music / ncm-together 跨会话拦截与错误状态码修复', async () => {
  const prodCtx = {
    cfg: { ncm: { enabled: true }, socialV2: { music: { enabled: true } } },
    canonicalV2Key: canonicalPlatformSessionKey,
    v2ToolEnabled: () => true,
    resolveAgentTokenIdentity: (tok) => tok === 'tok-group-100'
      ? { valid: true, kind: 'qq-other', key: 'qq:group:100' }
      : tok === 'tok-owner-100' ? { valid: true, kind: 'qq-owner', key: 'qq:private:100' } : null,
    agentTokenOk: (k, tok) => (canonicalPlatformSessionKey(k) === 'qq:group:100' && tok === 'tok-group-100')
      || (canonicalPlatformSessionKey(k) === 'qq:private:100' && tok === 'tok-owner-100'),
    isCliProcessIdentityBound: () => false,
    isConsoleAdminRequest: () => false,
    domains: {
      media: {
        musicClient: {
          searchMusic: async () => ({ ok: true, items: [] }),
        },
        ncmTogether: {
          controlQueue: async () => { throw new Error('房间未连接'); },
        },
      },
    },
  };

  // (a) POST body.key 跨会话越权校验：拿着 group:100 的令牌请求 group:200 必须 403 拦截
  const crossRes = evaluateAgentPostBodyScope(
    { headers: { 'x-agent-token': 'tok-group-100' } },
    'qq:group:200',
    prodCtx,
  );
  assert.equal(crossRes.allowed, false);
  assert.equal(crossRes.code, 'cross_session_denied');

  // (b) 生产环境下无令牌裸调 /api/music/agent/search 必须返回 403
  const musicHandler = createMusicRoutes(prodCtx);
  let musicOut = null;
  await musicHandler(
    { method: 'GET', headers: {}, socket: { remoteAddress: '127.0.0.1' } },
    {},
    new URL('http://127.0.0.1/api/music/agent/search?query=test'),
    { sendJson: (body, status = 200) => { musicOut = { body, status }; }, isLoopback: true },
  );
  assert.equal(musicOut.status, 403);

  // (c) /api/ncm/agent/queue 无令牌返回 403；持合法令牌但执行抛错时返回 400（而非旧版 HTTP 200）
  const ncmHandler = createNcmTogetherRoutes(prodCtx);
  let ncmNoTok = null;
  await ncmHandler(
    { method: 'POST', headers: {} },
    {},
    new URL('http://127.0.0.1/api/ncm/agent/queue'),
    { readBody: async () => ({ action: 'next' }), sendJson: (body, status = 200) => { ncmNoTok = { body, status }; } },
  );
  assert.equal(ncmNoTok.status, 403);

  let ncmErrOut = null;
  await ncmHandler(
    { method: 'POST', headers: { 'x-agent-token': 'tok-owner-100' } },
    {},
    new URL('http://127.0.0.1/api/ncm/agent/queue'),
    { readBody: async () => ({ key: 'qq:private:100', action: 'next' }), sendJson: (body, status = 200) => { ncmErrOut = { body, status }; } },
  );
  assert.equal(ncmErrOut.status, 400, 'ncm/agent 异常不得再伪装成 HTTP 200');
  assert.equal(ncmErrOut.body.ok, false);
});

test('5. AgyApiClient 二次强杀 SIGKILL 升级与 OneBot 空 Token 非回环反向 WS 拦截', () => {
  // (a) Bug #6: child.killed 在首次 SIGTERM 后即为 true，二次调用 _killProcess 必须能升级发送 SIGKILL
  const client = Object.create(AgyApiClient.prototype);
  const signals = [];
  const fakeChild = {
    killed: false,
    exitCode: null,
    signalCode: null,
    kill(sig) {
      signals.push(sig);
      this.killed = true;
    },
  };
  client._killProcess(fakeChild);
  assert.deepEqual(signals, ['SIGTERM']);
  client._killProcess(fakeChild);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL'], '二次调用 _killProcess 必须突破 child.killed 早退并升级 SIGKILL');

  // (b) Bug #7: 未配置 accessToken 时，非本机回环 IP 连入反向 WS 必须返回 401
  const ob = new OneBotClient({ mode: 'reverse', accessToken: '' });
  ob.on('error', () => {});
  let written = '';
  let destroyed = false;
  const fakeSocket = {
    write(chunk) { written += String(chunk); },
    destroy() { destroyed = true; },
  };
  const handled = ob.handleUpgrade(
    {
      url: '/onebot/v11/ws',
      headers: { 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' },
      socket: { remoteAddress: '10.20.30.40' },
    },
    fakeSocket,
    Buffer.alloc(0),
  );
  assert.equal(handled, true);
  assert.equal(destroyed, true);
  assert.match(written, /401 Unauthorized/);
});

test('6. 二期响应提速验证：轨迹基线跨重启落盘恢复、合规语音免 ffprobe/ffmpeg 直通与音乐卡片失败负缓存免二次睡眠', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p2-speed-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // (a) LS 轨迹基线持久化与跨地址/重启命中
  bindTrajectoryBaselineStateDir(tmpDir);
  rememberTrajectoryBaseline('127.0.0.1:41001', 'conv-persist-speed-1', 18);
  await new Promise((r) => setTimeout(r, 320)); // wait 250ms debounce flush
  PERSISTED_CONV_BASELINE_CACHE.clear();
  hydrateTrajectoryBaselinesFromDisk(tmpDir);
  assert.equal(
    lookupCachedTrajectoryBaseline('127.0.0.1:49999', 'conv-persist-speed-1'),
    18,
    '即使 LS 端口轮换或桥接器重启，也应直接命中落盘基线免除 4000ms 冷查询',
  );

  // (b) 合规 WAV 语音在 unity 音量下跳过 ffprobe/ffmpeg 双进程派生，且未签名原生音乐卡片命中 10 分钟负缓存
  const wavPath = path.join(tmpDir, 'fast-tts.wav');
  fs.writeFileSync(wavPath, buildMinimalWavBuffer());

  let sleepCount = 0;
  const botCalls = [];
  const convState = { sendTimes: [], wakeConfig: { noActionCount: 0 } };
  let sendChain = Promise.resolve();
  const vmRuntime = createVoiceAndMusicRuntime({
    ROOT: tmpDir,
    getCfg: () => ({
      socialV2: {
        voice: { enabled: true, defaultVolume: 1, maxBytes: 4 * 1024 * 1024 },
        send: { maxSendPerMinute: 20, maxSendPerHour: 100 },
      },
    }),
    getState: () => ({ sessions: {} }),
    getMusicClient: () => ({
      resolveSongForShare: async () => ({
        platform: 'netease',
        platformName: '网易云音乐',
        songId: '186016',
        title: '晴天',
        artists: '周杰伦',
        shareUrl: 'https://music.163.com/#/song?id=186016',
        audioStreamUrl: 'https://music.163.com/song/media/outer/url?id=186016.mp3',
        coverUrl: 'https://p1.music.126.net/cover.jpg',
      }),
    }),
    captureSendGuard: () => () => {},
    hasKnownTokenFragment: () => false,
    shouldAuditKey: () => true,
    saveSocialV2State: () => {},
    saveState: () => {},
    appendActivity: () => {},
    markSessionReadThroughSeqV2: () => {},
    scheduleReplyCheckV2: () => {},
    sendChainFor: () => sendChain,
    rememberSendChain: (_k, p) => { sendChain = p; },
    getBotForKey: () => ({
      peerId: 'napcat-local-1',
      call: async (_action, params) => {
        const seg = params?.message?.[0];
        botCalls.push(seg?.type === 'music' ? seg.data.type : seg?.type);
        if (seg?.type === 'music' && seg.data.type === '163') {
          throw new Error('music sign server not configured');
        }
        return { message_id: 3000 + botCalls.length };
      },
    }),
    getSocialV2State: () => convState,
    isOwnerChatSessionKey: () => true,
    rememberSelfSentMessageId: () => {},
    recordSentMessagesV2: () => {},
    sendMessagesV2: async (_k, msgs) => msgs,
    sleep: async () => { sleepCount += 1; },
    randInt: () => 250,
    log: () => {},
  });

  const voiceRes = await vmRuntime.sendVoiceV2('qq:private:10001', wavPath, {
    skipProcessingWhenUnity: true,
  });
  assert.equal(voiceRes.audioMode, 'passthrough');
  assert.equal(voiceRes.audioProcessing, 'fast-unity-bypass');

  // 第一次分享音乐：尝试 163 原生卡片失败后，0ms 无二次 sleep 立即降级 custom_music_card（仅 1 次 sleep）
  sleepCount = 0;
  botCalls.length = 0;
  const share1 = await vmRuntime.shareMusicCardV2('qq:group:88801', '晴天');
  assert.equal(share1.deliveryMode, 'custom_music_card');
  assert.deepEqual(botCalls, ['163', 'custom']);
  assert.equal(sleepCount, 1, '原生卡片失败回退自定义卡片时不得二次重复 sleep');

  // 第二次分享音乐：直接命中 10 分钟负缓存跳过必败的 163 原生卡片 RPC！
  botCalls.length = 0;
  const share2 = await vmRuntime.shareMusicCardV2('qq:group:88801', '晴天');
  assert.equal(share2.deliveryMode, 'custom_music_card');
  assert.deepEqual(botCalls, ['custom'], '命中负缓存后应直接跳过未签名原生卡片尝试');
});

// === ISSUE #262, PR #263, PR #264 REGRESSION TESTS ===
test('Issue #262: 群聊开启拍一拍唤醒后戳别人仅记录历史不触发 bootstrap 或 poke 唤醒，戳自己与私聊正常唤醒', async () => {
  const { createIncomingCommandAndChatHandler } = await import('../src/bridge/incoming-command-and-chat-handler.js');
  const pokes = [];
  const wakes = [];
  const states = new Map([
    ['qq:group:888001', { bootstrapSent: false, wakeConfig: { triggers: { poke: true } } }],
    ['qq:group:888002', { bootstrapSent: true, wakeConfig: { triggers: { poke: true } } }],
    ['qq:private:777001', { bootstrapSent: true, wakeConfig: { triggers: { poke: true } } }],
  ]);
  const handler = createIncomingCommandAndChatHandler({
    getCfg: () => ({}),
    loadConfig: () => ({}),
    resolveSessionWakeOverrideV2: () => null,
    getCurrentMode: () => 'reserved2',
    getSocialV2: () => ({ paused: false }),
    modeAllowed: () => true,
    ignoredSender: () => false,
    convKey: (kind, id, ch = 'qq') => `${ch}:${kind}:${id}`,
    resolveGroupMemberName: async () => '群友甲',
    appendSocialV2Poke: (key, payload) => {
      const rec = { key, ...payload, text: `${payload.sender} 拍了拍 ${payload.targetId}` };
      pokes.push(rec);
      return rec;
    },
    getSocialV2State: (key) => states.get(key),
    saveSocialV2State: () => {},
    scheduleWakeV2: (key, reason) => { wakes.push({ key, reason }); },
    appendActivity: () => {},
    log: () => {},
  });

  // 1) 未 bootstrap 的群里群友甲拍群友乙（非 bot 10000）：必须记入历史但绝不能触发 bootstrap 唤醒
  await handler.handlePokeNotice({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'poke',
    group_id: 888001,
    user_id: 20001,
    target_id: 20002,
    self_id: 10000,
  });
  assert.equal(pokes.length, 1);
  assert.equal(pokes[0].targetIsSelf, false);
  assert.equal(states.get('qq:group:888001').bootstrapSent, false);
  assert.equal(wakes.length, 0);

  // 2) 已 bootstrap 的群里群友甲拍群友乙：仅记历史，不触发 poke 唤醒
  await handler.handlePokeNotice({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'poke',
    group_id: 888002,
    user_id: 20001,
    target_id: 20002,
    self_id: 10000,
  });
  assert.equal(pokes.length, 2);
  assert.equal(wakes.length, 0);

  // 3) 群友甲拍 bot 自己 (10000)：正常触发 bootstrap 与 poke 唤醒
  await handler.handlePokeNotice({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'poke',
    group_id: 888001,
    user_id: 20001,
    target_id: 10000,
    self_id: 10000,
  });
  await handler.handlePokeNotice({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'poke',
    group_id: 888002,
    user_id: 20001,
    target_id: 10000,
    self_id: 10000,
  });
  assert.deepEqual(wakes, [
    { key: 'qq:group:888001', reason: 'bootstrap' },
    { key: 'qq:group:888002', reason: 'poke' },
  ]);

  // 4) 私聊拍一拍：对方缺省 target_id 时兼容触发唤醒；显式拍对方自己时不误唤醒
  await handler.handlePokeNotice({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'poke',
    user_id: 777001,
    self_id: 10000,
  });
  assert.equal(wakes.length, 3);
  assert.deepEqual(wakes[2], { key: 'qq:private:777001', reason: 'poke' });

  await handler.handlePokeNotice({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'poke',
    user_id: 777001,
    target_id: 777001,
    self_id: 10000,
  });
  assert.equal(wakes.length, 3);
});

test('PR #264 (owner-quiet v1.1.1) 加固回归: 非主人自然语言不被误拦截吞消息、显式斜杠仍拒绝且 CWE-1333 ReDoS 线性耗时 < 15ms', async () => {
  const oqParseUrl = new URL('../../mods-registry-wt/extensions/owner-quiet/parse.mjs', import.meta.url);
  const oqIndexUrl = new URL('../../mods-registry-wt/extensions/owner-quiet/index.mjs', import.meta.url);
  if (!fs.existsSync(oqParseUrl)) return; // 独立主仓无 mods-registry-wt 工作树时跳过跨分支插件实测

  const { parse } = await import(oqParseUrl.href);
  const ownerQuiet = (await import(oqIndexUrl.href)).default;

  assert.equal(ownerQuiet.menuGroup, '群管运维');

  // 1) 非主人自然语言禁止命中控制指令，避免群友正常说“出来吧 / 安静 / 恢复正常”被吞消息
  assert.equal(parse('出来吧', { allowNaturalLanguage: false }), null);
  assert.deepEqual(parse('出来吧', { allowNaturalLanguage: true }), ['出来', '']);
  assert.deepEqual(parse('/安静 30分钟', { allowNaturalLanguage: false }), ['安静', '30分钟']);
  assert.deepEqual(parse('把 群 123456 加入白名单', { allowNaturalLanguage: true }), ['加白', '群 123456']);

  const nonOwnerNormalRes = await ownerQuiet.hooks.onMessage({
    sessionKey: 'qq:group:912345',
    kind: 'group',
    userId: '222333',
    isOwner: false,
    text: '出来吧',
    rawText: '出来吧',
    config: { port: 3120, accessKey: '' },
  });
  assert.deepEqual(nonOwnerNormalRes, {}, '普通群友发“出来吧”绝不能返回 block:true');

  // 2) 非主人发送显式斜杠管理命令 `/安静 10分钟` 仍应被拒绝拦截
  const nonOwnerSlashRes = await ownerQuiet.hooks.onMessage({
    sessionKey: 'qq:group:912345',
    kind: 'group',
    userId: '222333',
    isOwner: false,
    command: '/安静',
    text: '/安静 10分钟',
    rawText: '/安静 10分钟',
    config: { port: 3120, accessKey: '' },
  });
  assert.equal(nonOwnerSlashRes.block, true);
  assert.equal(nonOwnerSlashRes.handled, true);

  // 3) CWE-1333 ReDoS 防护：超长空白或恶意畸形串必须在毫秒级立即返回 null
  const t0 = performance.now();
  const malicious1 = '把' + ' '.repeat(50000) + '123456!';
  const malicious2 = '把 ' + '群 '.repeat(80) + '!';
  const shortEvil = '把' + ' '.repeat(180) + '!';
  assert.equal(parse(malicious1, { allowNaturalLanguage: true }), null);
  assert.equal(parse(malicious2, { allowNaturalLanguage: true }), null);
  assert.equal(parse(shortEvil, { allowNaturalLanguage: true }), null);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 25, `ReDoS 防护应在 25ms 内完成，实际耗时 ${elapsed.toFixed(2)}ms`);
});
