import { assertExtensionUnchanged, extensionStat, extensionTargets, mutateExtensionRoot } from './v5/extension-common.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EXTENSION_API_VERSION, ID_RE, MARKET_SCHEMA_VERSION, compareVersions, createZipBuffer, readZipBuffer, safeZipPath, } from './extension-zip.js';
import { normalizeCapabilities } from './extension-modules.js';
import { createExtensionPublisher, normalizeLocalExtensionInput } from './extension-publisher.js';
import { isRemoteExtensionSpec, resolveRemoteExtensionInput } from './market-remote-import.js';
import { proxyAwareFetch } from './system-proxy.js';
import { errorDetail, RETRY_MS, renameWithWinRetry, } from './v5/market-common.js';
/**
 * 零第三方依赖热插拔插件市场引擎 (src/extension-market.js)
 *
 * 参考 dsh-aurabot-qq 社区模块市场架构，使用 Node.js 原生内置模块实现：
 * - 支持自动回退（远程源不可达时自动使用随插件附带的本地示例市场）、GitHub、Gitee 镜像与自定义索引源
 * - 纯 Node 实现 ZIP 打包与解包校验（拒绝路径穿越、加密包、符号链接、异常膨胀与 CRC32/SHA-256 不匹配）
 * - 原子落位安装：在独立暂存目录解包，交换到 `<id>/`；加载校验成功才清理旧版，失败则复原
 * - 绝不覆盖用户手写的同名本地扩展（`.mjs` / `.js` 或无来源标记的目录）
 * - 安全卸载：归档到 `extensions/.trash/`，默认保留设置与状态，仅 `purge: true` 时彻底清理
 */
