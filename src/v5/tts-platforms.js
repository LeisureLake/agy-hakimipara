import { fallbackChannel } from '../runtime-error-telemetry.js';
import { vertexSpeech } from './vertex-tts.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { proxyAwareFetch } from '../system-proxy.js';
import { DEFAULT_TTS_CONFIG } from './tts-config.js';
import { createTtsAbortError, isTtsAbortError, composeTtsSignal, raceWithAbortSignal, readLimitedErrorSnippet, } from './tts-runtime.js';
const execFileAsync = promisify(execFile);
function systemVoiceParameters(voice, rate, pitch) {
    const locale = /^([a-z]{2,3}-[A-Z]{2})-/.exec(voice)?.[1] ?? 'zh-CN';
    return {
        HAKIMI_TTS_LOCALE: locale,
        HAKIMI_TTS_VOICE: voice.slice(0, 100),
        HAKIMI_TTS_RATE: /^[+-]?\d{1,3}%$/.test(rate) ? rate : '+0%',
        HAKIMI_TTS_PITCH: /^[+-]?\d{1,2}Hz$/.test(pitch) ? pitch : '+0Hz',
    };
}
async function systemAudio(file, minBytes, error, signal) {
    const bytes = await fs.promises.readFile(file, { signal: signal ?? undefined }).catch((e) => {
        if (signal?.aborted)
            throw createTtsAbortError(signal);
        if (e.code === 'ENOENT')
            throw new Error(error);
        throw e;
    });
    if (bytes.length < minBytes)
        throw new Error(error);
    return bytes;
}
export async function synthesizeSystemTts(text, outDir, { timeoutMs = 25000, signal = null, voice = '', rate = '', pitch = '' } = {}) {
    if (signal?.aborted)
        throw createTtsAbortError(signal);
    const id = `tts_sys_${crypto.randomBytes(6).toString('hex')}`;
    if (process.platform === 'win32') {
        const outFile = path.join(outDir, `${id}.wav`);
        const psScript = [
            'Add-Type -AssemblyName System.Speech;',
            '$t=$env:HAKIMI_TTS_TEXT;',
            '$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;',
            'try {',
            '$voices=$s.GetInstalledVoices()|Where-Object{$_.Enabled}|ForEach-Object{$_.VoiceInfo};',
            '$voice=$voices|Where-Object{$_.Name -eq $env:HAKIMI_TTS_VOICE}|Select-Object -First 1;',
            'if(!$voice){$voice=$voices|Where-Object{$_.Culture.Name -eq $env:HAKIMI_TTS_LOCALE}|Select-Object -First 1};',
            'if(!$voice){$voice=$voices|Where-Object{$_.Culture.Name.Split("-")[0] -eq $env:HAKIMI_TTS_LOCALE.Split("-")[0]}|Select-Object -First 1};',
            'if($voice){$s.SelectVoice($voice.Name)};',
            '$s.SetOutputToWaveFile($env:HAKIMI_TTS_OUT);',
            'if($env:HAKIMI_TTS_RATE -eq "+0%" -and $env:HAKIMI_TTS_PITCH -eq "+0Hz"){$s.Speak($t)}else{',
            '$body=[System.Security.SecurityElement]::Escape($t);',
            `$ssml='<speak xmlns="http://www.w3.org/2001/10/synthesis" version="1.0" xml:lang="{0}"><prosody rate="{1}" pitch="{2}">{3}</prosody></speak>';`,
            '$s.SpeakSsml(($ssml -f $s.Voice.Culture.Name,$env:HAKIMI_TTS_RATE,$env:HAKIMI_TTS_PITCH,$body))}',
            '}finally{$s.Dispose()};',
        ].join('');
        try {
            await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
                timeout: timeoutMs,
                signal: signal || undefined,
                windowsHide: true,
                env: { ...process.env, ...systemVoiceParameters(voice, rate, pitch), HAKIMI_TTS_TEXT: text, HAKIMI_TTS_OUT: outFile },
            });
            if (signal?.aborted)
                throw createTtsAbortError(signal);
            const buffer = await systemAudio(outFile, 512, 'Windows 系统语音生成失败', signal);
            return { buffer, mimeType: 'audio/wav', ext: '.wav' };
        }
        finally {
            try {
                await fs.promises.rm(outFile, { force: true });
            }
            catch (cause) {
                fallbackChannel.publish('tts-engine:cleanup:synthesizeSystemTts.unlinkSync', cause);
            }
        }
    }
    if (process.platform === 'darwin') {
        const outFile = path.join(outDir, `${id}.m4a`);
        try {
            await execFileAsync('say', ['-o', outFile, '--data-format=aac', text], {
                timeout: timeoutMs,
                signal: signal || undefined,
            });
            if (signal?.aborted)
                throw createTtsAbortError(signal);
            const buffer = await systemAudio(outFile, 256, 'macOS say 语音生成失败', signal);
            return { buffer, mimeType: 'audio/mp4', ext: '.m4a' };
        }
        finally {
            try {
                await fs.promises.rm(outFile, { force: true });
            }
            catch (cause) {
                fallbackChannel.publish('tts-engine:cleanup:synthesizeSystemTts.unlinkSync', cause);
            }
        }
    }
    throw new Error('当前平台未提供系统语音兜底');
}
export function volcanoResourceFor(voiceType = '') {
    return /uranus/i.test(String(voiceType || '')) ? 'seed-tts-2.0' : 'seed-tts-1.0';
}
export function splitJsonObjects(raw = '') {
    const s = String(raw || '');
    const out = [];
    let depth = 0;
    let start = -1;
    let inStr = false;
    let esc = false;
    for (let i = 0; i < s.length; i += 1) {
        const ch = s[i];
        if (inStr) {
            if (esc)
                esc = false;
            else if (ch === '\\')
                esc = true;
            else if (ch === '"')
                inStr = false;
            continue;
        }
        if (ch === '"') {
            inStr = true;
            continue;
        }
        if (ch === '{') {
            if (depth === 0)
                start = i;
            depth += 1;
        }
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0 && start >= 0) {
                out.push(s.slice(start, i + 1));
                start = -1;
            }
        }
    }
    return out;
}
function volcanoHint(code, message) {
    const m = String(message || '');
    const n = Number(code) || 0;
    if (n === 45000010 || /Invalid X-Api-Key/i.test(m)) {
        return '豆包 API Key 无效：请确认复制自火山「语音技术 → 设置 → API Key」（与方舟大模型 Key 不通用），刚建 Key 请稍等 1~2 分钟再试';
    }
    if (n === 45000030 || /resource not granted/i.test(m)) {
        return '该音色对应的模型版本未开通 (45000030)：id 含 uranus 走 seed-tts-2.0，含 moon/mars 走 seed-tts-1.0，请在火山控制台开通对应版本';
    }
    if (n === 55000000 || /mismatched with speaker/i.test(m)) {
        return '音色 ID 与资源版本不匹配：uranus 音色需配 seed-tts-2.0，moon/mars 需配 seed-tts-1.0';
    }
    if (n === 40402003 || /TTSExceededTextLimit/i.test(m)) {
        return '单条文本过长，超出豆包单次合成上限，请精简短句';
    }
    if (/concurrency|quota/i.test(m)) {
        return '豆包语音并发或额度已用尽，请稍后再试';
    }
    return '';
}
export async function synthesizeDoubaoTts(text, cfg, fetchImpl = proxyAwareFetch, { signal = null } = {}) {
    const apiKey = String(cfg?.doubaoApiKey || '').trim();
    if (!apiKey)
        throw new Error('豆包语音尚未配置 API Key');
    const speaker = String(cfg?.doubaoVoice || DEFAULT_TTS_CONFIG.doubaoVoice).trim();
    const resourceId = String(cfg?.doubaoResourceId || '').trim() || volcanoResourceFor(speaker);
    const speed = Number(cfg?.doubaoSpeedRatio) || 1;
    const audioParams = { format: 'mp3', sample_rate: 24000 };
    if (Math.abs(speed - 1) > 0.001) {
        audioParams.speech_rate = Math.round((speed - 1) * 100);
    }
    const endpoint = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';
    const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'X-Api-Key': apiKey,
            'X-Api-Resource-Id': resourceId,
            'X-Api-Request-Id': crypto.randomUUID(),
        },
        body: JSON.stringify({
            user: { uid: 'hakimi' },
            req_params: {
                text,
                speaker,
                audio_params: audioParams,
            },
        }),
        signal: composeTtsSignal(signal, 45_000),
    });
    if (!res?.ok) {
        const rawErr = await readLimitedErrorSnippet(res, 4096);
        let parsed = null;
        try {
            parsed = JSON.parse(rawErr);
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:lookup:synthesizeDoubaoTts.parse', cause);
        }
        const code = parsed?.header?.code ?? parsed?.code;
        const msg = parsed?.header?.message ?? parsed?.message ?? rawErr;
        throw new Error(volcanoHint(code, msg) || `豆包语音请求失败 (${res?.status || 'err'}): ${String(msg).slice(0, 160)}`);
    }
    const raw = await raceWithAbortSignal(res.text(), signal, () => {
        try {
            res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:synthesizeDoubaoTts.cancel', cause);
        }
    });
    const parts = [];
    let firstError = '';
    for (const seg of splitJsonObjects(raw)) {
        let obj = null;
        try {
            obj = JSON.parse(seg);
        }
        catch {
            continue;
        }
        const header = obj?.header && typeof obj.header === 'object' ? obj.header : obj;
        const code = header?.code;
        if (code && code !== 0 && code !== 20000000 && !firstError) {
            firstError = `${code} ${header?.message || ''}`;
        }
        if (typeof obj?.data === 'string' && obj.data.length > 20) {
            parts.push(Buffer.from(obj.data, 'base64'));
        }
    }
    if (!parts.length) {
        const sp = firstError.indexOf(' ');
        const code = sp > 0 ? firstError.slice(0, sp) : '0';
        const msg = sp > 0 ? firstError.slice(sp + 1) : firstError;
        throw new Error(volcanoHint(code, msg) || '豆包语音未返回有效音频数据');
    }
    const buffer = Buffer.concat(parts);
    if (buffer.length < 256)
        throw new Error('豆包语音返回音频过短');
    return { buffer, mimeType: 'audio/mpeg', ext: '.mp3' };
}
export async function synthesizeGeminiTts(text, cfg, fetchImpl = proxyAwareFetch, { signal = null } = {}) {
    if (cfg.geminiPlatform === 'vertex')
        return vertexSpeech(text, cfg, fetchImpl, signal);
    const apiKey = String(cfg?.geminiApiKey || '').trim();
    if (!apiKey)
        throw new Error('Gemini TTS 尚未配置 API Key');
    const base = (String(cfg?.geminiBaseUrl || '').trim() || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
    const model = String(cfg?.geminiModel || DEFAULT_TTS_CONFIG.geminiModel).trim();
    const voice = String(cfg?.geminiVoice || DEFAULT_TTS_CONFIG.geminiVoice).trim();
    const res = await fetchImpl(`${base}/v1beta/interactions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
            model,
            input: [
                {
                    type: 'user_input',
                    content: [{ type: 'text', text }],
                },
            ],
            response_format: { type: 'audio' },
            generation_config: {
                speech_config: [{ voice }],
            },
        }),
        signal: composeTtsSignal(signal, 45_000),
    });
    if (!res?.ok) {
        const errText = await readLimitedErrorSnippet(res, 2048);
        let errJson = null;
        try {
            errJson = JSON.parse(errText);
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:lookup:synthesizeGeminiTts.parse', cause);
        }
        throw new Error(`Gemini TTS 请求失败 (${res?.status || 'err'}): ${errJson?.error?.message || errText.slice(0, 160)}`);
    }
    const json = await raceWithAbortSignal(res.json().catch((err) => {
        if (isTtsAbortError(err, signal))
            throw err;
        return null;
    }), signal, () => {
        try {
            res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:synthesizeGeminiTts.cancel', cause);
        }
    });
    return decodeStudioAudio(json);
}
function decodeStudioAudio(json) {
    const isAudioObj = (o) => o &&
        typeof o === 'object' &&
        o.data &&
        (o.type === 'audio' || String(o.mime_type || o.mimeType || '').startsWith('audio/'));
    let lastAudio;
    if (Array.isArray(json?.steps)) {
        for (const step of json.steps) {
            const contents = Array.isArray(step?.content) ? step.content : [];
            for (const c of contents) {
                if (isAudioObj(c))
                    lastAudio = c;
            }
        }
    }
    const outputs = Array.isArray(json?.outputs) ? json.outputs : [];
    const audioPart = lastAudio ||
        (json?.output_audio?.data ? json.output_audio : null) ||
        (json?.outputAudio?.data ? json.outputAudio : null) ||
        outputs.find((o) => isAudioObj(o));
    if (!audioPart?.data) {
        const topKeys = json && typeof json === 'object' ? Object.keys(json).join(',') : typeof json;
        throw new Error(`Gemini TTS 响应未包含音频数据 (keys=${topKeys || 'empty'})`);
    }
    const mimeType = String(audioPart.mime_type || audioPart.mimeType || 'audio/wav');
    const ext = mimeType.includes('mpeg') || mimeType.includes('mp3') ? '.mp3' : '.wav';
    const buffer = Buffer.from(String(audioPart.data), 'base64');
    if (buffer.length < 256)
        throw new Error('Gemini TTS 音频数据过小');
    return { buffer, mimeType, ext };
}
export async function synthesizeGoogleCloudTts(text, cfg, fetchImpl = proxyAwareFetch, { signal = null } = {}) {
    const apiKey = String(cfg?.googlecloudApiKey || '').trim();
    if (!apiKey)
        throw new Error('Google Cloud TTS 尚未配置 API Key');
    const rawBase = String(cfg?.googlecloudBaseUrl || '')
        .trim()
        .replace(/\/+$/, '');
    const base = rawBase || 'https://texttospeech.googleapis.com';
    const endpoint = /\/text:synthesize$/i.test(base)
        ? base
        : /\/v\d+(?:beta\d*)?$/i.test(base)
            ? `${base}/text:synthesize`
            : `${base}/v1/text:synthesize`;
    const voiceName = String(cfg?.googlecloudVoice || DEFAULT_TTS_CONFIG.googlecloudVoice).trim();
    const languageCode = String(cfg?.googlecloudLanguageCode || '').trim() ||
        /^([a-z]{2,3}-[A-Z]{2})(?:-|$)/.exec(voiceName)?.[1] ||
        DEFAULT_TTS_CONFIG.googlecloudLanguageCode;
    const speakingRate = Number.isFinite(Number(cfg?.googlecloudSpeakingRate))
        ? Math.min(4.0, Math.max(0.25, Number(cfg.googlecloudSpeakingRate)))
        : 1;
    const volumeGainDb = Number.isFinite(Number(cfg?.googlecloudVolumeGainDb))
        ? Math.min(16.0, Math.max(-96.0, Number(cfg.googlecloudVolumeGainDb)))
        : 0;
    const pitch = Number.isFinite(Number(cfg?.googlecloudPitch))
        ? Math.min(20.0, Math.max(-20.0, Number(cfg.googlecloudPitch)))
        : 0;
    const effectsProfile = String(cfg?.googlecloudEffectsProfile || '').trim();
    const audioConfig = {
        audioEncoding: 'MP3',
        speakingRate,
        volumeGainDb,
    };
    // Chirp3-HD 系列音色不支持 pitch 参数（传入会触发 HTTP 400），仅对非 Chirp3 音色且非 0 时透传
    if (!/chirp3/i.test(voiceName) && pitch !== 0) {
        audioConfig.pitch = pitch;
    }
    if (effectsProfile) {
        audioConfig.effectsProfileId = [effectsProfile];
    }
    const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': apiKey,
        },
        body: JSON.stringify({
            input: { text },
            voice: { languageCode, name: voiceName },
            audioConfig,
        }),
        signal: composeTtsSignal(signal, 45_000),
    });
    if (!res?.ok) {
        const errText = await readLimitedErrorSnippet(res, 2048);
        let errJson = null;
        try {
            errJson = JSON.parse(errText);
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:lookup:synthesizeGoogleCloudTts.parse', cause);
        }
        throw new Error(`Google Cloud TTS 请求失败 (${res?.status || 'err'}): ${errJson?.error?.message || errText.slice(0, 180)}`);
    }
    const json = await raceWithAbortSignal(res.json().catch((err) => {
        if (isTtsAbortError(err, signal))
            throw err;
        return null;
    }), signal, () => {
        try {
            res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:synthesizeGoogleCloudTts.cancel', cause);
        }
    });
    const b64 = String(json?.audioContent || '').trim();
    if (!b64)
        throw new Error('Google Cloud TTS 响应未包含 audioContent');
    const buffer = Buffer.from(b64, 'base64');
    if (buffer.length < 256)
        throw new Error('Google Cloud TTS 返回音频数据过小');
    return { buffer, mimeType: 'audio/mpeg', ext: '.mp3' };
}
