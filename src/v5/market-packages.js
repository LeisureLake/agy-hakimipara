import { extensionStat, extensionTargets, assertExtensionUnchanged } from './extension-common.js';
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
            try {
                const handle = await fs.promises.open(target.localFile, 'r');
                try {
                    if ((await handle.stat()).size > MAX_ZIP_BYTES)
                        throw new Error('安装包体积超过上限');
                    buf = await handle.readFile();
                }
                finally {
                    await handle.close();
                }
            }
            catch (err) {
                if (err.code === 'ENOENT')
                    throw new Error('找不到本地安装包：' + entry.path);
                throw err;
            }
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
// Stage privately, then recheck the installed version before publishing under the market queue.
async function writeCandidate(stage, files, label) {
    await fs.promises.mkdir(stage);
    const created = new Set([stage]);
    for (const [name, data] of files) {
        const dest = path.resolve(stage, name);
        if (!isInsideDir(stage, dest))
            throw new Error(label + '路径越界：' + name);
        const dir = path.dirname(dest);
        if (!created.has(dir)) {
            await fs.promises.mkdir(dir, { recursive: true });
            created.add(dir);
        }
        await fs.promises.writeFile(dest, data);
    }
}
export async function installedSource(root, id) {
    const dir = path.join(root, id);
    if (!(await extensionStat(dir))?.isDirectory())
        return null;
    const file = path.join(dir, SOURCE_FILE);
    if (!(await extensionStat(file))?.isFile())
        return null;
    try {
        const parsed = JSON.parse((await fs.promises.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
        return isPlainObject(parsed) ? parsed : null;
    }
    catch (error) {
        if (error instanceof SyntaxError)
            return null;
        throw error;
    }
}
async function preserveHeartState(id, target, stage) {
    if (id !== 'hakimi-heart')
        return;
    if (!(await extensionStat(target))?.isDirectory())
        throw new Error('心情插件目录不能是符号链接');
    const cache = path.join(target, '.hakimi-cache');
    const dir = await extensionStat(cache);
    if (!dir)
        return;
    if (!dir.isDirectory())
        throw new Error('心情记录目录无效或为符号链接');
    const state = path.join(cache, 'heart-v1.json');
    const info = await extensionStat(state);
    if (!info)
        return;
    if (!info.isFile() || info.size > 8 * 1024 * 1024)
        throw new Error('心情记录异常，请先备份再升级');
    const dest = path.join(stage, '.hakimi-cache');
    await fs.promises.mkdir(dest, { recursive: true, mode: 0o700 });
    await fs.promises.copyFile(state, path.join(dest, 'heart-v1.json'), fs.constants.COPYFILE_EXCL);
    await assertExtensionUnchanged(state, info);
}
export function createPackageInstaller(ctx, _catalog) {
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
    function validateCandidate(entry, files) {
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
    }
    async function placePackageAtomic(entry, files, sourceMeta) {
        validateCandidate(entry, files);
        const rootDir = extDir();
        await fs.promises.mkdir(rootDir, { recursive: true });
        // 与目标同一文件系统；唯一目录避免下次安装误删上一次恢复失败的备份。
        const work = await fs.promises.mkdtemp(path.join(rootDir, `.${entry.id}.installing-`));
        const stage = path.join(work, 'candidate');
        const old = path.join(work, 'previous');
        const target = dirOf(entry.id);
        let keepBackup = false;
        try {
            await writeCandidate(stage, files, '安装包');
            await fs.promises.writeFile(path.join(stage, SOURCE_FILE), `${JSON.stringify(sourceMeta, null, 2)}\n`, 'utf8');
            const previous = await installedSource(rootDir, entry.id);
            if ((previous?.version || '') !== entry.installed || (!previous && (await extensionTargets(rootDir, entry.id)).length)) {
                throw new Error('本地插件在下载期间发生变化，请刷新商店后重试');
            }
            if (previous) {
                await preserveHeartState(entry.id, target, stage);
                await renameWithWinRetry(target, old);
            }
            let swapped = false;
            try {
                await renameWithWinRetry(stage, target);
                swapped = true;
                if (ctx.progress)
                    ctx.progress.stage = 'start';
                await reloadAndVerify(entry.id, sourceMeta);
            }
            catch (err) {
                const detail = errorDetail(err);
                try {
                    if (swapped)
                        await renameWithWinRetry(target, stage);
                    if (previous)
                        await renameWithWinRetry(old, target);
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
                    await fs.promises.rm(work, { recursive: true, force: true });
                }
                catch (cleanupErr) {
                    log(`[market] 暂存目录清理失败 ${path.basename(work)}: ${errorDetail(cleanupErr)}`);
                }
            }
        }
    }
    return placePackageAtomic;
}
async function prepareReplacement(root, id, target, stage, overwrite) {
    const existing = await extensionTargets(root, id);
    if (!overwrite && existing.length)
        throw new Error('本地扩展已变更，请重新确认覆盖');
    for (const { file, stat } of existing) {
        if (stat.isSymbolicLink())
            throw new Error(`目标扩展包含符号链接，已拒绝覆盖：${path.basename(file)}`);
        if (file === target)
            await preserveHeartState(id, target, stage);
    }
    return existing;
}
export function createLocalInstaller(ctx) {
    const { extensionManager, extDir, dirOf, log } = ctx;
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
    async function placeLocalPackageAtomic(normalized, overwrite = true) {
        const rootDir = extDir();
        await fs.promises.mkdir(rootDir, { recursive: true });
        const work = await fs.promises.mkdtemp(path.join(rootDir, `.${normalized.id}.local-installing-`));
        const stage = path.join(work, 'candidate');
        const backupDir = path.join(work, 'previous');
        const target = dirOf(normalized.id);
        const movedBackups = [];
        let keepBackup = false;
        try {
            await fs.promises.mkdir(backupDir);
            await writeCandidate(stage, normalized.files, '本地安装包');
            const existing = await prepareReplacement(rootDir, normalized.id, target, stage, overwrite);
            let swapped = false;
            try {
                for (const { file: origPath, stat } of existing) {
                    const bakPath = path.join(backupDir, path.basename(origPath));
                    await renameWithWinRetry(origPath, bakPath, () => assertExtensionUnchanged(origPath, stat));
                    movedBackups.push({ origPath, bakPath });
                }
                await renameWithWinRetry(stage, target);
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
                    if (swapped) {
                        // The failed candidate may already have been removed by the loader.
                        await renameWithWinRetry(target, stage).catch((error) => {
                            if (error?.code !== 'ENOENT')
                                throw error;
                        });
                    }
                    for (const item of movedBackups.reverse()) {
                        await renameWithWinRetry(item.bakPath, item.origPath);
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
                    await fs.promises.rm(work, { recursive: true, force: true });
                }
                catch (cleanupErr) {
                    log(`[market] 本地安装暂存清理失败 ${path.basename(work)}: ${errorDetail(cleanupErr)}`);
                }
            }
        }
    }
    return { placeLocalPackageAtomic };
}
