import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { REQUIRED_RUNTIME_FILES, ITEMS_TO_SYNC as MANIFEST_ITEMS_TO_SYNC, MINIMAL_CORE_VERIFY_FILES, } from '../install-manifest.js';
import { CODE_ROOT } from '../runtime-paths.js';
import { execFile, execFileSync } from 'node:child_process';
import { proxyAwareFetch } from '../system-proxy.js';
export { fallbackChannel };
export const DEFAULT_GITHUB_REPO = 'LeisureLake/agy-hakimipara';
export const DEFAULT_BRANCH = 'main';
export const DEFAULT_BETA_BRANCH = 'beta';
export const UPDATE_CHANNELS = ['stable', 'beta'];
export const INSTALL_META_FILE = '.install-meta.json';
export const SELF_UPDATE_LOCK_FILE = '.self-update.lock';
function isPidAliveBestEffort(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 0)
        return false;
    try {
        process.kill(n, 0);
        return true;
    }
    catch (errValue) {
        const err = errValue;
        return err?.code !== 'ESRCH';
    }
}
function isValidGithubRepoSlug(slug = '') {
    const s = String(slug ?? '').trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s))
        return false;
    const [owner, name] = s.split('/');
    if (!owner || !name || owner === '.' || owner === '..' || name === '.' || name === '..')
        return false;
    return true;
}
export function createRelativeSyncFilter(baseRoot) {
    const resolvedBase = path.resolve(baseRoot);
    return (p) => {
        const strP = String(p || '');
        if (strP.endsWith('.tmp') || strP.endsWith('.bak'))
            return false;
        const rel = path.relative(resolvedBase, path.resolve(strP));
        if (!rel || rel.startsWith('..'))
            return true;
        return !rel.split(/[\\/]+/).includes('node_modules');
    };
}
export function acquireSelfUpdateLock(dstDir, meta = {}) {
    if (!dstDir)
        return '';
    fs.mkdirSync(dstDir, { recursive: true });
    const lockPath = path.join(dstDir, SELF_UPDATE_LOCK_FILE);
    const payloadStr = `${JSON.stringify({
        pid: process.pid,
        startedAt: Date.now(),
        version: String(meta?.version || ''),
        commitSha: String(meta?.commitSha || ''),
    })}\n`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            fs.writeFileSync(lockPath, payloadStr, { encoding: 'utf8', flag: 'wx' });
            return lockPath;
        }
        catch (errValue) {
            const err = errValue;
            if (err?.code !== 'EEXIST') {
                throw new Error(`无法创建热更新排他锁 (${lockPath}): ${err?.message ?? err}`);
            }
            // A partial lock may be another process still writing. Reclaim only a
            // well-formed lock whose owner is verifiably gone, regardless of age.
            let prev;
            try {
                prev = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
            }
            catch {
                throw Error('热更新锁尚未写完或不可读取，已停止本次更新');
            }
            const pid = Number(prev?.pid);
            if (!Number.isSafeInteger(pid) || pid < 1 || pid > 2147483647)
                throw Error('热更新锁内容异常');
            if (isPidAliveBestEffort(pid))
                throw Error(`检测到另一进程 (PID ${pid}) 正在执行热更新，请稍后再试。`);
            if (attempt !== 0)
                break;
            try {
                fs.rmSync(lockPath, { force: true });
            }
            catch (rmErrValue) {
                const rmErr = rmErrValue;
                throw new Error(`无法清理过期热更新锁 (${lockPath}): ${rmErr?.message ?? rmErr}`);
            }
        }
    }
    throw new Error(`检测到并发热更新锁竞争 (${lockPath})，请稍后再试。`);
}
export function releaseSelfUpdateLock(dstDir) {
    if (!dstDir)
        return;
    const lockPath = path.join(dstDir, SELF_UPDATE_LOCK_FILE);
    try {
        const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (Number(cur?.pid) !== process.pid)
            return;
    }
    catch (cause) {
        if (cause.code !== 'ENOENT')
            fallbackChannel.publish('self-updater:lookup:releaseSelfUpdateLock.parse', cause);
        return;
    }
    try {
        fs.rmSync(lockPath, { force: true });
    }
    catch (cause) {
        fallbackChannel.publish('self-updater:cleanup:releaseSelfUpdateLock.rmSync', cause);
    }
}
/** 校验合法且安全的 Git 分支名（拦截命令选项注入、路径穿越与空控制符） */
export function isSafeGitBranchName(branch = '') {
    const s = String(branch ?? '').trim();
    if (!s || s.length > 80)
        return false;
    if (!/^[A-Za-z0-9._/-]+$/.test(s))
        return false;
    if (s.startsWith('-') || s.startsWith('/') || s.startsWith('.'))
        return false;
    if (s.endsWith('/') || s.endsWith('.') || s.endsWith('.lock'))
        return false;
    if (s.includes('..') || s.includes('//'))
        return false;
    return true;
}
/** 归一化更新通道标识（仅允许 'stable' | 'beta'） */
export function normalizeUpdateChannel(raw = '', fallback = 'stable') {
    const s = String(raw ?? '')
        .trim()
        .toLowerCase();
    if (s === 'beta')
        return 'beta';
    if (s === 'stable')
        return 'stable';
    return fallback === 'beta' ? 'beta' : 'stable';
}
/** 根据显式通道、分支名或预发布版本号推断所属通道 */
export function inferUpdateChannel({ channel = '', branch = '', version = '', betaBranch = DEFAULT_BETA_BRANCH, } = {}) {
    const rawCh = String(channel ?? '')
        .trim()
        .toLowerCase();
    if (rawCh === 'beta' || rawCh === 'stable')
        return rawCh;
    const b = String(branch ?? '')
        .trim()
        .toLowerCase();
    const betaB = String(betaBranch || DEFAULT_BETA_BRANCH)
        .trim()
        .toLowerCase();
    if (b) {
        if (b === betaB || /^beta(?:$|[-/_])/i.test(b))
            return 'beta';
        if (b === 'main' || b === 'master')
            return 'stable';
    }
    if (/-(?:beta|alpha|rc|preview|canary|next)(?:$|[.-])/i.test(String(version ?? '').trim())) {
        return 'beta';
    }
    return 'stable';
}
/** 归一化 config.updater 配置（兼容旧版仅配 branch='beta' 的写法） */
export function normalizeUpdaterConfig(raw = {}) {
    const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const rawChannel = String(obj.channel ?? '')
        .trim()
        .toLowerCase();
    const rawBranch = String(obj.branch ?? '').trim();
    const rawBetaBranch = String(obj.betaBranch ?? '').trim();
    const cleanRepo = String(obj.repo ?? '')
        .trim()
        .replace(/^https?:\/\/github\.com\//i, '')
        .replace(/\.git$/i, '')
        .replace(/^\/+|\/+$/g, '');
    const repo = isValidGithubRepoSlug(cleanRepo) ? cleanRepo : '';
    let channel = 'stable';
    let branch = isSafeGitBranchName(rawBranch) ? rawBranch : DEFAULT_BRANCH;
    let betaBranch = isSafeGitBranchName(rawBetaBranch) ? rawBetaBranch : DEFAULT_BETA_BRANCH;
    if (typeof obj.betaEnabled === 'boolean') {
        channel = obj.betaEnabled ? 'beta' : 'stable';
        if (rawBranch && /^beta(?:$|[-/_])/i.test(rawBranch) && isSafeGitBranchName(rawBranch)) {
            if (!rawBetaBranch)
                betaBranch = rawBranch;
            branch = DEFAULT_BRANCH;
        }
    }
    else if (rawChannel === 'beta' || rawChannel === 'stable') {
        channel = rawChannel;
    }
    else if (rawBranch && /^beta(?:$|[-/_])/i.test(rawBranch) && isSafeGitBranchName(rawBranch)) {
        channel = 'beta';
        betaBranch = rawBranch;
        branch = DEFAULT_BRANCH;
    }
    return {
        betaEnabled: channel === 'beta',
        channel,
        branch,
        betaBranch,
        repo,
        notifyOwnerQQ: obj.notifyOwnerQQ === true,
    };
}
/** 解析本次检查或升级的目标通道与 Git 分支 */
export function resolveUpdaterTarget(updaterCfg = {}, overrides = {}) {
    const norm = normalizeUpdaterConfig(updaterCfg);
    const ov = overrides && typeof overrides === 'object' ? overrides : {};
    const ovChannel = typeof ov.betaEnabled === 'boolean'
        ? ov.betaEnabled
            ? 'beta'
            : 'stable'
        : String(ov.channel ?? '')
            .trim()
            .toLowerCase();
    const ovBranch = String(ov.branch ?? '').trim();
    const repo = String(ov.repo || norm.repo || '').trim();
    if (ovBranch && isSafeGitBranchName(ovBranch)) {
        const channel = ovChannel === 'beta' || ovChannel === 'stable'
            ? ovChannel
            : inferUpdateChannel({ branch: ovBranch, betaBranch: norm.betaBranch });
        return {
            betaEnabled: channel === 'beta',
            channel,
            branch: ovBranch,
            betaBranch: norm.betaBranch,
            repo,
        };
    }
    const channel = ovChannel === 'beta' || ovChannel === 'stable' ? ovChannel : norm.channel;
    const branch = channel === 'beta' ? norm.betaBranch : norm.branch;
    return { betaEnabled: channel === 'beta', channel, branch, betaBranch: norm.betaBranch, repo };
}
/** 将 2.0.0 规范化展示为清爽的 2.0（保留非零修订号如 2.0.1 与预发布后缀如 3.3.0-beta.1） */
export function formatDisplayVersion(ver = '2.0.0') {
    const clean = String(ver || '2.0.0')
        .trim()
        .replace(/^v/i, '')
        .split('+')[0];
    if (!clean)
        return '2.0';
    if (clean.includes('-'))
        return clean;
    const parts = clean.split('.');
    if (parts.length === 3 && parts[2] === '0') {
        return `${parts[0]}.${parts[1]}`;
    }
    return clean || '2.0';
}
function parseSemverParts(raw = '0.0.0') {
    const noBuild = String(raw || '0')
        .trim()
        .replace(/^v/i, '')
        .split('+')[0];
    const dashIdx = noBuild.indexOf('-');
    const coreStr = dashIdx >= 0 ? noBuild.slice(0, dashIdx) : noBuild;
    const preStr = dashIdx >= 0 ? noBuild.slice(dashIdx + 1).trim() : '';
    const nums = coreStr.split('.').map((n) => {
        const parsed = parseInt(n, 10);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    });
    const pre = preStr ? preStr.split('.').filter(Boolean) : [];
    return { nums, pre };
}
/** 按 SemVer 2.0.0 比较两个版本号（支持 -beta.N / -rc.N 预发布优先级：3.3.0 > 3.3.0-beta.2 > 3.3.0-beta.1 > 3.2.0） */
export function compareVersions(a = '2.0.0', b = '2.0.0') {
    const pa = parseSemverParts(a);
    const pb = parseSemverParts(b);
    const len = Math.max(pa.nums.length, pb.nums.length, 3);
    for (let i = 0; i < len; i += 1) {
        const va = pa.nums[i] || 0;
        const vb = pb.nums[i] || 0;
        if (va > vb)
            return 1;
        if (va < vb)
            return -1;
    }
    const hasPreA = pa.pre.length > 0;
    const hasPreB = pb.pre.length > 0;
    if (!hasPreA && !hasPreB)
        return 0;
    if (!hasPreA && hasPreB)
        return 1;
    if (hasPreA && !hasPreB)
        return -1;
    const preLen = Math.max(pa.pre.length, pb.pre.length);
    for (let i = 0; i < preLen; i += 1) {
        const idA = pa.pre[i];
        const idB = pb.pre[i];
        if (idA === undefined)
            return -1;
        if (idB === undefined)
            return 1;
        if (idA === idB)
            continue;
        const numA = /^\d+$/.test(idA);
        const numB = /^\d+$/.test(idB);
        if (numA && numB) {
            const na = Number(idA);
            const nb = Number(idB);
            if (na !== nb)
                return na > nb ? 1 : -1;
        }
        else if (numA !== numB) {
            return numA ? -1 : 1;
        }
        else {
            return idA > idB ? 1 : -1;
        }
    }
    return 0;
}
export const REQUIRED_VERIFY_FILES = REQUIRED_RUNTIME_FILES;
export { MANIFEST_ITEMS_TO_SYNC, MINIMAL_CORE_VERIFY_FILES };
function explicitRepoSlug(explicitRepo) {
    const cleanExplicit = String(explicitRepo || '')
        .trim()
        .replace(/^https?:\/\/github\.com\//i, '')
        .replace(/\.git$/i, '')
        .replace(/^\/+|\/+$/g, '');
    return isValidGithubRepoSlug(cleanExplicit) ? cleanExplicit : '';
}
export async function resolveRepoSlugAsync(codeRoot = CODE_ROOT, explicitRepo = '') {
    const slug = explicitRepoSlug(explicitRepo);
    if (slug)
        return slug;
    const pkg = await readVersionFields(path.join(codeRoot, 'package.json'));
    return pkg ? packageRepoSlug(pkg) : DEFAULT_GITHUB_REPO;
}
/** 从 package.json 或显式配置解析 owner/repo */
export function resolveRepoSlug(codeRoot = CODE_ROOT, explicitRepo = '') {
    const slug = explicitRepoSlug(explicitRepo);
    if (slug)
        return slug;
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(codeRoot, 'package.json'), 'utf8'));
        return packageRepoSlug(pkg);
    }
    catch (cause) {
        fallbackChannel.publish('self-updater:lookup:resolveRepoSlug.parse', cause);
    }
    return DEFAULT_GITHUB_REPO;
}
function packageRepoSlug(pkg) {
    const rawUrl = typeof pkg?.repository === 'string'
        ? pkg.repository
        : String(pkg?.repository?.url || pkg?.homepage || '');
    const m = rawUrl.match(/github\.com[/:]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git|\/|$)/i);
    if (m && m[1])
        return m[1];
    return DEFAULT_GITHUB_REPO;
}
/** 读取某个源码仓库的当前 Git HEAD 元数据（用于 install-local 写入指纹或开发态检测） */
export function readGitHeadMeta(repoDir) {
    try {
        if (!fs.existsSync(path.join(repoDir, '.git')))
            return null;
        const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: repoDir,
            encoding: 'utf8',
            timeout: 5000,
            windowsHide: true,
        }).trim();
        const info = execFileSync('git', ['log', '-1', '--format=%cI%n%s'], {
            cwd: repoDir,
            encoding: 'utf8',
            timeout: 5000,
            windowsHide: true,
        })
            .trim()
            .split(/\r?\n/);
        let branch = '';
        try {
            const rawBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
                cwd: repoDir,
                encoding: 'utf8',
                timeout: 3000,
                windowsHide: true,
            }).trim();
            if (rawBranch && rawBranch !== 'HEAD')
                branch = rawBranch;
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:fallback:readGitHeadMeta.execFileSync', cause);
        }
        return {
            commitSha: sha,
            commitDate: info[0] || '',
            commitMessage: info[1] || '',
            branch,
        };
    }
    catch {
        return null;
    }
}
/** 获取插件目标安装目录（~/.gemini/config/plugins/agy-hakimipara） */
export function getInstalledPluginDir() {
    const pluginsRoot = process.env.ANTIGRAVITY_CONFIG_DIR
        ? path.join(path.resolve(process.env.ANTIGRAVITY_CONFIG_DIR), 'plugins')
        : path.join(os.homedir(), '.gemini', 'config', 'plugins');
    return path.join(pluginsRoot, 'agy-hakimipara');
}
const LOCAL_VER_CACHE_TTL_MS = 60_000;
const localVersionInfoCache = new Map();
/** 清空本地版本信息缓存（供更新完成后或测试强制刷新） */
export function clearLocalVersionInfoCache(codeRoot = '') {
    if (!codeRoot) {
        pendingVersions.clear();
        localVersionInfoCache.clear();
        return;
    }
    pendingVersions.delete(path.resolve(codeRoot));
    localVersionInfoCache.delete(path.resolve(codeRoot));
}
/** 读取本地已安装插件的版本与 Commit 状态（带 60s 内存缓存避免状态轮询高频阻塞） */
export function getLocalVersionInfo(codeRoot = CODE_ROOT, { force = false } = {}) {
    const rootKey = path.resolve(codeRoot || CODE_ROOT);
    const nowMs = Date.now();
    if (!force) {
        const cached = localVersionInfoCache.get(rootKey);
        if (cached && nowMs - cached.at < LOCAL_VER_CACHE_TTL_MS) {
            return { ...cached.value };
        }
    }
    let repo = DEFAULT_GITHUB_REPO;
    let version = '2.0.0';
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(rootKey, 'package.json'), 'utf8'));
        if (pkg?.version)
            version = String(pkg.version);
        repo = packageRepoSlug(pkg);
    }
    catch (cause) {
        fallbackChannel.publish('self-updater:lookup:getLocalVersionInfo.parse', cause);
    }
    const metaPath = path.join(rootKey, INSTALL_META_FILE);
    let result = null;
    if (fs.existsSync(metaPath)) {
        try {
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            result = versionFromMetadata(meta, version, repo, fs.existsSync(path.join(rootKey, '.git')));
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:lookup:getLocalVersionInfo.parse', cause);
        }
    }
    result ??= versionFromHead(readGitHeadMeta(rootKey), version, repo);
    pendingVersions.delete(rootKey);
    cacheVersion(rootKey, result);
    return { ...result };
}
function versionFromMetadata(meta, version, repo, isGitRepo) {
    const ver = String(meta.version || version);
    const metaBranch = String(meta.branch || DEFAULT_BRANCH).trim() || DEFAULT_BRANCH;
    const metaChannel = inferUpdateChannel({ channel: meta.channel, branch: metaBranch, version: ver });
    return {
        version: ver,
        displayVersion: formatDisplayVersion(ver),
        channel: metaChannel,
        branch: metaBranch,
        commitSha: String(meta.commitSha || '').trim(),
        shortSha: String(meta.commitSha || '')
            .trim()
            .slice(0, 7),
        commitDate: String(meta.commitDate || ''),
        commitMessage: String(meta.commitMessage || ''),
        installedAt: String(meta.installedAt || ''),
        repo: String(meta.repo || repo),
        isGitRepo: isGitRepo,
    };
}
function versionFromHead(gitMeta, version, repo) {
    if (gitMeta?.commitSha) {
        const gitBranch = String(gitMeta.branch || DEFAULT_BRANCH).trim() || DEFAULT_BRANCH;
        return {
            version,
            displayVersion: formatDisplayVersion(version),
            channel: inferUpdateChannel({ branch: gitBranch, version }),
            branch: gitBranch,
            commitSha: gitMeta.commitSha,
            shortSha: gitMeta.commitSha.slice(0, 7),
            commitDate: gitMeta.commitDate,
            commitMessage: gitMeta.commitMessage,
            installedAt: '',
            repo,
            isGitRepo: true,
        };
    }
    return {
        version,
        displayVersion: formatDisplayVersion(version),
        channel: inferUpdateChannel({ version }),
        branch: DEFAULT_BRANCH,
        commitSha: '',
        shortSha: '',
        commitDate: '',
        commitMessage: '',
        installedAt: '',
        repo,
        isGitRepo: false,
    };
}
function cacheVersion(rootKey, result) {
    localVersionInfoCache.set(rootKey, { at: Date.now(), value: result });
    if (localVersionInfoCache.size > 16) {
        const oldest = localVersionInfoCache.keys().next().value;
        if (oldest)
            localVersionInfoCache.delete(oldest);
    }
}
import { promisify } from 'node:util';
const execGit = promisify(execFile);
export async function readGitHeadMetaAsync(repoDir) {
    try {
        await fs.promises.access(path.join(repoDir, '.git'));
        const opts = { cwd: repoDir, timeout: 5000, windowsHide: true };
        const { stdout } = await execGit('git', ['log', '-1', '--format=%H%n%cI%n%s'], opts);
        const [commitSha = '', commitDate = '', commitMessage = ''] = stdout.trim().split(/\r?\n/);
        const branch = await execGit('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { ...opts, timeout: 3000 })
            .then(r => r.stdout.trim()).catch((cause) => {
            fallbackChannel.publish('self-updater:fallback:readGitHeadMetaAsync.branch', cause);
            return '';
        });
        return { commitSha, commitDate, commitMessage, branch: branch === 'HEAD' ? '' : branch };
    }
    catch (cause) {
        if (cause.code !== 'ENOENT')
            fallbackChannel.publish('self-updater:lookup:readGitHeadMetaAsync', cause);
        return null;
    }
}
const pendingVersions = new Map();
async function readVersionFields(file) {
    try {
        const fields = JSON.parse(await fs.promises.readFile(file, 'utf8'));
        return fields && typeof fields === 'object' ? fields : null;
    }
    catch (cause) {
        if (cause.code !== 'ENOENT')
            fallbackChannel.publish('self-updater:lookup:readVersionFields', cause);
        return null;
    }
}
async function collectLocalVersion(root) {
    const [pkg, meta] = await Promise.all([readVersionFields(path.join(root, 'package.json')), readVersionFields(path.join(root, INSTALL_META_FILE))]);
    if (meta) {
        const repo = await fs.promises.access(path.join(root, '.git')).then(() => true, () => false);
        return versionFromMetadata(meta, String(pkg?.version || '2.0.0'), pkg ? packageRepoSlug(pkg) : DEFAULT_GITHUB_REPO, repo);
    }
    return versionFromHead(await readGitHeadMetaAsync(root), String(pkg?.version || '2.0.0'), pkg ? packageRepoSlug(pkg) : DEFAULT_GITHUB_REPO);
}
export async function getLocalVersionInfoAsync(codeRoot = CODE_ROOT, { force = false } = {}) {
    const root = path.resolve(codeRoot || CODE_ROOT);
    const cached = localVersionInfoCache.get(root);
    if (!force && cached && Date.now() - cached.at < LOCAL_VER_CACHE_TTL_MS)
        return { ...cached.value };
    const pending = pendingVersions.get(root);
    if (!force && pending)
        return { ...await pending };
    const task = collectLocalVersion(root);
    pendingVersions.set(root, task);
    try {
        const result = await task;
        if (pendingVersions.get(root) === task)
            cacheVersion(root, result);
        return { ...result };
    }
    finally {
        if (pendingVersions.get(root) === task)
            pendingVersions.delete(root);
    }
}
/** 查询远端最新 Commit 与版本号 */
const standaloneVersion = /^5\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
function isStandaloneManifest(text) {
    const pkg = JSON.parse(text.replace(/^\uFEFF/, ''));
    return pkg?.name === 'agy-hakimipara' && standaloneVersion.test(String(pkg.version));
}
export async function isStandalonePackageAsync(root) {
    try {
        return isStandaloneManifest(await fs.promises.readFile(path.join(root, 'package.json'), 'utf8'));
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return false;
        throw error;
    }
}
export function isStandalonePackage(root) {
    const file = path.join(root, 'package.json');
    try {
        return isStandaloneManifest(fs.readFileSync(file, 'utf8'));
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return false;
        throw error;
    }
}
function validateStandaloneRepo(repo) {
    const rawRepo = String(repo ?? '').trim();
    const slug = normalizeUpdaterConfig({ repo: rawRepo }).repo;
    if (rawRepo && !slug) {
        throw new Error('无效的更新仓库地址 updater.repo，请使用 组织名/仓库名 格式');
    }
}
// Recheck identity without the display cache, including after unpacking a new version.
export async function requireUpdateChannelAsync(codeRoot, destination, repo) {
    const installed = await isStandalonePackageAsync(destination);
    const target = path.resolve(destination);
    const standalone = installed ||
        (target !== path.resolve(codeRoot) && await isStandalonePackageAsync(codeRoot)) ||
        (target === path.resolve(getInstalledPluginDir()) && await isStandalonePackageAsync(CODE_ROOT));
    if (!standalone)
        return false;
    validateStandaloneRepo(repo);
    if (!installed) {
        try {
            if ((await fs.promises.readdir(destination)).length > 0) {
                throw new Error('目标目录不是 5.0 独立版，已停止更新，请使用单独的安装目录');
            }
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
    }
    return true;
}
// Use package identity, not channel metadata left by a previous installation.
export function requireUpdateChannel(codeRoot, destination, repo) {
    const installed = isStandalonePackage(destination);
    const standalone = installed ||
        isStandalonePackage(codeRoot) ||
        (path.resolve(destination) === path.resolve(getInstalledPluginDir()) && isStandalonePackage(CODE_ROOT));
    if (!standalone)
        return false;
    validateStandaloneRepo(repo);
    if (!installed && fs.existsSync(destination) && fs.readdirSync(destination).length > 0) {
        throw new Error('目标目录不是 5.0 独立版，已停止更新，请使用单独的安装目录');
    }
    return true;
}
export function requireStandaloneVersion(version) {
    if (!standaloneVersion.test(String(version))) {
        throw new Error('无法确认远端版本属于 5.0 独立版，已停止更新');
    }
}