export { EXTENSION_API_VERSION, ID_RE, MARKET_SCHEMA_VERSION, compareVersions, createZipBuffer, readZipBuffer, safeZipPath, };
export { SOURCE_FILE, DEFAULT_GITHUB_REGISTRY_URL, DEFAULT_GITEE_REGISTRY_URL, VALID_SOURCE_MODES, } from './v5/market-common.js';
import { createMarketCatalog } from './v5/market-catalog.js';
import { installedSource, createPackageDownloader, createPackageInstaller, createLocalInstaller, } from './v5/market-packages.js';
function createOperationQueue(ctx) {
    const { log } = ctx;
    let busyChain = null;
    function runExclusive(fn) {
        if (busyChain) {
            return Promise.resolve({
                ok: false,
                status: 409,
                error: '当前已有商店安装或卸载任务正在执行，请稍后再试',
            });
        }
        const chain = Promise.resolve()
            .then(fn)
            .catch((err) => {
            const msg = String(err?.message || err);
            log(`[market] 插件市场操作异常: ${msg}`);
            return { ok: false, status: 500, error: msg };
        })
            .finally(() => {
            busyChain = null;
            ctx.progress = null;
        });
        busyChain = chain;
        return chain;
    }
    return runExclusive;
}
function createRegistryInstall(ctx, catalog) {
    const { extensionManager, log } = ctx;
    const { loadIndex, formatEntry, assertCurrentSource } = catalog;
    const fetchPackageBytes = createPackageDownloader(ctx);
    const placePackageAtomic = createPackageInstaller(ctx, catalog);
    const approvals = new Map();
    async function installNow(id, { confirmCapabilities = false, approvalId = '', bundled = false } = {}) {
        if (typeof id !== 'string' || !ID_RE.test(id)) {
            return { ok: false, status: 400, error: '无效的插件 ID' };
        }
        ctx.progress = { ...(ctx.progress || {}), id, name: id, stage: 'index', received: 0, total: 0 };
        const loaded = await loadIndex({ force: true, bundled });
        const index = loaded.index;
        const rawEntry = (Array.isArray(index.modules) ? index.modules : []).find((x) => x && x.id === id);
        if (!rawEntry) {
            if (loaded.fallbackUsed) {
                const reason = String(loaded.fallbackReason || '远程索引不可达').trim();
                return {
                    ok: false,
                    status: 503,
                    error: `远程市场索引拉取失败（${reason}），已临时回退本地目录，未能找到插件「${id}」，请检查网络/代理节点后重试。`,
                };
            }
            return { ok: false, status: 404, error: `市场索引中不存在插件「${id}」` };
        }
        const currentInstalled = extensionManager.list();
        const installedMap = new Map(currentInstalled.map((item) => [item.id, item]));
        const entry = formatEntry(loaded, rawEntry, installedMap);
        if (bundled && (entry.installed || entry.foreign || installedMap.has(id))) {
            return { ok: false, preserved: true, status: 409, error: '保留已有插件：' + id };
        }
        if (entry.foreign) {
            return {
                ok: false,
                status: 409,
                error: `本地已存在手写扩展「${id}」，为防止覆盖自写代码已中止安装；如需改用市场版请先移除原文件。`,
            };
        }
        if (entry.blocked) {
            return { ok: false, status: 400, error: entry.blocked };
        }
        const binding = JSON.stringify([
            loaded.resolvedUrl,
            entry.id,
            entry.version,
            entry.sha256,
            entry.capabilities,
            entry.requires,
            entry.api,
            entry.rawModule,
            entry.minPluginVersion,
        ]);
        const now = Date.now();
        for (const [key, record] of approvals)
            if (record.until <= now)
                approvals.delete(key);
        if (confirmCapabilities) {
            const approval = approvals.get(approvalId);
            approvals.delete(approvalId);
            if (approval?.binding !== binding || approval.config !== loaded.config) {
                return { ok: false, status: 409, error: '安装确认已失效或插件信息已变化，请重新核对后安装' };
            }
        }
        else if (entry.capabilities.length > 0) {
            if (approvals.size >= 64)
                approvals.delete(approvals.keys().next().value ?? '');
            approvalId = crypto.randomUUID();
            approvals.set(approvalId, { binding, config: loaded.config, until: now + 300_000 });
            return {
                ok: false,
                status: 200,
                needConfirm: true,
                approvalId,
                id: entry.id,
                name: entry.name,
                version: entry.version,
                capabilities: entry.capabilities,
                capabilityDetails: entry.capabilityDetails,
                entry,
                message: `插件「${entry.name}」声明了额外权限，请确认后再安装`,
            };
        }
        return installEntry(loaded, entry, bundled);
    }
    // 仅安装已经检查过的条目，批量升级不再重复请求或更换索引。
    async function installEntry(loaded, entry, addOnly = false) {
        assertCurrentSource(loaded);
        const zipBuf = await fetchPackageBytes(loaded, entry);
        assertCurrentSource(loaded);
        const files = readZipBuffer(zipBuf);
        ctx.progress = {
            ...(ctx.progress || {}),
            id: entry.id,
            name: entry.name,
            stage: 'install',
            received: zipBuf.length,
            total: zipBuf.length,
        };
        await mutateExtensionRoot(ctx.extDir(), async () => {
            if (addOnly && (await extensionTargets(ctx.extDir(), entry.id)).length)
                throw new Error('目录已变化，保留已有插件：' + entry.id);
            extensionManager.pauseWatch?.(entry.id);
            try {
                await placePackageAtomic(entry, files, {
                    id: entry.id,
                    version: entry.version,
                    sha256: entry.sha256,
                    module: entry.module,
                    capabilities: entry.capabilities,
                    registryUrl: loaded.resolvedUrl,
                    installedAt: new Date().toISOString(),
                });
            }
            finally {
                extensionManager.resumeWatch?.();
            }
        });
        log(`[market] 已安装市场插件「${entry.name}」v${entry.version}（归属模块：${entry.moduleLabel}）`);
        return {
            ok: true,
            id: entry.id,
            version: entry.version,
            module: entry.module,
            moduleLabel: entry.moduleLabel,
            message: `插件「${entry.name}」v${entry.version} 安装成功（已挂载至「${entry.moduleLabel}」）`,
        };
    }
    return { installNow, installEntry };
}
function createUpdates(ctx, catalog, runExclusive) {
    const { extensionManager } = ctx;
    const { loadIndex, formatEntry, readSource, getBlockedReason } = catalog;
    const { installNow, installEntry } = createRegistryInstall(ctx, catalog);
    const install = (id, opts = {}) => runExclusive(() => installNow(id, opts));
    const updateAll = () => runExclusive(async () => {
        const loaded = await loadIndex({ force: true });
        const index = loaded.index;
        const currentInstalled = extensionManager.list();
        const installedMap = new Map(currentInstalled.map((item) => [item.id, item]));
        const targets = [];
        const skipped = [];
        for (const rawEntry of Array.isArray(index.modules) ? index.modules : []) {
            if (!rawEntry || !ID_RE.test(String(rawEntry.id || '')))
                continue;
            const entry = formatEntry(loaded, rawEntry, installedMap);
            if (!entry.installed || !entry.update)
                continue;
            if (entry.blocked) {
                skipped.push({ id: entry.id, name: entry.name, message: entry.blocked });
                continue;
            }
            const prevSrc = readSource(entry.id);
            const prevCaps = new Set(normalizeCapabilities(prevSrc?.capabilities));
            const newCaps = entry.capabilities.filter((c) => !prevCaps.has(c));
            if (newCaps.length > 0) {
                skipped.push({
                    id: entry.id,
                    name: entry.name,
                    message: `新版本新增了权限声明 (${newCaps.join(', ')})，请在商店中手动确认更新`,
                });
                continue;
            }
            targets.push(entry);
        }
        const updated = [];
        const failed = [];
        for (let i = 0; i < targets.length; i += 1) {
            const entry = targets[i];
            ctx.progress = {
                id: entry.id,
                name: entry.name,
                stage: 'index',
                received: 0,
                total: 0,
                batch: { index: i + 1, total: targets.length },
            };
            try {
                // 远端索引固定，但此前的重载可能改变本机依赖，保留临安装前的依赖复核。
                if (entry.requires.length) {
                    const current = new Map(extensionManager.list().map((item) => [item.id, item]));
                    const blocked = getBlockedReason(index, entry, current);
                    if (blocked) {
                        skipped.push({ id: entry.id, name: entry.name, message: blocked });
                        continue;
                    }
                }
                await installEntry(loaded, entry);
                updated.push({ id: entry.id, name: entry.name, version: entry.version });
            }
            catch (err) {
                failed.push({ id: entry.id, name: entry.name, message: errorDetail(err) });
            }
        }
        const parts = [];
        if (updated.length)
            parts.push(`更新 ${updated.length} 个`);
        if (failed.length)
            parts.push(`失败 ${failed.length} 个`);
        if (skipped.length)
            parts.push(`跳过 ${skipped.length} 个`);
        return {
            ok: failed.length === 0,
            updated,
            failed,
            skipped,
            message: parts.length ? parts.join('，') : '没有需要更新的插件',
        };
    });
    return { install, updateAll };
}
async function prepareLocalInput(input, publisher, { fetcher, pluginVersion }) {
    let remoteSource = null;
    let effectiveInput = { ...input };
    const remoteSpec = String(input?.remoteUrl || (isRemoteExtensionSpec(input?.localPath) ? input.localPath : '')).trim();
    if (remoteSpec) {
        const pubCfg = publisher.getPublishConfig();
        const fetched = await resolveRemoteExtensionInput(remoteSpec, {
            fetcher,
            defaultRepo: pubCfg?.repo,
            overrideId: input?.overrideId || '',
            overrideName: input?.overrideName || '',
        });
        remoteSource = fetched.remoteSource || { kind: 'remote', spec: remoteSpec };
        effectiveInput = { ...effectiveInput, ...fetched, localPath: '' };
    }
    return { normalized: normalizeLocalExtensionInput({ ...effectiveInput, pluginVersion }), remoteSource };
}
function createLocalInstall(ctx, runExclusive, publisher, { placeLocalPackageAtomic }) {
    const { extensionManager, log } = ctx;
    const localStagedApprovals = new Map();
    const installLocal = (input = {}, { confirmCapabilities = false, approvalId = '', overwrite = false } = {}) => runExclusive(async () => {
        const now = Date.now();
        for (const [k, rec] of localStagedApprovals.entries()) {
            if (rec.until <= now)
                localStagedApprovals.delete(k);
        }
        let normalized = null;
        let staged = approvalId ? localStagedApprovals.get(approvalId) : null;
        let remoteSource = null;
        if (staged) {
            normalized = staged.normalized;
            remoteSource = staged.remoteSource || null;
        }
        else {
            try {
                ({ normalized, remoteSource } = await prepareLocalInput(input, publisher, ctx));
            }
            catch (err) {
                return { ok: false, status: 400, error: errorDetail(err) };
            }
        }
        ctx.progress = {
            id: normalized.id,
            name: normalized.manifest.name,
            stage: 'install',
            received: normalized.sizeBytes,
            total: normalized.sizeBytes,
        };
        const currentInstalled = extensionManager.list();
        const installedMap = new Map(currentInstalled.map((item) => [item.id, item]));
        const missingDeps = (Array.isArray(normalized.manifest.requires) ? normalized.manifest.requires : []).filter((dep) => !installedMap.has(dep));
        if (missingDeps.length > 0) {
            return { ok: false, status: 400, error: `需先安装依赖扩展：${missingDeps.join('、')}` };
        }
        const existsAlready = (await extensionTargets(ctx.extDir(), normalized.id)).length > 0;
        if (existsAlready && !overwrite) {
            const existingMarketSrc = await installedSource(ctx.extDir(), normalized.id);
            const nextApprovalId = approvalId && staged ? approvalId : crypto.randomUUID();
            if (localStagedApprovals.size >= 16 && !localStagedApprovals.has(nextApprovalId)) {
                localStagedApprovals.delete(localStagedApprovals.keys().next().value ?? '');
            }
            localStagedApprovals.set(nextApprovalId, { normalized, remoteSource, until: now + 300_000 });
            return {
                ok: false,
                status: 200,
                needOverwrite: true,
                approvalId: nextApprovalId,
                id: normalized.id,
                name: normalized.manifest.name,
                version: normalized.manifest.version,
                existingSource: existingMarketSrc ? 'market' : 'local',
                capabilities: normalized.capabilities,
                capabilityDetails: normalized.capabilityDetails,
                message: existingMarketSrc
                    ? `本地已安装同名商店插件「${normalized.id}」v${existingMarketSrc.version || ''}，确认用本地包覆盖并转为本地扩展吗？`
                    : `本地已存在扩展「${normalized.id}」，确认覆盖更新并保留现有插件配置吗？`,
            };
        }
        if (normalized.capabilities.length > 0 && !confirmCapabilities) {
            const nextApprovalId = approvalId && staged ? approvalId : crypto.randomUUID();
            if (localStagedApprovals.size >= 16 && !localStagedApprovals.has(nextApprovalId)) {
                localStagedApprovals.delete(localStagedApprovals.keys().next().value ?? '');
            }
            localStagedApprovals.set(nextApprovalId, {
                normalized,
                remoteSource,
                overwriteApproved: Boolean(overwrite || !existsAlready),
                until: now + 300_000,
            });
            return {
                ok: false,
                status: 200,
                needConfirm: true,
                approvalId: nextApprovalId,
                id: normalized.id,
                name: normalized.manifest.name,
                version: normalized.manifest.version,
                capabilities: normalized.capabilities,
                capabilityDetails: normalized.capabilityDetails,
                undeclaredCapabilities: normalized.undeclaredCapabilities,
                overwrite: Boolean(overwrite),
                message: `本地插件「${normalized.manifest.name}」使用或声明了敏感运行权限，请确认信任后再安装`,
            };
        }
        if (confirmCapabilities && approvalId) {
            if (!staged) {
                return { ok: false, status: 409, error: '本地安装授权已过期，请重新选择安装包后再试' };
            }
            localStagedApprovals.delete(approvalId);
        }
        else if (approvalId) {
            localStagedApprovals.delete(approvalId);
        }
        await mutateExtensionRoot(ctx.extDir(), async () => {
            extensionManager.pauseWatch?.(normalized.id);
            try {
                await placeLocalPackageAtomic(normalized, overwrite);
            }
            finally {
                extensionManager.resumeWatch?.();
            }
        });
        log(`[market] 已从本地安装扩展「${normalized.manifest.name}」(${normalized.id}@v${normalized.manifest.version}，归属模块：${normalized.moduleLabel})`);
        return {
            ok: true,
            id: normalized.id,
            name: normalized.manifest.name,
            version: normalized.manifest.version,
            module: normalized.module,
            moduleLabel: normalized.moduleLabel,
            autoWrapped: normalized.autoWrapped,
            ...(remoteSource ? { remoteSource } : {}),
            message: `本地插件「${normalized.manifest.name}」v${normalized.manifest.version} 安装成功（已挂载至「${normalized.moduleLabel}」）`,
        };
    });
    return installLocal;
}
async function restoreArchive(moves, cause, reload) {
    const failures = [];
    for (const { from, to } of moves.reverse()) {
        try {
            await renameWithWinRetry(to, from, async () => {
                if (await extensionStat(from))
                    throw new Error('原路径已被占用');
            });
        }
        catch (error) {
            failures.push(`${path.basename(to)}: ${errorDetail(error)}`);
        }
    }
    if (reload && !failures.length) {
        try {
            await reload();
        }
        catch (error) {
            failures.push(`重新加载失败：${errorDetail(error)}`);
        }
    }
    if (failures.length)
        throw new Error(`${errorDetail(cause)}；卸载回滚异常，请检查 .trash：${failures.join('；')}`);
    throw cause;
}
async function archiveTargets(manager, id, targets, root) {
    const trash = path.join(root, '.trash');
    await fs.promises.mkdir(trash, { recursive: true });
    if (!(await extensionStat(trash))?.isDirectory())
        throw new Error('回收站目录异常（含符号链接），已拒绝卸载');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = `${id}-${stamp}-${crypto.randomBytes(4).toString('hex')}`;
    const moves = [];
    const reload = () => manager.reload({ changedEntry: id, warm: false });
    let reloading = false;
    manager.pauseWatch?.(id);
    try {
        for (const { file, stat } of targets) {
            if (stat.isSymbolicLink())
                throw new Error('插件目录或文件异常（含符号链接），已拒绝卸载');
            const to = path.join(trash, base + (stat.isFile() ? path.extname(file) : ''));
            await renameWithWinRetry(file, to, () => assertExtensionUnchanged(file, stat));
            moves.push({ from: file, to });
        }
        reloading = true;
        await reload();
        return 'extensions/.trash/' + path.basename(moves[0].to);
    }
    catch (cause) {
        return await restoreArchive(moves, cause, reloading ? reload : undefined);
    }
    finally {
        manager.resumeWatch?.();
    }
}
function createRemoval({ extensionManager, log, extDir }, runExclusive) {
    const remove = (id, { purge = false, allowLocal = false } = {}) => runExclusive(() => mutateExtensionRoot(extDir(), async () => {
        if (typeof id !== 'string' || !ID_RE.test(id)) {
            return { ok: false, status: 400, error: '无效的插件 ID' };
        }
        const root = extDir();
        const found = await extensionTargets(root, id);
        const src = await installedSource(root, id);
        if (!src && !allowLocal) {
            return { ok: false, status: 400, error: `「${id}」不是通过插件商店安装的扩展，不可在此卸载` };
        }
        const targets = src ? found.filter(row => row.file === path.join(root, id)) : found;
        if (!targets.length) {
            return { ok: false, status: 404, error: `未找到待卸载的扩展「${id}」` };
        }
        const archiveRel = await archiveTargets(extensionManager, id, targets, root);
        if (purge)
            extensionManager.purgeState?.(id);
        log(`[market] 已卸载${src ? '市场' : '本地'}插件「${id}」，源码已归档至 ${archiveRel}${purge ? '（已清理设置）' : ''}`);
        return {
            ok: true,
            id,
            archive: archiveRel,
            purged: Boolean(purge),
            message: `已卸载「${id}」，源码已归档至 ${archiveRel}${purge ? '（相关配置已清除）' : '（配置与启用状态已保留）'}`,
        };
    }));
    return remove;
}
/**
 * 创建热插拔插件市场控制器。
 * @param {object} opts
 */
