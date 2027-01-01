import crypto from 'node:crypto';
import { resolveFfmpeg, syncLiveFfmpegPathFromDisk } from '../voice-core.js';
import { createCollectionFinalizer } from './v5-sticker-dedup.js';
import { createCollectionStore } from './v5-sticker-collection-store.js';
function stickerLimits(quality, customEdge) {
    const maxBytes = Number(quality?.maxBytes) || 2 * 1024 * 1024;
    return { maxBytes, gifMaxBytes: Number(quality?.gifMaxBytes) || maxBytes,
        maxEdge: customEdge || Number(quality?.maxEdge) || 1280,
        gifMaxEdge: customEdge ? Math.min(customEdge, 3840) : Number(quality?.gifMaxEdge) || 480 };
}
function createImageLoader(services) {
    const { safeFetchBuffer, MEDIA_FETCH_ALLOW_PORTS, mimeFromBuffer, getImageDimensions, MAX_MEDIA_PIXELS, fetchOneBotImage, fetchFaceMedia, } = services;
    return async function loadStickerImage({ primaryUrl, altUrl, messageRef, st, imageIndex }) {
        const MAX_COLLECT_FETCH_BYTES = 25 * 1024 * 1024;
        let rawBuf = null;
        if (primaryUrl) {
            if (!/^https?:\/\//i.test(primaryUrl)) {
                throw new Error('imageUrl 必须为 http(s):// 公网图片链接');
            }
            if (altUrl && !/^https?:\/\//i.test(altUrl)) {
                throw new Error('fallbackUrl 必须为 http(s):// 公网图片链接');
            }
            let fetched = null;
            try {
                fetched = await safeFetchBuffer(primaryUrl, MAX_COLLECT_FETCH_BYTES, {
                    allowPorts: MEDIA_FETCH_ALLOW_PORTS,
                });
            }
            catch (primaryErr) {
                if (altUrl && altUrl !== primaryUrl) {
                    try {
                        fetched = await safeFetchBuffer(altUrl, MAX_COLLECT_FETCH_BYTES, {
                            allowPorts: MEDIA_FETCH_ALLOW_PORTS,
                        });
                    }
                    catch (altErr) {
                        throw new Error(`主图与兜底图均抓取失败（主图：${primaryErr?.message ?? primaryErr}；兜底：${altErr?.message ?? altErr}）`);
                    }
                }
                else {
                    throw primaryErr;
                }
            }
            rawBuf = fetched?.buffer || null;
            const mimeType = rawBuf ? mimeFromBuffer(rawBuf) : '';
            if (!rawBuf || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) {
                throw new Error('抓取内容不是受支持的图片格式（PNG/JPEG/GIF/WebP）');
            }
            const dims = getImageDimensions(rawBuf);
            if (dims && dims.width * dims.height > MAX_MEDIA_PIXELS) {
                throw new Error(`图片像素超限（${dims.width}x${dims.height}），已拒绝收藏`);
            }
        }
        else {
            if (!messageRef)
                throw new Error('必须提供 messageId 或 imageUrl 之一');
            const found = (st.recentMessages || []).find((m) => m && (String(m.seq) === messageRef || (m.messageId && String(m.messageId) === messageRef)));
            if (!found)
                throw new Error('找不到这条消息，请确认 messageId/seq 有效且属于当前会话');
            if (found.isSelf)
                throw new Error('不能收藏自己发的表情，只能收藏群友发的');
            const mediaList = Array.isArray(found.media) ? found.media : [];
            if (!mediaList.length)
                throw new Error('这条消息没有可收藏的图片/表情');
            if (imageIndex >= mediaList.length) {
                throw new Error(`imageIndex=${imageIndex} 超出范围，这条消息共 ${mediaList.length} 张图片/表情`);
            }
            const media = mediaList[imageIndex];
            if (media?.kind === 'image' || media?.kind === 'sticker') {
                const img = await fetchOneBotImage(media, { maxBytes: MAX_COLLECT_FETCH_BYTES });
                if (img?.buffer) {
                    rawBuf = img.buffer;
                }
                else {
                    throw new Error('无法安全获取该图片字节，已拒绝收藏');
                }
            }
            else if (media?.kind === 'face') {
                const face = await fetchFaceMedia(media);
                if (face?.buffer)
                    rawBuf = face.buffer;
            }
            if (!rawBuf)
                throw new Error('无法获取该表情的图片源');
        }
        return rawBuf;
    };
}
function createNoteHandlers(services) {
    const { getStickerEntries, findSticker, getVisibleStickerEntries, canonicalV2Key, applyStickerNote, setStickerEntries, saveStickerStoreSafe, getBot, syncStickerLibrary, } = services;
    // 更新本地 AI 认知（含义/标签/用法）。
    function applyStickerNoteV2(stickerId, note, tags, usage, currentKey = '') {
        const stickerEntries = getStickerEntries();
        if (currentKey && !findSticker(getVisibleStickerEntries(stickerEntries, currentKey), stickerId)) {
            return null;
        }
        const patch = {};
        if (note !== undefined && note !== null)
            patch.note = String(note);
        if (tags !== undefined && tags !== null)
            patch.tags = Array.isArray(tags) ? tags.map(String) : String(tags).split(/[,，\s]+/);
        if (usage !== undefined && usage !== null)
            patch.usage = String(usage);
        // 备注归属到写它的那个会话：备注内容常带群号/人名/话题，不该出现在别的会话的提示词里。
        // 控制台（无会话上下文）写下的备注保持全局。
        if (currentKey) {
            const scope = canonicalV2Key(currentKey);
            // key 不合法时保持原归属；退回 'global' 等于把私有备注广播给所有会话（fail-open）。
            if (scope)
                patch.noteScope = scope;
        }
        const updated = applyStickerNote(stickerEntries, stickerId, patch);
        if (!updated.entry)
            return null;
        setStickerEntries(updated.entries);
        saveStickerStoreSafe();
        return updated.entry;
    }
    // 修改 QQ 账号里的收藏表情备注（modify_custom_face），并同步本地 desc。
    async function setStickerRemarkV2(stickerId, remark, currentKey = '') {
        const bot = getBot();
        const synced = await syncStickerLibrary(false);
        const currentEntries = getStickerEntries();
        const pool = currentKey
            ? getVisibleStickerEntries(synced?.entries ?? currentEntries, currentKey)
            : (synced?.entries ?? currentEntries);
        const entry = findSticker(pool, stickerId);
        if (!entry)
            throw new Error(`找不到表情 ${stickerId}，请先用 qq_list_stickers 获取有效 id`);
        const cleanRemark = String(remark ?? '')
            .trim()
            .slice(0, 50);
        const response = await bot.request('modify_custom_face', { emoji_id: entry.id, desc: cleanRemark });
        if (!response || response.status !== 'ok' || response.retcode !== 0) {
            throw new Error(`modify_custom_face 失败: ${response?.wording || response?.retcode || 'unknown'}`);
        }
        const updated = applyStickerNote(getStickerEntries(), entry.id, {});
        // 直接改 desc（保留本地认知）
        const idx = (updated.entries || []).findIndex((e) => e.id === entry.id);
        if (idx >= 0) {
            updated.entries[idx] = {
                ...updated.entries[idx],
                desc: cleanRemark,
                updatedAt: new Date().toISOString(),
            };
        }
        setStickerEntries(updated.entries);
        saveStickerStoreSafe();
        return getStickerEntries().find((e) => e.id === entry.id) || null;
    }
    return { applyStickerNoteV2, setStickerRemarkV2 };
}
function createCollector(services, loadStickerImage, finalizeCollect, applyStickerNoteV2) {
    const { getCfg, getBot, captureSendGuard, getSocialV2State, compressImageForSticker, normalizeNoteScope, findSticker, getStickerEntries, stickerForScope, } = services;
    const inFlightCollects = new Map();
    async function collectStickerV2(key, input, maybeRemark = '') {
        const cfg = getCfg();
        const bot = getBot();
        const opts = input && typeof input === 'object' && !Array.isArray(input)
            ? input
            : { messageId: input, remark: maybeRemark };
        const messageRef = String(opts.messageId ?? opts.seq ?? '').trim();
        const primaryUrl = String(opts.imageUrl ?? '').trim();
        const altUrl = String(opts.fallbackUrl ?? '').trim();
        const requestedIndex = Number(opts.imageIndex);
        const imageIndex = Number.isFinite(requestedIndex) ? Math.max(0, Math.round(requestedIndex)) : 0;
        const compress = opts.compress === true;
        const requestedEdge = Number(opts.maxEdge);
        const customEdge = requestedEdge > 0 ? Math.round(requestedEdge) : 0;
        const rawTags = Array.isArray(opts.tags) ? opts.tags : [];
        const cleanTags = rawTags
            .map((t) => String(t ?? '')
            .trim()
            .slice(0, 20))
            .filter(Boolean)
            .slice(0, 12);
        const maxRemarkChars = Math.max(1, Number(cfg.socialV2?.sticker?.collect?.maxRemarkChars) || 20);
        const cleanRemark = String(opts.remark ?? '')
            .trim()
            .slice(0, maxRemarkChars);
        const cleanUsage = typeof opts.usage === 'string' ? opts.usage.trim().slice(0, 200) : '';
        const recordCollectionNotes = (id) => {
            if (cleanRemark || cleanTags.length || cleanUsage) {
                applyStickerNoteV2(id, cleanRemark || undefined, cleanTags.length ? cleanTags : undefined, cleanUsage || undefined, key);
            }
        };
        const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: Boolean(primaryUrl) });
        const st = getSocialV2State(key);
        const rawBuf = await loadStickerImage({ primaryUrl, altUrl, messageRef, st, imageIndex });
        opts.checkLearning?.();
        const liveFfmpegFromCfg = syncLiveFfmpegPathFromDisk(cfg);
        const extraRoot = String(cfg?.wechat?.whaleWebhook?.managedLauncher?.installDir || '').trim();
        const ffmpegPath = resolveFfmpeg({
            ffmpegPath: process.env.FFMPEG_PATH || liveFfmpegFromCfg || cfg.socialV2?.voice?.ffmpegPath || null,
            extraRoots: extraRoot ? [extraRoot] : [],
        }) || null;
        const comp = await compressImageForSticker(rawBuf, {
            ...stickerLimits(cfg.socialV2?.sticker?.collect, customEdge),
            force: compress,
            ffmpegPath,
        });
        if (!comp.ok || !comp.buffer) {
            throw new Error(comp.error || '图片压缩失败，无法收藏');
        }
        opts.checkLearning?.();
        assertSendAllowed();
        const collectionScope = key ? normalizeNoteScope(key) : 'global';
        const rawMd5 = crypto.createHash('md5').update(rawBuf).digest('hex').toUpperCase();
        const inflightKey = `${collectionScope}::${rawMd5}`;
        const shared = opts.forceDuplicate === true ? undefined : inFlightCollects.get(inflightKey);
        if (shared) {
            const sharedRes = await shared.catch(() => null);
            opts.checkLearning?.();
            if (sharedRes?.emojiId) {
                recordCollectionNotes(sharedRes.emojiId);
                const latestShared = findSticker(getStickerEntries(), sharedRes.emojiId) || sharedRes.entry;
                return {
                    ...sharedRes,
                    learningSkipped: false,
                    entry: stickerForScope(latestShared, key),
                    remark: cleanRemark,
                    via: 'dedup_inflight',
                    deduplicated: true,
                    duplicateOf: sharedRes.emojiId,
                    matchReason: 'inflight_md5_exact',
                    matchDistance: 0,
                };
            }
        }
        const runPromise = finalizeCollect({
            cfg,
            bot,
            opts,
            key,
            rawBuf,
            rawMd5,
            comp,
            ffmpegPath,
            collectionScope,
            assertSendAllowed,
            recordCollectionNotes,
            cleanRemark,
        });
        if (opts.forceDuplicate !== true) {
            inFlightCollects.set(inflightKey, runPromise);
        }
        try {
            return await runPromise;
        }
        finally {
            if (inFlightCollects.get(inflightKey) === runPromise) {
                inFlightCollects.delete(inflightKey);
            }
        }
    }
    return collectStickerV2;
}
export function createStickerCollectAndNotesRuntime(services) {
    return assembleStickerCollectAndNotesRuntime({
        stickerRuntime: services, noteVisibility: services, stickerImports: services,
        stickerSession: services, stickerImages: services, collectionPolicy: services,
    });
}
export function assembleStickerCollectAndNotesRuntime(services) {
    const { stickerRuntime, noteVisibility, stickerImports, stickerSession, stickerImages, collectionPolicy } = services;
    const library = {
        USER_STICKERS_DIR: stickerRuntime.USER_STICKERS_DIR,
        getBot: stickerRuntime.getBot,
        getStickerEntries: stickerRuntime.getStickerEntries,
        setStickerEntries: stickerRuntime.setStickerEntries,
        findSticker: noteVisibility.findSticker,
        getVisibleStickerEntries: noteVisibility.getVisibleStickerEntries,
        applyStickerNote: noteVisibility.applyStickerNote,
        normalizeStickerEntry: noteVisibility.normalizeStickerEntry,
        normalizeNoteScope: noteVisibility.normalizeNoteScope,
        getStickerPrivacyScope: noteVisibility.getStickerPrivacyScope,
        noteScopeVisible: noteVisibility.noteScopeVisible,
        stickerForScope: noteVisibility.stickerForScope,
        importStickerBatch: stickerImports.importStickerBatch,
        ...(stickerImports.importStickerBatchAsync !== undefined ? { importStickerBatchAsync: stickerImports.importStickerBatchAsync } : {}),
        mergeLocalStickersIntoLibrary: stickerImports.mergeLocalStickersIntoLibrary,
        syncStickerLibrary: stickerImports.syncStickerLibrary,
        saveStickerStoreSafe: stickerImports.saveStickerStoreSafe,
    };
    const { applyStickerNoteV2, setStickerRemarkV2 } = createNoteHandlers({
        ...library, canonicalV2Key: stickerSession.canonicalV2Key,
    });
    const store = createCollectionStore({
        ...library,
        ...(collectionPolicy.shouldForkScopedSticker !== undefined ? { shouldForkScopedSticker: collectionPolicy.shouldForkScopedSticker } : {}),
        log: collectionPolicy.log,
    });
    const finalize = createCollectionFinalizer({
        ...library,
        ...(stickerImages.computeImageDHashAsync !== undefined ? { computeImageDHashAsync: stickerImages.computeImageDHashAsync } : {}),
        ...(stickerImages.computeImageDHash !== undefined ? { computeImageDHash: stickerImages.computeImageDHash } : {}),
        ...(stickerImages.readStickerImageBuffer !== undefined ? { readStickerImageBuffer: stickerImages.readStickerImageBuffer } : {}),
        log: collectionPolicy.log,
    }, store);
    const loadImage = createImageLoader({
        MAX_MEDIA_PIXELS: stickerRuntime.MAX_MEDIA_PIXELS,
        MEDIA_FETCH_ALLOW_PORTS: stickerRuntime.MEDIA_FETCH_ALLOW_PORTS,
        safeFetchBuffer: stickerImages.safeFetchBuffer,
        mimeFromBuffer: stickerImages.mimeFromBuffer,
        getImageDimensions: stickerImages.getImageDimensions,
        fetchOneBotImage: stickerImages.fetchOneBotImage,
        fetchFaceMedia: stickerImages.fetchFaceMedia,
    });
    const collectStickerV2 = createCollector({
        captureSendGuard: stickerSession.captureSendGuard,
        getSocialV2State: stickerSession.getSocialV2State,
        getCfg: stickerRuntime.getCfg,
        getBot: stickerRuntime.getBot,
        getStickerEntries: stickerRuntime.getStickerEntries,
        compressImageForSticker: stickerImages.compressImageForSticker,
        normalizeNoteScope: noteVisibility.normalizeNoteScope,
        findSticker: noteVisibility.findSticker,
        stickerForScope: noteVisibility.stickerForScope,
    }, loadImage, finalize, applyStickerNoteV2);
    return { applyStickerNoteV2, setStickerRemarkV2, collectStickerV2 };
}
