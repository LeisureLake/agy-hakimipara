import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_ZIP_BYTES, compareVersions } from '../extension-zip.js';
import { normalizeCapabilities, normalizeExtensionModule } from '../extension-modules.js';
import { errorDetail, SOURCE_FILE, isPlainObject, isInsideDir, isAllowedRemoteUrl, readResponseBufferWithLimit, withRetry, renameWithWinRetry, validCaps, sameSet, } from './market-common.js';
export function createPackageDownloader(ctx) {
    const { resolvedLocalCatalogDir, fetcher, retryMs } = ctx;
    function resolvePackageDownloadUrl(loaded, entry) {
        if (entry.placeholder && !String(entry.path || '').trim()) {
            throw new Error('该条目为界面测试占位插件，已绑定左侧对应胶囊，无需下载安装包');
        }
        const pkgPath = String(entry.path || '').trim();
        if (!pkgPath)
            throw new Error('索引条目缺少安装包路径');
        if (loaded.origin === 'local') {
            const abs = path.resolve(resolvedLocalCatalogDir, pkgPath);
            if (!isInsideDir(resolvedLocalCatalogDir, abs)) {
                throw new Error('本地安装包路径越界');
            }
            return { localFile: abs };
        }
        if (isAllowedRemoteUrl(pkgPath)) {
            return { remoteUrl: pkgPath };
        }
        const base = String(loaded.index?.assetsBase || '').trim() || loaded.resolvedUrl;
        const resolved = new URL(pkgPath, base).href;
        if (!isAllowedRemoteUrl(resolved)) {
            throw new Error(`非法的远端安装包地址：${resolved}`);
        }
        return { remoteUrl: resolved };
    }
    async function fetchPackageBytes(loaded, entry) {
        const target = resolvePackageDownloadUrl(loaded, entry);
        let buf;
        if ('localFile' in target && target.localFile !== undefined) {
            if (!fs.existsSync(target.localFile)) {
                throw new Error(`找不到本地安装包：${entry.path}`);
            }
            buf = fs.readFileSync(target.localFile);
            if (buf.length > MAX_ZIP_BYTES)
                throw new Error('安装包体积超过上限');
            ctx.progress = {
                ...(ctx.progress || {}),
                id: entry.id,
                name: entry.name,
                stage: 'download',
                received: buf.length,
                total: buf.length,
            };
        }
        else {
            buf = await withRetry(async () => {
                ctx.progress = {
                    ...(ctx.progress || {}),
                    id: entry.id,
                    name: entry.name,
                    stage: 'download',
                    received: 0,
                    total: 0,
                };
                const r = await fetcher(target.remoteUrl, {
                    signal: AbortSignal.timeout(120_000),
                    redirect: 'follow',
                });
                if (!r.ok)
                    throw new Error(`下载安装包失败（HTTP ${r.status}）`);
                ctx.progress.total = Number(r.headers?.get?.('content-length')) || 0;
                return readResponseBufferWithLimit(r, (received) => {
                    if (ctx.progress)
                        ctx.progress.received = received;
                });
            }, retryMs);
        }
        const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
        if (!entry.sha256 || actualSha !== String(entry.sha256).toLowerCase()) {
            throw new Error('安装包 SHA-256 校验失败，已丢弃');
        }
        return buf;
    }
    // 已停用的插件不会执行入口，宿主也可能沿用旧显示版本；以本次读取的来源记录校验。
    return fetchPackageBytes;
}
// Both install paths atomically replace the directory. Carry forward only
// the bounded Heart data file, never cache code or a symbolic link.
function preserveHeartState(id, target, stage) {
    if (id !== 'hakimi-heart')
        return;
    if (fs.lstatSync(target).isSymbolicLink())
        throw new Error('心情插件目录不能是符号链接');
    const cache = path.join(target, '.hakimi-cache');
    const dir = fs.lstatSync(cache, { throwIfNoEntry: false });
    if (!dir)
        return;
    if (!dir.isDirectory())
        throw new Error('心情记录目录无效或为符号链接');
    const state = path.join(cache, 'heart-v1.json');
    const info = fs.lstatSync(state, { throwIfNoEntry: false });
    if (!info)
        return;
    if (!info.isFile() || info.size > 8 * 1024 * 1024)
        throw new Error('心情记录异常，请先备份再升级');
    const dest = path.join(stage, '.hakimi-cache');
    fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
    fs.copyFileSync(state, path.join(dest, 'heart-v1.json'), fs.constants.COPYFILE_EXCL);
}
export function createPackageInstaller(ctx, { readSource, hasAnyExtensionTarget }) {
    const { extensionManager, pluginVersion, extDir, dirOf, log } = ctx;
    async function reloadAndVerify(id, expected) {
        await extensionManager.reload({
            changedEntry: id,
            validate(manifests) {
                const rec = manifests.find((item) => item.id === id);
                if (!expected && !rec)
                    return;
                if (!expected ||
                    !rec ||
                    rec.loadFailed ||
                    rec.marketSource?.version !== expected.version ||
                    rec.marketSource?.sha256 !== expected.sha256) {
                    throw new Error(rec?.loadError || '候选宿主的插件来源与预期不一致');
                }
            },
        });
        const rec = extensionManager.list().find((item) => item.id === id);
        if (!expected) {
            if (rec)
                throw new Error('卸载失败版本后仍有注册记录');
            return;
        }
        if (!rec || rec.loadFailed) {
            throw new Error(rec?.lastError || '未找到已加载的扩展');
        }
        if (rec.marketSource?.version !== expected.version || rec.marketSource?.sha256 !== expected.sha256) {
            throw new Error('重新加载后的来源记录与预期版本不一致');
        }
    }
    async function placePackageAtomic(entry, files, sourceMeta) {
        const manifestRaw = files.get('extension.json')?.toString('utf8') || 'null';
        let manifest = null;
        try {
            manifest = JSON.parse(manifestRaw.replace(/^\uFEFF/, ''));
        }
        catch {
            throw new Error('安装包内的 extension.json 格式无效');
        }
        if (manifest?.id !== entry.id || manifest?.version !== entry.version) {
            throw new Error('安装包内 extension.json 的 id 或 version 与市场索引不匹配');
        }
        if (!validCaps(manifest.capabilities) ||
            !sameSet(normalizeCapabilities(manifest.capabilities), entry.capabilities) ||
            !sameSet(manifest.requires ?? [], entry.requires) ||
            Number(manifest.api ?? 1) !== entry.api ||
            (entry.rawModule && normalizeExtensionModule(manifest.module).rawModule !== entry.rawModule) ||
            (entry.minPluginVersion && manifest.minPluginVersion !== entry.minPluginVersion) ||
            (manifest.minPluginVersion && compareVersions(manifest.minPluginVersion, pluginVersion) > 0)) {
            throw new Error('安装包的权限、依赖、接口或模块声明与索引不一致或不兼容');
        }
        if (!files.has('index.mjs') && !files.has('index.js')) {
            throw new Error('安装包缺少入口文件 index.mjs 或 index.js');
        }
        const rootDir = extDir();
        fs.mkdirSync(rootDir, { recursive: true });
        // 与目标同一文件系统；唯一目录避免下次安装误删上一次恢复失败的备份。
        const work = fs.mkdtempSync(path.join(rootDir, `.${entry.id}.installing-`));
        const stage = path.join(work, 'candidate');
        const old = path.join(work, 'previous');
        const target = dirOf(entry.id);
        let keepBackup = false;
        try {
            fs.mkdirSync(stage);
            const stageRoot = path.resolve(stage);
            for (const [name, data] of files.entries()) {
                const dest = path.resolve(stage, name);
                if (!isInsideDir(stageRoot, dest)) {
                    throw new Error(`安装包路径越界：${name}`);
                }
                fs.mkdirSync(path.dirname(dest), { recursive: true });
                fs.writeFileSync(dest, data);
            }
            fs.writeFileSync(path.join(stage, SOURCE_FILE), `${JSON.stringify(sourceMeta, null, 2)}\n`, 'utf8');
            const previous = readSource(entry.id);
            if ((previous?.version || '') !== entry.installed || (!previous && hasAnyExtensionTarget(entry.id))) {
                throw new Error('本地插件在下载期间发生变化，请刷新商店后重试');
            }
            if (previous) {
                preserveHeartState(entry.id, target, stage);
                renameWithWinRetry(target, old);
            }
            let swapped = false;
            try {
                renameWithWinRetry(stage, target);
                swapped = true;
                if (ctx.progress)
                    ctx.progress.stage = 'start';
                await reloadAndVerify(entry.id, sourceMeta);
            }
            catch (err) {
                const detail = errorDetail(err);
                try {
                    if (swapped)
                        renameWithWinRetry(target, stage);
                    if (previous)
                        renameWithWinRetry(old, target);
                }
                catch (restoreErr) {
                    keepBackup = true;
                    throw new Error(`安装失败：${detail}；目录回滚失败：${errorDetail(restoreErr)}。已保留 ${path.basename(work)}`);
                }
                if (swapped && !(isPlainObject(err) && err.retainedHost)) {
                    try {
                        await reloadAndVerify(entry.id, previous);
                    }
                    catch (reloadErr) {
                        throw new Error(`加载失败：${detail}；目录已复原，但重新加载失败：${errorDetail(reloadErr)}`);
                    }
                }
                throw new Error(`安装失败：${detail}；${previous ? '已回滚到旧版' : '已取消安装'}`);
            }
        }
        finally {
            if (!keepBackup) {
                try {
                    fs.rmSync(work, { recursive: true, force: true });
                }
                catch (cleanupErr) {
                    log(`[market] 暂存目录清理失败 ${path.basename(work)}: ${errorDetail(cleanupErr)}`);
                }
            }
        }
    }
    return placePackageAtomic;
}
export function createLocalInstaller(ctx) {
    const { extensionManager, extDir, dirOf, log } = ctx;
    function listExistingExtensionTargets(id) {
        const candidates = [dirOf(id), path.join(extDir(), `${id}.mjs`), path.join(extDir(), `${id}.js`)];
        return candidates.filter((p) => fs.existsSync(p));
    }
    async function reloadAndVerifyLocal(id, shouldExist = true) {
        await extensionManager.reload({
            changedEntry: id,
            validate(manifests) {
                const rec = manifests.find((item) => item.id === id);
                if (!shouldExist) {
                    if (rec)
                        throw new Error('回滚移除后扩展仍存在注册记录');
                    return;
                }
                if (!rec || rec.loadFailed) {
                    throw new Error(rec?.loadError || '本地插件入口在沙箱中加载失败');
                }
            },
        });
        const rec = extensionManager.list().find((item) => item.id === id);
        if (!shouldExist) {
            if (rec)
                throw new Error('回滚移除后扩展仍存在注册记录');
            return;
        }
        if (!rec || rec.loadFailed) {
            throw new Error(rec?.lastError || '未找到已加载的本地插件');
        }
    }
    async function placeLocalPackageAtomic(normalized) {
        const rootDir = extDir();
        fs.mkdirSync(rootDir, { recursive: true });
        const work = fs.mkdtempSync(path.join(rootDir, `.${normalized.id}.local-installing-`));
        const stage = path.join(work, 'candidate');
        const backupDir = path.join(work, 'previous');
        const target = dirOf(normalized.id);
        const movedBackups = [];
        let keepBackup = false;
        try {
            fs.mkdirSync(stage, { recursive: true });
            fs.mkdirSync(backupDir, { recursive: true });
            const stageRoot = path.resolve(stage);
            for (const [name, data] of normalized.files.entries()) {
                const dest = path.resolve(stage, name);
                if (!isInsideDir(stageRoot, dest)) {
                    throw new Error(`本地安装包路径越界：${name}`);
                }
                fs.mkdirSync(path.dirname(dest), { recursive: true });
                fs.writeFileSync(dest, data);
            }
            const existingPaths = listExistingExtensionTargets(normalized.id);
            if (existingPaths.includes(target))
                preserveHeartState(normalized.id, target, stage);
            for (const origPath of existingPaths) {
                if (fs.lstatSync(origPath).isSymbolicLink()) {
                    throw new Error(`目标扩展包含符号链接，已拒绝覆盖：${path.basename(origPath)}`);
                }
                const bakPath = path.join(backupDir, path.basename(origPath));
                renameWithWinRetry(origPath, bakPath);
                movedBackups.push({ origPath, bakPath });
            }
            let swapped = false;
            try {
                renameWithWinRetry(stage, target);
                swapped = true;
                ctx.progress = {
                    ...(ctx.progress || {}),
                    id: normalized.id,
                    name: normalized.manifest.name,
                    stage: 'start',
                };
                await reloadAndVerifyLocal(normalized.id, true);
            }
            catch (err) {
                const detail = errorDetail(err);
                try {
                    if (swapped && fs.existsSync(target))
                        renameWithWinRetry(target, stage);
                    for (const item of movedBackups.reverse()) {
                        renameWithWinRetry(item.bakPath, item.origPath);
                    }
                }
                catch (restoreErr) {
                    keepBackup = true;
                    throw new Error(`本地安装失败：${detail}；回滚失败：${errorDetail(restoreErr)}（备份保留在 ${path.basename(work)}）`);
                }
                if (swapped && !(isPlainObject(err) && err.retainedHost)) {
                    try {
                        await reloadAndVerifyLocal(normalized.id, movedBackups.length > 0);
                    }
                    catch (reloadErr) {
                        throw new Error(`本地插件加载失败：${detail}；目录已复原但重载异常：${errorDetail(reloadErr)}`);
                    }
                }
                throw new Error(`本地插件安装失败：${detail}；${movedBackups.length > 0 ? '已自动回滚原版本' : '已取消安装'}`);
            }
        }
        finally {
            if (!keepBackup) {
                try {
                    fs.rmSync(work, { recursive: true, force: true });
                }
                catch (cleanupErr) {
                    log(`[market] 本地安装暂存清理失败 ${path.basename(work)}: ${errorDetail(cleanupErr)}`);
                }
            }
        }
    }
    return { placeLocalPackageAtomic, listExistingExtensionTargets };
}
