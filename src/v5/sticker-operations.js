import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import { computeImageDHashDetailedAsync, findDuplicateStickers, isUnknownSticker, importStickerBatchAsync, } from '../sticker-ops.js';
import { filterStickerEntries, getStickerPrivacyScope, getStickerPack, isBuiltinStickerEntry, normalizeDisabledPacks, normalizeStickerEntry, nowIso, sanitizeStickerText, } from '../sticker-lib.js';
function requireSticker(input) {
    const record = normalizeStickerEntry(input);
    if (!record)
        throw new Error('Invalid sticker ID');
    return record;
}
function classifyStickerOrigin(entry) {
    if (isBuiltinStickerEntry(entry))
        return 'builtin';
    if (entry?.source === 'qq' || !String(entry?.id || '').startsWith('local:'))
        return 'qq';
    return 'user';
}
function normalizeTagInput(tags) {
    const arr = Array.isArray(tags) ? tags : String(tags ?? '').split(/[,，\s]+/);
    return [...new Set(arr.map((t) => sanitizeStickerText(t, 24)).filter(Boolean))].slice(0, 20);
}
async function hashStickerEntries(entries, dryRun, { readStickerImageBuffer, ctx, commitStickerEntries, getStickerEntries, }) {
    let hashedCount = 0;
    if (typeof readStickerImageBuffer === 'function') {
        for (const e of entries) {
            const trustedPixelHash = Boolean(e.dhash &&
                (Number(e.dhashVer) >= 2 || /\.(?:png|gif|bmp)(?:\?|#|$)/i.test(`${e.url || ''} ${e.id || ''}`)));
            if (e.md5 && trustedPixelHash)
                continue;
            if (hashedCount >= 120)
                break;
            try {
                const media = await readStickerImageBuffer(e);
                if (media?.buffer && Buffer.isBuffer(media.buffer)) {
                    if (!e.md5)
                        e.md5 = crypto.createHash('md5').update(media.buffer).digest('hex').toUpperCase();
                    if (!trustedPixelHash) {
                        const dh = await computeImageDHashDetailedAsync(media.buffer);
                        if (dh.hash) {
                            e.dhash = dh.hash;
                            if (dh.pixelDecoded)
                                e.dhashVer = 2;
                        }
                    }
                    hashedCount += 1;
                }
            }
            catch (cause) {
                fallbackChannel.publish('routes.extensions-and-stickers:write:handleExtensionsAndStickersRoutes.update', cause);
            }
        }
        if (hashedCount > 0 &&
            dryRun &&
            ctx.stickerStoreWritable !== false &&
            typeof commitStickerEntries === 'function') {
            const backfilledById = new Map(entries.map((x) => [x.id, { md5: x.md5, dhash: x.dhash, dhashVer: x.dhashVer }]));
            const latestForSave = (typeof getStickerEntries === 'function' ? [...getStickerEntries()] : [...entries]).map((item) => {
                const h = item ? backfilledById.get(item.id) : null;
                if (!h)
                    return item;
                return {
                    ...item,
                    ...(h.md5 && !item.md5 ? { md5: h.md5 } : {}),
                    ...(h.dhash ? { dhash: h.dhash } : {}),
                    ...(h.dhashVer ? { dhashVer: h.dhashVer } : {}),
                };
            });
            try {
                commitStickerEntries(latestForSave);
            }
            catch (cause) {
                fallbackChannel.publish('routes.extensions-and-stickers:write:handleExtensionsAndStickersRoutes.commitStickerEntries', cause);
            }
        }
    }
    return hashedCount;
}
export async function postStickersBatchImport({ req, syncStickerLibrary, getStickerEntries, USER_STICKERS_DIR, persistStickerEntriesStrict, log, sendJson, readJsonBodyWithLimit, }) {
    try {
        const body = await readJsonBodyWithLimit(req, 20 * 1024 * 1024);
        const files = Array.isArray(body?.files) ? body.files : [];
        const pack = String(body?.pack || 'custom').trim();
        const rawMaxDist = Number(body?.maxDistance);
        const maxDistance = Number.isFinite(rawMaxDist) ? rawMaxDist : 6;
        if (typeof syncStickerLibrary === 'function') {
            await syncStickerLibrary(false).catch(() => null);
        }
        const curEntries = typeof getStickerEntries === 'function' ? getStickerEntries() : [];
        const res = await importStickerBatchAsync({
            files,
            pack,
            userStickersDir: USER_STICKERS_DIR,
            existingEntries: curEntries,
            maxDistance,
        });
        if (res.imported.length > 0) {
            const nextEntries = [...curEntries];
            const seen = new Set(nextEntries.map((e) => e.id));
            for (const entry of res.imported) {
                if (!seen.has(entry.id)) {
                    nextEntries.push(entry);
                    seen.add(entry.id);
                }
            }
            persistStickerEntriesStrict(nextEntries);
            if (typeof syncStickerLibrary === 'function') {
                await syncStickerLibrary(true).catch(() => null);
            }
        }
        log(`控制台：批量导入表情包 pack=${res.pack}，成功 ${res.importedCount} 张，跳过 ${res.skippedCount} 张`);
        sendJson({
            ok: true,
            ...res,
            total: typeof getStickerEntries === 'function' ? getStickerEntries().length : 0,
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400);
    }
    return true;
}
function combineExactStickerMetadata(entries, report) {
    const byId = new Map(entries.map(e => [e.id, e]));
    for (const { keepId, duplicates } of report.groups) {
        const keep = byId.get(keepId);
        if (!keep)
            continue;
        for (const match of duplicates) {
            const item = byId.get(match.id);
            if (!item || match.reason !== 'md5_exact' || classifyStickerOrigin(item) !== 'user')
                continue;
            keep.localNote ||= item.localNote;
            if (item.usage)
                keep.usage ||= item.usage;
            keep.useCount = (keep.useCount || 0) + (item.useCount || 0);
            keep.lastUsedAt = Math.max(item.lastUsedAt || 0, keep.lastUsedAt || 0);
        }
    }
}
export async function postStickersDedupScan({ readBody, syncStickerLibrary, getStickerEntries, readStickerImageBuffer, ctx, commitStickerEntries, sendJson, persistStickerEntriesStrict, removeUserLocalFile, log, }) {
    try {
        const body = await readBody();
        const dryRun = body?.dryRun !== false;
        const rawMaxDist = Number(body?.maxDistance);
        const maxDistance = Number.isFinite(rawMaxDist) ? rawMaxDist : 6;
        if (typeof syncStickerLibrary === 'function') {
            await syncStickerLibrary(false).catch(() => null);
        }
        const initial = getStickerEntries();
        const snapshot = JSON.stringify(initial);
        const entries = structuredClone(initial.filter(e => !e.disabled && !e.pendingSync));
        const hashedCount = await hashStickerEntries(entries, dryRun, {
            readStickerImageBuffer,
            ctx,
            commitStickerEntries,
            getStickerEntries,
        });
        if (!dryRun && JSON.stringify(getStickerEntries()) !== snapshot) {
            sendJson({ ok: false, error: '扫描期间表情库已变化，请重新扫描' }, 409);
            return true;
        }
        const report = findDuplicateStickers(entries, { maxDistance, protectScopes: true });
        let hiddenCount = 0;
        let removedCount = 0;
        let removedFiles = 0;
        if (!dryRun && report.totalDuplicates > 0) {
            if (ctx.stickerStoreWritable === false) {
                sendJson({
                    ok: false,
                    error: '表情库处于只读降级状态（启动时加载失败，未覆盖原文件），禁止清理去重',
                }, 503);
                return true;
            }
            const dupIds = new Set();
            for (const g of report.groups) {
                for (const d of g.duplicates)
                    dupIds.add(d.id);
            }
            // 耗时异步拉图后重新基于最新 getStickerEntries() 合并哈希与去重变更，避免覆盖期间新改动
            const hashById = new Map(entries.map((x) => [x.id, { md5: x.md5, dhash: x.dhash, dhashVer: x.dhashVer }]));
            const latest = structuredClone(getStickerEntries());
            combineExactStickerMetadata(latest, report);
            const nextEntries = [];
            const filesToRemoveAfterCommit = [];
            for (const e of latest) {
                if (!e)
                    continue;
                const h = hashById.get(e.id);
                const enriched = h
                    ? {
                        ...e,
                        ...(h.md5 && !e.md5 ? { md5: h.md5 } : {}),
                        ...(h.dhash ? { dhash: h.dhash } : {}),
                        ...(h.dhashVer ? { dhashVer: h.dhashVer } : {}),
                    }
                    : e;
                if (dupIds.has(enriched.id)) {
                    const origin = classifyStickerOrigin(enriched);
                    if (origin === 'builtin' || origin === 'qq') {
                        // 内置与 QQ 收藏表情无法物理删源，统一转为持久化禁用防止下次同步复活
                        nextEntries.push(requireSticker({ ...enriched, disabled: true, hiddenReason: 'dedup', updatedAt: nowIso() }));
                        hiddenCount += 1;
                        removedCount += 1;
                    }
                    else {
                        filesToRemoveAfterCommit.push(enriched);
                        removedCount += 1;
                    }
                }
                else {
                    nextEntries.push(enriched);
                }
            }
            persistStickerEntriesStrict(nextEntries);
            for (const itemToRemove of filesToRemoveAfterCommit) {
                if (removeUserLocalFile(itemToRemove))
                    removedFiles += 1;
            }
        }
        else if (hashedCount > 0 && ctx.stickerStoreWritable !== false) {
            const hashById = new Map(entries.map((x) => [x.id, { md5: x.md5, dhash: x.dhash }]));
            const latest = typeof getStickerEntries === 'function'
                ? getStickerEntries().map((e) => {
                    const h = e && hashById.get(e.id);
                    return h
                        ? {
                            ...e,
                            ...(h.md5 && !e.md5 ? { md5: h.md5 } : {}),
                            ...(h.dhash && !e.dhash ? { dhash: h.dhash } : {}),
                        }
                        : e;
                })
                : entries;
            persistStickerEntriesStrict(latest);
        }
        log(`控制台：表情包 dHash 去重扫描完成 (dryRun=${dryRun}, 重复=${report.totalDuplicates}, 清理=${removedCount})`);
        sendJson({ ok: true, dryRun, hashedCount, removedCount, removedFiles, hiddenCount, ...report });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 500);
    }
    return true;
}
function sessionAvailability(url, all, cfg) {
    const currentKey = url.searchParams.get('session')?.trim();
    if (!currentKey || !/^(?:(?:qq|wechat):)?(?:group|private):[^:\s]{1,80}$/.test(currentKey))
        return {};
    const settings = cfg?.socialV2?.sticker;
    const available = filterStickerEntries(all, { currentKey, includeBuiltin: settings?.includeBuiltinStickers !== false,
        disabledPacks: settings?.disabledPacks ?? [], shareCollectedAcrossGroups: settings?.collect?.shareAcrossGroups === true }).length;
    return { available };
}
export async function getStickersManage({ syncStickerLibrary, getStickerEntries, scanLocalStickerEntries, cfg, url, sendJson, }) {
    try {
        if (typeof syncStickerLibrary === 'function') {
            await syncStickerLibrary(false).catch(() => null);
        }
        const baseAll = (typeof getStickerEntries === 'function' ? getStickerEntries() : [])
            .map(normalizeStickerEntry)
            .filter((row) => row !== null);
        // 即使全局关闭 includeBuiltinStickers，管理面板仍补全未入库的内置表情供可视化查看/微调
        const all = [...baseAll];
        const seenManageIds = new Set(all.map((x) => x.id));
        if (typeof scanLocalStickerEntries === 'function') {
            for (const b of scanLocalStickerEntries({ forceIncludeBuiltin: true }) || []) {
                const norm = normalizeStickerEntry(b);
                if (norm && !seenManageIds.has(norm.id)) {
                    all.push(norm);
                    seenManageIds.add(norm.id);
                }
            }
        }
        const includeBuiltin = cfg?.socialV2?.sticker?.includeBuiltinStickers !== false;
        const disabledPacks = normalizeDisabledPacks(cfg?.socialV2?.sticker?.disabledPacks);
        const disabledPackSet = new Set(disabledPacks);
        const stats = { globalEnabled: 0, maxListCount: Math.min(500, Math.max(1, Number(cfg?.socialV2?.sticker?.maxListCount) || 100)), ...sessionAvailability(url, all, cfg), total: all.length, enabled: 0, disabled: 0, builtin: 0, user: 0, qq: 0 };
        const packMap = new Map();
        for (const e of all) {
            const origin = classifyStickerOrigin(e);
            const packName = getStickerPack(e);
            const packOff = disabledPackSet.has(packName.toLowerCase());
            const globalOff = origin === 'builtin' && !includeBuiltin;
            const effectiveDisabled = e.disabled === true || packOff || globalOff;
            if (effectiveDisabled)
                stats.disabled += 1;
            else {
                stats.enabled += 1;
                if (getStickerPrivacyScope(e) === 'global')
                    stats.globalEnabled += 1;
            }
            if (origin === 'builtin')
                stats.builtin += 1;
            else if (origin === 'user')
                stats.user += 1;
            else
                stats.qq += 1;
            const p = packMap.get(packName) || {
                name: packName,
                total: 0,
                enabled: 0,
                disabled: 0,
                builtin: 0,
                packDisabled: packOff,
            };
            p.total += 1;
            if (effectiveDisabled)
                p.disabled += 1;
            else
                p.enabled += 1;
            if (origin === 'builtin')
                p.builtin += 1;
            packMap.set(packName, p);
        }
        const sourceFilter = String(url.searchParams.get('source') || 'all')
            .trim()
            .toLowerCase();
        const packFilter = String(url.searchParams.get('pack') || 'all')
            .trim()
            .toLowerCase();
        const statusFilter = String(url.searchParams.get('status') || 'all')
            .trim()
            .toLowerCase();
        const query = String(url.searchParams.get('query') || '')
            .trim()
            .toLowerCase();
        const filtered = all.filter((e) => {
            const origin = classifyStickerOrigin(e);
            const packName = getStickerPack(e);
            const packOff = disabledPackSet.has(packName.toLowerCase());
            const effectiveDisabled = e.disabled === true || packOff || (origin === 'builtin' && !includeBuiltin);
            if (sourceFilter !== 'all' && origin !== sourceFilter)
                return false;
            if (packFilter !== 'all' && packName.toLowerCase() !== packFilter)
                return false;
            if (statusFilter === 'enabled' && effectiveDisabled)
                return false;
            if (statusFilter === 'unknown' && !isUnknownSticker(e))
                return false;
            if (statusFilter === 'hidden' && !e.hiddenReason)
                return false;
            if (statusFilter === 'disabled' && !effectiveDisabled)
                return false;
            if (query) {
                const hay = `${e.id} ${e.desc} ${e.localNote} ${e.usage} ${packName} ${(e.tags || []).join(' ')}`.toLowerCase();
                if (!hay.includes(query))
                    return false;
            }
            return true;
        });
        const pageSize = Math.min(120, Math.max(12, Number(url.searchParams.get('pageSize')) || 36));
        const total = filtered.length;
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.min(totalPages, Math.max(1, Number(url.searchParams.get('page')) || 1));
        const start = (page - 1) * pageSize;
        const items = filtered.slice(start, start + pageSize).map((e) => {
            const origin = classifyStickerOrigin(e);
            const packName = getStickerPack(e);
            const packDisabled = disabledPackSet.has(packName.toLowerCase());
            const globalDisabled = origin === 'builtin' && !includeBuiltin;
            return {
                ...e,
                imageScope: getStickerPrivacyScope(e),
                origin,
                pack: packName,
                packDisabled,
                effectiveDisabled: e.disabled === true || packDisabled || globalDisabled,
            };
        });
        const packs = [...packMap.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'zh-Hans-CN'));
        sendJson({
            ok: true,
            items,
            total,
            page,
            pageSize,
            totalPages,
            stats,
            packs,
            disabledPacks,
            includeBuiltinStickers: cfg?.socialV2?.sticker?.includeBuiltinStickers !== false,
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 500);
    }
    return true;
}
function publishImage(prev) {
    // Legacy collections can carry the only audience marker on their image.
    const noteScope = prev.noteScope && prev.noteScope !== 'global' ? prev.noteScope : getStickerPrivacyScope(prev);
    return { imagePublic: true, collectedScope: 'global', noteScope };
}
function applyStickerEdit(prev, body) {
    const patch = { ...prev, updatedAt: nowIso() };
    if (typeof body.disabled === 'boolean')
        patch.disabled = body.disabled;
    if (body.desc !== undefined) {
        patch.desc = sanitizeStickerText(body.desc, 200);
        if (patch.desc !== (prev.desc || ''))
            patch.descCustomized = true;
    }
    if (body.tags !== undefined) {
        patch.tags = normalizeTagInput(body.tags);
        if (JSON.stringify(patch.tags) !== JSON.stringify(prev.tags || []))
            patch.tagsCustomized = true;
    }
    if (body.localNote !== undefined)
        patch.localNote = sanitizeStickerText(body.localNote, 200);
    if (body.usage !== undefined)
        patch.usage = sanitizeStickerText(body.usage, 200);
    if (body.pack !== undefined)
        patch.pack = sanitizeStickerText(body.pack, 40) || getStickerPack(prev);
    if (body.makePublic === true || body.visibility === 'global')
        Object.assign(patch, publishImage(prev));
    return normalizeStickerEntry(patch);
}
export async function postStickersUpdate({ readBody, sendJson, getStickerEntries, scanLocalStickerEntries, persistStickerEntriesStrict, log, }) {
    try {
        const body = await readBody();
        const id = String(body?.id || '').trim();
        if (!id) {
            sendJson({ ok: false, error: 'id 不能为空' }, 400);
            return true;
        }
        const cur = typeof getStickerEntries === 'function' ? [...getStickerEntries()] : [];
        let idx = cur.findIndex((e) => e && e.id === id);
        let scanned;
        if (idx < 0 && typeof scanLocalStickerEntries === 'function') {
            scanned = scanLocalStickerEntries({ forceIncludeBuiltin: true });
            const fallbackBuiltin = scanned?.find((e) => e && e.id === id);
            if (fallbackBuiltin) {
                cur.push(requireSticker(fallbackBuiltin));
                idx = cur.length - 1;
            }
        }
        if (idx < 0) {
            sendJson({ ok: false, error: `找不到表情 ${id}` }, 404);
            return true;
        }
        const prev = cur[idx];
        if (prev.hiddenReason && (body.disabled === false || body.resetBuiltin === true) && body.restoreHidden !== true) {
            sendJson({ ok: false, error: '该表情已隐藏，请确认单独恢复' }, 409);
            return true;
        }
        let next;
        if (body?.resetBuiltin === true && isBuiltinStickerEntry(prev)) {
            const freshList = scanned ?? scanLocalStickerEntries?.({ forceIncludeBuiltin: true }) ?? [];
            const fresh = freshList.find((x) => x.id === id);
            next = normalizeStickerEntry({
                ...(fresh || prev),
                id,
                disabled: false,
                descCustomized: false,
                tagsCustomized: false,
                localNote: '',
                noteScope: 'global',
                usage: fresh?.usage || '',
                pack: fresh?.pack || getStickerPack({ id }),
                useCount: prev.useCount || 0,
                lastUsedAt: prev.lastUsedAt || 0,
                lastContext: prev.lastContext || '',
                createdAt: prev.createdAt || nowIso(),
                updatedAt: nowIso(),
            });
        }
        else {
            next = applyStickerEdit(prev, body);
        }
        if (!next) {
            sendJson({ ok: false, error: '表情条目参数无效' }, 400);
            return true;
        }
        cur[idx] = next;
        persistStickerEntriesStrict(cur);
        log(`控制台：更新表情 ${id} (disabled=${next.disabled}, pack=${next.pack})`);
        sendJson({ ok: true, sticker: next });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, err?.statusCode || 500);
    }
    return true;
}
function hideSticker(entry) {
    return requireSticker({ ...entry, disabled: true, hiddenReason: entry.hiddenReason || 'deleted', updatedAt: nowIso() });
}
export async function postStickersDelete({ readBody, sendJson, getStickerEntries, persistStickerEntriesStrict, log, removeUserLocalFile, }) {
    try {
        const body = await readBody();
        const id = String(body?.id || '').trim();
        if (!id) {
            sendJson({ ok: false, error: 'id 不能为空' }, 400);
            return true;
        }
        const cur = typeof getStickerEntries === 'function' ? [...getStickerEntries()] : [];
        const idx = cur.findIndex((e) => e && e.id === id);
        if (idx < 0) {
            sendJson({ ok: false, error: `找不到表情 ${id}` }, 404);
            return true;
        }
        const target = cur[idx];
        const origin = classifyStickerOrigin(target);
        if (origin === 'builtin' || origin === 'qq') {
            const hidden = hideSticker(target);
            cur[idx] = hidden;
            persistStickerEntriesStrict(cur);
            const msg = origin === 'builtin'
                ? '内置表情不可物理删源文件，已转为持久化禁用隐藏（热更新不丢失）'
                : 'QQ 收藏表情已转为持久化禁用隐藏（下次同步不会复活）';
            log(`控制台：已禁用隐藏${origin === 'builtin' ? '内置' : 'QQ 收藏'}表情 ${id}`);
            sendJson({
                ok: true,
                mode: origin === 'builtin' ? 'disabled_builtin' : 'disabled_qq',
                message: msg,
                sticker: hidden,
            });
            return true;
        }
        cur.splice(idx, 1);
        persistStickerEntriesStrict(cur);
        const removedFile = removeUserLocalFile(target);
        log(`控制台：删除表情 ${id}${removedFile ? '（已删除本地文件）' : ''}`);
        sendJson({ ok: true, mode: 'deleted', id, removedFile });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, err?.statusCode || 500);
    }
    return true;
}
export async function postStickersBatchAction({ readBody, sendJson, persistDisabledPacks, log, ctx, getStickerEntries, persistStickerEntriesStrict, removeUserLocalFile, }) {
    try {
        const body = await readBody();
        const action = String(body?.action || '').trim();
        if (action === 'togglePack') {
            const packName = sanitizeStickerText(body?.pack, 40).toLowerCase();
            if (!packName) {
                sendJson({ ok: false, error: 'pack 不能为空' }, 400);
                return true;
            }
            const disabledPacks = await persistDisabledPacks((current) => {
                const nextSet = new Set(current);
                const enable = typeof body.enabled === 'boolean' ? body.enabled : nextSet.has(packName);
                if (enable)
                    nextSet.delete(packName);
                else
                    nextSet.add(packName);
                return [...nextSet];
            });
            const wantEnabled = !disabledPacks.includes(packName);
            log(`控制台：分组 ${packName} 已${wantEnabled ? '启用' : '禁用'}`);
            sendJson({ ok: true, pack: packName, disabled: !wantEnabled, disabledPacks });
            return true;
        }
        if (ctx.stickerStoreWritable === false) {
            sendJson({
                ok: false,
                error: '表情库处于只读降级状态（启动时加载失败，未覆盖原文件），禁止批量写表情库',
            }, 503);
            return true;
        }
        const ids = Array.isArray(body?.ids)
            ? [...new Set(body.ids.map((x) => String(x || '').trim()).filter(Boolean))]
            : [];
        if (ids.length === 0) {
            sendJson({ ok: false, error: '请先选择至少一条表情' }, 400);
            return true;
        }
        const idSet = new Set(ids);
        const cur = typeof getStickerEntries === 'function' ? [...getStickerEntries()] : [];
        let protectedCount = 0;
        let changedCount = 0;
        let deletedCount = 0;
        let disabledBuiltinCount = 0;
        const nextList = [];
        const filesToRemoveAfterBatchCommit = [];
        if (action === 'enable' || action === 'disable') {
            const disabledFlag = action === 'disable';
            for (const e of cur) {
                if (e && idSet.has(e.id)) {
                    if (!disabledFlag && e.hiddenReason) {
                        nextList.push(e);
                        protectedCount += 1;
                        continue;
                    }
                    nextList.push(requireSticker({ ...e, disabled: disabledFlag, updatedAt: nowIso() }));
                    changedCount += 1;
                }
                else {
                    nextList.push(e);
                }
            }
        }
        else if (action === 'makePublic') {
            for (const e of cur) {
                if (!idSet.has(e.id) || e.pendingSync || getStickerPrivacyScope(e).startsWith('invalid:')) {
                    nextList.push(e);
                    continue;
                }
                nextList.push(requireSticker({ ...e, ...publishImage(e), updatedAt: nowIso() }));
                changedCount += 1;
            }
        }
        else if (action === 'setPack') {
            const nextPack = sanitizeStickerText(body?.pack, 40);
            if (!nextPack) {
                sendJson({ ok: false, error: '目标分组不能为空' }, 400);
                return true;
            }
            for (const e of cur) {
                if (e && idSet.has(e.id)) {
                    nextList.push(requireSticker({ ...e, pack: nextPack, updatedAt: nowIso() }));
                    changedCount += 1;
                }
                else {
                    nextList.push(e);
                }
            }
        }
        else if (action === 'delete') {
            for (const e of cur) {
                if (e && idSet.has(e.id)) {
                    const origin = classifyStickerOrigin(e);
                    if (origin === 'builtin' || origin === 'qq') {
                        nextList.push(hideSticker(e));
                        disabledBuiltinCount += 1;
                    }
                    else {
                        filesToRemoveAfterBatchCommit.push(e);
                        deletedCount += 1;
                    }
                    changedCount += 1;
                }
                else {
                    nextList.push(e);
                }
            }
        }
        else {
            sendJson({ ok: false, error: `未知批量操作: ${action}` }, 400);
            return true;
        }
        persistStickerEntriesStrict(nextList);
        let removedFiles = 0;
        for (const itemToRemove of filesToRemoveAfterBatchCommit) {
            if (removeUserLocalFile(itemToRemove))
                removedFiles++;
        }
        log(`控制台：批量表情操作 action=${action}，处理 ${changedCount} 条（删除 ${deletedCount}，隐藏 QQ 或内置 ${disabledBuiltinCount}）`);
        sendJson({ ok: true, action, changedCount, deletedCount, disabledBuiltinCount, hiddenCount: disabledBuiltinCount, removedFiles, protectedCount });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, err?.statusCode || 500);
    }
    return true;
}
