import path from 'node:path';
import fs from 'node:fs';
import { fallbackChannel } from './update-base.js';
export const CONSOLE_MCP_SERVER_NAME = 'agy-hakimipara_console';
export const PENDING_CONSOLE_MCP_REFRESH_REL = path.join('state', 'pending-console-mcp-refresh.json');
/**
 * 记录待执行的控制台 MCP 刷新标记（供热更新完成并重启出新版桥接进程后执行 RefreshMcpServers 刷新 agy-hakimipara_console，
 * 避免旧桥接退出前抢先重启控制台 MCP 切断更新弹窗轮询，同时彻底消除更新前后进程句柄不一致）。
 */
export function markPendingConsoleMcpRefresh(dataDir, meta = {}) {
    if (!dataDir)
        return false;
    try {
        const markerPath = path.join(dataDir, PENDING_CONSOLE_MCP_REFRESH_REL);
        fs.mkdirSync(path.dirname(markerPath), { recursive: true });
        fs.writeFileSync(markerPath, JSON.stringify({
            serverName: CONSOLE_MCP_SERVER_NAME,
            version: String(meta?.version || ''),
            shortSha: String(meta?.shortSha || ''),
            markedAt: Date.now(),
        }), 'utf8');
        return true;
    }
    catch {
        return false;
    }
}
/**
 * 调用宿主 LanguageServer RefreshMcpServers 刷新 agy-hakimipara_console 进程句柄。
 */
export async function refreshConsoleMcpServer({ discoverClientLanguageServer, callClientLsRpc, timeoutMs = 3500, log = null, }, onebot) {
    if (typeof discoverClientLanguageServer !== 'function' || typeof callClientLsRpc !== 'function') {
        return { ok: false, refreshed: false, reason: 'missing_ls_fn' };
    }
    try {
        const ep = await discoverClientLanguageServer({ force: true });
        if (!ep)
            return { ok: false, refreshed: false, reason: 'no_endpoint' };
        await callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/RefreshMcpServers', { serverName: CONSOLE_MCP_SERVER_NAME }, timeoutMs);
        try {
            await callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/RefreshMcpServers', onebot, timeoutMs);
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:fallback:refreshConsoleMcpServer.callClientLsRpc', cause);
        }
        log?.(`[updater] 已通知客户端宿主刷新 ${CONSOLE_MCP_SERVER_NAME} 与 agy-hakimipara_onebot MCP 服务句柄`);
        return { ok: true, refreshed: true, serverName: CONSOLE_MCP_SERVER_NAME };
    }
    catch (errValue) {
        const err = errValue;
        log?.(`[updater] 刷新 ${CONSOLE_MCP_SERVER_NAME} 警告（已忽略）: ${err?.message ?? err}`);
        return { ok: false, refreshed: false, error: err?.message ?? String(err) };
    }
}
export const LAST_SYNCED_CONSOLE_MCP_REL = path.join('state', 'last-synced-console-mcp.json');
/**
 * 新版桥接进程启动上线后检查并刷新宿主 agy-hakimipara_console 进程句柄：
 * 1) 消费热更新写下的 pending-console-mcp-refresh.json 标记；
 * 2) 同时比对当前运行版本号 currentVersion 与上次已同步版本（解决从旧版/beta.7 在线升级上来时，旧桥接内存中尚无标记写出逻辑导致未刷新的盲区）。
 */
export function consumePendingConsoleMcpRefresh({ dataDir, currentVersion = '', discoverClientLanguageServer, callClientLsRpc, delayMs = 1800, timeoutMs = 3500, maxAgeMs = 10 * 60 * 1000, log = null, }, onebot) {
    if (!dataDir)
        return Promise.resolve({ ok: true, consumed: false });
    const markerPath = path.join(dataDir, PENDING_CONSOLE_MCP_REFRESH_REL);
    const syncedPath = path.join(dataDir, LAST_SYNCED_CONSOLE_MCP_REL);
    const hasMarker = fs.existsSync(markerPath);
    let markerValid = false;
    if (hasMarker) {
        let parsed = null;
        try {
            parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:lookup:consumePendingConsoleMcpRefresh.parse', cause);
        }
        try {
            fs.rmSync(markerPath, { force: true });
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:cleanup:consumePendingConsoleMcpRefresh.rmSync', cause);
        }
        const markedAt = Number(parsed?.markedAt) || 0;
        markerValid = !(markedAt > 0 && Date.now() - markedAt > maxAgeMs);
    }
    const cleanVer = String(currentVersion || '').trim();
    let versionChanged = false;
    if (cleanVer) {
        let prevSyncedVer = '';
        try {
            const prev = JSON.parse(fs.readFileSync(syncedPath, 'utf8'));
            prevSyncedVer = String(prev?.version || '').trim();
        }
        catch (cause) {
            fallbackChannel.publish('self-updater:lookup:consumePendingConsoleMcpRefresh.parse', cause);
        }
        if (prevSyncedVer !== cleanVer) {
            versionChanged = true;
        }
    }
    if (!markerValid && !versionChanged) {
        return Promise.resolve({ ok: true, consumed: false, expired: hasMarker && !markerValid });
    }
    return new Promise((resolve) => {
        const waitMs = Math.max(0, Number(delayMs) || 0);
        const timer = setTimeout(() => {
            void refreshConsoleMcpServer({
                discoverClientLanguageServer,
                callClientLsRpc,
                timeoutMs,
                log,
            }, onebot).then((res) => {
                if (res?.ok && cleanVer) {
                    try {
                        fs.mkdirSync(path.dirname(syncedPath), { recursive: true });
                        fs.writeFileSync(syncedPath, JSON.stringify({
                            serverName: CONSOLE_MCP_SERVER_NAME,
                            version: cleanVer,
                            syncedAt: Date.now(),
                        }), 'utf8');
                    }
                    catch (cause) {
                        fallbackChannel.publish('self-updater:write:consumePendingConsoleMcpRefresh.mkdirSync', cause);
                    }
                }
                resolve({ ...res, consumed: true, reason: markerValid ? 'marker' : 'version_change' });
            });
        }, waitMs);
        timer.unref?.();
    });
}
