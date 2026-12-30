import { extractTarEntriesSync, extractTarGzBuffer } from './v5/update-tar.js';
export { MANIFEST_ITEMS_TO_SYNC, MINIMAL_CORE_VERIFY_FILES } from './v5/update-base.js';
import { SIDECAR_PROFILE, desktopEntryAllowed } from './install-manifest.js';
import zlib from 'node:zlib';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { proxyAwareFetch } from './system-proxy.js';
import { fallbackChannel, DEFAULT_BETA_BRANCH, isSafeGitBranchName, normalizeUpdateChannel, inferUpdateChannel, DEFAULT_BRANCH, getInstalledPluginDir, requireUpdateChannelAsync, getLocalVersionInfoAsync, readGitHeadMetaAsync, resolveRepoSlugAsync, requireStandaloneVersion, isStandalonePackageAsync, createRelativeSyncFilter, INSTALL_META_FILE, acquireSelfUpdateLock, releaseSelfUpdateLock, } from './v5/update-base.js';
import { verifyStagedFiles, tryIncrementalPatchToStaging, parseGitProgressChunk, readResponseBytesWithIdleTimeout, isSafeSyncRelativePath, } from './v5/update-incremental.js';
import { runCommandAsync, assertSufficientDiskSpace, copyToStage, sameDependencies, syncTreeTracked, findReparsePointInPath, recordProtectedSkip, publishTrackedFile, rollbackTrackedFiles, } from './v5/update-io.js';
import { CODE_ROOT } from './runtime-paths.js';
import { fetchRemoteLatestInfo } from './v5/update-remote.js';
export { DEFAULT_GITHUB_REPO, DEFAULT_BRANCH, DEFAULT_BETA_BRANCH, UPDATE_CHANNELS, INSTALL_META_FILE, SELF_UPDATE_LOCK_FILE, acquireSelfUpdateLock, releaseSelfUpdateLock, isSafeGitBranchName, normalizeUpdateChannel, inferUpdateChannel, normalizeUpdaterConfig, resolveUpdaterTarget, formatDisplayVersion, compareVersions, REQUIRED_VERIFY_FILES, resolveRepoSlug, resolveRepoSlugAsync, readGitHeadMeta, getInstalledPluginDir, clearLocalVersionInfoCache, getLocalVersionInfo, getLocalVersionInfoAsync, requireUpdateChannel, } from './v5/update-base.js';
export { verifyStagingIntegrity, sameDependencies, findReparsePointInPath, copyTreeSafeSync, runCommandAsync, } from './v5/update-io.js';
export { fetchRemoteLatestInfo, checkPluginUpdate } from './v5/update-remote.js';
export { parseGitProgressChunk, computeGitBlobSha1, readResponseBytesWithIdleTimeout, } from './v5/update-incremental.js';
/**
 * 异步非阻塞子进程执行器（防止在线更新期间阻塞 bridge.js 事件循环导致 OneBot 掉线或代理超时）。
 * 支持 `idleTimeoutMs`：只要子进程持续输出进度（如 git clone --progress），即自动续期空闲看门狗，不被固定短超时误杀。
 */
export const ITEMS_TO_SYNC = [
    'mcp_config.json',
    'hooks.json',
    'LICENSE',
    'NOTICE.md',
    'README.md',
    'RULES.md',
    'SECURITY.md',
    'config.example.json',
    'assets',
    'cat-workspace',
    'desktop',
    'hooks',
    'market-catalog',
    'public',
    'roles',
    'scripts',
    'sidecars',
    'skills',
    'src',
    'package-lock.json',
    // 将触发指纹变更的清单文件放在最后写入，避免外部巡检在代码同步半途中误判版本变更并强杀桥接（Issue #85）
    'package.json',
    'plugin.json',
];
/**
 * 纯 Node.js 原生 UTF-8 `.tar.gz` 解包器（零外部 `tar.exe` 依赖）。
 * 彻底根除简体中文 Windows 自带 `System32\tar.exe`（bsdtar）在默认 GBK 代码页下解压含 Emoji / 特殊标点文件名
 * 报 `Invalid empty pathname: Unknown error` 导致在线更新中断的系统级缺陷！
 */
