import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import { isPlainObject } from '../extensions/manifest-utils.js';
const reason = (error) => (error instanceof Error ? error.message : String(error));
export const sandboxLog = (msg) => {
    try {
        process.stderr.write(String(msg || '') + '\n');
    }
    catch (cause) {
        fallbackChannel.publish('plugin-host-worker:write:sandboxLog.write', cause);
    }
};
export function formatSandboxError(err) {
    const base = String(reason(err) || 'unknown error').replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, '$1***@');
    const cause = isPlainObject(err) && isPlainObject(err.cause) ? err.cause : null;
    if (!cause)
        return base.slice(0, 320);
    const code = String(cause.code || cause.errno || '').trim();
    const cmsg = String(cause.message || '')
        .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, '$1***@')
        .trim();
    const extra = [code, cmsg && !base.includes(cmsg) ? cmsg : ''].filter(Boolean).join(': ');
    return (extra && !base.includes(extra) ? base + ' [cause: ' + extra + ']' : base).slice(0, 320);
}
function groupHelpers(callHostReadOnly) {
    function parseWorkerGroupSessionKey(rawKey) {
        const s = String(rawKey ?? '').trim();
        if (!s)
            return null;
        const explicit = /^(qq|wechat):group:(\d+)$/i.exec(s);
        if (explicit?.[1])
            return `${explicit[1].toLowerCase()}:group:${Number(explicit[2])}`;
        const bare = /^group:(\d+)$/i.exec(s);
        if (bare)
            return `group:${Number(bare[1])}`;
        return null;
    }
    function attachWorkerGroupHelpers(rawCtx) {
        const { recapLease, ...base } = isPlainObject(rawCtx) ? rawCtx : {};
        const groupSessionKey = parseWorkerGroupSessionKey(base.sessionKey);
        return {
            ...base,
            getGroupMemberName: async (targetUserId) => {
                if (!groupSessionKey)
                    return '';
                const uid = String(targetUserId ?? '').trim();
                if (!uid || uid.toLowerCase() === 'all')
                    return '';
                const res = await callHostReadOnly('getGroupMemberName', { sessionKey: groupSessionKey, userId: uid }, '');
                return typeof res === 'string' ? res : '';
            },
            getGroupMembers: async () => {
                if (!groupSessionKey)
                    return [];
                const res = await callHostReadOnly('getGroupMembers', { sessionKey: groupSessionKey }, []);
                return Array.isArray(res) ? res : [];
            },
            getGroupRecapStats: async (opts) => {
                if (!groupSessionKey || !recapLease)
                    return null;
                const { startMs, endMs, topMembers, maxFacts } = opts ?? {};
                return callHostReadOnly('getGroupRecapStats', {
                    sessionKey: groupSessionKey, recapLease, startMs, endMs, topMembers, maxFacts,
                }, null);
            },
            sendGroupImage: async (img) => {
                if (!groupSessionKey || !recapLease)
                    return false;
                const base64 = Buffer.isBuffer(img)
                    ? img.toString('base64')
                    : typeof img === 'string'
                        ? img.replace(/^base64:\/\//i, '').trim()
                        : '';
                if (!base64)
                    return false;
                return Boolean(await callHostReadOnly('sendGroupImage', {
                    sessionKey: groupSessionKey, recapLease, base64,
                }, false, 12000));
            },
        };
    }
    return attachWorkerGroupHelpers;
}
export function createWorkerChannel() {
    const OFFICIAL_URL_TO_ASSET_ID = new Map([
        ['https://github.com/FluidSynth/fluidsynth/releases/download/v2.6.3/fluidsynth-v2.6.3-win10-x64-cpp11.zip', 'fluidsynth-win64-v2.6.3'],
        ['https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3', 'musescore-general-sf3'],
        ['https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2', 'musescore-general-sf2'],
    ]);
    let hostCallSeq = 0;
    const hostPending = new Map();
    const nativeFetch = globalThis.fetch;
    function callHostReadOnly(hostMethod, params, fallbackVal, timeoutMs = 1800) {
        const hostCallId = ++hostCallSeq;
        return new Promise((resolve) => {
            let settled = false;
            const timer = setTimeout(() => {
                if (settled)
                    return;
                settled = true;
                hostPending.delete(hostCallId);
                resolve(fallbackVal);
            }, timeoutMs);
            timer.unref?.();
            hostPending.set(hostCallId, {
                resolve: (val) => {
                    if (settled)
                        return;
                    settled = true;
                    clearTimeout(timer);
                    resolve(val ?? fallbackVal);
                },
                reject: () => {
                    if (settled)
                        return;
                    settled = true;
                    clearTimeout(timer);
                    resolve(fallbackVal);
                },
            });
            try {
                process.stdout.write(JSON.stringify({ hostCallId, hostMethod, params }) + '\n');
            }
            catch {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    hostPending.delete(hostCallId);
                    resolve(fallbackVal);
                }
            }
        });
    }
    function callHostDownloadAsset(assetId, timeoutMs = 120_000) {
        const hostCallId = ++hostCallSeq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                hostPending.delete(hostCallId);
                reject(new Error(`宿主资源下载超时 (${timeoutMs}ms)`));
            }, timeoutMs);
            timer.unref?.();
            hostPending.set(hostCallId, {
                resolve: (v) => {
                    clearTimeout(timer);
                    resolve(v);
                },
                reject: (e) => {
                    clearTimeout(timer);
                    reject(e);
                },
            });
            process.stdout.write(JSON.stringify({ hostCallId, hostMethod: 'downloadOfficialAsset', params: { assetId } }) + '\n');
        }).then((res) => {
            if (!isPlainObject(res))
                throw new Error('Invalid asset response');
            const fp = String(res.tempFilePath || '');
            if (!fp || !fs.existsSync(fp)) {
                throw new Error('宿主下载临时文件缺失');
            }
            try {
                const buffer = fs.readFileSync(fp);
                return { assetId: res.assetId || assetId, buffer, sizeBytes: buffer.length };
            }
            finally {
                try {
                    fs.unlinkSync(fp);
                }
                catch (cause) {
                    fallbackChannel.publish('plugin-host-worker:cleanup:callHostDownloadAsset.unlinkSync', cause);
                }
            }
        });
    }
    if (typeof nativeFetch === 'function') {
        globalThis.fetch = async (input, init) => {
            const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input?.url || '');
            const mappedAssetId = OFFICIAL_URL_TO_ASSET_ID.get(urlStr);
            if (mappedAssetId && (!init?.method || String(init.method).toUpperCase() === 'GET')) {
                const dl = await callHostDownloadAsset(mappedAssetId);
                return new Response(dl.buffer, {
                    status: 200,
                    headers: {
                        'content-type': 'application/octet-stream',
                        'content-length': String(dl.sizeBytes),
                    },
                });
            }
            return nativeFetch(input, init);
        };
    }
    return { hostPending, callHostDownloadAsset, attachWorkerGroupHelpers: groupHelpers(callHostReadOnly) };
}
