import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { isRecord } from './tts-config.js';
export function createTtsAbortError(signal) {
    const reason = signal?.reason;
    if (reason instanceof Error) {
        if (!('code' in reason) || !reason.code)
            Object.assign(reason, { code: 'AUTO_VOICE_ABORTED' });
        return reason;
    }
    const err = new Error(typeof reason === 'string' && reason ? reason : 'TTS 合成请求已取消');
    err.name = 'AbortError';
    err.code = 'AUTO_VOICE_ABORTED';
    return err;
}
export function isTtsAbortError(error, signal = null) {
    const err = isRecord(error) ? error : null;
    return Boolean(signal?.aborted ||
        err?.name === 'AbortError' ||
        err?.code === 'AUTO_VOICE_TIMEOUT' ||
        err?.code === 'AUTO_VOICE_ABORTED' ||
        err?.code === 'ABORT_ERR');
}
export function composeTtsSignal(signal, timeoutMs = 45_000) {
    if (signal?.aborted)
        throw createTtsAbortError(signal);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    if (!signal)
        return timeoutSignal;
    return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeoutSignal]) : signal;
}
export async function raceWithAbortSignal(promise, signal, onAbort = null) {
    if (!signal)
        return promise;
    if (signal.aborted) {
        if (typeof onAbort === 'function') {
            try {
                onAbort();
            }
            catch (cause) {
                fallbackChannel.publish('tts-engine:fallback:raceWithAbortSignal.onAbort', cause);
            }
        }
        throw createTtsAbortError(signal);
    }
    let onAbortHandler = null;
    try {
        return await Promise.race([
            Promise.resolve(promise).catch((err) => {
                if (signal.aborted)
                    throw createTtsAbortError(signal);
                throw err;
            }),
            new Promise((_, reject) => {
                onAbortHandler = () => {
                    if (typeof onAbort === 'function') {
                        try {
                            onAbort();
                        }
                        catch (cause) {
                            fallbackChannel.publish('tts-engine:fallback:raceWithAbortSignal.onAbort', cause);
                        }
                    }
                    reject(createTtsAbortError(signal));
                };
                signal.addEventListener('abort', onAbortHandler, { once: true });
            }),
        ]);
    }
    finally {
        if (onAbortHandler) {
            try {
                signal.removeEventListener('abort', onAbortHandler);
            }
            catch (cause) {
                fallbackChannel.publish('tts-engine:cleanup:raceWithAbortSignal.removeEventListener', cause);
            }
        }
    }
}
export const MAX_TTS_RESPONSE_BYTES = 15 * 1024 * 1024;
export function detectTtsAudioFormat(buffer, contentType = '', { strict = false } = {}) {
    if (Buffer.isBuffer(buffer) && buffer.length >= 12) {
        if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
            buffer.subarray(8, 12).toString('ascii') === 'WAVE') {
            return { mimeType: 'audio/wav', ext: '.wav', byMagic: true };
        }
        if (buffer.subarray(0, 3).toString('ascii') === 'ID3' ||
            (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) {
            return { mimeType: 'audio/mpeg', ext: '.mp3', byMagic: true };
        }
        if (buffer.subarray(0, 4).toString('ascii') === 'OggS') {
            return { mimeType: 'audio/ogg', ext: '.ogg', byMagic: true };
        }
        if (buffer.subarray(0, 4).toString('ascii') === 'fLaC') {
            return { mimeType: 'audio/flac', ext: '.flac', byMagic: true };
        }
    }
    const respType = String(contentType || '').toLowerCase();
    const isTextOrHtml = /(?:text\/html|application\/json|text\/plain|application\/xml|text\/xml)/i.test(respType);
    const headText = Buffer.isBuffer(buffer) ? buffer.subarray(0, 32).toString('utf8').trimStart() : '';
    const looksLikeMarkupOrJson = headText.startsWith('<') || headText.startsWith('{') || headText.startsWith('[');
    if (isTextOrHtml || looksLikeMarkupOrJson || strict) {
        return null;
    }
    if (respType.includes('wav'))
        return { mimeType: 'audio/wav', ext: '.wav', byMagic: false };
    if (respType.includes('ogg'))
        return { mimeType: 'audio/ogg', ext: '.ogg', byMagic: false };
    if (respType.includes('flac'))
        return { mimeType: 'audio/flac', ext: '.flac', byMagic: false };
    return { mimeType: 'audio/mpeg', ext: '.mp3', byMagic: false };
}
export async function readLimitedErrorSnippet(res, maxBytes = 2048) {
    const reader = res?.body?.getReader?.();
    if (reader) {
        const chunks = [];
        let total = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done)
                    break;
                const part = Buffer.from(value);
                if (total + part.length >= maxBytes) {
                    const remain = Math.max(0, maxBytes - total);
                    if (remain > 0)
                        chunks.push(part.subarray(0, remain));
                    try {
                        await reader.cancel();
                    }
                    catch (cause) {
                        fallbackChannel.publish('tts-engine:cleanup:readLimitedErrorSnippet.cancel', cause);
                    }
                    break;
                }
                chunks.push(part);
                total += part.length;
            }
            return Buffer.concat(chunks).toString('utf8');
        }
        catch {
            try {
                await reader.cancel();
            }
            catch (cause) {
                fallbackChannel.publish('tts-engine:cleanup:readLimitedErrorSnippet.cancel', cause);
            }
            return Buffer.concat(chunks).toString('utf8');
        }
        finally {
            try {
                reader.releaseLock?.();
            }
            catch (cause) {
                fallbackChannel.publish('tts-engine:cleanup:readLimitedErrorSnippet.releaseLock', cause);
            }
        }
    }
    try {
        const txt = await res?.text?.();
        return String(txt || '').slice(0, maxBytes);
    }
    catch {
        return '';
    }
}
export async function readLimitedResponseBuffer(res, maxBytes = MAX_TTS_RESPONSE_BYTES, label = 'TTS', signal = null) {
    if (signal?.aborted) {
        try {
            await res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:readLimitedResponseBuffer.cancel', cause);
        }
        throw createTtsAbortError(signal);
    }
    const declaredLen = Number(res?.headers?.get?.('content-length'));
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
        try {
            await res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:readLimitedResponseBuffer.cancel', cause);
        }
        throw new Error(`${label} 响应体积超限 (${declaredLen} > ${maxBytes} 字节)`);
    }
    const reader = res?.body?.getReader?.();
    if (reader) {
        const chunks = [];
        let total = 0;
        try {
            for (;;) {
                const { done, value } = await raceWithAbortSignal(reader.read(), signal, () => {
                    try {
                        reader.cancel();
                    }
                    catch (cause) {
                        fallbackChannel.publish('tts-engine:cleanup:readLimitedResponseBuffer.cancel', cause);
                    }
                });
                if (done)
                    break;
                const part = Buffer.from(value);
                total += part.length;
                if (total > maxBytes) {
                    try {
                        await reader.cancel();
                    }
                    catch (cause) {
                        fallbackChannel.publish('tts-engine:cleanup:readLimitedResponseBuffer.cancel', cause);
                    }
                    throw new Error(`${label} 响应体积超限 (>${maxBytes} 字节)`);
                }
                chunks.push(part);
            }
            return Buffer.concat(chunks);
        }
        finally {
            try {
                reader.releaseLock?.();
            }
            catch (cause) {
                fallbackChannel.publish('tts-engine:cleanup:readLimitedResponseBuffer.releaseLock', cause);
            }
        }
    }
    const ab = await raceWithAbortSignal(res.arrayBuffer(), signal, () => {
        try {
            res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:readLimitedResponseBuffer.cancel', cause);
        }
    });
    const buffer = Buffer.from(ab);
    if (buffer.length > maxBytes) {
        throw new Error(`${label} 响应体积超限 (${buffer.length} > ${maxBytes} 字节)`);
    }
    return buffer;
}
const VOICE_CACHE_PRUNE_INTERVAL_MS = 60_000;
const voiceCacheLastPruneAt = new Map();
const voiceCachePruneInFlight = new Map();
export async function pruneVoiceCacheAsync(cacheDir, maxAgeMs = 86_400_000, maxFiles = 60, { skipIfInFlight = false } = {}) {
    if (!cacheDir)
        return 0;
    const existing = voiceCachePruneInFlight.get(cacheDir);
    if (existing) {
        if (skipIfInFlight)
            return 0;
        try {
            await existing;
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:fallback:pruneVoiceCacheAsync.access', cause);
        }
        if (voiceCachePruneInFlight.has(cacheDir))
            return 0;
    }
    const runPromise = (async () => {
        let removed = 0;
        try {
            const now = Date.now();
            const names = await fs.promises.readdir(cacheDir);
            const matched = names.filter((n) => /^tts_[0-9a-z_-]+\.(?:mp3|wav|m4a)$/i.test(n));
            const stats = await Promise.all(matched.map(async (n) => {
                const full = path.join(cacheDir, n);
                try {
                    const st = await fs.promises.stat(full);
                    return { full, mtimeMs: st.mtimeMs || 0 };
                }
                catch {
                    return null;
                }
            }));
            const list = stats.filter((s) => s !== null).sort((a, b) => b.mtimeMs - a.mtimeMs);
            for (let i = 0; i < list.length; i += 1) {
                if (i >= maxFiles || now - list[i].mtimeMs > maxAgeMs) {
                    try {
                        await fs.promises.unlink(list[i].full);
                        removed += 1;
                    }
                    catch (cause) {
                        fallbackChannel.publish('tts-engine:cleanup:pruneVoiceCacheAsync.unlink', cause);
                    }
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('tts-engine:cleanup:pruneVoiceCacheAsync.unlink', cause);
        }
        return removed;
    })();
    voiceCachePruneInFlight.set(cacheDir, runPromise);
    try {
        return await runPromise;
    }
    finally {
        if (voiceCachePruneInFlight.get(cacheDir) === runPromise) {
            voiceCachePruneInFlight.delete(cacheDir);
        }
    }
}
export function schedulePruneVoiceCacheAsync(cacheDir, maxAgeMs = 86_400_000, maxFiles = 60) {
    if (!cacheDir)
        return false;
    const now = Date.now();
    const lastAt = voiceCacheLastPruneAt.get(cacheDir) || 0;
    if (now - lastAt < VOICE_CACHE_PRUNE_INTERVAL_MS)
        return false;
    voiceCacheLastPruneAt.set(cacheDir, now);
    if (voiceCacheLastPruneAt.size > 32) {
        const oldest = voiceCacheLastPruneAt.keys().next().value;
        if (oldest !== undefined)
            voiceCacheLastPruneAt.delete(oldest);
    }
    const handle = setImmediate(() => {
        void pruneVoiceCacheAsync(cacheDir, maxAgeMs, maxFiles, { skipIfInFlight: true });
    });
    handle.unref?.();
    return true;
}
const TTS_SYNTH_DEDUP_TTL_MS = 30_000;
const TTS_SYNTH_DEDUP_MAX_ENTRIES = 24;
const TTS_SYNTH_DEDUP_MAX_BYTES = 1_572_864;
export const recentTtsSynthInFlight = new Map();
const recentTtsSynthBuffers = new Map();
export function lookupRecentTtsSynthBuffer(dedupKey, now = Date.now()) {
    if (!dedupKey)
        return null;
    const hit = recentTtsSynthBuffers.get(dedupKey);
    if (!hit)
        return null;
    if (now - hit.at > TTS_SYNTH_DEDUP_TTL_MS || !Buffer.isBuffer(hit.buffer) || !hit.buffer.length) {
        recentTtsSynthBuffers.delete(dedupKey);
        return null;
    }
    return hit;
}
export function rememberRecentTtsSynthBuffer(dedupKey, entry, now = Date.now()) {
    if (!dedupKey ||
        !Buffer.isBuffer(entry?.buffer) ||
        !entry.buffer.length ||
        entry.buffer.length > TTS_SYNTH_DEDUP_MAX_BYTES)
        return;
    recentTtsSynthBuffers.delete(dedupKey);
    recentTtsSynthBuffers.set(dedupKey, { ...entry, at: now });
    while (recentTtsSynthBuffers.size > TTS_SYNTH_DEDUP_MAX_ENTRIES) {
        const oldest = recentTtsSynthBuffers.keys().next().value;
        if (oldest === undefined)
            break;
        recentTtsSynthBuffers.delete(oldest);
    }
}
