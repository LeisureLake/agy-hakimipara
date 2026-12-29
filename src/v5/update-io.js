import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fallbackChannel, compareVersions, } from './update-base.js';
import { verifyPluginRuntimeFiles } from '../install-manifest.js';
import { applySystemProxyToEnv } from '../system-proxy.js';
import { spawn } from 'node:child_process';
export function assertSufficientDiskSpace(targetDir, minFreeMb = 150) {
    if (typeof fs.statfsSync !== 'function')
        return;
    try {
        fs.mkdirSync(targetDir, { recursive: true });
        const st = fs.statfsSync(targetDir);
        const freeBytes = Number(st.bavail) * Number(st.bsize);
        if (Number.isFinite(freeBytes) && freeBytes > 0 && freeBytes < minFreeMb * 1024 * 1024) {
            throw new Error(`目标磁盘可用空间不足 ${minFreeMb}MB（当前仅剩 ${(freeBytes / 1024 / 1024).toFixed(1)}MB），已中止在线更新`);
        }
    }
    catch (errValue) {
        const err = errValue;
        if (String(err?.message || '').includes('可用空间不足'))
            throw err;
    }
}
export function verifyStagingIntegrity(stagingDir) {
    let stagingVer = '0.0.0';
    try {
        const rawPkg = JSON.parse(fs.readFileSync(path.join(stagingDir, 'package.json'), 'utf8'));
        stagingVer = String(rawPkg?.version || '0.0.0');
    }
    catch (cause) {
        fallbackChannel.publish('self-updater:lookup:verifyStagingIntegrity.parse', cause);
    }
    // v4.5.0+ 正式/Beta 完整包（或包含 public/partials 模块化骨架的目录）执行全量 120+ 运行期模块严格校验；
    // 早期版本号（如离线回滚单测构建的 1.x / 2.x / 3.x 最小虚拟目录）回退校验最小核心入口集合。
    const requireFull = compareVersions(stagingVer, '4.5.0') >= 0 || fs.existsSync(path.join(stagingDir, 'public', 'partials'));
    verifyPluginRuntimeFiles(stagingDir, {
        requireFull,
        includeDeps: false,
        errorPrefix: '下载的更新包不完整',
    });
}
export function sameDependencies(oldPkgPath, newPkgPath) {
    try {
        const a = JSON.parse(fs.readFileSync(oldPkgPath, 'utf8'))?.dependencies || {};
        const b = JSON.parse(fs.readFileSync(newPkgPath, 'utf8'))?.dependencies || {};
        const keysA = Object.keys(a).sort();
        const keysB = Object.keys(b).sort();
        if (keysA.length !== keysB.length)
            return false;
        for (let i = 0; i < keysA.length; i += 1) {
            if (keysA[i] !== keysB[i] || String(a[keysA[i]]) !== String(b[keysB[i]]))
                return false;
        }
        return true;
    }
    catch {
        return false;
    }
}
/**
 * 按 POSIX.1-2001 标准在字节级解析 PAX 扩展头（避免中文/Emoji 多字节字符按字符数切片错位）
 */
