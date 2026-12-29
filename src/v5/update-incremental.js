import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fallbackChannel, compareVersions, createRelativeSyncFilter, } from './update-base.js';
import { proxyAwareFetch } from '../system-proxy.js';
import { copyToStage } from './update-io.js';
import { MINIMAL_CORE_VERIFY_FILES, REQUIRED_RUNTIME_FILES } from '../install-manifest.js';
function parseByteToken(numStr, unitStr) {
    const num = Number(numStr);
    if (!Number.isFinite(num) || num < 0)
        return 0;
    const u = String(unitStr || 'B').toLowerCase();
    if (u === 'kib' || u === 'k')
        return Math.round(num * 1024);
    if (u === 'kb')
        return Math.round(num * 1000);
    if (u === 'mib' || u === 'm')
        return Math.round(num * 1024 * 1024);
    if (u === 'mb')
        return Math.round(num * 1000 * 1000);
    if (u === 'gib' || u === 'g')
        return Math.round(num * 1024 * 1024 * 1024);
    if (u === 'gb')
        return Math.round(num * 1000 * 1000 * 1000);
    return Math.round(num);
}
/**
 * 解析 `git clone --progress` 的 stderr 进度片段，提取阶段、百分比、已下载字节数与实时速率。
 * @param {string} chunkText
 */
export function parseGitProgressChunk(chunkText) {
    const raw = String(chunkText || '');
    if (!raw)
        return null;
    const parts = raw
        .split(/[\r\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i -= 1) {
        const line = parts[i];
        const mPhase = line.match(/(Receiving objects|Resolving deltas|Updating files):\s+(\d{1,3})%/i);
        if (!mPhase)
            continue;
        const rawPhase = mPhase[1].toLowerCase();
        const phase = rawPhase.startsWith('receiving')
            ? 'receiving'
            : rawPhase.startsWith('resolving')
                ? 'resolving'
                : 'updating';
        const pct = Math.min(100, Math.max(0, Number(mPhase[2]) || 0));
        let downloadedBytes = 0;
        let speedBps = 0;
        const mStats = line.match(/,\s*([\d.]+)\s*(B|KiB|MiB|GiB|KB|MB|GB)(?:\s*\|\s*([\d.]+)\s*(B|KiB|MiB|GiB|KB|MB|GB)\/s)?/i);
        if (mStats) {
            downloadedBytes = parseByteToken(mStats[1], mStats[2]);
            if (mStats[3] && mStats[4]) {
                speedBps = parseByteToken(mStats[3], mStats[4]);
            }
        }
        return { phase, pct, downloadedBytes, speedBps };
    }
    return null;
}
/**
 * 计算 Git 标准 Blob SHA-1（`blob <byteLength>\0<content>`），用于增量热更新逐文件字节级防篡改/防截断校验。
 */
export function computeGitBlobSha1(buf) {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf ?? '');
    return crypto.createHash('sha1').update(`blob ${b.byteLength}\0`, 'utf8').update(b).digest('hex');
}
export function isSafeSyncRelativePath(relPath = '') {
    const raw = String(relPath ?? '').trim();
    if (!raw || raw.startsWith('/') || raw.includes('\\'))
        return false;
    if (/[\u0000-\u001f]/.test(raw))
        return false;
    const segs = raw.split('/');
    if (segs.some((s) => !s || s === '.' || s === '..'))
        return false;
    return true;
}
function isSyncRelevantRelPath(relPath, items) {
    if (!isSafeSyncRelativePath(relPath))
        return false;
    const top = relPath.split('/')[0];
    return items.includes(relPath) || items.includes(top);
}
const MAX_INCREMENTAL_COMPARE_FILES = 120;
const INCREMENTAL_CONCURRENCY = 4;
/**
 * 带空闲无数据看门狗（Idle Watchdog）的响应体字节读取器：
 * - 只要上游代理持续有数据块流入，即自动续期空闲计时器（允许慢速代理平稳下完大包，总上限默认 15 分钟）；
 * - 一旦连续 `idleTimeoutMs`（默认 35 秒）无任何新字节到达，立即通过 `Promise.race` + `AbortController` 双保险中断并抛错，根除死锁挂起。
 */
