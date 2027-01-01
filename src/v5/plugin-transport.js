import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createPluginWorkQuota } from '../extensions/work-quota.js';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { parsePlatformKey } from '../platform-key.js';
import { downloadOfficialAssetOnHost } from './plugin-assets.js';
import { handleHostRecapCall } from './group-recap-stats.js';
function setStreamRef(stream, op) {
    if (!stream)
        return;
    const method = Reflect.get(stream, op);
    if (typeof method === 'function')
        Reflect.apply(method, stream, []);
}
const MAX_IPC_LINE_BYTES = 8 * 1024 * 1024;
const inFlightHostAssetDownloads = new Map();
function createHostState() {
    return {
        child: null,
        closed: false,
        rpcSeq: 0,
        stdoutBuf: '',
        cachedManifests: [],
        loadPlan: null,
        resources: null,
        restoring: null,
        retryAt: 0,
        recoveries: 0,
        timeouts: 0,
        failures: 0,
        samples: new Map(),
        lastExitPromise: Promise.resolve(),
    };
}
function createServices(host) {
    const pending = new Map();
    const workQuota = createPluginWorkQuota();
    const activeHostDownloads = new Set();
    const activeGroupSessions = new Map();
    function recordTimings(rows) {
        if (!Array.isArray(rows))
            return;
        for (const row of rows) {
            if (!row || typeof row.pluginId !== 'string' || !Number.isFinite(row.ms) || row.ms < 0)
                continue;
            const series = host.samples.get(row.pluginId) || [];
            if (series.length >= 128)
                series.shift();
            series.push({ ms: row.ms, failed: row.failed === true });
            host.samples.set(row.pluginId, series);
        }
    }
    function diagnostics() {
        const state = host.closed
            ? 'closed'
            : host.restoring
                ? 'recovering'
                : host.retryAt > Date.now()
                    ? 'backoff'
                    : !host.loadPlan
                        ? 'idle'
                        : host.child
                            ? 'ready'
                            : 'offline';
        const plugins = [];
        for (const [id, rows] of host.samples) {
            const values = rows.map((r) => r.ms).sort((a, b) => a - b);
            const percentile = (p) => Math.round((values[Math.ceil(values.length * p) - 1] ?? 0) * 100) / 100;
            plugins.push({
                id,
                count: rows.length,
                errors: rows.filter((r) => r.failed).length,
                p50: percentile(0.5),
                p95: percentile(0.95),
            });
        }
        return {
            state,
            workQuota: workQuota.snapshot(),
            recoveries: host.recoveries,
            timeouts: host.timeouts,
            failures: host.failures,
            pending: pending.size,
            plugins,
            resources: host.resources && { ...host.resources },
        };
    }
    function canonicalGroupLeaseKey(rawKey) {
        const parsed = parsePlatformKey(String(rawKey ?? '').trim());
        return parsed?.kind === 'group' && parsed.id ? parsed.key : '';
    }
    function extractActiveGroupSessionKey(method, params) {
        if (method !== 'runCommand' && method !== 'testCommand' && method !== 'runHook' && method !== 'observeMessage') {
            return '';
        }
        return canonicalGroupLeaseKey(params?.ctx?.sessionKey);
    }
    function acquireGroupSessionLease(leaseKey) {
        if (!leaseKey)
            return;
        activeGroupSessions.set(leaseKey, (activeGroupSessions.get(leaseKey) || 0) + 1);
    }
    function releaseGroupSessionLease(leaseKey) {
        if (!leaseKey)
            return;
        const next = (activeGroupSessions.get(leaseKey) || 0) - 1;
        if (next <= 0)
            activeGroupSessions.delete(leaseKey);
        else
            activeGroupSessions.set(leaseKey, next);
    }
    return {
        pending,
        workQuota,
        activeHostDownloads,
        activeGroupSessions,
        recordTimings,
        diagnostics,
        canonicalGroupLeaseKey,
        releaseGroupSessionLease,
        extractActiveGroupSessionKey,
        acquireGroupSessionLease,
    };
}
function createLifecycle(host, { pending, activeHostDownloads, activeGroupSessions }) {
    function writeChildStdin(proc, payloadObj) {
        if (host.child !== proc || proc.killed || proc.exitCode !== null)
            return false;
        if (!proc.stdin || proc.stdin.destroyed || !proc.stdin.writable)
            return false;
        try {
            proc.stdin.write(`${JSON.stringify(payloadObj)}\n`, 'utf8');
            return true;
        }
        catch {
            return false;
        }
    }
    function syncChildRefState(proc = host.child) {
        if (!proc)
            return;
        if (pending.size > 0) {
            proc.ref?.();
            setStreamRef(proc.stdout, 'ref');
        }
        else {
            proc.unref?.();
            setStreamRef(proc.stdin, 'unref');
            setStreamRef(proc.stdout, 'unref');
            setStreamRef(proc.stderr, 'unref');
        }
    }
    function killChild(reason = 'sandbox terminated', errMeta = null) {
        const proc = host.child;
        host.child = null;
        host.resources = null;
        host.stdoutBuf = '';
        activeGroupSessions.clear();
        for (const ac of activeHostDownloads) {
            try {
                ac.abort(new Error(reason));
            }
            catch (cause) {
                fallbackChannel.publish('plugin-host:cleanup:killChild.abort', cause);
            }
        }
        activeHostDownloads.clear();
        for (const [, entry] of pending.entries()) {
            clearTimeout(entry.timer);
            const err = new Error(reason);
            if (errMeta && typeof errMeta === 'object')
                Object.assign(err, errMeta);
            entry.reject(err);
        }
        pending.clear();
        if (proc) {
            const waitExit = proc.exitCode !== null
                ? Promise.resolve()
                : new Promise((resolve) => {
                    let settled = false;
                    const finish = () => {
                        if (settled)
                            return;
                        settled = true;
                        clearTimeout(guard);
                        resolve();
                    };
                    const guard = setTimeout(finish, 1500);
                    proc.once('exit', finish);
                    proc.once('close', finish);
                    proc.once('error', finish);
                });
            try {
                proc.stdin?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('plugin-host:cleanup:killChild.destroy', cause);
            }
            try {
                proc.stdout?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('plugin-host:cleanup:killChild.destroy', cause);
            }
            try {
                proc.stderr?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('plugin-host:cleanup:killChild.destroy', cause);
            }
            try {
                proc.kill('SIGKILL');
            }
            catch {
                try {
                    proc.kill();
                }
                catch (cause) {
                    fallbackChannel.publish('plugin-host:cleanup:killChild.kill', cause);
                }
            }
            host.lastExitPromise = waitExit;
        }
        return host.lastExitPromise;
    }
    return { killChild, writeChildStdin, syncChildRefState };
}
function handleDownload(proc, msg, { sandboxHomeDir, targetDir, fetchImpl, downloadConnectTimeoutMs, downloadChunkIdleTimeoutMs }, { activeHostDownloads }, { writeChildStdin }) {
    const callId = msg.hostCallId;
    const reqAssetId = String(msg.params?.assetId || '').trim();
    const resolvedHome = sandboxHomeDir ? path.resolve(String(sandboxHomeDir)) : '';
    const dlBase = resolvedHome && resolvedHome !== targetDir ? path.join(resolvedHome, '.hakimi-downloads') : path.join(os.tmpdir(), 'hakimi-plugin-downloads');
    const dedupKey = `${dlBase}::${reqAssetId}`;
    let sharedEntry = inFlightHostAssetDownloads.get(dedupKey);
    if (!sharedEntry) {
        const ac = new AbortController();
        activeHostDownloads.add(ac);
        const entry = {
            promise: downloadOfficialAssetOnHost({
                assetId: reqAssetId,
                stagingDir: dlBase,
                fetchImpl,
                connectTimeoutMs: downloadConnectTimeoutMs,
                chunkIdleTimeoutMs: downloadChunkIdleTimeoutMs,
                signal: ac.signal,
            }),
            waiters: 0,
            copiedAny: false,
            sharedTempPath: '',
        };
        entry.promise = entry.promise
            .then((dlRes) => {
            entry.sharedTempPath = dlRes?.tempFilePath || '';
            return dlRes;
        })
            .finally(() => {
            activeHostDownloads.delete(ac);
            inFlightHostAssetDownloads.delete(dedupKey);
        });
        sharedEntry = entry;
        inFlightHostAssetDownloads.set(dedupKey, sharedEntry);
    }
    sharedEntry.waiters += 1;
    void sharedEntry.promise
        .then((dlRes) => {
        let replyPayload = dlRes;
        if (dlRes?.tempFilePath && fs.existsSync(dlRes.tempFilePath)) {
            const copyPath = `${dlRes.tempFilePath}.${callId}.part`;
            try {
                fs.copyFileSync(dlRes.tempFilePath, copyPath);
                replyPayload = { ...dlRes, tempFilePath: copyPath };
                sharedEntry.copiedAny = true;
            }
            catch (cause) {
                fallbackChannel.publish('plugin-host:write:ensureChild.copyFileSync', cause);
            }
        }
        if (!writeChildStdin(proc, { hostReplyId: callId, ok: true, result: replyPayload })) {
            if (replyPayload?.tempFilePath && replyPayload !== dlRes) {
                try {
                    fs.unlinkSync(replyPayload.tempFilePath);
                }
                catch (cause) {
                    fallbackChannel.publish('plugin-host:cleanup:ensureChild.unlinkSync', cause);
                }
            }
        }
    })
        .catch((dlErr) => {
        writeChildStdin(proc, {
            hostReplyId: callId,
            ok: false,
            error: dlErr?.message || String(dlErr),
        });
    })
        .finally(() => {
        sharedEntry.waiters -= 1;
        if (sharedEntry.waiters <= 0 && sharedEntry.copiedAny && sharedEntry.sharedTempPath) {
            try {
                fs.unlinkSync(sharedEntry.sharedTempPath);
            }
            catch (cause) {
                fallbackChannel.publish('plugin-host:cleanup:ensureChild.unlinkSync', cause);
            }
        }
    });
}
// Only retain known categories. Third-party stderr can contain credentials or private paths.
const sandboxFailure = /\b(?:ERR_ACCESS_DENIED|ERR_MODULE_NOT_FOUND|ERR_REQUIRE_ESM|ERR_DLOPEN_FAILED|ERR_WORKER_OUT_OF_MEMORY|MODULE_NOT_FOUND|EACCES|ENOENT|EPERM|EBUSY|EMFILE|EPIPE|ENOMEM|SyntaxError|RangeError|ReferenceError|TypeError|heap out of memory)\b/;
function observeWorkerErrors(proc, log) {
    let category = 'none';
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
        const next = sandboxFailure.exec(chunk)?.[0] ?? (category === 'none' ? 'unclassified' : category);
        if (category !== next) {
            category = next;
            log(`[plugin-host] stderr: ${category}`);
        }
    });
    return () => category;
}
function createWorker(host, options, services, lifecycle) {
    const { spawnWorker, log, getGroupMemberName, getGroupMembers } = options;
    const { canonicalGroupLeaseKey, activeGroupSessions, pending, releaseGroupSessionLease, recordTimings } = services;
    const { killChild, syncChildRefState, writeChildStdin } = lifecycle;
    function ensureChild() {
        if (host.child && host.child.exitCode === null && !host.child.killed)
            return host.child;
        const proc = spawnWorker();
        proc.stdin?.on?.('error', () => { });
        proc.unref?.();
        setStreamRef(proc.stdin, 'unref');
        setStreamRef(proc.stdout, 'unref');
        setStreamRef(proc.stderr, 'unref');
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', (chunk) => {
            if (host.child !== proc)
                return;
            host.stdoutBuf += chunk;
            if (Buffer.byteLength(host.stdoutBuf, 'utf8') > MAX_IPC_LINE_BYTES) {
                log(`[plugin-host] 🛡️ 扩展沙箱单行输出超过 ${MAX_IPC_LINE_BYTES} bytes 上限，已强制终止子进程`);
                killChild('plugin stdout line overflow', { code: 'EPLUGIN_STDOUT_OVERFLOW' });
                return;
            }
            let idx;
            while ((idx = host.stdoutBuf.indexOf('\n')) !== -1) {
                const line = host.stdoutBuf.slice(0, idx).trim();
                host.stdoutBuf = host.stdoutBuf.slice(idx + 1);
                if (!line)
                    continue;
                let msg;
                try {
                    msg = JSON.parse(line);
                }
                catch {
                    continue;
                }
                if (msg?.hostCallId != null && msg.hostMethod === 'downloadOfficialAsset') {
                    handleDownload(proc, msg, options, services, lifecycle);
                    continue;
                }
                if (handleHostRecapCall(msg, options.sandboxHomeDir, pending, () => !host.closed && host.child === proc, result => writeChildStdin(proc, { hostReplyId: msg.hostCallId, ok: true, result }), options.sendGroupImage))
                    continue;
                if (msg && msg.hostCallId != null && (msg.hostMethod === 'getGroupMemberName' || msg.hostMethod === 'getGroupMembers')) {
                    const callId = msg.hostCallId;
                    const reqLeaseKey = canonicalGroupLeaseKey(msg.params?.sessionKey);
                    const leaseAllowed = Boolean(reqLeaseKey) && (activeGroupSessions.get(reqLeaseKey) || 0) > 0;
                    const isNameLookup = msg.hostMethod === 'getGroupMemberName';
                    const emptyResult = isNameLookup ? '' : [];
                    if (!leaseAllowed) {
                        writeChildStdin(proc, { hostReplyId: callId, ok: true, result: emptyResult });
                        continue;
                    }
                    Promise.resolve()
                        .then(async () => {
                        if (isNameLookup) {
                            const uid = String(msg.params?.userId ?? '').trim();
                            if (!uid || uid.toLowerCase() === 'all' || typeof getGroupMemberName !== 'function')
                                return '';
                            const name = await getGroupMemberName(reqLeaseKey, uid);
                            return typeof name === 'string' ? name : '';
                        }
                        if (typeof getGroupMembers !== 'function')
                            return [];
                        const list = await getGroupMembers(reqLeaseKey);
                        return Array.isArray(list) ? list : [];
                    })
                        .then((resVal) => {
                        writeChildStdin(proc, { hostReplyId: callId, ok: true, result: resVal });
                    })
                        .catch(() => {
                        writeChildStdin(proc, { hostReplyId: callId, ok: true, result: emptyResult });
                    });
                    continue;
                }
                const waiter = pending.get(msg?.id);
                if (!waiter)
                    continue;
                pending.delete(msg.id);
                releaseGroupSessionLease(waiter.leasedGroupKey);
                clearTimeout(waiter.timer);
                syncChildRefState(proc);
                if (msg.resources && Number.isFinite(msg.resources.rss) && Number.isFinite(msg.resources?.cpuMs)) {
                    host.resources = { rss: msg.resources.rss, cpuMs: msg.resources.cpuMs, sampledAt: Date.now() };
                }
                recordTimings(msg.timings);
                if (msg.ok)
                    waiter.resolve(msg.result);
                else
                    waiter.reject(new Error(msg.error || 'plugin rpc error'));
            }
        });
        const started = Date.now();
        const stderr = observeWorkerErrors(proc, log);
        proc.on('exit', (code, signal) => {
            if (host.child === proc) {
                const methods = new Set(Array.from(pending.values(), entry => entry.method));
                const detail = `rpc=${[...methods].join(',')} pending=${pending.size} stderr=${stderr()} elapsedMs=${Date.now() - started}`;
                killChild(`plugin sandbox exited (${code ?? signal}) ${detail}`);
            }
        });
        proc.on('error', (err) => {
            if (host.child === proc) {
                killChild(`plugin sandbox error: ${err.code ?? 'unknown'}`);
            }
        });
        host.child = proc;
        return proc;
    }
    return ensureChild;
}
// Recovery must not silently reuse a previous grant for a replacement entry.
async function recoveryIdentity(list, targetDir) {
    const rows = [];
    for (const item of list) {
        if (item.loadFailed || item.skippedDisabled)
            continue;
        const grants = item.hostAccess ?? [];
        let digest = '';
        if (grants.length) {
            const file = path.resolve(targetDir, item.fileName);
            const rel = path.relative(targetDir, file);
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel))
                return null;
            try {
                const hash = createHash('sha256');
                for await (const bytes of fs.createReadStream(file))
                    hash.update(bytes);
                digest = hash.digest('hex');
            }
            catch {
                return null; // An unreadable entry may only be re-admitted by explicit reload.
            }
        }
        rows.push(JSON.stringify([item.id, item.version, item.marketSource?.sha256, item.fileName, grants, digest]));
    }
    return JSON.stringify(rows.sort());
}
export function createPluginRuntime(options) {
    const host = createHostState();
    const services = createServices(host);
    const lifecycle = createLifecycle(host, services);
    const ensureChild = createWorker(host, options, services, lifecycle);
    const { callTimeoutMs, log } = options;
    const { extractActiveGroupSessionKey, pending, releaseGroupSessionLease, acquireGroupSessionLease } = services;
    const { killChild, syncChildRefState, writeChildStdin } = lifecycle;
    const identities = new WeakMap();
    async function restore(plan) {
        await host.lastExitPromise;
        if (host.closed || plan !== host.loadPlan)
            throw new Error('插件加载计划已变更');
        try {
            const manifest = host.cachedManifests;
            const expected = identities.get(manifest);
            if (!expected || await recoveryIdentity(manifest, options.targetDir) !== expected) {
                throw new Error('插件恢复清单不一致，请手动重载');
            }
            if (host.closed || plan !== host.loadPlan)
                throw new Error('插件加载计划已变更');
            const loaded = await dispatch('load', plan);
            if (host.closed || plan !== host.loadPlan)
                throw new Error('插件加载计划已变更');
            if (identities.get(loaded) !== expected)
                throw new Error('插件恢复清单不一致，请手动重载');
            host.recoveries++;
            host.retryAt = 0;
        }
        catch (err) {
            if (!host.closed && plan === host.loadPlan) {
                host.failures++;
                host.retryAt = Date.now() + 3000;
                killChild('plugin recovery failed');
            }
            throw err;
        }
    }
    async function callRpc(method, params = {}, timeoutMs) {
        const plan = host.loadPlan;
        if (plan && (host.restoring || !host.child || host.child.killed || host.child.exitCode !== null)) {
            if (host.closed || Date.now() < host.retryAt)
                throw new Error('插件宿主暂不可用');
            if (!host.restoring) {
                const task = restore(plan).finally(() => {
                    if (host.restoring === task)
                        host.restoring = null;
                });
                host.restoring = task;
            }
            await host.restoring;
            if (!host.child || plan !== host.loadPlan)
                throw new Error('插件宿主已切换');
        }
        return dispatch(method, params, timeoutMs);
    }
    function dispatch(method, params = {}, timeoutMs = callTimeoutMs) {
        if (host.closed)
            return Promise.reject(new Error('plugin host is closed'));
        const proc = ensureChild();
        const id = ++host.rpcSeq;
        const budget = Math.max(200, Number(timeoutMs) || callTimeoutMs);
        const leasedGroupKey = extractActiveGroupSessionKey(method, params);
        const result = new Promise((resolve, reject) => {
            const label = method === 'runAction' && params?.actionId ? `${method}:${params.actionId}` : method;
            const timer = setTimeout(() => {
                pending.delete(id);
                releaseGroupSessionLease(leasedGroupKey);
                host.timeouts++;
                log(`[plugin-host] 🛡️ 扩展沙箱调用 "${label}" 超时 (${budget}ms)，已终止子进程，下次调用时尝试恢复`);
                killChild(`plugin sandbox interrupted because sibling rpc "${label}" timed out (${budget}ms)`, {
                    code: 'EPLUGIN_SIBLING_ABORT',
                    abortedByRpc: label,
                });
                const selfErr = new Error(`plugin rpc "${method}" timed out (${budget}ms)`);
                Object.assign(selfErr, { code: 'EPLUGIN_RPC_TIMEOUT' });
                reject(selfErr);
            }, budget);
            timer.unref?.();
            const recapLease = leasedGroupKey ? randomUUID() : '';
            if (recapLease)
                params = { ...params, ctx: { ...params.ctx, recapLease: { id, key: recapLease } } };
            acquireGroupSessionLease(leasedGroupKey);
            pending.set(id, {
                method,
                resolve: (value) => resolve(value),
                reject,
                timer,
                leasedGroupKey,
                recapLease,
            });
            syncChildRefState(proc);
            if (!writeChildStdin(proc, { id, method, params })) {
                const err = new Error('stdin write failed');
                pending.delete(id);
                releaseGroupSessionLease(leasedGroupKey);
                clearTimeout(timer);
                killChild(err.message);
                reject(err);
            }
        });
        if (method !== 'load')
            return result;
        return result.then(async (rows) => {
            if (Array.isArray(rows))
                identities.set(rows, await recoveryIdentity(rows, options.targetDir));
            return rows;
        });
    }
    return { host, dispatch, callRpc, killChild, diagnostics: services.diagnostics, workQuota: services.workQuota };
}
