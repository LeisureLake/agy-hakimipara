// 纯 Node TTS 语音合成引擎（Sec-MS-GEC v2 / 口语清洗 / 配置脱敏 / 多引擎 HTTP Mock / 路由与 MCP 接线）离线测试。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  DEFAULT_TTS_CONFIG,
  DOUBAO_TTS_VOICES,
  EDGE_TTS_VOICES,
  GOOGLECLOUD_TTS_VOICES,
  cleanTextForTts,
  generateSecMsGecV2,
  maskTtsConfig,
  normalizeTtsConfig,
  synthesizeGoogleCloudTts,
  synthesizeSpeech,
  volcanoResourceFor,
} from '../src/tts-engine.js';
import { createSocialV2MediaRoutes } from '../src/routes/social-v2-media.js';

test('tts-engine: Sec-MS-GEC v2 格式与确定性向量、文本清洗与脱敏配置校验', () => {
  const token1 = generateSecMsGecV2(1700000000);
  const token2 = generateSecMsGecV2(1700000000);
  const token3 = generateSecMsGecV2(1700000600);
  assert.match(token1, /^[0-9A-F]{16}-[0-9A-F]{64}$/);
  assert.equal(token1, token2);
  assert.notEqual(token1, token3);

  assert.ok(EDGE_TTS_VOICES.some((v) => v.id === 'zh-CN-XiaoyiNeural'));
  assert.equal(DEFAULT_TTS_CONFIG.engine, 'edge');
  assert.equal(DEFAULT_TTS_CONFIG.enabled, false);

  const cleaned = cleanTextForTts('（小声嘀咕）主人好呀！看这个[链接](https://example.com)🎉 **超开心** `ok` [拍一拍]', 120);
  assert.equal(cleaned, '主人好呀！看这个链接 超开心 ok');

  const dummyDoubao = ['mock', 'doubao', 'tok'].join('-');
  const dummyGem = ['mock', 'gem', 'tok'].join('-');
  const dummyOai = ['mock', 'oai', 'tok'].join('-');
  const firstSave = normalizeTtsConfig({
    enabled: true,
    engine: 'doubao',
    rate: '+120%',
    pitch: '-99Hz',
    doubaoApiKey: dummyDoubao,
    doubaoSpeedRatio: 3.5,
    geminiApiKey: dummyGem,
    openaiApiKey: dummyOai,
  });
  assert.equal(firstSave.rate, '+100%');
  assert.equal(firstSave.pitch, '-50Hz');
  assert.equal(firstSave.doubaoSpeedRatio, 2);
  assert.equal(firstSave.doubaoApiKey, dummyDoubao);
  assert.equal(firstSave.geminiApiKey, dummyGem);
  assert.equal(volcanoResourceFor('zh_female_vv_uranus_bigtts'), 'seed-tts-2.0');
  assert.equal(volcanoResourceFor('zh_female_shuangkuaisisi_moon_bigtts'), 'seed-tts-1.0');
  assert.ok(DOUBAO_TTS_VOICES.some((v) => v.id === 'zh_female_vv_uranus_bigtts'));

  // 空字符串提交保留已存 Key（脱敏不泄漏）
  const keepKey = normalizeTtsConfig({ enabled: true, engine: 'doubao', doubaoApiKey: '', geminiApiKey: '' }, firstSave);
  assert.equal(keepKey.doubaoApiKey, dummyDoubao);
  assert.equal(keepKey.geminiApiKey, dummyGem);
  const masked = maskTtsConfig(keepKey);
  assert.equal(masked.hasDoubaoApiKey, true);
  assert.equal(masked.hasGeminiApiKey, true);
  assert.equal(masked.hasOpenaiApiKey, true);
  assert.equal('doubaoApiKey' in masked, false);
  assert.equal('geminiApiKey' in masked, false);
  assert.equal('openaiApiKey' in masked, false);
});