export async function readResponseBytesWithIdleTimeout(res, { idleTimeoutMs = 35_000, maxTotalMs = 900_000, maxBytes = 192 * 1024 * 1024, abortController = null, onChunkProgress = null, label = '更新压缩包', } = {}) {
    const effIdleMs = Math.max(200, Number(idleTimeoutMs) || 35_000);
    const effMaxTotalMs = Math.max(effIdleMs, Number(maxTotalMs) || 900_000);
    const startedAt = Date.now();
    const totalBytes = Math.max(0, Number(res?.headers?.get?.('content-length')) || 0);
    if (totalBytes > maxBytes) {
        throw new Error(`下载${label}失败：文件体积 (${(totalBytes / 1024 / 1024).toFixed(1)}MB) 超出安全上限`);
    }
    if (!res?.body || typeof res.body.getReader !== 'function') {
        let timer = null;
        try {
            const ab = await Promise.race([
                res.arrayBuffer(),
                new Promise((_, reject) => {
                    timer = setTimeout(() => {
                        try {
                            abortController?.abort();
                        }
                        catch (cause) {
                            fallbackChannel.publish('self-updater:cleanup:readResponseBytesWithIdleTimeout.abort', cause);
                        }
                        reject(new Error(`下载${label}超时（连续 ${Math.round(effIdleMs / 1000)} 秒未收到完整响应），请检查网络或切换更稳定的代理节点`));
                    }, effIdleMs);
                    timer.unref?.();
                }),
            ]);
            const out = Buffer.from(ab);
            if (out.byteLength > maxBytes) {
                throw new Error(`下载${label}失败：响应体积超出安全上限`);
            }
            return { buffer: out, totalBytes: totalBytes || out.byteLength, speedBps: 0 };
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    const reader = res.body.getReader();
    const chunks = [];
    let downloadedBytes = 0;
    let winBytes = 0;
    let winStart = startedAt;
    let lastEmitAt = 0;
    let lastSpeedBps = 0;
    const readNextChunk = () => {
        const elapsedTotal = Date.now() - startedAt;
        const remainTotal = effMaxTotalMs - elapsedTotal;
        if (remainTotal <= 0) {
            try {
                abortController?.abort();
            }
            catch (cause) {
                fallbackChannel.publish('self-updater:cleanup:readNextChunk.abort', cause);
            }
            return Promise.reject(new Error(`下载${label}超出最大允许时长（${Math.round(effMaxTotalMs / 60000)} 分钟），请切换更快的代理节点后重试`));
        }
        const waitMs = Math.min(effIdleMs, remainTotal);
        let chunkTimer = null;
        return Promise.race([
            reader.read(),
            new Promise((_, reject) => {
                chunkTimer = setTimeout(() => {
                    try {
                        abortController?.abort();
                    }
                    catch (cause) {
                        fallbackChannel.publish('self-updater:cleanup:readNextChunk.abort', cause);
                    }
                    reject(new Error(waitMs === remainTotal && remainTotal < effIdleMs
                        ? `下载${label}超出最大允许时长（${Math.round(effMaxTotalMs / 60000)} 分钟），请切换更快的代理节点后重试`
                        : `下载${label}中断：连续 ${Math.max(1, Math.round(effIdleMs / 1000))} 秒未收到新数据，请检查网络或切换更快的代理节点`));
                }, waitMs);
                chunkTimer.unref?.();
            }),
        ]).finally(() => {
            if (chunkTimer)
                clearTimeout(chunkTimer);
        });
    };
    try {
        while (true) {
            const { done, value } = await readNextChunk();
            if (done)
                break;
            if (!value || !value.byteLength)
                continue;
            downloadedBytes += value.byteLength;
            if (downloadedBytes > maxBytes) {
                try {
                    abortController?.abort();
                }
                catch (cause) {
                    fallbackChannel.publish('self-updater:cleanup:readResponseBytesWithIdleTimeout.abort', cause);
                }
                throw new Error(`下载${label}失败：已接收数据超出安全上限`);
            }
            chunks.push(Buffer.from(value));
            const now = Date.now();
            winBytes += value.byteLength;
            const winElapsed = now - winStart;
            if (winElapsed >= 400) {
                lastSpeedBps = Math.round((winBytes * 1000) / Math.max(1, winElapsed));
                if (winElapsed >= 1000) {
                    winBytes = 0;
                    winStart = now;
                }
            }
            if (typeof onChunkProgress === 'function' && now - lastEmitAt >= 250) {
                lastEmitAt = now;
                const speedNow = lastSpeedBps || Math.round((winBytes * 1000) / Math.max(100, now - winStart));
                onChunkProgress({ downloadedBytes, totalBytes, speedBps: speedNow, now });
            }
        }
    }
    catch (errValue) {
        const err = errValue;
        try {
            await reader.cancel();
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:cleanup:readResponseBytesWithIdleTimeout.cancel', cause);
        }
        throw err;
    }
    const finalSpeed = lastSpeedBps || Math.round((downloadedBytes * 1000) / Math.max(100, Date.now() - startedAt));
    return {
        buffer: Buffer.concat(chunks),
        totalBytes: totalBytes || downloadedBytes,
        speedBps: finalSpeed,
    };
}
async function fetchSingleIncrementalFile({ slug, headSha, relPosix, expectedBlobSha = '', fetchImpl = proxyAwareFetch, }) {
    const encodedPath = relPosix
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
    const verifyBlob = (buf) => {
        if (expectedBlobSha && /^[0-9a-f]{40}$/i.test(expectedBlobSha)) {
            const actual = computeGitBlobSha1(buf);
            if (actual !== expectedBlobSha.toLowerCase()) {
                throw new Error(`增量文件 ${relPosix} 校验值不匹配（期望 ${expectedBlobSha.slice(0, 7)}，实际 ${actual.slice(0, 7)}）`);
            }
        }
        return buf;
    };
    // 优先走不可变 commitSha 的 raw.githubusercontent.com（无 5 分钟分支缓存）
    try {
        const rawAc = new AbortController();
        let hdrTimer = setTimeout(() => rawAc.abort(), 18_000);
        hdrTimer.unref?.();
        let rawRes;
        try {
            rawRes = await fetchImpl(`https://raw.githubusercontent.com/${slug}/${encodeURIComponent(headSha)}/${encodedPath}`, {
                headers: { 'User-Agent': 'agy-hakimipara-updater', 'Cache-Control': 'no-cache' },
                signal: rawAc.signal,
            });
        }
        finally {
            clearTimeout(hdrTimer);
        }
        if (rawRes && rawRes.ok) {
            const { buffer } = await readResponseBytesWithIdleTimeout(rawRes, {
                idleTimeoutMs: 20_000,
                maxTotalMs: 120_000,
                maxBytes: 32 * 1024 * 1024,
                abortController: rawAc,
                label: `增量文件 ${relPosix}`,
            });
            return verifyBlob(buffer);
        }
    }
    catch (cause) {
        fallbackChannel.publish('self-updater:cleanup:fetchSingleIncrementalFile.AbortController', cause);
    }
    // 回退同源 api.github.com Git Blobs / Contents 接口（绕开部分网络环境下 raw 域名阻断）
    if (expectedBlobSha && /^[0-9a-f]{40}$/i.test(expectedBlobSha)) {
        const blobRes = await fetchImpl(`https://api.github.com/repos/${slug}/git/blobs/${encodeURIComponent(expectedBlobSha)}`, {
            headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agy-hakimipara-updater' },
            signal: AbortSignal.timeout(25_000),
        });
        if (blobRes && blobRes.ok) {
            const bJson = await blobRes.json();
            const b64 = String(bJson?.content || '').replace(/\s+/g, '');
            if (bJson?.encoding === 'base64' && b64 !== undefined) {
                return verifyBlob(Buffer.from(b64, 'base64'));
            }
        }
    }
    const contentsRes = await fetchImpl(`https://api.github.com/repos/${slug}/contents/${encodedPath}?ref=${encodeURIComponent(headSha)}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agy-hakimipara-updater' },
        signal: AbortSignal.timeout(25_000),
    });
    if (contentsRes && contentsRes.ok) {
        const cJson = await contentsRes.json();
        const b64 = String(cJson?.content || '').replace(/\s+/g, '');
        if (cJson?.encoding === 'base64') {
            return verifyBlob(Buffer.from(b64, 'base64'));
        }
    }
    throw new Error(`拉取增量文件失败：${relPosix}`);
}
/**
 * 方式 0：基于本地已安装版本 Commit SHA 的 GitHub 增量极速同步。
 * 仅在 `status === 'ahead' && behind_by === 0`（纯前向迭代）且变更文件数可控时启用，
 * 免去每次小版本更新重复下载 55MB+ 未变动内置表情包；任一环节不满足或校验不通过立即无感回退全量拉取。
 */
function planIncrementalFiles(files, items) {
    const pathsToRemoveInStage = new Set();
    const trackedRemovedForProd = new Set();
    const filesToDownload = [];
    for (const f of files) {
        if (!f || typeof f !== 'object')
            return null;
        const fname = String(f.filename || '').trim();
        const prevName = String(f.previous_filename || '').trim();
        const st = String(f.status || '')
            .trim()
            .toLowerCase();
        if (!isSafeSyncRelativePath(fname))
            return null;
        if (prevName && !isSafeSyncRelativePath(prevName))
            return null;
        if (st === 'submodule' || String(f.mode || '') === '160000')
            return null;
        const curRelevant = isSyncRelevantRelPath(fname, items);
        const prevRelevant = prevName ? isSyncRelevantRelPath(prevName, items) : false;
        if (!curRelevant && !prevRelevant)
            continue;
        if (st === 'removed') {
            if (curRelevant) {
                pathsToRemoveInStage.add(fname);
                if (!fname.startsWith('roles/'))
                    trackedRemovedForProd.add(fname);
            }
            continue;
        }
        if (st === 'renamed' && prevRelevant && prevName !== fname) {
            pathsToRemoveInStage.add(prevName);
            if (!prevName.startsWith('roles/'))
                trackedRemovedForProd.add(prevName);
        }
        if (curRelevant) {
            filesToDownload.push({
                filename: fname,
                sha: String(f.sha || '')
                    .trim()
                    .toLowerCase(),
            });
        }
    }
    if (filesToDownload.length > MAX_INCREMENTAL_COMPARE_FILES)
        return null;
    // 确保 package.json 始终与远端 headSha 对齐
    if (!filesToDownload.some((x) => x.filename === 'package.json')) {
        filesToDownload.push({ filename: 'package.json', sha: '' });
    }
    return { pathsToRemoveInStage, trackedRemovedForProd, filesToDownload };
}
async function compareRelease({ slug, baseSha, headSha, fetchImpl }) {
    const cmpRes = await fetchImpl(`https://api.github.com/repos/${slug}/compare/${encodeURIComponent(baseSha)}...${encodeURIComponent(headSha)}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agy-hakimipara-updater' },
        signal: AbortSignal.timeout(15_000),
    });
    if (!cmpRes || !cmpRes.ok)
        return null;
    const cmpJson = await cmpRes.json();
    if (!cmpJson || cmpJson.status !== 'ahead' || Number(cmpJson.behind_by || 0) !== 0)
        return null;
    if (cmpJson.merge_base_commit?.sha &&
        String(cmpJson.merge_base_commit.sha).toLowerCase() !== String(baseSha).toLowerCase()) {
        return null;
    }
    // GitHub Compare API 单页最多返回 300 个变更项；纯删除项无需下载，允许最多 280 个比较项且实际需下载文件 <= 120
    if (!Array.isArray(cmpJson.files) || cmpJson.files.length > 280)
        return null;
    return cmpJson.files;
}
// Incremental staging can yield between probes. The synchronous final commit
// verifier uses the same manifests but must not yield between check and swap.
export async function verifyStagedFiles(root) {
    const pkg = path.join(root, 'package.json');
    let version = '0.0.0';
    try {
        const parsed = JSON.parse(await fs.promises.readFile(pkg, 'utf8'));
        version = String(parsed?.version || version);
    }
    catch (cause) {
        if (!(cause instanceof SyntaxError))
            throw cause;
        fallbackChannel.publish('self-updater:lookup:verifyStagingIntegrity.parse', cause);
    }
    const full = compareVersions(version, '4.5.0') >= 0 ||
        await fs.promises.access(path.join(root, 'public', 'partials')).then(() => true, () => false);
    const manifest = full ? REQUIRED_RUNTIME_FILES : MINIMAL_CORE_VERIFY_FILES;
    const batch = 16;
    for (let start = 0; start < manifest.length; start += batch) {
        const results = await Promise.all(manifest.slice(start, start + batch).map(parts => fs.promises.stat(path.join(root, ...parts)).then(stat => stat.size !== 0, () => false)));
        const missing = results.indexOf(false);
        if (missing >= 0) {
            throw new Error(`下载的更新包不完整：缺失或空文件 ${manifest[start + missing].join('/')}`);
        }
    }
}
export async function tryIncrementalPatchToStaging({ slug, baseDir, baseSha, headSha, tmpBase, fetchImpl = proxyAwareFetch, onDownloadProgress = null, }, items) {
    if (!baseDir)
        return null;
    if (!/^[0-9a-f]{40}$/i.test(String(baseSha || '')) || !/^[0-9a-f]{40}$/i.test(String(headSha || '')))
        return null;
    if (String(baseSha).toLowerCase() === String(headSha).toLowerCase())
        return null;
    try {
        await verifyStagedFiles(baseDir);
    }
    catch {
        return null;
    }
    const incStagingDir = path.join(tmpBase, 'staging-incremental');
    try {
        const files = await compareRelease({ slug, baseSha, headSha, fetchImpl });
        if (!files)
            return null;
        const plan = planIncrementalFiles(files, items);
        if (!plan)
            return null;
        const { pathsToRemoveInStage, trackedRemovedForProd, filesToDownload } = plan;
        await fs.promises.mkdir(incStagingDir, { recursive: true });
        const copyFilter = createRelativeSyncFilter(baseDir);
        for (const rel of items) {
            const srcItem = path.join(baseDir, rel);
            const found = await fs.promises.lstat(srcItem).catch((cause) => {
                if (cause.code !== 'ENOENT')
                    throw cause;
                return null;
            });
            if (found)
                await copyToStage(srcItem, path.join(incStagingDir, rel), incStagingDir, copyFilter);
        }
        const rootResolved = path.resolve(incStagingDir);
        for (const rmRel of pathsToRemoveInStage) {
            const target = path.resolve(rootResolved, ...rmRel.split('/'));
            const relChk = path.relative(rootResolved, target);
            if (!relChk || relChk.startsWith('..') || path.isAbsolute(relChk))
                continue;
            try {
                await fs.promises.rm(target, { recursive: true, force: true });
            }
            catch (cause) {
                fallbackChannel.publish('self-updater:cleanup:tryIncrementalPatchToStaging.rmSync', cause);
            }
        }
        let completedCount = 0;
        let downloadedBytes = 0;
        const startedAt = Date.now();
        if (typeof onDownloadProgress === 'function') {
            onDownloadProgress({
                percent: 26,
                downloadedBytes: 0,
                totalBytes: 0,
                speedBps: 0,
                detail: `检测到差量更新，正在极速同步 ${filesToDownload.length} 个变更文件…`,
                lastDataAt: startedAt,
            });
        }
        let cursor = 0;
        const workerCount = Math.min(INCREMENTAL_CONCURRENCY, Math.max(1, filesToDownload.length));
        // Stop assigning work on failure. In-flight writes must finish before cleanup.
        async function worker() {
            while (cursor < filesToDownload.length) {
                const idx = cursor;
                cursor += 1;
                const item = filesToDownload[idx];
                const buf = await fetchSingleIncrementalFile({
                    slug,
                    headSha,
                    relPosix: item.filename,
                    expectedBlobSha: item.sha,
                    fetchImpl,
                });
                const dstPath = path.resolve(rootResolved, ...item.filename.split('/'));
                const relChk = path.relative(rootResolved, dstPath);
                if (!relChk || relChk.startsWith('..') || path.isAbsolute(relChk)) {
                    throw new Error(`拒绝越界增量路径: ${item.filename}`);
                }
                await fs.promises.mkdir(path.dirname(dstPath), { recursive: true });
                await fs.promises.writeFile(dstPath, buf);
                trackedRemovedForProd.delete(item.filename);
                completedCount += 1;
                downloadedBytes += buf.byteLength;
                if (typeof onDownloadProgress === 'function') {
                    const now = Date.now();
                    const speedBps = Math.round((downloadedBytes * 1000) / Math.max(100, now - startedAt));
                    const pct = 26 + Math.round((completedCount / Math.max(1, filesToDownload.length)) * 35);
                    onDownloadProgress({
                        percent: Math.min(61, pct),
                        downloadedBytes,
                        totalBytes: 0,
                        speedBps,
                        detail: `正在增量同步变更文件 (${completedCount}/${filesToDownload.length})…`,
                        lastDataAt: now,
                    });
                }
            }
        }
        const outcomes = await Promise.allSettled(Array.from({ length: workerCount }, () => worker().catch((error) => {
            cursor = filesToDownload.length;
            throw error;
        })));
        const failure = outcomes.find((outcome) => outcome.status === 'rejected');
        if (failure)
            throw failure.reason;
        await verifyStagedFiles(incStagingDir);
        return {
            method: 'incremental-patch',
            stagingDir: incStagingDir,
            changedFilesCount: filesToDownload.length,
            removedRelPaths: [...trackedRemovedForProd],
        };
    }
    catch {
        try {
            await fs.promises.rm(incStagingDir, { recursive: true, force: true });
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:cleanup:tryIncrementalPatchToStaging.rmSync', cause);
        }
        return null;
    }
}
