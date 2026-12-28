import crypto from 'node:crypto';
function createOfficialWriter(services) {
    const { getStickerEntries, findSticker, normalizeStickerEntry, setStickerEntries, saveStickerStoreSafe, syncStickerLibrary, stickerForScope, } = services;
    return async function commitOfficial(job, emojiId, stampCollectedScope) {
        const { assertSendAllowed, imgMd5, imgDhash, imgHashInfo, collectionScope, recordCollectionNotes, key, cleanRemark, comp, } = job;
        assertSendAllowed();
        const currentEntries = getStickerEntries();
        const existingEntry = findSticker(currentEntries, emojiId);
        if (!existingEntry) {
            const seeded = normalizeStickerEntry({
                id: emojiId,
                resId: emojiId,
                md5: imgMd5,
                ...(imgDhash ? { dhash: imgDhash } : {}),
                ...(imgDhash && imgHashInfo.pixelDecoded ? { dhashVer: 2 } : {}),
                source: 'qq',
                pack: 'qq',
                pendingSync: true,
                noteScope: collectionScope !== 'global' ? collectionScope : 'global',
                ...(collectionScope !== 'global' ? { collectedScope: collectionScope } : {}),
            });
            if (seeded) {
                setStickerEntries([...currentEntries, seeded]);
                saveStickerStoreSafe();
            }
        }
        else {
            setStickerEntries(currentEntries.map((e) => e && e.id === existingEntry.id
                ? {
                    ...e,
                    md5: e.md5 || imgMd5,
                    ...(imgDhash && (!e.dhash || Number(e.dhashVer) < 2)
                        ? { dhash: imgDhash, ...(imgHashInfo.pixelDecoded ? { dhashVer: 2 } : {}) }
                        : {}),
                    pendingSync: true,
                    ...(collectionScope !== 'global' && !e.collectedScope
                        ? { collectedScope: collectionScope }
                        : {}),
                    ...(collectionScope !== 'global' && (!e.noteScope || e.noteScope === 'global')
                        ? { noteScope: collectionScope }
                        : {}),
                }
                : e));
            saveStickerStoreSafe();
        }
        stampCollectedScope(emojiId);
        await syncStickerLibrary(true, { afterMutation: true });
        stampCollectedScope(emojiId);
        recordCollectionNotes(emojiId);
        const entry = findSticker(getStickerEntries(), emojiId);
        return {
            emojiId,
            entry: stickerForScope(entry, key),
            remark: cleanRemark,
            compressed: Boolean(comp.compressed),
            compressNote: comp.note || '',
            via: 'qq_official',
        };
    };
}
function createLocalWriter(services) {
    const { log, getStickerEntries, getStickerPrivacyScope, USER_STICKERS_DIR, importStickerBatchAsync, importStickerBatch, findSticker, setStickerEntries, mergeLocalStickersIntoLibrary, saveStickerStoreSafe, stickerForScope, } = services;
    return async function commitLocal(job, officialErrMsg, stampCollectedScope) {
        const { comp, collectionScope, ffmpegPath, recordCollectionNotes, key, cleanRemark } = job;
        if (officialErrMsg) {
            log(`[sticker] add_custom_face 未入库（${officialErrMsg}），自动降级保存到本地 collected 表情包`);
        }
        const imgSha1 = crypto.createHash('sha1').update(comp.buffer).digest('hex').slice(0, 12);
        const scopeTag = collectionScope !== 'global'
            ? `${crypto.createHash('sha1').update(collectionScope).digest('hex').slice(0, 8)}_`
            : '';
        const neutralStem = `collected_${scopeTag}${imgSha1}`;
        const currentEntries = getStickerEntries();
        const dedupPool = collectionScope !== 'global'
            ? currentEntries.filter((e) => e && getStickerPrivacyScope(e) === collectionScope)
            : currentEntries.filter((e) => e && getStickerPrivacyScope(e) === 'global');
        const batchArgs = {
            files: [{ name: `${neutralStem}${comp.ext || '.png'}`, buffer: comp.buffer }],
            pack: 'collected',
            userStickersDir: USER_STICKERS_DIR,
            existingEntries: dedupPool,
            ffmpegPath: ffmpegPath || '',
        };
        const batchRes = typeof importStickerBatchAsync === 'function'
            ? await importStickerBatchAsync(batchArgs)
            : importStickerBatch(batchArgs);
        let localId = batchRes.imported?.[0]?.id || '';
        if (!localId && batchRes.skipped?.[0]?.reason === 'duplicate' && batchRes.skipped?.[0]?.duplicateOf) {
            const dupEntry = findSticker(dedupPool, String(batchRes.skipped[0].duplicateOf));
            if (dupEntry)
                localId = dupEntry.id;
        }
        if (!localId) {
            const reason = batchRes.skipped?.[0]?.reason || 'unknown';
            throw new Error(`收藏到本地表情库失败（reason=${reason}${officialErrMsg ? `；QQ端=${officialErrMsg}` : ''}）`);
        }
        setStickerEntries(mergeLocalStickersIntoLibrary(getStickerEntries()));
        stampCollectedScope(localId);
        saveStickerStoreSafe();
        recordCollectionNotes(localId);
        const localEntry = findSticker(getStickerEntries(), localId);
        return {
            emojiId: localId,
            entry: stickerForScope(localEntry, key),
            remark: cleanRemark,
            compressed: Boolean(comp.compressed),
            compressNote: comp.note || '',
            via: 'local_pack',
        };
    };
}
export function createCollectionStore(services) {
    const { normalizeNoteScope, getStickerEntries, findSticker, setStickerEntries, saveStickerStoreSafe, getStickerPrivacyScope, shouldForkScopedSticker, noteScopeVisible, } = services;
    const commitOfficial = createOfficialWriter(services);
    const commitLocal = createLocalWriter(services);
    return async function storeCollection(job) {
        const { bot, cfg, comp, key, collectionScope } = job;
        let emojiId = '';
        let officialErrMsg = '';
        const canTryOfficial = Boolean(bot?.isConnected || cfg.onebot?.httpUrl);
        if (canTryOfficial) {
            try {
                const file = 'base64://' + comp.buffer.toString('base64');
                const addRes = await bot.request('add_custom_face', { file });
                if (addRes && addRes.status === 'ok' && addRes.retcode === 0 && addRes.data?.emoji_id) {
                    emojiId = String(addRes.data.emoji_id);
                }
                else {
                    officialErrMsg = String(addRes?.wording || addRes?.retcode || 'empty emoji_id');
                }
            }
            catch (err) {
                officialErrMsg = String(err?.message ?? err);
            }
        }
        const stampCollectedScope = (targetId) => {
            if (!key || !targetId)
                return;
            const scope = normalizeNoteScope(key);
            if (!scope || scope === 'global')
                return;
            const currentEntries = getStickerEntries();
            const hit = findSticker(currentEntries, targetId);
            if (hit && !hit.collectedScope) {
                setStickerEntries(currentEntries.map((e) => (e && e.id === hit.id ? { ...e, collectedScope: scope } : e)));
                saveStickerStoreSafe();
            }
        };
        if (emojiId && collectionScope !== 'global') {
            const existingSameId = findSticker(getStickerEntries(), emojiId);
            if (existingSameId) {
                const existingScope = getStickerPrivacyScope(existingSameId);
                const forkNeeded = typeof shouldForkScopedSticker === 'function'
                    ? shouldForkScopedSticker(existingScope, key)
                    : existingScope === 'global' || !noteScopeVisible(existingScope, key);
                if (forkNeeded) {
                    officialErrMsg =
                        existingScope === 'global'
                            ? `emoji_id ${emojiId} 为既有全局收藏，本会话改为独立保存私有副本`
                            : `emoji_id ${emojiId} 已属于其他会话`;
                    emojiId = '';
                }
            }
        }
        return emojiId
            ? commitOfficial(job, emojiId, stampCollectedScope)
            : commitLocal(job, officialErrMsg, stampCollectedScope);
    };
}