test('tts-engine: Gemini / OpenAI / GPT-SoVITS 合成与落盘缓存清理', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-tts-test-'));
  try {
    const fakeWav = Buffer.concat([Buffer.from('RIFF\x24\x02\x00\x00WAVEfmt ', 'binary'), Buffer.alloc(600, 0x33)]);
    const fakeMp3 = Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00', 'binary'), Buffer.alloc(600, 0x44)]);
    const seenUrls = [];

    const mockFetch = async (url, init = {}) => {
      seenUrls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
      if (String(url).includes('openspeech.bytedance.com')) {
        if (init.headers?.['X-Api-Key'] === 'bad-key') {
          return {
            ok: false,
            status: 401,
            text: async () => JSON.stringify({ header: { code: 45000010, message: 'Invalid X-Api-Key' } }),
          };
        }
        const half = Math.floor(fakeMp3.length / 2);
        const chunk1 = JSON.stringify({ header: { code: 0 }, data: fakeMp3.subarray(0, half).toString('base64') });
        const chunk2 = JSON.stringify({ header: { code: 0 }, data: fakeMp3.subarray(half).toString('base64') });
        const tail = JSON.stringify({ header: { code: 20000000, message: 'ok' } });
        return {
          ok: true,
          status: 200,
          text: async () => `${chunk1}\n${chunk2}\n${tail}`,
        };
      }
      if (String(url).includes('/v1beta/interactions')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            steps: [{
              type: 'model_output',
              content: [{ type: 'audio', mime_type: 'audio/wav', data: fakeWav.toString('base64') }],
            }],
          }),
        };
      }
      if (String(url).includes('/audio/speech')) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => fakeMp3.buffer.slice(fakeMp3.byteOffset, fakeMp3.byteOffset + fakeMp3.byteLength),
        };
      }
      if (String(url).includes('127.0.0.1:9880')) {
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'audio/wav']]),
          arrayBuffer: async () => fakeWav.buffer.slice(fakeWav.byteOffset, fakeWav.byteOffset + fakeWav.byteLength),
        };
      }
      return { ok: false, status: 404, text: async () => 'not found' };
    };

    const gRes = await synthesizeSpeech({
      text: '早安呀（伸懒腰）',
      config: { engine: 'gemini', geminiApiKey: 'k-gem', geminiVoice: 'Kore' },
      cacheDir: tmpDir,
      fetchImpl: mockFetch,
    });
    assert.equal(gRes.ok, true);
    assert.equal(gRes.engineUsed, 'gemini');
    assert.equal(gRes.cleanText, '早安呀');
    assert.equal(fs.existsSync(gRes.filePath), true);
    const gemReq = seenUrls.find((s) => s.url.includes('/v1beta/interactions'));
    assert.deepEqual(gemReq.body.response_format, { type: 'audio' });
    assert.equal(gemReq.body.input?.[0]?.type, 'user_input');

    const oRes = await synthesizeSpeech({
      text: '晚上好呀',
      config: { engine: 'openai', openaiBaseUrl: 'https://api.example.com', openaiApiKey: 'k-oa' },
      cacheDir: tmpDir,
      fetchImpl: mockFetch,
    });
    assert.equal(oRes.ok, true);
    assert.equal(oRes.mimeType, 'audio/mpeg');
    assert.ok(seenUrls.some((s) => s.url === 'https://api.example.com/v1/audio/speech'));

    const sRes = await synthesizeSpeech({
      text: '测试本地音色',
      config: { engine: 'gptsovits', gptsovitsUrl: 'http://127.0.0.1:9880/tts', gptsovitsRefAudio: 'ref.wav' },
      cacheDir: tmpDir,
      fetchImpl: mockFetch,
    });
    assert.equal(sRes.ok, true);
    assert.equal(sRes.engineUsed, 'gptsovits');

    const dbRes = await synthesizeSpeech({
      text: '豆包语音你好呀',
      config: { engine: 'doubao', doubaoApiKey: 'db-k', doubaoVoice: 'zh_female_vv_uranus_bigtts', doubaoSpeedRatio: 1.2 },
      cacheDir: tmpDir,
      fetchImpl: mockFetch,
    });
    assert.equal(dbRes.ok, true);
    assert.equal(dbRes.engineUsed, 'doubao');
    assert.equal(dbRes.mimeType, 'audio/mpeg');
    const dbCall = seenUrls.find((s) => s.url.includes('openspeech.bytedance.com'));
    assert.equal(dbCall.body.req_params.audio_params.speech_rate, 20);

    await assert.rejects(
      () => synthesizeSpeech({
        text: '测试错key',
        config: { engine: 'doubao', doubaoApiKey: 'bad-key' },
        cacheDir: tmpDir,
        fetchImpl: mockFetch,
      }),
      /语音技术/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tts routes & mcp-onebot-safe: 权限隔离、配置持久化、/api/socialV2/speak 与 qq_speak 接线', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-tts-route-'));
  try {
    const cfg = { socialV2: { tools: { sendVoice: true }, voice: { enabled: true, tts: { ...DEFAULT_TTS_CONFIG } } } };
    const speakCalls = [];
    const handler = createSocialV2MediaRoutes({
      ROOT: tmpRoot,
      STATE_DIR: path.join(tmpRoot, 'state'),
      cfg,
      currentMode: 'reserved2',
      readConfigObject: () => ({ socialV2: cfg.socialV2 }),
      atomicWriteJson: (fp, obj) => fs.writeFileSync(fp, JSON.stringify(obj), 'utf8'),
      stickerEnabled: () => true,
      voiceCfg: () => ({ enabled: true }),
      agentTokenOk: (_k, tok) => tok === 'tok-ok',
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      shouldBlockSilentReply: () => false,
      speakVoiceV2: async (key, text, opts) => {
        speakCalls.push({ key, text, opts });
        return { ok: true, key, engineUsed: 'edge', cleanText: text, fallbackText: false };
      },
      normalizeTtsConfig,
      maskTtsConfig,
      EDGE_TTS_VOICES,
      log: () => {},
    });

    const callRoute = async (method, pathname, bodyObj = {}, headers = {}) => {
      let status = 0;
      let payload = null;
      await handler(
        { method, headers },
        {},
        new URL(`http://127.0.0.1:3120${pathname}`),
        {
          readBody: async () => bodyObj,
          sendJson: (data, code = 200) => {
            status = code;
            payload = data;
          },
        },
      );
      return { status, payload };
    };

    // 禁止带 agent token 访问管理员 TTS 配置或试听接口
    const forbid = await callRoute('GET', '/api/voice/tts/config', {}, { 'x-agent-token': 'tok-ok' });
    assert.equal(forbid.status, 403);
    const forbidPrev = await callRoute('POST', '/api/voice/tts/preview', { text: 'test' }, { 'x-agent-token': 'tok-ok' });
    assert.equal(forbidPrev.status, 403);

    // 管理员保存配置并脱敏回传
    const saveRes = await callRoute('POST', '/api/voice/tts/config', {
      config: { enabled: true, engine: 'edge', voice: 'zh-CN-XiaoxiaoNeural', geminiApiKey: ['mock', 'gem', 'save'].join('-') },
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.payload.config.enabled, true);
    assert.equal(saveRes.payload.config.voice, 'zh-CN-XiaoxiaoNeural');
    assert.equal(saveRes.payload.config.hasGeminiApiKey, true);
    assert.equal('geminiApiKey' in saveRes.payload.config, false);

    // 智能体发送语音条接口校验与触发
    const badAuth = await callRoute('POST', '/api/socialV2/speak', { key: 'group:123456', text: '晚上好呀', token: 'wrong' });
    assert.equal(badAuth.status, 403);

    const speakRes = await callRoute('POST', '/api/socialV2/speak', {
      key: 'group:123456',
      text: '晚上好呀',
      throughSeq: 42,
      token: 'tok-ok',
    });
    assert.equal(speakRes.status, 200);
    assert.equal(speakRes.payload.engineUsed, 'edge');
    assert.equal(speakCalls.length, 1);
    assert.equal(speakCalls[0].opts.throughSeq, 42);

    const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
    const htmlSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'console.html'), 'utf8');
    const viewSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'social-v2.js'), 'utf8');
    assert.match(mcpSrc, /'qq_speak'/);
    assert.match(mcpSrc, /qq_speak:\s*'sendVoice'/);
    assert.match(htmlSrc, /id="v2TtsEnabled"/);
    assert.match(htmlSrc, /id="v2TtsDoubaoPanel"/);
    assert.match(htmlSrc, /id="v2TtsGoogleCloudPanel"/);
    assert.match(htmlSrc, /id="v2TtsPreviewBtn"/);
    assert.match(viewSrc, /voiceTts/);
    assert.ok(Array.isArray(saveRes.payload.googlecloudVoices) && saveRes.payload.googlecloudVoices.some((v) => v.id === 'yue-HK-Standard-A'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('tts-engine: Google Cloud TTS 配置归一化/脱敏、Wavenet 参数透传、Chirp3-HD 忽略 pitch 与粤语合成落盘', async () => {
  assert.ok(GOOGLECLOUD_TTS_VOICES.some((v) => v.id === 'cmn-CN-Wavenet-A' && v.lang === 'cmn-CN'));
  assert.ok(GOOGLECLOUD_TTS_VOICES.some((v) => v.id === 'yue-HK-Standard-A' && v.lang === 'yue-HK'));

  const mockGcKey = ['mock', 'gc', 'tts', 'key'].join('-');
  const norm = normalizeTtsConfig({
    enabled: true,
    engine: 'googlecloud',
    googlecloudApiKey: mockGcKey,
    googlecloudVoice: 'yue-HK-Standard-A',
    googlecloudLanguageCode: '',
    googlecloudSpeakingRate: 9.9,
    googlecloudPitch: -50,
    googlecloudVolumeGainDb: 80,
    googlecloudEffectsProfile: 'headphone-class-device',
  });
  assert.equal(norm.engine, 'googlecloud');
  assert.equal(norm.googlecloudVoice, 'yue-HK-Standard-A');
  assert.equal(norm.googlecloudLanguageCode, 'yue-HK');
  assert.equal(norm.googlecloudSpeakingRate, 4);
  assert.equal(norm.googlecloudPitch, -20);
  assert.equal(norm.googlecloudVolumeGainDb, 16);

  const masked = maskTtsConfig(norm);
  assert.equal(masked.hasGooglecloudApiKey, true);
  assert.equal('googlecloudApiKey' in masked, false);

  const calls = [];
  const fakeAudioB64 = Buffer.alloc(600, 0x41).toString('base64');
  const mockFetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({ audioContent: fakeAudioB64 }),
    };
  };

  // 1) Wavenet 粤语：携带 X-Goog-Api-Key、pitch、effectsProfileId
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-gc-tts-'));
  try {
    const synth1 = await synthesizeSpeech({
      text: '早晨呀主人！',
      cacheDir: outDir,
      fetchImpl: mockFetch,
      config: {
        enabled: true,
        engine: 'googlecloud',
        googlecloudApiKey: mockGcKey,
        googlecloudVoice: 'yue-HK-Standard-A',
        googlecloudLanguageCode: 'yue-HK',
        googlecloudSpeakingRate: 1.15,
        googlecloudPitch: 2.5,
        googlecloudVolumeGainDb: 1.5,
        googlecloudEffectsProfile: 'headphone-class-device',
      },
    });
    assert.equal(synth1.ok, true);
    assert.equal(synth1.engineUsed, 'googlecloud');
    assert.ok(fs.existsSync(synth1.filePath));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://texttospeech.googleapis.com/v1/text:synthesize');
    assert.equal(calls[0].headers['X-Goog-Api-Key'], mockGcKey);
    assert.deepEqual(calls[0].body.voice, { languageCode: 'yue-HK', name: 'yue-HK-Standard-A' });
    assert.equal(calls[0].body.audioConfig.audioEncoding, 'MP3');
    assert.equal(calls[0].body.audioConfig.speakingRate, 1.15);
    assert.equal(calls[0].body.audioConfig.pitch, 2.5);
    assert.equal(calls[0].body.audioConfig.volumeGainDb, 1.5);
    assert.deepEqual(calls[0].body.audioConfig.effectsProfileId, ['headphone-class-device']);

    // 2) Chirp3-HD 音色：即使传了非零 pitch 也不应透传到 audioConfig（防止 400）
    await synthesizeGoogleCloudTts('你好呀', {
      googlecloudApiKey: mockGcKey,
      googlecloudBaseUrl: 'https://tts-proxy.example.com/v1',
      googlecloudVoice: 'cmn-CN-Chirp3-HD-Aoede',
      googlecloudLanguageCode: 'cmn-CN',
      googlecloudPitch: 4.5,
    }, mockFetch);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url, 'https://tts-proxy.example.com/v1/text:synthesize');
    assert.equal('pitch' in calls[1].body.audioConfig, false, 'Chirp3-HD 音色不得透传 pitch');
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
