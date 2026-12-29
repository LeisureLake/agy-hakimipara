import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { normalizeBiliConfig } from '../bili-client.js';
import { evaluateReplyGuard } from './reply-output-guard.js';
import { hasExplicitBiliDigestIntent } from './wake-intents.js';
import { SENSITIVE_RE } from '../sensitive.js';
const BILI_DIGEST_BV_RE = /\b(BV[0-9A-Za-z]{10})\b/;
const BILI_DIGEST_AV_RE = /(?:\/av|\bav|[?&]aid=)(\d{1,16})\b/i;
const BILI_DIGEST_SHORT_URL_RE = /^https?:\/\/(?:[\w-]+\.)?(?:b23\.tv|bili2233\.cn|bilibili\.com)\/[^\s"'<>]+$/i;
function parseBiliDigestTarget(rawTarget = '') {
    const raw = String(rawTarget ?? '').trim();
    if (!raw)
        return null;
    const pageMatch = /[?&]p=(\d{1,4})\b/i.exec(raw);
    const page = pageMatch ? Math.max(1, Number(pageMatch[1]) || 1) : 1;
    const partSuffix = page > 1 ? `?p=${page}` : '';
    const bvMatch = BILI_DIGEST_BV_RE.exec(raw);
    if (bvMatch) {
        const bvid = `BV${bvMatch[1].slice(2)}`;
        return { bvid, aid: '', page, canonicalUrl: `https://www.bilibili.com/video/${bvid}${partSuffix}` };
    }
    const avMatch = BILI_DIGEST_AV_RE.exec(raw);
    if (avMatch) {
        const aid = avMatch[1];
        return { bvid: '', aid, page, canonicalUrl: `https://www.bilibili.com/video/av${aid}${partSuffix}` };
    }
    if (BILI_DIGEST_SHORT_URL_RE.test(raw)) {
        return { bvid: '', aid: '', page, canonicalUrl: raw.slice(0, 360) };
    }
    return null;
}
function sanitizeParsedBiliTarget(parsed) {
    if (!parsed)
        return null;
    if (parsed.bvid || parsed.aid)
        return parsed;
    try {
        const u = new URL(parsed.canonicalUrl);
        if (u.username || u.password)
            return null;
        u.search = '';
        u.hash = '';
        if (parsed.page > 1)
            u.searchParams.set('p', String(parsed.page));
        return { ...parsed, canonicalUrl: u.toString().slice(0, 360) };
    }
    catch {
        return null;
    }
}
export function authorizeDigest(input) {
    const { ctx, req, body, sendJson } = input;
    const key = String(body?.key ?? '').trim();
    const queryTaskId = String(body?.taskId ?? '').trim();
    const videoOnly = body?.videoOnly === true;
    const rawTarget = String(body?.target ?? body?.url ?? body?.bvid ?? '').trim();
    const summary = stripHiddenProactiveTags(String(body?.summary ?? body?.digest ?? body?.text ?? ''))
        .trim()
        .slice(0, 2400);
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    const token = String(req.headers['x-agent-token'] ?? body?.token ?? '').trim();
    if (!token || !ctx.agentTokenOk(key, token)) {
        sendJson({ ok: false, error: 'agent token 无效或缺失' }, 403);
        return true;
    }
    if (!ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body?.platform ?? body?.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    const canonicalKey = target.key || key;
    if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    return {
        ...input,
        key,
        summary,
        videoOnly,
        rawTarget,
        token,
        kind,
        id,
        platform,
        canonicalKey,
        queryTaskId,
    };
}
export function validateDigestOptions(input) {
    const { rawTarget, videoOnly, summary, sendJson, ctx, canonicalKey } = input;
    if (!rawTarget || (!videoOnly && !summary)) {
        sendJson({
            ok: false,
            error: videoOnly
                ? 'key 和 target（B站 BV/链接）不能为空'
                : 'key、target（B站 BV/链接）和 summary（省流总结）不能为空',
        }, 400);
        return true;
    }
    if (ctx.socialV2?.paused) {
        sendJson({ ok: false, error: '二代 AI 已暂停，不能发送省流合并转发' }, 403);
        return true;
    }
    const normBili = typeof ctx.normalizeBiliConfig === 'function' ? ctx.normalizeBiliConfig : normalizeBiliConfig;
    const bCfg = normBili(ctx.cfg?.bilibili);
    if (!bCfg.enabled) {
        sendJson({ ok: false, error: 'B 站联动总开关未开启，请在控制台「B 站接入」页开启「启用 B 站联动总开关」' }, 403);
        return true;
    }
    if (!bCfg.digestForwardEnabled) {
        sendJson({
            ok: false,
            error: 'B 站省流打包合并转发未开启，请在控制台「B 站接入」页开启「允许 B 站省流打包合并转发」',
        }, 403);
        return true;
    }
    if (videoOnly && bCfg.digestForwardIncludeVideo === false) {
        sendJson({ ok: false, error: '控制台已关闭省流附带原视频，无法执行仅视频补发' }, 403);
        return true;
    }
    if (ctx.shouldBlockSilentReply?.(canonicalKey)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许向会话发送消息' }, 403);
        return true;
    }
    return { ...input, bCfg };
}
export function checkDigestIntent(input) {
    const { ctx, token, canonicalKey, key, sendJson, req, kind, rawTarget } = input;
    const isOwnerCaller = Boolean((typeof ctx.isOwnerAgentToken === 'function' && ctx.isOwnerAgentToken(token)) ||
        (typeof ctx.isOwnerChatSessionKey === 'function' && ctx.isOwnerChatSessionKey(canonicalKey)) ||
        (typeof ctx.isOwnerSession === 'function' && ctx.isOwnerSession(canonicalKey)));
    const stPre = ctx.getSocialV2State?.(canonicalKey) || null;
    if (!isOwnerCaller) {
        const leaseMap = ctx.activeTurnReadOnlyLeases instanceof Map ? ctx.activeTurnReadOnlyLeases : null;
        const rawLease = leaseMap ? leaseMap.get(canonicalKey) || leaseMap.get(key) || null : null;
        const activeLease = rawLease && (!rawLease.expiresAt || rawLease.expiresAt > Date.now()) ? rawLease : null;
        if (activeLease?.enforceActionGate) {
            const allowedCats = Array.isArray(activeLease.allowedCategories) ? activeLease.allowedCategories : [];
            if (!allowedCats.includes('biliDigest')) {
                sendJson({
                    ok: false,
                    error: '当前回合未检测到明确的 B 站省流/总结打包请求，已按最小权限原则拒绝发送合并转发',
                }, 403);
                return true;
            }
        }
        else {
            const isExternalTurn = String(req.headers?.['x-hakimi-external-turn'] || '') === '1';
            const unreadMessages = stPre?.unread;
            const recentMessages = stPre?.recentMessages;
            const hasTurnMessages = (unreadMessages?.length || 0) + (recentMessages?.length || 0) > 0;
            if (isExternalTurn || ctx.enforceDigestTurnIntent === true || (leaseMap && hasTurnMessages)) {
                const selfNames = [
                    typeof ctx.getSelfDisplayName === 'function' ? ctx.getSelfDisplayName() : '',
                    ctx.cfg?.workspaceTitle || '',
                ].filter(Boolean);
                const hasDigestIntent = hasExplicitBiliDigestIntent({
                    unreadMessages: unreadMessages || [],
                    recentMessages: recentMessages || [],
                    isPrivate: kind === 'private',
                    isOwner: false,
                    directedWake: true,
                    allowRecentFallback: true,
                    selfNames,
                });
                if (!hasDigestIntent) {
                    sendJson({ ok: false, error: '当前会话未检测到明确的 B 站省流/总结请求，已拒绝自动打包合并转发' }, 403);
                    return true;
                }
            }
        }
    }
    const parsedTarget = sanitizeParsedBiliTarget(parseBiliDigestTarget(rawTarget));
    if (!parsedTarget) {
        sendJson({ ok: false, error: '无法识别有效的 B 站视频 BV 号、av 号或链接' }, 400);
        return true;
    }
    return { ...input, stPre, parsedTarget };
}
export function auditDigest(input) {
    const { ctx, canonicalKey, body, summary, parsedTarget, sendJson, platform, kind, videoOnly, id, verifiedAtUserId, } = input;
    const shouldAudit = ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true;
    const redactTokens = typeof ctx.redactKnownTokensOnly === 'function'
        ? (s) => String(ctx.redactKnownTokensOnly(String(s ?? '')) ?? '')
        : (s) => String(s ?? '');
    const auditField = (val) => {
        const s = String(val ?? '');
        if (!s)
            return { allowed: true };
        const g = evaluateReplyGuard(s, { shouldAudit, hasKnownTokenFragment: ctx.hasKnownTokenFragment });
        if (!g.allowed)
            return { allowed: false, reason: g.reason || 'reply_guard' };
        if (shouldAudit && SENSITIVE_RE.test(s))
            return { allowed: false, reason: 'sensitive_pattern' };
        return { allowed: true };
    };
    const callerTitle = stripHiddenProactiveTags(String(body?.title ?? ''))
        .trim()
        .slice(0, 120);
    const callerAuthor = stripHiddenProactiveTags(String(body?.author ?? ''))
        .trim()
        .slice(0, 48);
    const callerDurationText = stripHiddenProactiveTags(String(body?.durationText ?? ''))
        .trim()
        .slice(0, 24);
    for (const [fieldVal, fieldLabel] of [
        [summary, '省流总结'],
        [callerTitle, '视频标题'],
        [callerAuthor, '视频作者'],
        [callerDurationText, '视频时长'],
        [parsedTarget.canonicalUrl, '视频链接'],
    ]) {
        const check = auditField(fieldVal);
        if (!check.allowed) {
            sendJson({ ok: false, error: `安全审计拦截：${fieldLabel}包含疑似敏感内容（${check.reason}）` }, 403);
            return true;
        }
    }
    if (platform !== 'wechat' && kind === 'group' && typeof ctx.botPermissions?.evaluate === 'function') {
        if (!videoOnly) {
            const pFwdPre = ctx.botPermissions.evaluate({
                action: 'sendForward',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: canonicalKey,
                commit: false,
            });
            if (!pFwdPre.allowed) {
                sendJson({ ok: false, error: pFwdPre.reason || '当前群聊不允许发送合并转发消息' }, 403);
                return true;
            }
        }
        if (verifiedAtUserId) {
            const pAtPre = ctx.botPermissions.evaluate({
                action: 'atMention',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: canonicalKey,
                atCount: 1,
                commit: false,
            });
            if (!pAtPre.allowed) {
                sendJson({ ok: false, error: pAtPre.reason || '当前群聊不允许 @ 提及群成员' }, 403);
                return true;
            }
        }
    }
    return { ...input, redactTokens, auditField, callerTitle, callerAuthor, callerDurationText };
}
