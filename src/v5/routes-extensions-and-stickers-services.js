import { inOrder, writeJsonAsync } from './atomic-json-writer.js';
import { MAX_SCHEDULED_EXTENSIONS, normalizeSchedulerSettings } from '../extensions/scheduled-text-policy.js';
import { listOfficialStickerPacks } from '../sticker-pack-store.js';
import { isBuiltinStickerEntry, normalizeDisabledPacks } from '../sticker-lib.js';
import path from 'node:path';
import fs from 'node:fs';
import { fallbackChannel } from '../runtime-error-telemetry.js';
export { fallbackChannel };
function isInsideDir(baseDir, targetPath) {
    const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}
export function createRouteState(ctx, readJsonBodyWithLimit) {
    const { extensionManager, extensionMarket, getStickerEntries, setStickerEntries, commitStickerEntries, syncStickerLibrary, scanLocalStickerEntries, saveStickerStoreSafe, readStickerImageBuffer, refImageStore, clearSelfRefShownSessions, USER_STICKERS_DIR, cfg, ROOT, readConfigObject, atomicWriteJson, extractImageImpl, log = () => { }, } = ctx;
    function removeUserLocalFile(entry) {
        if (!USER_STICKERS_DIR || isBuiltinStickerEntry(entry))
            return false;
        const id = String(entry?.id || '');
        if (!id.startsWith('local:'))
            return false;
        const rel = id.slice('local:'.length).replace(/^\/+/, '');
        const abs = path.resolve(USER_STICKERS_DIR, rel);
        if (isInsideDir(USER_STICKERS_DIR, abs) && fs.existsSync(abs)) {
            try {
                fs.unlinkSync(abs);
                return true;
            }
            catch (cause) {
                fallbackChannel.publish('routes.extensions-and-stickers:cleanup:removeUserLocalFile.unlinkSync', cause);
            }
        }
        return false;
    }
    function readSchedulerSnapshot() {
        return {
            ...normalizeSchedulerSettings(cfg?.extensions?.scheduler),
            maxAllowed: MAX_SCHEDULED_EXTENSIONS,
        };
    }
    async function persistSchedulerSettings(nextInput) {
        const nextScheduler = normalizeSchedulerSettings(nextInput);
        if (ROOT && typeof readConfigObject === 'function' && typeof atomicWriteJson === 'function') {
            const configFile = path.join(ROOT, 'config.json');
            const disk = readConfigObject(configFile);
            const nextDisk = {
                ...disk,
                extensions: {
                    ...(disk.extensions && typeof disk.extensions === 'object' ? disk.extensions : {}),
                    scheduler: nextScheduler,
                },
            };
            await writeJsonAsync(atomicWriteJson, configFile, nextDisk);
        }
        if (cfg && typeof cfg === 'object') {
            if (!cfg.extensions || typeof cfg.extensions !== 'object')
                cfg.extensions = {};
            cfg.extensions.scheduler = nextScheduler;
        }
        return { ...nextScheduler, maxAllowed: MAX_SCHEDULED_EXTENSIONS };
    }
    function persistDisabledPacks(nextList) {
        return inOrder(path.join(ROOT || '.', 'config.json'), async () => {
            const current = normalizeDisabledPacks(cfg?.socialV2?.sticker?.disabledPacks);
            const clean = normalizeDisabledPacks(typeof nextList === 'function' ? nextList(current) : nextList);
            if (ROOT && typeof readConfigObject === 'function' && typeof atomicWriteJson === 'function') {
                const configFile = path.join(ROOT, 'config.json');
                const disk = readConfigObject(configFile);
                const nextDisk = {
                    ...disk,
                    socialV2: {
                        ...(disk.socialV2 && typeof disk.socialV2 === 'object' ? disk.socialV2 : {}),
                        sticker: {
                            ...(disk.socialV2?.sticker && typeof disk.socialV2.sticker === 'object'
                                ? disk.socialV2.sticker
                                : {}),
                            disabledPacks: clean,
                        },
                    },
                };
                await writeJsonAsync(atomicWriteJson, configFile, nextDisk);
            }
            if (cfg?.socialV2) {
                if (!cfg.socialV2.sticker || typeof cfg.socialV2.sticker !== 'object')
                    cfg.socialV2.sticker = {};
                cfg.socialV2.sticker.disabledPacks = clean;
            }
            return clean;
        });
    }
    function persistStickerEntriesStrict(nextEntries) {
        if (typeof commitStickerEntries === 'function') {
            commitStickerEntries(nextEntries);
            return;
        }
        if (ctx.stickerStoreWritable === false) {
            const err = new Error('表情库处于只读降级状态（启动时加载失败，未覆盖原文件），本次修改不会落盘');
            err.statusCode = 503;
            throw err;
        }
        setStickerEntries?.(nextEntries);
        saveStickerStoreSafe?.();
    }
    const installingOfficialPacks = new Set();
    return {
        ctx,
        readJsonBodyWithLimit,
        extensionManager,
        readSchedulerSnapshot,
        cfg,
        persistSchedulerSettings,
        log,
        ROOT,
        extensionMarket,
        syncStickerLibrary,
        getStickerEntries,
        USER_STICKERS_DIR,
        persistStickerEntriesStrict,
        readStickerImageBuffer,
        commitStickerEntries,
        removeUserLocalFile,
        scanLocalStickerEntries,
        persistDisabledPacks,
        installingOfficialPacks,
        saveStickerStoreSafe,
        refImageStore,
        clearSelfRefShownSessions,
        extractImageImpl,
    };
}
