import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * Antigravity 客户端会话归档、Token 尾探针与 MCP 错误分类器 (src/client-ls/conversation-archiver.js)
 *
 * 从 src/client-ls-runner.js 抽离的会话后置生命周期与轻量诊断工具：
 * - probeTranscriptLastPromptTokens：24KB 尾部极速探针读取最后一步上下文 Token
 * - createClientConversationArchiver：三级降级静默归档/取消归档（ConversationService -> UpdateConversationAnnotations -> DeleteCascadeTrajectory）
 * - shouldRefreshMcpOnToolError：精准区分 MCP 传输断连与正常业务拒绝
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { archiveWriter, cleanupRotatedArchive, shouldDeferArchiveUntilIdle } from '../client-ls-maintenance.js';
import { DAEMON_PRODUCT_DIRS, resolveGeminiRootDirs, resolveGeminiRootDirsAsync, UNSUPPORTED_CONV_SERVICE_ADDRS, isUnsupportedConvServiceError, } from './transcript-and-trajectory.js';
/**
 * 极轻量探测客户端已有会话当前最后一步的真实上下文体积（input_tokens + cache_read_tokens）。
 * 仅读取 transcript.jsonl 尾部最多 24KB，仅供旧 API 必须立即拿到数值时使用。
 */
export function probeTranscriptLastPromptTokens(conversationId, homeDir = os.homedir()) {
    const cid = String(conversationId || '').trim();
    if (!cid || /[/\\]/.test(cid))
        return 0;
    for (const geminiRoot of resolveGeminiRootDirs(homeDir)) {
        for (const prod of DAEMON_PRODUCT_DIRS) {
            const fp = path.join(geminiRoot, prod, 'brain', cid, '.system_generated', 'logs', 'transcript.jsonl');
            try {
                if (!fs.existsSync(fp))
                    continue;
                const st = fs.statSync(fp);
                if (!st.isFile() || st.size === 0)
                    continue;
                const readLen = Math.min(st.size, 24 * 1024);
                const startPos = Math.max(0, st.size - readLen);
                const fd = fs.openSync(fp, 'r');
                let chunk = '';
                try {
                    const buf = Buffer.alloc(readLen);
                    const bytesRead = fs.readSync(fd, buf, 0, readLen, startPos);
                    chunk = buf.subarray(0, bytesRead).toString('utf8');
                }
                finally {
                    fs.closeSync(fd);
                }
                const total = parseTail(chunk);
                if (total > 0)
                    return total;
            }
            catch (cause) {
                fallbackChannel.publish('client-ls.conversation-archiver:cleanup:probeTranscriptLastPromptTokens.closeSync', cause);
            }
        }
    }
    return 0;
}
function parseTail(chunk) {
    const lines = chunk.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i].trim();
        if (!line.startsWith('{') || !line.includes('"PLANNER_RESPONSE"'))
            continue;
        try {
            const obj = JSON.parse(line);
            if (obj?.type === 'PLANNER_RESPONSE') {
                const total = (Number(obj.input_tokens) || 0) + (Number(obj.cache_read_tokens) || 0);
                if (Number.isFinite(total) && total > 0)
                    return total;
            }
        }
        catch (cause) {
            fallbackChannel.publish('client-ls.conversation-archiver:lookup:probeTranscriptLastPromptTokens.parse', cause);
        }
    }
    return 0;
}
async function readStableTail(file) {
    for (let attempt = 0; attempt < 2; attempt++) {
        const fd = await fs.promises.open(file, 'r');
        try {
            const before = await fd.stat();
            if (!before.isFile() || !before.size)
                return 0;
            const length = Math.min(before.size, 24 * 1024);
            const buf = Buffer.alloc(length);
            const { bytesRead } = await fd.read(buf, 0, length, before.size - length);
            const after = await fs.promises.stat(file);
            if (bytesRead === length && before.size === after.size && before.mtimeMs === after.mtimeMs &&
                before.ino === after.ino && before.dev === after.dev && before.ctimeMs === after.ctimeMs)
                return parseTail(buf.toString('utf8'));
        }
        finally {
            await fd.close();
        }
    }
    return 0;
}
// Share one ordered listing within one restore or dashboard refresh only.
export function createTokenBatch(homeDir) {
    let roots;
    return (cid) => probeTranscriptLastPromptTokensAsync(cid, homeDir, roots ??= resolveGeminiRootDirsAsync(homeDir));
}
export async function probeTranscriptLastPromptTokensAsync(conversationId, homeDir = os.homedir(), roots) {
    const cid = String(conversationId || '').trim();
    if (!cid || cid === '.' || cid === '..' || /[/\\]/.test(cid))
        return 0;
    for (const root of await (roots ?? resolveGeminiRootDirsAsync(homeDir))) {
        for (const product of DAEMON_PRODUCT_DIRS) {
            try {
                const total = await readStableTail(path.join(root, product, 'brain', cid, '.system_generated', 'logs', 'transcript.jsonl'));
                if (total > 0)
                    return total;
            }
            catch (cause) {
                if (cause.code !== 'ENOENT')
                    fallbackChannel.publish('client-ls.conversation-archiver:lookup:tokenTail', cause);
            }
        }
    }
    return 0;
}
/**
 * 判断一次 call_mcp_tool 的报错是否属于真正的 MCP 服务缺失或连接/传输故障，
 * 避免工具正常的业务规则拒绝（如 qq_mark_read 沉睡前观察窗口拒绝、钩子拦截、未开启工具等）误触发客户端全量刷新 MCP。
 */
