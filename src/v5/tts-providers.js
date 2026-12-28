import { fallbackChannel } from '../runtime-error-telemetry.js';
import { proxyAwareFetch } from '../system-proxy.js';
import { GPTSOVITS_SPLIT_METHODS, DEFAULT_TTS_CONFIG } from './tts-config.js';
import { composeTtsSignal, MAX_TTS_RESPONSE_BYTES, detectTtsAudioFormat, readLimitedErrorSnippet, readLimitedResponseBuffer, } from './tts-runtime.js';
export async function synthesizeBreezeTts(text, cfg, fetchImpl = proxyAwareFetch, { signal = null } = {}) {
    const apiKey = String(cfg?.breezeApiKey || '').trim();
    if (!apiKey)
        throw new Error('BreezeBlue 云端语音尚未配置 API Key（xi-api-key）');
    const voiceId = String(cfg?.breezeVoiceId || '').trim();
    if (!voiceId)
        throw new Error('BreezeBlue 云端语音尚未配置 Voice ID（如 voc_...）');
    const rawBase = String(cfg?.breezeBaseUrl || '')
        .trim()
        .replace(/\/+$/, '') || 'https://api.breeze.blue/v1';
    const outputFormat = String(cfg?.breezeOutputFormat || DEFAULT_TTS_CONFIG.breezeOutputFormat)
        .trim()
        .toLowerCase() === 'wav'
        ? 'wav'
        : 'mp3';
    const encodedVoice = encodeURIComponent(voiceId);
    const baseEndpoint = /\/text-to-speech\/[^/?]+/i.test(rawBase)
        ? rawBase
        : /\/v\d+$/i.test(rawBase)
            ? `${rawBase}/text-to-speech/${encodedVoice}`
            : `${rawBase}/v1/text-to-speech/${encodedVoice}`;
    const endpoint = /[?&]output_format=/i.test(baseEndpoint)
        ? baseEndpoint
        : `${baseEndpoint}${baseEndpoint.includes('?') ? '&' : '?'}output_format=${encodeURIComponent(outputFormat)}`;
    const modelId = String(cfg?.breezeModelId || DEFAULT_TTS_CONFIG.breezeModelId).trim() || 'breeze-tts-2';
    const instructions = String(cfg?.breezeInstructions || '').trim();
    const guidanceScale = Number.isFinite(Number(cfg?.breezeGuidanceScale))
        ? Math.min(10.0, Math.max(1.0, Number(cfg.breezeGuidanceScale)))
        : 1.0;
    const useSpeakerBoost = cfg?.breezeSpeakerBoost !== false;
    const res = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
            'Content-Type': 'application/json',
            'xi-api-key': apiKey,
            Accept: 'audio/*',
        },
        body: JSON.stringify({
            text,
            model_id: modelId,
            ...(instructions ? { instructions } : {}),
            voice_settings: {
                guidance_scale: guidanceScale,
                use_speaker_boost: useSpeakerBoost,
            },
        }),
        signal: composeTtsSignal(signal, 45_000),
    });
    if (res?.status >= 300 && res?.status < 400) {
        throw new Error(`BreezeBlue TTS 拒绝重定向响应 (${res.status})，防止 xi-api-key 随跨源跳转泄露`);
    }
    if (!res?.ok) {
        const errText = await readLimitedErrorSnippet(res, 2048);
        throw new Error(`BreezeBlue TTS 请求失败 (${res?.status || 'err'}): ${errText.slice(0, 200)}`);
    }
    const respType = String(res.headers?.get?.('content-type') || '');
    if (/(?:text\/html|application\/json|text\/plain|application\/xml|text\/xml)/i.test(respType)) {
        throw new Error(`BreezeBlue TTS 返回非音频内容类型 (${respType})`);
    }
    const buffer = await readLimitedResponseBuffer(res, MAX_TTS_RESPONSE_BYTES, 'BreezeBlue TTS', signal);
    if (buffer.length < 256)
        throw new Error('BreezeBlue TTS 返回音频数据过小');
    const detected = detectTtsAudioFormat(buffer, respType, { strict: true });
    if (!detected) {
        throw new Error('BreezeBlue TTS 响应体未命中有效音频格式签名（已拒绝 HTML/JSON 或损坏响应）');
    }
    return {
        buffer,
        mimeType: detected.mimeType,
        ext: detected.ext,
    };
}
export async function synthesizeFishDrama3(text, cfg, fetchImpl = proxyAwareFetch, { signal = null } = {}) {
    const apiKey = String(cfg?.fishApiKey || '').trim();
    if (!apiKey)
        throw new Error('Fish Audio 尚未配置 API Key');
    const voiceId = String(cfg?.fishVoiceId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(voiceId)) {
        throw new Error('Fish Audio 尚未配置有效的音色 ID（reference_id）');
    }
    const direction = String(cfg?.fishInstructions || '')
        .replace(/[\[\]\r\n]+/g, ' ')
        .trim();
    const finalText = direction ? `[${direction}] ${text}` : text;
    const res = await fetchImpl('https://api.fish.audio/v1/tts', {
        method: 'POST',
        redirect: 'error',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            model: 'drama-3',
            Accept: 'audio/*',
        },
        body: JSON.stringify({
            text: finalText,
            reference_id: voiceId,
            format: 'mp3',
        }),
        signal: composeTtsSignal(signal, 45_000),
    });
    if (res?.status >= 300 && res?.status < 400) {
        try {
            await res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:synthesizeFishDrama3.cancel', cause);
        }
        throw new Error(`Fish Audio TTS 拒绝重定向响应 (${res.status})，防止 API Key 随跨源跳转泄露`);
    }
    if (!res?.ok) {
        try {
            await res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:synthesizeFishDrama3.cancel', cause);
        }
        const status = Number(res?.status) || 0;
        const reasonMap = {
            401: 'API Key 无效或已过期 (401)',
            402: '账户余额或并发额度不足 (402)',
            403: '无权访问该模型或音色 (403)',
            422: '请求参数或音色 reference_id 无效 (422)',
            429: '请求过于频繁，触发限流 (429)',
        };
        const reason = reasonMap[status] || `HTTP ${res?.status || 'err'}`;
        throw new Error(`Fish Audio TTS 请求失败：${reason}`);
    }
    const respType = String(res.headers?.get?.('content-type') || '');
    if (/(?:text\/html|application\/json|text\/plain|application\/xml|text\/xml)/i.test(respType)) {
        try {
            await res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:synthesizeFishDrama3.cancel', cause);
        }
        throw new Error(`Fish Audio TTS 返回非音频内容类型 (${respType})`);
    }
    const buffer = await readLimitedResponseBuffer(res, MAX_TTS_RESPONSE_BYTES, 'Fish Audio TTS', signal);
    if (buffer.length < 256)
        throw new Error('Fish Audio TTS 返回音频数据过小');
    const detected = detectTtsAudioFormat(buffer, respType, { strict: true });
    if (!detected) {
        throw new Error('Fish Audio TTS 响应体未命中有效音频格式签名（已拒绝 HTML/JSON 或损坏响应）');
    }
    return {
        buffer,
        mimeType: detected.mimeType,
        ext: detected.ext,
    };
}
function assertSafeDashscopeDownloadUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || '').trim());
    }
    catch {
        throw new Error('阿里云百炼 TTS 返回的音频下载链接格式无效');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(`阿里云百炼 TTS 音频下载仅支持 HTTP/HTTPS 协议 (${parsed.protocol})`);
    }
    const host = String(parsed.hostname || '')
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
    if (!host ||
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host === '::1' ||
        host === '0.0.0.0' ||
        /^(?:127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
        /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
        /^(?:fc|fd|fe80:)/i.test(host) ||
        /^::ffff:(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(host)) {
        throw new Error('阿里云百炼 TTS 拒绝访问内网或回环音频下载链接');
    }
    return parsed.toString();
}
function buildDashscopeInput(cfg, text, voice) {
    const format = String(cfg?.dashscopeFormat || 'mp3')
        .trim()
        .toLowerCase() === 'wav'
        ? 'wav'
        : 'mp3';
    const sampleRate = Number.isFinite(Number(cfg?.dashscopeSampleRate))
        ? Math.min(48000, Math.max(8000, Math.round(Number(cfg.dashscopeSampleRate))))
        : DEFAULT_TTS_CONFIG.dashscopeSampleRate;
    const instruction = String(cfg?.dashscopeInstruction || '').trim();
    const input = {
        text,
        voice,
        format,
        sample_rate: sampleRate,
        ...(instruction ? { instruction } : {}),
    };
    if (cfg?.dashscopeRate !== undefined && Number.isFinite(Number(cfg.dashscopeRate))) {
        input.rate = Math.min(2.0, Math.max(0.5, Number(cfg.dashscopeRate)));
    }
    if (cfg?.dashscopePitch !== undefined && Number.isFinite(Number(cfg.dashscopePitch))) {
        input.pitch = Math.min(2.0, Math.max(0.5, Number(cfg.dashscopePitch)));
    }
    if (cfg?.dashscopeVolume !== undefined && Number.isFinite(Number(cfg.dashscopeVolume))) {
        input.volume = Math.min(100, Math.max(0, Math.round(Number(cfg.dashscopeVolume))));
    }
    return { format, input };
}
export async function synthesizeDashscopeTts(text, cfg, fetchImpl = proxyAwareFetch, { signal = null } = {}) {
    const apiKey = String(cfg?.dashscopeApiKey || '').trim();
    if (!apiKey)
        throw new Error('阿里云百炼（DashScope）尚未配置 API Key');
    const voice = String(cfg?.dashscopeVoice || '').trim();
    if (!voice)
        throw new Error('阿里云百炼（DashScope）尚未配置有效的音色（Voice）');
    const model = String(cfg?.dashscopeModel || DEFAULT_TTS_CONFIG.dashscopeModel).trim() ||
        DEFAULT_TTS_CONFIG.dashscopeModel;
    const rawBase = String(cfg?.dashscopeBaseUrl || DEFAULT_TTS_CONFIG.dashscopeBaseUrl)
        .trim()
        .replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(rawBase)) {
        throw new Error('阿里云百炼（DashScope）Base URL 无效');
    }
    const endpoint = /\/services\/audio\/tts\/SpeechSynthesizer$/i.test(rawBase)
        ? rawBase
        : /\/api\/v1$/i.test(rawBase)
            ? `${rawBase}/services/audio/tts/SpeechSynthesizer`
            : `${rawBase}/api/v1/services/audio/tts/SpeechSynthesizer`;
    const { format, input } = buildDashscopeInput(cfg, text, voice);
    const res = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model, input }),
        signal: composeTtsSignal(signal, 45_000),
    });
    if (res?.status >= 300 && res?.status < 400) {
        try {
            await res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:synthesizeDashscopeTts.cancel', cause);
        }
        throw new Error(`阿里云百炼 TTS 拒绝重定向响应 (${res.status})，防止 API Key 随跨源跳转泄露`);
    }
    if (!res?.ok) {
        const errText = await readLimitedErrorSnippet(res, 2048);
        throw new Error(`阿里云百炼 TTS 请求失败 (${res?.status || 'err'}): ${errText.slice(0, 200)}`);
    }
    const respType = String(res.headers?.get?.('content-type') || '').toLowerCase();
    const rawBuf = await readLimitedResponseBuffer(res, MAX_TTS_RESPONSE_BYTES, '阿里云百炼 TTS', signal);
    if (!respType.includes('application/json')) {
        const directDetected = detectTtsAudioFormat(rawBuf, respType, { strict: true });
        if (directDetected && rawBuf.length >= 256) {
            return {
                buffer: rawBuf,
                mimeType: directDetected.mimeType,
                ext: directDetected.ext,
            };
        }
    }
    let payload = null;
    try {
        payload = JSON.parse(rawBuf.toString('utf8'));
    }
    catch {
        throw new Error(`阿里云百炼 TTS 返回无法解析的响应 (${respType || 'unknown'})`);
    }
    if (payload?.code && !payload?.output?.audio) {
        throw new Error(`阿里云百炼 TTS 合成失败 [${payload.code}]: ${String(payload.message || '').slice(0, 180)}`);
    }
    const audioObj = payload?.output?.audio;
    const b64Data = typeof audioObj?.data === 'string' ? audioObj.data.trim() : '';
    if (b64Data) {
        const buffer = Buffer.from(b64Data, 'base64');
        if (buffer.length > MAX_TTS_RESPONSE_BYTES) {
            throw new Error(`阿里云百炼 TTS Base64 音频体积超限 (${buffer.length} > ${MAX_TTS_RESPONSE_BYTES} 字节)`);
        }
        if (buffer.length < 256)
            throw new Error('阿里云百炼 TTS 返回 Base64 音频数据过小');
        const detected = detectTtsAudioFormat(buffer, format === 'wav' ? 'audio/wav' : 'audio/mpeg', {
            strict: true,
        });
        if (!detected)
            throw new Error('阿里云百炼 TTS Base64 数据未命中有效音频格式签名');
        return { buffer, mimeType: detected.mimeType, ext: detected.ext };
    }
    const audioUrl = typeof audioObj?.url === 'string' ? audioObj.url.trim() : '';
    if (!audioUrl) {
        throw new Error('阿里云百炼 TTS 响应未包含有效的 output.audio.url 或 output.audio.data');
    }
    const safeAudioUrl = assertSafeDashscopeDownloadUrl(audioUrl);
    const dlRes = await fetchImpl(safeAudioUrl, {
        method: 'GET',
        redirect: 'error',
        headers: { Accept: 'audio/*' },
        signal: composeTtsSignal(signal, 45_000),
    });
    if (dlRes?.status >= 300 && dlRes?.status < 400) {
        try {
            await dlRes?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:synthesizeDashscopeTts.cancel', cause);
        }
        throw new Error(`阿里云百炼 TTS 音频下载拒绝重定向响应 (${dlRes.status})`);
    }
    if (!dlRes?.ok) {
        const errText = await readLimitedErrorSnippet(dlRes, 2048);
        throw new Error(`阿里云百炼 TTS 音频下载失败 (${dlRes?.status || 'err'}): ${errText.slice(0, 180)}`);
    }
    const dlType = String(dlRes.headers?.get?.('content-type') || '').toLowerCase();
    const dlBuf = await readLimitedResponseBuffer(dlRes, MAX_TTS_RESPONSE_BYTES, '阿里云百炼 TTS 音频', signal);
    if (dlBuf.length < 256)
        throw new Error('阿里云百炼 TTS 下载音频数据过小');
    const detected = detectTtsAudioFormat(dlBuf, dlType, { strict: true });
    if (!detected) {
        throw new Error('阿里云百炼 TTS 下载内容未命中有效音频格式签名（已拒绝 HTML/JSON 或损坏响应）');
    }
    return { buffer: dlBuf, mimeType: detected.mimeType, ext: detected.ext };
}
export async function synthesizeGptSovitsTts(text, cfg, fetchImpl = proxyAwareFetch, { signal = null } = {}) {
    const endpoint = String(cfg?.gptsovitsUrl || DEFAULT_TTS_CONFIG.gptsovitsUrl).trim();
    if (!/^https?:\/\//i.test(endpoint)) {
        throw new Error('GPT-SoVITS / 本地 HTTP TTS 地址无效');
    }
    const splitMethodRaw = String(cfg?.gptsovitsSplitMethod || '').trim();
    const textSplitMethod = GPTSOVITS_SPLIT_METHODS.includes(splitMethodRaw) ? splitMethodRaw : 'cut0';
    const body = {
        text,
        text_lang: String(cfg?.gptsovitsTextLang || 'zh').trim(),
        prompt_lang: String(cfg?.gptsovitsPromptLang || 'zh').trim(),
        text_split_method: textSplitMethod,
        media_type: 'wav',
    };
    if (cfg?.gptsovitsRefAudio)
        body.ref_audio_path = String(cfg.gptsovitsRefAudio).trim();
    if (cfg?.gptsovitsPromptText)
        body.prompt_text = String(cfg.gptsovitsPromptText).trim();
    const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: composeTtsSignal(signal, 60_000),
    });
    if (!res?.ok) {
        const errText = await readLimitedErrorSnippet(res, 2048);
        throw new Error(`GPT-SoVITS 请求失败 (${res?.status || 'err'}): ${errText.slice(0, 180)}`);
    }
    const buffer = await readLimitedResponseBuffer(res, MAX_TTS_RESPONSE_BYTES, 'GPT-SoVITS TTS', signal);
    if (buffer.length < 256)
        throw new Error('GPT-SoVITS 返回音频为空');
    const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
    const detected = detectTtsAudioFormat(buffer, ct, { strict: true });
    if (!detected)
        throw new Error('GPT-SoVITS 返回非有效音频数据');
    const isMp3 = detected.ext === '.mp3' || ct.includes('mpeg') || ct.includes('mp3');
    return {
        buffer,
        mimeType: detected.mimeType || (isMp3 ? 'audio/mpeg' : 'audio/wav'),
        ext: detected.ext || (isMp3 ? '.mp3' : '.wav'),
    };
}
