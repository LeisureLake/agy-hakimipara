import { fallbackChannel } from '../runtime-error-telemetry.js';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { isPrivateIp, validateFetchUrl } from '../safe-fetch.js';
function errorFields(value) {
    return value && typeof value === 'object' ? value : {};
}
export const OFFICIAL_HOST_DOWNLOAD_ASSETS = Object.freeze({
    'fluidsynth-win64-v2.6.3': Object.freeze({
        id: 'fluidsynth-win64-v2.6.3',
        label: 'FluidSynth Win64 v2.6.3',
        url: 'https://github.com/FluidSynth/fluidsynth/releases/download/v2.6.3/fluidsynth-v2.6.3-win10-x64-cpp11.zip',
        minBytes: 10_000,
        maxBytes: 100 * 1024 * 1024,
        magic: 'zip',
    }),
    'musescore-general-sf3': Object.freeze({
        id: 'musescore-general-sf3',
        label: 'MuseScore_General.sf3',
        url: 'https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3',
        minBytes: 1024 * 1024,
        maxBytes: 250 * 1024 * 1024,
        magic: 'sfbk',
    }),
    'musescore-general-sf2': Object.freeze({
        id: 'musescore-general-sf2',
        label: 'MuseScore_General.sf2',
        url: 'https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2',
        minBytes: 1024 * 1024,
        maxBytes: 350 * 1024 * 1024,
        magic: 'sfbk',
    }),
});
function redactUrlCredentials(text) {
    return String(text || '').replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, '$1***@');
}
function extractErrorCauseCode(raw) {
    const err = errorFields(raw);
    const c = errorFields(err.cause);
    return String(err?.code || c?.code || c?.errno || err?.name || '').trim();
}
export async function downloadOfficialAssetOnHost({ assetId, stagingDir, fetchImpl = globalThis.fetch, connectTimeoutMs = 20_000, chunkIdleTimeoutMs = 30_000, maxRedirects = 5, signal = null, } = {}) {
    const requestedId = String(assetId || '');
    const spec = OFFICIAL_HOST_DOWNLOAD_ASSETS[requestedId.trim()];
    if (!spec) {
        throw new Error(`未知受控官方资源 ID: ${requestedId}`);
    }
    if (typeof fetchImpl !== 'function') {
        throw new Error(`宿主下载不可用 (${spec.label}): fetch 未就绪`);
    }
    if (typeof stagingDir !== 'string')
        throw new TypeError('stagingDir must be a string');
    await fs.promises.mkdir(stagingDir, { recursive: true });
    const tempFilePath = path.join(stagingDir, `${spec.id}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.part`);
    let currentUrl = spec.url;
    const progress = { stage: 'connect', receivedBytes: 0 };
    let resp = null;
    const failWithMeta = async (raw, overrideMsg = '') => {
        const err = errorFields(raw);
        try {
            await fs.promises.rm(tempFilePath, { force: true });
        }
        catch (cause) {
            fallbackChannel.publish('plugin-host:cleanup:failWithMeta.unlinkSync', cause);
        }
        const code = extractErrorCauseCode(err);
        const causeMsg = redactUrlCredentials(errorFields(err.cause).message || '');
        const rawMsg = redactUrlCredentials(overrideMsg || err?.message || String(raw));
        const detail = [
            `stage=${progress.stage}`,
            code ? `cause=${code}` : '',
            causeMsg && !rawMsg.includes(causeMsg) ? `detail=${causeMsg}` : '',
            `received=${progress.receivedBytes}B`,
        ]
            .filter(Boolean)
            .join(', ');
        const outErr = new Error(`宿主代下载 ${spec.label} 失败: ${rawMsg} (${detail})`);
        throw Object.assign(outErr, { assetId: spec.id, stage: progress.stage, causeCode: code, receivedBytes: progress.receivedBytes });
    };
    try {
        for (let hop = 0; hop <= maxRedirects; hop += 1) {
            if (signal?.aborted) {
                progress.stage = 'aborted';
                throw new Error('下载已被取消或沙箱已重置');
            }
            const parsed = new URL(currentUrl);
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
                throw new Error(`重定向协议不受支持 (${parsed.protocol})`);
            }
            const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
            if (!cleanHost ||
                cleanHost === 'localhost' ||
                cleanHost.endsWith('.localhost') ||
                cleanHost.endsWith('.local') ||
                cleanHost.endsWith('.internal') ||
                cleanHost === 'metadata.google.internal' ||
                (net.isIP(cleanHost) !== 0 && isPrivateIp(cleanHost))) {
                progress.stage = 'redirect_ssrf_blocked';
                throw new Error(`安全拦截：禁止下载重定向至私网或本机回环地址 (${cleanHost})`);
            }
            if (fetchImpl === fetch) {
                await validateFetchUrl(currentUrl);
            }
            const ac = new AbortController();
            const onOuterAbort = () => ac.abort(signal?.reason || new Error('aborted'));
            signal?.addEventListener?.('abort', onOuterAbort, { once: true });
            const connTimer = setTimeout(() => ac.abort(Object.assign(new Error(`连接超时 (${connectTimeoutMs}ms)`), { code: 'ETIMEDOUT' })), connectTimeoutMs);
            connTimer.unref?.();
            try {
                resp = await fetchImpl(currentUrl, { redirect: 'manual', signal: ac.signal });
            }
            finally {
                clearTimeout(connTimer);
                signal?.removeEventListener?.('abort', onOuterAbort);
            }
            if (resp && resp.status >= 300 && resp.status < 400) {
                progress.stage = 'redirect';
                const loc = resp.headers?.get?.('location') || '';
                try {
                    await resp.body?.cancel?.();
                }
                catch (cause) {
                    fallbackChannel.publish('plugin-host:cleanup:downloadOfficialAssetOnHost.cancel', cause);
                }
                if (!loc)
                    throw new Error(`HTTP ${resp.status} 重定向缺少 Location 头`);
                if (hop === maxRedirects)
                    throw new Error(`重定向次数超过上限 (${maxRedirects})`);
                currentUrl = new URL(loc, currentUrl).toString();
                continue;
            }
            break;
        }
        if (!resp || !resp.ok) {
            throw new Error(`HTTP ${resp ? resp.status : 'NO_RESPONSE'}`);
        }
        const clHeader = Number(resp.headers?.get?.('content-length'));
        if (Number.isFinite(clHeader) && clHeader > spec.maxBytes) {
            progress.stage = 'verify_size';
            throw new Error(`Content-Length 超出安全上限 (${clHeader} > ${spec.maxBytes})`);
        }
        progress.stage = 'body_stream';
        return await storeAsset(resp, spec, tempFilePath, clHeader, progress, signal, chunkIdleTimeoutMs);
    }
    catch (err) {
        return failWithMeta(err);
    }
}
async function storeAsset(resp, spec, tempFilePath, clHeader, progress, signal, chunkIdleTimeoutMs) {
    const outFd = await fs.promises.open(tempFilePath, 'w');
    let headBuf = Buffer.alloc(0);
    try {
        const appendChunk = async (buf) => {
            if (!buf.length)
                return;
            progress.receivedBytes += buf.length;
            if (progress.receivedBytes > spec.maxBytes) {
                progress.stage = 'verify_size';
                throw new Error(`已接收字节超出安全上限 (${progress.receivedBytes} > ${spec.maxBytes})`);
            }
            if (headBuf.length < 16) {
                const need = 16 - headBuf.length;
                headBuf = Buffer.concat([headBuf, buf.subarray(0, need)]);
            }
            await outFd.writeFile(buf);
        };
        if (resp.body && typeof resp.body.getReader === 'function') {
            const reader = resp.body.getReader();
            while (true) {
                if (signal?.aborted) {
                    try {
                        await reader.cancel();
                    }
                    catch (cause) {
                        fallbackChannel.publish('plugin-host:cleanup:downloadOfficialAssetOnHost.cancel', cause);
                    }
                    progress.stage = 'aborted';
                    throw new Error('下载传输期间被取消');
                }
                let idleTimer = null;
                const chunkRes = await Promise.race([
                    reader.read(),
                    new Promise((_, rej) => {
                        idleTimer = setTimeout(() => {
                            try {
                                reader.cancel();
                            }
                            catch (cause) {
                                fallbackChannel.publish('plugin-host:cleanup:downloadOfficialAssetOnHost.cancel', cause);
                            }
                            rej(Object.assign(new Error(`正文传输停滞超时 (${chunkIdleTimeoutMs}ms)`), {
                                code: 'EBODY_STALL_TIMEOUT',
                            }));
                        }, chunkIdleTimeoutMs);
                        idleTimer.unref?.();
                    }),
                ]).finally(() => {
                    if (idleTimer)
                        clearTimeout(idleTimer);
                });
                if (chunkRes.done)
                    break;
                try {
                    await appendChunk(Buffer.from(chunkRes.value));
                }
                catch (chunkErr) {
                    try {
                        await reader.cancel();
                    }
                    catch (cause) {
                        fallbackChannel.publish('plugin-host:cleanup:downloadOfficialAssetOnHost.cancel', cause);
                    }
                    throw chunkErr;
                }
            }
        }
        else {
            await appendChunk(Buffer.from(await resp.arrayBuffer()));
        }
    }
    finally {
        try {
            await outFd.close();
        }
        catch (cause) {
            fallbackChannel.publish('plugin-host:cleanup:downloadOfficialAssetOnHost.closeSync', cause);
        }
    }
    progress.stage = 'verify_integrity';
    if (progress.receivedBytes < spec.minBytes) {
        throw new Error(`文件体积不完整 (${progress.receivedBytes} < ${spec.minBytes} bytes)`);
    }
    if (Number.isFinite(clHeader) && clHeader > 0 && progress.receivedBytes !== clHeader) {
        throw new Error(`正文长度与 Content-Length 不一致 (${progress.receivedBytes} !== ${clHeader})`);
    }
    if (spec.magic === 'zip') {
        if (headBuf.length < 4 || headBuf[0] !== 0x50 || headBuf[1] !== 0x4b) {
            throw new Error('文件头不是有效的 ZIP 归档 (PK)');
        }
    }
    else if (spec.magic === 'sfbk') {
        const riff = headBuf.subarray(0, 4).toString('ascii');
        const sfbk = headBuf.subarray(8, 12).toString('ascii');
        if (riff !== 'RIFF' || sfbk !== 'sfbk') {
            throw new Error('文件头不是有效的 SoundFont (RIFF/sfbk)');
        }
    }
    return {
        assetId: spec.id,
        label: spec.label,
        tempFilePath,
        sizeBytes: progress.receivedBytes,
    };
}
