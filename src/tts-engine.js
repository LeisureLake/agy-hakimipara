import { fallbackChannel } from './runtime-error-telemetry.js';
import { buildShortPhraseTtsCacheKey, isEligibleShortPhraseForTtsCache, lookupShortPhraseTtsCache, storeShortPhraseTtsCache, } from './tts-short-phrase-cache.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { proxyAwareFetch } from './system-proxy.js';
import { isRecord, EDGE_TTS_VOICES, DOUBAO_TTS_VOICES, GOOGLECLOUD_TTS_VOICES, TTS_ENGINES, DASHSCOPE_TTS_FORMATS, GPTSOVITS_SPLIT_METHODS, DEFAULT_TTS_CONFIG, cleanStr, normalizeTtsConfig, resolveRoleTtsConfig, EXPRESSIVE_TTS_ENGINES, supportsDynamicTtsInstructions, maskTtsConfig, stripTtsPerformanceMarkup, cleanTextForTts, } from './v5/tts-config.js';
import { createTtsAbortError, isTtsAbortError, composeTtsSignal, raceWithAbortSignal, MAX_TTS_RESPONSE_BYTES, detectTtsAudioFormat, readLimitedErrorSnippet, readLimitedResponseBuffer, pruneVoiceCacheAsync, schedulePruneVoiceCacheAsync, recentTtsSynthInFlight, lookupRecentTtsSynthBuffer, rememberRecentTtsSynthBuffer, } from './v5/tts-runtime.js';
import { synthesizeSystemTts, volcanoResourceFor, splitJsonObjects, synthesizeDoubaoTts, synthesizeGeminiTts, synthesizeGoogleCloudTts, } from './v5/tts-platforms.js';
import { synthesizeBreezeTts, synthesizeFishDrama3, synthesizeDashscopeTts, synthesizeGptSovitsTts, } from './v5/tts-providers.js';
export { EDGE_TTS_VOICES, DOUBAO_TTS_VOICES, GOOGLECLOUD_TTS_VOICES, TTS_ENGINES, DASHSCOPE_TTS_FORMATS, GPTSOVITS_SPLIT_METHODS, DEFAULT_TTS_CONFIG, normalizeTtsConfig, resolveRoleTtsConfig, EXPRESSIVE_TTS_ENGINES, supportsDynamicTtsInstructions, maskTtsConfig, stripTtsPerformanceMarkup, cleanTextForTts, raceWithAbortSignal, synthesizeSystemTts, volcanoResourceFor, splitJsonObjects, synthesizeDoubaoTts, synthesizeGeminiTts, synthesizeGoogleCloudTts, MAX_TTS_RESPONSE_BYTES, detectTtsAudioFormat, readLimitedResponseBuffer, synthesizeBreezeTts, synthesizeFishDrama3, synthesizeDashscopeTts, synthesizeGptSovitsTts, pruneVoiceCacheAsync, };
let hostSpeech;
/** One registration per host. Disposing an old registration cannot detach a newer one. */
export function attachEdgeSpeechProvider(provider) {
    if (typeof provider !== 'function')
        throw new TypeError('需要语音合成函数');
    const lifetime = new AbortController();
    const scoped = request => {
        const signal = AbortSignal.any([request.signal, lifetime.signal]);
        signal.throwIfAborted();
        return raceWithAbortSignal(provider({ ...request, signal }), signal);
    };
    const previous = hostSpeech;
    const registration = { provider: scoped, lifetime };
    hostSpeech = registration;
    previous?.lifetime.abort();
    return () => {
        if (hostSpeech !== registration)
            return;
        hostSpeech = undefined;
        lifetime.abort();
    };
}
export function edgeSpeechStatus(provider = hostSpeech?.provider) {
    if (provider)
        return 'host';
    const region = process.env.AZURE_SPEECH_REGION?.trim() || '';
    return /^[a-z][a-z0-9]{1,47}$/i.test(region) && process.env.AZURE_SPEECH_KEY?.trim() ? 'azure' : 'unconfigured';
}
const providerIds = new WeakMap();
function providerKey(provider) {
    let key = providerIds.get(provider);
    if (!key) {
        key = crypto.randomUUID();
        providerIds.set(provider, key);
    }
    return key;
}
export async function synthesizeOpenAiTts(text, cfg, fetchImpl = proxyAwareFetch, { signal = null } = {}) {
    const base = String(cfg?.openaiBaseUrl || '')
        .trim()
        .replace(/\/+$/, '');
    const apiKey = String(cfg?.openaiApiKey || '').trim();
    if (!base)
        throw new Error('OpenAI 兼容 TTS 尚未配置 Base URL');
    const endpoint = /\/audio\/speech$/i.test(base)
        ? base
        : /\/v\d+$/i.test(base)
            ? `${base}/audio/speech`
            : `${base}/v1/audio/speech`;
    const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
            model: String(cfg?.openaiModel || 'tts-1').trim(),
            voice: String(cfg?.openaiVoice || 'alloy').trim(),
            input: text,
            response_format: 'mp3',
        }),
        signal: composeTtsSignal(signal, 45_000),
    });
    if (!res?.ok) {
        const errText = await readLimitedErrorSnippet(res, 2048);
        throw new Error(`OpenAI TTS 请求失败 (${res?.status || 'err'}): ${errText.slice(0, 180)}`);
    }
    const buffer = await readLimitedResponseBuffer(res, MAX_TTS_RESPONSE_BYTES, 'OpenAI TTS', signal);
    if (buffer.length < 256)
        throw new Error('OpenAI TTS 返回音频为空');
    const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
    const detected = detectTtsAudioFormat(buffer, ct, { strict: true });
    if (!detected)
        throw new Error('OpenAI TTS 返回非有效音频数据');
    return { buffer, mimeType: detected.mimeType || 'audio/mpeg', ext: detected.ext || '.mp3' };
}
/**
 * 流式闭合早期预合成：在模型刚吐出完整单泡 `<cat-reply>...</cat-reply>` 时提前发起非阻塞合成，
 * 与回合收尾共享同一在途 Promise / 30s 内存音频缓冲，零重复发起第二次网络 TTS 请求。
 */
