import { runStickerBatchAutoTag } from '../sticker-ops.js';
import { isBuiltinStickerEntry, normalizeDisabledPacks, normalizeStickerEntry } from '../sticker-lib.js';
import { installOfficialStickerPack, listOfficialStickerPacks, uninstallOfficialStickerPack, } from '../sticker-pack-store.js';
export async function postStickersAutoTag({ readBody, syncStickerLibrary, getStickerEntries, readStickerImageBuffer, persistStickerEntriesStrict, log, sendJson, }) {
    try {
        const body = await readBody();
        const limit = Math.min(100, Math.max(1, Number(body?.limit) || 30));
        if (typeof syncStickerLibrary === 'function') {
            await syncStickerLibrary(false).catch(() => null);
        }
        const entries = typeof getStickerEntries === 'function' ? getStickerEntries() : [];
        const result = await runStickerBatchAutoTag({
            entries,
            readImageBuffer: readStickerImageBuffer,
            limit,
        });
        if (result.updatedCount > 0) {
            persistStickerEntriesStrict(typeof getStickerEntries === 'function' ? getStickerEntries() : entries);
        }
        log(`控制台：表情包批量自动打标完成，补标 ${result.updatedCount}/${result.candidates} 条`);
        sendJson({ ok: true, ...result });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 500);
    }
    return true;
}
export async function getStickersOfficialPacks({ url, cfg, USER_STICKERS_DIR, ctx, sendJson, installingOfficialPacks, }) {
    try {
        const refreshRemote = url.searchParams.get('refresh') === '1';
        const disabledPacks = normalizeDisabledPacks(cfg?.socialV2?.sticker?.disabledPacks);
        const out = await listOfficialStickerPacks({
            userStickersDir: USER_STICKERS_DIR,
            disabledPacks,
            repo: cfg?.updater?.repo || '',
            refreshRemote,
            ...(typeof ctx.officialPackFetchImpl === 'function' ? { fetchImpl: ctx.officialPackFetchImpl } : {}),
        });
        sendJson({
            ...out,
            installing: [...installingOfficialPacks],
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, err?.statusCode || 500);
    }
    return true;
}
export async function postStickersOfficialPacksInstall({ readBody, sendJson, ctx, installingOfficialPacks, USER_STICKERS_DIR, cfg, persistDisabledPacks, syncStickerLibrary, saveStickerStoreSafe, scanLocalStickerEntries, getStickerEntries, persistStickerEntriesStrict, log, }) {
    const body = await readBody();
    const packId = String(body?.packId || body?.id || '')
        .trim()
        .toLowerCase();
    if (!packId) {
        sendJson({ ok: false, error: 'packId 不能为空' }, 400);
        return true;
    }
    if (ctx.stickerStoreWritable === false) {
        sendJson({ ok: false, error: '表情库处于只读降级状态，暂时无法安装扩展表情包' }, 503);
        return true;
    }
    if (installingOfficialPacks.has(packId)) {
        sendJson({ ok: false, error: `官方表情包「${packId}」正在下载安装中，请稍候…` }, 409);
        return true;
    }
    installingOfficialPacks.add(packId);
    try {
        const installed = await installOfficialStickerPack({
            packId,
            userStickersDir: USER_STICKERS_DIR,
            repo: cfg?.updater?.repo || '',
            ...(typeof ctx.officialPackFetchImpl === 'function' ? { fetchImpl: ctx.officialPackFetchImpl } : {}),
        });
        const curDisabled = normalizeDisabledPacks(cfg?.socialV2?.sticker?.disabledPacks);
        if (curDisabled.includes(installed.packId)) {
            persistDisabledPacks(curDisabled.filter((p) => p !== installed.packId));
        }
        if (typeof syncStickerLibrary === 'function') {
            await syncStickerLibrary(true).catch(() => null);
            saveStickerStoreSafe?.();
        }
        else if (typeof scanLocalStickerEntries === 'function') {
            const scanned = (scanLocalStickerEntries() || []).map(normalizeStickerEntry).filter((row) => row !== null);
            const prev = (typeof getStickerEntries === 'function' ? getStickerEntries() : []).filter((e) => e &&
                !String(e.id || '')
                    .toLowerCase()
                    .startsWith(`local:${installed.packId}/`));
            const seen = new Set(prev.map((e) => e.id));
            const merged = [...prev];
            for (const s of scanned) {
                if (!seen.has(s.id)) {
                    merged.push(s);
                    seen.add(s.id);
                }
            }
            persistStickerEntriesStrict(merged);
        }
        const latestCatalog = await listOfficialStickerPacks({
            userStickersDir: USER_STICKERS_DIR,
            disabledPacks: normalizeDisabledPacks(cfg?.socialV2?.sticker?.disabledPacks),
            repo: cfg?.updater?.repo || '',
            refreshRemote: false,
            ...(typeof ctx.officialPackFetchImpl === 'function' ? { fetchImpl: ctx.officialPackFetchImpl } : {}),
        });
        log(`控制台：已按需下载安装官方扩展表情包 ${installed.name} (${installed.packId}，共 ${installed.installedCount} 张)`);
        sendJson({
            ...installed,
            packs: latestCatalog.packs,
            totalStickers: typeof getStickerEntries === 'function' ? getStickerEntries().length : installed.installedCount,
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, err?.statusCode || 500);
    }
    finally {
        installingOfficialPacks.delete(packId);
    }
    return true;
}
export async function postStickersOfficialPacksUninstall({ readBody, sendJson, installingOfficialPacks, ctx, getStickerEntries, persistStickerEntriesStrict, USER_STICKERS_DIR, cfg, persistDisabledPacks, log, }) {
    try {
        const body = await readBody();
        const packId = String(body?.packId || body?.id || '')
            .trim()
            .toLowerCase();
        if (!packId) {
            sendJson({ ok: false, error: 'packId 不能为空' }, 400);
            return true;
        }
        if (installingOfficialPacks.has(packId)) {
            sendJson({ ok: false, error: `官方表情包「${packId}」正在安装中，请等待完成后再卸载` }, 409);
            return true;
        }
        if (ctx.stickerStoreWritable === false) {
            sendJson({ ok: false, error: '表情库处于只读降级状态，禁止卸载扩展表情包' }, 503);
            return true;
        }
        const cur = typeof getStickerEntries === 'function' ? [...getStickerEntries()] : [];
        const prefix = `local:${packId}/`;
        const nextList = cur.filter((e) => {
            if (!e)
                return false;
            if (isBuiltinStickerEntry(e))
                return true;
            return !String(e.id || '')
                .toLowerCase()
                .startsWith(prefix);
        });
        // 先落盘表情索引，再物理清理扩展包目录，确保磁盘写失败时文件不丢失
        persistStickerEntriesStrict(nextList);
        const removed = uninstallOfficialStickerPack({
            packId,
            userStickersDir: USER_STICKERS_DIR,
        });
        const curDisabled = normalizeDisabledPacks(cfg?.socialV2?.sticker?.disabledPacks);
        if (curDisabled.includes(removed.packId)) {
            persistDisabledPacks(curDisabled.filter((p) => p !== removed.packId));
        }
        const latestCatalog = await listOfficialStickerPacks({
            userStickersDir: USER_STICKERS_DIR,
            disabledPacks: normalizeDisabledPacks(cfg?.socialV2?.sticker?.disabledPacks),
            repo: cfg?.updater?.repo || '',
            refreshRemote: false,
            ...(typeof ctx.officialPackFetchImpl === 'function' ? { fetchImpl: ctx.officialPackFetchImpl } : {}),
        });
        log(`控制台：已卸载官方扩展表情包 ${removed.packId}（清理 ${removed.removedCount} 张本地图片）`);
        sendJson({
            ...removed,
            entriesRemoved: cur.length - nextList.length,
            packs: latestCatalog.packs,
            totalStickers: nextList.length,
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, err?.statusCode || 500);
    }
    return true;
}
