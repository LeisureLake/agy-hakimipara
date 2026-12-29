import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { extractRoleMetadata } from '../role-card.js';
import { errorMessage, DEFAULT_SOUL_CATALOG_ID, DEFAULT_SOUL_MARKET_REPO, DEFAULT_CDN_BASE_URL, SOUL_SUBMIT_GUIDE_URL, DEFAULT_SOUL_CHANNELS, MARKET_KEY_RE, SHA256_HEX_RE, CATALOG_TTL_MS, CATALOG_TIMEOUT_MS, MAX_CATALOG_BYTES, MAX_CARD_MARKDOWN_BYTES, MAX_AVATAR_BYTES, sha256Hex, makeMarketError, readJsonSafeLocal, normalizeVariantLanguage, estimateCardTokens, assertSafeRelativeAssetPath, detectAndValidateRoleAvatar, parseGitHubCardUrl, chooseVariantLanguage, } from './soul-market-policy.js';
function createCatalogReader({ cacheDir, fetchBoundedBytes, atomicWriteJson }) {
    const indexCacheFile = path.join(cacheDir, 'index.json');
    const indexMetaFile = path.join(cacheDir, 'index.meta.json');
    let memoryCatalog = null; // { catalog, channelId, fetchedAt, fromCache }
    async function fetchCatalogRaw({ forceRefresh = false } = {}) {
        const now = Date.now();
        if (!forceRefresh && memoryCatalog && now - memoryCatalog.fetchedAt < CATALOG_TTL_MS) {
            return memoryCatalog;
        }
        const cachedMeta = readJsonSafeLocal(indexMetaFile, {}) || {};
        const cachedIndex = readJsonSafeLocal(indexCacheFile, null);
        if (!forceRefresh &&
            cachedIndex &&
            cachedMeta.fetchedAt &&
            now - Number(cachedMeta.fetchedAt) < CATALOG_TTL_MS) {
            memoryCatalog = {
                catalog: cachedIndex,
                channelId: cachedMeta.channelId || 'cache',
                baseUrl: cachedMeta.baseUrl || DEFAULT_CDN_BASE_URL,
                fetchedAt: Number(cachedMeta.fetchedAt),
                fromCache: true,
            };
            return memoryCatalog;
        }
        const errors = [];
        for (const ch of DEFAULT_SOUL_CHANNELS) {
            try {
                const condHeaders = {};
                if (cachedIndex && cachedMeta.channelId === ch.id && cachedMeta.etag) {
                    condHeaders['if-none-match'] = String(cachedMeta.etag);
                }
                const res = await fetchBoundedBytes(ch.indexUrl, {
                    maxBytes: MAX_CATALOG_BYTES,
                    timeoutMs: CATALOG_TIMEOUT_MS,
                    headers: condHeaders,
                });
                if (res.status === 304 && cachedIndex) {
                    const nextMeta = { ...cachedMeta, fetchedAt: now };
                    atomicWriteJson(indexMetaFile, nextMeta);
                    memoryCatalog = {
                        catalog: cachedIndex,
                        channelId: ch.id,
                        baseUrl: ch.baseUrl,
                        fetchedAt: now,
                        fromCache: true,
                    };
                    return memoryCatalog;
                }
                const parsed = JSON.parse(res.buffer.toString('utf8').replace(/^\uFEFF/, ''));
                if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.cards)) {
                    throw new Error('集市 index.json 格式无效（缺少 cards 数组）');
                }
                await fs.promises.mkdir(cacheDir, { recursive: true });
                atomicWriteJson(indexCacheFile, parsed);
                atomicWriteJson(indexMetaFile, {
                    channelId: ch.id,
                    baseUrl: ch.baseUrl,
                    etag: res.headers?.get?.('etag') || '',
                    fetchedAt: now,
                });
                memoryCatalog = {
                    catalog: parsed,
                    channelId: ch.id,
                    baseUrl: ch.baseUrl,
                    fetchedAt: now,
                    fromCache: false,
                };
                return memoryCatalog;
            }
            catch (err) {
                errors.push(`${ch.name}: ${errorMessage(err)}`);
            }
        }
        if (cachedIndex && Array.isArray(cachedIndex.cards)) {
            memoryCatalog = {
                catalog: cachedIndex,
                channelId: cachedMeta.channelId || 'stale-cache',
                baseUrl: cachedMeta.baseUrl || DEFAULT_CDN_BASE_URL,
                fetchedAt: Number(cachedMeta.fetchedAt) || now,
                fromCache: true,
                stale: true,
                warning: `远程集市暂时不可达，已展示本地缓存（${errors.join('；')}）`,
            };
            return memoryCatalog;
        }
        throw makeMarketError('ERR_CATALOG_UNREACHABLE', `无法连接人格集市（${errors.join('；')}）`, 502);
    }
    return fetchCatalogRaw;
}
function filterCatalogCards(rawCards, loaded, inspectLocalAdoptionState, { normLang, showAllLangs, cleanCat, qLower, }) {
    const items = [];
    for (const card of rawCards) {
        if (!card || typeof card !== 'object')
            continue;
        if (card.kind && card.kind !== 'character')
            continue;
        const variants = card.variants && typeof card.variants === 'object' ? card.variants : {};
        const availLangs = Object.keys(variants);
        if (!availLangs.length)
            continue;
        if (!showAllLangs && !availLangs.some((l) => l.toLowerCase() === normLang.toLowerCase())) {
            continue;
        }
        if (cleanCat === 'featured' && !card.featured)
            continue;
        if (cleanCat !== 'all' &&
            cleanCat !== 'featured' &&
            String(card.category || '').toLowerCase() !== cleanCat) {
            continue;
        }
        const displayLang = chooseVariantLanguage(availLangs, showAllLangs ? 'zh-CN' : normLang, card.defaultLanguage);
        const v = variants[displayLang] || {};
        const tags = Array.isArray(card.tags) ? card.tags.map((t) => String(t)) : [];
        const authorName = typeof card.author === 'object'
            ? String(card.author?.name || card.author?.github || '')
            : String(card.author || '');
        if (qLower) {
            const hay = [card.id, v.name, v.tagline, v.summary, authorName, ...tags]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();
            if (!hay.includes(qLower))
                continue;
        }
        const adoption = inspectLocalAdoptionState(String(card.id || ''), String(card.version || ''));
        const createCatalogEntry = () => ({
            key: String(card.key || `characters/${card.id}`),
            id: String(card.id || ''),
            tier: card.tier === 'official' ? 'official' : 'community',
            featured: Boolean(card.featured),
            version: String(card.version || '1.0.0'),
            category: String(card.category || 'companion'),
            defaultMode: String(card.defaultMode || 'companion'),
            languages: availLangs,
            displayLang,
            name: String(v.name || card.id || ''),
            tagline: String(v.tagline || ''),
            summary: String(v.summary || v.tagline || ''),
            chars: Number(v.chars) || 0,
            estimatedTokens: Number(v.estimatedTokens) || 0,
            author: {
                name: authorName,
                github: typeof card.author === 'object' ? String(card.author?.github || '') : '',
                url: typeof card.author === 'object' ? String(card.author?.url || '') : '',
            },
            license: String(card.license || ''),
            tags,
            hasAvatar: Boolean(card.avatar?.path),
            avatarPreviewUrl: (() => {
                if (!card.avatar?.path)
                    return '';
                try {
                    const rel = assertSafeRelativeAssetPath(card.avatar.path);
                    return `${String(loaded.baseUrl || DEFAULT_CDN_BASE_URL).replace(/\/+$/, '')}/${rel}`;
                }
                catch {
                    return '';
                }
            })(),
            avatarCredit: String(card.avatar?.credit || ''),
            avatarCreditNote: String(card.avatar?.creditNote || ''),
            stats: {
                likes: Number(card.stats?.likes) || 0,
                comments: Number(card.stats?.comments) || 0,
                discussionUrl: String(card.stats?.discussionUrl || ''),
            },
            updatedAt: String(card.updatedAt || card.createdAt || ''),
            adoption,
        });
        items.push(createCatalogEntry());
    }
    return items;
}
function createCatalogListing(fetchCatalogRaw, { inspectLocalAdoptionState }) {
    async function listCatalog({ lang = 'zh-CN', category = 'all', query = '', sort = 'recommended', forceRefresh = false, } = {}) {
        const loaded = await fetchCatalogRaw({ forceRefresh });
        const rawCards = Array.isArray(loaded.catalog?.cards) ? loaded.catalog.cards : [];
        const normLang = normalizeVariantLanguage(lang) || 'zh-CN';
        const showAllLangs = normLang === 'all';
        const cleanCat = String(category || 'all')
            .trim()
            .toLowerCase();
        const qLower = String(query || '')
            .trim()
            .toLowerCase();
        const items = filterCatalogCards(rawCards, loaded, inspectLocalAdoptionState, {
            normLang,
            showAllLangs,
            cleanCat,
            qLower,
        });
        if (sort === 'likes') {
            items.sort((a, b) => b.stats.likes - a.stats.likes ||
                Number(b.featured) - Number(a.featured) ||
                a.name.localeCompare(b.name, 'zh-CN'));
        }
        else if (sort === 'newest') {
            items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.name.localeCompare(b.name, 'zh-CN'));
        }
        else if (sort === 'lightweight') {
            items.sort((a, b) => (a.estimatedTokens || a.chars) - (b.estimatedTokens || b.chars));
        }
        else {
            items.sort((a, b) => Number(b.featured) - Number(a.featured) ||
                Number(b.tier === 'official') - Number(a.tier === 'official') ||
                b.stats.likes - a.stats.likes ||
                a.name.localeCompare(b.name, 'zh-CN'));
        }
        return {
            ok: true,
            catalogId: loaded.catalog?.catalogId || DEFAULT_SOUL_CATALOG_ID,
            repository: loaded.catalog?.repository || `https://github.com/${DEFAULT_SOUL_MARKET_REPO}`,
            submitGuideUrl: SOUL_SUBMIT_GUIDE_URL,
            channelId: loaded.channelId,
            fromCache: Boolean(loaded.fromCache),
            stale: Boolean(loaded.stale),
            warning: loaded.warning || '',
            updatedAt: loaded.catalog?.updatedAt || '',
            totalCount: rawCards.length,
            filteredCount: items.length,
            cards: items,
        };
    }
    return listCatalog;
}
function createChannelFetcher(fetchBoundedBytes) {
    async function fetchAssetFromChannels(relAssetPath, { maxBytes, expectedSha256 = '', preferredBaseUrl = '', } = {}) {
        const cleanRel = assertSafeRelativeAssetPath(relAssetPath);
        const bases = [];
        if (preferredBaseUrl)
            bases.push(preferredBaseUrl.replace(/\/+$/, ''));
        for (const ch of DEFAULT_SOUL_CHANNELS) {
            if (!bases.includes(ch.baseUrl))
                bases.push(ch.baseUrl);
        }
        const errs = [];
        for (const base of bases) {
            try {
                const res = await fetchBoundedBytes(`${base}/${cleanRel}`, { maxBytes });
                if (expectedSha256 && SHA256_HEX_RE.test(expectedSha256)) {
                    const actual = sha256Hex(res.buffer);
                    if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
                        throw makeMarketError('ERR_DIGEST_MISMATCH', `资源 SHA-256 校验不匹配 (${cleanRel})`, 502);
                    }
                }
                return res.buffer;
            }
            catch (err) {
                errs.push(errorMessage(err));
            }
        }
        const code = errs.some((m) => m.includes('SHA-256')) ? 'ERR_DIGEST_MISMATCH' : 'ERR_ASSET_FETCH_FAILED';
        throw makeMarketError(code, `拉取集市资源失败 (${cleanRel}): ${errs.join('；')}`, 502);
    }
    return fetchAssetFromChannels;
}
function createCatalogPreview(fetchCatalogRaw, { inspectLocalAdoptionState, log, fetchBoundedBytes }) {
    const fetchAssetFromChannels = createChannelFetcher(fetchBoundedBytes);
    async function previewCatalogCard({ idOrKey, lang = 'zh-CN' } = {}) {
        const m = MARKET_KEY_RE.exec(String(idOrKey || '').trim());
        if (!m?.[1])
            throw makeMarketError('ERR_INVALID_CARD_ID', '无效的角色卡 ID', 400);
        const cardId = m[1].toLowerCase();
        const loaded = await fetchCatalogRaw({ forceRefresh: false });
        const card = (loaded.catalog?.cards || []).find((c) => String(c?.id || '').toLowerCase() === cardId);
        if (!card)
            throw makeMarketError('ERR_CARD_NOT_FOUND', `集市中找不到角色卡: ${cardId}`, 404);
        const variants = card.variants && typeof card.variants === 'object' ? card.variants : {};
        const availLangs = Object.keys(variants);
        const chosenLang = chooseVariantLanguage(availLangs, lang, card.defaultLanguage);
        const variant = variants[chosenLang];
        if (!variant?.path)
            throw makeMarketError('ERR_VARIANT_NOT_FOUND', `角色卡 ${cardId} 缺少语言版本`, 404);
        const mdBuf = await fetchAssetFromChannels(variant.path, {
            maxBytes: MAX_CARD_MARKDOWN_BYTES,
            expectedSha256: variant.sha256 || '',
            preferredBaseUrl: loaded.baseUrl,
        });
        const rawMarkdown = mdBuf.toString('utf8').replace(/^\uFEFF/, '');
        const fallbackName = variant.name || card.id;
        const parsedMeta = extractRoleMetadata(rawMarkdown, fallbackName);
        const authorName = typeof card.author === 'object'
            ? String(card.author?.name || card.author?.github || '')
            : String(card.author || '');
        let avatarDataUrl = '';
        let avatarMime = '';
        let avatarIsRaster = false;
        if (card.avatar?.path) {
            try {
                const avBuf = await fetchAssetFromChannels(card.avatar.path, {
                    maxBytes: MAX_AVATAR_BYTES,
                    expectedSha256: card.avatar.sha256 || '',
                    preferredBaseUrl: loaded.baseUrl,
                });
                const avInfo = detectAndValidateRoleAvatar(avBuf, card.avatar.path);
                avatarMime = avInfo.mimeType;
                avatarIsRaster = avInfo.isRaster;
                avatarDataUrl = `data:${avInfo.mimeType};base64,${avBuf.toString('base64')}`;
            }
            catch (err) {
                log(`人格集市：拉取 ${cardId} 预览头像失败（已降级无头像预览）：${errorMessage(err)}`);
            }
        }
        const cardKey = String(card.key || `characters/${card.id}`);
        return {
            ok: true,
            sourceType: 'catalog',
            sourceKey: `${DEFAULT_SOUL_CATALOG_ID}:${cardKey}@${chosenLang}`,
            id: String(card.id),
            key: cardKey,
            tier: card.tier === 'official' ? 'official' : 'community',
            version: String(card.version || '1.0.0'),
            languages: availLangs,
            lang: chosenLang,
            name: parsedMeta.name || String(fallbackName),
            suggestedRoleName: sanitizeSuggestedRoleName(parsedMeta.name || fallbackName),
            tagline: parsedMeta.tagline || String(variant.tagline || ''),
            summary: String(variant.summary || parsedMeta.tagline || ''),
            anchor: parsedMeta.anchor || '',
            defaultMode: parsedMeta.defaultMode || String(card.defaultMode || 'companion'),
            tags: parsedMeta.tags.length ? parsedMeta.tags : Array.isArray(card.tags) ? card.tags : [],
            author: authorName,
            license: String(card.license || parsedMeta.license || ''),
            avatarCredit: String(card.avatar?.credit || parsedMeta.avatarCredit || ''),
            avatarCreditNote: String(card.avatar?.creditNote || parsedMeta.avatarCreditNote || ''),
            avatarDataUrl,
            avatarMime,
            avatarIsRaster,
            body: parsedMeta.body,
            rawMarkdown,
            chars: parsedMeta.body.length,
            estimatedTokens: Number(variant.estimatedTokens) || estimateCardTokens(parsedMeta.body),
            stats: {
                likes: Number(card.stats?.likes) || 0,
                comments: Number(card.stats?.comments) || 0,
                discussionUrl: String(card.stats?.discussionUrl || ''),
            },
            adoption: inspectLocalAdoptionState(String(card.id), String(card.version || '')),
        };
    }
    return previewCatalogCard;
}
function sanitizeSuggestedRoleName(raw) {
    const cleaned = String(raw ?? '')
        .trim()
        .replace(/[^\p{L}\p{N}_-]+/gu, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40);
    return cleaned || '新领养角色';
}
async function previewMarkdown(parsed, lang, fetchBoundedBytes) {
    const mdRes = await fetchBoundedBytes(parsed.rawFileUrl, { maxBytes: MAX_CARD_MARKDOWN_BYTES });
    const rawMarkdown = mdRes.buffer.toString('utf8').replace(/^\uFEFF/, '');
    const fallbackId = path.basename(parsed.filePath, path.extname(parsed.filePath)).replace(/^card\.[A-Za-z0-9-]+$/i, '') ||
        'imported-card';
    const meta = extractRoleMetadata(rawMarkdown, fallbackId);
    if (!meta.body.trim()) {
        throw makeMarketError('ERR_EMPTY_CARD', '该 Markdown 链接内容为空', 400);
    }
    let avatarDataUrl = '';
    let avatarMime = '';
    let avatarIsRaster = false;
    const rawFmAvatar = String(meta.rawMeta?.avatar || '').trim();
    if (rawFmAvatar && !rawFmAvatar.includes('://')) {
        try {
            const relAv = assertSafeRelativeAssetPath(rawFmAvatar);
            const avRes = await fetchBoundedBytes(`${parsed.rawDirBase}/${relAv}`, {
                maxBytes: MAX_AVATAR_BYTES,
            });
            const avInfo = detectAndValidateRoleAvatar(avRes.buffer, relAv);
            avatarMime = avInfo.mimeType;
            avatarIsRaster = avInfo.isRaster;
            avatarDataUrl = `data:${avInfo.mimeType};base64,${avRes.buffer.toString('base64')}`;
        }
        catch (cause) {
            fallbackChannel.publish('soul-market:fallback:previewGitHubUrl.assertSafeRelativeAssetPath', cause);
        }
    }
    return {
        ok: true,
        sourceType: 'url',
        sourceKey: parsed.sourceLabel,
        id: meta.id || fallbackId,
        version: meta.version || '1.0.0',
        languages: [normalizeVariantLanguage(lang) || 'zh-CN'],
        lang: normalizeVariantLanguage(lang) || 'zh-CN',
        name: meta.name || fallbackId,
        suggestedRoleName: sanitizeSuggestedRoleName(meta.name || fallbackId),
        tagline: meta.tagline || '',
        summary: meta.tagline || '',
        anchor: meta.anchor || '',
        defaultMode: meta.defaultMode || 'companion',
        tags: meta.tags,
        author: meta.author || parsed.owner || '',
        license: meta.license || '',
        avatarCredit: meta.avatarCredit || '',
        avatarCreditNote: meta.avatarCreditNote || '',
        avatarDataUrl,
        avatarMime,
        avatarIsRaster,
        body: meta.body,
        rawMarkdown,
        chars: meta.body.length,
        estimatedTokens: estimateCardTokens(meta.body),
    };
}
function createGithubPreview({ fetchBoundedBytes }) {
    async function previewGitHubUrl({ url: rawUrl, lang = 'zh-CN' } = {}) {
        const parsed = parseGitHubCardUrl(rawUrl);
        if (parsed.kind === 'markdown') {
            return previewMarkdown(parsed, lang, fetchBoundedBytes);
        }
        // parsed.kind === 'directory' (contains meta.json + card.<lang>.md)
        const metaRes = await fetchBoundedBytes(`${parsed.rawDirBase}/meta.json`, { maxBytes: 128 * 1024 });
        let dirMeta;
        try {
            dirMeta = JSON.parse(metaRes.buffer.toString('utf8').replace(/^\uFEFF/, ''));
        }
        catch {
            throw makeMarketError('ERR_INVALID_DIR_META', '角色目录中的 meta.json 不是合法的 JSON', 400);
        }
        const langs = Array.isArray(dirMeta?.languages) && dirMeta.languages.length
            ? dirMeta.languages.map((l) => String(l))
            : ['zh-CN', 'en', 'ja'];
        const chosenLang = chooseVariantLanguage(langs, lang, dirMeta?.defaultLanguage);
        const mdFile = `card.${chosenLang}.md`;
        const mdRes = await fetchBoundedBytes(`${parsed.rawDirBase}/${assertSafeRelativeAssetPath(mdFile)}`, {
            maxBytes: MAX_CARD_MARKDOWN_BYTES,
        });
        const rawMarkdown = mdRes.buffer.toString('utf8').replace(/^\uFEFF/, '');
        const cardMeta = extractRoleMetadata(rawMarkdown, dirMeta?.id || parsed.slug);
        let avatarDataUrl = '';
        let avatarMime = '';
        let avatarIsRaster = false;
        const avRelRaw = String(dirMeta?.avatar?.file || cardMeta.rawMeta?.avatar || '').trim();
        if (avRelRaw && !avRelRaw.includes('://')) {
            try {
                const relAv = assertSafeRelativeAssetPath(avRelRaw);
                const avRes = await fetchBoundedBytes(`${parsed.rawDirBase}/${relAv}`, {
                    maxBytes: MAX_AVATAR_BYTES,
                });
                const avInfo = detectAndValidateRoleAvatar(avRes.buffer, relAv);
                avatarMime = avInfo.mimeType;
                avatarIsRaster = avInfo.isRaster;
                avatarDataUrl = `data:${avInfo.mimeType};base64,${avRes.buffer.toString('base64')}`;
            }
            catch (cause) {
                fallbackChannel.publish('soul-market:fallback:previewGitHubUrl.assertSafeRelativeAssetPath', cause);
            }
        }
        const authorName = typeof dirMeta?.author === 'object'
            ? String(dirMeta.author?.name || dirMeta.author?.github || '')
            : String(dirMeta?.author || cardMeta.author || parsed.owner || '');
        const summaryObj = dirMeta?.summary && typeof dirMeta.summary === 'object' ? dirMeta.summary : {};
        return {
            ok: true,
            sourceType: 'url-dir',
            sourceKey: `${parsed.sourceLabel}@${chosenLang}`,
            id: String(dirMeta?.id || cardMeta.id || parsed.slug),
            version: String(dirMeta?.version || cardMeta.version || '1.0.0'),
            languages: Array.isArray(dirMeta?.languages) ? dirMeta.languages : [chosenLang],
            lang: chosenLang,
            name: cardMeta.name || String(dirMeta?.id || parsed.slug),
            suggestedRoleName: sanitizeSuggestedRoleName(cardMeta.name || dirMeta?.id || parsed.slug),
            tagline: cardMeta.tagline || String(summaryObj[chosenLang] || ''),
            summary: String(summaryObj[chosenLang] || cardMeta.tagline || ''),
            anchor: cardMeta.anchor || '',
            defaultMode: cardMeta.defaultMode || String(dirMeta?.defaultMode || 'companion'),
            tags: cardMeta.tags.length ? cardMeta.tags : Array.isArray(dirMeta?.tags) ? dirMeta.tags : [],
            author: authorName,
            license: String(dirMeta?.license || cardMeta.license || ''),
            avatarCredit: String(dirMeta?.avatar?.credit || cardMeta.avatarCredit || ''),
            avatarCreditNote: String(dirMeta?.avatar?.creditNote || cardMeta.avatarCreditNote || ''),
            avatarDataUrl,
            avatarMime,
            avatarIsRaster,
            body: cardMeta.body,
            rawMarkdown,
            chars: cardMeta.body.length,
            estimatedTokens: estimateCardTokens(cardMeta.body),
        };
    }
    return previewGitHubUrl;
}
export function createSoulCatalog(tools) {
    const reader = createCatalogReader(tools);
    return {
        listCatalog: createCatalogListing(reader, tools),
        previewCatalogCard: createCatalogPreview(reader, tools),
        previewGitHubUrl: createGithubPreview(tools),
    };
}
