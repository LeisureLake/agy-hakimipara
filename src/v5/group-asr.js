import { DEFAULT_SMART_CHIME_CONFIG, normalizeSmartChimeConfig, DEFAULT_LOCAL_ASR_ENDPOINT, } from './smart-chime-config.js';
import { proxyAwareFetch } from '../system-proxy.js';
import { fallbackChannel } from './group-interactions.js';
export function cleanSenseVoiceTranscript(rawText) {
    if (typeof rawText !== 'string')
        return '';
    return rawText
        .replace(/<\|[^|>]{1,40}\|>/g, ' ')
        .replace(/[\u0000-\u001F\u007F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
function extractTextFromAsrJson(payload) {
    if (!payload)
        return '';
    if (typeof payload === 'string')
        return cleanSenseVoiceTranscript(payload);
    if (typeof payload.text === 'string' && payload.text.trim()) {
        return cleanSenseVoiceTranscript(payload.text);
    }
    if (Array.isArray(payload.result) && payload.result.length > 0) {
        const joined = payload.result
            .map((item) => {
            if (typeof item === 'string')
                return item;
            if (item && typeof item === 'object') {
                return item.clean_text || item.text || item.transcript || item.sentence || '';
            }
            return '';
        })
            .filter(Boolean)
            .join(' ');
        if (joined.trim())
            return cleanSenseVoiceTranscript(joined);
    }
    if (payload.data && typeof payload.data === 'object') {
        const sub = extractTextFromAsrJson(payload.data);
        if (sub)
            return sub;
    }
    if (Array.isArray(payload.results) && payload.results.length > 0) {
        const sub = extractTextFromAsrJson({ result: payload.results });
        if (sub)
            return sub;
    }
    return '';
}
const _asrEndpointCooldownUntil = new Map();
const _asrEndpointVerifiedAlive = new Set();
const ASR_OFFLINE_COOLDOWN_MS = 60_000;
export function resetAsrEndpointCooldown() {
    _asrEndpointCooldownUntil.clear();
    _asrEndpointVerifiedAlive.clear();
}
export async function callSenseVoiceAsr({ audioBuffer, fileName = 'voice.wav', mimeType = 'audio/wav', config = DEFAULT_SMART_CHIME_CONFIG, fetchFn = proxyAwareFetch, enableCircuitBreaker = fetchFn === proxyAwareFetch, } = {}) {
    if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
        throw new Error('empty_audio_buffer');
    }
    const cfg = normalizeSmartChimeConfig(config);
    const endpoint = String(cfg.asrEndpoint || '').trim();
    if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
        throw new Error('invalid_asr_endpoint');
    }
    if (enableCircuitBreaker) {
        const cooldownUntil = _asrEndpointCooldownUntil.get(endpoint) || 0;
        if (cooldownUntil > Date.now()) {
            throw new Error('asr_endpoint_cooldown');
        }
    }
    const isOpenAiStyle = /\/audio\/transcriptions(?:\?|$)/i.test(endpoint);
    const isUnverifiedDefaultLocal = endpoint === DEFAULT_LOCAL_ASR_ENDPOINT && !_asrEndpointVerifiedAlive.has(endpoint);
    const effectiveTimeoutMs = isUnverifiedDefaultLocal ? Math.min(cfg.asrTimeoutMs, 2500) : cfg.asrTimeoutMs;
    const sendMultipart = async (useOpenAiFields) => {
        const form = new FormData();
        const blob = new Blob([new Uint8Array(audioBuffer)], { type: mimeType || 'audio/wav' });
        if (useOpenAiFields) {
            form.append('file', blob, fileName || 'voice.wav');
            form.append('model', cfg.asrModel || 'FunAudioLLM/SenseVoiceSmall');
        }
        else {
            form.append('files', blob, fileName || 'voice.wav');
            form.append('keys', 'voice_0');
            form.append('lang', 'auto');
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);
        try {
            const resp = await fetchFn(endpoint, {
                method: 'POST',
                body: form,
                signal: controller.signal,
            });
            _asrEndpointVerifiedAlive.add(endpoint);
            _asrEndpointCooldownUntil.delete(endpoint);
            const rawBody = await resp.text();
            return { ok: resp.ok, status: resp.status, rawBody };
        }
        catch (netErr) {
            if (enableCircuitBreaker) {
                _asrEndpointCooldownUntil.set(endpoint, Date.now() + ASR_OFFLINE_COOLDOWN_MS);
            }
            throw netErr;
        }
        finally {
            clearTimeout(timer);
        }
    };
    let res = await sendMultipart(isOpenAiStyle);
    if (!res.ok && (res.status === 400 || res.status === 422)) {
        res = await sendMultipart(!isOpenAiStyle);
    }
    if (!res.ok) {
        throw new Error(`asr_http_${res.status}: ${String(res.rawBody || '').slice(0, 160)}`);
    }
    let parsed = null;
    try {
        parsed = JSON.parse(res.rawBody);
    }
    catch {
        parsed = res.rawBody;
    }
    const text = extractTextFromAsrJson(parsed);
    return { text, endpoint, engine: isOpenAiStyle ? 'openai-asr' : 'sensevoice' };
}
function replaceFirstVoicePlaceholderSC(content, formatted) {
    const src = String(content ?? '');
    if (!src)
        return formatted;
    const voiceTagRe = /\[语音(?::[^\]]*)?\]/;
    if (voiceTagRe.test(src)) {
        return src.replace(voiceTagRe, formatted);
    }
    return `${src} ${formatted}`.trim();
}
export function applyVoiceTranscripts(content, transcripts) {
    let result = String(content ?? '');
    for (const { text } of transcripts) {
        result = replaceFirstVoicePlaceholderSC(result, `[语音转写: ${text}]`);
    }
    return result;
}
async function voiceCall(bot, action, params, timeout) {
    let timer;
    try {
        return await Promise.race([
            bot.call(action, params),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(action + '_timeout')), timeout);
            }),
        ]);
    }
    finally {
        clearTimeout(timer);
    }
}
// Overlap only the existing local OneBot fallback. A file-only response
// is kept for the normal ASR path and never displaces a native transcript.
async function firstVoiceText(native, pressure, readRecord, canReadVoice) {
    if (!pressure)
        return native;
    const started = Date.now();
    let timer;
    const fallback = Promise.withResolvers();
    const request = () => {
        timer = setTimeout(async () => {
            try {
                if (!canReadVoice())
                    return;
                const info = await readRecord();
                if (cleanSenseVoiceTranscript(info?.text ?? info?.data?.text ?? '')) {
                    fallback.resolve({ fromRecord: true, info });
                }
            }
            catch (cause) {
                /* Native request can still succeed. */
                fallbackChannel.publish('group-enhancements:lookup:request.readRecord', cause);
            }
        }, Math.max(0, 300 - (Date.now() - started)));
    };
    if (pressure.aborted)
        request();
    else
        pressure.addEventListener('abort', request, { once: true });
    try {
        return await Promise.race([native, fallback.promise]);
    }
    finally {
        clearTimeout(timer);
        pressure.removeEventListener('abort', request);
    }
}
async function readQqVoice(media, idx, bot, { messageId, queuePressure, stillQueued, canReadVoice, }) {
    let recognized = '', source = '';
    if (!globalThis.__catVoicePttSkipMap) {
        globalThis.__catVoicePttSkipMap = new WeakMap();
    }
    const hasFile = media.file && !/^base64:\/\//i.test(String(media.file));
    let record;
    const readRecord = () => (record ??= voiceCall(bot, 'get_record', {
        file: String(media.file),
        out_format: 'wav',
    }, 2500).catch(() => null));
    const pttSkipState = globalThis.__catVoicePttSkipMap.get(bot) || { fails: 0, skipUntil: 0 };
    if (idx === 0 &&
        messageId != null &&
        String(messageId).trim() !== '' &&
        pttSkipState.skipUntil <= Date.now()) {
        try {
            const numId = Number(messageId);
            const native = voiceCall(bot, 'voice_msg_to_text', {
                message_id: Number.isSafeInteger(numId) ? numId : String(messageId),
            }, 2000).then((info) => ({ info, fromRecord: false }));
            const { info, fromRecord } = await firstVoiceText(native, hasFile ? queuePressure : null, readRecord, () => canReadVoice() && stillQueued());
            if (!fromRecord)
                globalThis.__catVoicePttSkipMap.set(bot, { fails: 0, skipUntil: 0 });
            const qqTxt = cleanSenseVoiceTranscript(info?.text ?? info?.data?.text ?? '');
            if (qqTxt) {
                recognized = qqTxt;
                source = fromRecord ? 'qq-get-record' : 'qq-ptt';
            }
        }
        catch (pttErr) {
            const msg = String(pttErr?.message ?? pttErr ?? '');
            const isUnsupported = /1404|404|not[_\s-]?found|unsupported|unknown[_\s-]?action/i.test(msg);
            const nextFails = pttSkipState.fails + 1;
            if (isUnsupported || nextFails >= 2) {
                globalThis.__catVoicePttSkipMap.set(bot, {
                    fails: nextFails,
                    skipUntil: Date.now() + 10 * 60_000,
                });
            }
            else {
                globalThis.__catVoicePttSkipMap.set(bot, { fails: nextFails, skipUntil: 0 });
            }
        }
    }
    if (!recognized && hasFile && canReadVoice()) {
        try {
            const recInfo = await readRecord();
            const recTxt = cleanSenseVoiceTranscript(recInfo?.text ?? recInfo?.data?.text ?? '');
            if (recTxt) {
                recognized = recTxt;
                source = 'qq-get-record';
            }
            else if (recInfo && typeof recInfo === 'object') {
                if (!media.base64 && typeof recInfo.base64 === 'string' && recInfo.base64.trim()) {
                    media.base64 = recInfo.base64.trim();
                }
                if (!media.url && typeof recInfo.url === 'string' && /^https?:\/\//i.test(recInfo.url)) {
                    media.url = recInfo.url.trim();
                }
                if (!media.resolvedFile && typeof recInfo.file === 'string' && recInfo.file.trim()) {
                    media.resolvedFile = recInfo.file.trim();
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('group-enhancements:lookup:transcribeIncomingVoiceSegments.readRecord', cause);
        }
    }
    return { recognized, source };
}
function recordMedia(segData) {
    return {
        kind: 'audio',
        file: String(segData.file ?? ''),
        url: String(segData.url ?? ''),
        inlineText: String(segData.text ?? segData.transcript ?? segData.asr_text ?? ''),
    };
}
export async function transcribeIncomingVoiceSegments({ queuePressure = null, stillQueued = () => true, canReadVoice = () => true, segments = [], mediaList = [], plainContent = '', textContent = '', messageId = null, sessionKey = '', channel = 'qq', bot = null, config = DEFAULT_SMART_CHIME_CONFIG, resolveAudioPayload = null, fetchFn = proxyAwareFetch, log = null, } = {}) {
    const cfg = normalizeSmartChimeConfig(config);
    if (!cfg.autoAsrEnabled) {
        return { transcribed: false, transcripts: [], plainContent, textContent };
    }
    const audioMedias = Array.isArray(mediaList) ? mediaList.filter((m) => m && m.kind === 'audio') : [];
    const recordSegs = Array.isArray(segments) ? segments.filter((s) => s && s.type === 'record') : [];
    if (audioMedias.length + recordSegs.length === 0) {
        return { transcribed: false, transcripts: [], plainContent, textContent };
    }
    const targetCount = audioMedias.length || recordSegs.length;
    const transcripts = [];
    for (let idx = 0; idx < targetCount; idx++) {
        if (!canReadVoice())
            break;
        const segData = recordSegs[idx]?.data ?? {};
        const media = audioMedias[idx] || recordMedia(segData);
        let recognized = cleanSenseVoiceTranscript(media.transcript || media.inlineText || segData.text || segData.transcript || segData.asr_text || '');
        let source = recognized ? 'segment' : '';
        if (!recognized && channel === 'qq' && bot && typeof bot.call === 'function') {
            ({ recognized, source } = await readQqVoice(media, idx, bot, {
                messageId,
                queuePressure,
                stillQueued,
                canReadVoice,
            }));
        }
        if (!canReadVoice())
            break;
        if (!recognized && cfg.asrEndpoint && typeof resolveAudioPayload === 'function') {
            try {
                const payload = await resolveAudioPayload(media, idx);
                if (canReadVoice() && payload && Buffer.isBuffer(payload.buffer) && payload.buffer.length > 0) {
                    const asrOut = await callSenseVoiceAsr({
                        audioBuffer: payload.buffer,
                        fileName: payload.fileName || `qq_voice_${idx}.wav`,
                        mimeType: payload.mimeType || 'audio/wav',
                        config: cfg,
                        fetchFn,
                    });
                    if (asrOut?.text) {
                        recognized = asrOut.text;
                        source = asrOut.engine || 'sensevoice';
                    }
                }
            }
            catch (err) {
                if (typeof log === 'function') {
                    log(`[asr] ${sessionKey || channel} 语音识别跳过（${err?.message ?? err}）`);
                }
            }
        }
        if (!canReadVoice())
            break;
        if (recognized) {
            media.transcript = recognized;
            media.asrSource = source;
            transcripts.push({ text: recognized, source });
            if (typeof log === 'function') {
                log(`[asr] ${sessionKey || channel} 语音转文字成功 (${source}): ${recognized.slice(0, 80)}`);
            }
        }
    }
    return {
        transcribed: transcripts.length > 0,
        transcripts,
        plainContent: applyVoiceTranscripts(plainContent, transcripts),
        textContent: applyVoiceTranscripts(textContent, transcripts),
    };
}