export function createExtensionMarket({ extensionManager, localCatalogDir = '', getConfig = () => ({}), saveMarketConfig = null, pluginVersion = '3.1.5', fetcher = proxyAwareFetch, retryMs = RETRY_MS, log = () => { }, }) {
    const resolvedLocalCatalogDir = localCatalogDir ? path.resolve(localCatalogDir) : '';
    const extDir = () => extensionManager.extensionsDir;
    const dirOf = (id) => path.join(extDir(), id);
    const ctx = {
        extensionManager,
        getConfig,
        saveMarketConfig,
        pluginVersion,
        fetcher,
        retryMs,
        log,
        resolvedLocalCatalogDir,
        extDir,
        dirOf,
        progress: null,
    };
    const catalog = createMarketCatalog(ctx);
    const { getMarketConfig, updateMarketConfig, list, getPreviewImage } = catalog;
    const runExclusive = createOperationQueue(ctx);
    const { install, updateAll } = createUpdates(ctx, catalog, runExclusive);
    const local = createLocalInstaller(ctx);
    const publisher = createExtensionPublisher({
        extensionManager,
        fetcher,
        log,
    });
    const installLocal = createLocalInstall(ctx, runExclusive, publisher, local);
    const remove = createRemoval(ctx, runExclusive);
    return {
        getProgress: () => ctx.progress,
        getMarketConfig,
        updateMarketConfig,
        list,
        getPreviewImage,
        install,
        installLocal,
        updateAll,
        remove,
        getPublishConfig: publisher.getPublishConfig,
        updatePublishConfig: publisher.updatePublishConfig,
        verifyGithubAuth: publisher.verifyGithubAuth,
        inspectForPublish: publisher.inspectForPublish,
        exportZipPackage: publisher.exportZipPackage,
        publishToGithub: publisher.publishToGithub,
    };
}
