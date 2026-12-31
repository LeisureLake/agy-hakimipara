import { allowsBackground } from '../v5/lite-runtime-mode.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { runtimeResources } from './v5-resource-scope.js';
import { safeFetchBuffer } from '../safe-fetch.js';
import { sniffImage } from '../media-normalize.js';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeBiliConfig } from '../bili/helpers-and-wbi.js';
import { loadStickerStore, findSticker } from '../sticker-lib.js';
function createBiliTargets({ STICKER_FILE, USER_STICKERS_DIR, BUILTIN_STICKERS_DIR, getCfg, biliRuntime, fetchSticker = safeFetchBuffer, getStickerEntries, mergeLocalStickersIntoLibrary, getVisibleStickerEntries, }) {
    function recordBiliCommentTarget(sessionKey, target) {
        const key = String(sessionKey || '').trim();
        if (!key || !target)
            return;
        const now = Date.now();
        const prev = (biliRuntime.commentTargets.get(key) || []).filter((t) => now - t.createdAt < 2 * 3600_000);
        const entry = {
            bvid: String(target.bvid || '').trim(),
            oid: String(target.oid || '').trim(),
            type: Number(target.type || 1) || 1,
            root: String(target.root || '').trim(),
            parent: String(target.parent || '').trim(),
            allowTopLevel: Boolean(target.allowTopLevel),
            createdAt: now,
        };
        const next = [...prev, entry].slice(-20);
        biliRuntime.commentTargets.set(key, next);
    }
    function getAllowedBiliMids() {
        const c = normalizeBiliConfig(getCfg().bilibili);
        return [...new Set([c.ownerMid, ...c.allowMids].filter(Boolean))];
    }
    async function resolveBiliStickerFilePath(stickerId) {
        const id = String(stickerId || '').trim();
        if (!id)
            return '';
        const stickerEntries = getStickerEntries();
        const baseEntries = Array.isArray(stickerEntries) && stickerEntries.length > 0
            ? stickerEntries
            : loadStickerStore(STICKER_FILE);
        const merged = mergeLocalStickersIntoLibrary(baseEntries);
        const found = findSticker(getVisibleStickerEntries(merged, ''), id);
        if (!found)
            return '';
        const directPath = found.filePath;
        if (directPath && await fs.promises.access(directPath).then(() => true, () => false)) {
            return directPath;
        }
        const url = String(found.url || '').trim();
        if (url.startsWith('local://')) {
            const rel = url.slice('local://'.length).replace(/^\/+/, '');
            if (!rel || rel.includes('\0'))
                return '';
            const candidateRoots = [
                ...new Set([USER_STICKERS_DIR, BUILTIN_STICKERS_DIR].map((d) => path.resolve(d))),
            ];
            for (const rootDir of candidateRoots) {
                const cand = path.resolve(rootDir, rel);
                if (!cand.startsWith(rootDir + path.sep))
                    return '';
                try {
                    if ((await fs.promises.stat(cand)).isFile())
                        return cand;
                }
                catch (cause) {
                    if (cause?.code === 'ENOENT')
                        continue;
                    fallbackChannel.publish('bridge.bili-poll-runtime:lookup:resolveBiliStickerFilePath.stat', cause);
                }
            }
        }
        else if (url) {
            try {
                const { buffer } = await fetchSticker(url, 8 * 1024 * 1024, {
                    allowPorts: [80, 443],
                    allowHostname: (host) => /(?:^|\.)(?:qq\.com|qpic\.cn|qlogo\.cn|gtimg\.cn)$/i.test(host),
                });
                const info = sniffImage(buffer);
                if (info && info.width > 0 && info.height > 0 && info.width * info.height <= 16_000_000)
                    return buffer;
            }
            catch (cause) {
                // Signed CDN URLs must never appear in logs or API errors.
                fallbackChannel.publish('bridge.bili-poll-runtime:fallback:resolveBiliStickerFilePath.fetchSticker', cause);
            }
        }
        return '';
    }
    return { recordBiliCommentTarget, getAllowedBiliMids, resolveBiliStickerFilePath };
}
function activeBiliConfig(getCfg) {
    if (!allowsBackground())
        return null;
    const cfg = normalizeBiliConfig(getCfg().bilibili);
    return cfg.enabled || cfg.roamEnabled ? cfg : null;
}
export function createBiliPollRuntime(ports) {
    const { getCfg, biliRuntime, biliClient, triggerBiliRoamShare, dispatchBiliWakePrompt, appendActivity, log, } = ports;
    const { recordBiliCommentTarget, getAllowedBiliMids, resolveBiliStickerFilePath } = createBiliTargets(ports);
    let generation = 0;
    function stopPolling() {
        generation++;
        if (biliRuntime.timer)
            clearInterval(biliRuntime.timer);
        biliRuntime.timer = null;
        biliRuntime.running = false;
    }
    async function runBiliPollTickImpl() {
        if (biliRuntime.busy)
            return;
        const bCfg = activeBiliConfig(getCfg);
        if (!bCfg)
            return stopPolling();
        const ticket = generation;
        const current = () => ticket === generation && allowsBackground();
        biliRuntime.busy = true;
        biliRuntime.running = true;
        try {
            const { dms, mentions } = bCfg.enabled
                ? await biliClient.pollNewEvents(bCfg)
                : { dms: [], mentions: [] };
            if (!current())
                return;
            biliRuntime.lastPollAt = new Date().toISOString();
            biliRuntime.lastError = '';
            const roamCheckIntervalMs = bCfg.roamDailyMax === 0 || bCfg.roamDailyMax > 6 ? 5 * 60_000 : 15 * 60_000;
            if (bCfg.roamEnabled && Date.now() - biliRuntime.lastRoamCheckAt >= roamCheckIntervalMs) {
                biliRuntime.lastRoamCheckAt = Date.now();
                void triggerBiliRoamShare(bCfg, { force: false });
            }
            if (!dms.length && !mentions.length)
                return;
            if (dms.length)
                await biliClient.cacheDmPictures?.(dms);
            if (!current())
                return;
            const { deliverBiliInbox } = await import('./v5-bili-inbox.js');
            await deliverBiliInbox(bCfg, dms, mentions, {
                current, recordBiliCommentTarget, dispatchBiliWakePrompt, appendActivity, log,
            });
        }
        catch (err) {
            if (!current())
                return;
            biliRuntime.lastError = String(err?.message ?? err);
            log('[bili] 后台轮询异常:', biliRuntime.lastError);
        }
        finally {
            biliRuntime.busy = false;
        }
    }
    function scheduleBiliWatch(runTickFn = runBiliPollTickImpl) {
        stopPolling();
        const bCfg = activeBiliConfig(getCfg);
        if (!bCfg)
            return;
        runtimeResources().register('timers', biliRuntime, stopPolling);
        biliRuntime.running = true;
        const intervalMs = Math.max(10_000, bCfg.pollIntervalSec * 1000);
        biliRuntime.timer = setInterval(() => {
            void runTickFn();
        }, intervalMs);
        biliRuntime.timer.unref?.();
        void runTickFn();
    }
    return {
        recordBiliCommentTarget,
        getAllowedBiliMids,
        resolveBiliStickerFilePath,
        runBiliPollTickImpl,
        scheduleBiliWatch,
    };
}