export function shouldRefreshMcpOnToolError(outputText = '') {
    const txt = String(outputText || '').trim();
    if (!txt)
        return false;
    if (/blocked by hook|permission_denied|标记已读失败|不能通过\s*qq_mark_read|agent token 无效|工具未启用|不在当前模式允许范围|参数错误|不能为空|过于频繁|已达.*上限/i.test(txt)) {
        return false;
    }
    return /(?:mcp\s+)?server\b.*not found|unknown\s+(?:mcp\s+)?server|tool\b.*not found|unknown\s+tool|client\s+closed|connection\s+closed|transport\s+closed|not\s+connected|not\s+initialized|failed\s+to\s+(?:connect|start|initialize)|econnrefused|econnreset|socket\s+hang\s+up|broken\s+pipe|\beof\b|spawn\b.*\benoent\b/i.test(txt);
}
function createAnnotationWriter(callClientLsRpc) {
    async function idleForArchive(endpoint, conversationId, fetchImpl) {
        try {
            if (!UNSUPPORTED_CONV_SERVICE_ADDRS.has(endpoint.address)) {
                try {
                    const info = await callClientLsRpc(endpoint, 'product.v1.ConversationService/GetConversation', { conversationId }, 3000, fetchImpl);
                    const states = [info.state?.runState, info.conversation?.state?.runState].filter(s => s !== undefined);
                    return states.length > 0 && states.every(s => s === 'RUN_STATE_IDLE');
                }
                catch (cause) {
                    if (!isUnsupportedConvServiceError(cause))
                        throw cause;
                    UNSUPPORTED_CONV_SERVICE_ADDRS.add(endpoint.address);
                }
            }
            // Legacy clients expose only the cascade service. Require an explicit IDLE
            // there too, even for a post-turn retry or an unconfirmed cancellation.
            const info = await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/GetCascadeTrajectory', { cascadeId: conversationId }, 3000, fetchImpl);
            const states = [info.status, info.trajectory?.status].filter(s => s !== undefined);
            return states.length > 0 && states.every(s => s === 'CASCADE_RUN_STATUS_IDLE');
        }
        catch (cause) {
            fallbackChannel.publish('client-ls:archive:idle-check', cause);
            return false;
        }
    }
    async function writeConversationAnnotations(endpoint, conversationId, archived = true, { title = '', tags = ['qq-cat'], fetchImpl = fetch, log = () => { } } = {}, valid = () => true) {
        const cid = String(conversationId || '').trim();
        if (!cid || !endpoint)
            return { ok: false, method: 'none', error: 'missing endpoint or conversationId' };
        const guarded = archived && shouldDeferArchiveUntilIdle(endpoint, fetchImpl);
        const blocked = { ok: false, method: 'none', error: 'idle_not_confirmed' };
        if (guarded && !(await idleForArchive(endpoint, cid, fetchImpl)))
            return blocked;
        if (!valid())
            return { ok: false, superseded: true };
        const annotations = buildAnnotations(archived, title, tags);
        let lastErr = '';
        const tryConversation = !UNSUPPORTED_CONV_SERVICE_ADDRS.has(endpoint.address);
        if (tryConversation) {
            try {
                const updRes = await callClientLsRpc(endpoint, 'product.v1.ConversationService/UpdateConversation', { conversationId: cid, annotations }, 6000, fetchImpl);
                if (updRes && typeof updRes === 'object' && Object.keys(updRes).length > 0) {
                    return { ok: true, method: 'ConversationService/UpdateConversation' };
                }
                lastErr = 'UpdateConversation returned empty response';
            }
            catch (err) {
                if (isUnsupportedConvServiceError(err)) {
                    UNSUPPORTED_CONV_SERVICE_ADDRS.add(endpoint.address);
                }
                lastErr = String(err?.message || err || '').slice(0, 160);
            }
        }
        // The first RPC can outlive this turn. Validate state and ownership again before fallback.
        if (tryConversation && guarded && !(await idleForArchive(endpoint, cid, fetchImpl)))
            return blocked;
        if (!valid())
            return { ok: false, superseded: true };
        try {
            await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/UpdateConversationAnnotations', { cascadeId: cid, annotations, mergeAnnotations: true }, 6000, fetchImpl);
            return { ok: true, method: 'LanguageServerService/UpdateConversationAnnotations' };
        }
        catch (err) {
            lastErr = String(err?.message || err || '').slice(0, 160);
        }
        log(`[client-ls] 更新会话归档态 (${cid}, archived=${Boolean(archived)}) 失败: ${lastErr || 'unknown error'}`);
        return { ok: false, method: 'none', error: lastErr || 'unknown error' };
    }
    return writeConversationAnnotations;
}
export function createClientConversationArchiver({ callClientLsRpc, discoverClientLanguageServer, }) {
    const writeConversationAnnotations = createAnnotationWriter(callClientLsRpc);
    async function setClientConversationArchived(endpoint, conversationId, archived = true, options = {}) {
        const writer = archiveWriter(writeConversationAnnotations);
        try {
            if (!endpoint || !conversationId)
                return { ok: false, method: 'none', error: 'missing endpoint or conversationId' };
            return await writer.update(endpoint, String(conversationId).trim(), archived, options);
        }
        finally {
            writer.release();
        }
    }
    async function archiveClientConversationOnEndpoint(endpoint, conversationId, { title = '', tags = ['qq-cat'], allowDeleteFallback = false, fetchImpl = fetch, log = () => { } } = {}) {
        const cid = String(conversationId || '').trim();
        if (!cid || !endpoint)
            return { ok: false, method: 'none', error: 'missing endpoint or conversationId' };
        const first = await setClientConversationArchived(endpoint, cid, true, { title, tags, fetchImpl, log });
        if (first.superseded)
            return first;
        if (first.ok)
            return first;
        let lastErr = first.error || '';
        if (allowDeleteFallback && !shouldDeferArchiveUntilIdle(endpoint)) {
            try {
                await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/DeleteCascadeTrajectory', { cascadeId: cid }, 6000, fetchImpl);
                return { ok: true, method: 'LanguageServerService/DeleteCascadeTrajectory' };
            }
            catch (err) {
                lastErr = String(err?.message || err || '').slice(0, 160);
            }
        }
        log(`[client-ls] 静默归档会话失败 (${cid}): ${lastErr || 'unknown error'}`);
        return { ok: false, method: 'none', error: lastErr || 'unknown error' };
    }
    async function archiveClientConversationQuietly(conversationId, { fetchImpl = fetch, homeDir = os.homedir(), allowDeleteFallback = true, tags = ['qq-cat', 'rotated'], log = () => { } } = {}) {
        const cid = String(conversationId || '').trim();
        if (!cid)
            return false;
        try {
            const ep = await discoverClientLanguageServer({ force: false, fetchImpl, homeDir });
            if (!ep)
                return false;
            const res = await archiveClientConversationOnEndpoint(ep, cid, {
                tags,
                allowDeleteFallback,
                fetchImpl,
                log,
            });
            return Boolean(res?.ok);
        }
        catch {
            return false;
        }
    }
    async function pruneRotatedArchiveQuietly(conversationId, { enabled = false, isProtected = () => false, fetchImpl = fetch, homeDir = os.homedir(), log = () => { } } = {}) {
        const cid = String(conversationId || '').trim();
        if (enabled !== true || !cid || isProtected?.(cid))
            return { deleted: false, gone: false };
        try {
            const ep = await discoverClientLanguageServer({ force: false, fetchImpl, homeDir });
            if (!ep)
                return { deleted: false, gone: false };
            const res = await cleanupRotatedArchive({
                enabled: true,
                id: cid,
                isProtected,
                rpc: (method, body) => callClientLsRpc(ep, method, body, 6000, fetchImpl),
            });
            if (res.deleted) {
                log(`[client-ls] FIFO 清理过期换新归档会话 (${cid})`);
            }
            return res;
        }
        catch {
            return { deleted: false, gone: false };
        }
    }
    return {
        writeConversationAnnotations,
        setClientConversationArchived,
        archiveClientConversationOnEndpoint,
        archiveClientConversationQuietly,
        pruneRotatedArchiveQuietly,
    };
}
function buildAnnotations(archived, title, tags) {
    return {
        archived: Boolean(archived),
        ...(title ? { title } : {}),
        tags: Array.isArray(tags) && tags.length > 0 ? tags : ['qq-cat'],
    };
}
