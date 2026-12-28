import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * 入群/邀群/好友验证申请审批与主动群管 HTTP 子路由 (src/routes/join-requests.js)
 *
 * - GET  /api/join-requests/config          : 读取物理总开关、审批策略与统计计数
 * - POST /api/join-requests/config          : 保存物理总开关与自动规则策略
 * - GET  /api/join-requests/list            : 分页筛选申请队列（支持 status / reqKind / groupId / q）
 * - POST /api/join-requests/decide          : 单条审批同意或拒绝（冲突返回 HTTP 409）
 * - POST /api/join-requests/batch           : 批量同意或拒绝
 * - POST /api/join-requests/sync            : 手动向 OneBot 拉取离线系统消息对账
 * - POST /api/join-requests/clear           : 清理已处理的终态历史申请
 * - POST /api/group-admin/agent/execute     : 供按需物理暴露的 qq_group_admin MCP 工具执行群管动作（强制校验会话令牌与 botPermissions）
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeJoinRequestsConfig } from '../join-requests.js';
export function createJoinRequestRoutes(ctx) {
    return async function handleJoinRequestRoutes(req, _res, url, { readBody, sendJson }) {
        const mgr = ctx.joinRequestManager;
        if (!mgr)
            return false;
        // 1. 按需物理暴露的主动群管 Agent 执行接口（强制会话令牌作用域与 botPermissions 三维校验）
        const input = { ctx, req, url, sendJson, readBody, mgr };
        if (req.method === 'POST' && url.pathname === '/api/group-admin/agent/execute')
            return postGroupAdminAgentExecute(input);
        // 2. 以下 /api/join-requests/* 接口全部仅限控制台管理端访问，严禁智能体调用
        if (!url.pathname.startsWith('/api/join-requests/')) {
            return false;
        }
        if (req.headers['x-agent-call'] !== undefined || req.headers['x-agent-token']) {
            sendJson({ ok: false, error: '入群与好友审批管理接口禁止智能体访问' }, 403, { safeError: true });
            return true;
        }
        const liveCfg = typeof ctx.getCfg === 'function' ? ctx.getCfg() : ctx.cfg || {};
        if (req.method === 'GET' && url.pathname === '/api/join-requests/config')
            return getJoinRequestsConfig(input, liveCfg);
        if (req.method === 'POST' && url.pathname === '/api/join-requests/config')
            return postJoinRequestsConfig(input, liveCfg);
        if (req.method === 'GET' && url.pathname === '/api/join-requests/list')
            return getJoinRequestsList(input);
        if (req.method === 'POST' && url.pathname === '/api/join-requests/decide')
            return postJoinRequestsDecide(input);
        if (req.method === 'POST' && url.pathname === '/api/join-requests/batch')
            return postJoinRequestsBatch(input);
        if (req.method === 'POST' && url.pathname === '/api/join-requests/sync') {
            const out = await mgr.syncFromOneBot();
            sendJson(out, out.ok ? 200 : 400, { safeError: true });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/join-requests/clear') {
            const body = await readBody();
            const deleted = mgr.clearHandledRequests({ beforeDays: body?.beforeDays || 0 });
            const { counts } = mgr.listRequests({ limit: 1 });
            sendJson({ ok: true, deleted, counts });
            return true;
        }
        return false;
    };
}
async function postGroupAdminAgentExecute({ req, readBody, ctx, sendJson, mgr }) {
    const agentTok = String(req.headers['x-agent-token'] ?? '').trim();
    const body = await readBody();
    const effTok = agentTok || String(body?.token ?? '').trim();
    if (!effTok || typeof ctx.resolveAgentTokenIdentity !== 'function') {
        sendJson({ ok: false, error: '未授权：缺少有效的会话令牌' }, 403, { safeError: true });
        return true;
    }
    const ident = ctx.resolveAgentTokenIdentity(effTok);
    if (!ident?.valid) {
        sendJson({ ok: false, error: '未授权：会话令牌无效或已过期' }, 403, { safeError: true });
        return true;
    }
    const isOwnerDm = ident.kind === 'qq-owner';
    let targetGroupId = String(body?.groupId ?? '').replace(/\D/g, '');
    const boundGroupMatch = /^(?:qq:)?group:(\d+)$/i.exec(String(ident.key || ''));
    if (boundGroupMatch) {
        const boundGid = boundGroupMatch[1];
        if (targetGroupId && targetGroupId !== boundGid) {
            sendJson({ ok: false, error: '会话越权拒绝：群聊会话严禁跨群执行群管动作' }, 403, {
                safeError: true,
            });
            return true;
        }
        targetGroupId = boundGid;
    }
    else if (!isOwnerDm) {
        sendJson({ ok: false, error: '会话越权拒绝：仅目标群会话或主人私聊可执行群管动作' }, 403, {
            safeError: true,
        });
        return true;
    }
    // 在群聊中由模型调用时按 autonomous 角色校验（除非单群覆写或管理员私聊显式开启）
    const actorRole = isOwnerDm ? 'owner' : 'autonomous';
    const out = await mgr.executeGroupAdminAction({
        groupId: targetGroupId,
        targetUserId: body?.targetUserId,
        action: body?.action,
        durationSec: body?.durationSec,
        rejectAddRequest: body?.rejectAddRequest === true,
        card: body?.card,
        actorRole,
        sessionKey: ident.key,
    });
    sendJson(out, out.ok ? 200 : out.statusCode || 400, { safeError: true });
    return true;
}
function getJoinRequestsConfig({ mgr, sendJson }, liveCfg) {
    const { counts } = mgr.listRequests({ limit: 1 });
    sendJson({
        ok: true,
        config: normalizeJoinRequestsConfig(liveCfg?.joinRequests),
        counts,
    });
    return true;
}
async function postJoinRequestsConfig({ readBody, ctx, mgr, sendJson }, liveCfg) {
    const body = await readBody();
    const prev = normalizeJoinRequestsConfig(liveCfg?.joinRequests);
    const next = normalizeJoinRequestsConfig({
        ...prev,
        ...(body && typeof body === 'object' ? body : {}),
    });
    if (typeof ctx.readConfigObject === 'function' && typeof ctx.atomicWriteJson === 'function' && ctx.ROOT) {
        const configFile = path.join(ctx.ROOT, 'config.json');
        const fileObj = (ctx.readConfigObject.length >= 1 && !fs.existsSync(configFile)
            ? {}
            : ctx.readConfigObject(configFile)) || {};
        fileObj.joinRequests = next;
        ctx.atomicWriteJson(configFile, fileObj);
    }
    if (liveCfg && typeof liveCfg === 'object') {
        liveCfg.joinRequests = next;
    }
    if (!prev.enabled && next.enabled && next.syncOnConnect) {
        void mgr.syncFromOneBot().catch((cause) => fallbackChannel.publish('routes.join-requests:notify:postJoinRequestsConfig.syncFromOneBot', cause));
    }
    const { counts } = mgr.listRequests({ limit: 1 });
    sendJson({ ok: true, config: next, counts });
    return true;
}
function getJoinRequestsList({ url, mgr, sendJson }) {
    const status = url.searchParams.get('status') || '';
    const reqKind = url.searchParams.get('reqKind') || '';
    const groupId = url.searchParams.get('groupId') || '';
    const query = url.searchParams.get('q') || '';
    const limit = Number(url.searchParams.get('limit')) || 50;
    const offset = Number(url.searchParams.get('offset')) || 0;
    const res = mgr.listRequests({ status, reqKind, groupId, query, limit, offset });
    sendJson({
        ok: true,
        enabled: mgr.isEnabled(),
        ...res,
    });
    return true;
}
async function postJoinRequestsDecide({ mgr, sendJson, readBody }) {
    if (!mgr.isEnabled()) {
        sendJson({ ok: false, error: '请先开启入群与好友审批物理总开关' }, 403, { safeError: true });
        return true;
    }
    const body = await readBody();
    const out = await mgr.executeDecision(body?.id ?? body?.shortCode ?? body?.flag ?? '', {
        approve: body?.approve !== false,
        reason: body?.reason || '',
        remark: body?.remark || '',
        decisionSource: 'console',
        operatorId: 'console',
    });
    sendJson(out, out.ok ? 200 : out.statusCode || 400, { safeError: true });
    return true;
}
async function postJoinRequestsBatch({ mgr, sendJson, readBody }) {
    if (!mgr.isEnabled()) {
        sendJson({ ok: false, error: '请先开启入群与好友审批物理总开关' }, 403, { safeError: true });
        return true;
    }
    const body = await readBody();
    const out = await mgr.batchDecide({
        ids: body?.ids || [],
        approve: body?.approve !== false,
        reason: body?.reason || '',
        operatorId: 'console',
    });
    sendJson(out, 200);
    return true;
}
