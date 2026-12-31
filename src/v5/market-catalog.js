import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EXTENSION_API_VERSION, ID_RE, MARKET_SCHEMA_VERSION, MAX_ZIP_BYTES, compareVersions, readZipBuffer, safeZipPath, } from '../extension-zip.js';
import { CONSOLE_MODULES, EXTENSION_CAPABILITIES, FALLBACK_MODULE_ID, normalizeCapabilities, normalizeExtensionModule, normalizeMarketMetadata, registryMarketMetadata, } from '../extension-modules.js';
import { errorDetail, SOURCE_FILE, DEFAULT_GITHUB_REGISTRY_URL, DEFAULT_GITEE_REGISTRY_URL, VALID_SOURCE_MODES, isPlainObject, isInsideDir, isAllowedRemoteUrl, withRetry, validCaps, } from './market-common.js';
const INDEX_TTL_MS = 5 * 60_000;
const INDEX_MAX_AGE_MS = 60 * 60_000; // 仅远端目录浏览可短暂使用旧索引
const INDEX_REFRESH_BACKOFF_MS = 30_000;
// URL 只标识清单里的图片，不接受请求方指定的文件路径。
function previewKey(entry, rel) {
    return crypto
        .createHash('sha256')
        .update(JSON.stringify([entry.id, entry.version, entry.sha256, entry.fileName, rel]))
        .digest('hex');
}
function previewOptions(source, entry, allowRemote) {
    return {
        allowRemote,
        resolveLocal: (rel) => `/api/extensions/market/preview-image?source=${source}&id=${encodeURIComponent(entry.id)}&key=${previewKey(entry, rel)}`,
    };
}
function declaredImages({ icon, screenshots = [], previewChat = [] }) {
    return [icon, ...screenshots, ...previewChat.map((msg) => msg.image)].filter((src) => Boolean(src) && !/^https:/i.test(String(src)));
}
function regularFile(root, rel) {
    if (!safeZipPath(rel) || rel.includes(':'))
        return null;
    let file = root;
    let stat;
    for (const part of rel.split('/')) {
        if (/[. ]$/.test(part))
            return null;
        file = path.join(file, part);
        stat = fs.lstatSync(file, { throwIfNoEntry: false });
        if (!stat || stat.isSymbolicLink())
            return null;
    }
    return stat?.isFile() && isInsideDir(root, file) ? { path: file, stat } : null;
}
function createSourceSettings({ getConfig, saveMarketConfig, resolvedLocalCatalogDir }) {
    let indexState = null; // 每次切源另建一代缓存和在途请求
    function getMarketConfig() {
        const raw = getConfig?.()?.extensions?.market || {};
        const mode = raw.sourceMode && VALID_SOURCE_MODES.includes(raw.sourceMode) ? raw.sourceMode : 'auto';
        const customUrl = typeof raw.registryUrl === 'string' && isAllowedRemoteUrl(raw.registryUrl)
            ? raw.registryUrl.trim()
            : '';
        const envUrl = String(process.env.HAKIMIPARA_MARKET_URL || '').trim();
        const effectiveEnv = isAllowedRemoteUrl(envUrl) ? envUrl : '';
        let activeUrl = '';
        if (mode === 'local')
            activeUrl = 'local';
        else if (mode === 'github')
            activeUrl = DEFAULT_GITHUB_REGISTRY_URL;
        else if (mode === 'gitee')
            activeUrl = DEFAULT_GITEE_REGISTRY_URL;
        else if (mode === 'custom')
            activeUrl = customUrl || DEFAULT_GITHUB_REGISTRY_URL;
        else
            activeUrl = customUrl || effectiveEnv || DEFAULT_GITHUB_REGISTRY_URL;
        return {
            sourceMode: mode,
            registryUrl: customUrl,
            allowRemoteImages: raw.allowRemoteImages !== false,
            activeUrl,
            hasLocalCatalog: Boolean(resolvedLocalCatalogDir && fs.existsSync(path.join(resolvedLocalCatalogDir, 'index.json'))),
            defaultGithubUrl: DEFAULT_GITHUB_REGISTRY_URL,
            defaultGiteeUrl: DEFAULT_GITEE_REGISTRY_URL,
        };
    }
    function updateMarketConfig({ sourceMode, registryUrl, allowRemoteImages } = {}) {
        const prev = getMarketConfig();
        const nextMode = sourceMode !== undefined
            ? VALID_SOURCE_MODES.includes(sourceMode)
                ? sourceMode
                : null
            : prev.sourceMode;
        if (!nextMode) {
            return { ok: false, status: 400, error: `无效的源模式，允许值：${VALID_SOURCE_MODES.join(', ')}` };
        }
        let nextUrl = prev.registryUrl;
        if (registryUrl !== undefined) {
            const trimmed = String(registryUrl || '').trim();
            if (!trimmed) {
                nextUrl = '';
            }
            else if (!isAllowedRemoteUrl(trimmed)) {
                return {
                    ok: false,
                    status: 400,
                    error: '自定义市场索引地址必须以 https:// 开头（本地测试允许 http://127.0.0.1 或 http://localhost）',
                };
            }
            else {
                nextUrl = trimmed;
            }
        }
        if (nextMode === 'custom' && !nextUrl) {
            return { ok: false, status: 400, error: '切换到「自定义源」时必须填写有效的索引 URL' };
        }
        if (allowRemoteImages !== undefined && typeof allowRemoteImages !== 'boolean') {
            return { ok: false, status: 400, error: '外部图片开关须为布尔值' };
        }
        const persisted = {
            sourceMode: nextMode,
            registryUrl: nextUrl,
            allowRemoteImages: allowRemoteImages ?? prev.allowRemoteImages,
        };
        if (typeof saveMarketConfig === 'function') {
            saveMarketConfig(persisted);
        }
        indexState = null;
        return { ok: true, config: getMarketConfig() };
    }
    function currentIndexState() {
        const config = getMarketConfig();
        const key = `${config.sourceMode}:${config.activeUrl}`;
        if (indexState?.key !== key ||
            indexState.config.registryUrl !== config.registryUrl ||
            indexState.config.allowRemoteImages !== config.allowRemoteImages ||
            indexState.config.hasLocalCatalog !== config.hasLocalCatalog) {
            indexState = { key, config, cached: null, pending: null, retryAt: 0 };
        }
        return indexState;
    }
    return {
        currentIndexState,
        getMarketConfig,
        updateMarketConfig,
        isCurrent: (state) => state === indexState,
    };
}
function createIndexLoader(ctx) {
    const { dirOf, resolvedLocalCatalogDir, extensionManager, extDir, fetcher, retryMs, log } = ctx;
    const { currentIndexState, getMarketConfig, updateMarketConfig, isCurrent } = createSourceSettings(ctx);
    const { readSource, localMarketMetadata, getPreviewImage, hasAnyExtensionTarget, readIndex } = createMarketIndex({
        dirOf,
        resolvedLocalCatalogDir,
        extensionManager,
        extDir,
        currentIndexState,
        fetcher,
        retryMs,
    });
    function assertCurrentSource(loaded) {
        // 比较配置对象身份而不只比较 URL，防止 A → B → A 时旧请求回写。
        if (loaded.config !== currentIndexState().config) {
            throw new Error('插件市场源已更改，请刷新后重试');
        }
    }
    function refreshIndex(state) {
        if (!state.pending) {
            state.pending = readIndex(state.config)
                .then((data) => {
                const loaded = { ...data, config: state.config };
                assertCurrentSource(loaded);
                state.cached = { at: Date.now(), loaded };
                state.retryAt = 0;
                return loaded;
            })
                .catch((err) => {
                state.retryAt = Date.now() + INDEX_REFRESH_BACKOFF_MS;
                throw err;
            })
                .finally(() => {
                state.pending = null;
            });
        }
        return state.pending;
    }
    async function loadIndex({ force = false, bundled = false } = {}) {
        const state = currentIndexState();
        if (bundled) {
            const data = await readIndex({ ...state.config, sourceMode: 'local' });
            const loaded = { ...data, config: state.config };
            assertCurrentSource(loaded);
            return loaded;
        }
        const { cached } = state;
        // 强刷、安装、升级只能共用实际在途的读取，绝不使用已完成的缓存授权。
        if (force || !cached)
            return refreshIndex(state);
        const now = Date.now();
        const age = now - cached.at;
        if (age >= 0 && age < INDEX_TTL_MS)
            return cached.loaded;
        if (cached.loaded.origin !== 'remote' || age < 0 || age >= INDEX_MAX_AGE_MS) {
            return refreshIndex(state);
        }
        if (!state.pending && now >= state.retryAt) {
            void refreshIndex(state).catch((err) => {
                if (isCurrent(state))
                    log(`[market] 后台刷新索引失败: ${errorDetail(err)}`);
            });
        }
        return { ...cached.loaded, stale: true, refreshing: Boolean(state.pending) };
    }
    return {
        getMarketConfig,
        updateMarketConfig,
        readSource,
        localMarketMetadata,
        getPreviewImage,
        hasAnyExtensionTarget,
        assertCurrentSource,
        loadIndex,
    };
}
function createEntryFormatter({ pluginVersion }, { readSource, hasAnyExtensionTarget }) {
    function revokedReason(index, id, version = '') {
        const hit = (index?.revoked || []).find((r) => r && r.id === id && Array.isArray(r.versions) && r.versions.includes(version));
        return hit ? String(hit.reason || '该版本已被官方撤回') : '';
    }
    function getBlockedReason(index, entry, installedMap) {
        if (!validCaps(entry.capabilities))
            return '存在未知权限声明，请检查插件或升级主程序';
        if (entry.requires !== undefined && !Array.isArray(entry.requires))
            return '插件依赖声明无效';
        if (Number(entry.api ?? 1) > EXTENSION_API_VERSION) {
            return `需要扩展接口 v${entry.api}，当前控制台仅支持 v${EXTENSION_API_VERSION}，请先更新主插件`;
        }
        if (entry.minPluginVersion && compareVersions(entry.minPluginVersion, pluginVersion) > 0) {
            return `需要主插件 ${entry.minPluginVersion} 以上（当前 ${pluginVersion}）`;
        }
        const rev = revokedReason(index, entry.id, entry.version);
        if (rev)
            return `该版本已撤回：${rev}`;
        const missing = (Array.isArray(entry.requires) ? entry.requires : []).filter((dep) => !installedMap.has(dep));
        if (missing.length > 0)
            return `需先安装依赖：${missing.join('、')}`;
        return '';
    }
    function formatEntry(loaded, rawEntry, installedMap) {
        const { index, config, origin } = loaded;
        const modNorm = normalizeExtensionModule(rawEntry.module);
        const caps = normalizeCapabilities(rawEntry.capabilities);
        const src = readSource(rawEntry.id);
        const loadedRec = installedMap.get(rawEntry.id) || null;
        const hasExisting = hasAnyExtensionTarget(rawEntry.id);
        const foreign = !src && hasExisting;
        const installedVer = src?.version || '';
        const update = Boolean(src && compareVersions(rawEntry.version, installedVer) > 0);
        const blocked = getBlockedReason(index, rawEntry, installedMap);
        const installedRevoked = installedVer ? revokedReason(index, rawEntry.id, installedVer) : '';
        return {
            id: rawEntry.id,
            name: String(rawEntry.name || rawEntry.id),
            version: String(rawEntry.version || '1.0.0'),
            description: String(rawEntry.description || ''),
            author: String(rawEntry.author || ''),
            license: String(rawEntry.license || 'MIT'),
            homepage: String(rawEntry.homepage || ''),
            module: modNorm.module,
            moduleLabel: modNorm.moduleLabel,
            capsuleId: String(rawEntry.capsuleId || ''),
            capsuleLabel: String(rawEntry.capsuleLabel || rawEntry.name || rawEntry.id),
            placeholder: Boolean(rawEntry.placeholder),
            rawModule: modNorm.rawModule,
            fellBackToOperations: modNorm.fellBack,
            tags: Array.isArray(rawEntry.tags) ? rawEntry.tags.slice(0, 10) : [],
            ...normalizeMarketMetadata(rawEntry, origin === 'local'
                ? previewOptions('catalog', rawEntry, config.allowRemoteImages)
                : { allowRemote: config.allowRemoteImages, resolveLocal: () => '' }),
            capabilities: caps,
            capabilityDetails: caps
                .map((c) => EXTENSION_CAPABILITIES[c])
                .filter(Boolean),
            api: Number(rawEntry.api ?? 1) || 1,
            minPluginVersion: String(rawEntry.minPluginVersion || ''),
            requires: Array.isArray(rawEntry.requires) ? rawEntry.requires : [],
            path: String(rawEntry.path || ''),
            sha256: String(rawEntry.sha256 || ''),
            sizeBytes: Number(rawEntry.sizeBytes) || 0,
            publishedAt: String(rawEntry.publishedAt || ''),
            updatedAt: String(rawEntry.updatedAt || ''),
            downloads: Math.max(0, Number(rawEntry.downloads ?? rawEntry.stats?.downloads) || 0),
            likes: Math.max(0, Number(rawEntry.likes ?? rawEntry.stats?.likes) || 0),
            installed: installedVer,
            installedEnabled: Boolean(loadedRec?.enabled),
            installedLoadFailed: Boolean(loadedRec?.loadFailed),
            foreign,
            update,
            blocked,
            revokedReason: installedRevoked,
            delisted: false,
        };
    }
    return { formatEntry, revokedReason, getBlockedReason };
}
export function createMarketCatalog(ctx) {
    const loader = createIndexLoader(ctx);
    const formatter = createEntryFormatter(ctx, loader);
    const { extensionManager } = ctx;
    const { loadIndex, readSource, localMarketMetadata } = loader;
    const { formatEntry, revokedReason } = formatter;
    async function list({ force = false, module = '' } = {}) {
        const loaded = await loadIndex({ force });
        const index = loaded.index;
        const currentInstalled = extensionManager.list();
        const installedMap = new Map(currentInstalled.map((item) => [item.id, item]));
        const entries = (Array.isArray(index.modules) ? index.modules : [])
            .filter((e) => e && ID_RE.test(String(e.id || '')))
            .map((e) => formatEntry(loaded, e, installedMap));
        const knownIds = new Set(entries.map((e) => e.id));
        const delisted = [];
        const localExtensions = [];
        for (const rec of currentInstalled) {
            const src = knownIds.has(rec.id) ? null : readSource(rec.id);
            if (!src && rec.source === 'market')
                continue;
            const metadata = localMarketMetadata(rec, previewOptions('installed', rec, loaded.config.allowRemoteImages));
            if (rec.source !== 'market')
                localExtensions.push({ ...rec, ...metadata });
            if (!src)
                continue;
            const modNorm = normalizeExtensionModule(rec.module);
            delisted.push({
                id: rec.id,
                name: rec.name || rec.id,
                version: src.version || rec.version || '1.0.0',
                description: rec.description || '已从当前索引下架',
                author: rec.author || '',
                license: rec.license || '',
                homepage: rec.homepage || '',
                module: modNorm.module,
                moduleLabel: modNorm.moduleLabel,
                rawModule: modNorm.module,
                fellBackToOperations: false,
                tags: rec.tags || [],
                ...metadata,
                capabilities: rec.capabilities || [],
                capabilityDetails: (rec.capabilities || [])
                    .map((c) => EXTENSION_CAPABILITIES[c])
                    .filter(Boolean),
                api: rec.api || 1,
                minPluginVersion: '',
                requires: [],
                path: '',
                sha256: src.sha256 || '',
                sizeBytes: 0,
                publishedAt: '',
                updatedAt: '',
                installed: src.version || rec.version || '1.0.0',
                installedEnabled: Boolean(rec.enabled),
                installedLoadFailed: Boolean(rec.loadFailed),
                foreign: false,
                update: false,
                blocked: '',
                revokedReason: revokedReason(index, rec.id, src.version),
                delisted: true,
            });
        }
        const allItems = [...entries, ...delisted];
        const revoked = allItems
            .filter((e) => e.installed && e.revokedReason)
            .map((e) => ({ id: e.id, name: e.name, version: e.installed, reason: e.revokedReason }));
        const byModuleCounts = {};
        for (const mod of CONSOLE_MODULES) {
            byModuleCounts[mod.id] = { available: 0, installed: 0, updatable: 0, total: 0 };
        }
        for (const item of allItems) {
            const bucket = byModuleCounts[item.module] || byModuleCounts[FALLBACK_MODULE_ID];
            if (!bucket)
                continue;
            bucket.total += 1;
            if (item.installed)
                bucket.installed += 1;
            else if (!item.blocked && !item.foreign)
                bucket.available += 1;
            if (item.update && !item.blocked)
                bucket.updatable += 1;
        }
        const requestedMod = module ? normalizeExtensionModule(module) : null;
        return {
            list: allItems,
            localExtensions,
            revoked,
            byModuleCounts,
            updatesCount: allItems.filter((e) => e.update && !e.blocked).length,
            modulesMeta: CONSOLE_MODULES,
            capabilitiesMeta: EXTENSION_CAPABILITIES,
            requestedModule: requestedMod,
            sourceInfo: {
                ...loaded.config,
                stale: Boolean(loaded.stale),
                refreshing: Boolean(loaded.refreshing),
                origin: loaded.origin,
                resolvedUrl: loaded.resolvedUrl,
                fallbackUsed: Boolean(loaded.fallbackUsed),
                fallbackReason: loaded.fallbackReason || '',
                generatedAt: index.generatedAt || '',
            },
        };
    }
    return { ...loader, ...formatter, list };
}
function createMarketIndex({ dirOf, resolvedLocalCatalogDir, extensionManager, extDir, currentIndexState, fetcher, retryMs, }) {
    function readSource(id) {
        try {
            const p = path.join(dirOf(id), SOURCE_FILE);
            const parsed = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
            return isPlainObject(parsed) ? parsed : null;
        }
        catch {
            return null;
        }
    }
    function extensionFolder(rec) {
        if (rec.isDirectory === false)
            return '';
        const folder = rec.isDirectory && typeof rec.fileName === 'string' ? (rec.fileName.split(/[\\/]/)[0] ?? '') : rec.id;
        return safeZipPath(folder) && !/[:/]|[. ]$/.test(folder) ? folder : '';
    }
    function localMarketMetadata(rec, options) {
        const metadata = normalizeMarketMetadata(rec, options);
        const folder = extensionFolder(rec);
        if (!folder || Object.values(metadata).every((value) => value.length))
            return metadata;
        // 加载器的公开记录不一定包含预览。仅读取扩展根目录下的普通清单文件。
        try {
            const dir = dirOf(folder);
            if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
                return metadata;
            const file = path.join(dir, 'extension.json');
            const stat = fs.lstatSync(file, { throwIfNoEntry: false });
            if (!stat?.isFile() || stat.size > 1024 * 1024)
                return metadata;
            const manifest = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
            if (manifest?.id && manifest.id !== rec.id)
                return metadata;
            for (const [key, value] of Object.entries(normalizeMarketMetadata(manifest, options))) {
                if (!metadata[key].length)
                    Object.assign(metadata, { [key]: value });
            }
        }
        catch (cause) {
            // 本地清单损坏或正在热重载，仍可展示已加载的记录。
            fallbackChannel.publish('extension-market:lookup:localMarketMetadata.lstatSync', cause);
        }
        return metadata;
    }
    // 仅随当前索引缓存最近一个已校验的本地包，避免 MCP 逐块读取时重复解压。
    function catalogImage(cached, entry, rel) {
        const file = regularFile(resolvedLocalCatalogDir, entry.path ?? '');
        if (!file || !file.path.endsWith('.zip') || file.stat.size > MAX_ZIP_BYTES)
            return null;
        const { stat } = file;
        const stamp = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
        if (cached.previewPackage?.entry !== entry || cached.previewPackage.stamp !== stamp) {
            const bytes = fs.readFileSync(file.path);
            if (crypto.createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
                return null;
            const files = readZipBuffer(bytes);
            const manifest = JSON.parse(files
                .get('extension.json')
                .toString('utf8')
                .replace(/^\uFEFF/, ''));
            if (manifest.id !== entry.id || manifest.version !== entry.version)
                return null;
            const images = new Map();
            for (const name of declaredImages(registryMarketMetadata(manifest, { files })))
                images.set(name, files.get(name));
            cached.previewPackage = { entry, stamp, images };
        }
        const buffer = cached.previewPackage.images.get(rel);
        return buffer ? { buffer } : null;
    }
    function getPreviewImage({ source, id, key }) {
        if (!id || !/^[\w.-]+$/.test(id) || !/^[a-f0-9]{64}$/.test(key))
            return null;
        const { config, cached } = currentIndexState();
        const loaded = cached?.loaded;
        const catalog = source === 'catalog';
        if (catalog ? loaded?.origin !== 'local' : source !== 'installed')
            return null;
        const entry = (catalog ? loaded?.index.modules : extensionManager.list())?.find((rec) => rec?.id === id);
        if (!entry)
            return null;
        const options = { allowRemote: config.allowRemoteImages };
        const metadata = catalog ? normalizeMarketMetadata(entry, options) : localMarketMetadata(entry, options);
        const rel = declaredImages(metadata).find((name) => previewKey(entry, name) === key);
        if (!rel)
            return null;
        if (catalog && cached)
            return catalogImage(cached, entry, rel);
        const folder = extensionFolder(entry);
        return folder ? regularFile(extDir(), `${folder}/${rel}`) : null;
    }
    function hasAnyExtensionTarget(id) {
        return (fs.existsSync(dirOf(id)) ||
            fs.existsSync(path.join(extDir(), `${id}.mjs`)) ||
            fs.existsSync(path.join(extDir(), `${id}.js`)));
    }
    const readIndex = createRegistryReader(resolvedLocalCatalogDir, fetcher, retryMs);
    return { readSource, localMarketMetadata, getPreviewImage, hasAnyExtensionTarget, readIndex };
}
function createRegistryReader(resolvedLocalCatalogDir, fetcher, retryMs) {
    async function readLocalCatalogIndex() {
        if (!resolvedLocalCatalogDir) {
            throw new Error('未配置本地示例市场目录');
        }
        const idxFile = path.join(resolvedLocalCatalogDir, 'index.json');
        const text = await fs.promises.readFile(idxFile, 'utf8').catch((err) => {
            if (err.code === 'ENOENT')
                throw new Error('本地示例市场索引 index.json 不存在');
            throw err;
        });
        const index = JSON.parse(text.replace(/^\uFEFF/, ''));
        if (index?.schema !== MARKET_SCHEMA_VERSION) {
            throw new Error('本地市场索引 schema 版本不兼容');
        }
        return {
            index,
            origin: 'local',
            resolvedUrl: 'local://market-catalog',
            fallbackUsed: false,
            fallbackReason: '',
        };
    }
    async function loadRemoteIndex(targetUrl) {
        const index = await withRetry(async () => {
            const r = await fetcher(targetUrl, { signal: AbortSignal.timeout(15_000), cache: 'no-store' });
            if (!r.ok)
                throw new Error(`拉取市场索引失败（HTTP ${r.status}）`);
            return r.json();
        }, retryMs);
        if (index?.schema !== MARKET_SCHEMA_VERSION) {
            throw new Error(`市场索引格式版本不支持（需要 schema=${MARKET_SCHEMA_VERSION}），请先更新主插件`);
        }
        return {
            index,
            origin: 'remote',
            resolvedUrl: targetUrl,
            fallbackUsed: false,
            fallbackReason: '',
        };
    }
    async function readIndex(mcfg) {
        if (mcfg.sourceMode === 'local')
            return readLocalCatalogIndex();
        try {
            return await loadRemoteIndex(mcfg.activeUrl);
        }
        catch (err) {
            if (mcfg.sourceMode !== 'auto' || !mcfg.hasLocalCatalog)
                throw err;
            return {
                ...await readLocalCatalogIndex(),
                fallbackUsed: true,
                fallbackReason: errorDetail(err),
            };
        }
    }
    return readIndex;
}
