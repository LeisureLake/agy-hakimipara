export function createGitRequest(fetcher) {
    async function ghRequest(token, apiPath, { method = 'GET', body = undefined, accept = 'application/vnd.github+json', allow404 = false, } = {}) {
        const url = apiPath.startsWith('https://') ? apiPath : `https://api.github.com${apiPath}`;
        const headers = {
            Accept: accept,
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'agy-hakimipara-mod-publisher',
        };
        if (token)
            headers.Authorization = `Bearer ${token}`;
        if (body !== undefined)
            headers['Content-Type'] = 'application/json';
        const res = await fetcher(url, {
            method,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(30_000),
        });
        if (allow404 && res.status === 404) {
            return { status: 404, ok: false, data: null };
        }
        const rawText = await res.text();
        let data = null;
        try {
            data = rawText ? JSON.parse(rawText) : null;
        }
        catch {
            data = rawText;
        }
        if (!res.ok) {
            const apiMsg = data && typeof data === 'object' && !Array.isArray(data) && 'message' in data && data.message
                ? data.message
                : `HTTP ${res.status}`;
            const err = new Error(`GitHub API 请求失败 (${method} ${apiPath}): ${apiMsg}`);
            Object.assign(err, { status: res.status });
            throw err;
        }
        return { status: res.status, ok: true, data };
    }
    return ghRequest;
}
async function ensureForkReady(ghRequest, token, upstreamOwner, repoName, userLogin) {
    const forkSlug = `${userLogin}/${repoName}`;
    let forkRes = await ghRequest(token, `/repos/${forkSlug}`, { allow404: true });
    if (!forkRes.ok) {
        await ghRequest(token, `/repos/${upstreamOwner}/${repoName}/forks`, {
            method: 'POST',
            body: { default_branch_only: false },
        });
        for (let attempt = 0; attempt < 10; attempt += 1) {
            await new Promise((r) => setTimeout(r, 1500));
            forkRes = await ghRequest(token, `/repos/${forkSlug}`, { allow404: true });
            if (forkRes.ok)
                break;
        }
        if (!forkRes.ok) {
            throw new Error(`创建 Fork 仓库 ${forkSlug} 超时，请稍后重试`);
        }
    }
    return forkSlug;
}
async function buildAndCreateModCommit(ghRequest, { token, workRepo, parentCommitSha, parentTreeSha, existingTreeItems, prevHit, entry, inspected, nextIndexJson, nextReadmeMd, sourceOnly = false, }) {
    const createBlob = async (bufOrStr) => {
        const b64 = Buffer.isBuffer(bufOrStr)
            ? bufOrStr.toString('base64')
            : Buffer.from(String(bufOrStr), 'utf8').toString('base64');
        const r = await ghRequest(token, `/repos/${workRepo}/git/blobs`, {
            method: 'POST',
            body: { content: b64, encoding: 'base64' },
        });
        return String(r.data.sha);
    };
    const treeEntries = [];
    const newExtPaths = new Set();
    for (const [rel, fileBuf] of inspected.sortedEntries) {
        const treePath = `extensions/${entry.id}/${rel}`;
        newExtPaths.add(treePath);
        const blobSha = await createBlob(fileBuf);
        treeEntries.push({ path: treePath, mode: '100644', type: 'blob', sha: blobSha });
    }
    // 清理该插件在新版本中已移除的旧源码文件与旧版 zip 包
    const extPrefix = `extensions/${entry.id}/`;
    for (const item of existingTreeItems) {
        if (item.type !== 'blob' || !item.path)
            continue;
        if (item.path.startsWith(extPrefix) && !newExtPaths.has(item.path)) {
            treeEntries.push({ path: item.path, mode: '100644', type: 'blob', sha: null });
        }
    }
    if (!sourceOnly) {
        if (prevHit?.path &&
            prevHit.path !== entry.path &&
            existingTreeItems.some((i) => i.path === prevHit.path)) {
            treeEntries.push({ path: prevHit.path, mode: '100644', type: 'blob', sha: null });
        }
        const zipBlobSha = await createBlob(inspected.zipBuf);
        treeEntries.push({ path: entry.path, mode: '100644', type: 'blob', sha: zipBlobSha });
        const indexBlobSha = await createBlob(nextIndexJson);
        treeEntries.push({ path: 'index.json', mode: '100644', type: 'blob', sha: indexBlobSha });
        const readmeBlobSha = await createBlob(nextReadmeMd);
        treeEntries.push({ path: 'README.md', mode: '100644', type: 'blob', sha: readmeBlobSha });
    }
    const newTreeRes = await ghRequest(token, `/repos/${workRepo}/git/trees`, {
        method: 'POST',
        body: { base_tree: parentTreeSha, tree: treeEntries },
    });
    if (sourceOnly && parentTreeSha && String(newTreeRes.data?.sha || '') === String(parentTreeSha)) {
        throw new Error(`插件 ${entry.id} v${entry.version} 与远端 mods-registry 源码完全一致，已拦截零改动空提交`);
    }
    const actionVerb = prevHit ? 'update' : 'publish';
    const commitRes = await ghRequest(token, `/repos/${workRepo}/git/commits`, {
        method: 'POST',
        body: {
            message: `feat(mods-registry): ${actionVerb} ${entry.id}@v${entry.version}`,
            tree: newTreeRes.data.sha,
            parents: parentCommitSha ? [parentCommitSha] : [],
        },
    });
    return String(commitRes.data.sha);
}
async function finalizeForkCommitAndPr(ghRequest, log, { token, targetRepo, targetBranch, workRepo, login, upstreamOwner, submitBranch, parentCommitSha, parentTreeSha, existingTreeItems, prevHit, entry, inspected, nextIndexJson, nextReadmeMd, nextIndex = null, sourceOnly = true, }) {
    const newCommitSha = await buildAndCreateModCommit(ghRequest, {
        token,
        workRepo,
        parentCommitSha,
        parentTreeSha,
        existingTreeItems,
        prevHit,
        entry,
        inspected,
        nextIndexJson,
        nextReadmeMd,
        sourceOnly,
    });
    const refCheck = await ghRequest(token, `/repos/${workRepo}/git/ref/heads/${submitBranch}`, {
        allow404: true,
    });
    if (refCheck.ok) {
        await ghRequest(token, `/repos/${workRepo}/git/refs/heads/${submitBranch}`, {
            method: 'PATCH',
            body: { sha: newCommitSha, force: true },
        });
    }
    else {
        await ghRequest(token, `/repos/${workRepo}/git/refs`, {
            method: 'POST',
            body: { ref: `refs/heads/${submitBranch}`, sha: newCommitSha },
        });
    }
    const headOwner = workRepo.split('/')[0] ?? '';
    const headQuery = `${headOwner}:${submitBranch}`;
    const prTitle = `feat(mods): ${prevHit ? '升级' : '投稿'}插件 ${entry.name} (${entry.id}@v${entry.version})`;
    const prBody = inspected.reviewMarkdown;
    const existingPrs = await ghRequest(token, `/repos/${targetRepo}/pulls?state=open&head=${encodeURIComponent(headQuery)}&base=${encodeURIComponent(targetBranch)}`);
    let prData = Array.isArray(existingPrs.data) && existingPrs.data[0] ? existingPrs.data[0] : null;
    let reusedExistingPr = false;
    if (prData) {
        reusedExistingPr = true;
        const upd = await ghRequest(token, `/repos/${targetRepo}/pulls/${prData.number}`, {
            method: 'PATCH',
            body: { title: prTitle, body: prBody },
        });
        prData = upd.data;
    }
    else {
        const headParam = headOwner.toLowerCase() === upstreamOwner.toLowerCase() ? submitBranch : headQuery;
        const created = await ghRequest(token, `/repos/${targetRepo}/pulls`, {
            method: 'POST',
            body: {
                title: prTitle,
                head: headParam,
                base: targetBranch,
                body: prBody,
                maintainer_can_modify: true,
            },
        });
        prData = created.data;
    }
    const prUrl = String(prData?.html_url || `https://github.com/${targetRepo}/pulls`);
    const prNumber = Number(prData?.number) || 0;
    log(`[mod-publish] 已通过 @${login} ${reusedExistingPr ? '更新' : '发起'} MOD 仓库 PR #${prNumber}: ${prUrl}`);
    return {
        ok: true,
        mode: 'pr',
        sourceOnlyPr: Boolean(sourceOnly),
        computedIndex: nextIndex,
        reusedExistingPr,
        id: entry.id,
        version: entry.version,
        repo: targetRepo,
        workRepo,
        branch: targetBranch,
        submitBranch,
        commitSha: newCommitSha,
        prNumber,
        prUrl,
        message: reusedExistingPr
            ? `已同步更新 MOD 投稿 Pull Request #${prNumber}`
            : `已成功向 ${targetRepo} (${targetBranch}) 发起插件投稿 Pull Request #${prNumber}！`,
    };
}
export async function submitRegistryChange(ghRequest, log, plan) {
    const { token, targetRepo, targetBranch, login, upstreamOwner, repoName, publishMode, canDirectPush, entry, existingTreeItems, parentCommitSha: baseCommitSha, } = plan;
    // 2. 选择提交落点仓库（直推或同账号用原仓，外部社区用户自动创建/同步 Fork）
    let workRepo = targetRepo;
    const submitBranch = `mod-submit/${entry.id}-v${entry.version}`;
    if (publishMode === 'pr' && !canDirectPush && login.toLowerCase() !== upstreamOwner.toLowerCase()) {
        workRepo = await ensureForkReady(ghRequest, token, upstreamOwner, repoName, login);
        const hasBaseInFork = await ghRequest(token, `/repos/${workRepo}/git/commits/${baseCommitSha}`, {
            allow404: true,
        });
        if (!hasBaseInFork.ok) {
            // 尝试用 GitHub merge-upstream 同步老 Fork 上的 mods-registry 分支
            try {
                await ghRequest(token, `/repos/${workRepo}/merge-upstream`, {
                    method: 'POST',
                    body: { branch: targetBranch },
                });
            }
            catch {
                // 若旧 Fork 从未包含 orphan 分支 mods-registry，自动从上游复制基准树对象并在 Fork 建立该引用
                const replicatedTree = [];
                for (const item of existingTreeItems) {
                    if (item.type !== 'blob' || !item.sha || !item.path)
                        continue;
                    const blobRes = await ghRequest(token, `/repos/${targetRepo}/git/blobs/${item.sha}`);
                    const createdBlob = await ghRequest(token, `/repos/${workRepo}/git/blobs`, {
                        method: 'POST',
                        body: {
                            content: String(blobRes.data?.content || '').replace(/\s+/g, ''),
                            encoding: 'base64',
                        },
                    });
                    replicatedTree.push({
                        path: item.path,
                        mode: item.mode || '100644',
                        type: 'blob',
                        sha: createdBlob.data.sha,
                    });
                }
                const forkTree = await ghRequest(token, `/repos/${workRepo}/git/trees`, {
                    method: 'POST',
                    body: { tree: replicatedTree },
                });
                const forkBaseCommit = await ghRequest(token, `/repos/${workRepo}/git/commits`, {
                    method: 'POST',
                    body: {
                        message: `chore(sync): sync ${targetBranch} snapshot from ${targetRepo}`,
                        tree: forkTree.data.sha,
                        parents: [],
                    },
                });
                return finalizeForkCommitAndPr(ghRequest, log, {
                    ...plan,
                    workRepo,
                    submitBranch,
                    parentCommitSha: forkBaseCommit.data.sha,
                    parentTreeSha: forkTree.data.sha,
                });
            }
        }
    }
    if (publishMode === 'direct') {
        const newCommitSha = await buildAndCreateModCommit(ghRequest, {
            ...plan,
            workRepo: targetRepo,
            sourceOnly: false,
        });
        await ghRequest(token, `/repos/${targetRepo}/git/refs/heads/${encodeURIComponent(targetBranch)}`, {
            method: 'PATCH',
            body: { sha: newCommitSha, force: false },
        });
        const commitUrl = `https://github.com/${targetRepo}/commit/${newCommitSha}`;
        log(`[mod-publish] 已直推发布插件 ${entry.id}@v${entry.version} 至 ${targetRepo}@${targetBranch} (${newCommitSha.slice(0, 7)})`);
        return {
            ok: true,
            mode: 'direct',
            id: entry.id,
            version: entry.version,
            repo: targetRepo,
            branch: targetBranch,
            commitSha: newCommitSha,
            commitUrl,
            rawIndexUrl: `https://raw.githubusercontent.com/${targetRepo}/${targetBranch}/index.json`,
            message: `插件「${entry.name}」v${entry.version} 已直接发布至 ${targetRepo} (${targetBranch})！点击「刷新索引」即可在商店看到。`,
        };
    }
    return finalizeForkCommitAndPr(ghRequest, log, { ...plan, workRepo, submitBranch });
}
