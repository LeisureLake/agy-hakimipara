import { fallbackChannel, createLocalRoles } from './v5/soul-market-services.js';
import fs from 'node:fs';
import path from 'node:path';
import { extractRoleMetadata, parseRoleFrontmatter, ROLE_FRONTMATTER_FIELD_ORDER, saveRoleSnapshot, serializeRoleFrontmatter } from './role-card.js';
import { proxyAwareFetch } from './system-proxy.js';
import { errorMessage, defaultAtomicWriteJson, computeCardBodyHash } from './v5/soul-market-policy.js';
import { createMarketAssets } from './v5/soul-market-assets.js';
import { createSoulCatalog } from './v5/soul-market-catalog.js';
export { DEFAULT_SOUL_CATALOG_ID, DEFAULT_SOUL_MARKET_REPO, DEFAULT_PAGES_BASE_URL, DEFAULT_CDN_BASE_URL, DEFAULT_RAW_BASE_URL, SOUL_SUBMIT_GUIDE_URL, DEFAULT_SOUL_CHANNELS, LANGUAGE_FALLBACK_ORDER, SOUL_MARKET_CATEGORIES, normalizeVariantLanguage, computeCardBodyHash, estimateCardTokens, isPrivateOrIpHostname, isAllowlistedSoulMarketHost, validateSoulMarketUrl, assertSafeRelativeAssetPath, detectAndValidateRoleAvatar, parseGitHubCardUrl, chooseVariantLanguage, } from './v5/soul-market-policy.js';
function resolveAdoptionName({ rolesDir, validateRoleName, suggestUniqueCopyName, loadReceipts, readRoleContent }, preview, requestedRoleName, strategy) {
    let targetName = validateRoleName(requestedRoleName || preview.suggestedRoleName || preview.name || preview.id);
    const targetFile = path.join(rolesDir, `${targetName}.md`);
    const alreadyExists = fs.existsSync(targetFile);
    if (alreadyExists) {
        if (strategy === 'save_copy') {
            targetName = validateRoleName(suggestUniqueCopyName(targetName));
        }
        else if (strategy !== 'backup_overwrite') {
            const receipts = loadReceipts();
            const prevRec = receipts[targetName];
            let isCleanSameCard = false;
            if (prevRec && prevRec.cardId === preview.id) {
                try {
                    const curRaw = readRoleContent(targetName);
                    const curParsed = parseRoleFrontmatter(curRaw);
                    isCleanSameCard = Boolean(prevRec.bodySha256 && computeCardBodyHash(curParsed.body) === prevRec.bodySha256);
                }
                catch (cause) {
                    fallbackChannel.publish('soul-market:lookup:adoptCard.readRoleContent', cause);
                }
            }
            if (!isCleanSameCard) {
                return {
                    ok: false,
                    conflict: true,
                    code: 'ERR_ROLE_CONFLICT',
                    existingRole: targetName,
                    suggestedCopyName: suggestUniqueCopyName(targetName),
                    error: `本地已存在同名角色「${targetName}」（可能包含你的自定义修改）。请选择「备份旧版并覆盖」或「另存为新角色副本」。`,
                };
            }
        }
    }
    return targetName;
}
function snapshotBeforeAdoption({ rolesDir, readRoleContent, snapshotsDir }, targetName, fullDoc) {
    const finalFile = path.join(rolesDir, `${targetName}.md`);
    let snapshotSaved = null;
    if (fs.existsSync(finalFile)) {
        try {
            const prevRaw = readRoleContent(targetName);
            if (prevRaw !== fullDoc) {
                snapshotSaved = saveRoleSnapshot(snapshotsDir, targetName, prevRaw, {
                    reason: 'before_market_adopt',
                });
            }
        }
        catch (cause) {
            fallbackChannel.publish('soul-market:write:adoptCard.saveRoleSnapshot', cause);
        }
    }
    return snapshotSaved;
}
function createAdopter(options) {
    const { previewGitHubUrl, previewCatalogCard, validateRoleContent, storeAvatarBytes, writeRoleContent, loadReceipts, saveReceipts, syncRoleAvatarToSelfRef, } = options; /**
     * 领养角色卡到本地 `roles/<roleName>.md`：
     * - 支持从集市 (`idOrKey` + `lang`) 或外部 GitHub URL (`url` + `lang`) 领养；
     * - 自动写入标准化 YAML Frontmatter + 本地头像 `state/role-avatars/`；
     * - 若同名角色已存在且未显式指定 `strategy` (`backup_overwrite` / `save_copy`)，返回 `conflict: true` 防止误覆盖手写卡；
     * - 可选 `syncSelfRef: true` 一键把角色头像同步进生图工作室「⭐本人」参考图。
     */
    async function adoptCard({ idOrKey = '', url = '', lang = 'zh-CN', roleName: requestedRoleName = '', strategy = '', // '' | 'backup_overwrite' | 'save_copy'
    syncSelfRef = false, } = {}) {
        const preview = url ? await previewGitHubUrl({ url, lang }) : await previewCatalogCard({ idOrKey, lang });
        const targetName = resolveAdoptionName(options, preview, requestedRoleName, strategy);
        if (typeof targetName !== 'string')
            return targetName;
        let storedAvatar = null;
        if (preview.avatarDataUrl) {
            const b64 = preview.avatarDataUrl.replace(/^data:[^;]+;base64,/i, '');
            const avBuf = Buffer.from(b64, 'base64');
            storedAvatar = {
                ...storeAvatarBytes(avBuf, preview.avatarMime === 'image/svg+xml' ? 'avatar.svg' : ''),
                buffer: avBuf,
            };
        }
        const nowIso = new Date().toISOString();
        const fmMeta = {
            schemaVersion: 1,
            id: preview.id,
            kind: 'character',
            name: preview.name,
            ...(preview.tagline ? { tagline: preview.tagline } : {}),
            ...(storedAvatar ? { avatar: storedAvatar.fileName } : {}),
            ...(preview.avatarCredit ? { avatarCredit: preview.avatarCredit } : {}),
            ...(preview.avatarCreditNote ? { avatarCreditNote: preview.avatarCreditNote } : {}),
            ...(preview.author ? { author: preview.author } : {}),
            ...(preview.license ? { license: preview.license } : {}),
            defaultMode: preview.defaultMode || 'companion',
            ...(preview.anchor ? { anchor: preview.anchor } : {}),
            ...(Array.isArray(preview.tags) && preview.tags.length ? { tags: preview.tags } : {}),
            source: preview.sourceKey,
            version: preview.version || '1.0.0',
            updatedAt: nowIso,
        };
        const fullDoc = validateRoleContent(serializeRoleFrontmatter(fmMeta, preview.body, ROLE_FRONTMATTER_FIELD_ORDER));
        const snapshotSaved = snapshotBeforeAdoption(options, targetName, fullDoc);
        writeRoleContent(targetName, fullDoc);
        const receipts = loadReceipts();
        receipts[targetName] = {
            cardId: preview.id,
            sourceType: preview.sourceType,
            sourceKey: preview.sourceKey,
            lang: preview.lang,
            version: preview.version || '1.0.0',
            adoptedAt: nowIso,
            bodySha256: computeCardBodyHash(preview.body),
            avatarFile: storedAvatar?.fileName || '',
            avatarSha256: storedAvatar?.sha256 || '',
            author: preview.author || '',
            license: preview.license || '',
            avatarCredit: preview.avatarCredit || '',
        };
        saveReceipts(receipts);
        let selfRefSync = null;
        if (syncSelfRef && storedAvatar) {
            if (storedAvatar.isRaster) {
                try {
                    const syncRes = syncRoleAvatarToSelfRef({
                        roleName: targetName,
                        avatarBuffer: storedAvatar.buffer,
                        avatarFileName: storedAvatar.fileName,
                        roleMeta: extractRoleMetadata(fullDoc, targetName),
                    });
                    selfRefSync = {
                        synced: true,
                        reused: syncRes.reused,
                        refId: syncRes.entry?.id || '',
                        refName: syncRes.entry?.name || '',
                    };
                }
                catch (err) {
                    selfRefSync = { synced: false, error: errorMessage(err) };
                }
            }
            else {
                selfRefSync = { synced: false, skippedReason: 'SVG 矢量头像不作为生图位图参考图' };
            }
        }
        return {
            ok: true,
            role: targetName,
            cardId: preview.id,
            name: preview.name,
            lang: preview.lang,
            version: preview.version || '1.0.0',
            chars: preview.body.length,
            hasAvatar: Boolean(storedAvatar),
            avatarFile: storedAvatar?.fileName || '',
            snapshotSaved,
            selfRefSync,
        };
    }
    return adoptCard;
}
/**
 * 人格集市（Soul Market · 兼容 SparkBubble/agy-soul-cards）与角色卡头像/本人参考图同步引擎 (src/soul-market.js)
 *
 * 核心特性：
 * - 零第三方 npm 依赖（Node.js >= 22.5 原生模块），网络请求默认复用 proxyAwareFetch 自动穿透系统代理
 * - 三级静态 CDN 自动回退（GitHub Pages -> jsDelivr -> GitHub Raw）+ ETag / 本地磁盘缓存兜底
 * - 严格 HTTPS 域名白名单、私网/回环 IP 阻断、路径穿越拦截、体积上限与 SHA-256 摘要校验
 * - 支持多语言版本筛选（zh-CN / en / ja / 全部语言回退）与任意 GitHub 单文件 (.md) 或角色目录链接直接预览领养
 * - 领养冲突保护（检测本地手工改动，支持「另存副本」或「自动存快照后覆盖」）
 * - 一键将角色卡头像（PNG / JPEG / WebP）持久化到 state/role-avatars/ 并同步至生图工作室「⭐本人」参考图
 */
