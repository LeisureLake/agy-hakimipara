import { fallbackChannel } from './runtime-error-telemetry.js';
/**
 * Antigravity 2.41.0+ 在会话运行中调用 UpdateConversation(archived=true) 会立即以
 * EXECUTOR_TERMINATION_REASON_USER_CANCELED 中止当前推理回合。
 * 对 >= 2.41.0 客户端统一将静默归档推迟至回合结束（IDLE）后再执行。
 */
function archiveVersion(endpoint) {
    const version = endpoint?.lsVersion || endpoint?.version || endpoint?.ideVersion;
    if (typeof version !== 'string')
        return undefined;
    const raw = version.trim();
    const m = /^(\d+)\.(\d+)(?:\.\d+)?(?:[-+][\w.-]+)?$/.exec(raw);
    if (!m)
        return undefined;
    const major = Number(m[1]);
    const minor = Number(m[2]);
    return major > 2 || (major === 2 && minor >= 41);
}
// Every live write, retry, cleanup and turn uses this policy, including hosts not yet known.
export function shouldDeferArchiveUntilIdle(endpoint, request) {
    // v4 supports a detached caller-owned adapter via the virtual client-ls:// scheme.
    // Discovered endpoints always carry source, including the injected host profile.
    if (request && request !== globalThis.fetch && endpoint?.address &&
        !('source' in endpoint || 'version' in endpoint || 'lsVersion' in endpoint || 'ideVersion' in endpoint))
        return false;
    return archiveVersion(endpoint) ?? true;
}
// v4 exposes a version predicate on a bare descriptor ({} or {lsVersion}).
// Such a descriptor is not a live endpoint and cannot authorize a write.
export function archiveHintForLegacyCaller(endpoint) {
    if (endpoint && Object.keys(endpoint).every(k => k === 'lsVersion'))
        return archiveVersion(endpoint) ?? false;
    return shouldDeferArchiveUntilIdle(endpoint);
}
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
// Serialize annotations per endpoint/conversation. No titles, ids or tokens enter metrics.
const lanes = new Map();
const superseded = { ok: false, superseded: true };
export function archiveWriter(write, { merge = true, timeline = {} } = {}) {
    let lane = null, key, generation;
    const current = () => lane && lane.generation === generation;
    function release() {
        if (!lane)
            return;
        lane.users--;
        if (!lane.users && !lane.tail)
            lanes.delete(key);
        lane = null;
    }
    function bind(endpoint, id) {
        const next = JSON.stringify([endpoint.address, id]);
        if (lane && next === key)
            return;
        release();
        key = next;
        lane = lanes.get(key) ?? { generation: 0, version: 0, users: 0 };
        lanes.set(key, lane);
        lane.users++;
        generation = ++lane.generation;
    }
    function update(endpoint, id, archived, options = {}, reapply = false) {
        bind(endpoint, id);
        if (!current())
            return Promise.resolve(superseded);
        const owner = lane;
        const epoch = generation;
        const signature = JSON.stringify([epoch, archived, options.title, options.tags]);
        if (merge && !reapply && owner.tail && owner.signature === signature) {
            timeline.mergedWrites = (timeline.mergedWrites || 0) + 1;
            return owner.tail;
        }
        const version = ++owner.version;
        const valid = () => owner.generation === epoch && owner.version === version;
        const perform = async () => {
            if (!valid())
                return superseded;
            const start = Date.now();
            timeline.archiveWrites = (timeline.archiveWrites || 0) + 1;
            let result;
            try {
                result = await write(endpoint, id, archived, options, valid);
            }
            catch {
                result = { ok: false };
            }
            finally {
                timeline.archiveMs = (timeline.archiveMs || 0) + Date.now() - start;
            }
            if (valid() && !result?.ok)
                timeline.archiveFailures = (timeline.archiveFailures || 0) + 1;
            timeline.refreshStats?.();
            if (!valid())
                return superseded;
            return result;
        };
        const nextKey = key;
        const pending = (owner.tail || Promise.resolve()).then(perform).finally(() => {
            if (owner.tail !== pending)
                return;
            owner.tail = null;
            if (!owner.users)
                lanes.delete(nextKey);
        });
        owner.signature = signature;
        owner.tail = pending;
        return pending;
    }
    return { bind, update, release, current };
}
// Diagnostic only. A disk append must identify the exact new USER_INPUT and its response.
// No callbacks, cursor advancement, extra model requests or tool dispatch during submission.
export function observePendingSubmit({ baseline, read, watch, prompt, cancelled, timeline }) {
    const from = baseline.length;
    const previous = baseline.at(-1);
    if (!previous || !prompt)
        return () => { };
    let closed = false, invalid = false, observedAt = 0, candidate, watcher;
    const inspect = () => {
        if (invalid || cancelled())
            return;
        const entries = read();
        if (entries !== baseline || entries.length < from || entries[from - 1] !== previous) {
            invalid = true;
            return;
        }
        const input = entries[from];
        if (!input)
            return;
        if (input.type !== 'USER_INPUT' || input.content !== prompt
            || !(Number(input.step_index) > Number(previous.step_index))) {
            invalid = true;
            return;
        }
        for (let i = from + 1; i < entries.length; i++) {
            const row = entries[i];
            if (row.type === 'USER_INPUT' || row.type === 'ERROR_MESSAGE') {
                invalid = true;
                return;
            }
            if (!observedAt && row.type === 'PLANNER_RESPONSE' && !row.tool_calls?.length
                && Number(row.step_index) > Number(input.step_index) && typeof row.content === 'string' && row.content.trim()) {
                observedAt = Date.now();
                candidate = row;
            }
        }
        if (candidate && !entries.includes(candidate, from + 1))
            invalid = true;
    };
    const timer = setTimeout(async () => {
        try {
            watcher = watch();
            while (!closed && !invalid && !cancelled()) {
                inspect();
                if (invalid || observedAt)
                    break;
                await watcher.wait(150);
            }
        }
        catch {
            invalid = true;
        }
        finally {
            watcher?.close();
        }
    }, 80);
    return (confirmedAt) => {
        closed = true;
        clearTimeout(timer);
        watcher?.close();
        if (!confirmedAt || cancelled() || !observedAt || observedAt >= confirmedAt)
            return;
        try {
            inspect();
        }
        catch {
            return;
        }
        if (invalid)
            return;
        timeline.observed = 1;
        timeline.observedLeadMs = confirmedAt - observedAt;
    };
}
// Only the turn that created the disposable session may remove it. Never
// enumerate user history or infer ownership from a conversation title.
export async function cleanupSemanticTurn({ enabled, fresh, sessionKey, id, current, rpc }) {
    if (enabled !== true || !fresh || sessionKey !== 'semantic-aux' || !id || !current())
        return false;
    try {
        const info = await rpc('product.v1.ConversationService/GetConversation', { conversationId: id });
        const conv = info?.conversation ?? info;
        const annotations = conv?.annotations;
        const tags = annotations?.tags;
        if ((conv?.conversationId ?? conv?.id ?? id) !== id
            || (info?.state?.runState ?? conv?.state?.runState) !== 'RUN_STATE_IDLE'
            || annotations?.archived !== true || annotations.title !== '[QQ猫猫] semantic-aux'
            || !Array.isArray(tags) || tags.length !== 2
            || !tags.includes('qq-cat') || !tags.includes('semantic-aux') || !current())
            return false;
        await rpc('exa.language_server_pb.LanguageServerService/DeleteCascadeTrajectory', { cascadeId: id });
        return true;
    }
    catch {
        // Older clients may not expose conversation metadata. Keep the archive.
        return false;
    }
}
const UUID_LIKE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAT_OWNED_TAGS = new Set(['qq-cat', 'semantic-aux', 'im-task']);
function collectIdsFromJsonValue(val, outSet, depth = 0) {
    if (!val || depth > 6)
        return;
    if (typeof val === 'string') {
        const s = val.trim();
        if (UUID_LIKE_RE.test(s) || (s.length >= 12 && !s.includes('/') && !s.includes(' ') && !s.includes(':'))) {
            outSet.add(s);
        }
        return;
    }
    if (Array.isArray(val)) {
        for (const item of val)
            collectIdsFromJsonValue(item, outSet, depth + 1);
        return;
    }
    if (typeof val === 'object') {
        for (const [k, v] of Object.entries(val)) {
            if (typeof v === 'string' && /(?:id|conv|cascade|session)$/i.test(k)) {
                const s = v.trim();
                if (s)
                    outSet.add(s);
            }
            else if (v && typeof v === 'object') {
                collectIdsFromJsonValue(v, outSet, depth + 1);
            }
        }
    }
}
function removeIdFromRegistryFile(regFile, targetId) {
    try {
        const parsed = JSON.parse(fs.readFileSync(regFile, 'utf8'));
        if (!Array.isArray(parsed?.conversationIds) || !parsed.conversationIds.includes(targetId))
            return false;
        const nextIds = parsed.conversationIds.filter((id) => id !== targetId);
        const tmp = `${regFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify({ updatedAt: Date.now(), conversationIds: nextIds }, null, 2)}\n`, { mode: 0o600 });
        fs.renameSync(tmp, regFile);
        return true;
    }
    catch {
        return false;
    }
}
function conversationUpdatedAt(conv, info) {
    const rawTs = conv?.state?.updateTime
        || conv?.state?.lastModifiedTime
        || conv?.updateTime
        || conv?.updatedAt
        || conv?.lastModifiedTime
        || conv?.metadata?.createTime
        || info?.state?.updateTime
        || info?.updateTime
        || '';
    return Date.parse(String(rawTs));
}
function refreshBindings(getActiveIds, protectedIds) {
    if (!getActiveIds)
        return true;
    try {
        for (const id of getActiveIds())
            protectedIds.add(id);
        return true;
    }
    catch (cause) {
        fallbackChannel.publish('client-ls-maintenance:cleanup:live-bindings', cause);
        return false;
    }
}
function ownsIdleArchive(info, cid) {
    const conv = info?.conversation ?? info;
    const returnedId = String(conv?.conversationId ?? conv?.id ?? '');
    const runState = String(info?.state?.runState ?? conv?.state?.runState ?? '');
    const annotations = conv?.annotations;
    const tags = Array.isArray(annotations?.tags) ? annotations.tags.map((t) => String(t)) : [];
    const title = String(annotations?.title || '');
    const hasCatOwnership = tags.some((t) => CAT_OWNED_TAGS.has(t))
        || /^\[(?:QQ猫猫|IM远程任务)\]/.test(title);
    return returnedId === cid && runState === 'RUN_STATE_IDLE' && annotations?.archived === true && hasCatOwnership;
}
/**
 * 按白名单登记表清理已废弃归档的猫猫客户端会话（绝不枚举用户历史，绝不触碰活跃会话或用户个人对话）：
 * 1. 仅扫描 `<stateDir>/client-ls-registry.json` 中由本插件亲手登记的会话 ID；
 * 2. 自动排除 `activeIds` 及 `<stateDir>/agy-sessions.json` 中所有活跃与预热池会话；
 * 3. 逐条调 `ConversationService/GetConversation` 严格核验 `RUN_STATE_IDLE` + `archived === true` + 猫猫专属标签/标题前缀；
 * 4. 支持按 `maxAgeMs` 保留近期归档（`maxAgeMs = 0` 表示控制台手动一键全清），清理后同步移出登记表。
 */