function isReparsePathSegmentSync(curPath, expectedRealPath = null) {
    let st = null;
    try {
        st = fs.lstatSync(curPath);
    }
    catch (errValue) {
        const err = errValue;
        if (err?.code === 'ENOENT')
            return { exists: false, blocked: false };
        return { exists: true, blocked: true, reason: 'lstat_error' };
    }
    if (st.isSymbolicLink()) {
        return { exists: true, blocked: true, reason: 'symlink_or_junction' };
    }
    if (process.platform === 'win32') {
        try {
            const actualReal = path.resolve(fs.realpathSync.native(curPath)).toLowerCase();
            const expected = path.resolve(expectedRealPath || curPath).toLowerCase();
            if (actualReal !== expected) {
                return { exists: true, blocked: true, reason: 'reparse_point' };
            }
        }
        catch {
            // lstat 成功但 realpath 失败：悬空 junction / 无效重解析点，禁止穿越写入
            return { exists: true, blocked: true, reason: 'dangling_reparse_point' };
        }
    }
    return { exists: true, blocked: false };
}
export function findReparsePointInPath(rootDir, targetPath, target) {
    const absRoot = path.resolve(rootDir);
    const absTarget = path.resolve(targetPath);
    const rel = path.relative(absRoot, absTarget);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        return { blocked: true, path: absTarget, reason: 'outside_root' };
    }
    let rootReal = absRoot;
    if (process.platform === 'win32') {
        try {
            const rootLstat = fs.lstatSync(absRoot, { throwIfNoEntry: false });
            if (rootLstat) {
                if (rootLstat.isSymbolicLink()) {
                    return { blocked: true, path: absRoot, reason: 'root_symlink_or_junction' };
                }
                rootReal = path.resolve(fs.realpathSync.native(absRoot));
            }
        }
        catch {
            return { blocked: true, path: absRoot, reason: 'root_reparse_error' };
        }
    }
    const segments = rel ? rel.split(/[\\/]+/).filter(Boolean) : [];
    let cur = absRoot;
    let expectedReal = rootReal;
    for (const seg of segments) {
        cur = path.join(cur, seg);
        expectedReal = path.join(expectedReal, seg);
        const check = isReparsePathSegmentSync(cur, expectedReal);
        if (target)
            target.exists = check.exists;
        if (!check.exists)
            break;
        if (check.blocked) {
            return { blocked: true, path: cur, reason: check.reason };
        }
    }
    return null;
}
// Only for private, unpublished update trees. Live destination writes use tracked rollback.
export async function copyToStage(src, dst, root, filter) {
    if (findReparsePointInPath(root, dst))
        throw new Error('Invalid staging destination');
    await fs.promises.cp(src, dst, {
        recursive: true,
        force: false,
        errorOnExist: true,
        async filter(from, to) {
            if (filter && !filter(from))
                return false;
            const stat = await fs.promises.lstat(from);
            if (!stat.isFile() && !stat.isDirectory())
                return false;
            if (stat.isDirectory() && findReparsePointInPath(root, to))
                throw new Error('Invalid staging directory');
            return true;
        },
    });
}
/**
 * 纯 JS 递归文件/目录复制器（基于内容比对跳写 + 临时文件原子替换）。
 * 1. 内容完全一致的文件直接跳过，不触碰句柄与 mtime，防止无故触发客户端目录监听卸载插件；
 * 2. 变更文件先写入临时文件再 renameSync 原子替换，彻底避免半写瞬间及 Node v24 fs.cpSync 中文/并发崩溃；
 * 3. 逐级检测符号链接与 Windows junction / reparse point，绝不穿越写入外部位置。
 */