export function createSoulMarketManager(options) {
    if (!options?.stateDir)
        throw new Error('createSoulMarketManager 缺少 stateDir');
    const { stateDir, rolesDir, snapshotsDir, refImageStore = null, validateRoleName, validateRoleContent, readRoleContent, writeRoleContent, listRoles, atomicWriteJson = defaultAtomicWriteJson, fetchImpl = proxyAwareFetch, log = () => { }, } = options;
    const cacheDir = path.join(stateDir, 'soul-market-cache');
    const avatarsDir = path.join(stateDir, 'role-avatars');
    const receiptsFile = path.join(stateDir, 'soul-market-receipts.json');
    const local = createLocalRoles({ listRoles, readRoleContent }, receiptsFile, atomicWriteJson);
    const { loadReceipts, saveReceipts, suggestUniqueCopyName, inspectLocalAdoptionState } = local;
    const assets = createMarketAssets({
        fetchImpl,
        avatarsDir,
        rolesDir,
        validateRoleName,
        readRoleContent,
        validateRoleContent,
        writeRoleContent,
        refImageStore,
    });
    const { fetchBoundedBytes, resolveRoleAvatarFilePath, readRoleAvatar, storeAvatarBytes, uploadRoleAvatar, syncRoleAvatarToSelfRef, } = assets;
    const catalog = createSoulCatalog({
        cacheDir,
        atomicWriteJson,
        log,
        fetchBoundedBytes,
        inspectLocalAdoptionState,
    });
    const { listCatalog, previewCatalogCard, previewGitHubUrl } = catalog;
    const adoptCard = createAdopter({
        loadReceipts,
        saveReceipts,
        suggestUniqueCopyName,
        storeAvatarBytes,
        syncRoleAvatarToSelfRef,
        previewGitHubUrl,
        previewCatalogCard,
        rolesDir,
        snapshotsDir,
        validateRoleName,
        readRoleContent,
        validateRoleContent,
        writeRoleContent,
    });
    return {
        avatarsDir,
        cacheDir,
        receiptsFile,
        loadReceipts,
        resolveRoleAvatarFilePath,
        readRoleAvatar,
        storeAvatarBytes,
        uploadRoleAvatar,
        syncRoleAvatarToSelfRef,
        listCatalog,
        previewCatalogCard,
        previewGitHubUrl,
        adoptCard,
    };
}