export function extractTarGzBufferSync(gzBuf, destDir, { stripComponents = 1 } = {}) {
    const tarBuf = zlib.gunzipSync(gzBuf, { maxOutputLength: 256 * 1024 * 1024 });
    return extractTarEntriesSync(tarBuf, destDir, stripComponents);
}
async function downloadSourceToStaging({ signal, slug, branch, tmpBase, baseDir = '', baseSha = '', headSha = '', fetchImpl = proxyAwareFetch, allowGitClone = fetchImpl === proxyAwareFetch, tarballIdleTimeoutMs = 35_000, tarballMaxTotalMs = 900_000, onDownloadProgress = null, }) {
    // 方式 0：当本地已有旧版 Commit SHA 时，优先尝试 GitHub Compare 差量极速同步（仅下载百 KB 级变更源码，跳过 55MB+ 未变表情包）
    const incRes = await tryIncrementalPatchToStaging({
        slug,
        baseDir,
        baseSha,
        headSha,
        tmpBase,
        fetchImpl,
        onDownloadProgress,
    }, ITEMS_TO_SYNC);
    if (incRes) {
        return incRes;
    }
    // 方式 A：在独立子目录 staging-git 中异步执行 git shallow clone（空闲无输出 45s 自动判定断流，有持续进度最长放宽至 15 分钟）
    if (allowGitClone) {
        const gitStagingDir = path.join(tmpBase, 'staging-git');
        let gitLastBytes = 0;
        let gitLastAt = Date.now();
        const gitClone = await runCommandAsync('git', [
            '-c',
            'http.lowSpeedLimit=1024',
            '-c',
            'http.lowSpeedTime=25',
            'clone',
            '--progress',
            '--depth',
            '1',
            '--branch',
            branch,
            `https://github.com/${slug}.git`,
            gitStagingDir,
        ], {
            timeoutMs: 900_000,
            idleTimeoutMs: 45_000,
            onStderr: (chunkText) => {
                if (typeof onDownloadProgress !== 'function')
                    return;
                const parsed = parseGitProgressChunk(chunkText);
                if (!parsed)
                    return;
                const now = Date.now();
                if (parsed.downloadedBytes > gitLastBytes) {
                    gitLastBytes = parsed.downloadedBytes;
                    gitLastAt = now;
                }
                const pct = parsed.phase === 'receiving'
                    ? 25 + Math.round((parsed.pct / 100) * 33)
                    : parsed.phase === 'resolving'
                        ? 58 + Math.round((parsed.pct / 100) * 4)
                        : 62;
                const detail = parsed.phase === 'receiving'
                    ? `正在通过 Git 拉取源码 (${parsed.pct}%)…`
                    : parsed.phase === 'resolving'
                        ? `正在索引 Git 对象 (${parsed.pct}%)…`
                        : '正在检出文件…';
                onDownloadProgress({
                    percent: pct,
                    downloadedBytes: parsed.downloadedBytes || gitLastBytes,
                    totalBytes: 0,
                    speedBps: parsed.speedBps,
                    detail,
                    lastDataAt: gitLastAt,
                });
            },
        });
        if (gitClone.status === 0 && await updatePathExists(path.join(gitStagingDir, 'package.json'))) {
            return { method: 'git-clone', stagingDir: gitStagingDir, removedRelPaths: [] };
        }
        // Windows 下被杀死的 git 进程可能短暂持有目录句柄，忽略清理异常并改用全新独立目录 staging-tarball，根除 EPERM！
        try {
            await fs.promises.rm(gitStagingDir, { recursive: true, force: true });
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:cleanup:downloadSourceToStaging.rmSync', cause);
        }
    }
    return downloadTarball({
        signal,
        slug,
        branch,
        tmpBase,
        fetchImpl,
        onDownloadProgress,
        tarballIdleTimeoutMs,
        tarballMaxTotalMs,
    });
}
async function downloadTarball({ signal, slug, branch, tmpBase, fetchImpl = proxyAwareFetch, onDownloadProgress = null, tarballIdleTimeoutMs = 35000, tarballMaxTotalMs = 900000, }) {
    // 方式 B：在全新的独立目录 staging-tarball 流式下载 GitHub 官方 tar.gz（基于数据活动的空闲超时看门狗，慢速不误杀、断流不挂死）
    const tarStagingDir = path.join(tmpBase, 'staging-tarball');
    await fs.promises.mkdir(tarStagingDir, { recursive: true });
    const tarUrl = `https://codeload.github.com/${slug}/tar.gz/refs/heads/${encodeURIComponent(branch)}`;
    const tarAc = new AbortController();
    const headerTimeoutMs = Math.max(500, Math.min(30_000, Number(tarballIdleTimeoutMs) || 30_000));
    let headerTimer = setTimeout(() => tarAc.abort(), headerTimeoutMs);
    headerTimer.unref?.();
    let res;
    try {
        res = await fetchImpl(tarUrl, {
            headers: { 'User-Agent': 'agy-hakimipara-updater' },
            signal: signal ? AbortSignal.any([tarAc.signal, signal]) : tarAc.signal,
        });
    }
    catch (errValue) {
        const err = errValue;
        if (tarAc.signal.aborted) {
            throw new Error(`连接 GitHub 下载压缩包超时（${Math.max(1, Math.round(headerTimeoutMs / 1000))} 秒未响应），请检查代理节点是否畅通`);
        }
        throw err;
    }
    finally {
        clearTimeout(headerTimer);
    }
    if (!res.ok) {
        throw new Error(`下载更新压缩包失败（HTTP ${res.status}）`);
    }
    const { buffer: buf, totalBytes, speedBps: speedFinal, } = await readResponseBytesWithIdleTimeout(res, {
        idleTimeoutMs: tarballIdleTimeoutMs,
        maxTotalMs: tarballMaxTotalMs,
        abortController: tarAc,
        label: '更新压缩包',
        onChunkProgress: ({ downloadedBytes, totalBytes: tot, speedBps, now }) => {
            if (typeof onDownloadProgress !== 'function')
                return;
            const pct = tot > 0
                ? 25 + Math.round(Math.min(1, downloadedBytes / tot) * 37)
                : Math.min(58, 25 + Math.floor(downloadedBytes / 122880));
            onDownloadProgress({
                percent: pct,
                downloadedBytes,
                totalBytes: tot,
                speedBps,
                detail: '正在从 GitHub 下载压缩包…',
                lastDataAt: now,
            });
        },
    });
    if (typeof onDownloadProgress === 'function') {
        onDownloadProgress({
            percent: 62,
            downloadedBytes: buf.byteLength,
            totalBytes: totalBytes || buf.byteLength,
            speedBps: speedFinal,
            detail: '源码压缩包下载完成，准备解压…',
            lastDataAt: Date.now(),
        });
    }
    try {
        await extractTarGzBuffer(buf, tarStagingDir, { stripComponents: 1, signal });
    }
    catch (errValue) {
        signal?.throwIfAborted();
        const err = errValue;
        throw new Error(`解压更新包失败：${err?.message ?? err}`);
    }
    if (!await updatePathExists(path.join(tarStagingDir, 'package.json'))) {
        throw new Error('解压更新包失败：未找到有效插件根目录 package.json');
    }
    return { method: 'tarball', stagingDir: tarStagingDir, removedRelPaths: [] };
}
async function updatePathExists(file) {
    return fs.promises.access(file).then(() => true, () => false);
}
async function prepareUpdate({ codeRoot = CODE_ROOT, targetPluginDir = '', repo = '', branch = '', channel = '', betaBranch = DEFAULT_BETA_BRANCH, }, emit) {
    const safeBetaBranch = isSafeGitBranchName(betaBranch) ? String(betaBranch).trim() : DEFAULT_BETA_BRANCH;
    const explicitBranch = String(branch || '').trim();
    const effectiveChannel = channel
        ? normalizeUpdateChannel(channel, 'stable')
        : explicitBranch
            ? inferUpdateChannel({ branch: explicitBranch, betaBranch: safeBetaBranch })
            : 'stable';
    const effectiveBranch = explicitBranch || (effectiveChannel === 'beta' ? safeBetaBranch : DEFAULT_BRANCH);
    if (!isSafeGitBranchName(effectiveBranch)) {
        throw new Error(`非法的更新分支名称：${effectiveBranch}`);
    }
    const dstDir = targetPluginDir ? path.resolve(targetPluginDir) : getInstalledPluginDir();
    const standalone = await requireUpdateChannelAsync(codeRoot, dstDir, repo);
    // 安全保护：若当前直接在带有 .git 的本地开发仓库运行且目标也是该开发仓库，检查是否有未提交改动
    if (path.resolve(codeRoot) === dstDir && await updatePathExists(path.join(dstDir, '.git'))) {
        const dirty = await runCommandAsync('git', ['status', '--porcelain'], {
            cwd: dstDir,
            timeoutMs: 30000,
        });
        if (dirty.status !== 0)
            throw new Error('无法确认开发仓库工作区状态，已停止更新');
        if (dirty.stdout.trim()) {
            throw new Error('当前处于 Git 开发仓库且存在未提交的本地修改，已拒绝覆盖以保护你的代码');
        }
    }
    emit('prepare', 8, '校验磁盘空间与本地版本…');
    const dstParentDir = path.dirname(dstDir);
    assertSufficientDiskSpace(dstParentDir, 150);
    if (path.parse(os.tmpdir()).root.toLowerCase() !== path.parse(dstParentDir).root.toLowerCase()) {
        assertSufficientDiskSpace(os.tmpdir(), 150);
    }
    const localBefore = await getLocalVersionInfoAsync(dstDir, { force: true });
    const slug = await resolveRepoSlugAsync(codeRoot, repo || localBefore.repo);
    let tmpBase = '';
    try {
        await fs.promises.mkdir(dstParentDir, { recursive: true });
        tmpBase = await fs.promises.mkdtemp(path.join(dstParentDir, '.hakimipara-online-update-'));
    }
    catch {
        tmpBase = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimipara-online-update-'));
    }
    return {
        safeBetaBranch,
        effectiveChannel,
        effectiveBranch,
        dstDir,
        standalone,
        localBefore,
        slug,
        tmpBase,
    };
}
async function stageRelease({ effectiveBranch, effectiveChannel, slug, standalone, dstDir, tmpBase, localBefore }, { fetchImpl = proxyAwareFetch, sourceTarballDir = '', signal }, emit) {
    let remoteInfo;
    let stagingDir = path.join(tmpBase, 'staging-mock');
    let method = 'local-mock';
    let removedRelPaths = [];
    if (sourceTarballDir && await updatePathExists(sourceTarballDir)) {
        emit('download', 32, '读取离线更新源…');
        await copyToStage(sourceTarballDir, stagingDir, tmpBase);
        const pkg = JSON.parse(await fs.promises.readFile(path.join(stagingDir, 'package.json'), 'utf8'));
        remoteInfo = {
            repo: slug,
            branch: effectiveBranch,
            version: String(pkg.version || '2.0.0'),
            commitSha: 'ffffffffffffffffffffffffffffffffffffffff',
            shortSha: 'fffffff',
            commitDate: new Date().toISOString(),
            commitMessage: 'offline test update',
        };
        emit('download', 62, '源码就绪，准备校验…');
    }
    else {
        const chanLabel = effectiveChannel === 'beta' ? `Beta 分支 (${effectiveBranch})` : `正式版分支 (${effectiveBranch})`;
        emit('remote', 18, `连接 GitHub 获取 ${chanLabel} 最新版本信息…`);
        try {
            remoteInfo = await fetchRemoteLatestInfo({ repo: slug, branch: effectiveBranch, fetchImpl });
        }
        catch (errValue) {
            const err = errValue;
            if (err?.code === 'BRANCH_NOT_FOUND') {
                throw new Error(`远端仓库 ${slug} 暂未发布分支「${effectiveBranch}」（当前暂无可用 Beta 尝鲜包，请先推送该分支或切回正式版通道）`);
            }
            throw err;
        }
        if (standalone)
            requireStandaloneVersion(remoteInfo.version);
        emit('download', 25, `正在从 GitHub 下载 ${chanLabel} 最新源码…`, {
            speedBps: 0,
            downloadedBytes: 0,
            totalBytes: 0,
            lastDataAt: Date.now(),
        });
        const dl = await downloadSourceToStaging({
            signal,
            slug,
            branch: effectiveBranch,
            tmpBase,
            baseDir: dstDir,
            baseSha: localBefore.commitSha,
            headSha: remoteInfo.commitSha,
            fetchImpl,
            onDownloadProgress: (dp) => {
                emit('download', dp.percent, dp.detail || '正在从 GitHub 下载最新源码…', {
                    speedBps: dp.speedBps || 0,
                    downloadedBytes: dp.downloadedBytes || 0,
                    totalBytes: dp.totalBytes || 0,
                    lastDataAt: dp.lastDataAt || Date.now(),
                });
            },
        });
        method = dl.method;
        stagingDir = dl.stagingDir;
        removedRelPaths = Array.isArray(dl.removedRelPaths) ? dl.removedRelPaths : [];
        emit('download', 62, method === 'incremental-patch' ? '增量源码同步完成，准备校验…' : '源码下载完成，准备校验…', { speedBps: 0 });
        const gitHead = await readGitHeadMetaAsync(stagingDir);
        if (gitHead?.commitSha) {
            remoteInfo.commitSha = gitHead.commitSha;
            remoteInfo.shortSha = gitHead.commitSha.slice(0, 7);
            remoteInfo.commitDate = gitHead.commitDate || remoteInfo.commitDate;
            remoteInfo.commitMessage = gitHead.commitMessage || remoteInfo.commitMessage;
        }
    }
    signal?.throwIfAborted();
    emit('verify', 68, '校验文件完整性…', { speedBps: 0 });
    if (standalone && !(await isStandalonePackageAsync(stagingDir))) {
        throw new Error('待安装包不是 5.0 独立版，已停止更新');
    }
    await verifyStagedFiles(stagingDir);
    await fs.promises.mkdir(dstDir, { recursive: true });
    const depsUnchanged = await updatePathExists(path.join(dstDir, 'node_modules', '@modelcontextprotocol', 'sdk')) &&
        sameDependencies(path.join(dstDir, 'package.json'), path.join(stagingDir, 'package.json'));
    const prebuiltOfflineMods = Boolean(sourceTarballDir && await updatePathExists(path.join(stagingDir, 'node_modules', '@modelcontextprotocol', 'sdk')));
    if (!depsUnchanged && !prebuiltOfflineMods) {
        emit('deps', 70, '检测到依赖变更，正在预安装并校验依赖…');
        const npmArgs = ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts'];
        const npmRes = process.platform === 'win32'
            ? await runCommandAsync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"npm.cmd ${npmArgs.join(' ')}"`], {
                cwd: stagingDir,
                timeoutMs: 180_000,
                windowsVerbatimArguments: true,
            })
            : await runCommandAsync('npm', npmArgs, {
                cwd: stagingDir,
                timeoutMs: 180_000,
            });
        if (npmRes.status !== 0) {
            throw new Error(`安装更新后的 npm 依赖失败（已中止覆盖生产目录）：${(npmRes.stderr || npmRes.stdout || '').slice(0, 300)}`);
        }
    }
    return { stagingDir, remoteInfo, removedRelPaths, method, depsUnchanged };
}
async function desktopSyncItems(dstDir) {
    const marker = await fs.promises.lstat(path.join(dstDir, SIDECAR_PROFILE)).catch((err) => {
        if (err.code === 'ENOENT')
            return null;
        throw err;
    });
    return marker ? ITEMS_TO_SYNC.filter(desktopEntryAllowed) : ITEMS_TO_SYNC;
}
async function synchronizeFiles({ dstDir }, { stagingDir, removedRelPaths }, rollbackDir, tracker, emit) {
    const items = await desktopSyncItems(dstDir);
    const syncFilter = createRelativeSyncFilter(stagingDir);
    const dstCleanFilter = createRelativeSyncFilter(dstDir);
    for (let idx = 0; idx < items.length; idx += 1) {
        const rel = items[idx];
        const pct = 74 + Math.round(((idx + 1) / Math.max(1, items.length)) * 14);
        emit('sync', pct, `同步目录 (${idx + 1}/${items.length})：${rel}`);
        const srcItem = path.join(stagingDir, rel);
        if (!(await updatePathExists(srcItem)))
            continue;
        await syncTreeTracked(srcItem, path.join(dstDir, rel), rollbackDir, rel, tracker, {
            filter: syncFilter,
            guardRoot: dstDir,
            skipExisting: rel === 'roles',
        });
    }
    // 若全量包或增量包已将历史内置扩展表情迁出 assets/stickers/，自动纳入带回滚备份的清理清单（仅限插件代码目录）
    const effectiveRemovedRels = new Set(removedRelPaths);
    if (await updatePathExists(path.join(stagingDir, 'assets', 'stickers'))) {
        for (const retiredPack of ['gemini-neko', 'gemini-flash']) {
            if (await updatePathExists(path.join(stagingDir, 'assets', 'stickers', retiredPack)))
                continue;
            const oldPackDir = path.join(dstDir, 'assets', 'stickers', retiredPack);
            if (!(await updatePathExists(oldPackDir)) || findReparsePointInPath(dstDir, oldPackDir))
                continue;
            try {
                if (!(await fs.promises.lstat(oldPackDir)).isDirectory())
                    continue;
                for (const ent of await fs.promises.readdir(oldPackDir, { withFileTypes: true })) {
                    if (ent.isFile())
                        effectiveRemovedRels.add(`assets/stickers/${retiredPack}/${ent.name}`);
                }
            }
            catch (cause) {
                fallbackChannel.publish('self-updater:lookup:performOnlineUpdate.lstatSync', cause);
            }
        }
    }
    for (const rmRel of effectiveRemovedRels) {
        if (!isSafeSyncRelativePath(rmRel) || rmRel.startsWith('roles/'))
            continue;
        const dstItem = path.join(dstDir, ...rmRel.split('/'));
        const reparseHit = findReparsePointInPath(dstDir, dstItem);
        if (reparseHit) {
            recordProtectedSkip(tracker, rmRel, reparseHit, 'sync');
            continue;
        }
        let st = null;
        try {
            st = await fs.promises.lstat(dstItem);
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:lookup:performOnlineUpdate.lstatSync', cause);
        }
        if (!st)
            continue;
        if (st.isSymbolicLink()) {
            recordProtectedSkip(tracker, rmRel, { path: dstItem, reason: 'symlink_or_junction' }, 'sync');
            continue;
        }
        if (st.isFile() && dstCleanFilter(dstItem)) {
            const bakPath = path.join(rollbackDir, rmRel);
            await fs.promises.mkdir(path.dirname(bakPath), { recursive: true });
            await fs.promises.copyFile(dstItem, bakPath, fs.constants.COPYFILE_EXCL);
            if (findReparsePointInPath(dstDir, dstItem))
                throw Error('清理路径已变化');
            tracker.overwritten.push({ rel: rmRel, dstPath: dstItem, bakPath });
            await fs.promises.rm(dstItem, { force: true });
            try {
                const parentDir = path.dirname(dstItem);
                await fs.promises.rmdir(parentDir);
            }
            catch (cause) {
                if (cause.code !== 'ENOTEMPTY')
                    fallbackChannel.publish('self-updater:cleanup:performOnlineUpdate.rmdir', cause);
            }
        }
    }
}
async function restoreDependencies(swap, dst, saved) {
    if (swap.moved && !(await updatePathExists(saved)))
        throw Error('缺少原依赖备份');
    const current = await fs.promises.lstat(dst).catch((err) => {
        if (err.code !== 'ENOENT')
            throw err;
        return null;
    });
    // A callback or external installer may have replaced node_modules. Never
    // recursively remove a directory unless this transaction installed it.
    if (current) {
        if (current.dev !== swap.installed?.dev || current.ino !== swap.installed.ino)
            throw Error('依赖目录已在更新期间被其他程序替换');
        await fs.promises.rm(dst, { recursive: true, force: true, maxRetries: 2, retryDelay: 30 });
    }
    if (swap.moved)
        await fs.promises.rename(saved, dst);
}
async function replaceDependencies({ dstDir }, { stagingDir, depsUnchanged }, dstMods, backupMods, backup, _depsBackupTestHook, emit) {
    if (!depsUnchanged) {
        emit('deps', 89, '同步更新后的依赖目录…');
        const stageMods = path.join(stagingDir, 'node_modules');
        if (await updatePathExists(stageMods)) {
            if (await updatePathExists(dstMods)) {
                try {
                    if (typeof _depsBackupTestHook === 'function') {
                        await _depsBackupTestHook({ dstMods, backupMods });
                    }
                    await fs.promises.rename(dstMods, backupMods);
                    backup.moved = true;
                }
                catch (backupErrValue) {
                    const backupErr = backupErrValue;
                    throw new Error(`备份旧版 node_modules 失败（已中止替换依赖并保留原依赖目录）：${backupErr?.message ?? backupErr}`);
                }
            }
            const incoming = await fs.promises.lstat(stageMods);
            try {
                await fs.promises.rename(stageMods, dstMods);
                backup.installed = incoming;
            }
            catch {
                const npmArgs = [
                    'install',
                    '--omit=dev',
                    '--no-audit',
                    '--no-fund',
                    '--prefer-offline',
                    '--ignore-scripts',
                ];
                const npmRes2 = process.platform === 'win32'
                    ? await runCommandAsync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"npm.cmd ${npmArgs.join(' ')}"`], {
                        cwd: dstDir,
                        timeoutMs: 180_000,
                        windowsVerbatimArguments: true,
                    })
                    : await runCommandAsync('npm', npmArgs, { cwd: dstDir, timeoutMs: 180_000 });
                backup.installed = await fs.promises.lstat(dstMods).catch((err) => {
                    if (err.code !== 'ENOENT')
                        throw err;
                    return null;
                });
                if (npmRes2.status !== 0) {
                    throw new Error(`同步 npm 依赖到生产目录失败：${(npmRes2.stderr || npmRes2.stdout || '').slice(0, 300)}`);
                }
            }
        }
    }
}
async function finalizeRelease({ effectiveChannel, effectiveBranch, safeBetaBranch, slug, dstDir, localBefore }, { remoteInfo, method }, rollbackDir, tracker) {
    let finalVersion = remoteInfo.version || localBefore.version || '2.0.0';
    try {
        const newPkg = JSON.parse(await fs.promises.readFile(path.join(dstDir, 'package.json'), 'utf8'));
        if (newPkg?.version)
            finalVersion = String(newPkg.version);
    }
    catch (cause) {
        fallbackChannel.publish('self-updater:lookup:performOnlineUpdate.parse', cause);
    }
    const finalChannel = inferUpdateChannel({
        channel: effectiveChannel,
        branch: effectiveBranch,
        version: finalVersion,
        betaBranch: safeBetaBranch,
    });
    const metaPayload = {
        version: finalVersion,
        channel: finalChannel,
        commitSha: remoteInfo.commitSha,
        commitDate: remoteInfo.commitDate,
        commitMessage: remoteInfo.commitMessage,
        installedAt: new Date().toISOString(),
        repo: slug,
        branch: effectiveBranch,
        method,
    };
    await publishTrackedFile(path.join(dstDir, INSTALL_META_FILE), Buffer.from(`${JSON.stringify(metaPayload, null, 2)}\n`, 'utf8'), rollbackDir, INSTALL_META_FILE, tracker, dstDir);
    await verifyStagedFiles(dstDir);
}
/**
 * 执行一键在线无损更新：
 * 异步拉取最新源码 -> 校验完整性 -> 按需异步补装新增依赖 -> 安全覆盖已安装插件目录 -> 写入 .install-meta.json
 */
