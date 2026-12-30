import { DEFAULT_GITHUB_REPO, DEFAULT_BRANCH, isSafeGitBranchName, resolveRepoSlugAsync, fallbackChannel, DEFAULT_BETA_BRANCH, requireUpdateChannelAsync, getLocalVersionInfoAsync, normalizeUpdateChannel, inferUpdateChannel, requireStandaloneVersion, compareVersions, formatDisplayVersion, } from './update-base.js';
import { proxyAwareFetch } from '../system-proxy.js';
import { CODE_ROOT } from '../runtime-paths.js';
import { runCommandAsync } from './update-io.js';
export async function fetchRemoteLatestInfo({ repo = DEFAULT_GITHUB_REPO, branch = DEFAULT_BRANCH, fetchImpl = proxyAwareFetch, timeoutMs = 12_000, } = {}) {
    if (!isSafeGitBranchName(branch)) {
        throw new Error(`非法的更新分支名称：${branch}`);
    }
    const slug = await resolveRepoSlugAsync(CODE_ROOT, repo);
    const headers = {
        'User-Agent': 'agy-hakimipara-updater',
        Accept: 'application/vnd.github+json',
    };
    let commitSha = '';
    let commitDate = '';
    let commitMessage = '';
    let branchNotFound = false;
    // 通道 1：GitHub REST API 获取最新 Commit SHA（随后再按不可变 SHA 拉取 package.json，绕开分支 CDN 缓存）
    try {
        const commitRes = await fetchImpl(`https://api.github.com/repos/${slug}/commits/${encodeURIComponent(branch)}`, {
            headers,
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (commitRes && commitRes.ok) {
            const cJson = await commitRes.json();
            commitSha = String(cJson?.sha || '').trim();
            commitDate = String(cJson?.commit?.committer?.date || cJson?.commit?.author?.date || '');
            commitMessage = String(cJson?.commit?.message || '')
                .split(/\r?\n/)[0]
                .trim();
        }
        else if (commitRes && (commitRes.status === 404 || commitRes.status === 422)) {
            branchNotFound = true;
        }
    }
    catch (cause) {
        fallbackChannel.publish('self-updater:fallback:fetchRemoteLatestInfo.fetchImpl', cause);
    }
    // 通道 2：若 GitHub REST API 触发匿名 IP 限流 (403)，通过免限流的 Commits Atom Feed 获取最新 SHA、标题与时间（无需本机安装 git）
    if (!commitSha && !branchNotFound) {
        try {
            const atomRes = await fetchImpl(`https://github.com/${slug}/commits/${encodeURIComponent(branch)}.atom`, {
                headers: { 'User-Agent': 'agy-hakimipara-updater' },
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (atomRes && atomRes.ok) {
                const xml = await atomRes.text();
                const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/i);
                if (entryMatch) {
                    const entry = entryMatch[1];
                    const shaMatch = entry.match(/Commit\/([0-9a-f]{40})/i);
                    const titleMatch = entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
                    const updatedMatch = entry.match(/<updated>([^<]+)<\/updated>/i);
                    if (shaMatch)
                        commitSha = shaMatch[1].toLowerCase();
                    if (titleMatch && !commitMessage) {
                        commitMessage = titleMatch[1]
                            .replace(/&amp;/g, '&')
                            .replace(/&lt;/g, '<')
                            .replace(/&gt;/g, '>')
                            .replace(/&quot;/g, '"')
                            .replace(/&#39;/g, "'")
                            .trim();
                    }
                    if (updatedMatch && !commitDate)
                        commitDate = updatedMatch[1].trim();
                }
            }
            else if (atomRes && atomRes.status === 404) {
                branchNotFound = true;
            }
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:fallback:fetchRemoteLatestInfo.fetchImpl', cause);
        }
    }
    // 通道 3：异步非阻塞调用 git ls-remote 兜底（仅在默认网络模式下启用，避免离线单测发起外部连接）
    if (!commitSha && !branchNotFound && fetchImpl === proxyAwareFetch) {
        const r = await runCommandAsync('git', ['ls-remote', `https://github.com/${slug}.git`, `refs/heads/${branch}`], {
            timeoutMs,
        });
        if (r.status === 0) {
            const m = String(r.stdout || '')
                .trim()
                .match(/^([0-9a-f]{40})\s+/i);
            if (m)
                commitSha = m[1].toLowerCase();
            else
                branchNotFound = true;
        }
    }
    if (!commitSha) {
        if (branchNotFound) {
            const notFoundErr = new Error(`远端仓库 ${slug} 暂未发布分支「${branch}」`);
            notFoundErr.code = 'BRANCH_NOT_FOUND';
            notFoundErr.branch = branch;
            throw notFoundErr;
        }
        throw new Error(`无法连接 GitHub 获取最新版本信息（仓库 ${slug}），请检查网络或代理设置`);
    }
    const remoteVersion = await readRemotePackageVersion(slug, commitSha, branch, fetchImpl, timeoutMs);
    return {
        repo: slug,
        branch,
        version: remoteVersion || '',
        commitSha,
        shortSha: commitSha.slice(0, 7),
        commitDate,
        commitMessage,
    };
}
async function readRemotePackageVersion(slug, commitSha, branch, fetchImpl, timeoutMs) {
    let remoteVersion = '';
    // 用不可变 commitSha 拉取 package.json，避免 raw.githubusercontent.com 分支路径命中 5 分钟 CDN 旧缓存；仅失败时回退分支路径
    for (const ref of [commitSha, branch]) {
        try {
            const pkgRes = await fetchImpl(`https://raw.githubusercontent.com/${slug}/${encodeURIComponent(ref)}/package.json`, {
                headers: { 'User-Agent': 'agy-hakimipara-updater', 'Cache-Control': 'no-cache' },
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (pkgRes && pkgRes.ok) {
                const pJson = await pkgRes.json();
                if (pJson?.version) {
                    remoteVersion = String(pJson.version);
                    break;
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:fallback:fetchRemoteLatestInfo.fetchImpl', cause);
        }
    }
    // raw.githubusercontent.com 不通时回退到同源 GitHub Contents API（与上方 commits API 同域，避免跨域名代理阻断导致版本号丢失）
    if (!remoteVersion) {
        for (const ref of [commitSha, branch]) {
            try {
                const apiPkgRes = await fetchImpl(`https://api.github.com/repos/${slug}/contents/package.json?ref=${encodeURIComponent(ref)}`, {
                    headers: {
                        Accept: 'application/vnd.github+json',
                        'User-Agent': 'agy-hakimipara-updater',
                    },
                    signal: AbortSignal.timeout(timeoutMs),
                });
                if (apiPkgRes && apiPkgRes.ok) {
                    const apiJson = await apiPkgRes.json();
                    const b64 = String(apiJson?.content || '').replace(/\s+/g, '');
                    if (b64) {
                        const pJson = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
                        if (pJson?.version) {
                            remoteVersion = String(pJson.version);
                            break;
                        }
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('self-updater:lookup:fetchRemoteLatestInfo.parse', cause);
            }
        }
    }
    return remoteVersion;
}
export async function checkPluginUpdate({ codeRoot = CODE_ROOT, repo = '', branch = '', channel = '', betaBranch = DEFAULT_BETA_BRANCH, fetchImpl = proxyAwareFetch, } = {}) {
    const standalone = await requireUpdateChannelAsync(codeRoot, codeRoot, repo);
    const local = await getLocalVersionInfoAsync(codeRoot);
    const safeBetaBranch = isSafeGitBranchName(betaBranch) ? String(betaBranch).trim() : DEFAULT_BETA_BRANCH;
    const explicitBranch = String(branch || '').trim();
    const effectiveChannel = channel
        ? normalizeUpdateChannel(channel, 'stable')
        : explicitBranch
            ? inferUpdateChannel({ branch: explicitBranch, betaBranch: safeBetaBranch })
            : 'stable';
    const effectiveBranch = explicitBranch || (effectiveChannel === 'beta' ? safeBetaBranch : DEFAULT_BRANCH);
    const sourceRepo = repo || local.repo;
    let remote;
    try {
        remote = await fetchRemoteLatestInfo({
            repo: sourceRepo,
            branch: effectiveBranch,
            fetchImpl,
        });
    }
    catch (errValue) {
        const err = errValue;
        if (err?.code === 'BRANCH_NOT_FOUND' && effectiveChannel === 'beta') {
            const slug = await resolveRepoSlugAsync(codeRoot, sourceRepo);
            return {
                ok: true,
                channel: 'beta',
                branch: effectiveBranch,
                branchExists: false,
                hasUpdate: false,
                versionBump: false,
                aheadOfRemote: false,
                channelSwitch: false,
                canSwitchToStable: local.channel === 'beta',
                checkedAt: new Date().toISOString(),
                local,
                remote: {
                    repo: slug,
                    branch: effectiveBranch,
                    channel: 'beta',
                    branchExists: false,
                    version: '',
                    displayVersion: '',
                    commitSha: '',
                    shortSha: '',
                    commitDate: '',
                    commitMessage: '',
                },
            };
        }
        throw err;
    }
    if (standalone)
        requireStandaloneVersion(remote.version);
    const localChannel = local.channel ||
        inferUpdateChannel({ branch: local.branch, version: local.version, betaBranch: safeBetaBranch });
    const sameSha = Boolean(local.commitSha) && local.commitSha.toLowerCase() === remote.commitSha.toLowerCase();
    const effectiveRemoteVer = sameSha ? local.version : remote.version || '';
    const verCmp = sameSha || !effectiveRemoteVer ? 0 : compareVersions(effectiveRemoteVer, local.version);
    const localTs = local.commitDate ? Date.parse(local.commitDate) : NaN;
    const remoteTs = remote.commitDate ? Date.parse(remote.commitDate) : NaN;
    const channelSwitch = Boolean(local.commitSha) && !sameSha && localChannel !== effectiveChannel;
    const canSwitchToStable = Boolean(channelSwitch && effectiveChannel === 'stable' && localChannel === 'beta');
    let aheadOfRemote = false;
    let hasUpdate = false;
    if (sameSha) {
        aheadOfRemote = false;
        hasUpdate = false;
    }
    else if (verCmp > 0) {
        hasUpdate = true;
    }
    else if (canSwitchToStable && verCmp <= 0) {
        // 本机处于 Beta 测试版且远端正式版尚未追平版本号：不弹自动新版本横幅，但允许在弹窗一键切回正式版
        aheadOfRemote = true;
        hasUpdate = false;
    }
    else if (verCmp < 0) {
        aheadOfRemote = true;
    }
    else {
        aheadOfRemote = Number.isFinite(localTs) && Number.isFinite(remoteTs) && localTs > remoteTs;
        hasUpdate = !local.commitSha ? false : !aheadOfRemote;
    }
    return {
        ok: true,
        channel: effectiveChannel,
        branch: effectiveBranch,
        branchExists: true,
        hasUpdate,
        versionBump: verCmp > 0,
        aheadOfRemote,
        channelSwitch,
        canSwitchToStable,
        checkedAt: new Date().toISOString(),
        local,
        remote: {
            ...remote,
            channel: effectiveChannel,
            branchExists: true,
            version: effectiveRemoteVer,
            displayVersion: effectiveRemoteVer ? formatDisplayVersion(effectiveRemoteVer) : '',
            commitMessage: remote.commitMessage || (sameSha ? local.commitMessage : ''),
            commitDate: remote.commitDate || (sameSha ? local.commitDate : ''),
        },
    };
}