export async function prewarmSpeechSynthesis(opts = {}) {
    try {
        const res = await synthesizeSpeech({ ...opts, signal: null });
        return {
            ok: Boolean(res?.ok),
            prewarmed: true,
            filePath: res?.filePath || '',
            engineUsed: res?.engineUsed || '',
        };
    }
    catch (err) {
        return { ok: false, prewarmed: false, error: err instanceof Error ? err.message : String(err) };
    }
}
/**
 * 统一语音合成入口：清洗口语文本 → 解析角色专属声线与严格防串音策略 → 调用指定 TTS 引擎 → 落盘缓存文件。
 */
export async function renderEdgeVoice(text, cfg, signal, provider, timeoutMs = 15_000) {
    const { voice, rate, pitch } = cfg;
    if (!provider) {
        if (signal?.aborted)
            throw createTtsAbortError(signal);
        const options = { voice, rate, pitch, signal, timeoutMs };
        return synthesizeEdgeTts(text, options);
    }
    const deadline = composeTtsSignal(signal, timeoutMs);
    const audio = await raceWithAbortSignal(provider({ text, voice, rate, pitch, signal: deadline }), deadline);
    if (!(audio instanceof Uint8Array) || audio.byteLength === 0 || audio.byteLength > MAX_TTS_RESPONSE_BYTES)
        throw new Error('语音服务返回的音频长度无效');
    const buffer = Buffer.from(audio);
    const format = detectTtsAudioFormat(buffer, '', { strict: true });
    if (!format)
        throw new Error('语音服务返回了无法识别的音频');
    return { buffer, mimeType: format.mimeType, ext: format.ext };
}
function createEngineRunner(cfg, cleanText, cacheDir, fetchImpl, edgeProvider, log, synthDedupKey) {
    const runEngineOnce = async (effSig) => {
        let r = null;
        let used = cfg.engine;
        if (cfg.engine === 'edge') {
            try {
                r = await renderEdgeVoice(cleanText, cfg, effSig, edgeProvider);
            }
            catch (edgeErr) {
                if (isTtsAbortError(edgeErr, effSig) || !cfg.fallbackToSystem)
                    throw edgeErr;
                log(`[tts] Edge-TTS 失败（${edgeErr instanceof Error ? edgeErr.message : String(edgeErr)}），回退系统语音兜底…`);
                r = await synthesizeSystemTts(cleanText, cacheDir, { signal: effSig, voice: cfg.voice, rate: cfg.rate, pitch: cfg.pitch });
                used = 'system';
            }
        }
        else if (cfg.engine === 'doubao') {
            r = await synthesizeDoubaoTts(cleanText, cfg, fetchImpl, { signal: effSig });
        }
        else if (cfg.engine === 'system') {
            r = await synthesizeSystemTts(cleanText, cacheDir, { signal: effSig, voice: cfg.voice, rate: cfg.rate, pitch: cfg.pitch });
        }
        else if (cfg.engine === 'gemini') {
            r = await synthesizeGeminiTts(cleanText, cfg, fetchImpl, { signal: effSig });
        }
        else if (cfg.engine === 'googlecloud') {
            r = await synthesizeGoogleCloudTts(cleanText, cfg, fetchImpl, { signal: effSig });
        }
        else if (cfg.engine === 'breeze') {
            r = await synthesizeBreezeTts(cleanText, cfg, fetchImpl, { signal: effSig });
        }
        else if (cfg.engine === 'fish') {
            r = await synthesizeFishDrama3(cleanText, cfg, fetchImpl, { signal: effSig });
        }
        else if (cfg.engine === 'dashscope') {
            r = await synthesizeDashscopeTts(cleanText, cfg, fetchImpl, { signal: effSig });
        }
        else if (cfg.engine === 'openai') {
            r = await synthesizeOpenAiTts(cleanText, cfg, fetchImpl, { signal: effSig });
        }
        else if (cfg.engine === 'gptsovits') {
            r = await synthesizeGptSovitsTts(cleanText, cfg, fetchImpl, { signal: effSig });
        }
        else {
            throw new Error(`不支持的 TTS 引擎: ${cfg.engine}`);
        }
        if (r?.buffer && used === cfg.engine) {
            rememberRecentTtsSynthBuffer(synthDedupKey, {
                buffer: r.buffer,
                ext: r.ext || '.mp3',
                mimeType: r.mimeType,
                engineUsed: used,
            });
        }
        return { result: r, engineUsed: used };
    };
    return runEngineOnce;
}
// Only include synthesis settings used by the selected provider. Generic defaults
// for Edge and Gemini are populated even when a different engine is active.
function engineSettings(cfg) {
    switch (cfg.engine) {
        case 'doubao': return [cfg.doubaoVoice, cfg.doubaoSpeedRatio, cfg.doubaoResourceId];
        case 'openai': return [cfg.openaiBaseUrl, cfg.openaiVoice, cfg.openaiModel, cfg.openaiPreserveMarkup];
        case 'gemini': return [cfg.geminiPlatform === 'vertex' ? 'vertex:' + cfg.geminiLocation : cfg.geminiBaseUrl, cfg.geminiVoice, cfg.geminiModel];
        case 'googlecloud': return [
            cfg.googlecloudBaseUrl,
            cfg.googlecloudVoice, cfg.googlecloudLanguageCode, cfg.googlecloudSpeakingRate, cfg.googlecloudPitch,
            cfg.googlecloudVolumeGainDb, cfg.googlecloudEffectsProfile,
        ];
        case 'breeze': return [
            cfg.breezeBaseUrl,
            cfg.breezeVoiceId, cfg.breezeModelId, cfg.breezeOutputFormat, cfg.breezeInstructions,
            cfg.breezeGuidanceScale, cfg.breezeSpeakerBoost,
        ];
        case 'fish': return [cfg.fishVoiceId, cfg.fishInstructions];
        case 'dashscope': return [
            cfg.dashscopeBaseUrl,
            cfg.dashscopeVoice, cfg.dashscopeModel, cfg.dashscopeInstruction, cfg.dashscopeFormat,
            cfg.dashscopeSampleRate, cfg.dashscopeRate, cfg.dashscopePitch, cfg.dashscopeVolume,
        ];
        case 'gptsovits': return [
            cfg.gptsovitsUrl,
            cfg.gptsovitsRefAudio, cfg.gptsovitsPromptText, cfg.gptsovitsPromptLang,
            cfg.gptsovitsTextLang, cfg.gptsovitsSplitMethod,
        ];
        default: return [cfg.voice];
    }
}
export function speechCacheKey(cfg, cleanText, roleName = '', instructions = '', edgeProvider = hostSpeech?.provider) {
    return buildShortPhraseTtsCacheKey({
        engine: cfg.engine === 'edge'
            ? ['edge', edgeProvider ? providerKey(edgeProvider) : edgeSpeechStatus(), cfg.fallbackToSystem].join(':')
            : cfg.engine,
        voice: JSON.stringify(engineSettings(cfg)),
        rate: cfg.rate,
        pitch: cfg.pitch,
        roleName,
        instructions,
        cleanText,
    });
}
function selectSpeechConfig(config, instructions, provider, log) {
    const cfg = { ...config };
    if (instructions) {
        cfg.breezeInstructions = instructions;
        cfg.fishInstructions = instructions;
        cfg.dashscopeInstruction = instructions;
    }
    // Cache the configured local voice as system. A transient failure of a configured
    // remote service still falls back per request and never poisons the provider cache.
    if (cfg.engine === 'edge' && cfg.fallbackToSystem && edgeSpeechStatus(provider) === 'unconfigured') {
        log('[tts] 未配置 Edge 语音服务，按回退设置使用本机系统音色。');
        cfg.engine = 'system';
    }
    return cfg;
}
export async function synthesizeSpeech({ edgeProvider = hostSpeech?.provider, text = '', config = {}, roleName = '', instructions = '', cacheDir = path.join(os.tmpdir(), 'hakimi-voice-cache'), fetchImpl = proxyAwareFetch, signal = null, log = () => { }, } = {}) {
    if (signal?.aborted)
        throw createTtsAbortError(signal);
    const resolvedRole = resolveRoleTtsConfig(config, roleName);
    const activeRoleName = resolvedRole.roleName || '';
    if (resolvedRole.blockedByStrictRole) {
        throw new Error(resolvedRole.strictBlockReason);
    }
    const cleanInst = cleanStr(instructions, 300);
    const cfg = selectSpeechConfig(resolvedRole.config, cleanInst, edgeProvider, log);
    const preserveMarkup = cfg.engine === 'fish' || (cfg.engine === 'openai' && cfg.openaiPreserveMarkup === true);
    const cleanText = cleanTextForTts(text, cfg.maxTextChars, preserveMarkup);
    if (!cleanText) {
        throw new Error('语音文本清洗后为空，请传入有效的中文或口语短句');
    }
    const displayText = preserveMarkup ? stripTtsPerformanceMarkup(cleanText) || cleanText : cleanText;
    const synthDedupKey = speechCacheKey(cfg, cleanText, activeRoleName, cleanInst, edgeProvider);
    const shortCacheEnabled = (!isRecord(config) || config.shortPhraseCache !== false) && isEligibleShortPhraseForTtsCache(cleanText);
    const shortCacheKey = shortCacheEnabled ? synthDedupKey : '';
    if (shortCacheKey) {
        const cachedHit = lookupShortPhraseTtsCache(shortCacheKey, { cacheDir });
        if (cachedHit?.filePath) {
            return {
                ok: true,
                filePath: cachedHit.filePath,
                fileName: cachedHit.fileName,
                mimeType: cachedHit.mimeType,
                bytes: cachedHit.bytes,
                engineUsed: cachedHit.engineUsed || cfg.engine,
                roleName: activeRoleName,
                hasRoleBinding: Boolean(resolvedRole.hasRoleBinding),
                strictRoleVoice: Boolean(resolvedRole.strictRoleVoice),
                cleanText,
                displayText,
                cached: true,
            };
        }
    }
    if (signal?.aborted)
        throw createTtsAbortError(signal);
    await fs.promises.mkdir(cacheDir, { recursive: true });
    schedulePruneVoiceCacheAsync(cacheDir);
    let result = null;
    let engineUsed = cfg.engine;
    const recentBufHit = lookupRecentTtsSynthBuffer(synthDedupKey);
    if (recentBufHit) {
        result = { buffer: recentBufHit.buffer, ext: recentBufHit.ext, mimeType: recentBufHit.mimeType };
        engineUsed = recentBufHit.engineUsed || cfg.engine;
    }
    else if (synthDedupKey && recentTtsSynthInFlight.has(synthDedupKey)) {
        const sharedOut = await raceWithAbortSignal(recentTtsSynthInFlight.get(synthDedupKey), signal);
        result = sharedOut.result;
        engineUsed = sharedOut.engineUsed;
    }
    else {
        const runEngineOnce = createEngineRunner(cfg, cleanText, cacheDir, fetchImpl, edgeProvider, log, synthDedupKey);
        const canShareInFlight = Boolean(synthDedupKey && !signal);
        if (canShareInFlight) {
            const p = runEngineOnce(null).finally(() => {
                if (recentTtsSynthInFlight.get(synthDedupKey) === p)
                    recentTtsSynthInFlight.delete(synthDedupKey);
            });
            recentTtsSynthInFlight.set(synthDedupKey, p);
            const out = await p;
            result = out.result;
            engineUsed = out.engineUsed;
        }
        else {
            const out = await runEngineOnce(signal);
            result = out.result;
            engineUsed = out.engineUsed;
        }
    }
    if (signal?.aborted)
        throw createTtsAbortError(signal);
    if (shortCacheKey && result?.buffer && engineUsed === cfg.engine) {
        storeShortPhraseTtsCache(shortCacheKey, {
            buffer: result.buffer,
            ext: result.ext || '.mp3',
            mimeType: result.mimeType,
            engineUsed,
        });
    }
    const fileName = `tts_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}${result.ext || '.mp3'}`;
    const filePath = path.join(cacheDir, fileName);
    await fs.promises.writeFile(filePath, result.buffer);
    return {
        ok: true,
        filePath,
        fileName,
        mimeType: result.mimeType,
        bytes: result.buffer.length,
        engineUsed,
        roleName: activeRoleName,
        hasRoleBinding: Boolean(resolvedRole.hasRoleBinding),
        strictRoleVoice: Boolean(resolvedRole.strictRoleVoice),
        cleanText,
        displayText,
    };
}
function xml(value) {
    return value
        .toWellFormed()
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&apos;');
}
/** Public Azure Speech REST service. Keep the resource key in the host, outside role data. */
export function createAzureSpeechProvider({ region, key, fetchImpl = fetch, }) {
    const id = region.trim().toLowerCase();
    const resourceKey = key.trim();
    if (!/^[a-z][a-z0-9]{1,47}$/.test(id) || !resourceKey || /[\r\n]/.test(resourceKey)) {
        throw new Error('请配置有效的 Azure 语音区域和资源密钥，或提供 edgeProvider。');
    }
    const url = 'https://' + id + '.tts.speech.microsoft.com/cognitiveservices/v1';
    return async ({ text, voice, rate, pitch, signal }) => {
        signal.throwIfAborted();
        const lang = /^([a-z]{2,3}-(?:[A-Z][a-z]{3}-)?[A-Z]{2})-/.exec(voice)?.[1] || 'zh-CN';
        const body = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="' +
            lang +
            '">' +
            '<voice name="' +
            xml(voice) +
            '"><prosody rate="' +
            xml(rate) +
            '" pitch="' +
            xml(pitch) +
            '">' +
            xml(text) +
            '</prosody></voice></speak>';
        const response = await fetchImpl(url, {
            method: 'POST',
            signal,
            redirect: 'error',
            credentials: 'omit',
            headers: {
                'Ocp-Apim-Subscription-Key': resourceKey,
                'Content-Type': 'application/ssml+xml',
                'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
                'User-Agent': 'HakimiPara/5.0',
            },
            body,
        });
        if (!response.ok) {
            try {
                await response.body?.cancel();
            }
            catch (cause) {
                fallbackChannel.publish('tts-engine:cleanup:createAzureSpeechProvider.cancel', cause);
            }
            throw new Error('Azure 语音服务请求失败 (HTTP ' + response.status + ')');
        }
        return readLimitedResponseBuffer(response, MAX_TTS_RESPONSE_BYTES, 'Azure Speech', signal);
    };
}
export async function synthesizeEdgeTts(text, { voice, rate, pitch, signal = null, edgeProvider = hostSpeech?.provider, timeoutMs } = {}) {
    signal?.throwIfAborted();
    const config = normalizeTtsConfig({ voice, rate, pitch });
    const provider = edgeProvider ??
        createAzureSpeechProvider({
            region: process.env.AZURE_SPEECH_REGION ?? '',
            key: process.env.AZURE_SPEECH_KEY ?? '',
        });
    return renderEdgeVoice(text, config, signal, provider, timeoutMs);
}
const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const WIN_EPOCH_SEC = 11644473600;
const SHA256_INITIAL = Uint32Array.from([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);
const SHA256_STATE = Uint32Array.from([
    0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
    0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
]);
const SHA256_SCHEDULE = Uint32Array.from([
    0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba,
    0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
    0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
    0xd258b060, 0x72766564,
]);
const SHA256_ROUND_CONSTANTS = Uint32Array.from([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_CONSTANTS = Uint32Array.from([
    ...SHA256_ROUND_CONSTANTS.slice(0, 14),
    SHA256_ADJUSTMENT,
    ...SHA256_ROUND_CONSTANTS.slice(15),
]);
const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;
const CS64_COEFFICIENTS = [
    [0xe82e91b1, 0xb32700d0],
    [0x44de24c6, 0x88dff51d],
    [0x3beb65bc, 0x29514038],
    [0xc89c5933, 0xb328cbdf],
    [0x8d1ec211, 0xd405b4d5],
    [0x314ef5d5, 0x26e55f3c],
    [0xe92491b1, 0x607801c6],
    [0xf0a5b9d5, 0x82b2c1fb],
    [0x06064cf3, 0xfa51a3da],
    [0xda79fa60, 0x207cc464],
    [0xbed20560, 0x3c3c74f3],
    [0x89f9c9f8, 0xd2d14b61],
    [0x35fa38c6, 0xbb04a2c1],
    [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;
function rotr32(v, n) {
    return ((v >>> n) | (v << (32 - n))) >>> 0;
}
function rol16(v) {
    return ((v << 16) | (v >>> 16)) >>> 0;
}
function sigma0(v) {
    return (rotr32(v, 7) ^ rotr32(v, 18) ^ (v >>> 3)) >>> 0;
}
function sigma1(v) {
    return (rotr32(v, 17) ^ rotr32(v, 19) ^ (v >>> 10)) >>> 0;
}
function sha256Rounds(state, words, firstRound = 0) {
    let a = state[0] ?? 0;
    let b = state[1] ?? 0;
    let c = state[2] ?? 0;
    let d = state[3] ?? 0;
    let e = state[4] ?? 0;
    let f = state[5] ?? 0;
    let g = state[6] ?? 0;
    let h = state[7] ?? 0;
    const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
    for (let i = firstRound; i < 64; i += 1) {
        const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
        const ch = ((e & f) ^ (~e & g)) >>> 0;
        const t1 = (h + s1 + ch + (constants[i] ?? 0) + (words[i] ?? 0)) >>> 0;
        const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
        const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        const t2 = (s0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
    }
    return [a, b, c, d, e, f, g, h];
}
function expandSha256Schedule(words, firstWord = 16) {
    for (let i = firstWord; i < 64; i += 1) {
        words[i] =
            (sigma1(words[i - 2] ?? 0) +
                (words[i - 7] ?? 0) +
                sigma0(words[i - 15] ?? 0) +
                (words[i - 16] ?? 0)) >>>
                0;
    }
}
function readUintBE(buf, offset, len) {
    let val = 0;
    for (let i = 0; i < len; i += 1) {
        val = (val * 256 + (buf[offset + i] ?? 0)) >>> 0;
    }
    return val >>> 0;
}
function drmSha256Digest(data) {
    if (data.length < 7)
        throw new Error('Token salt must contain at least seven bytes');
    const words0 = new Uint32Array(64);
    words0[14] = readUintBE(data, 0, 3);
    words0[15] = readUintBE(data, 3, 4);
    for (let i = 16; i < 30; i += 1) {
        let v = SHA256_SCHEDULE[i - 16] ?? 0;
        if (i - 2 >= 14) {
            const s1 = sigma1(words0[i - 2] ?? 0);
            v = (v + (i === 16 ? (s1 ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0 : s1)) >>> 0;
        }
        if (i - 7 >= 14) {
            v = (v + (words0[i - 7] ?? 0)) >>> 0;
        }
        if (i - 15 >= 14) {
            const s0 = sigma0(words0[i - 15] ?? 0);
            v = (v + (i === 29 ? (s0 ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0 : s0)) >>> 0;
        }
        words0[i] = v >>> 0;
    }
    words0[30] =
        (sigma1(words0[28] ?? 0) +
            (words0[23] ?? 0) +
            sigma0(words0[15] ?? 0) +
            (words0[14] ?? 0) +
            SHA256_ADJUSTMENT -
            (SHA256_ROUND_CONSTANTS[14] ?? 0)) >>>
            0;
    expandSha256Schedule(words0, 31);
    const working0 = sha256Rounds(SHA256_STATE, words0, 14);
    let state = Array.from({ length: 8 }, (_, idx) => ((SHA256_INITIAL[idx] ?? 0) + (working0[idx] ?? 0)) >>> 0);
    const rem = data.subarray(7);
    const totalBytes = 57 + data.length;
    const zeroPadLen = (55 - (totalBytes % 64) + 64) % 64;
    const padded = Buffer.alloc(rem.length + 1 + zeroPadLen + 8);
    rem.copy(padded, 0);
    padded[rem.length] = 0x80;
    padded.writeBigUInt64BE(BigInt(totalBytes) * 8n, padded.length - 8);
    const blockWords = new Uint32Array(64);
    for (let off = 0; off < padded.length; off += 64) {
        for (let j = 0; j < 16; j += 1) {
            blockWords[j] = padded.readUInt32BE(off + j * 4);
        }
        expandSha256Schedule(blockWords, 16);
        const working = sha256Rounds(state, blockWords, 0);
        state = state.map((x, idx) => (x + (working[idx] ?? 0)) >>> 0);
    }
    const out = Buffer.alloc(32);
    for (let i = 0; i < 8; i += 1)
        out.writeUInt32BE(state[i] ?? 0, i * 4);
    return out;
}
function wordsLe4Even(data) {
    const padLen = ((-data.length % 4) + 4) % 4;
    const buf = padLen ? Buffer.concat([data, Buffer.alloc(padLen)]) : data;
    const words = [];
    for (let off = 0; off < buf.length; off += 4) {
        words.push(buf.readUInt32LE(off));
    }
    if (words.length % 2 === 1)
        words.push(0);
    return words;
}
function drmCs64Digest(data, digest) {
    const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
    const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
    const factorA = Math.imul(keyA, CS64_FACTOR) >>> 0;
    const factorB = Math.imul(keyB, CS64_FACTOR) >>> 0;
    const terms = CS64_COEFFICIENTS.map(([coeff], idx) => Math.imul(coeff, idx % 2 === 0 ? factorA : factorB) >>> 0);
    const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset >>> 0);
    const prefixed = Buffer.concat([Buffer.from([0]), data]);
    const words = wordsLe4Even(prefixed);
    for (let idx = 0; idx < words.length; idx += 1) {
        const w = words[idx] ?? 0;
        let term = Math.imul(w, idx % 2 === 0 ? keyA : keyB) >>> 0;
        let offset = Math.imul(rol16(w), idx % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
        if (idx === 0) {
            term = (term + (Math.imul(CS64_ADJUSTMENT0, factorA) >>> 0)) >>> 0;
            offset = (offset + CS64_ADJUSTMENT1) >>> 0;
        }
        terms.push(term);
        offsets.push(offset);
    }
    let swapAcc = 0;
    let swapLast = 0;
    let state = 0;
    let acc = 0n;
    for (let idx = 0; idx < terms.length; idx += 2) {
        const x = terms[idx] ?? 0;
        const y = terms[idx + 1] ?? 0;
        let t = rol16(((offsets[idx] ?? 0) + x) >>> 0);
        let q = Math.imul(t, 0x76f50f34) >>> 0;
        swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;
        t = rol16(((offsets[idx + 1] ?? 0) + y) >>> 0);
        q = Math.imul(t, 0x1881ce3c) >>> 0;
        swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
        swapAcc = (swapAcc + swapLast) >>> 0;
        state = (Math.imul(state, keyA) + x) >>> 0;
        state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
        state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
        state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
        state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
        acc += BigInt(state);
        let tb = (Math.imul(state, keyB) + y) >>> 0;
        tb = Math.imul(rol16(tb), 0xa27416f5) >>> 0;
        tb = Math.imul(rol16(tb), 0xd38396ff) >>> 0;
        state = Math.imul(rol16(Math.imul(rol16(tb), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
        acc += BigInt(state);
    }
    const accLow = Number(acc & 0xffffffffn) >>> 0;
    const out = Buffer.alloc(8);
    out.writeUInt32LE((swapLast ^ state) >>> 0, 0);
    out.writeUInt32LE((swapAcc ^ accLow) >>> 0, 4);
    return { cs64Hex: out.toString('hex').toUpperCase() };
}
/**
 * 生成微软 Edge-TTS Sec-MS-GEC v2 令牌（格式：`<16 hex>-<64 hex>`）。
 */
export function generateSecMsGecV2(unixSeconds = null) {
    const baseSec = unixSeconds === null || unixSeconds === undefined ? Date.now() / 1000 : Number(unixSeconds);
    let ticks = baseSec + WIN_EPOCH_SEC;
    ticks -= ticks % 300;
    const ticks100Ns = BigInt(Math.round(ticks)) * 10000000n;
    const payload = Buffer.from(`${ticks100Ns.toString()}${EDGE_TRUSTED_CLIENT_TOKEN}`, 'ascii');
    const sha = drmSha256Digest(payload);
    const { cs64Hex } = drmCs64Digest(payload, sha);
    return `${cs64Hex}-${sha.toString('hex').toUpperCase()}`;
}
