import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBundledWechatBridge } from '../bridge/bootstrap-fs-and-lock.js';
import { execFile } from 'node:child_process';
import { resolveNodeRuntimeExecutable } from '../runtime-paths.js';
import { maskWhaleWebhookConfig } from '../whale-wechat-adapter.js';
const BUNDLED_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WX_SYSTEM_CHAT_NAMES = new Set([
    '订阅号',
    '订阅号消息',
    '折叠的群聊',
    '折叠置顶聊天',
    '服务通知',
    '微信支付',
    '微信团队',
    '腾讯新闻',
    '文件传输助手',
    '公众号',
    '视频号',
    '看一看',
    '微信运动',
    '腾讯客服',
    '朋友圈',
    '新朋友',
    '群通知',
    '微信游戏',
]);
function createChatDiscovery({ ctx, ROOT, contactsCacheControls, cfg }) {
    const readWechatDiscoveredChats = async ({ query = '', page = 1, paged = false } = {}) => {
        const mapFile = path.join(String(ctx.STATE_DIR || path.join(ROOT, 'state')), 'wechat-id-map.json');
        const pageSize = 50;
        if (Object.values(contactsCacheControls().paused.wechat).every(Boolean)) {
            return { discoveredChats: [], total: 0, page: 1, pageSize };
        }
        try {
            const raw = JSON.parse(await fs.promises.readFile(mapFile, 'utf8'));
            const paused = contactsCacheControls().paused.wechat;
            const entries = raw?.entries && typeof raw.entries === 'object' ? raw.entries : {};
            const out = [];
            const seen = new Set();
            for (const [scopedKey, item] of Object.entries(entries)) {
                if (!item || typeof item !== 'object')
                    continue;
                const id = Number(item.id);
                if (!Number.isSafeInteger(id) || id <= 0)
                    continue;
                const name = String(item.name || item.key || '').trim();
                if (!name || WX_SYSTEM_CHAT_NAMES.has(name))
                    continue;
                const isGroup = item.is_group === true || String(scopedKey).startsWith('g:');
                if (paused[isGroup ? 'groups' : 'contacts'])
                    continue;
                const sessionKey = String(item.sessionKey || (isGroup ? `wechat:group:${id}` : `wechat:private:${id}`));
                if (seen.has(sessionKey))
                    continue;
                seen.add(sessionKey);
                const idStr = String(id);
                const itemWxid = String(item.wxid || item.key || '')
                    .trim()
                    .toLowerCase();
                const itemWechatId = String(item.wechatId || '')
                    .trim()
                    .toLowerCase();
                if (query &&
                    ![idStr, name.toLowerCase(), itemWxid, itemWechatId, String(item.remark || '').toLowerCase()].some((v) => v.includes(query)))
                    continue;
                out.push({ id: idStr, sessionKey, name, isGroup });
            }
            out.sort((a, b) => Number(b.isGroup) - Number(a.isGroup) || a.name.localeCompare(b.name, 'zh-CN'));
            const total = out.length;
            page = Math.max(1, Math.min(page, Math.ceil(total / pageSize)));
            const rows = paged ? out.slice((page - 1) * pageSize, page * pageSize) : out;
            // Resolve identity from this same snapshot. Real message authorization still
            // resolves current identity normally; the snapshot is only for UI labels.
            const ownerWx = typeof ctx.resolveOwnerWechatUid === 'function' ? String(ctx.resolveOwnerWechatUid(entries) || '').trim() : '';
            const ownerSnapshot = { ownerWechatUid: ownerWx };
            const discoveredChats = rows.map((row) => {
                const whitelisted = typeof ctx.allowed === 'function'
                    ? Boolean(ctx.allowed(row.isGroup ? 'group' : 'private', row.id, cfg, 'wechat', ownerSnapshot))
                    : false;
                // Use resolved identity, not ambiguous raw names; deny still wins.
                return { ...row, whitelisted, isOwner: !row.isGroup && row.id === ownerWx };
            });
            return { discoveredChats, total, page, pageSize };
        }
        catch {
            return { discoveredChats: [], total: 0, page: 1, pageSize };
        }
    };
    return readWechatDiscoveredChats;
}
export function handleWechat(input) {
    const { req, url } = input;
    if (req.method === 'GET' && url.pathname === '/api/wechat/discovered-chats') {
        return listChats(input);
    }
    if (req.method === 'GET' && url.pathname === '/api/wechat/status') {
        return wechatStatus(input);
    }
    if (req.method === 'POST' && url.pathname === '/api/wechat/config') {
        return configureWechat(input);
    }
    if (req.method === 'POST' && url.pathname === '/api/wechat/action') {
        return controlWechat(input);
    }
    return false;
}
async function listChats(input) {
    const { req, sendJson, url } = input;
    const readWechatDiscoveredChats = createChatDiscovery(input);
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const query = String(url.searchParams.get('q') || '')
        .trim()
        .toLowerCase()
        .slice(0, 120);
    const page = Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.trunc(Number(url.searchParams.get('page'))) || 1));
    sendJson({ ok: true, ...(await readWechatDiscoveredChats({ query, page, paged: true })) });
    return true;
}
async function wechatStatus(input) {
    const { req, sendJson, cfg, url, ctx } = input;
    const readWechatDiscoveredChats = createChatDiscovery(input);
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const bundled = resolveBundledWechatBridge(BUNDLED_ROOT, cfg.wechat?.desktopBridge);
    let envInfo = null;
    if (url.searchParams.get('probeEnv') === '1') {
        const bridgeScript = bundled.script;
        const nodeRuntime = resolveNodeRuntimeExecutable();
        envInfo = await new Promise((resolve) => {
            execFile(nodeRuntime.command, [bridgeScript, '--check-env'], {
                timeout: 7000,
                windowsHide: true,
                env: { ...process.env, ...nodeRuntime.env },
            }, (err, stdout) => {
                if (err || !stdout) {
                    resolve(null);
                    return;
                }
                try {
                    const parsed = JSON.parse(String(stdout).trim());
                    resolve(parsed && typeof parsed === 'object' ? parsed : null);
                }
                catch {
                    resolve(null);
                }
            });
        });
    }
    const snap = ctx.wechatHealthSnapshot ? ctx.wechatHealthSnapshot() : { connected: false };
    const rawWxCfg = ctx.normalizeWechatConfig ? ctx.normalizeWechatConfig(cfg.wechat ?? {}) : cfg.wechat || {};
    const safeWxCfg = { ...rawWxCfg, whaleWebhook: maskWhaleWebhookConfig(rawWxCfg.whaleWebhook) };
    const consolePort = Number(ctx.boundBridgePort) || Number(cfg.consolePort) || 3120;
    sendJson({
        ok: true,
        config: safeWxCfg,
        legacyDesktopAvailable: bundled.legacyDesktopAvailable,
        health: snap,
        whale: ctx.whaleWechatAdapter
            ? {
                ...ctx.whaleWechatAdapter.getStatus({ consolePort }),
                ...(ctx.whaleWechatAdapter.launcher ? { logs: ctx.whaleWechatAdapter.launcher.getLogs(100) } : {}),
            }
            : null,
        status: ctx.wechatLauncher ? ctx.wechatLauncher.getStatus() : { running: false, pid: null, logCount: 0 },
        logs: ctx.wechatLauncher ? ctx.wechatLauncher.getLogs(120) : [],
        env: envInfo,
        discoveredChats: url.searchParams.get('includeContacts') === '1' ? (await readWechatDiscoveredChats()).discoveredChats : [],
    });
    return true;
}
async function configureWechat(input) {
    const { req, sendJson, readBody, cfg, ctx, ROOT, readConfigObject, atomicWriteJson, log, url } = input;
    const readWechatDiscoveredChats = createChatDiscovery(input);
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    const incoming = body && typeof body.config === 'object' && body.config ? body.config : body;
    const prevSelfName = String(cfg.wechat?.selfName || '');
    const prevWatch = String(cfg.wechat?.watch || '');
    const previousBridge = cfg.wechat?.desktopBridge;
    const next = ctx.normalizeWechatConfig
        ? ctx.normalizeWechatConfig(incoming, cfg.wechat ?? {})
        : { ...(cfg.wechat || {}), ...incoming };
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    file.wechat = next;
    atomicWriteJson(configFile, file);
    cfg.wechat = next;
    if (ctx.wechatBot) {
        try {
            await ctx.wechatBot.reconfigure({
                mode: 'ws-reverse',
                reversePath: next.reversePath || '/onebot/v11/wechat',
                strictReversePath: true,
                accessToken: cfg.onebot?.accessToken || '',
            });
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin-transports-and-roles:fallback:handleConsoleAdminTransportsAndRoles.reconfigure', cause);
        }
    }
    let restarted = false;
    const wasRunning = Boolean(ctx.wechatLauncher?.getStatus?.()?.running);
    if (wasRunning && next.enabled === false) {
        try {
            await ctx.wechatLauncher.stop();
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin-transports-and-roles:cleanup:handleConsoleAdminTransportsAndRoles.stop', cause);
        }
    }
    else if (wasRunning &&
        next.enabled !== false &&
        (String(next.selfName || '') !== prevSelfName || String(next.watch || '') !== prevWatch || next.desktopBridge !== previousBridge)) {
        try {
            await ctx.wechatLauncher.restart();
            restarted = true;
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin-transports-and-roles:fallback:handleConsoleAdminTransportsAndRoles.restart', cause);
        }
    }
    log(`控制台：已更新微信双端通道配置 (enabled=${next.enabled}, autoStart=${next.autoStart}, selfName=${next.selfName}, restarted=${restarted})`);
    const safeNextCfg = { ...next, whaleWebhook: maskWhaleWebhookConfig(next.whaleWebhook) };
    const consolePort = Number(ctx.boundBridgePort) || Number(cfg.consolePort) || 3120;
    sendJson({
        ok: true,
        restarted,
        config: safeNextCfg,
        legacyDesktopAvailable: resolveBundledWechatBridge(BUNDLED_ROOT, next.desktopBridge).legacyDesktopAvailable,
        health: ctx.wechatHealthSnapshot ? ctx.wechatHealthSnapshot() : { connected: false },
        whale: ctx.whaleWechatAdapter ? ctx.whaleWechatAdapter.getStatus({ consolePort }) : null,
        status: ctx.wechatLauncher ? ctx.wechatLauncher.getStatus() : { running: false },
        logs: ctx.wechatLauncher ? ctx.wechatLauncher.getLogs(120) : [],
        discoveredChats: url.searchParams.get('includeContacts') === '1' ? (await readWechatDiscoveredChats()).discoveredChats : [],
    });
    return true;
}
async function controlWechat(input) {
    const { req, sendJson, ctx, readBody, cfg, ROOT, readConfigObject, atomicWriteJson, url } = input;
    const readWechatDiscoveredChats = createChatDiscovery(input);
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    if (!ctx.wechatLauncher) {
        sendJson({ ok: false, error: '微信并发通道托管器未初始化' }, 503);
        return true;
    }
    const body = await readBody();
    const action = String(body?.action || '').trim();
    try {
        if ((action === 'start' || action === 'restart') && !cfg.wechat?.enabled) {
            const next = ctx.normalizeWechatConfig
                ? ctx.normalizeWechatConfig({ ...(cfg.wechat || {}), enabled: true }, cfg.wechat ?? {})
                : { ...(cfg.wechat || {}), enabled: true };
            const configFile = path.join(ROOT, 'config.json');
            const file = readConfigObject(configFile);
            file.wechat = next;
            atomicWriteJson(configFile, file);
            cfg.wechat = next;
        }
        let res;
        if (action === 'start')
            res = await ctx.wechatLauncher.start({ manual: true });
        else if (action === 'stop')
            res = await ctx.wechatLauncher.stop();
        else if (action === 'restart')
            res = await ctx.wechatLauncher.restart();
        else if (action === 'clear_logs')
            res = ctx.wechatLauncher.clearLogs();
        else {
            sendJson({ ok: false, error: `未知微信通道动作: ${action}` }, 400);
            return true;
        }
        const rawActCfg = ctx.normalizeWechatConfig ? ctx.normalizeWechatConfig(cfg.wechat ?? {}) : cfg.wechat || {};
        const safeActCfg = { ...rawActCfg, whaleWebhook: maskWhaleWebhookConfig(rawActCfg.whaleWebhook) };
        const consolePort = Number(ctx.boundBridgePort) || Number(cfg.consolePort) || 3120;
        sendJson({
            ok: true,
            action,
            ...(res && typeof res === 'object' ? res : {}),
            config: safeActCfg,
            legacyDesktopAvailable: resolveBundledWechatBridge(BUNDLED_ROOT, rawActCfg.desktopBridge).legacyDesktopAvailable,
            health: ctx.wechatHealthSnapshot ? ctx.wechatHealthSnapshot() : { connected: false },
            whale: ctx.whaleWechatAdapter ? ctx.whaleWechatAdapter.getStatus({ consolePort }) : null,
            status: ctx.wechatLauncher.getStatus(),
            logs: ctx.wechatLauncher.getLogs(120),
            discoveredChats: url.searchParams.get('includeContacts') === '1' ? (await readWechatDiscoveredChats()).discoveredChats : [],
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