export async function performOnlineUpdate(options = {}) {
    const { onProgress = null, _beforeFinalizeTestHook = null, _depsBackupTestHook = null, _rollbackInjectTestHook = null, } = options;
    const emit = (stage, percent, detail, extra = {}) => {
        try {
            onProgress?.({ stage, percent, detail, ...extra, at: Date.now() });
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:fallback:emit.onProgress', cause);
        }
    };
    options.signal?.throwIfAborted();
    const target = await prepareUpdate(options, emit);
    const { tmpBase, dstDir, localBefore } = target;
    let keepRollbackMaterial = false;
    let selfUpdateLockPath = '';
    try {
        const staged = await stageRelease(target, options, emit);
        const { stagingDir, remoteInfo, method, depsUnchanged } = staged;
        const rollbackDir = path.join(tmpBase, 'rollback');
        await fs.promises.mkdir(rollbackDir, { recursive: true });
        const tracker = {
            overwritten: [],
            createdFiles: [],
            createdDirs: [],
            skippedProtected: [],
        };
        const dstMods = path.join(dstDir, 'node_modules');
        const backupMods = path.join(dstDir, `.node_modules.rollback-${process.pid}-${Date.now()}`);
        const backup = { moved: false };
        options.signal?.throwIfAborted();
        selfUpdateLockPath = acquireSelfUpdateLock(dstDir, {
            version: remoteInfo?.version || '',
            commitSha: remoteInfo?.commitSha || '',
        });
        try {
            await synchronizeFiles(target, staged, rollbackDir, tracker, emit);
            await replaceDependencies(target, staged, dstMods, backupMods, backup, _depsBackupTestHook, emit);
            emit('finalize', 92, '写入版本元信息并复核完整性…');
            if (typeof _beforeFinalizeTestHook === 'function') {
                await _beforeFinalizeTestHook({ dstDir, stagingDir });
            }
            options.signal?.throwIfAborted();
            await finalizeRelease(target, staged, rollbackDir, tracker);
            if (backup.moved) {
                try {
                    await fs.promises.rm(backupMods, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
                }
                catch (cause) {
                    fallbackChannel.publish('self-updater:cleanup:performOnlineUpdate.rmSync', cause);
                }
            }
        }
        catch (applyErrValue) {
            const applyErr = applyErrValue;
            const rollbackErrors = await rollbackTrackedFiles(tracker, dstDir, rollbackDir, _rollbackInjectTestHook);
            if (backup.moved || backup.installed) {
                try {
                    await restoreDependencies(backup, dstMods, backupMods);
                }
                catch (modsRbErrValue) {
                    const modsRbErr = modsRbErrValue;
                    rollbackErrors.push(`node_modules: ${modsRbErr?.message ?? modsRbErr}`);
                }
            }
            if (tracker.skippedProtected.length > 0) {
                applyErr.skippedProtected = [...tracker.skippedProtected];
            }
            if (rollbackErrors.length > 0) {
                keepRollbackMaterial = true;
                const wrapped = new Error(`${applyErr?.message ?? applyErr}；回滚未完全成功（恢复材料已保留在 ${rollbackDir}${backup.moved ? ` 与 ${backupMods}` : ''}）：${rollbackErrors.join('；')}`);
                if (tracker.skippedProtected.length > 0)
                    wrapped.skippedProtected = [...tracker.skippedProtected];
                throw wrapped;
            }
            throw applyErr;
        }
        return {
            ok: true,
            updated: localBefore.commitSha.toLowerCase() !== remoteInfo.commitSha.toLowerCase(),
            method,
            depsReinstalled: !depsUnchanged,
            targetDir: dstDir,
            previous: localBefore,
            current: await getLocalVersionInfoAsync(dstDir, { force: true }),
            skippedProtected: [...tracker.skippedProtected],
        };
    }
    finally {
        if (selfUpdateLockPath) {
            releaseSelfUpdateLock(dstDir);
        }
        if (!keepRollbackMaterial) {
            try {
                await fs.promises.rm(tmpBase, { recursive: true, force: true });
            }
            catch (cause) {
                fallbackChannel.publish('self-updater:cleanup:performOnlineUpdate.rmSync', cause);
            }
        }
    }
}
export { CONSOLE_MCP_SERVER_NAME, PENDING_CONSOLE_MCP_REFRESH_REL, LAST_SYNCED_CONSOLE_MCP_REL, markPendingConsoleMcpRefresh, } from './v5/update-console.js';
import * as consoleUpdates from './v5/update-console.js';
const onebot = { serverName: 'agy-hakimipara_onebot' };
export function refreshConsoleMcpServer(options = {}) {
    return consoleUpdates.refreshConsoleMcpServer(options, onebot);
}
export function consumePendingConsoleMcpRefresh(options = {}) {
    return consoleUpdates.consumePendingConsoleMcpRefresh(options, onebot);
}