export async function cleanupArchivedCatConversations({ stateDir = '', activeIds = [], getActiveIds, maxAgeMs = 0, endpoint = null, discoverClientLanguageServer, callClientLsRpc, unregisterSandbox = null, fetchImpl = fetch, nowFn = () => Date.now(), log = () => { }, } = {}) {
    const summary = createCleanupReport();
    if (!stateDir)
        return { ...summary, ok: false, error: 'stateDir 未配置' };
    const absStateDir = path.resolve(String(stateDir));
    const regFile = path.join(absStateDir, 'client-ls-registry.json');
    let candidateIds = [];
    try {
        const reg = JSON.parse(await fs.promises.readFile(regFile, 'utf8'));
        if (Array.isArray(reg?.conversationIds)) {
            candidateIds = [...new Set(reg.conversationIds.map((x) => String(x || '').trim()).filter(Boolean))];
        }
    }
    catch (cause) {
        if (cause?.code === 'ENOENT')
            return summary;
        return { ...summary, ok: false, error: '读取 client-ls-registry.json 失败' };
    }
    if (candidateIds.length === 0)
        return summary;
    const protectedIds = new Set((Array.isArray(activeIds) ? activeIds : []).map((x) => String(x || '').trim()).filter(Boolean));
    if (!refreshBindings(getActiveIds, protectedIds))
        return { ...summary, ok: false, error: '无法确认实时会话，已停止清理' };
    const sessionsFile = path.join(absStateDir, 'agy-sessions.json');
    try {
        const sessData = JSON.parse(await fs.promises.readFile(sessionsFile, 'utf8'));
        collectIdsFromJsonValue(sessData, protectedIds);
    }
    catch (cause) {
        if (cause?.code !== 'ENOENT') {
            fallbackChannel.publish('client-ls-maintenance:lookup:cleanupArchivedCatConversations.parse', cause);
            return { ...summary, ok: false, error: '读取 agy-sessions.json 失败' };
        }
    }
    if (typeof callClientLsRpc !== 'function') {
        return { ...summary, ok: false, error: '缺少 callClientLsRpc 实现' };
    }
    const ep = endpoint || (typeof discoverClientLanguageServer === 'function'
        ? await discoverClientLanguageServer({ force: false, fetchImpl })
        : null);
    if (!ep?.address) {
        return { ...summary, ok: false, error: '未连接到本机 Antigravity 客户端内置引擎 (Language Server)' };
    }
    const minAgeMs = Math.max(0, Number(maxAgeMs) || 0);
    const nowMs = nowFn();
    const unregister = (cid) => {
        if (typeof unregisterSandbox === 'function') {
            try {
                unregisterSandbox(absStateDir, cid);
            }
            catch (cause) {
                fallbackChannel.publish('client-ls-maintenance:fallback:unregister.unregisterSandbox', cause);
            }
        }
        removeIdFromRegistryFile(regFile, cid);
    };
    for (const cid of candidateIds) {
        summary.scanned += 1;
        if (protectedIds.has(cid)) {
            summary.skippedActive += 1;
            continue;
        }
        let info;
        try {
            info = await callClientLsRpc(ep, 'product.v1.ConversationService/GetConversation', { conversationId: cid }, 5000, fetchImpl);
        }
        catch (err) {
            const msg = String(err?.message || err || '');
            if (/not[\s_]*found|404|does not exist|no conversation/i.test(msg)) {
                unregister(cid);
                summary.prunedStale += 1;
                continue;
            }
            summary.failed += 1;
            continue;
        }
        const conv = info?.conversation ?? info;
        if (!ownsIdleArchive(info, cid)) {
            summary.skippedUnarchived += 1;
            continue;
        }
        if (minAgeMs > 0) {
            const updatedAtMs = conversationUpdatedAt(conv, info);
            if (!Number.isFinite(updatedAtMs) || (nowMs - updatedAtMs) < minAgeMs) {
                summary.skippedTooRecent += 1;
                continue;
            }
        }
        // A target may have been rebound while GetConversation was in flight.
        if (!refreshBindings(getActiveIds, protectedIds))
            return { ...summary, ok: false, error: '无法确认实时会话，已停止清理' };
        if (protectedIds.has(cid)) {
            summary.skippedActive += 1;
            continue;
        }
        try {
            await callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/DeleteCascadeTrajectory', { cascadeId: cid }, 6000, fetchImpl);
            unregister(cid);
            summary.deleted += 1;
            summary.deletedIds.push(cid);
        }
        catch (err) {
            summary.failed += 1;
            log(`[client-ls] 清理已归档猫猫会话失败 (${cid}): ${String(err?.message || err).slice(0, 140)}`);
        }
    }
    return summary;
}
export function selectOverflowRotatedIds(ids, keepCount = 3) {
    if (!Array.isArray(ids) || ids.length === 0)
        return [];
    const keep = Number.isFinite(Number(keepCount)) ? Math.max(0, Math.min(20, Math.round(Number(keepCount)))) : 3;
    if (ids.length <= keep)
        return [];
    return ids.slice(0, ids.length - keep);
}
export function normalizeRotatedArchiveIds(raw, maxTracked = 50) {
    if (!Array.isArray(raw))
        return [];
    return [...new Set(raw.map((x) => String(x || '').trim()).filter((x) => x && !x.startsWith('ext-')))].slice(-maxTracked);
}
export function appendRotatedArchiveId(session, convId, maxTracked = 50) {
    const cid = String(convId || '').trim();
    if (!session || !cid || cid.startsWith('ext-'))
        return false;
    if (!Array.isArray(session.rotatedArchiveIds))
        session.rotatedArchiveIds = [];
    const idx = session.rotatedArchiveIds.indexOf(cid);
    if (idx !== -1)
        session.rotatedArchiveIds.splice(idx, 1);
    session.rotatedArchiveIds.push(cid);
    if (session.rotatedArchiveIds.length > maxTracked) {
        session.rotatedArchiveIds.splice(0, session.rotatedArchiveIds.length - maxTracked);
    }
    return true;
}
export function isProtectedSessionConversation(convId, sessions, standbyMap) {
    const cid = String(convId || '').trim();
    if (!cid)
        return true;
    if (sessions) {
        for (const s of sessions.values()) {
            if (s?.conversationId === cid)
                return true;
        }
    }
    if (standbyMap) {
        for (const st of standbyMap.values()) {
            if (st?.cascadeId === cid)
                return true;
        }
    }
    return false;
}
export function scheduleSessionRotatedArchivePrune({ session, getContextGuard, isProtected, pruneFn, fetchImpl, homeDir, log, saveState, }) {
    if (!session || getContextGuard?.()?.pruneRotatedArchives !== true || typeof pruneFn !== 'function') {
        return Promise.resolve();
    }
    const prev = session._rotatePruneChain || Promise.resolve();
    const run = prev.catch((cause) => fallbackChannel.publish('client-ls-maintenance:fallback:run', cause)).then(async () => {
        const cg = getContextGuard?.();
        if (cg?.pruneRotatedArchives !== true)
            return;
        const ids = Array.isArray(session.rotatedArchiveIds) ? session.rotatedArchiveIds : [];
        const overflow = selectOverflowRotatedIds(ids, cg.keepRotatedArchives ?? 3);
        if (overflow.length === 0)
            return;
        let changed = false;
        for (const cid of overflow) {
            if (isProtected(cid))
                continue;
            const res = await pruneFn(cid, { enabled: true, isProtected, fetchImpl, homeDir, log });
            if (res?.deleted || res?.gone) {
                const pos = session.rotatedArchiveIds.indexOf(cid);
                if (pos !== -1) {
                    session.rotatedArchiveIds.splice(pos, 1);
                    changed = true;
                }
            }
        }
        if (changed)
            saveState?.();
    });
    session._rotatePruneChain = run;
    return run;
}
export function archiveAndPruneRotatedSession({ session, convId, archiveFn, pruneFn, getContextGuard, isProtected, fetchImpl, homeDir, log, saveState, }) {
    return Promise.resolve(archiveFn(convId, { fetchImpl, homeDir })).then((ok) => {
        if (!ok || !appendRotatedArchiveId(session, convId))
            return undefined;
        saveState?.();
        return getContextGuard?.()?.pruneRotatedArchives === true
            ? scheduleSessionRotatedArchivePrune({ session, getContextGuard, isProtected, pruneFn, fetchImpl, homeDir, log, saveState })
            : undefined;
    }).catch((cause) => fallbackChannel.publish('client-ls-maintenance:fallback:archiveAndPruneRotatedSession.then', cause));
}
// Only remove conversation IDs explicitly registered by this plugin during
// context-guard rotation. Never enumerate user history; verify archived +
// exact ['qq-cat', 'rotated'] tags + RUN_STATE_IDLE before deleting.
export async function cleanupRotatedArchive({ enabled, id, isProtected, rpc }) {
    const cid = String(id || '').trim();
    if (enabled !== true || !cid || typeof rpc !== 'function' || isProtected?.(cid)) {
        return { deleted: false, gone: false };
    }
    let info;
    try {
        info = await rpc('product.v1.ConversationService/GetConversation', { conversationId: cid });
    }
    catch (err) {
        const msg = String(err?.message || err || '');
        const unsupported = /unimplemented|unknown\s+service|method\s+not\s+found|405/i.test(msg);
        const notFound = !unsupported && /\b404\b|not[_\s-]?found|no\s+such\s+conversation/i.test(msg);
        return { deleted: false, gone: notFound };
    }
    const conv = info?.conversation ?? info;
    const annotations = conv?.annotations;
    const tags = annotations?.tags;
    if ((conv?.conversationId ?? conv?.id ?? cid) !== cid
        || (info?.state?.runState ?? conv?.state?.runState) !== 'RUN_STATE_IDLE'
        || annotations?.archived !== true
        || !Array.isArray(tags) || tags.length !== 2
        || !tags.includes('qq-cat') || !tags.includes('rotated')
        || isProtected?.(cid)) {
        return { deleted: false, gone: false };
    }
    try {
        await rpc('exa.language_server_pb.LanguageServerService/DeleteCascadeTrajectory', { cascadeId: cid });
        return { deleted: true, gone: true };
    }
    catch {
        return { deleted: false, gone: false };
    }
}
function createCleanupReport() {
    const summary = {
        ok: true,
        scanned: 0,
        deleted: 0,
        prunedStale: 0,
        skippedActive: 0,
        skippedUnarchived: 0,
        skippedTooRecent: 0,
        failed: 0,
        deletedIds: [],
    };
    return summary;
}