export function copyTreeSafeSync(src, dst, { filter, guardRoot = '', skipExisting = false } = {}) {
    if (typeof filter === 'function' && !filter(src))
        return;
    const st = fs.lstatSync(src);
    if (st.isSymbolicLink())
        return;
    const rootForGuard = guardRoot || dst;
    if (findReparsePointInPath(rootForGuard, dst))
        return;
    let dstLstat = null;
    try {
        dstLstat = fs.lstatSync(dst);
    }
    catch (cause) {
        fallbackChannel.publish('self-updater:lookup:copyTreeSafeSync.lstatSync', cause);
    }
    if (dstLstat?.isSymbolicLink())
        return;
    if (st.isDirectory()) {
        fs.mkdirSync(dst, { recursive: true });
        for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
            const childSrc = path.join(src, entry.name);
            if (typeof filter === 'function' && !filter(childSrc))
                continue;
            const childDst = path.join(dst, entry.name);
            copyTreeSafeSync(childSrc, childDst, { filter, guardRoot: rootForGuard, skipExisting });
        }
        return;
    }
    if (st.isFile()) {
        if (skipExisting && dstLstat && dstLstat.isFile())
            return;
        const srcBuf = fs.readFileSync(src);
        if (dstLstat && dstLstat.isFile() && dstLstat.size === srcBuf.length) {
            const dstBuf = fs.readFileSync(dst);
            if (Buffer.compare(dstBuf, srcBuf) === 0)
                return;
        }
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        const tmpPath = `${dst}.upd-${process.pid}-${Date.now()}.tmp`;
        try {
            fs.writeFileSync(tmpPath, srcBuf);
            fs.renameSync(tmpPath, dst);
        }
        catch {
            try {
                fs.rmSync(tmpPath, { force: true });
            }
            catch (cause) {
                fallbackChannel.publish('self-updater:cleanup:copyTreeSafeSync.rmSync', cause);
            }
            fs.copyFileSync(src, dst);
        }
    }
}
export function recordProtectedSkip(tracker, relPosix, hit, phase = 'sync') {
    if (!tracker || !hit)
        return;
    if (!Array.isArray(tracker.skippedProtected))
        tracker.skippedProtected = [];
    const item = { path: hit.path, rel: relPosix, reason: hit.reason, phase };
    if (!tracker.skippedProtected.some((x) => x.path === item.path && x.rel === item.rel && x.phase === item.phase)) {
        tracker.skippedProtected.push(item);
    }
}
async function inspectFile(file) {
    return fs.promises.lstat(file).catch((cause) => {
        if (cause.code !== 'ENOENT')
            throw cause;
        return null;
    });
}
// Work on the destination volume. A failed rename must leave the live file
// intact. Never fall back to truncating it, or remove a stage we didn't create.
async function publishFile(target, root, phase, source, expected) {
    const tmp = `${target}.${phase}-${randomUUID()}.tmp`;
    let owned = false;
    try {
        if (findReparsePointInPath(root, target))
            throw Error('更新路径已变化');
        if (typeof source === 'string') {
            await fs.promises.copyFile(source, tmp, fs.constants.COPYFILE_EXCL);
            owned = true;
        }
        else {
            const fd = await fs.promises.open(tmp, 'wx');
            owned = true;
            try {
                await fd.writeFile(source);
            }
            finally {
                await fd.close();
            }
        }
        const current = await inspectFile(target);
        if (findReparsePointInPath(root, target) || !sameRevision(expected, current))
            throw Error('目标在更新期间已被修改');
        await fs.promises.rename(tmp, target);
        owned = false;
    }
    finally {
        if (owned && !findReparsePointInPath(root, tmp)) {
            await fs.promises.rm(tmp, { force: true }).catch(cause => {
                fallbackChannel.publish('self-updater:cleanup:publishFile', cause);
            });
        }
    }
}
function sameRevision(expected, current) {
    if (!current || !expected)
        return expected === current;
    return expected.ino === current.ino && expected.dev === current.dev &&
        expected.ctimeMs === current.ctimeMs && expected.size === current.size;
}
export async function publishTrackedFile(dstPath, data, rollbackRoot, rel, tracker, guardRoot, original) {
    const hit = findReparsePointInPath(guardRoot, dstPath);
    if (hit) {
        recordProtectedSkip(tracker, rel, hit, 'sync');
        return;
    }
    const current = original === undefined ? await inspectFile(dstPath) : original;
    const bakPath = path.join(rollbackRoot, rel);
    if (current) {
        if (!current.isFile())
            throw Error('更新目标不是普通文件');
        await fs.promises.mkdir(path.dirname(bakPath), { recursive: true });
        if (findReparsePointInPath(guardRoot, dstPath))
            throw Error('备份路径已变化');
        await fs.promises.copyFile(dstPath, bakPath, fs.constants.COPYFILE_EXCL);
    }
    await publishFile(dstPath, guardRoot, 'upd', data, current);
    if (current)
        tracker.overwritten.push({ rel, dstPath, bakPath });
    else
        tracker.createdFiles.push(dstPath);
}
export async function syncTreeTracked(src, dst, rollbackRoot, rel, tracker, options) {
    if (options.filter && !options.filter(src))
        return;
    const source = await fs.promises.lstat(src);
    if (source.isSymbolicLink())
        return;
    const root = options.guardRoot || dst;
    const hit = findReparsePointInPath(root, dst);
    if (hit) {
        recordProtectedSkip(tracker, rel, hit, 'sync');
        return;
    }
    const current = await inspectFile(dst);
    if (source.isDirectory()) {
        if (!current) {
            await fs.promises.mkdir(dst);
            tracker.createdDirs.push(dst);
        }
        for (const name of await fs.promises.readdir(src)) {
            await syncTreeTracked(path.join(src, name), path.join(dst, name), rollbackRoot, `${rel}/${name}`, tracker, options);
        }
        return;
    }
    if (!source.isFile())
        return;
    if (options.skipExisting && current?.isFile()) {
        recordProtectedSkip(tracker, rel, { path: dst, reason: 'preserve_existing_user_file' }, 'sync');
        return;
    }
    const data = await fs.promises.readFile(src);
    if (current?.isFile() && current.size === data.length && data.equals(await fs.promises.readFile(dst)))
        return;
    await publishTrackedFile(dst, data, rollbackRoot, rel, tracker, root, current);
}
export function runCommandAsync(cmd, args, { cwd, timeoutMs = 90_000, idleTimeoutMs = 0, windowsVerbatimArguments = false, onStderr = null, } = {}) {
    return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let settled = false;
        let deadlineExpired = false;
        let idleStopRequested = false;
        let idleTimer = null;
        const childEnv = { ...process.env };
        applySystemProxyToEnv(childEnv, { includeNodeUseEnvProxy: false });
        const child = spawn(cmd, args, {
            cwd,
            env: childEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            windowsVerbatimArguments,
        });
        const killChildTree = () => {
            try {
                if (process.platform === 'win32' && child.pid) {
                    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
                        stdio: 'ignore',
                        windowsHide: true,
                    }).unref();
                }
                else {
                    child.kill('SIGKILL');
                }
            }
            catch (cause) {
                fallbackChannel.publish('self-updater:cleanup:killChildTree.unref', cause);
            }
        };
        const armIdleTimer = () => {
            if (!(idleTimeoutMs > 0) || settled || deadlineExpired || idleStopRequested)
                return;
            if (child.exitCode !== null || child.signalCode !== null)
                return;
            if (idleTimer)
                clearTimeout(idleTimer);
            // When the event loop is busy, stdout, stderr or exit can already be
            // queued in the OS before the timeout callback gets a chance to run.
            // Let the poll phase drain first. New output invalidates this deadline.
            const deadline = setTimeout(() => {
                setImmediate(() => {
                    if (idleTimer !== deadline || settled || deadlineExpired || idleStopRequested)
                        return;
                    if (child.exitCode !== null || child.signalCode !== null)
                        return;
                    idleStopRequested = true;
                    killChildTree();
                });
            }, idleTimeoutMs);
            idleTimer = deadline;
            deadline.unref();
        };
        const finish = (status, error = null) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            if (idleTimer)
                clearTimeout(idleTimer);
            // Windows taskkill is asynchronous. A successful exit can win the race
            // with the idle stop while the parent is still draining buffered output.
            // The absolute deadline also covers inherited pipes and remains binding.
            const idleTimedOut = idleStopRequested && (status !== 0 || error !== null);
            const timedOut = deadlineExpired || idleTimedOut;
            resolve({ status, stdout, stderr, timedOut, idleTimedOut, error });
        };
        const timer = setTimeout(() => {
            if (settled)
                return;
            deadlineExpired = true;
            if (child.exitCode === null && child.signalCode === null)
                killChildTree();
            else {
                // An inherited pipe must not keep us waiting for a child that has exited.
                child.stdout.destroy();
                child.stderr.destroy();
            }
        }, timeoutMs);
        timer.unref();
        child.once('spawn', armIdleTimer);
        child.once('exit', () => {
            if (idleTimer)
                clearTimeout(idleTimer);
            idleTimer = null;
        });
        child.stdout?.on('data', (chunk) => {
            armIdleTimer();
            if (stdout.length < 65536)
                stdout += chunk.toString('utf8');
        });
        child.stderr?.on('data', (chunk) => {
            armIdleTimer();
            const text = chunk.toString('utf8');
            if (stderr.length < 65536)
                stderr += text;
            if (typeof onStderr === 'function') {
                try {
                    onStderr(text);
                }
                catch (cause) {
                    fallbackChannel.publish('self-updater:fallback:runCommandAsync.onStderr', cause);
                }
            }
        });
        child.on('error', (err) => finish(null, err));
        child.on('close', (code) => finish(code));
    });
}
export async function rollbackTrackedFiles(tracker, dstDir, rollbackDir, _rollbackInjectTestHook) {
    const rollbackErrors = [];
    async function removeCreated(paths, kind) {
        const directory = kind === 'createdDir';
        for (const dstItem of [...paths].reverse()) {
            const rel = path.relative(dstDir, dstItem).replace(/\\/g, '/');
            try {
                if (typeof _rollbackInjectTestHook === 'function') {
                    await _rollbackInjectTestHook({ rel, dstItem, bakItem: rollbackDir, kind });
                }
                const hit = findReparsePointInPath(dstDir, dstItem);
                if (hit) {
                    recordProtectedSkip(tracker, rel, hit, 'rollback');
                    continue;
                }
                const stat = await fs.promises.lstat(dstItem);
                if (stat.isSymbolicLink() || stat.isDirectory() !== directory)
                    continue;
                if (!directory) {
                    await fs.promises.rm(dstItem, { force: true, maxRetries: 2, retryDelay: 30 });
                }
                else {
                    // rmdir is atomic and refuses non-empty directories. Do not enumerate unrelated files.
                    await fs.promises.rmdir(dstItem).catch((error) => {
                        if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST')
                            throw error;
                    });
                }
            }
            catch (cause) {
                const err = cause;
                if (err?.code !== 'ENOENT') {
                    const label = directory ? '清理新建目录' : '清理新建文件';
                    rollbackErrors.push(`${label} ${rel || dstItem}: ${err?.message ?? err}`);
                }
            }
        }
    }
    await removeCreated(tracker.createdFiles, 'createdFile');
    await removeCreated(tracker.createdDirs, 'createdDir');
    for (const item of tracker.overwritten) {
        try {
            if (typeof _rollbackInjectTestHook === 'function') {
                await _rollbackInjectTestHook({
                    rel: item.rel,
                    dstItem: item.dstPath,
                    bakItem: item.bakPath,
                });
            }
            const rbHit = findReparsePointInPath(dstDir, item.dstPath);
            if (rbHit) {
                recordProtectedSkip(tracker, item.rel, rbHit, 'rollback');
                continue;
            }
            const backup = await inspectFile(item.bakPath);
            if (!backup?.isFile() || findReparsePointInPath(rollbackDir, item.bakPath)) {
                rollbackErrors.push(`缺少回滚备份文件 ${item.rel}`);
                continue;
            }
            await fs.promises.mkdir(path.dirname(item.dstPath), { recursive: true });
            const current = await inspectFile(item.dstPath);
            await publishFile(item.dstPath, dstDir, 'rb', item.bakPath, current);
        }
        catch (rbErrValue) {
            const rbErr = rbErrValue;
            rollbackErrors.push(`${item.rel}: ${rbErr?.message ?? rbErr}`);
        }
    }
    return rollbackErrors;
}
